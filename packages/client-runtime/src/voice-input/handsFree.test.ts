import {
  EnvironmentAuthorizationError,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import {
  EnvironmentId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  NodeId,
  ProviderSessionId,
  RunId,
  RunAttemptId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2DispatchCommandError,
  OrchestrationV2RpcSchemas,
  handsFreeCommandId,
  HandsFreeAttentionRequired,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { DEFAULT_HANDS_FREE_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { initializeGT, mSource } from "gt-i18n";
import { getMessages } from "gt-i18n/internal";
import { afterEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { errorDisplayMessage } from "../errors/translatable.ts";
import { HandsFreeController, handsFreeCopy, type HandsFreeCapture } from "./handsFree.ts";
import { createHandsFreeMcpAtom, handsFreeThread } from "./handsFreeThread.ts";
import { scopeThreadShell, type EnvironmentThreadShell } from "../state/models.ts";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "../state/threadState.ts";
import type { EnvironmentShellStatus } from "../state/shell.ts";
import { createReadAloudController } from "../readAloud.ts";
import {
  v2MessageRow,
  v2Now,
  v2Project,
  v2Projection,
  v2ThreadId,
  v2ThreadShell,
} from "../state/orchestrationV2TestFixtures.ts";
import { VoiceInputController, resetVoiceInputGlobalsForTests } from "./controller.ts";

const messageId = MessageId.make("voice-message");
const runId = RunId.make("submitted");
const requestId = RuntimeRequestId.make("approval");
const environmentId = EnvironmentId.make("voice");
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
  resolve = mSource,
  locale = "en",
  shell = v2ThreadShell,
  synchronized = true,
  shellStatus = "live" as EnvironmentShellStatus,
  supported = true,
  reject = undefined as unknown,
} = {}) {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  onTestFinished(() => registry.dispose());
  const state = Atom.make<EnvironmentThreadState>({
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    synchronized,
    data: Option.some(projection),
  });
  registry.mount(state);
  const owner = Atom.make(scopeThreadShell(environmentId, shell));
  const children = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
  const relatives = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);
  const index = Atom.make(
    (get) => new Map([get(owner).source, ...get(relatives)].map((thread) => [thread.id, thread])),
  );
  const shellSync = Atom.make(shellStatus);
  const capability = Atom.make(supported);
  const serverSettings = Atom.make(DEFAULT_SERVER_SETTINGS);
  const mcpSignInAtom = createHandsFreeMcpAtom(
    { settingsValueAtom: () => serverSettings },
    { environmentThreadIndexAtom: () => index },
  )({ environmentId, threadId: v2ThreadId });
  registry.mount(shellSync);
  registry.mount(owner);
  let target: HandsFreeCapture;
  let transcription = Promise.resolve("hello");
  let finishPlayback = () => {};
  const dispatch = vi.fn();
  const receipt = vi.fn<
    (id: MessageId) => Effect.Effect<"accepted" | "rejected", { readonly _tag: "RpcClientError" }>
  >(() => Effect.succeed("accepted"));
  const thread = () =>
    handsFreeThread({
      registry,
      ref: { environmentId, threadId: v2ThreadId },
      stateAtom: state,
      shells: { threadShellAtom: () => owner, childThreadInputsAtom: () => children },
      shellStatus: shellSync,
      permissionAtom: Atom.make(true),
      creationSource: "web",
      supportedAtom: capability,
      mcpSignInAtom,
      commands: {
        reconcileHandsFree: {
          label: "receipt",
          run: (_, { input }) => receipt(input.messageId),
        },
        startTurn: {
          label: "start-turn",
          run: (_, { input }) =>
            Effect.gen(function* () {
              if (!input.handsFree?.beforeDispatch()) return yield* Effect.interrupt;
              if (reject) return yield* Effect.fail(reject);
              dispatch(input.message.text);
              return { sequence: 1 };
            }),
        },
      },
    });
  const send = vi.fn<ReturnType<typeof thread>["send"]>();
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
    commitDraft: (text, selection, _rebase, locale) => target.commitDraft(text, selection, locale),
    onStateChange: (state) => target.onState(state),
  });
  const controller = new HandsFreeController();
  const start = () => {
    const adapter = thread();
    send.mockImplementation(adapter.send);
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
      thread: { ...adapter, send },
    });
  };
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
    configure: (value: typeof DEFAULT_SERVER_SETTINGS) => registry.set(serverSettings, value),
    supported: (value: boolean) => registry.set(capability, value),
    level,
    say,
    heard,
    send,
    dispatch,
    receipt,
    shell: (next: OrchestrationV2ThreadShell) =>
      registry.set(owner, scopeThreadShell(environmentId, next)),
    children: (next: ReadonlyArray<EnvironmentThreadShell>) => registry.set(children, next),
    relatives: (next: ReadonlyArray<OrchestrationV2ThreadShell>) => registry.set(relatives, next),
    mcpBlocked: () => registry.get(mcpSignInAtom),
    sync: (value: boolean) =>
      registry.update(state, (current) => ({ ...current, synchronized: value })),
    shellSync: (value: EnvironmentShellStatus) => registry.set(shellSync, value),
    error,
    foreground,
    transcribe,
    record,
    release,
    player,
    phase: () => controller.getSnapshot()?.phase,
    update: (next: OrchestrationV2ThreadProjection | null) =>
      registry.update(state, (current) => ({
        ...current,
        sequence: current.sequence + 1,
        data: Option.fromNullishOr(next),
      })),
    loadHistory: (next: OrchestrationV2ThreadProjection) =>
      registry.update(state, (current) => ({ ...current, data: Option.fromNullishOr(next) })),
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

