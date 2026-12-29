import type { ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { CrossReviewLoop } from "@t3tools/contracts/crossReview";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type ThreadUsageNode,
  type ThreadUsageReport,
  ThreadUsageReportError,
  type ThreadUsageReportInput,
  type ThreadUsageSummary,
  type ThreadUsageTotals,
  type ThreadUsageTurn,
} from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as CrossReviewStore from "../crossReview/CrossReviewStore.ts";
import { BUILT_IN_USAGE_DRIVERS } from "../provider/builtInDrivers.ts";
import { readSelectionSpeed } from "./CodexUsageHistory.ts";
import { resolveModelAliases } from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  hasRateOverride,
  lookupRate,
  priceUsageWithCacheSavings,
  type RateTable,
} from "./usagePricing.ts";

const PAGE_SIZE = 500;
const MAX_NODES = 1_024;
const MAX_TURNS = 20_000;
const MAX_TOOL_GROUPS = 131_072;
const TOOL_TYPES =
  "('dynamic_tool', 'command_execution', 'file_change', 'file_search', 'web_search')";
const TOOL_NAME = `CASE WHEN type = 'dynamic_tool' AND json_valid(payload_json)
  THEN COALESCE(substr(json_extract(payload_json, '$.toolName'), 1, 256), type) ELSE type END`;

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));
const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

type NodeRow = Omit<ThreadUsageNode, "role" | "models" | "totals"> & {
  readonly relationship: string | null;
  readonly native: number;
};

type TurnRow = Pick<
  ThreadUsageTurn,
  | "threadId"
  | "providerTurnId"
  | "ordinal"
  | "startedAt"
  | "completedAt"
  | "providerInstanceId"
  | "driver"
  | "model"
> & {
  readonly usageJson: string | null;
  readonly selectionJson: string | null;
};

type MutableTotals = { -readonly [K in keyof ThreadUsageTotals]: ThreadUsageTotals[K] };

function emptyTotals(): MutableTotals {
  return {
    turnCount: 0,
    missingUsageTurns: 0,
    partialUsageTurns: 0,
    unpricedTurns: 0,
    costUsd: null,
  };
}

const tokenFields = [
  "inputTokens",
  "cachedInputTokens",
  "cacheCreationTokens",
  "outputTokens",
  "reasoningTokens",
] as const;

function addTurn(totals: MutableTotals, turn: TurnTokenUsage | undefined, costUsd: number | null) {
  totals.turnCount++;
  if (turn?.usageStatus === "partial") totals.partialUsageTurns++;
  if (costUsd === null) totals.unpricedTurns++;
  else totals.costUsd = (totals.costUsd ?? 0) + costUsd;
  let reported = false;
  for (const key of tokenFields) {
    const value = turn?.[key];
    if (value !== undefined) {
      totals[key] = (totals[key] ?? 0) + value;
      reported = true;
    }
  }
  if (!reported) totals.missingUsageTurns++;
  if (turn?.inputTokens !== undefined && turn.cachedInputTokens !== undefined) {
    totals.cacheReportedInputTokens = (totals.cacheReportedInputTokens ?? 0) + turn.inputTokens;
  }
  if (turn?.otherUsage) {
    totals.otherUsage = {
      inputTokens: (totals.otherUsage?.inputTokens ?? 0) + turn.otherUsage.inputTokens,
      outputTokens: (totals.otherUsage?.outputTokens ?? 0) + turn.otherUsage.outputTokens,
    };
  }
}

function countTools(tools: ReadonlyArray<{ readonly name: string; readonly count: number }>) {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const name = resolveT3McpToolId(tool.name) ?? tool.name;
    counts.set(name, (counts.get(name) ?? 0) + tool.count);
  }
  return Array.from(counts, ([name, count]) => ({ name, count }));
}

const unpriced = { costUsd: null, costSource: "unpriced" } as const;

