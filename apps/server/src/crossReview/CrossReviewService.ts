// Cross-review: other agents review a thread's changes, its own agent weighs their findings, and
// the loop repeats until reviewers find nothing new or a stop condition holds.
import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  CROSS_REVIEW_MAX_REVIEWERS,
  crossReviewApplyMessageId,
  CrossReviewError,
  type CrossReviewEndReason,
  type CrossReviewChoices,
  type CrossReviewFalseAlarm,
  type CrossReviewProjectInput,
  type CrossReviewRuleInput,
  type CrossReviewTrackRecord,
  type CrossReviewLoop,
  CrossReviewLoopId,
  type CrossReviewRespondInput,
  type CrossReviewReview,
  type CrossReviewRound,
  type CrossReviewStartInput,
  type CrossReviewStepStatus,
  type CrossReviewStopInput,
  type CrossReviewThreadEvent,
  type CrossReviewThreadInput,
  crossReviewChoices,
  crossReviewDisagreementIds,
  crossReviewersFor,
  isCrossReviewProviderReady,
  sameCrossReviewer,
} from "@t3tools/contracts/crossReview";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  isListedThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as LeadHandoff from "../orchestration-v2/leadHandoff.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CrossReviewStore from "./CrossReviewStore.ts";
import {
  applyOutput,
  type CrossReviewOutput,
  failedSubmission,
  reviewOutput,
} from "./crossReviewOutput.ts";
import {
  afterApply,
  afterReviews,
  assignFindingIds,
  clip,
  filterFalseAlarms,
  findingPrefixes,
  MAX_FINDINGS_PER_REVIEW,
  normalizeDecisions,
  reviewerKeys,
  reviewerTrackRecords,
  sentFindings,
} from "./crossReviewLogic.ts";
import {
  applyPrompt,
  firstAuditPrompt,
  firstReviewPrompt,
  followUpReviewPrompt,
  recoverOutputPrompt,
  reviewFileMarkdown,
  type ReviewScope,
  taskContextOf,
} from "./crossReviewPrompts.ts";
import * as CrossReviewWorkspace from "./crossReviewWorkspace.ts";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE_MS = Duration.toMillis(Duration.minutes(10));
// Times a turn that ended without its result as data is asked for it again.
const CORRECTIONS = 2;
const INCOMPLETE_RESULT =
  "The submitted result was incomplete or did not match the requested format.";
// A pending ruling must stay reachable for undo even after newer reviews fill the history window.
const LOOPS_SENT_PER_THREAD = 10;

interface ExpectedResult<A> {
  readonly output: CrossReviewOutput<A>;
  readonly complete: (value: A) => boolean;
}

