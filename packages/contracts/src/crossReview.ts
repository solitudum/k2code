import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import type { ServerProvider } from "./server.ts";

export const CrossReviewLoopId = TrimmedNonEmptyString.pipe(Schema.brand("CrossReviewLoopId"));
export type CrossReviewLoopId = typeof CrossReviewLoopId.Type;

export const CrossReviewSeverity = Schema.Literals(["blocker", "major", "minor", "nit"]);
export type CrossReviewSeverity = typeof CrossReviewSeverity.Type;

export const CrossReviewVerdict = Schema.Literals(["approve", "changes_requested"]);
export type CrossReviewVerdict = typeof CrossReviewVerdict.Type;

export const CrossReviewDecisionKind = Schema.Literals(["accepted", "rejected", "deferred"]);
export type CrossReviewDecisionKind = typeof CrossReviewDecisionKind.Type;

/** The most rounds a loop runs, also when it runs until reviewers find nothing new. */
export const CROSS_REVIEW_ROUND_CEILING = 10;
export const CROSS_REVIEW_MAX_REVIEWERS = 6;

export const CrossReviewMaxRounds = Schema.Union([
  Schema.Literal("untilClean"),
  PositiveInt.check(Schema.isLessThanOrEqualTo(5)),
]);
export type CrossReviewMaxRounds = typeof CrossReviewMaxRounds.Type;

/** What a loop reviews: what the thread changed, or the whole project from scratch (a full audit). */
export const CrossReviewScope = Schema.Literals(["changes", "project"]);
export type CrossReviewScope = typeof CrossReviewScope.Type;

export const CROSS_REVIEW_FOCUS_MAX_LENGTH = 2000;

/** What a full audit should look at most closely, in the user's words. */
export const CrossReviewFocus = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CROSS_REVIEW_FOCUS_MAX_LENGTH),
);

/** Where review files go: nowhere, the workspace but kept out of Git, or the workspace for Git. */
export const CrossReviewFilesMode = Schema.Literals(["off", "local", "git"]);
export type CrossReviewFilesMode = typeof CrossReviewFilesMode.Type;

const ReviewFolder = TrimmedNonEmptyString.check(
  Schema.isMaxLength(200),
  Schema.makeFilter((folder) =>
    folder.startsWith("/") ||
    /^[A-Za-z]:/.test(folder) ||
    folder.split(/[\\/]/).some((part) => part === "..")
      ? "The review folder must be a path inside the project, such as docs/reviews."
      : true,
  ),
);

const DEFAULT_CROSS_REVIEW_FOLDER = "docs/reviews";
const ReviewerList = Schema.NullOr(
  Schema.Array(ModelSelection).check(Schema.isMaxLength(CROSS_REVIEW_MAX_REVIEWERS)),
);

const DEFAULT_CROSS_REVIEW_SETTINGS = {
  reviewers: [],
  reviewerList: null,
  includeImplementer: false,
  maxRounds: 3,
  askEachStep: false,
  auditReviewers: [],
  auditReviewerList: null,
  auditIncludeImplementer: true,
  auditMaxRounds: 3,
  auditAskEachStep: false,
  files: "local",
  folder: DEFAULT_CROSS_REVIEW_FOLDER,
} as const;

export const CrossReviewSettings = Schema.Struct({
  /** The model and options each kind of provider reviews with; kinds left out use their default. */
  reviewers: Schema.Array(ModelSelection).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  /** Null picks automatically. An explicit list keeps separate models and accounts of the same kind. */
  reviewerList: ReviewerList.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  /** Also review with the model the thread runs on, in a thread of its own. */
  includeImplementer: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  maxRounds: CrossReviewMaxRounds.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<CrossReviewMaxRounds>(3)),
  ),
  askEachStep: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /** A full audit's own choices, kept apart so tuning audits leaves cross-reviews alone. */
  auditReviewers: Schema.Array(ModelSelection).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  auditReviewerList: ReviewerList.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  auditIncludeImplementer: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  auditMaxRounds: CrossReviewMaxRounds.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<CrossReviewMaxRounds>(3)),
  ),
  auditAskEachStep: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  files: CrossReviewFilesMode.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<CrossReviewFilesMode>("local")),
  ),
  folder: ReviewFolder.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_CROSS_REVIEW_FOLDER)),
  ),
}).pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_CROSS_REVIEW_SETTINGS)));
export type CrossReviewSettings = typeof CrossReviewSettings.Type;