it("rejects slash commands without sending them and then listens for an ordinary message", async () => {
  const h = setup();
  await h.say("  /logout  ");
  expect(h.heard).toEqual(["Send commands from the screen."]);
  expect(h.send).not.toHaveBeenCalled();
  await h.finishPlayback();
  expect(h.phase()).toBe("listening");
  await h.say("Stop the tests in /tmp");
  expect(h.dispatch).toHaveBeenCalledExactlyOnceWith("Stop the tests in /tmp");
  h.controller.stop();
});

it("requires both replay markers and checks off-window user-only requests before capture and dispatch", async () => {
  const pending = {
    ...v2ThreadShell,
    pendingRuntimeRequest: { id: requestId, kind: "user_input", userOnly: true, createdAt: v2Now },
  } as const;
  const h = setup({ synchronized: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.record).not.toHaveBeenCalled();
  h.sync(true);
  h.shellSync("synchronizing");
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.record).not.toHaveBeenCalled();
  h.shellSync("live");
  h.shell(pending);
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.record).not.toHaveBeenCalled();
  expect(h.phase()).toBe("attention");
  expect(h.heard).toEqual([announcement]);
  h.shell(v2ThreadShell);
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  const transcription = Promise.withResolvers<string>();
  await h.say(transcription.promise);
  h.shell(pending);
  transcription.resolve("123456");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.send).not.toHaveBeenCalled();
  expect(h.heard).toEqual([announcement, announcement]);
  expect(h.phase()).toBe("attention");
  await expect(h.send(messageId, "123456", new AbortController().signal)).resolves.toBe(
    "cancelled",
  );
  expect(h.dispatch).not.toHaveBeenCalled();
  h.shell(v2ThreadShell);
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.sync(false);
  expect(h.phase()).toBeUndefined();
  expect(h.input.currentState.phase).toBe("idle");
});

it("discards speech for child inputs and guest reviews arriving on either subscription", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  h.children([
    scopeThreadShell(environmentId, {
      ...v2ThreadShell,
      id: ThreadId.make("child"),
      pendingRuntimeRequest: { id: requestId, kind: "command", createdAt: v2Now },
    }),
  ]);
  expect(h.input.currentState.phase).toBe("idle");
  await vi.advanceTimersByTimeAsync(0);
  h.children([]);
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  const now = "2026-06-20T00:00:00.000Z";
  h.update({
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      guestShare: {
        id: GuestShareId.make("share"),
        host: "guest.test",
        guestName: "Guest",
        createdAt: now,
        expiresAt: "2026-06-21T00:00:00.000Z",
        messages: [
          {
            id: GuestMessageId.make("review"),
            submittedAt: now,
            status: "pending",
            text: "Review",
          },
        ],
      },
    },
  });
  expect(h.input.currentState.phase).toBe("idle");
  h.shell({ ...v2ThreadShell, pendingGuestMessageCount: 1 });
  h.update(v2Projection);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("attention");
  expect(h.heard).toEqual([announcement, announcement]);
  h.shell(v2ThreadShell);
  expect(h.phase()).toBe("paused");
  expect(h.transcribe).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
  h.controller.stop();
});

