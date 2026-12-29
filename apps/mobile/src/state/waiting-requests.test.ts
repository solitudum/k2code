import type {
  PendingThreadRequests,
  ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { makeRawThreadShell } from "../test-fixtures";
import { createWaitingRequestAtoms, waitingResponseAtom } from "./waiting-requests";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const parent = makeRawThreadShell();
const childId = ThreadId.make("child");
const first: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("Z"),
  requestKind: "command",
  detail: "git status",
  responseCapability: "live",
  createdAt: "2026-05-01T01:00:00.000Z",
};
const second = {
  ...first,
  requestId: RuntimeRequestId.make("a"),
  detail: "git diff",
};

function child(approval: ThreadPendingApproval) {
  return makeRawThreadShell({
    id: childId,
    lineage: {
      rootThreadId: parent.id,
      parentThreadId: parent.id,
      relationshipToParent: "subagent",
    },
    pendingRuntimeRequest: {
      id: approval.requestId,
      kind: approval.requestKind,
      createdAt: DateTime.makeUnsafe(approval.createdAt),
    },
  });
}

function setup() {
  const registry = AtomRegistry.make();
  const online = Atom.make(true);
  const shell = Atom.family((_id: EnvironmentId) =>
    Atom.make<{ threads: OrchestrationV2ThreadShell[]; projects: [] } | null>({
      threads: [parent, child(second)],
      projects: [],
    }),
  );
  const details = Atom.family((_id: EnvironmentId) =>
    Atom.make<PendingThreadRequests | null>({ approvals: [first, second], userInputs: [] }),
  );
  const statusAtom = vi.fn(() => Atom.make("live" as const));
  const waiting = createWaitingRequestAtoms({
    environmentsAtom: Atom.make((get) =>
      [local, remote].map((environmentId) => ({
        environmentId,
        environmentLabel: String(environmentId),
        isEnabled: true,
        connectionState:
          environmentId === remote && !get(online) ? ("offline" as const) : ("connected" as const),
      })),
    ),
    snapshotAtom: shell,
    shellStatusAtom: () => Atom.make("live" as const),
    statusAtom,
    errorAtom: () => Atom.make(null),
    pendingRequestsAtom: ({ environmentId, threadId }) => {
      if (threadId !== childId) throw new Error("Read details of an idle thread");
      return details(environmentId);
    },
  });
  registry.mount(waiting.countAtom);
  return {
    ...waiting,
    registry,
    online,
    details,
    shell,
    statusAtom,
    inbox: () => registry.get(waiting.inboxAtom),
    count: () => registry.get(waiting.countAtom),
    [Symbol.dispose]: () => registry.dispose(),
  };
}

it("targets the tapped child once even when another environment reuses both IDs", () => {
  using state = setup();
  const { registry, inbox, beginApproval } = state;
  const row = inbox().rows.find((item) => item.thread.environmentId === remote)!;
  const decide = (decision: "accept" | "decline", allowed = true) =>
    beginApproval(registry, row.key, decision, allowed);

  expect(decide("accept", false)).toBeUndefined();
  expect(decide("accept")).toEqual({
    environmentId: remote,
    input: { threadId: childId, requestId: second.requestId, decision: "accept" },
  });
  expect(decide("decline")).toBeUndefined();
  registry.set(waitingResponseAtom(row.key), { error: "Failed" });
  expect(decide("decline")).toEqual({
    environmentId: remote,
    input: { threadId: childId, requestId: second.requestId, decision: "decline" },
  });
});

it("acts on the shell's exact approval while equal-timestamp detail is stale", () => {
  using state = setup();
  const { registry, inbox, shell, details, approvalAtom, beginApproval } = state;
  const before = inbox().rows.find((row) => row.thread.environmentId === local)!;
  expect(registry.get(approvalAtom(before))).toEqual(second);

  registry.set(shell(local), { threads: [child(first)], projects: [] });
  const after = inbox().rows.find((row) => row.thread.environmentId === local)!;
  expect(registry.get(approvalAtom(after))).toEqual(first);
  expect(beginApproval(registry, before.key, "accept", true)).toBeUndefined();
  registry.set(details(local), { approvals: [], userInputs: [] });
  expect(registry.get(approvalAtom(after))).toBe("loading");
  expect(beginApproval(registry, after.key, "accept", true)).toBeUndefined();
  registry.set(details(local), { approvals: [first], userInputs: [] });
  expect(beginApproval(registry, after.key, "decline", true)).toEqual({
    environmentId: local,
    input: { threadId: childId, requestId: first.requestId, decision: "decline" },
  });
  registry.set(shell(local), { threads: [parent], projects: [] });
  expect(inbox().rows).toHaveLength(1);
});