export const CrossReviewSettingsPatch = Schema.Struct({
  reviewers: Schema.optionalKey(Schema.Array(ModelSelection).check(Schema.isMaxLength(32))),
  reviewerList: Schema.optionalKey(ReviewerList),
  includeImplementer: Schema.optionalKey(Schema.Boolean),
  maxRounds: Schema.optionalKey(CrossReviewMaxRounds),
  askEachStep: Schema.optionalKey(Schema.Boolean),
  auditReviewers: Schema.optionalKey(Schema.Array(ModelSelection).check(Schema.isMaxLength(32))),
  auditReviewerList: Schema.optionalKey(ReviewerList),
  auditIncludeImplementer: Schema.optionalKey(Schema.Boolean),
  auditMaxRounds: Schema.optionalKey(CrossReviewMaxRounds),
  auditAskEachStep: Schema.optionalKey(Schema.Boolean),
  files: Schema.optionalKey(CrossReviewFilesMode),
  folder: Schema.optionalKey(ReviewFolder),
});
export type CrossReviewSettingsPatch = typeof CrossReviewSettingsPatch.Type;

/** The saved choices a cross-review or a full audit starts with. */
export interface CrossReviewChoices {
  readonly reviewers: ReadonlyArray<ModelSelection>;
  readonly reviewerList: ReadonlyArray<ModelSelection> | null;
  readonly includeImplementer: boolean;
  readonly maxRounds: CrossReviewMaxRounds;
  readonly askEachStep: boolean;
}

export const crossReviewChoices = (
  settings: CrossReviewSettings,
  scope: CrossReviewScope,
): CrossReviewChoices =>
  scope === "project"
    ? {
        reviewers: settings.auditReviewers,
        reviewerList: settings.auditReviewerList,
        includeImplementer: settings.auditIncludeImplementer,
        maxRounds: settings.auditMaxRounds,
        askEachStep: settings.auditAskEachStep,
      }
    : settings;

export const crossReviewChoicesPatch = (
  scope: CrossReviewScope,
  choices: Partial<CrossReviewChoices>,
): CrossReviewSettingsPatch =>
  scope === "project"
    ? {
        ...(choices.reviewers === undefined ? {} : { auditReviewers: choices.reviewers }),
        ...(choices.reviewerList === undefined ? {} : { auditReviewerList: choices.reviewerList }),
        ...(choices.includeImplementer === undefined
          ? {}
          : { auditIncludeImplementer: choices.includeImplementer }),
        ...(choices.maxRounds === undefined ? {} : { auditMaxRounds: choices.maxRounds }),
        ...(choices.askEachStep === undefined ? {} : { auditAskEachStep: choices.askEachStep }),
      }
    : choices;

/** Full audits start from the cross-review choices made before they had their own. */
export const seedCrossReviewAudit = (settings: CrossReviewSettings): CrossReviewSettings => ({
  ...settings,
  auditReviewers: settings.reviewers,
  auditMaxRounds: settings.maxRounds,
  auditAskEachStep: settings.askEachStep,
});

/** A provider a loop can hand a review to: on, installed, signed in and healthy. */
export const isCrossReviewProviderReady = (provider: ServerProvider): boolean =>
  provider.enabled &&
  provider.installed &&
  (provider.status === "ready" || provider.status === "warning") &&
  provider.auth.status !== "unauthenticated" &&
  provider.unavailableReason === undefined;

export const sameCrossReviewer = (a: ModelSelection, b: ModelSelection) =>
  a.instanceId === b.instanceId && a.model === b.model;

/** Automatic picks use one model per other provider kind. Explicit picks are validated at launch. */
export const crossReviewersFor = (
  providers: ReadonlyArray<ServerProvider>,
  implementer: ModelSelection | null,
  saved: ReadonlyArray<ModelSelection>,
  list: ReadonlyArray<ModelSelection> | null = null,
): ReadonlyArray<ModelSelection> => {
  if (list !== null) {
    return list.filter(
      (entry, index) =>
        (implementer === null || !sameCrossReviewer(entry, implementer)) &&
        list.findIndex((other) => sameCrossReviewer(entry, other)) === index,
    );
  }
  const ready = providers.filter(isCrossReviewProviderReady);
  const driverOf = (selection: ModelSelection) =>
    ready.find((provider) => provider.instanceId === selection.instanceId)?.driver;
  const implementerDriver = implementer === null ? undefined : driverOf(implementer);
  const drivers = new Set(implementerDriver === undefined ? [] : [implementerDriver]);
  const picked: Array<ModelSelection> = [];
  for (const provider of ready) {
    if (drivers.has(provider.driver)) continue;
    const model =
      provider.models.find((candidate) => candidate.isDefault === true) ??
      provider.models.find((candidate) => candidate.isLegacy !== true) ??
      provider.models[0];
    const choice =
      saved.find((selection) => driverOf(selection) === provider.driver) ??
      (model === undefined ? undefined : { instanceId: provider.instanceId, model: model.slug });
    if (choice === undefined) continue;
    drivers.add(provider.driver);
    picked.push(choice);
  }
  return picked;
};

