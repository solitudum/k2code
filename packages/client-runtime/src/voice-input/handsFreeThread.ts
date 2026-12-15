import {
  AuthOrchestrationOperateScope,
  CommandId,
  MessageId,
  isProviderNativeSubagentThread,
  sessionGrantsScope,
  type AuthSessionState,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadProjection,
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { runAtomCommand } from "../state/runtime.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import type { createEnvironmentThreadDetailAtoms } from "../state/threadDetail.ts";

export type Decision = "accept" | "decline";
export type Request = { key: string; id: RuntimeRequestId; command: string | null };
type Turn = {
  status: OrchestrationV2RunStatus | null;
  answer: string | null;
  request: Request | null;
};
export type HandsFreeThread = {
  read: (messageId: MessageId | null) => Turn | null;
  subscribe: (listener: () => void) => () => void;
  send: (messageId: MessageId, text: string, signal: AbortSignal) => Promise<boolean>;
  respond: (id: RuntimeRequestId, decision: Decision, signal: AbortSignal) => Promise<boolean>;
};

function pendingRequest(
  projection: OrchestrationV2ThreadProjection,
  runId: string | undefined,
): Request | null {
  const pending = projection.runtimeRequests.filter(
    (request) => request.status === "pending" && request.kind !== "dynamic_tool_call",
  );
  const first = pending[0];
  if (!first) return null;
  const item = projection.turnItems.findLast(
    (item) => item.type === "approval_request" && item.requestId === first.id,
  );
  // A provider prompt is untrusted. Only speak exact commands whose whole effect we can name.
  const command =
    pending.length === 1 &&
    first.kind === "command" &&
    first.responseCapability.type === "live" &&
    item?.type === "approval_request" &&
    item.requestKind === "command" &&
    item.runId === runId &&
    !item.fullAccessOverride &&
    !item.reason &&
    !item.pushHooks &&
    !item.appName &&
    item.options === undefined &&
    item.prompt &&
    ["pwd", "ls", "git status", "git diff --stat", "git branch --show-current"].includes(
      item.prompt,
    )
      ? item.prompt
      : null;
  return {
    key: JSON.stringify([
      first.id,
      first.nodeId,
      first.responseCapability,
      first.nativeRequestRef,
      first.providerTurnId,
      first.createdAt,
      item?.id,
      command,
    ]),
    id: first.id,
    command,
  };
}

export function handsFreeTurn(
  projection: OrchestrationV2ThreadProjection,
  messageId: MessageId | null,
): Turn {
  const run = messageId
    ? projection.runs.findLast((run) => run.userMessageId === messageId)
    : undefined;
  const request = pendingRequest(
    projection,
    run?.status === "waiting" || run?.status === "running" ? run.id : undefined,
  );
  if (run?.status !== "completed") return { status: run?.status ?? null, request, answer: null };
  const row = projection.visibleTurnItems.findLast(
    ({ item }) =>
      item.runId === run.id &&
      item.type === "assistant_message" &&
      !item.delivery &&
      (!item.phase || item.phase === "final_answer") &&
      !item.parentItemId,
  );
  const item = row?.item;
  const answer =
    item?.type === "assistant_message" && !item.streaming && item.status === "completed"
      ? item.text
      : null;
  return { status: run.status, request, answer };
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
  commands: Pick<
    ReturnType<typeof createThreadEnvironmentAtoms>,
    "startTurn" | "respondToApproval"
  >,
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
    read: (id) => {
      const projection = live();
      return projection ? handsFreeTurn(projection, id) : null;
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
      if (!projection) return false;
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
    respond: async (requestId, decision, signal) => {
      if (!live()) return false;
      const result = await runAtomCommand(
        registry,
        commands.respondToApproval,
        {
          environmentId,
          input: { threadId, requestId, decision },
        },
        { signal },
      );
      return result._tag === "Success";
    },
  };
}
