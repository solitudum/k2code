import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { CrossReviewLoopId, crossReviewApplyMessageId } from "@t3tools/contracts/crossReview";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerProvider } from "@t3tools/contracts/server";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { subagentResultForRun } from "@t3tools/provider-core/server/subagentProjection";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { resolveAttachmentPathById } from "../src/attachmentStore.ts";
import * as CrossReview from "../src/crossReview/CrossReviewService.ts";
import * as CrossReviewStore from "../src/crossReview/CrossReviewStore.ts";
import * as ClaudeAdapterSupport from "../src/orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as CodexAdapterSupport from "../src/orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../src/orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import * as KnownWorkspaces from "../src/workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../src/workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../src/workspace/WorkspaceFileSystem.ts";
import * as McpToolkitSupport from "../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const decodeProvider = Schema.decodeEffect(ServerProvider);

const codexDriver = ProviderDriverKind.make("codex");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const grokDriver = ProviderDriverKind.make("grok");

const codexModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
};
const claudeModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};
const grokModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("grok"),
  model: "grok-code-fast-1",
};
const alternateCodex = ProviderInstanceId.make("codex-alternate");
const selectedCodex: ModelSelection = {
  ...codexModel,
  options: [{ id: "reasoningEffort", value: "high" }],
};
const resetAt = "2099-01-01T00:00:00.000Z";
const projectId = ProjectId.make("project:usage-limit");
const threadId = ThreadId.make("thread:usage-limit");

const driverFor = (instanceId: ProviderInstanceId) =>
  instanceId === claudeModel.instanceId
    ? claudeDriver
    : instanceId === grokModel.instanceId
      ? grokDriver
      : codexDriver;

const makeSnapshotReader = (options: {
  readonly leadUsed: () => Effect.Effect<number>;
  readonly otherUsed: number | "stale" | null;
  readonly alternate?: "distinct" | "email" | "fingerprint" | undefined;
}) =>
  Effect.fn("UsageLimitHandoff.getSnapshot")(function* (instanceId: ProviderInstanceId) {
    const codex = instanceId === codexModel.instanceId;
    const usedPercent = codex
      ? yield* options.leadUsed()
      : options.otherUsed === "stale"
        ? 12
        : options.otherUsed;
    const now = yield* DateTime.now;
    const checkedAt = DateTime.formatIso(
      !codex && options.otherUsed === "stale" ? DateTime.subtract(now, { minutes: 30 }) : now,
    );
    return yield* decodeProvider({
      instanceId,
      driver: driverFor(instanceId),
      displayName: "Bilge",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: {
        status: "authenticated",
        ...(codex || (instanceId === alternateCodex && options.alternate === "email")
          ? { email: "lead@example.com" }
          : {}),
      },
      checkedAt,
      models: [
        {
          slug: (codex || instanceId === alternateCodex ? codexModel : claudeModel).model,
          name: "Model",
          isCustom: false,
          capabilities: null,
        },
      ],
      usageLimits: {
        checkedAt,
        zeroSpendCap: !codex,
        ...(codex || (instanceId === alternateCodex && options.alternate === "fingerprint")
          ? { credentialFingerprint: "lead-credential" }
          : {}),
        windows:
          usedPercent === null
            ? []
            : [{ id: "primary", kind: "session", label: "Session", usedPercent }],
      },
    }).pipe(Effect.orDie);
  });

const makeReserveSnapshots = (instanceId: ProviderInstanceId) =>
  Stream.fromEffect(
    Effect.gen(function* () {
      const now = DateTime.formatIso(yield* DateTime.now);
      return yield* decodeProvider({
        instanceId,
        driver: driverFor(instanceId),
        displayName: "Bilge",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: now,
        models: [],
        usageLimits: {
          checkedAt: now,
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 95 }],
        },
      }).pipe(Effect.orDie);
    }),
  );

interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly text: string;
  readonly modelSelection: ModelSelection;
}

interface LeadAdapterHoldOptions {
  readonly holdFirstTurn?: Deferred.Deferred<void>;
  readonly releaseFirstTurn?: Deferred.Deferred<void>;
  readonly holdRunOrdinal?: number;
  readonly heldRunningToolCall?: { readonly id: TurnItemId; readonly toolName: string };
  readonly progressRequest?: Deferred.Deferred<string>;
  readonly holdThread?: ThreadId;
  readonly refuseStarts?: Ref.Ref<number>;
  readonly refusalCause?: unknown;
}

const unimplemented = (driver: ProviderDriverKind, detail: string) =>
  Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));

