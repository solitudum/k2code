import {
  AuthOrchestrationOperateScope,
  CommandId,
  type MessageId,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  pendingGuestMessageCount,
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
import { threadHandoffClosesComposer } from "../state/peerLinks.ts";
import { runAtomCommand } from "../state/runtime.ts";
import type { EnvironmentShellStatus } from "../state/shell.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import { sameThreadStructure } from "../state/threadDetail.ts";
import type { createEnvironmentThreadShellAtoms } from "../state/threadShell.ts";
import type { EnvironmentThreadState } from "../state/threadState.ts";

export type HandsFreeTurn = {
  messageId: MessageId;
  unconfirmed?: boolean;
  runId?: RunId;
  attemptId?: RunAttemptId;
};

type Turn = {
  pending: boolean;
  notice: boolean;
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
    case "approval_request":
    case "user_input_request":
      break;
    default:
      return false;
  }
  return item.status === "pending" || item.status === "waiting" || item.status === "running";
}

function actionableNotice(item: OrchestrationV2TurnItem) {
  return (
    item.type === "error" ||
    (item.type === "system_notice" && (item.level !== "info" || item.mcpSignIn !== undefined))
  );
}

function handsFreeTurn(
  projection: OrchestrationV2ThreadProjection,
  target: HandsFreeTurn | null,
  pending: boolean,
  notice: boolean,
): Turn {
  const idle = { pending, notice, target, status: null, answer: null };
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
    if (replaced) return { ...idle, status: "superseded" };
    if (
      target.unconfirmed &&
      !projection.messages.some((message) => message.id === target.messageId)
    )
      return { ...idle, target: null };
    return idle;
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

function handsFreeActivityAtom(stateAtom: Atom.Atom<EnvironmentThreadState>) {
  const seen = new Set<string>();
  let previous: EnvironmentThreadState | undefined;
  let activity: { notice: string | undefined; pending: boolean } = {
    notice: undefined,
    pending: false,
  };
  return Atom.make((get) => {
    const state = get(stateAtom);
    const before = previous && Option.getOrNull(previous.data);
    const projection = Option.getOrNull(state.data);
    // Loading history keeps the sequence. A queued run can deliver a new notice below the latest ordinal.
    const delivered = previous && state.sequence > previous.sequence;
    previous = state;
    if (before && projection && sameThreadStructure(before, projection)) return activity;
    let { notice } = activity;
    let pending =
      !!projection &&
      (projection.runtimeRequests.some((request) => request.status === "pending") ||
        pendingGuestMessageCount(projection.thread.guestShare) > 0 ||
        projection.plans.some((plan) => plan.kind === "proposed_plan" && plan.status === "active"));
    for (const item of projection?.turnItems ?? []) {
      pending ||= pendingCard(item);
      if (!actionableNotice(item) || seen.has(item.id)) continue;
      seen.add(item.id);
      if (delivered) notice = item.id;
    }
    activity = { notice, pending };
    return activity;
  });
}

export function handsFreeThread({
  registry,
  commands,
  ref,
  stateAtom,
  shells,
  shellStatus,
  permissionAtom,
  creationSource,
}: {
  registry: AtomRegistry.AtomRegistry;
  commands: Pick<ReturnType<typeof createThreadEnvironmentAtoms>, "startTurn">;
  ref: ScopedThreadRef;
  stateAtom: Atom.Atom<EnvironmentThreadState>;
  shells: Pick<
    ReturnType<typeof createEnvironmentThreadShellAtoms>,
    "threadShellAtom" | "childThreadInputsAtom"
  >;
  shellStatus: Atom.Atom<EnvironmentShellStatus>;
  permissionAtom: Atom.Atom<boolean>;
  creationSource: "mobile" | "web";
}): HandsFreeThread {
  const { environmentId, threadId } = ref;
  const shellAtom = shells.threadShellAtom(ref);
  const childrenAtom = shells.childThreadInputsAtom(ref);
  const eligibility = Atom.make((get) => {
    const state = get(stateAtom);
    const shell = get(shellAtom);
    if (
      !get(permissionAtom) ||
      get(shellStatus) !== "live" ||
      state.status !== "live" ||
      !state.synchronized ||
      !shell ||
      shell.deletedAt ||
      shell.archivedAt ||
      threadHandoffClosesComposer(shell.handoff)
    )
      return "unavailable";
    return shell.source.pendingRuntimeRequest ||
      shell.hasPendingUserInput ||
      shell.hasActionableProposedPlan ||
      (shell.pendingGuestMessageCount ?? 0) > 0 ||
      get(childrenAtom).length > 0
      ? "pending"
      : "ready";
  });

  const activity = handsFreeActivityAtom(stateAtom);
  let announced: string | undefined;
  const live = () => {
    const status = registry.get(eligibility);
    const state = registry.get(stateAtom);
    const projection = Option.getOrNull(state.data);
    if (
      status === "unavailable" ||
      !projection ||
      projection.thread.id !== threadId ||
      projection.thread.deletedAt ||
      projection.thread.archivedAt ||
      threadHandoffClosesComposer(projection.thread.handoff) ||
      isProviderNativeSubagentThread(projection.thread)
    )
      return null;

    const { notice, pending } = registry.get(activity);
    return { projection, pending: status === "pending" || pending, notice };
  };
  const ready = () => {
    const current = live();
    return current && !current.pending && current.notice === announced ? current.projection : null;
  };
  return {
    read: (target) => {
      const current = live();
      if (!current) return null;
      const { projection, pending, notice } = current;
      const fresh = notice !== announced;
      announced = notice;
      return handsFreeTurn(projection, target, pending, fresh);
    },
    subscribe: (listener) => {
      const unwatch = registry.subscribe(activity, listener);
      const unsubscribe = registry.subscribe(eligibility, listener);
      return () => {
        unwatch();
        unsubscribe();
      };
    },
    send: async (messageId, text, signal) => {
      const projection = ready();
      if (!projection || signal.aborted || text.trimStart().startsWith("/")) return false;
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
            resendAfterSocketLoss: false,
            canDispatch: () => !signal.aborted && ready() !== null,
          },
        },
        { signal },
      );
      return result._tag === "Success";
    },
  };
}