it("announces new completed hook warnings once, ignoring historical and paged notices", async () => {
  const notice = (id: string, ordinal: number) =>
    ({
      ...baseItem(id),
      type: "system_notice",
      ordinal,
      message: "Private",
    }) as const;
  const historical = notice("historical", 12);
  const h = setup({ projection: { ...v2Projection, turnItems: [historical] } });
  await vi.advanceTimersByTimeAsync(0);
  const history = [
    notice("older", 1),
    historical,
    { ...notice("info", 13), level: "info" as const },
  ];
  h.loadHistory({ ...v2Projection, turnItems: history });
  expect(h.phase()).toBe("listening");
  const warning = notice("hook", 10);
  h.update({ ...v2Projection, turnItems: [...history, warning] });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.input.currentState.phase).toBe("idle");
  await h.finishPlayback();
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  h.update({ ...v2Projection, turnItems: [{ ...warning, status: "waiting" }] });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("attention");
  h.update({ ...v2Projection, turnItems: [warning] });
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.heard).toEqual([announcement, announcement]);
  expect(h.send).not.toHaveBeenCalled();
  h.controller.stop();
});

it("finishes reading the followed run before pausing for MCP sign-in and resumes with the notice still present", async () => {
  const login = {
    ...baseItem("login"),
    type: "system_notice",
    runId,
    message: "Private",
    nativeItemRef: {
      driver: ProviderDriverKind.make("codex"),
      nativeId: "login",
      strength: "weak",
    },
    mcpSignIn: { server: "example" },
  } as const;
  const old = { ...login, id: baseItem("old").id, runId: RunId.make("earlier") };
  const h = setup({ projection: { ...v2Projection, turnItems: [old] } });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  await h.say("hello");
  const turnItems = [old, login];
  h.update({
    ...completed,
    runs: completed.runs.map((run) => ({ ...run, status: "running" })),
    turnItems,
  });
  expect(h.phase()).toBe("thinking");
  const answer = {
    ...baseItem("reply"),
    type: "assistant_message",
    runId,
    streaming: false,
    text: "Here is the reply.",
  } as const;
  const result = {
    ...completed,
    turnItems,
    visibleTurnItems: [{ ...v2MessageRow("reply", 2), item: answer }],
  };
  h.update(result);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.heard).toEqual([answer.text]);
  expect(h.phase()).toBe("speaking");
  await h.finishPlayback();
  expect(h.controller.getSnapshot()).toMatchObject({
    phase: "paused",
    reason: "mcp_sign_in",
    reasonLabel: handsFreeCopy.providerSignIn,
  });
  expect(h.record).toHaveBeenCalledOnce();
  h.controller.resume();
  h.update(result);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  expect(h.record).toHaveBeenCalledTimes(2);
  h.controller.stop();
});

it("resumes after a cancelled send and waits only for a matching unconfirmed message", async () => {
  const h = setup();
  const queued = Promise.withResolvers<"cancelled">();
  h.send.mockReturnValueOnce(queued.promise);
  await h.say("queued");
  h.controller.pause();
  queued.resolve("cancelled");
  await vi.advanceTimersByTimeAsync(0);
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  expect(h.dispatch).not.toHaveBeenCalled();

  const inFlight = Promise.withResolvers<"uncertain">();
  h.send.mockReturnValueOnce(inFlight.promise);
  await h.say("started");
  h.controller.pause();
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("thinking");
  expect(h.record).toHaveBeenCalledTimes(2);
  inFlight.resolve("uncertain");
  await vi.advanceTimersByTimeAsync(0);
  expect(h.receipt).toHaveBeenCalledWith(messageId);
  expect(h.phase()).toBe("thinking");
  h.update({ ...completed, runs: completed.runs.map((run) => ({ ...run, status: "running" })) });
  expect(h.phase()).toBe("thinking");
  h.update(completed);
  expect(h.phase()).toBe("paused");
  h.controller.stop();
});

