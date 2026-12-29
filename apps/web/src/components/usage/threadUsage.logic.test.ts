import { ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ThreadUsageNode,
  ThreadUsageReport,
  ThreadUsageTotals,
  ThreadUsageTurn,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import {
  CACHE_MISS_MAX_HIT_RATE,
  CACHE_MISS_MIN_INPUT_TOKENS,
  CACHE_MISS_PREVIOUS_MIN_HIT_RATE,
  NO_FILTER,
  agentRows,
  detectCacheMisses,
  filteredTotals,
  filterOptions,
  modelRows,
  rankTurnsByCacheMiss,
  roleRows,
  summarizeCacheMisses,
  tokenTypes,
  toolRows,
  totalTokens,
  turnMatcher,
} from "./threadUsage.logic";

const totals = (overrides: Partial<ThreadUsageTotals>): ThreadUsageTotals => ({
  turnCount: 1,
  missingUsageTurns: 0,
  partialUsageTurns: 0,
  unpricedTurns: 0,
  costUsd: null,
  ...overrides,
});

const node = (
  id: string,
  parent: string | null,
  role: ThreadUsageNode["role"],
  byModel: ThreadUsageNode["byModel"],
  toolCalls: ThreadUsageNode["toolCalls"] = [],
): ThreadUsageNode => ({
  threadId: ThreadId.make(id),
  parentThreadId: parent === null ? null : ThreadId.make(parent),
  title: id,
  role,
  label: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  driver: null,
  models: [],
  createdAt: "2026-12-01T10:00:00.000Z",
  byModel,
  toolCalls,
  totals: byModel.length === 1 ? byModel[0]!.totals : sumForTest(byModel.map((e) => e.totals)),
});

function sumForTest(parts: readonly ThreadUsageTotals[]): ThreadUsageTotals {
  return totals({
    turnCount: parts.reduce((sum, part) => sum + part.turnCount, 0),
    inputTokens: parts.reduce((sum, part) => sum + (part.inputTokens ?? 0), 0),
    outputTokens: parts.reduce((sum, part) => sum + (part.outputTokens ?? 0), 0),
    costUsd: parts.reduce((sum, part) => sum + (part.costUsd ?? 0), 0),
  });
}

const main = node(
  "main",
  null,
  "main",
  [
    { model: "big", totals: totals({ inputTokens: 100, outputTokens: 10, costUsd: 2 }) },
    { model: "small", totals: totals({ inputTokens: 20, outputTokens: 5, costUsd: 0.5 }) },
  ],
  [{ name: "Bash", count: 3 }],
);
const delegate = node(
  "delegate",
  "main",
  "delegate",
  [{ model: "small", totals: totals({ inputTokens: 40, outputTokens: 4, costUsd: 1 }) }],
  [{ name: "Bash", count: 1 }],
);
const auditor = node("auditor", "delegate", "audit", [
  { model: null, totals: totals({ missingUsageTurns: 1, unpricedTurns: 1 }) },
]);
const report: ThreadUsageReport = {
  threadId: main.threadId,
  nodes: [main, auditor, delegate],
  turns: [],
  nextTurnOffset: null,
  totals: totals({
    turnCount: 4,
    missingUsageTurns: 1,
    unpricedTurns: 1,
    inputTokens: 160,
    outputTokens: 19,
    costUsd: 3.5,
  }),
};

describe("thread usage", () => {
  it("sums every agent back to the report totals and keeps unreported usage absent", () => {
    expect(filteredTotals(report, NO_FILTER)).toEqual(report.totals);

    const audit = filteredTotals(report, { ...NO_FILTER, role: "audit" });
    expect(audit.turnCount).toBe(1);
    expect(audit.costUsd).toBeNull();
    expect(totalTokens(audit)).toBeNull();
    expect(tokenTypes(totals({ inputTokens: 100, cachedInputTokens: 70 }))).toEqual({
      uncachedInputTokens: 30,
      cachedInputTokens: 70,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    });
  });

  it("scopes every view to the model filter", () => {
    const filter = { ...NO_FILTER, model: "small" };
    expect(totalTokens(filteredTotals(report, filter))).toBe(69);
    expect(modelRows(report, filter, "tokens").map((row) => row.key)).toEqual(["small"]);
    expect(
      agentRows(report, filter).map((row) => [row.node.threadId, totalTokens(row.totals)]),
    ).toEqual([
      ["main", 25],
      ["delegate", 44],
    ]);
    expect(toolRows(report, filter)).toBeNull();
  });

  it("lists agents in tree order and keeps the role split under a role filter", () => {
    expect(agentRows(report, NO_FILTER).map((row) => [row.node.threadId, row.depth])).toEqual([
      ["main", 0],
      ["delegate", 1],
      ["auditor", 2],
    ]);
    expect(roleRows(report, { ...NO_FILTER, role: "audit" }).map((row) => row.role)).toEqual([
      "main",
      "delegate",
      "audit",
    ]);
    expect(modelRows(report, NO_FILTER, "cost").map((row) => row.key)).toEqual([
      "big",
      "small",
      "",
    ]);
    expect(toolRows(report, NO_FILTER)).toEqual([{ name: "Bash", count: 4 }]);
  });

  it("groups effort variants into one model row and matches all variants under the model filter", () => {
    const agNode: ThreadUsageNode = {
      ...node("ag", null, "main", [
        {
          model: "gemini-4-neon",
          totals: totals({ inputTokens: 100, outputTokens: 10, costUsd: 2 }),
        },
        {
          model: "gemini-4-neon-xhigh",
          totals: totals({ inputTokens: 200, outputTokens: 20, costUsd: 4 }),
        },
        {
          model: "gemini-4-neon-high",
          totals: totals({ inputTokens: 50, outputTokens: 5, costUsd: 1 }),
        },
      ]),
      driver: ProviderDriverKind.make("antigravity"),
    };
    const agReport: ThreadUsageReport = {
      threadId: agNode.threadId,
      nodes: [agNode],
      turns: [
        turn("t1", {
          threadId: agNode.threadId,
          ordinal: 1,
          driver: ProviderDriverKind.make("antigravity"),
          model: "gemini-4-neon-xhigh",
        }),
        turn("t2", {
          threadId: agNode.threadId,
          ordinal: 2,
          driver: ProviderDriverKind.make("antigravity"),
          model: "gemini-4-neon-high",
        }),
      ],
      nextTurnOffset: null,
      totals: agNode.totals,
    };

    const rows = modelRows(agReport, NO_FILTER, "cost");
    expect(
      rows.map((row) => [row.key, row.model, row.totals.costUsd, totalTokens(row.totals)]),
    ).toEqual([["gemini-4-neon", "gemini-4-neon", 7, 385]]);
    expect(filterOptions(agReport).models).toEqual([
      { key: "gemini-4-neon", model: "gemini-4-neon" },
    ]);
    const filter = { ...NO_FILTER, model: "gemini-4-neon" };
    expect(totalTokens(filteredTotals(agReport, filter))).toBe(385);
    expect(
      agReport.turns.filter(turnMatcher(agReport, filter)).map((t) => t.providerTurnId),
    ).toEqual(["t1", "t2"]);
  });
});

const turn = (
  id: string,
  overrides: Partial<ThreadUsageTurn> & { readonly ordinal: number },
): ThreadUsageTurn => ({
  threadId: ThreadId.make("main"),
  providerTurnId: ProviderTurnId.make(id),
  startedAt: "2026-12-01T10:00:00.000Z",
  completedAt: "2026-12-01T10:00:10.000Z",
  model: "claude-sonnet-4-5",
  modelSource: "reported",
  providerInstanceId: ProviderInstanceId.make("claude"),
  driver: ProviderDriverKind.make("claudeAgent"),
  usageStatus: "complete",
  costSource: "modelPriced",
  costUsd: null,
  toolCalls: [],
  ...overrides,
});

describe("cache miss detection", () => {
  it("flags sudden hit-rate drops within one provider thread and respects threshold boundaries", () => {
    const turns = [
      turn("t1", { ordinal: 1, inputTokens: 80_000, cachedInputTokens: 0 }),
      turn("t2", { ordinal: 2, inputTokens: 80_000, cachedInputTokens: 48_000 }),
      turn("t3", {
        ordinal: 3,
        inputTokens: CACHE_MISS_MIN_INPUT_TOKENS,
        cachedInputTokens: Math.floor(CACHE_MISS_MIN_INPUT_TOKENS * CACHE_MISS_MAX_HIT_RATE) - 1,
        outputTokens: 1_000,
        costUsd: 0.1,
      }),
      turn("t4", { ordinal: 4, inputTokens: 80_000, cachedInputTokens: 64_000 }),
      turn("t5", {
        ordinal: 5,
        inputTokens: CACHE_MISS_MIN_INPUT_TOKENS - 1,
        cachedInputTokens: 0,
      }),
      turn("t6", { ordinal: 6, inputTokens: 80_000, cachedInputTokens: 64_000 }),
      turn("t7", {
        ordinal: 7,
        inputTokens: 40_000,
        cachedInputTokens: 40_000 * CACHE_MISS_MAX_HIT_RATE,
      }),
      turn("t8", {
        ordinal: 8,
        inputTokens: 40_000,
        cachedInputTokens: Math.floor(40_000 * CACHE_MISS_PREVIOUS_MIN_HIT_RATE) - 1,
      }),
      turn("t9", { ordinal: 9, inputTokens: 40_000, cachedInputTokens: 0 }),
    ];

    const misses = detectCacheMisses(turns);
    expect([...misses.keys()]).toEqual(["t3"]);
    const miss = misses.get(ProviderTurnId.make("t3"));
    expect(miss?.uncachedTokens).toBe(14_001);
    expect(miss?.previousHitRate).toBe(0.6);
  });

  it("never flags the first turn of a restarted provider thread, a model switch, unreported cache counts, or an unfinished turn", () => {
    const turns = [
      turn("a1", { ordinal: 1, inputTokens: 60_000, cachedInputTokens: 54_000 }),
      turn("b1", { ordinal: 1, inputTokens: 60_000, cachedInputTokens: 0 }),
      turn("b2", { ordinal: 2, inputTokens: 60_000, cachedInputTokens: 54_000 }),
      turn("b3", {
        ordinal: 3,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 0,
      }),
      turn("b4", {
        ordinal: 4,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 54_000,
      }),
      turn("b5", {
        ordinal: 5,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: undefined,
      }),
      turn("b6", {
        ordinal: 6,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 0,
      }),
      turn("b7", {
        ordinal: 7,
        model: null,
        inputTokens: 60_000,
        cachedInputTokens: 54_000,
      }),
      turn("b8", {
        ordinal: 8,
        model: null,
        inputTokens: 60_000,
        cachedInputTokens: 0,
      }),
      turn("b9", {
        ordinal: 9,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 54_000,
      }),
      turn("c1", {
        ordinal: 1,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 0,
      }),
      turn("c2", {
        ordinal: 2,
        model: "claude-opus-4-5",
        inputTokens: 60_000,
        cachedInputTokens: 48_000,
      }),
      turn("c3", {
        ordinal: 3,
        model: "claude-opus-4-5",
        inputTokens: 84_000,
        cachedInputTokens: 0,
      }),
      turn("d1", { ordinal: 1, inputTokens: 60_000, cachedInputTokens: 54_000 }),
      turn("d2", {
        ordinal: 2,
        completedAt: null,
        usageStatus: "partial",
        inputTokens: 60_000,
        cachedInputTokens: 0,
      }),
    ];

    const misses = detectCacheMisses(turns);
    expect([...misses.keys()]).toEqual(["c3"]);
  });

  it("tracks interleaved threads independently, summarizes misses, and sorts misses to the top", () => {
    const delegateId = ThreadId.make("delegate");
    const turns = [
      turn("m1", { ordinal: 1, inputTokens: 50_000, cachedInputTokens: 45_000 }),
      turn("d1", {
        threadId: delegateId,
        ordinal: 1,
        inputTokens: 50_000,
        cachedInputTokens: 0,
      }),
      turn("m2", {
        ordinal: 2,
        inputTokens: 50_000,
        cachedInputTokens: 5_000,
        outputTokens: 500,
        costUsd: 0.2,
      }),
      turn("m3", { ordinal: 3, inputTokens: 90_000, cachedInputTokens: 81_000 }),
      turn("m4", {
        ordinal: 4,
        inputTokens: 100_000,
        cachedInputTokens: 10_000,
        outputTokens: 500,
        costUsd: 0.4,
      }),
    ];

    const misses = detectCacheMisses(turns);
    expect([...misses.keys()]).toEqual(["m2", "m4"]);

    const summary = summarizeCacheMisses(turns, misses);
    expect(summary.count).toBe(2);
    expect(summary.uncachedTokens).toBe(135_000);

    const ranked = rankTurnsByCacheMiss(turns, misses);
    expect(ranked.map((entry) => entry.providerTurnId)).toEqual(["m4", "m2", "m1", "d1", "m3"]);
  });
});
