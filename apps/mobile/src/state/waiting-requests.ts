import type { EnvironmentShellState } from "@t3tools/client-runtime/state/shell";
import type {
  PendingThreadRequests,
  ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import type {
  EnvironmentId,
  OrchestrationV2ShellSnapshot,
  ProviderApprovalDecision,
  RuntimeRequestId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Equal from "effect/Equal";
import { Atom, type AtomRegistry } from "effect/reactivity";

interface WaitingThread {
  readonly key: string;
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly project: string | null;
  readonly createdAt: number;
  readonly approvalId: RuntimeRequestId | null;
}

export interface WaitingRequest extends WaitingThread {
  readonly environment: string | null;
}

export const waitingResponseAtom = Atom.family((_key: string) =>
  Atom.make<"sending" | { readonly error: string } | null>(null),
);

function newestApproval(pending: PendingThreadRequests | null) {
  let newest: ThreadPendingApproval | undefined;
  for (const approval of pending?.approvals ?? []) {
    // ProjectionStore orders ISO timestamps and then request IDs descending, without locale collation.
    if (
      !newest ||
      approval.createdAt > newest.createdAt ||
      (approval.createdAt === newest.createdAt && approval.requestId > newest.requestId)
    ) {
      newest = approval;
    }
  }
  return newest;
}

export function createWaitingRequestAtoms(input: {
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
      const shells = get(threads);
      if (!shells) return null;
      const next: WaitingThread[] = [];
      for (const thread of shells) {
        if (thread.archivedAt || thread.deletedAt) continue;
        const summary = thread.pendingRuntimeRequest;
        const action = thread.pendingBackgroundTasks?.find((task) => task.needsUserAction);
        if (!summary && !action) continue;
        const approvalId =
          summary &&
          summary.kind !== "user_input" &&
          summary.kind !== "auth_refresh" &&
          summary.kind !== "dynamic_tool_call" &&
          !summary.userOnly
            ? summary.id
            : null;
        next.push({
          key: JSON.stringify([environmentId, thread.id, approvalId]),
          thread: { environmentId, threadId: thread.id },
          title: thread.title,
          project: get(projectTitles).get(thread.projectId) ?? null,
          createdAt: summary
            ? DateTime.toEpochMillis(summary.createdAt)
            : action?.needsUserActionAt
              ? Date.parse(action.needsUserActionAt)
              : DateTime.toEpochMillis(thread.updatedAt),
          approvalId,
        });
      }
      return next;
    }).pipe(Atom.withEquality(Equal.equals));
  });

  const inboxAtom = Atom.make((get) => {
    const environments = get(input.environmentsAtom).filter((env) => env.isEnabled);
    const rows: WaitingRequest[] = [];
    const offline: Array<Pick<WorkspaceEnvironment, "environmentId" | "environmentLabel">> = [];
    for (const { environmentId, environmentLabel, connectionState } of environments) {
      const threads = connectionState === "connected" ? get(waitingThreads(environmentId)) : null;
      if (!threads) {
        offline.push({ environmentId, environmentLabel });
        continue;
      }
      const environment = environments.length > 1 ? environmentLabel : null;
      for (const thread of threads) rows.push({ ...thread, environment });
    }
    rows.sort((left, right) => right.createdAt - left.createdAt);
    return { rows, offline };
  }).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("mobile-waiting-requests"));

  const countAtom = inboxAtom.pipe(Atom.map(({ rows }) => rows.length));

  const approvalAtom = Atom.family(({ thread, approvalId }: WaitingRequest) =>
    Atom.make((get): ThreadPendingApproval | "loading" | "unavailable" => {
      const status = get(input.statusAtom(thread));
      if (status === "deleted" || get(input.errorAtom(thread))) return "unavailable";
      if (status !== "live" || get(input.shellStatusAtom(thread.environmentId)) !== "live")
        return "loading";
      const approval = newestApproval(get(input.pendingRequestsAtom(thread)));
      return approval?.requestId === approvalId ? approval : "loading";
    }),
  );

  function beginApproval(
    registry: AtomRegistry.AtomRegistry,
    key: string,
    decision: ProviderApprovalDecision,
    canOperate: boolean,
  ) {
    if (!canOperate || (decision !== "accept" && decision !== "decline")) return;
    const row = registry.get(inboxAtom).rows.find((candidate) => candidate.key === key);
    if (!row?.approvalId) return;
    const approval = registry.get(approvalAtom(row));
    if (
      typeof approval === "string" ||
      approval.responseCapability !== "live" ||
      (approval.requestKind === "command" && !approval.detail) ||
      (approval.options && !approval.options.some((option) => option.decision === decision))
    )
      return;
    const response = waitingResponseAtom(key);
    if (registry.get(response) === "sending") return;
    registry.set(response, "sending");
    return {
      environmentId: row.thread.environmentId,
      input: { threadId: row.thread.threadId, requestId: approval.requestId, decision },
    };
  }

  return { inboxAtom, countAtom, approvalAtom, beginApproval };
}