export const CrossReviewLoopConfig = Schema.Struct({
  reviewers: Schema.Array(ModelSelection).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CROSS_REVIEW_MAX_REVIEWERS),
  ),
  maxRounds: CrossReviewMaxRounds,
  askEachStep: Schema.Boolean,
  files: CrossReviewFilesMode,
  folder: ReviewFolder,
  scope: CrossReviewScope.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed<CrossReviewScope>("changes")),
  ),
  focus: Schema.optionalKey(CrossReviewFocus),
});
export type CrossReviewLoopConfig = typeof CrossReviewLoopConfig.Type;

// What a reviewer hands back. The descriptions are what the model reads.
export const CrossReviewReport = Schema.Struct({
  verdict: CrossReviewVerdict.annotate({
    description: "approve when you found nothing that should change; otherwise changes_requested.",
  }),
  summary: Schema.String.annotate({ description: "One or two sentences on the change overall." }),
  findings: Schema.Array(
    Schema.Struct({
      severity: CrossReviewSeverity.annotate({
        description:
          "blocker: breaks the build, loses data or opens a security hole. major: wrong behavior. minor: an edge case or maintainability problem. nit: style.",
      }),
      title: Schema.String.annotate({ description: "The problem in one short line." }),
      file: Schema.optional(Schema.String).annotate({
        description: "Path relative to the repository root.",
      }),
      line: Schema.optional(Schema.Int),
      detail: Schema.String.annotate({
        description: "What is wrong and how it fails, with the evidence you checked.",
      }),
      suggestion: Schema.optional(Schema.String).annotate({ description: "How to fix it." }),
    }),
  ).annotate({ description: "Problems in the change under review. Empty when there are none." }),
});
export type CrossReviewReport = typeof CrossReviewReport.Type;

// What the implementing agent hands back after weighing a round's findings.
export const CrossReviewResponse = Schema.Struct({
  decisions: Schema.Array(
    Schema.Struct({
      findingId: Schema.String.annotate({ description: "The finding's id, such as C1." }),
      decision: CrossReviewDecisionKind.annotate({
        description:
          "accepted: you changed the code for it. rejected: it is wrong or not worth changing. deferred: real, but out of scope for this change.",
      }),
      reason: Schema.String.annotate({
        description: "What you changed, or why you did not. The reviewer reads this.",
      }),
    }),
  ).annotate({ description: "One decision for every finding in the round." }),
  summary: Schema.String.annotate({ description: "What you changed this round, briefly." }),
});
export type CrossReviewResponse = typeof CrossReviewResponse.Type;

export const CrossReviewFinding = Schema.Struct({
  id: TrimmedNonEmptyString,
  severity: CrossReviewSeverity,
  title: Schema.String,
  file: Schema.optional(Schema.String),
  line: Schema.optional(Schema.Int),
  detail: Schema.String,
  suggestion: Schema.optional(Schema.String),
});
export type CrossReviewFinding = typeof CrossReviewFinding.Type;

export const CROSS_REVIEW_RULING_NOTE_MAX_LENGTH = 500;
const RulingNote = Schema.String.check(Schema.isMaxLength(CROSS_REVIEW_RULING_NOTE_MAX_LENGTH));
const CrossReviewRuling = Schema.Struct({
  findingId: TrimmedNonEmptyString,
  note: Schema.optional(RulingNote),
});

export const CrossReviewFalseAlarm = Schema.Struct({
  projectId: ProjectId,
  loopId: CrossReviewLoopId,
  findingId: TrimmedNonEmptyString,
  file: Schema.NullOr(Schema.String),
  line: Schema.NullOr(Schema.Int),
  severity: CrossReviewSeverity,
  title: Schema.String,
  note: Schema.NullOr(RulingNote),
  createdAt: IsoDateTime,
});
export type CrossReviewFalseAlarm = typeof CrossReviewFalseAlarm.Type;

export const CrossReviewTrackRecord = Schema.Struct({
  modelSelection: ModelSelection,
  rounds: NonNegativeInt,
  blocker: NonNegativeInt,
  major: NonNegativeInt,
  minor: NonNegativeInt,
  nit: NonNegativeInt,
  accepted: NonNegativeInt,
  rejected: NonNegativeInt,
  deferred: NonNegativeInt,
  falseAlarms: NonNegativeInt,
  signalRate: Schema.NullOr(Schema.Number),
});
export type CrossReviewTrackRecord = typeof CrossReviewTrackRecord.Type;

