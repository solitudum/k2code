import {
  ProviderInstanceId,
  ThreadId,
  type ThreadUsageNode,
  type ThreadUsageReport,
  type ThreadUsageTotals,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  NO_FILTER,
  agentRows,
  filteredTotals,
  modelRows,
  roleRows,
  tokenTypes,
  toolRows,
  totalTokens,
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
});