const makeLeadAdapter = (
  input: LeadAdapterHoldOptions & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly capabilities: OrchestrationV2ProviderCapabilities;
    readonly modelSelection: ModelSelection;
    readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
    readonly failedRunOrdinals: ReadonlySet<number>;
  },
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId: input.instanceId,
  driver: input.driver,
  getCapabilities: () => Effect.succeed(input.capabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: Effect.fn("UsageLimitHandoff.openSession")(function* (sessionInput) {
    const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterEvent>();
    const now = yield* DateTime.now;
    const providerSession: OrchestrationV2ProviderSession = {
      id: sessionInput.providerSessionId,
      driver: input.driver,
      providerInstanceId: input.instanceId,
      status: "ready",
      cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
      model: input.modelSelection.model,
      capabilities: input.capabilities,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    };
    const failure = makeProviderFailure({
      message: "Usage limit reached",
      resetAt,
      class: "usage_limit",
      code: "usage_limit",
    });

    return {
      instanceId: input.instanceId,
      driver: input.driver,
      providerSessionId: sessionInput.providerSessionId,
      providerSession,
      events: Stream.fromPubSub(events),
      ensureThread: Effect.fn("UsageLimitHandoff.ensureThread")(function* (threadInput) {
        const at = yield* DateTime.now;
        return {
          id: ProviderThreadId.make(
            `provider-thread:${input.instanceId}:${threadInput.threadId}:${threadInput.forceNewNativeThread ? "fresh" : "primary"}`,
          ),
          driver: input.driver,
          providerInstanceId: input.instanceId,
          providerSessionId: sessionInput.providerSessionId,
          appThreadId: threadInput.threadId,
          ownerNodeId: null,
          nativeThreadRef: {
            driver: input.driver,
            nativeId: `native:${input.instanceId}:${threadInput.threadId}`,
            strength: "strong",
          },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          createdAt: at,
          updatedAt: at,
        } satisfies OrchestrationV2ProviderThread;
      }),
      resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
      startTurn: Effect.fn("UsageLimitHandoff.startTurn")(function* (turnInput) {
        if (
          input.refuseStarts !== undefined &&
          (yield* Ref.getAndUpdate(input.refuseStarts, (left) => Math.max(0, left - 1))) > 0
        ) {
          return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
            driver: input.driver,
            threadId: turnInput.threadId,
            providerThreadId: turnInput.providerThread.id,
            runId: turnInput.runId,
            cause: input.refusalCause ?? new Error("Refused"),
          });
        }
        yield* Effect.yieldNow;
        yield* Ref.update(input.capturedTurns, (turns) => [
          ...turns,
          {
            driver: input.driver,
            threadId: turnInput.threadId,
            providerThreadId: turnInput.providerThread.id,
            text: turnInput.message.text,
            modelSelection: turnInput.modelSelection,
          },
        ]);
        const providerTurnId = ProviderTurnId.make(
          `provider-turn:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}`,
        );
        if (
          (input.holdThread === undefined || input.holdThread === turnInput.threadId) &&
          turnInput.runOrdinal === (input.holdRunOrdinal ?? 1) &&
          input.holdFirstTurn !== undefined
        ) {
          if (input.heldRunningToolCall !== undefined) {
            const startedAt = yield* DateTime.now;
            yield* PubSub.publish(events, {
              type: "provider_turn.updated",
              driver: input.driver,
              providerTurn: {
                id: providerTurnId,
                providerThreadId: turnInput.providerThread.id,
                nodeId: turnInput.rootNodeId,
                runAttemptId: turnInput.attemptId,
                nativeTurnRef: null,
                ordinal: turnInput.runOrdinal,
                status: "running",
                startedAt,
                completedAt: null,
              },
            });
            yield* PubSub.publish(events, {
              type: "turn_item.updated",
              driver: input.driver,
              turnItem: {
                id: input.heldRunningToolCall.id,
                threadId: turnInput.threadId,
                runId: turnInput.runId,
                nodeId: turnInput.rootNodeId,
                providerThreadId: turnInput.providerThread.id,
                providerTurnId,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: turnInput.runOrdinal * 100 + 1,
                status: "running",
                title: null,
                startedAt,
                completedAt: null,
                updatedAt: startedAt,
                type: "dynamic_tool",
                toolName: input.heldRunningToolCall.toolName,
                input: {},
              },
            });
          }
          yield* Deferred.succeed(input.holdFirstTurn, undefined);
          if (input.releaseFirstTurn === undefined) return;
          yield* Deferred.await(input.releaseFirstTurn);
        }
        const eventTime = yield* DateTime.now;
        const terminalStatus = input.failedRunOrdinals.has(turnInput.runOrdinal)
          ? ("failed" as const)
          : ("completed" as const);
        const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
          {
            type: "provider_turn.updated",
            driver: input.driver,
            providerTurn: {
              id: providerTurnId,
              providerThreadId: turnInput.providerThread.id,
              nodeId: turnInput.rootNodeId,
              runAttemptId: turnInput.attemptId,
              nativeTurnRef: {
                driver: input.driver,
                nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                strength: "strong",
              },
              ordinal: turnInput.runOrdinal,
              status: terminalStatus,
              startedAt: eventTime,
              completedAt: eventTime,
            },
          },
          {
            type: "turn_item.updated",
            driver: input.driver,
            turnItem: {
              id: TurnItemId.make(
                `turn-item:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
              ),
              threadId: turnInput.threadId,
              runId: turnInput.runId,
              nodeId: turnInput.rootNodeId,
              providerThreadId: turnInput.providerThread.id,
              providerTurnId,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: turnInput.runOrdinal * 100 + 1,
              status: terminalStatus,
              title: null,
              startedAt: eventTime,
              completedAt: eventTime,
              updatedAt: eventTime,
              type: "assistant_message",
              messageId: MessageId.make(
                `message:${input.instanceId}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
              ),
              text: `${input.driver} response for run ${turnInput.runOrdinal}`,
              streaming: false,
            },
          },
          {
            type: "turn.terminal",
            driver: input.driver,
            providerThreadId: turnInput.providerThread.id,
            providerTurnId,
            runOrdinal: turnInput.runOrdinal,
            ...(terminalStatus === "failed"
              ? {
                  status: terminalStatus,
                  failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                  failure,
                }
              : { status: terminalStatus, failure: null }),
            threadDisposition: "reusable",
          },
        ];
        for (const event of providerEvents) {
          yield* PubSub.publish(events, event);
        }
      }),
      steerTurn: ({ message }) =>
        input.progressRequest === undefined
          ? Effect.void
          : Deferred.succeed(input.progressRequest, message.text).pipe(Effect.asVoid),
      interruptTurn: () => Effect.void,
      respondToRuntimeRequest: () => Effect.void,
      readThreadSnapshot: () => unimplemented(input.driver, "readThreadSnapshot"),
      rollbackThread: () => unimplemented(input.driver, "rollbackThread"),
      forkThread: () => unimplemented(input.driver, "forkThread"),
    };
  }),
});

