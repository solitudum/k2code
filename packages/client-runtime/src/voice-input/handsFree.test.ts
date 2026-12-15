import {
  DEFAULT_HANDS_FREE_SETTINGS,
  DEFAULT_READ_ALOUD_SETTINGS,
  MessageId,
  NodeId,
  ProviderSessionId,
  RunId,
  RunAttemptId,
  RuntimeRequestId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { initializeGT, mFallback } from "gt-i18n";
import { getMessages } from "gt-i18n/internal";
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

function request(): OrchestrationV2ThreadProjection {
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
        prompt: "private command",
        status: "waiting",
      },
    ],
  };
}

function setup({
  settings = DEFAULT_HANDS_FREE_SETTINGS,
  projection = v2Projection,
  resolve = mFallback,
  locale = "en",
} = {}) {
  vi.useFakeTimers();
  let current: OrchestrationV2ThreadProjection | null = projection;
  let changed = () => {};
  let target: HandsFreeCapture;
  let transcription = Promise.resolve("hello");
  let finishPlayback = () => {};
  const send = vi.fn(async (_id: MessageId, _text: string, _signal: AbortSignal) => true);
  const error = vi.fn();
  const foreground = vi.fn(() => true);
  const transcribe = vi.fn(() => transcription);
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
      prepare: async () => ({ locale, transcribe }),
    }),
    recorder: { uri: "audio", prepareToRecordAsync: async () => {}, record, stop: async () => {} },
    configureRecording: async () => {},
    releaseRecording: release,
    deleteRecording: () => {},
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    readDraft: () => target.readDraft(),
    commitDraft: (...args) => target.commitDraft(...args),
    discardAtLimit: () => true,
    onStateChange: (state) => target.onState(state),
  });
  const controller = new HandsFreeController();
  const start = () =>
    controller.start({
      ownerKey: "env:thread",
      resolve,
      settings: () => settings,
      readAloud: { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system", skipCodeBlocks: false },
      uuid: () => messageId,
      player,
      foreground,
      error,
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
    error,
    foreground,
    transcribe,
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
  const h = setup({ settings: { silenceMs: 1800 } });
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
  h.update({
    ...projection({ ...answer, streaming: true }),
    runs: completed.runs.map((run) => ({ ...run, status: "running" })),
  });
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

const announcement = "A request needs your attention. Review it on screen.";

it("announces once when a runtime request precedes its card and waits for an on-screen resume", async () => {
  const h = setup();
  const pending = request();
  await h.say("hello");
  h.update({ ...pending, turnItems: [] });
  await vi.advanceTimersByTimeAsync(0);
  h.update(pending);
  await h.finishPlayback();
  h.controller.resume();
  expect(h.phase()).toBe("attention");
  expect(h.heard).toEqual([announcement]);
  expect(h.record).toHaveBeenCalledOnce();
  h.update({ ...pending, runtimeRequests: [] });
  expect(h.phase()).toBe("attention");
  h.update(completed);
  expect(h.phase()).toBe("paused");
  expect(h.record).toHaveBeenCalledOnce();
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.controller.stop();
});

const secret = {
  ...baseItem("secret"),
  type: "secret_request",
  label: "Private PIN",
  reason: "Sign in",
  secretStatus: "pending",
} as const;

it("never opens the microphone over a pending secret and discards a late transcript when a link arrives", async () => {
  const h = setup({ projection: { ...v2Projection, turnItems: [secret] } });
  await vi.advanceTimersByTimeAsync(0);
  await h.finishPlayback();
  h.controller.resume();
  expect(h.record).not.toHaveBeenCalled();
  h.update({ ...v2Projection, turnItems: [{ ...secret, secretStatus: "saved" }] });
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  const late = Promise.withResolvers<string>();
  await h.say(late.promise);
  h.update({
    ...v2Projection,
    turnItems: [
      { ...baseItem("link"), type: "link_request", linkStatus: "pending", reason: "Private link" },
    ],
  });
  late.resolve("123456");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.record).toHaveBeenCalledOnce();
  expect(h.heard).toEqual([announcement, announcement]);
  h.controller.stop();
});

it("discards active speech for a pending warning or question even without a runtime request", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  h.level(0.4);
  h.level(0.4, 200);
  h.update({
    ...v2Projection,
    turnItems: [
      {
        ...baseItem("warning"),
        type: "system_notice",
        level: "warning",
        status: "waiting",
        message: "Private",
      },
    ],
  });
  expect(h.input.currentState.phase).toBe("idle");
  h.update({
    ...v2Projection,
    turnItems: [
      {
        ...baseItem("question"),
        type: "user_input_request",
        status: "waiting",
        questions: [],
        requestId,
      },
    ],
  });
  await vi.advanceTimersByTimeAsync(0);
  h.controller.resume();
  expect(h.phase()).toBe("attention");
  expect(h.record).toHaveBeenCalledOnce();
  expect(h.heard).toEqual([announcement]);
  expect(h.transcribe).not.toHaveBeenCalled();
  h.controller.stop();
});

it.each(["no answer", "code only"])("pauses as soon as a run completes with %s", async (output) => {
  const h = setup();
  await h.say("hello");
  const answer: OrchestrationV2TurnItem = {
    ...baseItem("reply"),
    type: "assistant_message",
    messageId: MessageId.make("reply"),
    runId,
    text: "```ts\nprivate()\n```",
    streaming: false,
  };
  h.update({
    ...completed,
    visibleTurnItems: output === "no answer" ? [] : [{ ...v2MessageRow("reply", 1), item: answer }],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("paused");
  expect(h.heard).toEqual([]);
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.controller.stop();
});

it("does not read the replacement reply after a steering restart or attempt change", async () => {
  const h = setup();
  const running: OrchestrationV2ThreadProjection = {
    ...completed,
    runs: completed.runs.map((run) => ({
      ...run,
      activeAttemptId: RunAttemptId.make("first"),
      status: "running",
    })),
  };
  await h.say("hello");
  h.update(running);
  h.update({
    ...running,
    runs: running.runs.map((run) => ({
      ...run,
      userMessageId: MessageId.make("steer"),
      activeAttemptId: RunAttemptId.make("second"),
    })),
  });
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await h.say("again");
  h.update(running);
  h.update({
    ...running,
    runs: running.runs.map((run) => ({ ...run, activeAttemptId: RunAttemptId.make("retry") })),
  });
  expect(h.phase()).toBe("paused");
  expect(h.heard).toEqual([]);
  h.controller.stop();
});

it("discards a transcript if the window loses focus before dispatch", async () => {
  const h = setup();
  const late = Promise.withResolvers<string>();
  await h.say(late.promise);
  h.foreground.mockReturnValue(false);
  late.resolve("private");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBeUndefined();
  expect(h.send).not.toHaveBeenCalled();
});

it("recognizes reserved phrases in English, the UI language and the transcription locale", async () => {
  await initializeGT({
    defaultLocale: "en",
    locales: ["en", "de"],
    loadTranslations: async () => ({
      "59600b5833ece941": "Freisprechmodus beenden",
      b0637a6fb37bb4d2: "Freisprechmodus pausieren",
    }),
  });
  const resolve = await getMessages({ locale: "de", enableI18n: true });
  const h = setup({ resolve });
  await h.say("Pause hands-free mode!");
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await h.say("Stop hands free mode.");
  expect(h.phase()).toBeUndefined();
  h.start();
  await h.say("Freisprechmodus beenden.");
  expect(h.phase()).toBeUndefined();
  expect(h.send).not.toHaveBeenCalled();
  const other = setup({ locale: "de-DE" });
  await other.say("Freisprechmodus pausieren.");
  expect(other.phase()).toBe("paused");
  expect(other.send).not.toHaveBeenCalled();
  other.controller.stop();
});

it("reports the duration limit and discards the truncated recording before transcription", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  await h.input.handleRecorderStatus({
    isFinished: true,
    hasError: false,
    error: null,
    url: "audio",
  });
  expect(h.phase()).toBeUndefined();
  expect(h.error).toHaveBeenCalledWith(
    "Recording reached the five-minute limit. Your message was not sent.",
  );
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.transcribe).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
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
  expect(h.heard).toEqual([announcement]);
  await h.finishPlayback();
  expect(h.phase()).toBe("attention");
  expect(h.send).not.toHaveBeenCalled();
  h.controller.stop();
});
