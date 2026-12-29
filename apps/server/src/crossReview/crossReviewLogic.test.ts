import { describe, expect, it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type CrossReviewDecision,
  type CrossReviewFinding,
  type CrossReviewLoop,
  type CrossReviewLoopConfig,
  CrossReviewLoopId,
  crossReviewDisagreementIds,
  crossReviewVerdictsSplit,
  type CrossReviewMaxRounds,
  type CrossReviewReport,
  type CrossReviewReview,
} from "@t3tools/contracts/crossReview";
import { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { checkOutput } from "../orchestration-v2/runOutput.ts";
import {
  afterApply,
  afterReviews,
  assignFindingIds,
  filterFalseAlarms,
  reviewerTrackRecords,
  sentFindings,
} from "./crossReviewLogic.ts";
import { applyOutput, failedSubmission, reviewOutput } from "./crossReviewOutput.ts";

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" };
const decodeTurnItem = Schema.decodeSync(OrchestrationV2TurnItem);

const finding = (id: string): CrossReviewFinding => ({
  id,
  severity: "minor",
  title: id,
  detail: "",
});

const review = (status: CrossReviewReview["status"], findings: number): CrossReviewReview => ({
  reviewerKey: "codex",
  label: "Codex",
  findingPrefix: "C",
  modelSelection,
  threadId: null,
  runId: null,
  status,
  findings: Array.from({ length: findings }, (_, index) => finding(`C${index + 1}`)),
});

const decision = (verdict: CrossReviewDecision["decision"]): CrossReviewDecision => ({
  findingId: "C1",
  decision: verdict,
  reason: "",
});

describe("cross-review results", () => {
  const json = JSON.stringify({
    verdict: "changes_requested",
    summary: "One problem",
    findings: [
      {
        severity: "major",
        title: "Bug",
        detail: "Evidence",
        file: null,
        line: null,
        suggestion: null,
      },
    ],
  });

  it.effect(
    "keeps a report the submission tool accepted with nullable locations and suggestions",
    () =>
      Effect.gen(function* () {
        const accepted = Result.getOrThrow(yield* checkOutput(reviewOutput.schema, json));
        const report = reviewOutput.decode(accepted);
        expect(report).not.toBeNull();
        expect(assignFindingIds({ rounds: [] }, review("running", 0), report!)).toEqual([
          { id: "C1", severity: "major", title: "Bug", detail: "Evidence" },
        ]);
      }),
  );

  it("recovers only the last timed-out submission, never a rejected tool call", () => {
    const call = (error: string) =>
      decodeTurnItem({
        type: "dynamic_tool",
        toolName: "t3-code.t3_submit_output",
        input: { json },
        output: { error },
        id: "submission",
        threadId: "review",
        runId: "round",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "failed",
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe(0),
      });
    const timeout = call("HTTP status client error (408 Request Timeout)");
    expect(failedSubmission([timeout])?.json).toBe(json);
    expect(failedSubmission([timeout, call("Permission denied")])?.json).toBeUndefined();
    expect(
      failedSubmission([{ ...timeout, toolNonExecutionKind: "denied" }])?.json,
    ).toBeUndefined();
  });

  it("takes a complete JSON reply without interpreting examples or partial results as a review", () => {
    expect(reviewOutput.fromText("```json\n" + json + "\n```")?.findings).toHaveLength(1);
    expect(reviewOutput.fromText(`Example: ${json}`)).toBeNull();
    expect(reviewOutput.fromText(json.slice(0, -1))).toBeNull();
    expect(reviewOutput.fromText(json.replace('"line":null', '"line":"unknown"'))).toBeNull();
    expect(reviewOutput.fromText(json.replace('"line"', '"unexpected"'))).toBeNull();
    expect(applyOutput.fromText(json)).toBeNull();
  });
});

describe("afterReviews", () => {
  it.each([
    ["every reviewer failed", [review("failed", 0), review("stopped", 0)], "reviewers_failed"],
    ["nobody found anything", [review("completed", 0), review("failed", 0)], "approved"],
    ["someone found something", [review("completed", 0), review("completed", 2)], null],
  ] as const)("%s", (_, reviews, end) => {
    expect(afterReviews({ reviews }).end).toBe(end);
  });
});

describe("afterApply", () => {
  const loop = (maxRounds: CrossReviewMaxRounds): { config: CrossReviewLoopConfig } => ({
    config: {
      reviewers: [modelSelection],
      maxRounds,
      askEachStep: false,
      files: "off",
      folder: "docs/reviews",
      scope: "changes",
    },
  });

  it.each([
    ["nothing accepted", 2, 1, [decision("rejected")], false, "nothing_accepted"],
    [
      "accepted but the agent changed nothing",
      2,
      1,
      [decision("accepted")],
      true,
      "nothing_accepted",
    ],
    ["accepted below the limit", 2, 1, [decision("accepted")], false, null],
    ["accepted at the limit", 2, 2, [decision("accepted")], false, "max_rounds"],
    ["until clean keeps going", "untilClean", 9, [decision("accepted")], false, null],
    [
      "until clean stops at its ceiling",
      "untilClean",
      10,
      [decision("accepted")],
      false,
      "max_rounds",
    ],
  ] as const)("%s", (_, maxRounds, number, decisions, unchanged, end) => {
    expect(afterApply(loop(maxRounds), { number }, { decisions, unchanged })).toBe(end);
  });
});

describe("assignFindingIds", () => {
  it("keeps the most severe findings when a review runs past the cap", () => {
    const report: CrossReviewReport = {
      verdict: "changes_requested",
      summary: "",
      findings: [
        ...Array.from({ length: 45 }, (_, index) => ({
          severity: "nit" as const,
          title: `nit ${index}`,
          detail: "",
        })),
        { severity: "blocker", title: "data loss", detail: "" },
      ],
    };
    const ids = assignFindingIds(
      { rounds: [] },
      { reviewerKey: "codex", findingPrefix: "C" },
      report,
    );
    expect(ids).toHaveLength(40);
    expect(ids[0]).toMatchObject({ id: "C1", severity: "blocker", title: "data loss" });
  });
});

const createdAt = "2026-04-10T00:00:00.000Z";
const projectId = ProjectId.make("project");
const savedLoop = (id: string): CrossReviewLoop => ({
  id: CrossReviewLoopId.make(id),
  projectId,
  threadId: ThreadId.make("thread"),
  createdAt,
  updatedAt: createdAt,
  config: {
    reviewers: [modelSelection],
    maxRounds: 1,
    askEachStep: true,
    files: "off",
    folder: "reviews",
    scope: "changes",
  },
  implementer: { label: "Lead", modelSelection },
  phase: "finished",
  rounds: [
    {
      number: 1,
      startedAt: createdAt,
      reviews: [review("completed", 2)],
      apply: {
        messageId: MessageId.make(id),
        runId: null,
        status: "completed",
        excludedFindingIds: ["C2"],
        decisions: [decision("rejected")],
      },
    },
  ],
});

describe("cross-review rulings", () => {
  it("matches moved lines and equivalent paths and titles without suppressing another file or problem", () => {
    const alarm = {
      projectId,
      loopId: CrossReviewLoopId.make("earlier"),
      findingId: "C1",
      createdAt,
      title: " Missing   guard! ",
      file: "./src/Auth.ts",
      line: 1,
      severity: "minor" as const,
      note: null,
    };
    const similar = {
      ...finding("new"),
      title: "‘MISSING guard.’",
      file: "src\\auth.ts",
      line: 52,
    };
    const other = [
      { ...similar, file: "src/new.ts" },
      { ...similar, file: undefined },
      { ...similar, file: "  " },
      { ...similar, title: "Missing session guard" },
    ];
    const result = filterFalseAlarms(
      {
        verdict: "changes_requested",
        summary: "Two issues",
        findings: [
          similar,
          { ...similar, file: "src/auth.ts:42" },
          { ...similar, file: "src/auth.ts:42:7", title: "Missing guard" },
          ...other,
        ],
      },
      [
        { ...alarm, file: "./src/Auth.ts:1" },
        { ...alarm, file: null },
      ],
    );
    expect(result.hidden).toBe(3);
    expect(result.hiddenTitles).toEqual([similar.title, "Missing guard"]);
    expect(result.report.summary).toBe("Two issues");
    expect(result.report.findings).toEqual(other);
  });

  it("limits disputes to rejected and deferred findings even when reviewers split", () => {
    const round = savedLoop("split").rounds[0]!;
    const approve = { ...review("completed", 0), verdict: "approve" as const };
    const changes = { ...review("completed", 4), verdict: "changes_requested" as const };
    const split = {
      ...round,
      reviews: [approve, changes],
      apply: {
        ...round.apply!,
        decisions: [
          decision("accepted"),
          { ...decision("rejected"), findingId: "C3" },
          { ...decision("deferred"), findingId: "C4" },
        ],
      },
    };
    expect(crossReviewVerdictsSplit(split)).toBe(true);
    expect(crossReviewDisagreementIds(split)).toEqual(["C3", "C4"]);
    expect(
      crossReviewVerdictsSplit({
        ...split,
        reviews: [{ ...approve, hiddenFalseAlarms: 1 }, changes],
      }),
    ).toBe(false);
  });

  it("counts a finding once with its latest outcome, across repeated ids, models and accounts", () => {
    const first = savedLoop("first");
    const second = savedLoop("second");
    const round = second.rounds[0]!;
    const applied = round.apply!;
    const followUp = {
      number: 2,
      startedAt: createdAt,
      reviews: [],
      apply: {
        ...applied,
        excludedFindingIds: [],
        rulings: [{ findingId: "C1", note: "Fix this" }],
        decisions: [decision("rejected")],
      },
    };
    const loop = {
      ...second,
      rounds: [
        {
          ...round,
          reviews: [
            {
              ...review("completed", 3),
              findings: [
                finding("C1"),
                { ...finding("C2"), severity: "major" as const },
                finding("C3"),
              ],
            },
            {
              ...review("completed", 0),
              modelSelection: { ...modelSelection, instanceId: ProviderInstanceId.make("other") },
            },
            { ...review("completed", 0), modelSelection: { ...modelSelection, model: "other" } },
            review("failed", 0),
          ],
          apply: {
            ...applied,
            excludedFindingIds: [],
            decisions: [
              decision("rejected"),
              { ...decision("deferred"), findingId: "C2" },
              { ...decision("rejected"), findingId: "C3" },
            ],
          },
        },
        followUp,
      ],
    };
    expect(sentFindings(loop, followUp).map(({ finding }) => finding.id)).toEqual(["C1"]);
    const records = reviewerTrackRecords([loop, first], [{ loopId: first.id, findingId: "C1" }]);
    expect(records).toHaveLength(3);
    expect(records[0]).toEqual({
      modelSelection,
      rounds: 2,
      blocker: 0,
      major: 1,
      minor: 4,
      nit: 0,
      accepted: 1,
      rejected: 1,
      deferred: 1,
      falseAlarms: 1,
      signalRate: 1 / 3,
    });
    expect(records.slice(1).map((entry) => entry.signalRate)).toEqual([null, null]);
    expect(
      reviewerTrackRecords([{ ...first, pendingRulings: [{ findingId: "C1" }] }], [])[0]
        ?.signalRate,
    ).toBe(1);
  });
});