const leadRegistry = (
  capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  used: number | "queued",
  otherUsed: number | "stale" | null,
  fail: boolean,
  hold: LeadAdapterHoldOptions = {},
  alternate?: "distinct" | "email" | "fingerprint",
) => {
  const selections = [codexModel, claudeModel];
  if (alternate) selections.push({ ...codexModel, instanceId: alternateCodex });
  const adapters = selections.map((selection) =>
    makeLeadAdapter({
      ...hold,
      instanceId: selection.instanceId,
      driver: selection === claudeModel ? claudeDriver : codexDriver,
      capabilities:
        selection === claudeModel
          ? ClaudeAdapterSupport.ClaudeProviderCapabilities
          : CodexAdapterSupport.CodexProviderCapabilities,
      modelSelection: selection,
      capturedTurns,
      failedRunOrdinals: new Set(fail ? [1] : []),
    }),
  );
  const getSnapshot = makeSnapshotReader({
    leadUsed: () =>
      used === "queued"
        ? Ref.get(capturedTurns).pipe(Effect.map((turns) => (turns.length ? 95 : 90)))
        : Effect.succeed(used),
    otherUsed,
    alternate,
  });
  return Layer.effect(
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Effect.map(ProviderAdapterRegistry.ProviderAdapterRegistryV2, (original) => ({
      ...original,
      snapshots: makeReserveSnapshots,
      getSnapshot,
    })),
  ).pipe(Layer.provide(ProviderAdapterRegistry.layerFromAdapters(adapters)));
};

