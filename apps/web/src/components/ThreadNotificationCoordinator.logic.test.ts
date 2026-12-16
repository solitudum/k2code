import { describe, expect, it, vi } from "vite-plus/test";

import {
  createThreadNotificationGate,
  isSnoozedForNotification,
  RELEASED_COMPLETION_GRACE_MS,
  type ThreadNotificationObservation,
} from "./ThreadNotificationCoordinator.logic";

const working: ThreadNotificationObservation = {
  attention: null,
  requestId: null,
  settled: false,
  completedAt: null,
  backgroundWake: false,
};
const completed = (at: number): ThreadNotificationObservation => ({
  attention: null,
  requestId: null,
  settled: true,
  completedAt: at,
  backgroundWake: false,
});
const waking: ThreadNotificationObservation = { ...working, backgroundWake: true };
const woke = (at: number): ThreadNotificationObservation => ({
  ...completed(at),
  backgroundWake: true,
});
const visible = { archived: false, quiet: false, snoozed: false };
const snoozed = { ...visible, snoozed: true };

function fakeTimers(): Disposable {
  vi.useFakeTimers();
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

function harness() {
  const notify = vi.fn();
  const gate = createThreadNotificationGate<string>(notify);
  let prior: ThreadNotificationObservation | undefined;
  const observe = (next: ThreadNotificationObservation, options = visible) => {
    gate.observe("thread", prior, next, options);
    prior = next;
  };
  return { gate, notify, observe };
}

describe("createThreadNotificationGate", () => {
  it("skips a completion seen while snoozed, but still notifies attention", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1), snoozed);
    observe({ ...completed(1) });
    expect(notify).not.toHaveBeenCalled();
    observe({ ...working, attention: "run-2:approval" }, snoozed);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
  });

  it("keeps quiet failures silent without hiding approvals or input", () => {
    const { notify, observe } = harness();
    const quiet = { ...visible, quiet: true };
    observe(working);
    observe({ ...working, attention: "run:failed" }, quiet);
    observe({ ...working, attention: "run:limited" }, quiet);
    observe({ ...working, attention: "run:approval", requestId: "approval" }, quiet);
    observe({ ...working, attention: "run:input", needsInput: true }, quiet);
    expect(notify.mock.calls).toEqual([
      ["thread", "input"],
      ["thread", "input"],
    ]);
  });

  it("delivers one live maintenance outcome even if no running shell was observed", () => {
    const { gate, notify } = harness();
    const failed = {
      ...working,
      attention: "run:failed",
      maintenanceOutcome: "failed" as const,
      completedAt: 1,
    };
    gate.observe("existing", undefined, failed, visible);
    gate.observe("new", undefined, failed, { ...visible, arrivedLive: true });
    gate.observe("new", failed, failed, visible);
    gate.observe("never", working, { ...failed, maintenanceOutcome: "quiet" }, visible);
    expect(notify.mock.calls).toEqual([["new", "input"]]);
  });

  it("notifies once when an observed maintenance run fails behind the client clock", () => {
    using _timers = fakeTimers();
    vi.setSystemTime(10_000);
    const { observe, notify } = harness();
    const failed = { ...working, completedAt: 9_995, maintenanceOutcome: "failed" as const };
    observe(working);
    observe(failed);
    observe(failed);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
  });

  it("does not replay an evicted maintenance report when other threads finish", () => {
    using _timers = fakeTimers();
    vi.setSystemTime(0);
    const { gate, notify } = harness();
    const live = { ...visible, arrivedLive: true };
    const report = { ...completed(1), maintenanceOutcome: "completed" as const };
    gate.observe("thread", undefined, report, live);
    gate.retain(new Set());
    for (let i = 0; i < 1024; i++) {
      gate.observe(String(i), working, { ...report, maintenanceOutcome: "quiet" }, live);
    }
    gate.observe("thread", undefined, report, live);
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
  });

  it("only announces an approval on first sight if the thread arrived live or is maintenance", () => {
    const { gate, notify } = harness();
    const pending = { ...working, needsInput: true, attention: "approval:a", requestId: "a" };
    const live = { ...visible, quiet: true, arrivedLive: true };
    gate.observe("existing", undefined, pending, { ...live, arrivedLive: false });
    gate.observe("existing", pending, pending, live);
    gate.observe("new", undefined, pending, live);
    gate.observe("new", pending, pending, live);
    gate.observe(
      "scheduled",
      undefined,
      { ...pending, maintenance: true },
      { ...live, arrivedLive: false },
    );
    expect(notify.mock.calls).toEqual([
      ["new", "input"],
      ["scheduled", "input"],
    ]);
  });

  it("notifies a completion immediately and only once", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
    observe({ ...completed(1) });
    observe(working);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("notifies each newer completion immediately", () => {
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    observe(working);
    observe(completed(2));
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
    observe(completed(1));
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("notifies each attention once per stretch and still notifies the subsequent completion", () => {
    const { notify, observe } = harness();
    observe(working);
    const attention = { ...working, attention: "run-1:approval:a", requestId: "a" };
    observe(attention);
    expect(notify.mock.calls).toEqual([["thread", "input"]]);
    observe({ ...attention });
    expect(notify).toHaveBeenCalledTimes(1);
    observe({ ...attention, attention: "run-1:approval:b", requestId: "b" });
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(2);
    observe(working);
    observe(attention);
    expect(notify).toHaveBeenCalledTimes(3);
    const subagent = { ...attention, attention: "run-1:approval:", requestId: null };
    observe(subagent);
    observe(attention);
    observe(subagent);
    expect(notify).toHaveBeenCalledTimes(5);
    observe(working);
    observe(completed(1));
    expect(notify.mock.calls).toEqual([
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "input"],
      ["thread", "completion"],
    ]);
  });

  it("never notifies existing, archived or stopped completions, including when unarchived", () => {
    const { notify, observe } = harness();
    observe(completed(1));
    observe(working);
    observe(completed(2), { ...visible, quiet: true });
    observe(completed(2));
    observe(working);
    observe(completed(3), { ...visible, archived: true });
    observe(completed(3));
    expect(notify).not.toHaveBeenCalled();
    observe(working);
    observe(completed(4));
    expect(notify.mock.calls).toEqual([["thread", "completion"]]);
  });

  it("waits out the grace before notifying a wake's completion, and a final wake replaces it", () => {
    using _timers = fakeTimers();
    const { notify, observe } = harness();
    observe(working);
    observe(completed(1));
    // Held until the monitor left, or completing after it already had: either way unheld here.
    observe(waking);
    observe(woke(2));
    expect(notify).toHaveBeenCalledTimes(1);
    observe(working);
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    observe(completed(3));
    vi.advanceTimersByTime(RELEASED_COMPLETION_GRACE_MS);
    expect(notify.mock.calls).toEqual([
      ["thread", "completion"],
      ["thread", "completion"],
    ]);
  });
});

describe("isSnoozedForNotification", () => {
  const snoozedAt = Date.parse("2026-01-01T11:00:00.000Z");
  const wakeAt = Date.parse("2026-01-01T12:00:00.000Z");
  const thread = {
    snoozedAt: new Date(snoozedAt).toISOString(),
    snoozedUntil: new Date(wakeAt).toISOString(),
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  };
  const later = wakeAt + 60_000;

  it.each([
    ["during the snooze, processed after the wake", thread, wakeAt - 1, later, true],
    ["before the snooze, processed after the wake", thread, snoozedAt - 1, later, false],
  ])("a completion %s is suppressed: %s", (_name, shell, completedAt, now, expected) => {
    expect(isSnoozedForNotification(shell, completedAt, now)).toBe(expected);
  });
});
