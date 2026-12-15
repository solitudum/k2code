import type {
  ProviderDriverKind,
  ProviderTurnId,
  ThreadId,
  ThreadUsageNode,
  ThreadUsageReport,
  ThreadUsageTotals,
  ThreadUsageTurn,
  UsageTokenTotals,
} from "@t3tools/contracts";
import { cacheHitRate } from "@t3tools/shared/usageMerge";

export { cacheHitRate };

export const CACHE_MISS_MIN_INPUT_TOKENS = 20_000;
export const CACHE_MISS_MAX_HIT_RATE = 0.3;
export const CACHE_MISS_PREVIOUS_MIN_HIT_RATE = 0.6;

// Approximate relative token weights (cache read ~10% of input, output ~5x input) when per-token rates are absent.
const APPROX_CACHE_READ_WEIGHT = 0.1;
const APPROX_OUTPUT_WEIGHT = 5;

export type ThreadUsageRole = ThreadUsageNode["role"];
export type ThreadUsageMetric = "tokens" | "cost";

const ROLE_ORDER: readonly ThreadUsageRole[] = [
  "main",
  "delegate",
  "subagent",
  "audit",
  "review",
  "other",
];

export interface ThreadUsageFilter {
  readonly role: ThreadUsageRole | null;
  readonly agent: ThreadId | null;
  /** A model key from `modelKey`. */
  readonly model: string | null;
}

export const NO_FILTER: ThreadUsageFilter = { role: null, agent: null, model: null };

// Real model names are non-empty, so the empty key cannot collide with one.
export const modelKey = (model: string | null) => model ?? "";

type MutableTotals = { -readonly [K in keyof ThreadUsageTotals]: ThreadUsageTotals[K] };

const TOKEN_FIELDS = [
  "inputTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
  "outputTokens",
  "reasoningTokens",
] as const;