function makeTurnPricer(settings: ServerSettings, rates: RateTable) {
  const overrides = createOverrideRateTable(settings.usagePriceOverrides);
  const aliases = resolveModelAliases(settings.usageModelAliases);
  return (
    driver: ProviderDriverKind | null,
    rawModel: string | null,
    selection: ModelSelection | undefined,
    usage: TurnTokenUsage | undefined,
  ): Pick<ThreadUsageTurn, "costUsd" | "costSource"> => {
    if (
      rawModel === null ||
      usage?.inputTokens === undefined ||
      usage.outputTokens === undefined ||
      usage.localCommand ||
      (usage.models?.length ?? 0) > 1
    ) {
      return unpriced;
    }

    const alias = aliases.get(rawModel);
    const model = alias ?? rawModel;
    const rateModel =
      alias !== undefined && lookupRate(rates, model) !== null
        ? undefined
        : BUILT_IN_USAGE_DRIVERS.find((entry) => entry.driverKind === driver)?.usage?.rateModel?.(
            model,
          );
    const { cachedInputTokens = 0, cacheCreationTokens = 0 } = usage;
    const uncachedInputTokens = usage.inputTokens - cachedInputTokens - cacheCreationTokens;
    if (uncachedInputTokens < 0) return unpriced;
    const pricedRecord = {
      model,
      ...(rateModel === undefined ? {} : { rateModel }),
      speed:
        driver === "codex" && selection?.model === rawModel
          ? (readSelectionSpeed(selection) ?? "standard")
          : "standard",
      totals: {
        uncachedInputTokens,
        cachedInputTokens,
        cacheCreationTokens,
        outputTokens: usage.outputTokens,
        reasoningTokens: usage.reasoningTokens ?? 0,
      },
      reportedCostUsd: null,
    } as const;
    const priced = priceUsageWithCacheSavings(rates, pricedRecord, overrides);
    if (priced.costSource === "unpriced") return unpriced;
    return {
      costUsd: priced.costUsd,
      costSource: hasRateOverride(overrides, pricedRecord) ? "override" : "modelPriced",
    };
  };
}

function makeTurnResolver(settings: ServerSettings, rates: RateTable) {
  const price = makeTurnPricer(settings, rates);
  return (row: TurnRow) => {
    const { selectionJson, usageJson } = row;
    const requested =
      selectionJson === null ? undefined : Option.getOrUndefined(decodeSelection(selectionJson));
    const selection = requested?.instanceId === row.providerInstanceId ? requested : undefined;
    const usage = usageJson === null ? undefined : Option.getOrUndefined(decodeUsage(usageJson));
    const multipleModels = (usage?.models?.length ?? 0) > 1;
    const reported = row.model ?? (multipleModels ? undefined : usage?.models?.[0]);
    const model = reported ?? (multipleModels ? null : (selection?.model ?? null));
    const driver =
      row.driver ??
      (row.providerInstanceId && settings.providerInstances[row.providerInstanceId]?.driver) ??
      null;
    return { usage, driver, model, reported, cost: price(driver, model, selection, usage) };
  };
}