it("keeps the badge and row while a new shell approval is ahead of detail", () => {
  using state = setup();
  const { registry, shell, inbox, count, details, approvalAtom, beginApproval } = state;
  registry.set(shell(remote), { threads: [], projects: [] });
  expect(count()).toBe(1);
  const newer = {
    ...first,
    requestId: RuntimeRequestId.make("A"),
    createdAt: "2026-05-01T02:00:00.000Z",
  };
  registry.set(shell(local), { threads: [child(newer)], projects: [] });
  const row = inbox().rows[0]!;
  expect(count()).toBe(1);
  expect(state.statusAtom).not.toHaveBeenCalled();
  expect(registry.get(approvalAtom(row))).toBe("loading");
  expect(beginApproval(registry, row.key, "accept", true)).toBeUndefined();
  registry.set(details(local), { approvals: [newer, second], userInputs: [] });
  expect(registry.get(approvalAtom(row))).toEqual(newer);
  expect(count()).toBe(1);
  registry.set(details(remote), null);
  registry.set(shell(remote), { threads: [child(second)], projects: [] });
  expect(count()).toBe(2);
  expect(registry.get(approvalAtom(inbox().rows[1]!))).toBe("loading");
});

it("keeps one thread for concurrent input cards, including a sign-in with no detail", () => {
  using state = setup();
  const { registry, shell, inbox, details, count, beginApproval } = state;
  registry.set(shell(remote), { threads: [], projects: [] });
  const userInputs = [first, second].map(({ requestId, createdAt }) => ({
    requestId,
    createdAt,
    responseCapability: "live" as const,
    dismissible: false,
    questions: [
      { id: "q", header: "Branch", question: "Which branch?", options: [], multiSelect: false },
    ],
  }));
  registry.set(details(local), { approvals: [], userInputs });
  const waiting = makeRawThreadShell({
    id: childId,
    pendingRuntimeRequest: {
      id: second.requestId,
      kind: "user_input",
      createdAt: DateTime.makeUnsafe(second.createdAt),
    },
    pendingBackgroundTasks: [
      { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
    ],
  });
  registry.set(shell(local), { threads: [waiting], projects: [] });
  expect(count()).toBe(1);
  expect(inbox().rows[0]).toMatchObject({ approvalId: null, thread: { threadId: waiting.id } });
  expect(beginApproval(registry, inbox().rows[0]!.key, "accept", true)).toBeUndefined();
  registry.set(details(local), null);
  registry.set(shell(local), {
    threads: [{ ...waiting, pendingRuntimeRequest: null }],
    projects: [],
  });
  expect(count()).toBe(1);
  expect(state.statusAtom).not.toHaveBeenCalled();
});

it("reports disconnected and uncached environments separately from waiting threads", () => {
  using state = setup();
  const { registry, shell, inbox, count, beginApproval } = state;
  const remoteRow = inbox().rows.find((row) => row.thread.environmentId === remote)!;
  registry.set(state.online, false);
  expect(count()).toBe(1);
  expect(inbox().offline).toEqual([{ environmentId: remote, environmentLabel: "remote" }]);
  expect(beginApproval(registry, remoteRow.key, "accept", true)).toBeUndefined();
  registry.set(shell(local), null);
  expect(count()).toBe(0);
  expect(inbox().offline.map((env) => env.environmentLabel)).toEqual(["local", "remote"]);
  registry.set(state.online, true);
  expect(count()).toBe(1);
  expect(inbox().offline.map((env) => env.environmentLabel)).toEqual(["local"]);
});