export const CrossReviewDecision = Schema.Struct({
  findingId: TrimmedNonEmptyString,
  decision: CrossReviewDecisionKind,
  reason: Schema.String,
});
export type CrossReviewDecision = typeof CrossReviewDecision.Type;

export const CrossReviewStepStatus = Schema.Literals([
  "starting",
  "running",
  "completed",
  "failed",
  "stopped",
]);
export type CrossReviewStepStatus = typeof CrossReviewStepStatus.Type;

export const CrossReviewReview = Schema.Struct({
  /** Stable within a loop: the same reviewer keeps its key and thread across rounds. */
  reviewerKey: TrimmedNonEmptyString,
  label: Schema.String,
  findingPrefix: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(RunId),
  status: CrossReviewStepStatus,
  verdict: Schema.optional(CrossReviewVerdict),
  summary: Schema.optional(Schema.String),
  findings: Schema.Array(CrossReviewFinding),
  hiddenFalseAlarms: Schema.optional(NonNegativeInt),
  hiddenFalseAlarmTitles: Schema.optional(Schema.Array(Schema.String)),
  failure: Schema.optional(Schema.String),
  /** The review file, relative to the workspace, when the loop saves them. */
  file: Schema.optional(Schema.String),
  /** Files in the workspace changed while this reviewer worked. */
  changedWorkspace: Schema.optional(Schema.Boolean),
});
export type CrossReviewReview = typeof CrossReviewReview.Type;

export const CrossReviewApply = Schema.Struct({
  messageId: MessageId,
  runId: Schema.NullOr(RunId),
  status: CrossReviewStepStatus,
  waitingForLimit: Schema.optional(Schema.Boolean),
  /** Findings the user held back from the implementer at the approval step. */
  excludedFindingIds: Schema.Array(TrimmedNonEmptyString),
  rulings: Schema.optional(Schema.Array(CrossReviewRuling)),
  note: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  decisions: Schema.Array(CrossReviewDecision),
  failure: Schema.optional(Schema.String),
  /** The implementer's turn left the workspace as it was. */
  unchanged: Schema.optional(Schema.Boolean),
});
export type CrossReviewApply = typeof CrossReviewApply.Type;

export const CrossReviewRound = Schema.Struct({
  number: PositiveInt,
  startedAt: IsoDateTime,
  reviews: Schema.Array(CrossReviewReview),
  apply: Schema.optional(CrossReviewApply),
});
export type CrossReviewRound = typeof CrossReviewRound.Type;

export const crossReviewVerdictsSplit = (round: CrossReviewRound) => {
  const reviews = round.reviews.filter(
    (review) => review.findings.length > 0 || !review.hiddenFalseAlarms,
  );
  return (
    reviews.some((review) => review.verdict === "approve") &&
    reviews.some((review) => review.verdict === "changes_requested")
  );
};

export const crossReviewDisagreementIds = (round: CrossReviewRound) => {
  const disputed = new Set(
    round.apply?.decisions.flatMap(({ findingId, decision }) =>
      decision === "accepted" ? [] : [findingId],
    ),
  );
  return round.reviews.flatMap((review) =>
    review.findings.flatMap(({ id }) => (disputed.has(id) ? [id] : [])),
  );
};

export const CrossReviewPhase = Schema.Literals([
  "waiting_for_thread",
  "reviewing",
  "awaiting_send",
  "applying",
  "awaiting_next_round",
  "finished",
]);
export type CrossReviewPhase = typeof CrossReviewPhase.Type;

export const CrossReviewEndReason = Schema.Literals([
  /** No file changed since the thread started, or since the last round. */
  "nothing_to_review",
  /** Every reviewer found nothing new. */
  "approved",
  /** The implementer accepted no finding, so there is nothing new to review. */
  "nothing_accepted",
  "max_rounds",
  "finished_by_user",
  "stopped",
  "reviewers_failed",
  "failed",
]);
export type CrossReviewEndReason = typeof CrossReviewEndReason.Type;

