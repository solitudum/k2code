import type {
  PendingThreadRequests,
  ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { makeRawThreadShell } from "../test-fixtures";
import {
  beginWaitingApproval,
  createWaitingRequestsAtom,
  waitingResponseAtom,
} from "./waiting-requests";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const first: ThreadPendingApproval = {
  requestId: RuntimeRequestId.make("first"),
  requestKind: "command",
  detail: "git status",
  responseCapability: "live",
  createdAt: "2026-05-01T01:00:00.000Z",
};
const second = {
  ...first,
  requestId: RuntimeRequestId.make("second"),
  detail: "git diff",
  createdAt: "2026-05-01T02:00:00.000Z",
};
const thread = makeRawThreadShell({
  pendingRuntimeRequest: {
    id: second.requestId,
    kind: second.requestKind,
    createdAt: DateTime.makeUnsafe(second.createdAt),
  },
});

function setup() {
  const registry = AtomRegistry.make();
  const online = Atom.make(true);
  const shell = Atom.make({
    threads: [thread, makeRawThreadShell({ id: ThreadId.make("idle") })],
    projects: [],
  });
  const details = Atom.family((_id: EnvironmentId) =>
    Atom.make<PendingThreadRequests>({
      approvals: [first, second],
      userInputs: [],
    }),
  );
  const requests = createWaitingRequestsAtom({
    environmentsAtom: Atom.make((get) =>
      [local, remote].map((environmentId) => ({
        environmentId,
        environmentLabel: String(environmentId),
        isEnabled: true,
        connectionState:
          environmentId === remote && !get(online) ? ("offline" as const) : ("connected" as const),
      })),
    ),
    snapshotAtom: () => shell,
    shellStatusAtom: () => Atom.make("live" as const),
    statusAtom: () => Atom.make("live" as const),
    errorAtom: () => Atom.make(null),
    pendingRequestsAtom: ({ environmentId, threadId }) => {
      if (threadId !== thread.id) throw new Error("Read details of an idle thread");
      return details(environmentId);
    },
  });
  registry.mount(requests);
  return { registry, requests, online, details, shell };
}

it("targets only the tapped approval, including when another environment reuses both IDs", () => {
  const { registry, requests, online } = setup();
  const rows = registry.get(requests);
  const selected = rows.find(
    (row) => row.thread.environmentId === remote && row.approval?.requestId === first.requestId,
  )!;
  const decide = (decision: "accept" | "decline", allowed = true) =>
    beginWaitingApproval(registry, requests, selected.key, decision, allowed);

  expect(decide("accept", false)).toBeUndefined();
  registry.set(online, false);
  expect(registry.get(requests).find((row) => row.key === selected.key)?.status).toBe(
    "unavailable",
  );
  expect(decide("accept")).toBeUndefined();
  registry.set(online, true);
  expect(decide("accept")).toEqual({
    environmentId: remote,
    input: { threadId: thread.id, requestId: first.requestId, decision: "accept" },
  });
  expect(decide("decline")).toBeUndefined();
  registry.set(waitingResponseAtom(selected.key), { error: "Failed" });
  expect(decide("decline")).toEqual({
    environmentId: remote,
    input: { threadId: thread.id, requestId: first.requestId, decision: "decline" },
  });
  registry.dispose();
});

it("drops externally resolved requests without redirecting a stale tap to the next one", () => {
  const { registry, requests, details, shell } = setup();
  const removed = registry
    .get(requests)
    .find(
      (row) => row.thread.environmentId === local && row.approval?.requestId === first.requestId,
    )!;
  registry.set(details(local), {
    approvals: [second],
    userInputs: [
      {
        requestId: RuntimeRequestId.make("input"),
        responseCapability: "live",
        dismissible: false,
        createdAt: "2026-05-01T03:00:00.000Z",
        questions: [
          { id: "q", header: "Branch", question: "Which branch?", options: [], multiSelect: false },
        ],
      },
    ],
  });
  const current = registry.get(requests);
  expect(current.map((row) => row.question ?? row.approval?.detail)).toEqual([
    "Which branch?",
    "git diff",
    "git diff",
    "git status",
  ]);
  expect(beginWaitingApproval(registry, requests, removed.key, "accept", true)).toBeUndefined();
  expect(beginWaitingApproval(registry, requests, current[0]!.key, "accept", true)).toBeUndefined();
  const newestRemote = current.find(
    (row) => row.thread.environmentId === remote && row.approval?.requestId === second.requestId,
  )!;
  registry.set(shell, {
    threads: [
      {
        ...thread,
        pendingRuntimeRequest: {
          id: first.requestId,
          kind: first.requestKind,
          createdAt: DateTime.makeUnsafe(first.createdAt),
        },
      },
    ],
    projects: [],
  });
  expect(
    beginWaitingApproval(registry, requests, newestRemote.key, "accept", true),
  ).toBeUndefined();
  registry.set(shell, { threads: [{ ...thread, pendingRuntimeRequest: null }], projects: [] });
  expect(registry.get(requests)).toEqual([]);
  expect(beginWaitingApproval(registry, requests, current[1]!.key, "accept", true)).toBeUndefined();
  registry.dispose();
});