it.each([
  [
    "permission",
    new EnvironmentAuthorizationError({
      requiredScope: AuthOrchestrationOperateScope,
      message: "Denied",
    }),
  ],
  [
    "provider_disabled",
    new OrchestrationV2DispatchCommandError({
      commandId: handsFreeCommandId(messageId),
      commandType: "message.dispatch",
      message: "Disabled",
      cause: { _tag: "ThreadManagementProviderInstanceDisabledError" },
    }),
  ],
  [
    "invalid_message",
    new HandsFreeAttentionRequired({ threadId: v2ThreadId, reason: "invalid_message" }),
  ],
  ["mcp_sign_in", new HandsFreeAttentionRequired({ threadId: v2ThreadId, reason: "mcp_sign_in" })],
  ["busy", new HandsFreeAttentionRequired({ threadId: v2ThreadId, reason: "busy" })],
] as const)(
  "pauses with %s on a definite refusal and forgets the target",
  async (reason, reject) => {
    const h = setup({ reject });
    await h.say("hello");
    expect(h.controller.getSnapshot()).toMatchObject({ phase: "paused", reason });
    expect(h.input.currentState.phase).toBe("idle");
    expect(h.release).toHaveBeenCalledOnce();
    expect(h.receipt).not.toHaveBeenCalled();
    expect(h.heard).toEqual([handsFreeCopy[reason]]);
    if (reason === "busy") expect(errorDisplayMessage(reject)).toBe(handsFreeCopy[reason]);
    h.controller.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.phase()).toBe("listening");
    h.controller.stop();
  },
);

const decodeAck = Schema.decodeUnknownResult(OrchestrationV2RpcSchemas.dispatchCommand.output);

it("reconciles a malformed acknowledgement after dispatch and waits for the accepted turn", async () => {
  const decoded = decodeAck({});
  if (decoded._tag !== "Failure") throw new Error("Expected an invalid acknowledgement");
  const h = setup({ reject: decoded.failure });
  await h.say("hello");
  expect(h.receipt).toHaveBeenCalledExactlyOnceWith(messageId);
  expect(h.phase()).toBe("thinking");
  h.update(completed);
  expect(h.phase()).toBe("paused");
  expect(h.send).toHaveBeenCalledOnce();
  h.controller.stop();
});

it("pauses on an unanswered receipt and retries only the lookup on Resume", async () => {
  const h = setup({ reject: { _tag: "RpcClientError" } });
  h.receipt.mockReturnValueOnce(Effect.never);
  await h.say("hello");
  expect(h.phase()).toBe("thinking");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(h.controller.getSnapshot()).toMatchObject({ phase: "paused", reason: "unconfirmed" });
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.receipt.mock.calls).toEqual([[messageId], [messageId]]);
  expect(h.phase()).toBe("thinking");
  expect(h.send).toHaveBeenCalledOnce();
  expect(h.record).toHaveBeenCalledOnce();
  h.controller.stop();
});

it("checks the receipt again on Resume without replaying unconfirmed speech", async () => {
  const h = setup({ reject: { _tag: "RpcClientError" } });
  h.receipt
    .mockReturnValueOnce(Effect.fail({ _tag: "RpcClientError" as const }))
    .mockReturnValueOnce(Effect.succeed("rejected"));
  await h.say("hello");
  expect(h.controller.getSnapshot()).toMatchObject({ phase: "paused", reason: "unconfirmed" });
  expect(h.release).toHaveBeenCalledOnce();
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.controller.getSnapshot()).toMatchObject({ phase: "paused", reason: "refused" });
  expect(h.receipt.mock.calls).toEqual([[messageId], [messageId]]);
  expect(h.send).toHaveBeenCalledOnce();
  expect(h.record).toHaveBeenCalledOnce();
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.controller.stop();
});

it("announces server rejection only once even if the card arrives later", async () => {
  const h = setup({
    reject: new HandsFreeAttentionRequired({ threadId: v2ThreadId, reason: "request" }),
  });
  await h.say("123456");
  expect(h.phase()).toBe("paused");
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.heard).toEqual([announcement]);
  h.update(request());
  await h.finishPlayback();
  h.controller.resume();
  expect(h.phase()).toBe("attention");
  h.update(v2Projection);
  expect(h.phase()).toBe("paused");
  expect(h.heard).toEqual([announcement]);
  expect(h.record).toHaveBeenCalledOnce();
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  expect(h.dispatch).not.toHaveBeenCalled();
  h.controller.stop();
});

