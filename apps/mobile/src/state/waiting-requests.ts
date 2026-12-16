import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import type {
  EnvironmentId,
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2ShellSnapshot,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { Atom, type AtomRegistry } from "effect/reactivity";

interface WaitingThread {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly project: string | null;
  readonly summary: OrchestrationV2PendingRuntimeRequestSummary;
}

export interface WaitingRequest extends Omit<WaitingThread, "summary"> {
  readonly key: string;
  readonly environment: string | null;
  readonly createdAt: string;
  readonly status: "live" | "loading" | "unavailable";
  readonly kind: "approval" | "input";
  readonly approval?: ThreadPendingApproval;
  readonly question?: string;
  readonly userOnlyRequestId?: RuntimeRequestId;
}

export const waitingResponseAtom = Atom.family((_key: string) =>
  Atom.make<"sending" | { readonly error: string } | null>(null),
);

export function createWaitingRequestsAtom(input: {
  readonly environmentsAtom: Atom.Atom<
    ReadonlyArray<
      Pick<
        WorkspaceEnvironment,
        "environmentId" | "environmentLabel" | "connectionState" | "isEnabled"
      >
    >
  >;
  readonly snapshotAtom: (
    id: EnvironmentId,
  ) => Atom.Atom<Pick<OrchestrationV2ShellSnapshot, "threads" | "projects"> | null>;
  readonly shellStatusAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentShellState["status"]>;
  readonly statusAtom: (thread: ScopedThreadRef) => Atom.Atom<EnvironmentThreadState["status"]>;
  readonly errorAtom: (thread: ScopedThreadRef) => Atom.Atom<string | null>;
  readonly pendingRequestsAtom: (
    thread: ScopedThreadRef,
  ) => Atom.Atom<PendingThreadRequests | null>;
}) {
  const waitingThreads = Atom.family((environmentId: EnvironmentId) => {
    const snapshot = input.snapshotAtom(environmentId);
    const threads = snapshot.pipe(Atom.map((value) => value?.threads));
    const projectTitles = snapshot.pipe(
      Atom.map((value) => value?.projects),
      Atom.map((projects) => new Map(projects?.map((project) => [project.id, project.title]))),
    );
    return Atom.make((get) => {
      const next: WaitingThread[] = [];
      for (const thread of get(threads) ?? []) {
        const summary = thread.pendingRuntimeRequest;
        if (!summary || thread.archivedAt || thread.deletedAt) continue;
        next.push({
          thread: { environmentId, threadId: thread.id },
          title: thread.title,
          project: get(projectTitles).get(thread.projectId) ?? null,
          summary,
        });
      }
      const previous = Option.getOrUndefined(get.self<WaitingThread[]>());
      return previous && Equal.equals(previous, next) ? previous : next;
    });
  });

  return Atom.make((get) => {
    const environments = get(input.environmentsAtom).filter((env) => env.isEnabled);
    const rows: WaitingRequest[] = [];
    for (const env of environments) {
      const { environmentId } = env;
      for (const { thread, title, project, summary } of get(waitingThreads(environmentId))) {
        // The shell names one request. Only waiting threads need their full set and prompts.
        const pending = get(input.pendingRequestsAtom(thread));
        const detailStatus = get(input.statusAtom(thread));
        if (detailStatus === "deleted") continue;
        const status =
          env.connectionState !== "connected" || get(input.errorAtom(thread))
            ? "unavailable"
            : get(input.shellStatusAtom(environmentId)) === "live" && detailStatus === "live"
              ? "live"
              : "loading";
        const base = {
          thread,
          title,
          project,
          status,
          environment: environments.length > 1 ? env.environmentLabel : null,
        } as const;
        const key = (id: string) => JSON.stringify([environmentId, thread.threadId, id]);
        // The shell names the newest approval ahead of questions. Its update can beat
        // the detail stream when another device answers that approval.
        const internal = summary.kind === "auth_refresh" || summary.kind === "dynamic_tool_call";
        const newest = pending?.approvals.find((request) => request.requestId === summary.id);
        for (const approval of pending?.approvals ?? []) {
          if (!internal && status === "live" && (!newest || approval.createdAt > newest.createdAt))
            continue;
          const id = key(approval.requestId);
          get.mount(waitingResponseAtom(id));
          rows.push({
            ...base,
            kind: "approval",
            key: id,
            createdAt: approval.createdAt,
            approval,
          });
        }
        for (const request of pending?.userInputs ?? []) {
          rows.push({
            ...base,
            kind: "input",
            key: key(request.requestId),
            createdAt: request.createdAt,
            question: request.questions.map((item) => item.question).join("\n"),
          });
        }
        if (
          (summary.userOnly || status !== "live") &&
          !internal &&
          !newest &&
          !pending?.userInputs.some((item) => item.requestId === summary.id)
        ) {
          rows.push({
            ...base,
            kind: summary.kind === "user_input" ? "input" : "approval",
            key: key(summary.id),
            createdAt: DateTime.formatIso(summary.createdAt),
            ...(summary.userOnly ? { userOnlyRequestId: summary.id } : {}),
          });
        }
      }
    }
    return rows.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }).pipe(Atom.withLabel("mobile-waiting-requests"));
}

export function beginWaitingApproval(
  registry: AtomRegistry.AtomRegistry,
  requests: Atom.Atom<ReadonlyArray<WaitingRequest>>,
  key: string,
  decision: ProviderApprovalDecision,
  canOperate: boolean,
) {
  if (!canOperate || (decision !== "accept" && decision !== "decline")) return;
  const row = registry.get(requests).find((candidate) => candidate.key === key);
  const approval = row?.approval;
  if (
    row?.status !== "live" ||
    approval?.responseCapability !== "live" ||
    (approval.requestKind === "command" && !approval.detail) ||
    (approval.options && !approval.options.some((option) => option.decision === decision))
  )
    return;
  const response = waitingResponseAtom(key);
  if (registry.get(response) === "sending") return;
  // Keep the lock through success until the live projection removes this exact request.
  registry.set(response, "sending");
  return {
    environmentId: row.thread.environmentId,
    input: { threadId: row.thread.threadId, requestId: approval.requestId, decision },
  };
}
