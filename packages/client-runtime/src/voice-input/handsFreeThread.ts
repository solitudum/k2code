import {
  AuthOrchestrationOperateScope,
  CommandId,
  type MessageId,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  sessionGrantsScope,
  type AuthSessionState,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunAttemptId,
  type RunId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { runAtomCommand } from "../state/runtime.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "../state/threadDetail.ts";

export type HandsFreeTurn = {
  messageId: MessageId;
  runId?: RunId;
  attemptId?: RunAttemptId;
};

type Turn = {
  pending: boolean;
  target: HandsFreeTurn | null;
  status: OrchestrationV2RunStatus | "superseded" | null;
  answer: string | null;
};

export type HandsFreeThread = {
  read: (target: HandsFreeTurn | null) => Turn | null;
  subscribe: (listener: () => void) => () => void;
  send: (messageId: MessageId, text: string, signal: AbortSignal) => Promise<boolean>;
};

function pendingCard(item: OrchestrationV2TurnItem) {
  switch (item.type) {
    case "secret_request":
      return item.secretStatus === "pending";
    case "link_request":
      return item.linkStatus === "pending";
    case "handoff_request":
      return item.handoffStatus === "pending";
    case "feedback_request":
      return item.feedbackStatus === "pending";
    case "system_notice":
      if (item.level === "info") return false;
      break;
    case "approval_request":
    case "user_input_request":
      break;
    default:
      return false;
  }
  return item.status === "pending" || item.status === "waiting" || item.status === "running";
}

function needsAttention(projection: OrchestrationV2ThreadProjection) {
  return (
    projection.runtimeRequests.some((request) => request.status === "pending") ||
    projection.turnItems.some(pendingCard) ||
    projection.plans.some((plan) => plan.kind === "proposed_plan" && plan.status === "active")
  );
}

export function handsFreeTurn(
  projection: OrchestrationV2ThreadProjection,
  target: HandsFreeTurn | null,
): Turn {
  const pending = needsAttention(projection);
  const idle = { pending, target, status: null, answer: null };
  if (!target) return idle;
  const run = projection.runs.findLast((candidate) =>
    target.runId ? candidate.id === target.runId : candidate.userMessageId === target.messageId,
  );
  if (!run) {
    // Steering can replace userMessageId before the first run snapshot reaches this device.
    const replaced =
      target.runId ||
      projection.turnItems.some(
        (item) =>
          item.type === "user_message" &&
          item.messageId === target.messageId &&
          item.runId &&
          projection.runs.some((candidate) => candidate.id === item.runId),
      );
    return replaced ? { ...idle, status: "superseded" } : idle;
  }
  const attemptId = run.activeAttemptId ?? target.attemptId;
  const attempt = attemptId && projection.attempts.find((candidate) => candidate.id === attemptId);
  if (
    run.userMessageId !== target.messageId ||
    (target.attemptId && attemptId !== target.attemptId) ||
    attempt?.status === "superseded"
  )
    return { ...idle, status: "superseded" };

  const matched = { messageId: target.messageId, runId: run.id, ...(attemptId && { attemptId }) };
  const turn = { ...idle, target: matched, status: run.status };
  if (run.status !== "completed") return turn;
  const providerTurnId =
    latestProviderTurnForAttempt(projection.providerTurns, attemptId)?.id ??
    attempt?.providerTurnId;
  const row = projection.visibleTurnItems.findLast(
    ({ item }) =>
      item.runId === run.id &&
      item.type === "assistant_message" &&
      !item.delivery &&
      (!item.phase || item.phase === "final_answer") &&
      !item.parentItemId &&
      (!providerTurnId || item.providerTurnId === providerTurnId),
  );
  const item = row?.item;
  const answer =
    item?.type === "assistant_message" && !item.streaming && item.status === "completed"
      ? item.text.trim() || null
      : null;
  return { ...turn, answer };
}

export function handsFreePermissionAtom(
  session: Atom.Atom<AsyncResult.AsyncResult<AuthSessionState, unknown>>,
) {
  return Atom.make((get) => {
    const result = get(session);
    return (
      AsyncResult.isSuccess(result) &&
      sessionGrantsScope(result.value, AuthOrchestrationOperateScope)
    );
  });
}

export function handsFreeThread(
  registry: AtomRegistry.AtomRegistry,
  commands: Pick<ReturnType<typeof createThreadEnvironmentAtoms>, "startTurn">,
  ref: ScopedThreadRef,
  details: Pick<
    ReturnType<typeof createEnvironmentThreadDetailAtoms>,
    "stateAtom" | "quietThreadAtom" | "statusAtom"
  >,
  permissionAtom: Atom.Atom<boolean>,
  creationSource: "mobile" | "web",
): HandsFreeThread {
  const { environmentId, threadId } = ref;
  const live = () => {
    const state = registry.get(details.stateAtom(ref));
    const projection = Option.getOrNull(state.data);
    if (
      !registry.get(permissionAtom) ||
      state.status !== "live" ||
      !projection ||
      projection.thread.id !== threadId ||
      projection.thread.deletedAt ||
      projection.thread.archivedAt ||
      isProviderNativeSubagentThread(projection.thread)
    )
      return null;
    return projection;
  };
  return {
    read: (target) => {
      const projection = live();
      return projection ? handsFreeTurn(projection, target) : null;
    },
    subscribe: (listener) => {
      const unwatch = registry.subscribe(details.quietThreadAtom(ref), listener);
      const unwatchStatus = registry.subscribe(details.statusAtom(ref), listener);
      const unsubscribe = registry.subscribe(permissionAtom, listener);
      return () => {
        unwatch();
        unwatchStatus();
        unsubscribe();
      };
    },
    send: async (messageId, text, signal) => {
      const projection = live();
      if (!projection || needsAttention(projection)) return false;
      const { runtimeMode, interactionMode } = projection.thread;
      const result = await runAtomCommand(
        registry,
        commands.startTurn,
        {
          environmentId,
          input: {
            threadId,
            creationSource,
            runtimeMode,
            interactionMode,
            commandId: CommandId.make(`hands-free:${messageId}`),
            message: { messageId, role: "user", text, attachments: [] },
            dispatchMode: "queue",
          },
        },
        { signal },
      );
      return result._tag === "Success";
    },
  };
}
