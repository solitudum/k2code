import {
  AuthOrchestrationOperateScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@t3tools/contracts/auth";
import type { MessageId, ThreadId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { pendingGuestMessageCount } from "@t3tools/contracts/guestShare";
import {
  handsFreeCommandId,
  HandsFreeAttentionRequired,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
import { hasHttpMcpServer } from "@t3tools/shared/agentTools";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { HandsFreeRefusal } from "./handsFreeRefusals.ts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { parseThreadKey, threadKey } from "../state/entities.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";
import { runAtomCommand } from "../state/runtime.ts";
import type { EnvironmentShellStatus } from "../state/shell.ts";
import type { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import { sameThreadStructure } from "../state/threadDetail.ts";
import type { createEnvironmentThreadShellAtoms } from "../state/threadShell.ts";
import type { EnvironmentThreadState } from "../state/threadState.ts";

export type HandsFreeTurn = {
  messageId: MessageId;
  runId?: RunId;
  attemptId?: RunAttemptId;
  unconfirmed?: true;
};

type Turn = {
  pending: boolean | "mcp_sign_in";
  notice: boolean;
  mcpSignIn?: boolean;
  target: HandsFreeTurn | null;
  status: OrchestrationV2RunStatus | "superseded" | null;
  answer: string | null;
};

export type HandsFreeThread = {
  read: (target: HandsFreeTurn | null) => Turn | null;
  subscribe: (listener: () => void) => () => void;
  send: (
    messageId: MessageId,
    text: string,
    signal: AbortSignal,
  ) => Promise<"accepted" | "cancelled" | "uncertain" | HandsFreeRefusal>;
  reconcile: (messageId: MessageId) => Promise<"accepted" | "rejected" | "uncertain">;
};

const isAttentionRequired = Schema.is(HandsFreeAttentionRequired);

function refusal(error: unknown, dispatched: boolean): HandsFreeRefusal | undefined {
  if (isAttentionRequired(error)) return error.reason;
  if (Predicate.isTagged(error, "EnvironmentAuthorizationError")) return "permission";
  if (Predicate.isTagged(error, "ThreadManagementProviderInstanceDisabledError"))
    return "provider_disabled";
  if (
    !dispatched &&
    (Schema.isSchemaError(error) ||
      Predicate.isTagged(error, "ValidationError") ||
      Predicate.isTagged(error, "DecodeError"))
  )
    return "invalid_message";
  if (Predicate.isTagged(error, "OrchestrationV2DispatchCommandError") && "cause" in error) {
    return refusal(error.cause, dispatched);
  }
  return undefined;
}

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
    case "error":
    case "approval_request":
    case "user_input_request":
      break;
    default:
      return false;
  }
  return item.status === "pending" || item.status === "waiting" || item.status === "running";
}

function handsFreeTurn(
  projection: OrchestrationV2ThreadProjection,
  target: HandsFreeTurn | null,
  pending: Turn["pending"],
  notice: boolean,
  signIns: ReadonlySet<RunId>,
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
  const turn = { ...idle, target: matched, status: run.status, mcpSignIn: signIns.has(run.id) };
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

export function handsFreeSupportedAtom(config: Atom.Atom<ServerConfig | null>) {
  return Atom.make((get) => get(config)?.environment.capabilities.handsFreeDispatch === true);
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

export function createHandsFreeMcpAtom(
  server: Pick<ReturnType<typeof createServerEnvironmentAtoms>, "settingsValueAtom">,
  shells: Pick<ReturnType<typeof createEnvironmentThreadShellAtoms>, "environmentThreadIndexAtom">,
) {
  const family = Atom.family((key: string) => {
    const ref = parseThreadKey(key);
    return Atom.make((get) => {
      const settings = get(server.settingsValueAtom(ref.environmentId));
      if (
        !settings ||
        (Object.keys(settings.mcpServers).length === 0 &&
          !Object.values(settings.projectSettingsOverrides).some((project) => project.mcpServers))
      )
        return false;
      const threads = get(shells.environmentThreadIndexAtom(ref.environmentId));
      const owner = threads.get(ref.threadId);
      if (!owner || owner.deletedAt) return false;
      if (hasHttpMcpServer(settings, owner.projectId, owner.toolOverrides)) return true;
      for (const thread of threads.values()) {
        if (
          thread.id === owner.id ||
          thread.deletedAt ||
          thread.lineage.rootThreadId !== owner.lineage.rootThreadId ||
          (thread.projectId === owner.projectId &&
            thread.toolOverrides?.mcpServers === owner.toolOverrides?.mcpServers) ||
          !hasHttpMcpServer(settings, thread.projectId, thread.toolOverrides)
        )
          continue;
        if (thread.lineage.rootThreadId === owner.id) return true;
        const seen = new Set<ThreadId>();
        let parent = thread.lineage.parentThreadId;
        while (parent && !seen.has(parent)) {
          if (parent === owner.id) return true;
          seen.add(parent);
          parent = threads.get(parent)?.lineage.parentThreadId ?? null;
        }
      }
      return false;
    });
  });
  return (ref: ScopedThreadRef) => family(threadKey(ref));
}

function handsFreeActivityAtom(stateAtom: Atom.Atom<EnvironmentThreadState>) {
  const seen = new Set<string>();
  const signIns = new Set<RunId>();
  let previous: EnvironmentThreadState | undefined;
  let activity = {
    signIns,
    notice: undefined as string | undefined,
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
      if (item.type === "system_notice" && item.mcpSignIn) {
        if (item.runId) signIns.add(item.runId);
        continue;
      }
      pending ||= pendingCard(item);
      if (item.type !== "error" && (item.type !== "system_notice" || item.level === "info"))
        continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (delivered) notice = item.id;
    }
    activity = { notice, pending, signIns };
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
  supportedAtom,
  mcpSignInAtom,
  creationSource,
}: {
  registry: AtomRegistry.AtomRegistry;
  commands: Pick<ReturnType<typeof createThreadEnvironmentAtoms>, "startTurn"> & {
    reconcileHandsFree: Pick<
      ReturnType<typeof createThreadEnvironmentAtoms>["reconcileHandsFree"],
      "label" | "run"
    >;
  };
  mcpSignInAtom: Atom.Atom<boolean>;
  supportedAtom: Atom.Atom<boolean>;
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
  const activity = handsFreeActivityAtom(stateAtom);
  const eligibility = Atom.make((get) => {
    const state = get(stateAtom);
    const shell = get(shellAtom);
    if (
      !get(supportedAtom) ||
      !get(permissionAtom) ||
      get(shellStatus) !== "live" ||
      state.status !== "live" ||
      !state.synchronized ||
      !shell ||
      shell.deletedAt ||
      shell.archivedAt ||
      (shell.handoff && shell.handoff.state !== "failed")
    )
      return "unavailable";
    if (get(mcpSignInAtom)) return "mcp_sign_in";
    return shell.source.pendingRuntimeRequest ||
      shell.hasPendingUserInput ||
      shell.hasActionableProposedPlan ||
      (shell.pendingGuestMessageCount ?? 0) > 0 ||
      get(childrenAtom).length > 0
      ? "pending"
      : "ready";
  });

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
      (projection.thread.handoff && projection.thread.handoff.state !== "failed") ||
      isProviderNativeSubagentThread(projection.thread)
    )
      return null;

    const { notice, pending, signIns } = registry.get(activity);
    return {
      projection,
      signIns,
      pending: status === "mcp_sign_in" ? status : pending || status === "pending",
      notice,
    } as const;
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
      return handsFreeTurn(projection, target, pending, fresh, current.signIns);
    },
    subscribe: (listener) => {
      const unwatch = registry.subscribe(activity, listener);
      const unsubscribe = registry.subscribe(eligibility, listener);
      return () => {
        unwatch();
        unsubscribe();
      };
    },
    reconcile: async (messageId) => {
      const lookup = new AbortController();
      // oxlint-disable-next-line effecttsgo/global-timers -- The controller also runs outside an Effect runtime.
      const deadline = setTimeout(() => lookup.abort(), 12_000);
      const result = await runAtomCommand(
        registry,
        commands.reconcileHandsFree,
        { environmentId, input: { threadId, messageId } },
        { signal: lookup.signal, reportFailure: false },
      ).finally(() => clearTimeout(deadline));
      return result._tag === "Success" ? result.value : "uncertain";
    },
    send: async (messageId, text, signal) => {
      const projection = ready();
      if (!projection || signal.aborted || text.trimStart().startsWith("/")) return "cancelled";
      // Only cancel the wait for the serial lane. Once sent, keep the acknowledgement alive across Pause.
      const waiting = new AbortController();
      const cancel = () => waiting.abort();
      signal.addEventListener("abort", cancel, { once: true });
      let dispatched = false;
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
            commandId: handsFreeCommandId(messageId),
            message: { messageId, role: "user", text, attachments: [] },
            handsFree: {
              beforeDispatch: () => {
                if (signal.aborted || !ready()) return false;
                signal.removeEventListener("abort", cancel);
                dispatched = true;
                return true;
              },
            },
          },
        },
        { signal: waiting.signal, reportFailure: false },
      );
      signal.removeEventListener("abort", cancel);
      if (result._tag === "Success") return "accepted";
      const rejected = refusal(Cause.squash(result.cause), dispatched);
      if (rejected) return rejected;
      return dispatched ? "uncertain" : "cancelled";
    },
  };
}