it("releases the microphone when an HTTP MCP server is enabled and waits for an explicit Resume", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  h.configure({
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      logs: {
        enabled: true,
        transport: { type: "http", url: "https://logs.test/mcp", headers: [] },
      },
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  h.controller.resume();
  expect(h.controller.getSnapshot()).toMatchObject({ phase: "attention", reason: "mcp_sign_in" });
  expect(h.release).toHaveBeenCalledOnce();
  expect(await h.send(messageId, "123456", new AbortController().signal)).toBe("cancelled");
  expect(h.heard).toEqual([handsFreeCopy.mcp_sign_in]);
  h.shell({ ...v2ThreadShell, toolOverrides: { mcpServers: { logs: false } } });
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.controller.stop();
});

it("releases the parent's microphone when a loaded fork enables HTTP MCP and ignores deleted or unrelated forks", async () => {
  const rootThreadId = ThreadId.make("root");
  const fork = (id: string, parentThreadId: ThreadId) => ({
    ...v2ThreadShell,
    id: ThreadId.make(id),
    lineage: { rootThreadId, parentThreadId, relationshipToParent: "fork" as const },
  });
  const h = setup({ shell: fork(v2ThreadId, rootThreadId) });
  h.configure({
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: {
      [v2Project.id]: {
        mcpServers: {
          logs: {
            enabled: false,
            transport: { type: "http", url: "https://logs.test/mcp", headers: [] },
          },
        },
      },
    },
  });
  const toolOverrides = { mcpServers: { logs: true } };
  const sibling = { ...fork("sibling", rootThreadId), toolOverrides };
  const child = fork("child", v2ThreadId);
  h.relatives([sibling, child]);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.relatives([sibling, { ...child, toolOverrides }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.mcpBlocked()).toBe(true);
  expect(h.controller.getSnapshot()).toMatchObject({ phase: "attention", reason: "mcp_sign_in" });
  expect(h.release).toHaveBeenCalledOnce();
  expect(h.input.currentState.phase).toBe("idle");
  const deleted = { ...child, toolOverrides, deletedAt: v2Now };
  h.relatives([sibling, deleted, { ...fork("grandchild", child.id), toolOverrides }]);
  expect(h.mcpBlocked()).toBe(true);
  h.relatives([sibling, deleted]);
  expect(h.mcpBlocked()).toBe(false);
  expect(h.phase()).toBe("paused");
  h.controller.resume();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.controller.stop();
});

it("requires the connected environment's capability and closes capture when it disappears", async () => {
  const h = setup({ supported: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.record).not.toHaveBeenCalled();
  h.supported(true);
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBe("listening");
  h.supported(false);
  expect(h.input.currentState.phase).toBe("idle");
  expect(h.phase()).toBeUndefined();
});

it.each(["shell", "detail"])("ends capture on a pending handoff in the %s", async (source) => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  const handoff = {
    state: "pending",
    handoffId: "move",
    environmentId: EnvironmentId.make("remote"),
    label: "Remote",
    acceptedAt: "2026-01-01T00:00:00Z",
  } as const;
  if (source === "shell") h.shell({ ...v2ThreadShell, handoff });
  else h.update({ ...v2Projection, thread: { ...v2Projection.thread, handoff } });
  expect(h.input.currentState.phase).toBe("idle");
  expect(h.phase()).toBeUndefined();
  expect(await h.send(messageId, "private", new AbortController().signal)).toBe("cancelled");
});

it("stops when a handoff closes the composer, even if the detail and shell change separately", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  const move = { handoffId: "move", environmentId: EnvironmentId.make("remote"), label: "Remote" };
  h.update({
    ...v2Projection,
    thread: { ...v2Projection.thread, handoff: { ...move, state: "departing" } },
  });
  expect(h.input.currentState.phase).toBe("idle");
  expect(h.phase()).toBeUndefined();
  h.update(v2Projection);
  h.shell({ ...v2ThreadShell, handoff: { ...move, state: "departed", threadId: v2ThreadId } });
  h.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.phase()).toBeUndefined();
  expect(h.record).toHaveBeenCalledOnce();
  expect(h.send).not.toHaveBeenCalled();
});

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
  const resolve = await getMessages({ locale: "de" });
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

it("stops and discards an unexpectedly finished recording before transcription", async () => {
  const h = setup();
  await vi.advanceTimersByTimeAsync(0);
  await h.input.handleRecorderStatus({
    isFinished: true,
    hasError: false,
    error: null,
    url: "audio",
  });
  expect(h.phase()).toBeUndefined();
  expect(h.error).not.toHaveBeenCalled();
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