function groupBy<Item, Key>(items: Iterable<Item>, keyOf: (item: Item) => Key) {
  const groups = new Map<Key, Item[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function emptyTotals(): MutableTotals {
  return {
    turnCount: 0,
    missingUsageTurns: 0,
    partialUsageTurns: 0,
    unpricedTurns: 0,
    costUsd: null,
  };
}

/** Mirrors the server: a counter stays absent until some part reports it. */
function addTotals(target: MutableTotals, part: ThreadUsageTotals) {
  target.turnCount += part.turnCount;
  target.missingUsageTurns += part.missingUsageTurns;
  target.partialUsageTurns += part.partialUsageTurns;
  target.unpricedTurns += part.unpricedTurns;
  if (part.costUsd !== null) target.costUsd = (target.costUsd ?? 0) + part.costUsd;
  for (const key of TOKEN_FIELDS) {
    const value = part[key];
    if (value !== undefined) target[key] = (target[key] ?? 0) + value;
  }
  if (part.otherUsage) {
    target.otherUsage = {
      inputTokens: (target.otherUsage?.inputTokens ?? 0) + part.otherUsage.inputTokens,
      outputTokens: (target.otherUsage?.outputTokens ?? 0) + part.otherUsage.outputTokens,
    };
  }
}

function sumTotals(parts: Iterable<ThreadUsageTotals>): ThreadUsageTotals {
  const totals = emptyTotals();
  for (const part of parts) addTotals(totals, part);
  return totals;
}

/** Input plus output; null when neither was reported. Other provider work is kept apart. */
export function totalTokens(totals: Pick<ThreadUsageTotals, "inputTokens" | "outputTokens">) {
  if (totals.inputTokens === undefined && totals.outputTokens === undefined) return null;
  return (totals.inputTokens ?? 0) + (totals.outputTokens ?? 0);
}

export function metricValue(
  usage: Pick<ThreadUsageTotals, "inputTokens" | "outputTokens" | "costUsd">,
  metric: ThreadUsageMetric,
) {
  return metric === "tokens" ? totalTokens(usage) : usage.costUsd;
}

/** The input split into its parts; undefined cache counts mean the input was not split. */
export function tokenTypes(totals: ThreadUsageTotals): Omit<UsageTokenTotals, "reasoningTokens"> {
  const cachedInputTokens = totals.cachedInputTokens ?? 0;
  const cacheCreationTokens = totals.cacheCreationTokens ?? 0;
  return {
    uncachedInputTokens: Math.max(
      0,
      (totals.inputTokens ?? 0) - cachedInputTokens - cacheCreationTokens,
    ),
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens: totals.outputTokens ?? 0,
  };
}

export interface TurnCacheMiss {
  readonly providerTurnId: ProviderTurnId;
  readonly hitRate: number;
  readonly previousHitRate: number;
  readonly uncachedTokens: number;
  readonly estimatedExtraCostUsd: number | null;
}

export interface CacheMissSummary {
  readonly count: number;
  readonly uncachedTokens: number;
  readonly estimatedExtraCostUsd: number | null;
}

function estimateCacheMissExtraCostUsd(
  turn: Pick<ThreadUsageTurn, "cachedInputTokens" | "outputTokens" | "costUsd">,
  uncachedTokens: number,
): number | null {
  if (turn.costUsd === null || turn.costUsd <= 0 || uncachedTokens <= 0) return null;
  const cachedTokens = turn.cachedInputTokens ?? 0;
  const outputTokens = turn.outputTokens ?? 0;
  const weightedTokens =
    uncachedTokens + cachedTokens * APPROX_CACHE_READ_WEIGHT + outputTokens * APPROX_OUTPUT_WEIGHT;
  if (weightedTokens <= 0) return null;
  return (turn.costUsd * uncachedTokens * (1 - APPROX_CACHE_READ_WEIGHT)) / weightedTokens;
}

function isSameProviderThread(previous: ThreadUsageTurn, current: ThreadUsageTurn) {
  return (
    current.ordinal > 1 &&
    current.ordinal > previous.ordinal &&
    current.providerInstanceId === previous.providerInstanceId &&
    current.driver === previous.driver
  );
}

/** Walks chronological turns per thread and flags sudden cache drops within one provider thread and model. */
export function detectCacheMisses(
  turns: readonly ThreadUsageTurn[],
): ReadonlyMap<ProviderTurnId, TurnCacheMiss> {
  const misses = new Map<ProviderTurnId, TurnCacheMiss>();
  const previousByThread = new Map<ThreadId, ThreadUsageTurn>();
  for (const turn of turns) {
    const previous = previousByThread.get(turn.threadId);
    previousByThread.set(turn.threadId, turn);
    if (
      previous === undefined ||
      !isSameProviderThread(previous, turn) ||
      turn.model === null ||
      previous.model !== turn.model ||
      turn.inputTokens === undefined ||
      turn.inputTokens < CACHE_MISS_MIN_INPUT_TOKENS
    ) {
      continue;
    }
    const hitRate = cacheHitRate(turn);
    const previousHitRate = cacheHitRate(previous);
    if (
      hitRate === null ||
      previousHitRate === null ||
      hitRate >= CACHE_MISS_MAX_HIT_RATE ||
      previousHitRate < CACHE_MISS_PREVIOUS_MIN_HIT_RATE
    ) {
      continue;
    }
    const uncachedTokens = Math.max(0, turn.inputTokens - (turn.cachedInputTokens ?? 0));
    misses.set(turn.providerTurnId, {
      providerTurnId: turn.providerTurnId,
      hitRate,
      previousHitRate,
      uncachedTokens,
      estimatedExtraCostUsd: estimateCacheMissExtraCostUsd(turn, uncachedTokens),
    });
  }
  return misses;
}

export function summarizeCacheMisses(
  turns: readonly ThreadUsageTurn[],
  misses: ReadonlyMap<ProviderTurnId, TurnCacheMiss>,
): CacheMissSummary {
  let count = 0;
  let uncachedTokens = 0;
  let estimatedExtraCostUsd: number | null = null;
  for (const turn of turns) {
    const miss = misses.get(turn.providerTurnId);
    if (miss === undefined) continue;
    count += 1;
    uncachedTokens += miss.uncachedTokens;
    if (miss.estimatedExtraCostUsd !== null) {
      estimatedExtraCostUsd = (estimatedExtraCostUsd ?? 0) + miss.estimatedExtraCostUsd;
    }
  }
  return { count, uncachedTokens, estimatedExtraCostUsd };
}

export function rankTurnsByCacheMiss(
  turns: readonly ThreadUsageTurn[],
  misses: ReadonlyMap<ProviderTurnId, TurnCacheMiss>,
) {
  return turns.toSorted((left, right) => {
    const leftMiss = misses.get(left.providerTurnId);
    const rightMiss = misses.get(right.providerTurnId);
    if (leftMiss && rightMiss) return rightMiss.uncachedTokens - leftMiss.uncachedTokens;
    if (leftMiss) return -1;
    if (rightMiss) return 1;
    return 0;
  });
}

function nodeMatches(node: ThreadUsageNode, filter: ThreadUsageFilter, ignore?: "role" | "agent") {
  return (
    (ignore === "role" || filter.role === null || node.role === filter.role) &&
    (ignore === "agent" || filter.agent === null || node.threadId === filter.agent)
  );
}

/** A node's totals within the model filter, or null when it never ran that model. */
function scopedTotals(node: ThreadUsageNode, model: string | null) {
  if (model === null) return node.totals;
  return node.byModel.find((entry) => modelKey(entry.model) === model)?.totals ?? null;
}

function scopedNodeTotals(
  report: ThreadUsageReport,
  filter: ThreadUsageFilter,
  ignore?: "role" | "agent",
) {
  return report.nodes.flatMap((node) => {
    const totals = nodeMatches(node, filter, ignore) ? scopedTotals(node, filter.model) : null;
    return totals ? [{ node, totals }] : [];
  });
}

export function filteredTotals(report: ThreadUsageReport, filter: ThreadUsageFilter) {
  return sumTotals(scopedNodeTotals(report, filter).map(({ totals }) => totals));
}

export interface AgentRow {
  readonly node: ThreadUsageNode;
  readonly depth: number;
  readonly totals: ThreadUsageTotals;
}

/** Agents in tree order, parents first. The agent filter is not applied: the rows choose it. */
export function agentRows(report: ThreadUsageReport, filter: ThreadUsageFilter): AgentRow[] {
  const ids = new Set(report.nodes.map((node) => node.threadId));
  const children = groupBy(report.nodes, (node) =>
    node.parentThreadId !== null && ids.has(node.parentThreadId) ? node.parentThreadId : null,
  );
  const rows: AgentRow[] = [];
  const visit = (node: ThreadUsageNode, depth: number) => {
    const totals = nodeMatches(node, filter, "agent") ? scopedTotals(node, filter.model) : null;
    if (totals) rows.push({ node, depth, totals });
    for (const child of children.get(node.threadId) ?? []) visit(child, depth + 1);
  };
  for (const root of children.get(null) ?? []) visit(root, 0);
  return rows;
}

export interface ModelRow {
  readonly key: string;
  readonly model: string | null;
  readonly driver: ProviderDriverKind | null;
  readonly totals: ThreadUsageTotals;
}

export function modelRows(
  report: ThreadUsageReport,
  filter: ThreadUsageFilter,
  metric: ThreadUsageMetric,
): ModelRow[] {
  const groups = new Map<
    string,
    { model: string | null; driver: ProviderDriverKind | null; parts: ThreadUsageTotals[] }
  >();
  for (const node of report.nodes) {
    if (!nodeMatches(node, filter)) continue;
    for (const entry of node.byModel) {
      const key = modelKey(entry.model);
      if (filter.model !== null && key !== filter.model) continue;
      const group = groups.get(key) ?? { model: entry.model, driver: node.driver, parts: [] };
      group.parts.push(entry.totals);
      groups.set(key, group);
    }
  }
  return rankRows(
    Array.from(groups, ([key, group]) => ({
      key,
      model: group.model,
      driver: group.driver,
      totals: sumTotals(group.parts),
    })),
    metric,
  );
}

export interface RoleRow {
  readonly role: ThreadUsageRole;
  readonly agents: number;
  readonly totals: ThreadUsageTotals;
}

/** Roles in fixed order. The role filter is not applied, so the split stays visible. */
export function roleRows(report: ThreadUsageReport, filter: ThreadUsageFilter): RoleRow[] {
  const byRole = groupBy(scopedNodeTotals(report, filter, "role"), ({ node }) => node.role);
  return ROLE_ORDER.flatMap((role) => {
    const entries = byRole.get(role);
    return entries
      ? [{ role, agents: entries.length, totals: sumTotals(entries.map(({ totals }) => totals)) }]
      : [];
  });
}

/** Tool calls per name, or null under a model filter, since calls are not split by model. */
export function toolRows(report: ThreadUsageReport, filter: ThreadUsageFilter) {
  if (filter.model !== null) return null;
  const counts = new Map<string, number>();
  for (const node of report.nodes) {
    if (!nodeMatches(node, filter)) continue;
    for (const tool of node.toolCalls)
      counts.set(tool.name, (counts.get(tool.name) ?? 0) + tool.count);
  }
  return Array.from(counts, ([name, count]) => ({ name, count })).toSorted(
    (left, right) => right.count - left.count || left.name.localeCompare(right.name),
  );
}

export function turnMatcher(report: ThreadUsageReport, filter: ThreadUsageFilter) {
  const nodes = new Map(report.nodes.map((node) => [node.threadId, node]));
  return (turn: ThreadUsageTurn) => {
    const node = nodes.get(turn.threadId);
    return (
      node !== undefined &&
      nodeMatches(node, filter) &&
      (filter.model === null || modelKey(turn.model) === filter.model)
    );
  };
}

/** Largest first by the metric; rows the metric cannot measure go last. */
export function rankRows<Row extends { readonly totals: ThreadUsageTotals }>(
  rows: readonly Row[],
  metric: ThreadUsageMetric,
): Row[] {
  return rows.toSorted(
    (left, right) =>
      (metricValue(right.totals, metric) ?? -1) - (metricValue(left.totals, metric) ?? -1) ||
      (totalTokens(right.totals) ?? -1) - (totalTokens(left.totals) ?? -1),
  );
}

export function rankTurns(turns: readonly ThreadUsageTurn[], metric: ThreadUsageMetric) {
  return turns.toSorted(
    (left, right) => (metricValue(right, metric) ?? -1) - (metricValue(left, metric) ?? -1),
  );
}

/** Roles and models that appear in the report, for the filter menus. */
export function filterOptions(report: ThreadUsageReport) {
  const roles = new Set(report.nodes.map((node) => node.role));
  const models = new Map<string, string | null>();
  for (const node of report.nodes) {
    for (const entry of node.byModel) models.set(modelKey(entry.model), entry.model);
  }
  return {
    roles: ROLE_ORDER.filter((role) => roles.has(role)),
    models: Array.from(models, ([key, model]) => ({ key, model })).toSorted((left, right) =>
      left.model === null ? 1 : right.model === null ? -1 : left.model.localeCompare(right.model),
    ),
  };
}

/** A filter that names an agent or model the refreshed report lacks falls back to all. */
export function reconcileFilter(report: ThreadUsageReport, filter: ThreadUsageFilter) {
  const options = filterOptions(report);
  return {
    role: filter.role !== null && options.roles.includes(filter.role) ? filter.role : null,
    agent:
      filter.agent !== null && report.nodes.some((node) => node.threadId === filter.agent)
        ? filter.agent
        : null,
    model:
      filter.model !== null && options.models.some((option) => option.key === filter.model)
        ? filter.model
        : null,
  } satisfies ThreadUsageFilter;
}

export function turnDurationMs(turn: Pick<ThreadUsageTurn, "startedAt" | "completedAt">) {
  if (turn.startedAt === null || turn.completedAt === null) return null;
  const duration = Date.parse(turn.completedAt) - Date.parse(turn.startedAt);
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

/** Appends a later page; nodes and totals always describe the whole tree, so take the newest. */
export function mergeReportPage(current: ThreadUsageReport, page: ThreadUsageReport) {
  const seen = new Set(current.turns.map((turn) => turn.providerTurnId));
  return {
    ...page,
    turns: [...current.turns, ...page.turns.filter((turn) => !seen.has(turn.providerTurnId))],
  } satisfies ThreadUsageReport;
}
