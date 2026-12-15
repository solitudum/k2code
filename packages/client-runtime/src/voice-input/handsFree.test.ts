import {
  DEFAULT_HANDS_FREE_SETTINGS,
  DEFAULT_READ_ALOUD_SETTINGS,
  MessageId,
  NodeId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { mFallback } from "gt-i18n";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { HandsFreeController, type HandsFreeCapture } from "./handsFree.ts";
import { handsFreeTurn } from "./handsFreeThread.ts";
import { createReadAloudController } from "../readAloud.ts";
import {
  v2MessageRow,
  v2Now,
  v2Projection,
  v2ThreadId,
} from "../state/orchestrationV2TestFixtures.ts";
import { VoiceInputController, resetVoiceInputGlobalsForTests } from "./controller.ts";

const messageId = MessageId.make("voice-message");
const runId = RunId.make("submitted");
const requestId = RuntimeRequestId.make("approval");
const completed: OrchestrationV2ThreadProjection = {
  ...v2Projection,
  runs: [
    {
      id: runId,
      userMessageId: messageId,
      threadId: v2ThreadId,
      status: "completed",
      ordinal: 1,
      providerInstanceId: v2Projection.thread.providerInstanceId,
      modelSelection: v2Projection.thread.modelSelection,
      providerThreadId: null,
      rootNodeId: null,
      activeAttemptId: null,
      requestedAt: v2Now,
      startedAt: v2Now,
      completedAt: v2Now,
      checkpointId: null,
      contextHandoffId: null,
    },
  ],
};

function baseItem(text: string) {
  const { item } = v2MessageRow(text, 1);
  if (item.type !== "user_message") throw new Error("Expected a user message");
  return item;
}

function request(command = "git status"): OrchestrationV2ThreadProjection {
  return {
    ...completed,
    runs: completed.runs.map((run) => ({ ...run, status: "waiting" })),
    runtimeRequests: [
      {
        id: requestId,
        kind: "command",
        status: "pending",
        nodeId: NodeId.make("node"),
        responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
        nativeRequestRef: null,
        providerTurnId: null,
        createdAt: v2Now,
        resolvedAt: null,
      },
    ],
    turnItems: [
      {
        ...baseItem("request"),
        type: "approval_request",
        requestKind: "command",
        requestId,
        runId,
        prompt: command,
      },
    ],
  };
}

function setup(settings = DEFAULT_HANDS_FREE_SETTINGS) {
  vi.useFakeTimers();
  let current: OrchestrationV2ThreadProjection | null = v2Projection;
  let changed = () => {};
  let target: HandsFreeCapture;
  let transcription = Promise.resolve("hello");
  let finishPlayback = () => {};
  const send = vi.fn(async (_id: MessageId, _text: string, _signal: AbortSignal) => true);
  const respond = vi.fn(async () => true);
  const heard: string[] = [];
  const player = createReadAloudController(async (text) => {
    const done = Promise.withResolvers<void>();
    finishPlayback = done.resolve;
    return {
      play: async () => {
        heard.push(text);
      },
      pause: () => {},
      stop: done.resolve,
      finished: done.promise,
    };
  });
  const record = vi.fn();
  const release = vi.fn(async () => {});
  const input = new VoiceInputController({
    getTranscriber: () => ({
      prepare: async () => ({ locale: "en", transcribe: () => transcription }),
    }),
    recorder: { uri: "audio", prepareToRecordAsync: async () => {}, record, stop: async () => {} },
    configureRecording: async () => {},
    releaseRecording: release,
    deleteRecording: () => {},
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    readDraft: () => target.readDraft(),
    commitDraft: (text) => target.commitDraft(text),
    onStateChange: (state) => target.onState(state),
  });
  const controller = new HandsFreeController();
  const start = () =>
    controller.start({
      ownerKey: "env:thread",
      resolve: mFallback,
      settings: () => settings,
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system", skipCodeBlocks: false },
      uuid: () => messageId,
      player,
      foreground: () => true,
      error: vi.fn(),
      capture: (next) => {
        target = next;
        return input.start();
      },
      finish: () => input.stop(),
      cancel: () => input.cancel(),
      thread: {
        read: (id) => (current ? handsFreeTurn(current, id) : null),
        subscribe: (callback) => {
          changed = callback;
          return () => {
            changed = () => {};
          };
        },
        send,
        respond,
      },
    });
  start();
  const level = (value: number, duration = 0) => {
    vi.advanceTimersByTime(duration);
    target.onLevel(value);
  };
  const say = async (text: string | Promise<string>) => {
    await vi.advanceTimersByTimeAsync(0);
    transcription = Promise.resolve(text);
    level(0.3);
    level(0.3, 200);
    level(0, settings.silenceMs);
    await vi.advanceTimersByTimeAsync(0);
  };
  return {
    input,
    controller,
    start,
    level,
    say,
    heard,
    send,
    respond,
    record,
    release,
    player,
    phase: () => controller.getSnapshot()?.phase,
    update: (next: typeof current) => {
      current = next;
      changed();
    },
    finishPlayback: async () => {
      finishPlayback();
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

afterEach(() => {
  resetVoiceInputGlobalsForTests();
  vi.useRealTimers();
});

it("ignores noise and short pauses, then reads only the matching final answer once before reopening the microphone", async () => {
  const h = setup({ ...DEFAULT_HANDS_FREE_SETTINGS, silenceMs: 1800 });
  await vi.advanceTimersByTimeAsync(0);
  h.level(0.6);
  h.level(0, 50);
  h.level(0, 2000);
  h.level(0.4);
  h.level(0.4, 220);
  h.level(0, 1799);
  expect(h.release).not.toHaveBeenCalled();
  h.level(0.4);
  h.level(0, 1800);
  h.level(0, 100);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.send).toHaveBeenCalledExactlyOnceWith(messageId, "hello", expect.any(AbortSignal));
  const row = v2MessageRow("reply", 1);
  const answer: OrchestrationV2TurnItem = {
    ...baseItem("reply"),
    type: "assistant_message",
    runId,
    phase: "final_answer",
    streaming: false,
    text: "Done. `private()`\n\n```ts\nmore()\n```",
    messageId: MessageId.make("reply"),
  };
  const projection = (item: OrchestrationV2TurnItem) => ({
    ...completed,
    visibleTurnItems: [
      { ...row, item },
      { ...row, item: { ...answer, phase: "commentary" as const, text: "working" } },
      { ...row, item: { ...answer, runId: RunId.make("other"), text: "other" } },
    ],
  });
  h.update(projection({ ...answer, streaming: true }));
  expect(h.phase()).toBe("thinking");
  h.update(projection(answer));
  h.update(projection(answer));
  await vi.advanceTimersByTimeAsync(0);
  expect(h.heard).toEqual(["Done."]);
  expect(h.record).toHaveBeenCalledOnce();
  await h.finishPlayback();
  h.update(projection(answer));
  expect(h.phase()).toBe("listening");
  expect(h.record).toHaveBeenCalledTimes(2);
  expect(h.heard).toEqual(["Done."]);
  h.controller.stop();
});

it("discards interrupted or stale audio and releases the microphone on inactivity, permission loss and a spoken stop", async () => {
  const h = setup();
  const late = Promise.withResolvers<string>();
  await h.say(late.promise);
  h.controller.pause();
  late.resolve("do not send");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(h.phase()).toBeUndefined();
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  await h.input.interruptRecording();
  expect(h.phase()).toBeUndefined();
  h.start();
  await h.say("Stop hands free mode.");
  expect(h.phase()).toBeUndefined();
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  h.update(null);
  expect(h.input.currentState.phase).toBe("idle");
  expect(h.send).not.toHaveBeenCalled();
});

it("pauses for visual review by default and never reopens capture after interrupted speech", async () => {
  const h = setup();
  await h.say("hello");
  h.update(request());
  await h.finishPlayback();
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  h.player.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBeUndefined();
  expect(h.record).toHaveBeenCalledOnce();
  expect(h.respond).not.toHaveBeenCalled();
});

it("requires two fresh recordings for one live request and never sends a decision as a chat message", async () => {
  const h = setup({ ...DEFAULT_HANDS_FREE_SETTINGS, voiceApproval: true });
  await h.say("hello");
  h.update(request());
  h.update(request());
  await h.finishPlayback();
  expect(h.phase()).toBe("decision");
  await h.say("Approve.");
  expect(h.respond).not.toHaveBeenCalled();
  await h.finishPlayback();
  expect(h.phase()).toBe("confirmation");
  await h.say("Confirm approval.");
  h.update(request());
  expect(h.respond).toHaveBeenCalledExactlyOnceWith(requestId, "accept", expect.any(AbortSignal));
  expect(h.send).toHaveBeenCalledOnce();
  expect(h.heard).toHaveLength(2);
  h.controller.stop();
});

it("invalidates confirmation when another device changes the request and keeps sensitive prompts off the speaker", async () => {
  const h = setup({ ...DEFAULT_HANDS_FREE_SETTINGS, voiceApproval: true });
  await h.say("hello");
  h.update(request());
  await h.finishPlayback();
  await h.say("Decline");
  await h.finishPlayback();
  const late = Promise.withResolvers<string>();
  await h.say(late.promise);
  h.update(request("https://example.com/secret"));
  late.resolve("Confirm decline");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await h.finishPlayback();
  expect(h.phase()).toBe("paused");
  expect(h.heard.join(" ")).not.toContain("secret");
  expect(h.respond).not.toHaveBeenCalled();
  h.controller.stop();
});

it("keeps listening through sustained speech and discards empty transcriptions", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(59_000);
  h.level(0.4);
  h.level(0.4, 250);
  h.level(0.4, 1000);
  expect(h.phase()).toBe("listening");
  await h.say("   ");
  expect(h.phase()).toBeUndefined();
  expect(h.send).not.toHaveBeenCalled();
  expect(h.release).toHaveBeenCalledOnce();
});

it("does not accept a combined spoken decision and confirmation or read a warning", async () => {
  const h = setup({ ...DEFAULT_HANDS_FREE_SETTINGS, voiceApproval: true });
  await h.say("hello");
  const pending = request();
  h.update(pending);
  await h.finishPlayback();
  await h.say("Approve, confirm approval.");
  expect(h.phase()).toBe("paused");
  h.update({
    ...pending,
    turnItems: pending.turnItems.map((item) => ({ ...item, reason: "Private warning" })),
  });
  h.controller.resume();
  await h.finishPlayback();
  expect(h.phase()).toBe("paused");
  expect(h.heard.at(-1)).toBe("A request needs your attention. Review it on screen.");
  expect(h.respond).not.toHaveBeenCalled();
  expect(h.send).toHaveBeenCalledOnce();
  h.controller.stop();
});

it("checks the voice approval preference again before accepting confirmation", async () => {
  const settings = { ...DEFAULT_HANDS_FREE_SETTINGS, voiceApproval: true };
  const h = setup(settings);
  await h.say("hello");
  h.update(request());
  await h.finishPlayback();
  await h.say("Approve");
  await h.finishPlayback();
  settings.voiceApproval = false;
  await h.say("Confirm approval");
  expect(h.phase()).toBe("paused");
  expect(h.respond).not.toHaveBeenCalled();
  expect(h.send).toHaveBeenCalledOnce();
  h.controller.stop();
});

it("waits for the recorder to release the audio session before announcing a new request", async () => {
  const h = setup();
  const released = Promise.withResolvers<void>();
  h.release.mockImplementationOnce(() => released.promise);
  await vi.advanceTimersByTimeAsync(0);
  h.update(request());
  await vi.advanceTimersByTimeAsync(0);
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.heard).toEqual([]);
  released.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.heard).toEqual(["A request needs your attention. Review it on screen."]);
  await h.finishPlayback();
  expect(h.phase()).toBe("paused");
  expect(h.send).not.toHaveBeenCalled();
  h.controller.stop();
});