export const makeThreadUsageReader = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reviews = yield* CrossReviewStore.CrossReviewStore;
  const toolName = sql.literal(TOOL_NAME);
  const toolTypes = sql.literal(TOOL_TYPES);

  // Naming a dynamic tool reads its whole payload; this index keeps the name, so the tool query
  // must use the same expression. Built here because fork migration ids would collide upstream.
  yield* sql`CREATE INDEX IF NOT EXISTS k2_turn_items_tool_names
    ON orchestration_v2_projection_turn_items (thread_id, provider_turn_id, (${toolName}), type)
    WHERE type IN ${toolTypes}`.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Thread usage reads tool names without their index", { cause }),
    ),
  );

  // Match the root expression index, then walk down from the requested member only.
  // UNION visits a thread once even if a lineage cycle reaches the starting member.
  const tree = (threadId: ThreadId) => sql`
    WITH RECURSIVE family AS MATERIALIZED (
      SELECT thread_id, json_extract(payload_json, '$.lineage.parentThreadId') AS parent_id
      FROM orchestration_v2_projection_threads
      WHERE CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.lineage.rootThreadId') END = (
          SELECT json_extract(payload_json, '$.lineage.rootThreadId')
          FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}
        )
        -- Storage cleanup deletes finished subagents; their tokens stay part of the parent's cost.
        AND (deleted_at IS NULL
          OR json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent')
    ), tree(thread_id) AS (
      SELECT thread_id FROM family WHERE thread_id = ${threadId}
      UNION
      SELECT f.thread_id FROM tree JOIN family f ON f.parent_id = tree.thread_id
      LIMIT ${MAX_NODES + 1}
    )
  `;

  const readTurns = Effect.fn("UsageService.readThreadUsageTurns")(function* (
    threadId: ThreadId,
    threads: ReadonlyArray<{ readonly threadId: ThreadId }>,
  ) {
    if (threads.length === 0)
      return yield* new ThreadUsageReportError({ threadId, reason: "threadNotFound" });
    if (threads.length > MAX_NODES)
      return yield* new ThreadUsageReportError({ threadId, reason: "tooLarge" });

    const rows = yield* sql<TurnRow>`
      SELECT t.thread_id AS threadId, t.provider_turn_id AS providerTurnId, t.ordinal,
        t.started_at AS startedAt, t.completed_at AS completedAt,
        COALESCE(a.provider_instance_id, p.provider_instance_id, a.provider, p.provider) AS providerInstanceId,
        COALESCE(p.driver, json_extract(t.payload_json, '$.nativeTurnRef.driver')) AS driver,
        json_extract(t.payload_json, '$.model') AS model,
        json_extract(t.payload_json, '$.turnTokenUsage') AS usageJson,
        json_extract(r.payload_json, '$.modelSelection') AS selectionJson
      FROM orchestration_v2_projection_provider_turns t
      LEFT JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = t.provider_thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = t.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = a.run_id
      WHERE t.thread_id IN (SELECT value FROM json_each(${encodeIds(threads.map((t) => t.threadId))}))
      ORDER BY t.started_at IS NULL, t.started_at, t.thread_id, t.ordinal, t.provider_turn_id
      LIMIT ${MAX_TURNS + 1}
    `;
    if (rows.length > MAX_TURNS)
      return yield* new ThreadUsageReportError({ threadId, reason: "tooLarge" });

    return rows;
  });

  const readRows = Effect.fn("UsageService.readThreadUsageRows")(
    function* ({ threadId }: Pick<ThreadUsageReportInput, "threadId">) {
      const threads = yield* sql<NodeRow>`
        ${tree(threadId)}
        SELECT t.thread_id AS threadId, t.title, t.created_at AS createdAt,
          json_extract(t.payload_json, '$.lineage.parentThreadId') AS parentThreadId,
          json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship,
          COALESCE(s.origin = 'provider_native', json_extract(t.payload_json, '$.creationSource') = 'provider', 0) AS native,
          COALESCE(t.provider_instance_id, t.default_provider) AS providerInstanceId,
          COALESCE(p.driver, s.driver) AS driver,
          json_extract(s.payload_json, '$.title') AS label
        FROM tree
        CROSS JOIN orchestration_v2_projection_threads t ON t.thread_id = tree.thread_id
        LEFT JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = t.active_provider_thread_id
        LEFT JOIN orchestration_v2_projection_subagents s
          ON s.subagent_id = json_extract(t.payload_json, '$.forkedFrom.nodeId')
          AND s.child_thread_id = t.thread_id
        ORDER BY t.thread_id = ${threadId} DESC, t.created_at, t.thread_id
      `;
      const rows = yield* readTurns(threadId, threads);
      const nodes: Omit<ThreadUsageNode, "models" | "totals" | "byModel" | "toolCalls">[] = [];
      const loops = new Map<string, CrossReviewLoop | null>();
      for (const { relationship, native, ...node } of threads) {
        const main = node.threadId === threadId;
        let role: ThreadUsageNode["role"] = "other";
        if (main) role = "main";
        else if (relationship === "subagent") role = native ? "subagent" : "delegate";
        let label = main ? null : node.label;
        const ref = !main && CrossReviewStore.reviewerRef(node.threadId);
        if (ref) {
          if (!loops.has(ref.loopId)) loops.set(ref.loopId, yield* reviews.get(ref.loopId));
          const loop = loops.get(ref.loopId);
          if (loop && loop.threadId === node.parentThreadId) {
            role = loop.config.scope === "project" ? "audit" : "review";
            label = loop.rounds[0]?.reviews[ref.index]?.label ?? null;
          }
        }
        nodes.push({ ...node, parentThreadId: main ? null : node.parentThreadId, role, label });
      }

      const tools = yield* sql<{
        threadId: ThreadId;
        providerTurnId: ProviderTurnId | null;
        name: string;
        count: number;
      }>`
        SELECT thread_id AS threadId, provider_turn_id AS providerTurnId,
          ${toolName} AS name, COUNT(*) AS count
        FROM orchestration_v2_projection_turn_items
        WHERE thread_id IN (SELECT value FROM json_each(${encodeIds(threads.map((t) => t.threadId))}))
          AND type IN ${toolTypes}
        GROUP BY thread_id, provider_turn_id, name
        LIMIT ${MAX_TOOL_GROUPS + 1}
      `;
      if (tools.length > MAX_TOOL_GROUPS)
        return yield* new ThreadUsageReportError({ threadId, reason: "tooLarge" });
      return { nodes, rows, tools };
    },
    sql.withTransaction,
    NodeSqliteClient.readOnly,
  );

  const report = Effect.fn("UsageService.buildThreadUsageReport")(function* (
    input: ThreadUsageReportInput,
    settings: ServerSettings,
    rates: RateTable,
  ): Effect.fn.Return<ThreadUsageReport, ThreadUsageReportError> {
    const { threadId, turnOffset = 0 } = input;
    const { nodes, rows, tools } = yield* readRows(input).pipe(
      Effect.mapError((cause) =>
        cause._tag === "ThreadUsageReportError"
          ? cause
          : new ThreadUsageReportError({ threadId, reason: "readFailed", cause }),
      ),
    );
    const toolsByTurn = Map.groupBy(tools, (tool) => tool.providerTurnId);
    const toolsByThread = Map.groupBy(tools, (tool) => tool.threadId);
    const byThread = new Map(
      nodes.map((node) => [
        node.threadId,
        {
          totals: emptyTotals(),
          models: new Set<string>(),
          byModel: new Map<string | null, MutableTotals>(),
        },
      ]),
    );
    const resolve = makeTurnResolver(settings, rates);
    const totals = emptyTotals();
    const turns: ThreadUsageTurn[] = [];
    for (const [index, row] of rows.entries()) {
      const node = byThread.get(row.threadId)!;
      const { usage, driver, model, reported, cost } = resolve(row);
      if (model !== null) node.models.add(model);
      for (const name of usage?.models ?? []) node.models.add(name);
      addTurn(node.totals, usage, cost.costUsd);
      const modelTotals = node.byModel.get(model) ?? emptyTotals();
      node.byModel.set(model, modelTotals);
      addTurn(modelTotals, usage, cost.costUsd);
      addTurn(totals, usage, cost.costUsd);
      if (index < turnOffset || index >= turnOffset + PAGE_SIZE) continue;
      const { usageJson: _usage, selectionJson: _selection, ...turn } = row;
      turns.push({
        ...turn,
        driver,
        model,
        modelSource: reported ? "reported" : model ? "requested" : "unknown",
        usageStatus: usage?.usageStatus ?? "unavailable",
        inputTokens: usage?.inputTokens,
        cachedInputTokens: usage?.cachedInputTokens,
        cacheCreationTokens: usage?.cacheCreationTokens,
        outputTokens: usage?.outputTokens,
        reasoningTokens: usage?.reasoningTokens,
        otherUsage: usage?.otherUsage,
        ...cost,
        toolCalls: countTools(toolsByTurn.get(row.providerTurnId) ?? []),
      });
    }
    return {
      threadId,
      nodes: nodes.map((node) => {
        const data = byThread.get(node.threadId)!;
        const driver =
          node.driver ?? settings.providerInstances[node.providerInstanceId]?.driver ?? null;
        return {
          ...node,
          driver,
          models: [...data.models],
          totals: data.totals,
          byModel: Array.from(data.byModel, ([model, totals]) => ({ model, totals })),
          toolCalls: countTools(toolsByThread.get(node.threadId) ?? []),
        };
      }),
      turns,
      nextTurnOffset: turnOffset + PAGE_SIZE < rows.length ? turnOffset + PAGE_SIZE : null,
      totals,
    };
  });

  const summary = Effect.fn("UsageService.buildThreadUsageSummary")(function* (
    { threadId }: Pick<ThreadUsageReportInput, "threadId">,
    settings: ServerSettings,
    rates: RateTable,
  ): Effect.fn.Return<ThreadUsageSummary, ThreadUsageReportError> {
    const rows = yield* Effect.gen(function* () {
      const threads = yield* sql<{ threadId: ThreadId }>`
        ${tree(threadId)}
        SELECT thread_id AS threadId FROM tree
      `;
      return yield* readTurns(threadId, threads);
    }).pipe(
      sql.withTransaction,
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        cause._tag === "ThreadUsageReportError"
          ? cause
          : new ThreadUsageReportError({ threadId, reason: "readFailed", cause }),
      ),
    );
    const resolve = makeTurnResolver(settings, rates);
    const totals = emptyTotals();
    for (const row of rows) {
      const { usage, cost } = resolve(row);
      addTurn(totals, usage, cost.costUsd);
    }
    const { inputTokens, outputTokens, costUsd } = totals;
    return { inputTokens, outputTokens, costUsd };
  });

  return { report, summary };
});