export const CrossReviewLoop = Schema.Struct({
  id: CrossReviewLoopId,
  threadId: ThreadId,
  projectId: ProjectId,
  implementer: Schema.Struct({ modelSelection: ModelSelection, label: Schema.String }),
  config: CrossReviewLoopConfig,
  phase: CrossReviewPhase,
  endReason: Schema.optional(CrossReviewEndReason),
  endDetail: Schema.optional(Schema.String),
  rounds: Schema.Array(CrossReviewRound),
  pendingRulings: Schema.optional(Schema.Array(CrossReviewRuling)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CrossReviewLoop = typeof CrossReviewLoop.Type;

export const isCrossReviewLoopActive = (loop: Pick<CrossReviewLoop, "phase">): boolean =>
  loop.phase !== "finished";

// The messages a loop sends the thread carry ids clients recognize, to show them as the loop's
// round instead of as something the user typed.
const MESSAGE_ID_PATTERN = /^crossreview:(.+):round:(\d+):apply(:fix:\d+)?$/;

export const crossReviewApplyMessageId = (
  loopId: CrossReviewLoopId,
  round: number,
  correction?: number,
): MessageId =>
  MessageId.make(
    `crossreview:${loopId}:round:${round}:apply${correction === undefined ? "" : `:fix:${correction + 1}`}`,
  );

/** Every message a loop sends: reviewer prompts and the rounds it hands the implementer. */
export const isCrossReviewMessageId = (messageId: string): boolean =>
  messageId.startsWith("crossreview:");

export const parseCrossReviewMessageId = (
  messageId: string,
): {
  readonly loopId: CrossReviewLoopId;
  readonly round: number;
  readonly correction: boolean;
} | null => {
  const match = MESSAGE_ID_PATTERN.exec(messageId);
  if (match === null) return null;
  return {
    loopId: CrossReviewLoopId.make(match[1]!),
    round: Number(match[2]),
    correction: match[3] !== undefined,
  };
};

export const CrossReviewStartInput = Schema.Struct({
  threadId: ThreadId,
  /** Omitted fields come from the environment's cross-review settings. */
  reviewers: Schema.optional(
    Schema.Array(ModelSelection).check(Schema.isMaxLength(CROSS_REVIEW_MAX_REVIEWERS)),
  ),
  includeImplementer: Schema.optional(Schema.Boolean),
  /** The model and options the thread's own review runs with, on the thread's provider; its current ones by default. */
  implementerSelection: Schema.optional(ModelSelection),
  maxRounds: Schema.optional(CrossReviewMaxRounds),
  askEachStep: Schema.optional(Schema.Boolean),
  /** "project" audits the whole project; the thread's own model then audits too unless told not to. */
  scope: Schema.optional(CrossReviewScope),
  /** Only for a full audit. */
  focus: Schema.optional(CrossReviewFocus),
});
export type CrossReviewStartInput = typeof CrossReviewStartInput.Type;

export const CrossReviewStopInput = Schema.Struct({ loopId: CrossReviewLoopId });
export type CrossReviewStopInput = typeof CrossReviewStopInput.Type;

export const CrossReviewProjectInput = Schema.Struct({ projectId: ProjectId });
export type CrossReviewProjectInput = typeof CrossReviewProjectInput.Type;

export const CrossReviewRuleInput = Schema.Struct({
  loopId: CrossReviewLoopId,
  findingId: TrimmedNonEmptyString,
  action: Schema.Literals(["false_alarm", "remove_false_alarm", "require_fix", "undo_fix"]),
  note: Schema.optional(RulingNote),
});
export type CrossReviewRuleInput = typeof CrossReviewRuleInput.Type;

export const CrossReviewRespondInput = Schema.Struct({
  loopId: CrossReviewLoopId,
  round: PositiveInt,
  action: Schema.Literals(["send", "next_round", "finish", "send_rulings"]),
  excludedFindingIds: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(4_000))),
});
export type CrossReviewRespondInput = typeof CrossReviewRespondInput.Type;

export const CrossReviewThreadInput = Schema.Struct({ threadId: ThreadId });
export type CrossReviewThreadInput = typeof CrossReviewThreadInput.Type;

/** A thread's loops, newest last: the whole list on subscribe, then each loop as it changes. */
export const CrossReviewThreadEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), loops: Schema.Array(CrossReviewLoop) }),
  Schema.Struct({ type: Schema.Literal("upsert"), loop: CrossReviewLoop }),
]);
export type CrossReviewThreadEvent = typeof CrossReviewThreadEvent.Type;

export class CrossReviewError extends Schema.TaggedError<CrossReviewError>()("CrossReviewError", {
  problem: Schema.String,
}) {
  override get message(): string {
    return this.problem;
  }
}

export const applyCrossReviewThreadEvent = (
  loops: ReadonlyArray<CrossReviewLoop>,
  event: CrossReviewThreadEvent,
): ReadonlyArray<CrossReviewLoop> => {
  if (event.type === "snapshot") return event.loops;
  const index = loops.findIndex((loop) => loop.id === event.loop.id);
  if (index === -1) return [...loops, event.loop];
  return loops.map((loop, at) => (at === index ? event.loop : loop));
};