const failed = (problem: string) => (cause: unknown) =>
  new CrossReviewError({
    problem: `${problem}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const isCrossReviewError = Schema.is(CrossReviewError);

const problemOf = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return isCrossReviewError(error)
    ? error.problem
    : error instanceof Error
      ? error.message
      : String(error);
};

const reviewMessageId = (loopId: string, round: number, index: number, correction?: number) =>
  MessageId.make(
    `crossreview:${loopId}:round:${round}:reviewer:${index}${correction === undefined ? "" : `:fix:${correction + 1}`}`,
  );

const currentRound = (loop: CrossReviewLoop): CrossReviewRound | undefined => loop.rounds.at(-1);
const completedReviewers = (loop: CrossReviewLoop) =>
  loop.rounds
    .findLast((round) => round.reviews.length > 0)
    ?.reviews.flatMap((review) => (review.status === "completed" ? [review.modelSelection] : [])) ??
  [];
const continuationOf = (runs: ReadonlyArray<OrchestrationV2Run>, runId: RunId) =>
  runs.find(
    (run) => run.manualContinuationOfRunId === runId || run.usageLimitContinuationOfRunId === runId,
  );

const withRound = (
  loop: CrossReviewLoop,
  change: (round: CrossReviewRound) => CrossReviewRound,
): CrossReviewLoop => ({
  ...loop,
  rounds: loop.rounds.map((round, index) =>
    index === loop.rounds.length - 1 ? change(round) : round,
  ),
});

const withReview = (
  loop: CrossReviewLoop,
  index: number,
  change: (review: CrossReviewReview) => CrossReviewReview,
) =>
  withRound(loop, (round) => ({
    ...round,
    reviews: round.reviews.map((review, at) => (at === index ? change(review) : review)),
  }));

const isRunning = (status: CrossReviewStepStatus) => status === "starting" || status === "running";

/** Ends whatever step was still under way, as the loop's ending says. */
const settleSteps = (loop: CrossReviewLoop, status: "stopped" | "failed") => {
  const apply = currentRound(loop)?.apply;
  const retry = apply && isRunning(apply.status) ? apply.rulings : undefined;
  const settled = withRound(loop, (round) => ({
    ...round,
    reviews: round.reviews.map((review) =>
      isRunning(review.status) ? { ...review, status } : review,
    ),
    ...(apply && isRunning(apply.status)
      ? {
          apply: {
            ...apply,
            status,
            waitingForLimit: undefined,
            rulings: undefined,
          },
        }
      : {}),
  }));
  return retry
    ? { ...settled, pendingRulings: [...retry, ...(loop.pendingRulings ?? [])] }
    : settled;
};

const providerLabel = (providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) => {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return (
    provider?.displayName ??
    (provider === undefined ? undefined : PROVIDER_DISPLAY_NAMES[provider.driver]) ??
    selection.instanceId
  );
};

const modelLabel = (providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) => {
  const model = providers
    .find((candidate) => candidate.instanceId === selection.instanceId)
    ?.models.find((candidate) => candidate.slug === selection.model);
  return model?.shortName ?? model?.name ?? selection.model;
};

/** Labels that tell reviewers apart: the provider's name, with the model when two share it. */
const reviewerLabels = (
  providers: ReadonlyArray<ServerProvider>,
  selections: ReadonlyArray<ModelSelection>,
) => {
  const bases = selections.map((selection) => providerLabel(providers, selection));
  const baseCounts = selections.map(
    (_, index) => bases.filter((base) => base === bases[index]).length,
  );
  const labels = selections.map((selection, index) =>
    baseCounts[index]! > 1
      ? `${bases[index]} (${modelLabel(providers, selection)})`
      : bases[index]!,
  );
  return labels.map((label, index) =>
    labels.some((other, at) => at !== index && other === label)
      ? baseCounts[index]! > 1
        ? `${bases[index]} (${modelLabel(providers, selections[index]!)}, ${selections[index]!.instanceId})`
        : `${label} (${selections[index]!.instanceId})`
      : label,
  );
};

export interface CrossReviewServiceShape {
  readonly start: (
    input: CrossReviewStartInput,
  ) => Effect.Effect<CrossReviewLoop, CrossReviewError>;
  readonly stop: (input: CrossReviewStopInput) => Effect.Effect<CrossReviewLoop, CrossReviewError>;
  readonly respond: (
    input: CrossReviewRespondInput,
  ) => Effect.Effect<CrossReviewLoop, CrossReviewError>;
  readonly rule: (input: CrossReviewRuleInput) => Effect.Effect<void, CrossReviewError>;
  readonly trackRecord: (
    input: CrossReviewProjectInput,
  ) => Effect.Effect<ReadonlyArray<CrossReviewTrackRecord>, CrossReviewError>;
  readonly subscribeFalseAlarms: (
    input: CrossReviewProjectInput,
  ) => Stream.Stream<ReadonlyArray<CrossReviewFalseAlarm>, CrossReviewError>;
  readonly listThread: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<CrossReviewLoop>, CrossReviewError>;
  readonly subscribeThread: (
    input: CrossReviewThreadInput,
  ) => Stream.Stream<CrossReviewThreadEvent, CrossReviewError>;
}

export class CrossReviewService extends Context.Service<
  CrossReviewService,
  CrossReviewServiceShape
>()("t3/crossReview/CrossReviewService") {}

const make = Effect.gen(function* () {
  const store = yield* CrossReviewStore.CrossReviewStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const chooseLead = yield* LeadHandoff.make(threads.getThreadShell);
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const setupTracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const workspace = yield* CrossReviewWorkspace.make;
  const changes = yield* PubSub.unbounded<CrossReviewLoop>();
  const alarmChanges = yield* PubSub.unbounded<ProjectId>();
  const writes = yield* Semaphore.make(1);
  const runners = yield* FiberMap.make<CrossReviewLoopId>();

  const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const load = Effect.fn("CrossReviewService.load")(function* (loopId: CrossReviewLoopId) {
    const loop = yield* store.get(loopId);
    if (loop === null) {
      return yield* new CrossReviewError({ problem: "This cross-review no longer exists." });
    }
    return loop;
  });

  const save = (loop: CrossReviewLoop) =>
    store.put(loop).pipe(Effect.andThen(PubSub.publish(changes, loop)), Effect.as(loop));

  const mutate = (
    loopId: CrossReviewLoopId,
    change: (loop: CrossReviewLoop) => Effect.Effect<CrossReviewLoop, CrossReviewError>,
    allowFinished = false,
  ) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const loop = yield* load(loopId);
        if (!allowFinished && loop.phase === "finished") return loop;
        const next = yield* change(loop);
        if (next === loop) return loop;
        return yield* save({ ...next, updatedAt: yield* nowIso });
      }),
    );
  const update = (loopId: CrossReviewLoopId, change: (loop: CrossReviewLoop) => CrossReviewLoop) =>
    mutate(loopId, (loop) => Effect.succeed(change(loop)));

  const liveShell = Effect.fn("CrossReviewService.liveShell")(function* (threadId: ThreadId) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(failed("Could not read the thread")));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new CrossReviewError({ problem: "The thread was deleted." });
    }
    return shell;
  });

  const checkoutOf = (loop: CrossReviewLoop, shell: OrchestrationV2ThreadShell) =>
    workspace.checkout({
      threadId: loop.threadId,
      projectId: loop.projectId,
      worktreePath: shell.worktreePath,
    });

  const reviewFolder = (loop: CrossReviewLoop) =>
    loop.config.files === "off" ? null : loop.config.folder;

  const removeSnapshots = (loop: CrossReviewLoop) =>
    threads.getThreadShell(loop.threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : checkoutOf(loop, shell).pipe(
              Effect.flatMap((checkout) =>
                workspace.deleteLoopRefs({ cwd: checkout.cwd, loopId: loop.id }),
              ),
            ),
      ),
      Effect.ignore,
    );

  const finish = Effect.fn("CrossReviewService.finish")(function* (
    loopId: CrossReviewLoopId,
    endReason: CrossReviewEndReason,
    endDetail?: string,
  ) {
    const loop = yield* update(loopId, (current) => ({
      ...settleSteps(current, endReason === "failed" ? "failed" : "stopped"),
      phase: "finished",
      endReason,
      ...(endDetail === undefined || endDetail.trim() === ""
        ? {}
        : { endDetail: clip(endDetail, 2_000) }),
    }));
    yield* removeSnapshots(loop);
    return loop;
  });

  const trackApply = Effect.fn("CrossReviewService.trackApply")(function* (
    loopId: CrossReviewLoopId,
    run: OrchestrationV2Run,
    waitingForLimit = false,
  ) {
    const available = yield* providers.getProviders;
    yield* update(loopId, (current) => {
      const apply = currentRound(current)?.apply;
      if (
        apply === undefined ||
        (apply.runId === run.id &&
          apply.status === "running" &&
          !!apply.waitingForLimit === waitingForLimit &&
          sameCrossReviewer(current.implementer.modelSelection, run.modelSelection))
      )
        return current;
      return withRound(
        {
          ...current,
          implementer: {
            modelSelection: run.modelSelection,
            label: providerLabel(available, run.modelSelection),
          },
        },
        (entry) => ({
          ...entry,
          apply: {
            ...apply,
            runId: run.id,
            status: "running",
            waitingForLimit: waitingForLimit || undefined,
          },
        }),
      );
    });
  });

  const usageLimit = Effect.fn("CrossReviewService.usageLimit")(function* (
    run: OrchestrationV2Run,
  ) {
    const { turnItems } = yield* threads
      .getThreadRecords(run.threadId, ["turnItems"], {
        turnItemTypes: ["error"],
        turnItemRunIds: [run.id],
      })
      .pipe(Effect.mapError(failed("Could not read the turn failure")));
    const failure = latestRootProviderFailure(run, turnItems);
    return failure?.class === "usage_limit" ? failure : undefined;
  });

  // Keep the round and its checkout snapshots until this exact turn resumes or the loop stops.
  const resumeApply = Effect.fn("CrossReviewService.resumeApply")(function* (
    loopId: CrossReviewLoopId,
    run: OrchestrationV2Run,
  ) {
    const { threadId } = run;
    const loop = yield* load(loopId);
    let attemptHandoff = !currentRound(loop)?.apply?.waitingForLimit;
    while (true) {
      const afterSequence = yield* threads
        .getThreadEventSequence(threadId)
        .pipe(Effect.mapError(failed("Could not watch the thread")));
      const { runs, thread } = yield* threads
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.mapError(failed("Could not read the resumed turn")));
      const next = continuationOf(runs, run.id);
      if (next) return next;
      if (
        latestExecutedRun(runs)?.id !== run.id ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.settledOverride === "settled"
      )
        return;
      if (attemptHandoff) {
        attemptHandoff = false;
        yield* orchestrator
          .handoffLimitedLead(run, completedReviewers(loop))
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not hand off a cross-review", { loopId, cause }),
            ),
          );
        continue;
      }
      yield* trackApply(loopId, run, true);
      const change = yield* threads.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "run.created" ||
            (event.type === "run.updated" && event.payload.status !== "queued") ||
            event.type === "thread.deleted" ||
            event.type === "thread.archived" ||
            event.type === "thread.settled",
        ),
        Stream.runHead,
        Effect.mapError(failed("Could not watch the thread")),
      );
      if (Option.isNone(change)) return;
    }
  });

  const waitForRun = Effect.fn("CrossReviewService.waitForRun")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly applyLoopId?: CrossReviewLoopId | undefined;
  }) {
    let runId = input.runId;
    let waitForTeam = false;
    while (true) {
      const waited = yield* threads
        .waitForThread({
          projectId: input.projectId,
          threadId: input.threadId,
          runId,
          untilDelegatedWorkSettled: waitForTeam,
          timeoutMs: WAIT_SLICE_MS,
        })
        .pipe(Effect.mapError(failed("Could not wait for the turn")));
      if (waited.timedOut) continue;
      if (waited.run === null) {
        return yield* new CrossReviewError({ problem: "The turn could not be found." });
      }
      // A lead can end its turn to wait for members. Its wake submits against the original run.
      if (!waitForTeam && waited.run.status === "completed" && waited.run.output === undefined) {
        waitForTeam = true;
        continue;
      }
      const run = waited.run.output === undefined ? (waited.resultRun ?? waited.run) : waited.run;
      if (
        input.applyLoopId === undefined ||
        run.status !== "failed" ||
        run.output !== undefined ||
        !(yield* usageLimit(run))
      )
        return run;
      const resumed = yield* resumeApply(input.applyLoopId, run);
      if (!resumed) return run;
      yield* trackApply(input.applyLoopId, resumed);
      runId = resumed.id;
      waitForTeam = false;
    }
  });

  /** Waits until the thread has no turn running or queued, such as the one the user started. */
  const waitUntilIdle = Effect.fn("CrossReviewService.waitUntilIdle")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    while (true) {
      const waited = yield* threads
        .waitForThread({ projectId: shell.projectId, threadId: shell.id, timeoutMs: WAIT_SLICE_MS })
        .pipe(Effect.mapError(failed("Could not wait for the thread")));
      if (!waited.timedOut) return;
    }
  });

  const existingRun = Effect.fn("CrossReviewService.existingRun")(function* (
    threadId: ThreadId,
    messageId: MessageId,
  ) {
    const { messages } = yield* threads
      .getThreadRecords(threadId, ["messages"], { messageIds: [messageId] })
      .pipe(Effect.mapError(failed("Could not read the thread")));
    return messages[0]?.runId ?? null;
  });

  // Ids derive from the loop, round and step, so a send repeated after a restart finds its turn.
  const send = Effect.fn("CrossReviewService.send")(function* (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly text: string;
    readonly applyLoopId?: CrossReviewLoopId | undefined;
    readonly outputSchema?: Readonly<Record<string, Schema.Json>>;
  }) {
    const existing = yield* existingRun(input.threadId, input.messageId);
    if (existing !== null) return existing;
    const loop = input.applyLoopId === undefined ? undefined : yield* load(input.applyLoopId);
    const promotion =
      loop === undefined
        ? undefined
        : yield* chooseLead(yield* liveShell(input.threadId), {
            reviewers: completedReviewers(loop),
          });
    const sent = yield* threads
      .sendToThread({
        projectId: input.projectId,
        commandId: CommandId.make(input.messageId),
        threadId: input.threadId,
        messageId: input.messageId,
        text: input.text,
        attachments: [],
        mode: "queue",
        ...(promotion === undefined ? {} : { modelSelection: promotion }),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        createdBy: "system",
        creationSource: "server",
      })
      .pipe(Effect.mapError(failed("Could not send to the thread")));
    if (input.applyLoopId !== undefined) yield* trackApply(input.applyLoopId, sent.run);
    return sent.run.id;
  });

  const replyOf = Effect.fn("CrossReviewService.replyOf")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    const records = yield* threads
      .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [run.id],
        turnItemRunId: run.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds: run.activeAttemptId === null ? [] : [run.activeAttemptId],
      })
      .pipe(Effect.mapError(failed("Could not read the turn's reply")));
    return subagentResultForRun(records, run).text;
  });

  const turnFailure = Effect.fn("CrossReviewService.turnFailure")(function* (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    if (run.status === "interrupted" || run.status === "cancelled") return "Its turn was stopped.";
    const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
    return shell?.lastError ?? `Its turn ended as ${run.status}.`;
  });

  const recoverOutput = Effect.fn("CrossReviewService.recoverOutput")(function* <A>(
    run: OrchestrationV2Run,
    originalId: RunId,
    { output, complete }: ExpectedResult<A>,
  ) {
    // If the agent uses the tool during a correction, the server stores it on the original turn.
    const { turnItems, runs } = yield* threads
      .getThreadRecords(run.threadId, ["turnItems", "runs"], {
        runIds: [originalId],
        turnItemRunId: run.id,
        turnItemTypes: ["assistant_message"],
      })
      .pipe(Effect.mapError(failed("Could not read the turn's reply")));
    const submitted = runs[0]?.status === "completed" ? runs[0].output : undefined;
    const late = submitted === undefined ? null : output.decode(submitted.value);
    if (late !== null && complete(late)) return { value: late };
    const reply = turnItems.findLast(
      (item) =>
        item.type === "assistant_message" &&
        item.parentItemId === null &&
        item.providerThreadId === run.providerThreadId &&
        item.delivery !== "async" &&
        !item.id.startsWith("limit-report:"),
    );
    const text =
      reply?.type === "assistant_message" &&
      reply.status === "completed" &&
      !reply.streaming &&
      (reply.phase === undefined || reply.phase === "final_answer")
        ? reply.text
        : "";
    const value = text ? output.fromText(text) : null;
    if (value !== null && complete(value)) return { value };
    // An accepted submission supersedes earlier timed-out attempts, even if it was incomplete.
    if (run.output !== undefined) return { value: null, failure: INCOMPLETE_RESULT };
    const failedTools = yield* threads
      .getThreadRecords(run.threadId, ["turnItems"], {
        turnItemRunId: run.id,
        turnItemTypes: ["dynamic_tool"],
        turnItemStatuses: ["failed", "cancelled", "interrupted"],
      })
      .pipe(Effect.mapError(failed("Could not read the submission")));
    const submission = failedSubmission(
      failedTools.turnItems.filter((item) => item.providerThreadId === run.providerThreadId),
    );
    const attempted = submission?.json === undefined ? null : output.fromText(submission.json);
    if (attempted !== null && complete(attempted)) return { value: attempted };
    if (attempted !== null || value !== null || late !== null)
      return { value: null, failure: INCOMPLETE_RESULT };
    return {
      value: null,
      failure:
        submission?.failure ??
        (/^\s*(?:\{|```)/.test(text)
          ? "The final reply contained incomplete or invalid JSON for this task."
          : undefined),
    };
  });

  const resultOf = Effect.fn("CrossReviewService.resultOf")(function* <A>(
    input: ExpectedResult<A> & {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly applyLoopId?: CrossReviewLoopId;
      readonly correctionId: (correction?: number) => MessageId;
      readonly trackCorrection?: (runId: RunId) => Effect.Effect<unknown, CrossReviewError>;
    },
  ) {
    let run = yield* waitForRun(input);
    let failure =
      "The agent finished without submitting a result or including the requested JSON in its final reply.";
    let correction = 0;
    for (let i = 0; i < CORRECTIONS; i++) {
      if (run.userMessageId === input.correctionId(i)) correction = i + 1;
    }
    const originalId =
      correction > 0
        ? ((yield* existingRun(input.threadId, input.correctionId())) ?? input.runId)
        : input.runId;
    for (; ; correction += 1) {
      const decoded = run.output === undefined ? null : input.output.decode(run.output.value);
      if (
        decoded !== null &&
        input.complete(decoded) &&
        (run.status === "completed" || (run.status === "failed" && (yield* usageLimit(run))))
      )
        return { run, value: decoded, failure: null, recovered: false } as const;
      if (run.status !== "completed") {
        return {
          run,
          value: null,
          failure: yield* turnFailure(input.threadId, run),
        } as const;
      }
      const recovered = yield* recoverOutput(run, originalId, input);
      if (recovered.value !== null)
        return { run, value: recovered.value, failure: null, recovered: true } as const;
      failure = recovered.failure ?? failure;
      if (correction >= CORRECTIONS) return { run, value: null, failure } as const;
      const runId = yield* send({
        projectId: input.projectId,
        threadId: input.threadId,
        messageId: input.correctionId(correction),
        text: recoverOutputPrompt(input.applyLoopId !== undefined, input.output.schema),
        applyLoopId: input.applyLoopId,
      });
      if (input.trackCorrection) yield* input.trackCorrection(runId);
      run = yield* waitForRun({ ...input, runId });
    }
  });

  const canSubmitOutput = (provider: ServerProvider) =>
    adapters.getMetadata === undefined
      ? Effect.succeed(true)
      : adapters.getMetadata(provider.instanceId).pipe(
          Effect.map(
            (metadata) => metadata.enabled && metadata.capabilities.tools.supportsMcpTools,
          ),
          Effect.orElseSucceed(() => false),
        );

  const defaultReviewers = Effect.fn("CrossReviewService.defaultReviewers")(function* (
    available: ReadonlyArray<ServerProvider>,
    implementer: ModelSelection,
    saved: CrossReviewChoices,
  ) {
    const reviewable =
      saved.reviewerList === null ? yield* Effect.filter(available, canSubmitOutput) : available;
    return crossReviewersFor(reviewable, implementer, saved.reviewers, saved.reviewerList);
  });

  const taskContext = Effect.fn("CrossReviewService.taskContext")(function* (threadId: ThreadId) {
    const { messages } = yield* threads
      .getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] })
      .pipe(Effect.mapError(failed("Could not read the thread's messages")));
    return taskContextOf(
      messages
        .filter((message) => !message.id.startsWith("crossreview:"))
        .map((message) => message.text),
    );
  });

  const beginRound = Effect.fn("CrossReviewService.beginRound")(function* (loop: CrossReviewLoop) {
    // A full audit launched from a worktree draft waits for that worktree before snapshotting.
    yield* setupTracker.awaitWorkspaceRelease(loop.threadId);
    const shell = yield* liveShell(loop.threadId);
    if (shell.worktreePath === null) {
      const setup = yield* setupTracker.get(loop.threadId);
      if (setup?.phase === "cancelled") return yield* finish(loop.id, "stopped");
      if (setup?.phase === "failed") {
        return yield* new CrossReviewError({
          problem: setup.error ?? "Worktree setup failed.",
        });
      }
    }
    yield* waitUntilIdle(shell);
    const checkout = yield* checkoutOf(loop, shell);
    const folder = reviewFolder(loop);
    if (loop.config.files === "local") {
      yield* workspace
        .excludeFromGit({ cwd: checkout.cwd, folder: loop.config.folder })
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not keep cross-review files out of Git", { cause }),
          ),
        );
    }
    const number = loop.rounds.length + 1;
    const current = yield* workspace.snapshot({
      cwd: checkout.cwd,
      loopId: loop.id,
      name: `round-${number}`,
      folder,
    });
    // A full audit's first round reads the project as it is, so it needs no change to start.
    if (number > 1 || loop.config.scope === "changes") {
      const changed = yield* workspace.changedPaths({
        cwd: checkout.cwd,
        from:
          number === 1
            ? workspace.startOf(checkout)
            : workspace.loopRef(loop.id, `round-${number - 1}`),
        to: current,
        folder,
      });
      if (changed.length === 0) return yield* finish(loop.id, "nothing_to_review");
    }
    const previous = currentRound(loop);
    const labels =
      previous === undefined
        ? reviewerLabels(yield* providers.getProviders, loop.config.reviewers)
        : previous.reviews.map((review) => review.label);
    const prefixes =
      previous === undefined
        ? findingPrefixes(labels)
        : previous.reviews.map((review) => review.findingPrefix);
    const keys = reviewerKeys(loop.config.reviewers);
    const startedAt = yield* nowIso;
    yield* update(loop.id, (current) => ({
      ...current,
      phase: "reviewing",
      rounds: [
        ...current.rounds,
        {
          number,
          startedAt,
          reviews: current.config.reviewers.map((modelSelection, index) => ({
            reviewerKey: keys[index]!,
            label: labels[index]!,
            findingPrefix: prefixes[index]!,
            modelSelection,
            threadId: previous?.reviews[index]?.threadId ?? null,
            runId: null,
            status: "starting",
            findings: [],
          })),
        },
      ],
    }));
  });

  const startReview = Effect.fn("CrossReviewService.startReview")(function* (input: {
    readonly loop: CrossReviewLoop;
    readonly round: CrossReviewRound;
    readonly index: number;
    readonly implementer: OrchestrationV2ThreadShell;
    /** Null in a full audit's first round, which reads the whole project rather than a change. */
    readonly scope: ReviewScope | null;
    readonly taskContext: Effect.Effect<string, CrossReviewError>;
    readonly falseAlarms: ReadonlyArray<CrossReviewFalseAlarm>;
  }) {
    const { loop, round, index, implementer, scope } = input;
    const review = round.reviews[index]!;
    const threadId = CrossReviewStore.reviewerThreadId(loop.id, index);
    const messageId = reviewMessageId(loop.id, round.number, index);
    const folder = reviewFolder(loop);
    const firstPrompt =
      scope === null
        ? Effect.succeed(
            firstAuditPrompt({
              implementerLabel: loop.implementer.label,
              reviewerCount: loop.config.reviewers.length,
              focus: loop.config.focus,
              reviewFolder: folder,
              falseAlarms: input.falseAlarms,
              maxFindings: MAX_FINDINGS_PER_REVIEW,
            }),
          )
        : Effect.map(input.taskContext, (context) =>
            firstReviewPrompt({
              implementerLabel: loop.implementer.label,
              reviewerCount: loop.config.reviewers.length,
              taskContext: context,
              scope,
              reviewFolder: folder,
              falseAlarms: input.falseAlarms,
            }),
          );
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError(failed("Could not read the reviewer's thread")));
    if (shell === null) {
      // Reviewer side chats of every loop sit under the same thread; the loop's number tells them apart.
      const ordinal =
        (yield* store.listThread(loop.threadId)).findIndex((entry) => entry.id === loop.id) + 1;
      const launched = yield* launches
        .launch({
          commandId: CommandId.make(messageId),
          threadId,
          projectId: loop.projectId,
          title: `${loop.config.scope === "project" ? "Full audit" : "Cross-review"}${ordinal > 1 ? ` ${ordinal}` : ""}: ${review.label}`,
          titleRenamed: true,
          modelSelection: review.modelSelection,
          runtimeMode: implementer.runtimeMode,
          interactionMode: "default",
          workspaceStrategy:
            implementer.worktreePath === null
              ? { type: "root" }
              : { type: "existing_worktree", worktreePath: implementer.worktreePath },
          initialMessage: {
            messageId,
            text: yield* firstPrompt,
            attachments: [],
            outputSchema: reviewOutput.schema,
          },
          createdBy: "system",
          creationSource: "server",
          sideChatOf: loop.threadId,
        })
        .pipe(Effect.mapError(failed("Could not start the reviewer")));
      const run = launched.projection.runs.find(
        (candidate) => candidate.userMessageId === messageId,
      );
      if (run === undefined) {
        return yield* new CrossReviewError({ problem: "The reviewer started without a turn." });
      }
      return { threadId, runId: run.id };
    }
    if (shell.deletedAt !== null) {
      return yield* new CrossReviewError({ problem: "The reviewer's thread was deleted." });
    }
    const existing = yield* existingRun(threadId, messageId);
    if (existing !== null) return { threadId, runId: existing };
    const last = loop.rounds.find((candidate) => candidate.number === round.number - 1);
    const lastReview = last?.reviews[index];
    const text =
      last === undefined || lastReview?.status !== "completed" || scope === null
        ? yield* firstPrompt
        : followUpReviewPrompt({
            round: round.number,
            implementerLabel: loop.implementer.label,
            ownFindings: lastReview.findings.map((finding) => {
              const decision = last.apply?.decisions.find(
                (candidate) => candidate.findingId === finding.id,
              );
              return {
                finding,
                ...(decision === undefined ? {} : { decision }),
                ...(last.apply?.excludedFindingIds.includes(finding.id) === true
                  ? { heldBack: true }
                  : {}),
              };
            }),
            otherFindingsApplied:
              last.apply?.decisions.some(
                (decision) =>
                  decision.decision === "accepted" &&
                  !lastReview.findings.some((finding) => finding.id === decision.findingId),
              ) === true,
            scope,
            reviewFolder: folder,
            falseAlarms: input.falseAlarms,
          });
    const runId = yield* send({
      projectId: loop.projectId,
      threadId,
      messageId,
      text,
      outputSchema: reviewOutput.schema,
    });
    return { threadId, runId };
  });

  const runReview = Effect.fn("CrossReviewService.runReview")(function* (input: {
    readonly loop: CrossReviewLoop;
    readonly round: CrossReviewRound;
    readonly index: number;
    readonly implementer: OrchestrationV2ThreadShell;
    readonly checkout: CrossReviewWorkspace.ThreadCheckout;
    readonly scope: ReviewScope | null;
    readonly taskContext: Effect.Effect<string, CrossReviewError>;
    readonly falseAlarms: ReadonlyArray<CrossReviewFalseAlarm>;
  }) {
    const { loop, round, index } = input;
    let review = round.reviews[index]!;
    if (!isRunning(review.status)) return;
    const started =
      review.runId !== null && review.threadId !== null
        ? { threadId: review.threadId, runId: review.runId }
        : yield* startReview(input);
    yield* update(loop.id, (current) =>
      withReview(current, index, (entry) => ({
        ...entry,
        threadId: started.threadId,
        runId: started.runId,
        status: "running",
      })),
    );
    const result = yield* resultOf({
      projectId: loop.projectId,
      threadId: started.threadId,
      runId: started.runId,
      output: reviewOutput,
      complete: (report) => report.verdict === "approve" || report.findings.length > 0,
      correctionId: (correction) => reviewMessageId(loop.id, round.number, index, correction),
      trackCorrection: (runId) =>
        update(loop.id, (current) => withReview(current, index, (entry) => ({ ...entry, runId }))),
    });
    if (!sameCrossReviewer(review.modelSelection, result.run.modelSelection)) {
      review = {
        ...review,
        modelSelection: result.run.modelSelection,
        label: providerLabel(yield* providers.getProviders, result.run.modelSelection),
      };
    }
    const actual = {
      modelSelection: review.modelSelection,
      label: review.label,
      runId: result.run.id,
    };
    if (result.value === null) {
      yield* update(loop.id, (current) =>
        withReview(current, index, (entry) => ({
          ...entry,
          ...actual,
          status: "failed",
          failure: result.failure,
        })),
      );
      return;
    }
    const report = result.value;
    const folder = reviewFolder(loop);
    const changedWorkspace = yield* workspace
      .snapshot({ cwd: input.checkout.cwd, loopId: loop.id, name: `check-${index}`, folder })
      .pipe(
        Effect.flatMap((check) =>
          workspace.changedPaths({
            cwd: input.checkout.cwd,
            from: workspace.loopRef(loop.id, `round-${round.number}`),
            to: check,
            folder,
          }),
        ),
        Effect.map((paths) => paths.length > 0),
        Effect.orElseSucceed(() => false),
      );
    const reply =
      folder !== null && result.run.status === "completed" && !result.recovered
        ? yield* replyOf(started.threadId, result.run).pipe(Effect.orElseSucceed(() => ""))
        : "";
    yield* mutate(loop.id, (current) =>
      Effect.gen(function* () {
        const {
          report: filtered,
          hidden,
          hiddenTitles,
        } = filterFalseAlarms(report, yield* store.falseAlarms(current.projectId));
        const findings = assignFindingIds(current, review, filtered);
        const allHidden = hidden > 0 && findings.length === 0;
        const verdict = allHidden ? "approve" : report.verdict;
        const summary = allHidden ? "" : clip(report.summary, 2_000);
        const file =
          folder === null
            ? undefined
            : yield* workspace
                .writeReviewFile({
                  cwd: input.checkout.cwd,
                  folder,
                  relativePath: CrossReviewWorkspace.reviewFileName({
                    loop: current,
                    threadTitle: input.implementer.title,
                    round: round.number,
                    review,
                  }),
                  contents: reviewFileMarkdown({
                    audit: current.config.scope === "project",
                    threadTitle: input.implementer.title,
                    round: round.number,
                    review: { ...review, verdict, summary },
                    findings,
                    reply: allHidden ? "" : reply,
                    reviewedAt: yield* nowIso,
                  }),
                })
                .pipe(
                  Effect.tapError((cause) =>
                    Effect.logWarning("Could not save a cross-review file", { cause }),
                  ),
                  Effect.orElseSucceed(() => undefined),
                );
        return withReview(current, index, (entry) => ({
          ...entry,
          ...actual,
          status: "completed",
          verdict,
          summary,
          ...(hidden > 0
            ? { hiddenFalseAlarms: hidden, hiddenFalseAlarmTitles: hiddenTitles }
            : {}),
          findings,
          ...(file === undefined ? {} : { file }),
          ...(changedWorkspace ? { changedWorkspace: true } : {}),
        }));
      }),
    );
  });

  const prepareApply = Effect.fn("CrossReviewService.prepareApply")(function* (
    loop: CrossReviewLoop,
    excluded: ReadonlyArray<string> = [],
    note?: string,
  ) {
    const round = currentRound(loop)!;
    const required = new Set(loop.pendingRulings?.map((entry) => entry.findingId));
    const held = new Set(excluded);
    for (const alarm of yield* store.falseAlarms(loop.projectId)) {
      if (alarm.loopId === loop.id) held.add(alarm.findingId);
    }
    const excludedFindingIds = round.reviews.flatMap((review) =>
      review.findings.flatMap(({ id }) => (held.has(id) && !required.has(id) ? [id] : [])),
    );
    return withRound({ ...loop, phase: "applying", pendingRulings: undefined }, (entry) => ({
      ...entry,
      apply: {
        messageId: crossReviewApplyMessageId(loop.id, entry.number),
        runId: null,
        status: "starting",
        excludedFindingIds,
        ...(required.size ? { rulings: loop.pendingRulings } : {}),
        ...(note ? { note } : {}),
        decisions: [],
      },
    }));
  });

  const runReviews = Effect.fn("CrossReviewService.runReviews")(function* (loop: CrossReviewLoop) {
    const round = currentRound(loop);
    if (round === undefined)
      return yield* update(loop.id, (current) => ({ ...current, phase: "waiting_for_thread" }));
    const implementer = yield* liveShell(loop.threadId);
    const checkout = yield* checkoutOf(loop, implementer);
    const audit = loop.config.scope === "project";
    const scope =
      audit && round.number === 1
        ? null
        : yield* workspace.scope({
            checkout,
            current: workspace.loopRef(loop.id, `round-${round.number}`),
            // An audit's round 2 starts from round 1's snapshot, so only later rounds have a "since".
            previous:
              round.number > (audit ? 2 : 1)
                ? workspace.loopRef(loop.id, `round-${round.number - 1}`)
                : null,
            folder: reviewFolder(loop),
            // Later rounds of an audit review its fixes: what changed since the project it read.
            ...(audit
              ? {
                  base: {
                    ref: workspace.loopRef(loop.id, "round-1"),
                    label: "the project as the audit found it",
                  },
                }
              : {}),
          });
    const context = yield* Effect.cached(taskContext(loop.threadId));
    const falseAlarms = yield* store.falseAlarms(loop.projectId, 50);
    yield* Effect.forEach(
      round.reviews,
      (_, index) =>
        runReview({
          loop,
          round,
          index,
          implementer,
          checkout,
          scope,
          taskContext: context,
          falseAlarms,
        }).pipe(
          Effect.catch((error) =>
            update(loop.id, (current) =>
              withReview(current, index, (entry) => ({
                ...entry,
                status: "failed",
                failure: error.problem,
              })),
            ),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
    const reviewed = yield* load(loop.id);
    const done = currentRound(reviewed);
    if (reviewed.phase !== "reviewing" || done === undefined) return;
    const { end } = afterReviews(done);
    if (end !== null && !reviewed.pendingRulings?.length) {
      const failures = done.reviews.flatMap((review) =>
        review.failure === undefined ? [] : [`${review.label}: ${review.failure}`],
      );
      return yield* finish(
        loop.id,
        end,
        end === "reviewers_failed" ? failures.join("\n") : undefined,
      );
    }
    yield* mutate(loop.id, (current) =>
      current.config.askEachStep
        ? Effect.succeed({ ...current, phase: "awaiting_send" as const })
        : prepareApply(current),
    );
  });

  const runApply = Effect.fn("CrossReviewService.runApply")(function* (loop: CrossReviewLoop) {
    const round = currentRound(loop);
    const apply = round?.apply;
    if (round === undefined || apply === undefined) {
      return yield* finish(loop.id, "failed", "The round had nothing to send.");
    }
    const sent = sentFindings(loop, round);
    if (sent.length === 0) return yield* finish(loop.id, "finished_by_user");
    const shell = yield* liveShell(loop.threadId);
    const checkout = yield* checkoutOf(loop, shell);
    const folder = reviewFolder(loop);
    let runId = apply.runId;
    if (runId === null) {
      runId = yield* existingRun(loop.threadId, apply.messageId);
      if (runId === null) {
        yield* workspace.snapshot({
          cwd: checkout.cwd,
          loopId: loop.id,
          name: `apply-${round.number}`,
          folder,
        });
        runId = yield* send({
          projectId: loop.projectId,
          threadId: loop.threadId,
          messageId: apply.messageId,
          applyLoopId: loop.id,
          text: applyPrompt({
            round: round.number,
            audit: loop.config.scope === "project",
            reviewerLabels: round.reviews
              .filter((review) => review.status === "completed")
              .map((review) => review.label),
            findings: sent,
            note: apply.note,
            rulings: apply.rulings,
          }),
          outputSchema: applyOutput.schema,
        });
      } else {
        const { runs } = yield* threads
          .getThreadRecords(loop.threadId, ["runs"], { runIds: [runId] })
          .pipe(Effect.mapError(failed("Could not read the turn")));
        if (runs[0]) yield* trackApply(loop.id, runs[0]);
      }
    }
    const findings = sent.map((entry) => entry.finding);
    const result = yield* resultOf({
      projectId: loop.projectId,
      threadId: loop.threadId,
      runId,
      output: applyOutput,
      complete: (response) => normalizeDecisions(findings, response).length === findings.length,
      applyLoopId: loop.id,
      correctionId: (correction) => crossReviewApplyMessageId(loop.id, round.number, correction),
    });
    if (result.value === null) {
      const stopped = result.run.status === "interrupted" || result.run.status === "cancelled";
      return yield* finish(
        loop.id,
        stopped ? "stopped" : "failed",
        `${(yield* load(loop.id)).implementer.label} did not answer the findings. ${result.failure}`,
      );
    }
    const response = result.value;
    const changed = yield* workspace
      .snapshot({ cwd: checkout.cwd, loopId: loop.id, name: `applied-${round.number}`, folder })
      .pipe(
        Effect.flatMap((after) =>
          workspace.changedPaths({
            cwd: checkout.cwd,
            from: workspace.loopRef(loop.id, `apply-${round.number}`),
            to: after,
            folder,
          }),
        ),
        Effect.map((paths) => paths.length > 0),
        Effect.orElseSucceed(() => true),
      );
    const answered = {
      ...apply,
      runId: result.run.id,
      waitingForLimit: undefined,
      status: "completed" as const,
      decisions: normalizeDecisions(findings, response),
      summary: clip(response.summary, 2_000),
      ...(changed ? {} : { unchanged: true }),
    };
    const end = round.reviews.length === 0 ? "finished_by_user" : afterApply(loop, round, answered);
    if (end !== null) {
      yield* update(loop.id, (current) =>
        withRound(current, (entry) => ({ ...entry, apply: answered })),
      );
      return yield* finish(loop.id, end);
    }
    yield* update(loop.id, (current) => ({
      ...withRound(current, (entry) => ({ ...entry, apply: answered })),
      phase: current.config.askEachStep ? "awaiting_next_round" : "waiting_for_thread",
    }));
  });

  /** Carries a loop on from wherever it stands; it stops at a step that waits for the user. */
  const drive = Effect.fn("CrossReviewService.drive")(
    function* (loopId: CrossReviewLoopId) {
      while (true) {
        const loop = yield* load(loopId);
        switch (loop.phase) {
          case "finished":
            return yield* removeSnapshots(loop);
          case "awaiting_send":
          case "awaiting_next_round":
            return;
          case "waiting_for_thread":
            yield* beginRound(loop);
            break;
          case "reviewing":
            yield* runReviews(loop);
            break;
          case "applying":
            yield* runApply(loop);
            break;
        }
      }
    },
    (effect, loopId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("A cross-review stopped on an error", { loopId, cause }).pipe(
                Effect.andThen(finish(loopId, "failed", problemOf(cause))),
                Effect.ignore,
              ),
        ),
      ),
  );

  const run = (loopId: CrossReviewLoopId) => FiberMap.run(runners, loopId, drive(loopId));

  const interruptTurns = (loop: CrossReviewLoop) => {
    const round = currentRound(loop);
    if (round === undefined) return Effect.void;
    const turns = [
      ...round.reviews.flatMap((review) =>
        isRunning(review.status) && review.threadId !== null && review.runId !== null
          ? [{ threadId: review.threadId, runId: review.runId }]
          : [],
      ),
      ...(round.apply !== undefined && isRunning(round.apply.status) && round.apply.runId !== null
        ? [{ threadId: loop.threadId, runId: round.apply.runId }]
        : []),
    ];
    return Effect.forEach(
      turns,
      (turn) =>
        threads
          .interruptThread({
            projectId: loop.projectId,
            threadId: turn.threadId,
            commandId: CommandId.make(`crossreview:${loop.id}:stop:${turn.runId}`),
            reason: "Its cross-review was stopped",
            runId: turn.runId,
            followRestart: true,
          })
          .pipe(Effect.ignore),
      { concurrency: "unbounded", discard: true },
    );
  };

  const start: CrossReviewServiceShape["start"] = Effect.fn("CrossReviewService.start")(
    function* (input) {
      const shell = yield* liveShell(input.threadId);
      if (!isListedThreadLineage(shell.lineage)) {
        return yield* new CrossReviewError({
          problem:
            "Cross-review runs in a main thread, not in a side chat, subagent or workflow step.",
        });
      }
      const preferences = yield* settings.getSettings.pipe(
        Effect.mapError(failed("Could not read settings")),
      );
      const current = preferences.crossReview;
      const scope = input.scope ?? "changes";
      const saved = crossReviewChoices(current, scope);
      const available = (yield* providers.getProviders).filter((provider) =>
        resolveProjectProviderInstanceEnabled(preferences, shell.projectId, provider.instanceId),
      );
      const implementer = shell.modelSelection;
      const chosen = input.reviewers ?? (yield* defaultReviewers(available, implementer, saved));
      const includeImplementer = input.includeImplementer ?? saved.includeImplementer;
      const own =
        input.implementerSelection ??
        saved.reviewerList?.find((entry) => sameCrossReviewer(entry, implementer)) ??
        implementer;
      if (own.instanceId !== implementer.instanceId) {
        return yield* new CrossReviewError({
          problem: "The thread's own review runs on the thread's provider.",
        });
      }
      const reviewers = [...chosen, ...(includeImplementer ? [own] : [])]
        .filter(
          (selection, index, all) =>
            all.findIndex((other) => sameCrossReviewer(other, selection)) === index,
        )
        .slice(0, CROSS_REVIEW_MAX_REVIEWERS);
      if (reviewers.length === 0) {
        return yield* new CrossReviewError({
          problem:
            saved.reviewerList !== null && input.reviewers === undefined
              ? "No other model is on the saved list. Add a reviewer in Settings or include the thread's model."
              : "No other provider is ready to review. Turn one on in Settings, or let this thread's model review too.",
        });
      }
      for (const selection of reviewers) {
        const provider = available.find(
          (candidate) => candidate.instanceId === selection.instanceId,
        );
        const label = providerLabel(available, selection);
        if (provider === undefined || !isCrossReviewProviderReady(provider)) {
          return yield* new CrossReviewError({ problem: `${label} is not ready to review.` });
        }
        if (!(yield* canSubmitOutput(provider))) {
          return yield* new CrossReviewError({
            problem: `${label} cannot hand back a review K2 Code can read. Pick another reviewer.`,
          });
        }
      }
      yield* workspace.checkout({
        threadId: shell.id,
        projectId: shell.projectId,
        worktreePath: shell.worktreePath,
      });
      const loop = yield* writes.withPermits(1)(
        Effect.gen(function* () {
          const loops = yield* store.listThread(shell.id);
          if (loops.some((candidate) => candidate.phase !== "finished")) {
            return yield* new CrossReviewError({
              problem: "A cross-review is already running in this thread.",
            });
          }
          const now = yield* nowIso;
          return yield* save({
            id: CrossReviewLoopId.make(yield* random.uuidV4()),
            threadId: shell.id,
            projectId: shell.projectId,
            implementer: {
              modelSelection: implementer,
              label: providerLabel(available, implementer),
            },
            config: {
              reviewers,
              maxRounds: input.maxRounds ?? saved.maxRounds,
              askEachStep: input.askEachStep ?? saved.askEachStep,
              files: current.files,
              folder: current.folder,
              scope,
              ...(scope === "project" && input.focus !== undefined ? { focus: input.focus } : {}),
            },
            phase: "waiting_for_thread",
            rounds: [],
            createdAt: now,
            updatedAt: now,
          });
        }),
      );
      yield* run(loop.id);
      return loop;
    },
  );

  const stop: CrossReviewServiceShape["stop"] = Effect.fn("CrossReviewService.stop")(
    function* (input) {
      const before = yield* load(input.loopId);
      if (before.phase === "finished") return before;
      yield* FiberMap.remove(runners, input.loopId);
      const latest = yield* load(input.loopId);
      const stopped = yield* finish(input.loopId, "stopped");
      const apply = currentRound(latest)?.apply;
      if (latest.phase === "applying" && apply?.runId) {
        // A limit can schedule recovery even while the provider has no turn to interrupt.
        const { runs } = yield* threads
          .getThreadRecords(latest.threadId, ["runs"])
          .pipe(Effect.mapError(failed("Could not read the turn")));
        let run = runs.find((entry) => entry.id === apply.runId);
        while (run?.status === "failed") {
          const next = continuationOf(runs, run.id);
          if (!next) break;
          run = next;
        }
        if (run?.status === "failed") {
          const limit = yield* usageLimit(run);
          if (limit?.resetAt)
            yield* orchestrator
              .dispatch({
                type: "thread.metadata.update",
                threadId: latest.threadId,
                commandId: CommandId.make(`crossreview:${latest.id}:cancel-recovery:${run.id}`),
                limitRecovery: {
                  runId: run.id,
                  resetAt: limit.resetAt,
                  autoResume: false,
                  snooze: false,
                },
              })
              .pipe(Effect.ignore);
        }
        if (run && run.id !== apply.runId) {
          yield* interruptTurns(
            withRound(latest, (entry) => ({ ...entry, apply: { ...apply, runId: run.id } })),
          );
          return stopped;
        }
      }
      yield* interruptTurns(latest);
      return stopped;
    },
  );

  const rule: CrossReviewServiceShape["rule"] = Effect.fn("CrossReviewService.rule")(function* ({
    loopId,
    findingId,
    action,
    note,
  }) {
    yield* mutate(
      loopId,
      (loop) =>
        Effect.gen(function* () {
          const finding = loop.rounds
            .flatMap((round) => round.reviews)
            .flatMap((review) => review.findings)
            .find((entry) => entry.id === findingId);
          if (!finding)
            return yield* new CrossReviewError({ problem: "This finding no longer exists." });
          const pending = loop.pendingRulings ?? [];
          if (action === "undo_fix") {
            if (!pending.some((entry) => entry.findingId === findingId)) {
              return yield* new CrossReviewError({ problem: "This ruling is no longer pending." });
            }
            return {
              ...loop,
              pendingRulings: pending.filter((entry) => entry.findingId !== findingId),
            };
          }
          if (action === "remove_false_alarm") {
            yield* store.removeFalseAlarm(loopId, findingId);
          } else {
            if (pending.some((entry) => entry.findingId === findingId)) {
              return yield* new CrossReviewError({ problem: "Undo the pending ruling first." });
            }
            const current = currentRound(loop);
            if (
              current?.apply &&
              isRunning(current.apply.status) &&
              sentFindings(loop, current).some((entry) => entry.finding.id === findingId)
            ) {
              return yield* new CrossReviewError({
                problem: "The agent is working on this finding.",
              });
            }
            if (action === "require_fix") {
              if (
                !loop.rounds.some((round) => crossReviewDisagreementIds(round).includes(findingId))
              ) {
                return yield* new CrossReviewError({ problem: "This finding is not disputed." });
              }
              if (
                loop.rounds.some(
                  (round) =>
                    round.apply?.status === "completed" &&
                    round.apply.rulings?.some((entry) => entry.findingId === findingId),
                )
              ) {
                return yield* new CrossReviewError({ problem: "This ruling was already sent." });
              }
              const alarms = yield* store.falseAlarms(loop.projectId);
              if (
                alarms.some((entry) => entry.loopId === loopId && entry.findingId === findingId)
              ) {
                return yield* new CrossReviewError({ problem: "Remove the false alarm first." });
              }
              return {
                ...loop,
                pendingRulings: [...pending, { findingId, note: note?.trim() || undefined }],
              };
            }
            if (
              loop.rounds.some(({ apply }) =>
                apply?.decisions.some(
                  (entry) => entry.findingId === findingId && entry.decision !== "rejected",
                ),
              )
            ) {
              return yield* new CrossReviewError({
                problem: "An accepted or deferred finding cannot be marked as a false alarm.",
              });
            }
            yield* store.markFalseAlarm({
              projectId: loop.projectId,
              loopId,
              findingId,
              file: finding.file ?? null,
              line: finding.line ?? null,
              severity: finding.severity,
              title: finding.title,
              note: note?.trim() || null,
              createdAt: yield* nowIso,
            });
          }
          yield* PubSub.publish(alarmChanges, loop.projectId);
          return loop;
        }),
      true,
    );
  });

  const subscribeFalseAlarms: CrossReviewServiceShape["subscribeFalseAlarms"] = ({ projectId }) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(alarmChanges);
        return Stream.concat(Stream.make(projectId), Stream.fromSubscription(subscription)).pipe(
          Stream.filter((id) => id === projectId),
          Stream.mapEffect((id) => store.falseAlarms(id)),
        );
      }),
    );

  const trackRecord: CrossReviewServiceShape["trackRecord"] = Effect.fn(
    "CrossReviewService.trackRecord",
  )(function* ({ projectId }) {
    return reviewerTrackRecords(
      yield* store.recentProjectLoops(projectId),
      yield* store.falseAlarms(projectId),
    );
  });

  const respond: CrossReviewServiceShape["respond"] = Effect.fn("CrossReviewService.respond")(
    function* (input) {
      const answered = yield* mutate(
        input.loopId,
        (loop) =>
          Effect.gen(function* () {
            const round = currentRound(loop);
            if (input.action === "send_rulings") {
              if (
                loop.phase !== "finished" ||
                round?.number !== input.round ||
                !loop.pendingRulings?.length
              ) {
                return yield* new CrossReviewError({
                  problem: "There are no pending rulings to send for this step.",
                });
              }
              if (
                (yield* store.listThread(loop.threadId)).some((entry) => entry.phase !== "finished")
              ) {
                return yield* new CrossReviewError({
                  problem: "A cross-review is already running in this thread.",
                });
              }
              yield* liveShell(loop.threadId);
              return yield* prepareApply({
                ...loop,
                endReason: undefined,
                endDetail: undefined,
                rounds: [
                  ...loop.rounds,
                  { number: round.number + 1, startedAt: yield* nowIso, reviews: [] },
                ],
              });
            }
            const waiting =
              (input.action === "send" && loop.phase === "awaiting_send") ||
              (input.action === "next_round" && loop.phase === "awaiting_next_round") ||
              (input.action === "finish" &&
                (loop.phase === "awaiting_send" || loop.phase === "awaiting_next_round"));
            if (!waiting || round === undefined || round.number !== input.round) {
              return yield* new CrossReviewError({ problem: "This step was already answered." });
            }
            if (input.action === "finish") {
              const finished: CrossReviewLoop = {
                ...loop,
                phase: "finished",
                endReason: "finished_by_user",
              };
              return finished;
            }
            if (input.action === "next_round") {
              const next: CrossReviewLoop = { ...loop, phase: "waiting_for_thread" };
              return next;
            }
            const next = yield* prepareApply(loop, input.excludedFindingIds, input.note?.trim());
            if (!sentFindings(next, currentRound(next)!).length) {
              return yield* new CrossReviewError({
                problem: "Send at least one finding, or finish the cross-review.",
              });
            }
            return next;
          }),
        input.action === "send_rulings",
      );
      if (answered.phase === "finished") yield* removeSnapshots(answered);
      else yield* run(answered.id);
      return answered;
    },
  );

  const listThread: CrossReviewServiceShape["listThread"] = (threadId) =>
    store
      .listThread(threadId)
      .pipe(
        Effect.map((loops) =>
          loops.filter(
            (loop, index) =>
              index >= loops.length - LOOPS_SENT_PER_THREAD ||
              loop.phase !== "finished" ||
              !!loop.pendingRulings?.length,
          ),
        ),
      );

  const subscribeThread: CrossReviewServiceShape["subscribeThread"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribed before the read, so a change in between still arrives.
        const subscription = yield* PubSub.subscribe(changes);
        const loops = yield* listThread(input.threadId);
        return Stream.concat(
          Stream.make({ type: "snapshot", loops } as const),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((loop) => loop.threadId === input.threadId),
            Stream.map((loop) => ({ type: "upsert", loop }) as const),
          ),
        );
      }),
    );

  // A restart picks up every loop that was under way; one waiting for the user stays waiting.
  yield* store.listActive().pipe(
    Effect.flatMap((loops) =>
      Effect.forEach(
        loops.filter(
          (loop) => loop.phase !== "awaiting_send" && loop.phase !== "awaiting_next_round",
        ),
        (loop) => run(loop.id),
        { discard: true },
      ),
    ),
    Effect.catch((cause) => Effect.logWarning("Could not resume cross-reviews", { cause })),
    Effect.forkScoped,
  );

  return CrossReviewService.of({
    start,
    stop,
    respond,
    rule,
    subscribeFalseAlarms,
    trackRecord,
    listThread,
    subscribeThread,
  });
});

export const layer = Layer.effect(CrossReviewService, make).pipe(
  Layer.provide(CrossReviewStore.layer),
);