describe("Spec: Usage-Limit Lead Handoff & Member Reporting", () => {
  it.effect.each([
    ["on another account before a teammate", true, 95, 12, false, ["codex"], undefined, "distinct"],
    ["after a limit with a spare", true, 80, 12, true, ["codex", "codex"], undefined, "distinct"],
    ["when accounts share an email", true, 95, 12, false, ["claudeAgent"], undefined, "email"],
    ["with a shared fingerprint", true, 95, 12, false, ["claudeAgent"], undefined, "fingerprint"],
    ["at five percent", true, 95, 12, false, ["claudeAgent"]],
    ["above five percent", true, 94, 12, false, ["codex"]],
    ["with a same-model teammate", true, 30, 12, false, ["codex"], codexModel],
    ["when disabled", false, 99, 12, false, ["codex"]],
    ["when the member is low", true, 95, 95, false, ["codex"]],
    ["when the member has no readings", true, 95, null, false, ["codex"]],
    ["when the reading is stale", true, 95, "stale", false, ["codex"]],
    ["before draining the queue", true, "queued", 12, false, ["codex", "claudeAgent"]],
    ["after a hard limit", true, 80, 12, true, ["codex", "claudeAgent"]],
  ] as const)("selects the team lead %s", ([, enabled, used, other, fail, expected, peer, alt]) => {
    const team = [peer ?? claudeModel];
    let leadUsed = used === "queued" ? 90 : used;
    const outputSchema = { type: "object", properties: { ok: { type: "boolean" } } };
    const baseOptions = {
      name: "lead-handoff",
      defaultModel: alt ? selectedCodex : codexModel,
      autoHandoffLimitedLeads: enabled,
      getSnapshot: makeSnapshotReader({
        leadUsed: () => Effect.sync(() => leadUsed),
        otherUsed: other,
        alternate: alt,
      }),
    };
    const baseProviders = {
      codex: { driver: "codex" as const },
      claudeAgent: {
        driver: "claudeAgent" as const,
        capabilities: ClaudeAdapterSupport.ClaudeProviderCapabilities,
      },
    };
    const run = alt
      ? (() => {
          const story = Story.make({
            ...baseOptions,
            providers: { ...baseProviders, "codex-alternate": { driver: "codex" as const } },
          });
          const { codex, claudeAgent: claude, "codex-alternate": alternate } = story.providers;
          return { story, codex, claude, alternate };
        })()
      : (() => {
          const story = Story.make({ ...baseOptions, providers: baseProviders });
          const { codex, claudeAgent: claude } = story.providers;
          return { story, codex, claude, alternate: undefined };
        })();
    const { story, codex, claude, alternate } = run;
    const t1 = Thread.ref("team-lead");
    const child = Thread.ref("team-lead-child");
    const finalDriver = expected.at(-1)!;
    const finalProvider =
      finalDriver === "claudeAgent" ? claude : alt === "distinct" ? alternate! : codex;
    const finalPrompt =
      fail && finalDriver === "claudeAgent"
        ? /^(?![\s\S]*<k2_team>)(?=[\s\S]*Review the pending changes)(?=[\s\S]*Continue where you left off\.)(?=[\s\S]*Inspected the changes)/
        : fail
          ? /(?=[\s\S]*Review the pending changes)(?=[\s\S]*Continue where you left off\.)(?=[\s\S]*Inspected the changes)/
          : finalDriver === "claudeAgent"
            ? /^(?![\s\S]*<k2_team>)(?=[\s\S]*Review the pending changes)/
            : peer
              ? /(?=[\s\S]*Review the pending changes)(?=[\s\S]*<k2_team>)/
              : /Review the pending changes/;

    return story(
      Story.when(
        Thread.create(t1, {
          title: "Team",
          modelSelection: alt ? selectedCodex : codexModel,
          team,
        }),
      ),
      ...(used === "queued"
        ? [
            Story.when(Thread.send(t1, "First job")),
            Story.turnStarts(t1, /First job/, { provider: codex }),
            Story.projection(t1, () => {
              leadUsed = 95;
            }),
            Story.when(Thread.queue(t1, "Review the pending changes", { outputSchema })),
            Story.emit(Provider.turnCompleted(t1)),
            Story.call(codex.unloadThread, { threadId: t1 }),
            Story.succeed(codex.unloadThread),
            Story.turnStarts(t1, finalPrompt, { provider: finalProvider }),
            Story.emit(Provider.turnCompleted(t1)),
          ]
        : fail
          ? [
              Story.when(Thread.send(t1, "Review the pending changes", { outputSchema })),
              Story.turnStarts(t1, /Review the pending changes/, { provider: codex }),
              Story.when(
                Thread.delegate(t1, "Check changes", {
                  as: child,
                  modelSelection: claudeModel,
                  completionWake: "settled_only",
                }),
              ),
              Story.turnStarts(child, /Check changes/, { provider: claude }),
              Story.emit(Provider.assistantMessage(child, "Inspected the changes")),
              Story.emit(Provider.turnCompleted(child)),
              Story.when(Thread.acknowledgeDelegated(t1, child)),
              Story.emit(
                Provider.turnFailed(t1, {
                  message: "Usage limit reached",
                  class: "usage_limit",
                  code: "usage_limit",
                  resetAt,
                }),
              ),
              Story.call(codex.unloadThread, { threadId: t1 }),
              Story.succeed(codex.unloadThread),
              Story.turnStarts(t1, finalPrompt, { provider: finalProvider }),
              Story.emit(Provider.turnCompleted(t1)),
            ]
          : [
              Story.when(Thread.send(t1, "Review the pending changes", { outputSchema })),
              Story.turnStarts(t1, finalPrompt, { provider: finalProvider }),
              Story.emit(Provider.turnCompleted(t1)),
            ]),
      Story.projection(t1, (p) => {
        const runs = p.runs.toSorted((left, right) => left.ordinal - right.ordinal);
        assert.deepEqual(
          runs.map((run) => String(driverFor(run.providerInstanceId))),
          [...expected],
        );
        const lastRun = runs.at(-1)!;
        if (alt === "distinct") {
          assert.deepEqual(lastRun.modelSelection, {
            ...selectedCodex,
            instanceId: alternateCodex,
          });
        }
        assert.deepEqual(p.thread.modelSelection, lastRun.modelSelection);
        assert.deepEqual(p.thread.team, team);
        assert.deepEqual(lastRun.outputSchema, outputSchema);
        if (fail) {
          assert.equal(runs[1]?.manualContinuationOfRunId, runs[0]?.id);
        }
      }),
    );
  });

  it.effect("keeps a low-quota delegate on its target and reports its limit to the lead", () => {
    let leadUsed = 90;
    const story = Story.make({
      name: "member-limit",
      defaultModel: codexModel,
      autoHandoffLimitedLeads: false,
      getSnapshot: makeSnapshotReader({
        leadUsed: () => Effect.sync(() => leadUsed),
        otherUsed: 12,
        alternate: "distinct",
      }),
      providers: {
        codex: { driver: "codex" },
        claudeAgent: {
          driver: "claudeAgent",
          capabilities: ClaudeAdapterSupport.ClaudeProviderCapabilities,
        },
        "codex-alternate": { driver: "codex" },
      },
    });
    const { codex } = story.providers;
    const parent = Thread.ref("member-limit-parent");
    const child = Thread.ref("member-limit-child");
    return story(
      Story.when(Thread.create(parent, { title: "Check", modelSelection: codexModel })),
      Story.when(Thread.send(parent, "Delegate a check")),
      Story.turnStarts(parent, "Delegate a check", { provider: codex }),
      Story.emit(
        Provider.turnItem(parent, {
          id: "parent-tool",
          type: "dynamic_tool",
          status: "running",
          toolName: "check",
          input: {},
          output: null,
        }),
      ),
      Story.projection(parent, () => {
        leadUsed = 95;
      }),
      Story.when(
        Thread.delegate(parent, "Check the changes", {
          as: child,
          modelSelection: selectedCodex,
          completionWake: "settled_only",
        }),
      ),
      Story.turnStarts(child, /Check the changes/, { provider: codex }),
      Story.emit(Provider.assistantMessage(child, "codex response for run 1")),
      Story.emit(
        Provider.turnFailed(child, {
          message: "Usage limit reached",
          class: "usage_limit",
          code: "usage_limit",
          resetAt,
        }),
      ),
      Story.projection(parent, (actual) => {
        const parentRun = actual.runs[0]!;
        const report = actual.turnItems.find((item) => item.type === "assistant_message");
        assert.equal(report?.runId, parentRun.id);
        assert.equal(report?.usageLimitNotice?.kind, "limit");
        assert.equal(report?.usageLimitNotice?.role, "member");
        assert.equal(report?.usageLimitNotice?.name, "Bilge");
        assert.equal(report?.usageLimitNotice?.model, "Model");
        assert.equal(report?.usageLimitNotice?.resetAt, resetAt);
        assert.isNull(subagentResultForRun(actual, parentRun).turnItemId);
        assert.isAbove(
          report!.ordinal,
          actual.turnItems.find((item) => item.type === "user_message")!.ordinal,
        );
        assert.equal(actual.subagents.length, 1);
        const task = actual.subagents[0]!;
        assert.equal(task.status, "failed");
        assert.include(
          task.result!,
          `The member reached its usage limit. Quota resets at ${resetAt}.`,
        );
        assert.include(task.result!, "codex response for run 1");
        assert.isTrue(
          actual.messages.some(
            (message) =>
              message.id.startsWith("limit-report:") &&
              message.text.includes("Bilge reached its usage limit"),
          ),
        );
      }),
      Story.projection(child, (actual) => {
        assert.deepEqual(
          actual.runs.map((run) => run.status),
          ["failed"],
        );
        assert.deepEqual(actual.runs[0]?.modelSelection, selectedCodex);
        assert.isNull(actual.thread.limitRecovery ?? null);
      }),
    );
  });

  it.live.each([
    "chat",
    "schedule",
    "startup",
    "startup-disabled",
    "reserve",
    "reviewer",
    "implementer",
    "peer",
    "reset",
    "disabled",
  ] as const)("continues a non-team job at a usage limit (%s)", (mode) =>
    Effect.gen(function* () {
      const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const held = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const reviewer = mode === "reviewer" || mode === "implementer" || mode === "peer";
      const blocked = mode === "reset" || mode === "implementer" || mode === "peer";
      const note =
        "Checked routing.\n" +
        "Reviewed the request paths. ".repeat(24) +
        "\nStorage tests remain.";
      const progressRequest = yield* Deferred.make<string>();
      const refuseStarts = yield* Ref.make(1);
      const registry = leadRegistry(
        turns,
        mode === "reserve" || mode === "peer" ? 95 : 40,
        mode === "reset" ? 99 : 20,
        mode !== "reserve",
        mode === "startup" || mode === "startup-disabled"
          ? { refuseStarts, refusalCause: Object.assign(new Error("Quota"), { status: 429 }) }
          : reviewer
            ? {
                holdFirstTurn: held,
                releaseFirstTurn: release,
                progressRequest,
                heldRunningToolCall: { id: TurnItemId.make("tool-running"), toolName: "review" },
              }
            : {},
      );
      const settings = {
        autoHandoffLimitedLeads: mode !== "disabled" && mode !== "startup-disabled",
      };
      const name = "quota-recovery";
      const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(name).pipe(
        Effect.provide(NodeServices.layer),
      );
      const layerDatabase = SqlitePersistence.layerMemory;
      const layer = Layer.mergeAll(
        ProviderReplayHarness.layerWithRegistry({ name }, registry, {
          ...settings,
          serverConfig,
          databaseLayer: layerDatabase,
        }),
        CrossReviewStore.layer.pipe(Layer.provide(layerDatabase)),
        NodeServices.layer,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const create = {
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId,
          title: "Check the changes",
          createdBy: "user",
          creationSource: "web",
          modelSelection: codexModel,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        } as const;
        const implementer = mode === "implementer" ? claudeModel : grokModel;
        yield* orchestrator.dispatch(
          reviewer ? { ...create, modelSelection: implementer } : create,
        );
        const id = reviewer ? ThreadId.make("crossreview:job:reviewer:0") : threadId;
        if (reviewer) {
          const at = "2026-04-10T00:00:00.000Z";
          yield* (yield* CrossReviewStore.CrossReviewStore).put({
            id: CrossReviewLoopId.make("job"),
            projectId,
            threadId,
            createdAt: at,
            updatedAt: at,
            phase: "reviewing",
            implementer: { modelSelection: implementer, label: "Lead" },
            config: {
              reviewers: mode === "peer" ? [codexModel, claudeModel] : [codexModel],
              maxRounds: 1,
              askEachStep: false,
              files: "off",
              folder: "reviews",
              scope: "changes",
            },
            rounds: [],
          });
          yield* orchestrator.dispatch({
            ...create,
            threadId: id,
            sideChatOf: threadId,
            commandId: CommandId.make("reviewer"),
            createdBy: "system",
            creationSource: "server",
          });
        }
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("job"),
          threadId: id,
          messageId: MessageId.make(reviewer ? "crossreview:job:round:1:reviewer:0" : "job"),
          text: "Check the changes",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: mode === "chat" ? "user" : "system",
          creationSource: mode === "chat" ? "web" : "server",
          ...(mode === "schedule" ? { scheduledTaskId: ScheduledTaskId.make("schedule") } : {}),
        });
        const first = (yield* orchestrator.getThreadProjection(id)).runs[0]!;
        if (reviewer) {
          yield* Deferred.await(held);
          yield* orchestrator
            .streamStoredEventsFrom({ threadId, afterSequence: 0, eventType: "message.updated" })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "message.updated" && event.payload.id.startsWith("limit-report:"),
              ),
              Stream.runHead,
            );
          const reserve = (yield* orchestrator.getThreadProjection(threadId)).turnItems.find(
            (item) => item.type === "assistant_message",
          );
          assert.equal(reserve?.usageLimitNotice?.kind, "reserve");
          assert.equal(reserve?.usageLimitNotice?.role, "reviewer");
          assert.include(yield* Deferred.await(progressRequest), "what you could not check");
          const afterSequence = yield* orchestrator.getThreadEventSequence(threadId);
          const at = yield* DateTime.now;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("member-note"),
                type: "message.updated",
                threadId: id,
                runId: first.id,
                occurredAt: at,
                payload: {
                  id: MessageId.make("note"),
                  threadId: id,
                  runId: first.id,
                  nodeId: first.rootNodeId,
                  role: "assistant",
                  createdBy: "agent",
                  creationSource: "provider",
                  text: note,
                  streaming: false,
                  attachments: [],
                  createdAt: at,
                  updatedAt: at,
                },
              },
            ],
          });
          yield* orchestrator
            .streamStoredEventsFrom({ threadId, afterSequence, eventType: "message.updated" })
            .pipe(Stream.runHead);
          yield* Deferred.succeed(release, undefined);
        }
        const wait = { projectId, threadId: id, runId: first.id, timeoutMs: 3000 };
        if (blocked) {
          yield* orchestrator
            .streamStoredEventsFrom({
              threadId: id,
              afterSequence: 0,
              eventType: "thread.metadata-updated",
            })
            .pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "thread.metadata-updated" &&
                  !!event.payload.limitRecovery?.autoResume,
              ),
              Stream.runHead,
            );
          assert.isTrue((yield* threads.waitForThread({ ...wait, timeoutMs: 1 })).timedOut);
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            threadId: id,
            commandId: CommandId.make("cancel"),
            limitRecovery: {
              runId: first.id,
              resetAt,
              autoResume: false,
            },
          });
        }
        const answer = yield* threads.waitForThread(wait);
        assert.isFalse(answer.timedOut);
        if (mode === "startup-disabled") {
          const { turnItems } = yield* orchestrator.getThreadProjection(id);
          const error = turnItems.find((item) => item.type === "error");
          assert.equal(error?.failure.class, "provider_error");
          return;
        }
        if (mode === "disabled" || blocked) {
          assert.equal(answer.run?.status, "failed");
          assert.equal((yield* Ref.get(turns)).length, 1);
          return;
        }
        assert.equal(answer.run?.status, "completed");
        assert.equal(answer.run?.providerInstanceId, claudeModel.instanceId);
        assert.equal((yield* threads.waitForThread(wait)).run?.id, answer.run?.id);
        const captured = yield* Ref.get(turns);
        assert.equal(captured.length, mode === "reserve" || mode === "startup" ? 1 : 2);
        assert.include(captured.at(-1)!.text, "Check the changes");
        if (reviewer) {
          const { messages: reports, turnItems } =
            yield* orchestrator.getThreadProjection(threadId);
          assert.equal(reports.length, 1);
          assert.include(reports[0]!.text, "Reviewer Bilge reached its usage limit");
          const notices = turnItems.filter((item) => item.type === "assistant_message");
          assert.equal(notices.length, 1);
          assert.equal(notices[0]!.usageLimitNotice?.kind, "limit");
          assert.equal(notices[0]!.usageLimitNotice?.childThreadId, id);
          const { attachmentsDir } = serverConfig;
          const fs = yield* FileSystem.FileSystem;
          for (const report of reports) {
            const attachment = report.attachments[0]!;
            assert.equal(attachment.mimeType, "text/markdown");
            const path = resolveAttachmentPathById({ attachmentsDir, attachmentId: attachment.id });
            const contents = yield* fs.readFileString(path!);
            assert.include(contents, note);
            assert.include(contents, "Remaining or unchecked");
            assert.notInclude(contents, "tool-running");
          }
          assert.include(captured.at(-1)!.text, "Remaining or unchecked");
        }
      }).pipe(Effect.provide(layer));
    }),
  );

  it.live.each(["advance", "failed", "manual", "stop", "queued", "ruling", "retry"] as const)(
    "recovers a saved audit at the usage limit (%s)",
    (mode) =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const holding = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const ruling = mode === "ruling" || mode === "retry";
        const decision = mode === "retry" ? "deferred" : "rejected";
        const advance = mode === "advance" || mode === "ruling";
        const used = advance ? 95 : 80;
        const enabled = advance || mode === "failed";
        const cwd = yield* checkpointWorkspace("audit-switch");
        const registry = leadRegistry(capturedTurns, used, 12, !advance, {
          holdFirstTurn: holding,
          releaseFirstTurn: release,
          holdRunOrdinal: advance || mode === "queued" ? 1 : 2,
        });
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          name: "audit-switch",
          adapterRegistry: registry,
          settings: { autoHandoffLimitedLeads: enabled },
          runEffectWorker: true,
        });
        const layerWorkspace = WorkspaceFileSystem.layer.pipe(
          Layer.provide(WorkspaceEntries.layer),
          Layer.provide(KnownWorkspaces.layer),
        );
        const services = Layer.mergeAll(CrossReviewStore.layer, layerWorkspace).pipe(
          Layer.provideMerge(base),
        );
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const store = yield* CrossReviewStore.CrossReviewStore;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Audit",
            modelSelection: codexModel,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          const id = CrossReviewLoopId.make("audit");
          const createdAt = "2026-04-10T00:00:00.000Z";
          const messageId = crossReviewApplyMessageId(id, 1);
          yield* store.put({
            id,
            projectId,
            threadId,
            createdAt,
            updatedAt: createdAt,
            phase: ruling ? "finished" : "applying",
            implementer: { modelSelection: codexModel, label: "Codex" },
            config: {
              reviewers: [claudeModel],
              maxRounds: 1,
              askEachStep: false,
              files: "off",
              folder: "reviews",
              scope: "project",
            },
            rounds: [
              {
                number: 1,
                startedAt: createdAt,
                reviews: [
                  {
                    reviewerKey: "claude",
                    label: "Claude",
                    findingPrefix: "C",
                    modelSelection: claudeModel,
                    threadId: null,
                    runId: null,
                    status: "completed",
                    findings: [
                      {
                        id: "C1",
                        severity: "major",
                        title: "Saved finding",
                        // Larger than the portable history budget.
                        detail: mode === "failed" ? "audit ".repeat(9_800) : "Test this",
                        suggestion: mode === "failed" ? "solution ".repeat(1_000) : "",
                      },
                      {
                        id: "C2",
                        severity: "minor",
                        title: "Excluded finding",
                        detail: "Do not send",
                      },
                    ],
                  },
                ],
                apply: {
                  status: ruling ? "completed" : "starting",
                  runId: null,
                  messageId,
                  excludedFindingIds: ["C2"],
                  note: "Keep this note",
                  decisions: ruling
                    ? [
                        {
                          findingId: "C1",
                          decision,
                          reason: mode === "retry" ? "Out of scope" : "Already covered",
                        },
                      ]
                    : [],
                },
              },
            ],
          });
          yield* Effect.gen(function* () {
            const service = yield* CrossReview.CrossReviewService;
            const until = (phase: "waiting" | "finished") =>
              service.subscribeThread({ threadId }).pipe(
                Stream.flatMap((event) =>
                  Stream.fromIterable(event.type === "snapshot" ? event.loops : [event.loop]),
                ),
                Stream.filter(
                  (loop) =>
                    loop.phase === "finished" ||
                    (phase === "waiting" && !!loop.rounds.at(-1)?.apply?.waitingForLimit),
                ),
                Stream.runHead,
                Effect.flatMap(Effect.fromOption),
              );
            if (ruling) {
              const source = { loopId: id, findingId: "C1" };
              if (mode === "retry") {
                yield* Effect.flip(service.rule({ ...source, action: "false_alarm" }));
                assert.isEmpty(yield* store.falseAlarms(projectId));
              } else {
                yield* service.rule({
                  ...source,
                  action: "false_alarm",
                  note: "Checked separately",
                });
                const alarms = yield* service
                  .subscribeFalseAlarms({ projectId })
                  .pipe(Stream.runHead, Effect.flatMap(Effect.fromOption));
                assert.equal(alarms[0]?.title, "Saved finding");
                assert.equal(alarms[0]?.note, "Checked separately");
                assert.isEmpty(yield* store.falseAlarms(ProjectId.make("other")));
                assert.equal((yield* service.trackRecord({ projectId }))[0]?.falseAlarms, 1);
                yield* service.rule({ ...source, action: "remove_false_alarm" });
                assert.equal((yield* service.trackRecord({ projectId }))[0]?.rejected, 1);
                yield* service.rule({ ...source, action: "require_fix" });
                yield* service.rule({ ...source, action: "undo_fix" });
                assert.isEmpty((yield* store.get(id))!.pendingRulings!);
              }
              yield* service.rule({
                ...source,
                action: "require_fix",
                note: "Fix before shipping",
              });
              const followUp = yield* service.respond({
                loopId: id,
                round: 1,
                action: "send_rulings",
              });
              assert.isUndefined(followUp.pendingRulings);
              assert.equal(followUp.rounds[0]?.apply?.decisions[0]?.decision, decision);
              if (mode === "retry") {
                const waiting = yield* until("waiting");
                assert.isOk(waiting.rounds.at(-1)?.apply?.runId);
                const stopped = yield* service.stop({ loopId: id });
                const expected = [{ findingId: "C1", note: "Fix before shipping" }];
                assert.deepEqual(stopped.pendingRulings, expected);
                assert.isUndefined(stopped.rounds.at(-1)?.apply?.rulings);
                const retry = yield* service.respond({
                  loopId: id,
                  round: 2,
                  action: "send_rulings",
                });
                assert.deepEqual(retry.rounds.at(-1)?.apply?.rulings, expected);
                yield* Deferred.await(holding);
                yield* Deferred.succeed(release, undefined);
                const unanswered = yield* until("finished");
                assert.equal(unanswered.endReason, "failed");
                assert.deepEqual(unanswered.pendingRulings, expected);
                yield* service.rule({ ...source, action: "undo_fix" });
                yield* service.rule({ ...source, action: "require_fix" });
                return;
              }
            }
            if (mode === "queued") {
              yield* Deferred.await(holding);
              for (const modelSelection of [codexModel, claudeModel]) {
                yield* orchestrator.dispatch({
                  type: "message.dispatch",
                  commandId: CommandId.make(modelSelection.instanceId),
                  messageId: MessageId.make(modelSelection.instanceId),
                  threadId,
                  modelSelection,
                  text: "Start a different task",
                  attachments: [],
                  dispatchMode: { type: "queue_after_active" },
                  createdBy: "user",
                  creationSource: "web",
                });
              }
              yield* Deferred.succeed(release, undefined);
              assert.equal((yield* until("waiting")).phase, "applying");
              const next = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
              assert.equal(next.status, "queued");
              yield* orchestrator.dispatch({
                type: "queued-run.start",
                commandId: CommandId.make("start-other"),
                threadId,
                runId: next.id,
              });
              assert.equal((yield* until("finished")).endReason, "failed");
              return;
            }
            if (!enabled) {
              const waiting = yield* until("waiting");
              assert.equal(waiting.phase, "applying", waiting.endDetail);
              const runId = waiting.rounds[0]!.apply!.runId!;
              if (mode === "stop") {
                const stopped = yield* service.stop({ loopId: id });
                assert.equal(stopped.endReason, "stopped");
                assert.isFalse(
                  (yield* orchestrator.getThreadProjection(threadId)).thread.limitRecovery
                    ?.autoResume,
                );
                return;
              }
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make("resume"),
                messageId: MessageId.make("resume"),
                threadId,
                manualContinuationOfRunId: runId,
                text: "",
                attachments: [],
                modelSelection: claudeModel,
                dispatchMode: { type: "start_immediately" },
                createdBy: "user",
                creationSource: "web",
              });
            }
            yield* Deferred.await(holding);
            const resumed = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            yield* orchestrator.dispatch({
              type: "run.output.submit",
              threadId,
              commandId: CommandId.make("output"),
              runId: resumed.id,
              value: {
                summary: "Done",
                decisions: [{ findingId: "C1", decision: "rejected", reason: "It is covered." }],
              },
            });
            yield* Deferred.succeed(release, undefined);
            const loop = yield* until("finished");
            assert.equal(
              loop.endReason,
              mode === "ruling" ? "finished_by_user" : "nothing_accepted",
              loop.endDetail,
            );
            assert.equal(loop.implementer.modelSelection.instanceId, claudeModel.instanceId);
            assert.equal(loop.rounds.length, mode === "ruling" ? 2 : 1);
            assert.equal(loop.rounds.at(-1)?.apply?.decisions.length, 1);
            assert.equal(loop.rounds.at(-1)?.apply?.runId, resumed.id);
            const turns = yield* Ref.get(capturedTurns);
            assert.lengthOf(turns, advance ? 1 : 2);
            const text = turns.at(-1)!.text;
            assert.include(text, "Saved finding");
            if (mode === "ruling") {
              yield* Effect.flip(
                service.rule({ loopId: id, findingId: "C1", action: "require_fix" }),
              );
              assert.include(text, "Fix before shipping");
              assert.include(text, "You must fix");
              assert.notInclude(text, "Reject the ones");
              assert.notInclude(text, "Keep this note");
            } else {
              assert.include(text, "Keep this note");
            }
            assert.notInclude(text, "Excluded finding");
          }).pipe(Effect.provide(CrossReview.layer));
        }).pipe(Effect.provide(services));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
