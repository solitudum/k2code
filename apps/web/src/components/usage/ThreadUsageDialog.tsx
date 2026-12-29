import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadUsageReport, ThreadUsageTotals } from "@t3tools/contracts/usage";
import { Link } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import {
  ArrowDownWideNarrowIcon,
  ChartColumnIcon,
  ListOrderedIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  agentRows,
  cacheHitRate,
  detectCacheMisses,
  filteredTotals,
  filterOptions,
  mergeReportPage,
  metricValue,
  modelKey,
  modelRows,
  NO_FILTER,
  rankRows,
  rankTurns,
  rankTurnsByCacheMiss,
  reconcileFilter,
  roleRows,
  summarizeCacheMisses,
  type ThreadUsageFilter,
  type ThreadUsageMetric,
  tokenTypes,
  toolRows,
  totalTokens,
  type TurnCacheMiss,
  turnMatcher,
} from "./threadUsage.logic";
import { closeThreadUsageDialog, threadUsageDialogAtom } from "./threadUsageDialogState";
import {
  AgentsTable,
  type BarRow,
  providerColor,
  RankedBars,
  RoleIcon,
  type Stat,
  StatTiles,
  TotalsTooltip,
  TurnsTable,
  Unreported,
  useAgentName,
  useRoleLabel,
  useToolLabel,
  useUsageFormat,
} from "./ThreadUsageSections";
import { tokenTypeSegments } from "./usageBreakdown";
import { UsageShareBar } from "./UsageShareBar";

type View = "overview" | "agents" | "turns";
type TurnsOrder = "time" | "largest" | "misses";
const TURN_STEP = 100;
const TOP_ROWS = 6;

export function ThreadUsageDialogHost() {
  const threadRef = useAtomValue(threadUsageDialogAtom);
  if (threadRef === null) return null;
  return <ThreadUsageDialog key={scopedThreadKey(threadRef)} threadRef={threadRef} />;
}

interface ReportState {
  readonly report: ThreadUsageReport | null;
  readonly error: string | null;
  readonly pending: "refresh" | "more" | null;
}

function nextReportState(
  current: ReportState,
  result: AtomCommandResult<ThreadUsageReport, unknown>,
  turnOffset: number,
): ReportState {
  if (result._tag === "Success") {
    return {
      report:
        turnOffset > 0 && current.report !== null
          ? mergeReportPage(current.report, result.value)
          : result.value,
      error: null,
      pending: null,
    };
  }
  const error = squashAtomCommandFailure(result);
  return {
    ...current,
    error: error instanceof Error ? error.message : String(error),
    pending: null,
  };
}

function useThreadUsageReport({ environmentId, threadId }: ScopedThreadRef) {
  const fetchReport = useAtomCommand(serverEnvironment.threadUsageReport, { reportFailure: false });
  const [state, setState] = useState<ReportState>({
    report: null,
    error: null,
    pending: "refresh",
  });
  const request = useRef(0);

  const fetchPage = useEffectEvent(
    async (environment: EnvironmentId, thread: ThreadId, turnOffset: number) => {
      const id = ++request.current;
      const result = await fetchReport({
        environmentId: environment,
        input: turnOffset > 0 ? { threadId: thread, turnOffset } : { threadId: thread },
      });
      if (id !== request.current || isAtomCommandInterrupted(result)) return;
      setState((current) => nextReportState(current, result, turnOffset));
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the report lives on the server
  useEffect(() => {
    void fetchPage(environmentId, threadId, 0);
  }, [environmentId, threadId]);

  return {
    ...state,
    refresh: () => {
      setState((current) => ({ ...current, pending: "refresh" }));
      void fetchPage(environmentId, threadId, 0);
    },
    loadMore: () => {
      const offset = state.report?.nextTurnOffset;
      if (offset === null || offset === undefined) return;
      setState((current) => ({ ...current, pending: "more" }));
      void fetchPage(environmentId, threadId, offset);
    },
  };
}

function ThreadUsageDialog({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const usage = useThreadUsageReport(threadRef);
  const { report } = usage;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeThreadUsageDialog();
      }}
    >
      <DialogPopup className="sm:h-[min(52rem,calc(100dvh-4rem))] sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{gt`Thread usage`}</DialogTitle>
          <DialogDescription>
            {report?.nodes.find((node) => node.role === "main")?.title ??
              gt`Tokens and cost across this thread and every agent it started.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {report !== null ? (
            <div className="flex flex-col gap-4">
              {usage.error !== null ? (
                <Alert variant="error">
                  <AlertDescription>{usage.error}</AlertDescription>
                </Alert>
              ) : null}
              <UsageReport
                report={report}
                loadingMore={usage.pending === "more"}
                onLoadMore={usage.loadMore}
              />
            </div>
          ) : usage.error !== null ? (
            <Empty className="sm:min-h-96">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ChartColumnIcon />
                </EmptyMedia>
                <EmptyTitle>{gt`Usage could not load`}</EmptyTitle>
                <EmptyDescription>{usage.error}</EmptyDescription>
              </EmptyHeader>
              <Button variant="outline" size="sm" onClick={usage.refresh}>
                {gt`Try again`}
              </Button>
            </Empty>
          ) : (
            <div className="flex items-center justify-center sm:min-h-96">
              <Spinner />
            </div>
          )}
        </DialogPanel>
        <DialogFooter variant="bare" className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground sm:flex-1">
            {gt`Figures are what each provider reported. Cache reads and writes are part of input; reasoning is part of output.`}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={usage.pending !== null}
              onClick={usage.refresh}
            >
              {usage.pending === "refresh" && report !== null ? (
                <Spinner />
              ) : (
                <RefreshCwIcon aria-hidden />
              )}
              {gt`Refresh`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              render={<Link to="/usage" />}
              onClick={closeThreadUsageDialog}
            >
              {gt`All usage`}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function UsageReport({
  report,
  loadingMore,
  onLoadMore,
}: {
  readonly report: ThreadUsageReport;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
}) {
  const gt = useGT();
  const [view, setView] = useState<View>("overview");
  const [turnsOrder, setTurnsOrder] = useState<TurnsOrder>("time");
  const [chosenFilter, setFilter] = useState<ThreadUsageFilter>(NO_FILTER);
  const [metric, setMetric] = useState<ThreadUsageMetric>("tokens");
  const filter = reconcileFilter(report, chosenFilter);
  const filtered = filter.role !== null || filter.agent !== null || filter.model !== null;
  const cacheMisses = detectCacheMisses(report.turns);

  if (report.totals.turnCount === 0) {
    return (
      <Empty className="sm:min-h-96">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChartColumnIcon />
          </EmptyMedia>
          <EmptyTitle>{gt`No turns yet`}</EmptyTitle>
          <EmptyDescription>
            {gt`Usage shows up here once the agent finishes a turn.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-6 sm:min-h-96">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          value={[view]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "overview" || value === "agents" || value === "turns") setView(value);
          }}
        >
          <Toggle value="overview">{gt`Overview`}</Toggle>
          <Toggle value="agents">{gt({ context: "agents in a thread" })`Agents`}</Toggle>
          <Toggle value="turns">{gt`Turns`}</Toggle>
        </ToggleGroup>
        <UsageFilters
          report={report}
          filter={filter}
          metric={metric}
          onFilter={setFilter}
          onMetric={setMetric}
        />
      </div>
      {filtered ? <ActiveFilters report={report} filter={filter} onFilter={setFilter} /> : null}
      {view === "overview" ? (
        <Overview
          report={report}
          filter={filter}
          metric={metric}
          cacheMisses={cacheMisses}
          onFilter={setFilter}
          onShowAgents={() => setView("agents")}
          onShowCacheMisses={() => {
            setTurnsOrder("misses");
            setView("turns");
          }}
        />
      ) : view === "agents" ? (
        <AgentsTable
          rows={agentRows(report, filter)}
          metric={metric}
          selected={filter.agent}
          onSelect={(agent) =>
            setFilter({ ...filter, agent: filter.agent === agent ? null : agent })
          }
        />
      ) : (
        <TurnsView
          report={report}
          filter={filter}
          metric={metric}
          cacheMisses={cacheMisses}
          order={turnsOrder}
          onOrder={setTurnsOrder}
          loadingMore={loadingMore}
          onLoadMore={onLoadMore}
        />
      )}
    </div>
  );
}

const ALL = "all";
const modelValue = (key: string) => `model:${key}`;

function UsageFilters({
  report,
  filter,
  metric,
  onFilter,
  onMetric,
}: {
  readonly report: ThreadUsageReport;
  readonly filter: ThreadUsageFilter;
  readonly metric: ThreadUsageMetric;
  readonly onFilter: (filter: ThreadUsageFilter) => void;
  readonly onMetric: (metric: ThreadUsageMetric) => void;
}) {
  const gt = useGT();
  const roleLabel = useRoleLabel();
  const agentName = useAgentName();
  const options = filterOptions(report);
  const agent = report.nodes.find((node) => node.threadId === filter.agent);
  const model = options.models.find((option) => option.key === filter.model);
  const modelName = (name: string | null) => name ?? gt`Unknown model`;

  return (
    <div className="flex flex-wrap items-center gap-1">
      {options.roles.length > 1 ? (
        <Select
          value={filter.role ?? ALL}
          onValueChange={(value) => {
            const role = options.roles.find((candidate) => candidate === value) ?? null;
            onFilter({ ...filter, role });
          }}
        >
          <SelectTrigger
            aria-label={gt`Filter by role`}
            size="compact"
            variant="ghost"
            className="w-auto min-w-0"
          >
            <SelectValue>{filter.role ? roleLabel(filter.role) : gt`All roles`}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={ALL}>{gt`All roles`}</SelectItem>
            {options.roles.map((role) => (
              <SelectItem key={role} value={role}>
                <span className="flex items-center gap-1.5">
                  <RoleIcon role={role} />
                  {roleLabel(role)}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {report.nodes.length > 1 ? (
        <Select
          value={filter.agent ?? ALL}
          onValueChange={(value) => {
            const next = report.nodes.find((node) => node.threadId === value)?.threadId ?? null;
            onFilter({ ...filter, agent: next });
          }}
        >
          <SelectTrigger
            aria-label={gt`Filter by agent`}
            size="compact"
            variant="ghost"
            className="w-auto max-w-56 min-w-0"
          >
            <SelectValue>
              <span className="truncate">{agent ? agentName(agent) : gt`All agents`}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={ALL}>{gt`All agents`}</SelectItem>
            {agentRows(report, NO_FILTER).map(({ node, depth }) => (
              <SelectItem key={node.threadId} value={node.threadId}>
                <span
                  className="flex max-w-72 min-w-0 items-center gap-1.5"
                  style={{ paddingInlineStart: `${depth * 0.75}rem` }}
                >
                  <RoleIcon role={node.role} />
                  <span className="truncate">{agentName(node)}</span>
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      {options.models.length > 1 ? (
        <Select
          value={filter.model === null ? ALL : modelValue(filter.model)}
          onValueChange={(value) => {
            const next = options.models.find((option) => modelValue(option.key) === value);
            onFilter({ ...filter, model: next?.key ?? null });
          }}
        >
          <SelectTrigger
            aria-label={gt`Filter by model`}
            size="compact"
            variant="ghost"
            className="w-auto max-w-56 min-w-0"
          >
            <SelectValue>
              <span className="truncate">{model ? modelName(model.model) : gt`All models`}</span>
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value={ALL}>{gt`All models`}</SelectItem>
            {options.models.map((option) => (
              <SelectItem key={option.key} value={modelValue(option.key)}>
                {modelName(option.model)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
      <Select
        value={metric}
        onValueChange={(value) => {
          if (value === "tokens" || value === "cost") onMetric(value);
        }}
      >
        <SelectTrigger
          aria-label={gt`Rank by`}
          size="compact"
          variant="ghost"
          className="w-auto min-w-0"
        >
          <SelectValue>
            {metric === "tokens" ? gt`Ranked by tokens` : gt`Ranked by cost`}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          <SelectItem value="tokens">{gt`Ranked by tokens`}</SelectItem>
          <SelectItem value="cost">{gt`Ranked by cost`}</SelectItem>
        </SelectPopup>
      </Select>
    </div>
  );
}

function ActiveFilters({
  report,
  filter,
  onFilter,
}: {
  readonly report: ThreadUsageReport;
  readonly filter: ThreadUsageFilter;
  readonly onFilter: (filter: ThreadUsageFilter) => void;
}) {
  const gt = useGT();
  const roleLabel = useRoleLabel();
  const agentName = useAgentName();
  const agent = report.nodes.find((node) => node.threadId === filter.agent);
  const chips = [
    filter.role === null
      ? null
      : { key: "role", label: roleLabel(filter.role), clear: { ...filter, role: null } },
    agent === undefined
      ? null
      : { key: "agent", label: agentName(agent), clear: { ...filter, agent: null } },
    filter.model === null
      ? null
      : {
          key: "model",
          label: filter.model === modelKey(null) ? gt`Unknown model` : filter.model,
          clear: { ...filter, model: null },
        },
  ].filter((chip) => chip !== null);
  return (
    <div className="-mt-3 flex flex-wrap items-center gap-1.5">
      {chips.map((chip) => (
        <Button
          key={chip.key}
          variant="secondary"
          size="xs"
          aria-label={gt`Remove filter ${{ filter: chip.label }}`}
          onClick={() => onFilter(chip.clear)}
        >
          <span className="max-w-48 truncate">{chip.label}</span>
          <XIcon aria-hidden />
        </Button>
      ))}
      <Button variant="ghost" size="xs" onClick={() => onFilter(NO_FILTER)}>
        {gt`Clear filters`}
      </Button>
    </div>
  );
}

function useStats(totals: ThreadUsageTotals, agents: number, roles: readonly string[]): Stat[] {
  const gt = useGT();
  const format = useUsageFormat();
  const tokens = totalTokens(totals);
  const hitRate = cacheHitRate(totals);
  const perMillion =
    tokens !== null && tokens > 0 && totals.costUsd !== null && totals.unpricedTurns === 0
      ? (totals.costUsd / tokens) * 1_000_000
      : null;
  const turnNotes = [
    totals.missingUsageTurns > 0
      ? gt`Not reported: ${{ turns: format.count(totals.missingUsageTurns) }}`
      : null,
    totals.partialUsageTurns > 0
      ? gt`Partial: ${{ turns: format.count(totals.partialUsageTurns) }}`
      : null,
  ].filter((note) => note !== null);
  return [
    {
      label: gt`Tokens`,
      value: format.tokens(tokens) ?? <Unreported />,
      detail:
        tokens === null
          ? gt`No turn reported tokens`
          : gt`${{ input: format.tokens(totals.inputTokens ?? 0) ?? "" }} in, ${{ output: format.tokens(totals.outputTokens ?? 0) ?? "" }} out`,
    },
    {
      label: gt`Cost`,
      value: format.usd(totals.costUsd) ?? gt`Unpriced`,
      detail:
        totals.unpricedTurns > 0
          ? gt`Unpriced turns left out: ${{ turns: format.count(totals.unpricedTurns) }}`
          : perMillion !== null
            ? gt`${{ cost: format.usd(perMillion) ?? "" }} per 1M tokens`
            : gt`From model prices`,
    },
    {
      label: gt`Turns`,
      value: format.count(totals.turnCount),
      detail: turnNotes.length > 0 ? turnNotes.join(", ") : gt`Every turn reported usage`,
    },
    {
      label: gt({ context: "agents in a thread" })`Agents`,
      value: format.count(agents),
      detail: roles.join(", "),
    },
    {
      label: gt`Cache hit`,
      value: hitRate === null ? <Unreported /> : format.percent(hitRate),
      detail:
        hitRate === null
          ? gt`Not reported`
          : gt`${{ tokens: format.tokens(totals.cachedInputTokens ?? 0) ?? "" }} read from cache`,
    },
  ];
}

function Overview({
  report,
  filter,
  metric,
  cacheMisses,
  onFilter,
  onShowAgents,
  onShowCacheMisses,
}: {
  readonly report: ThreadUsageReport;
  readonly filter: ThreadUsageFilter;
  readonly metric: ThreadUsageMetric;
  readonly cacheMisses: ReadonlyMap<ProviderTurnId, TurnCacheMiss>;
  readonly onFilter: (filter: ThreadUsageFilter) => void;
  readonly onShowAgents: () => void;
  readonly onShowCacheMisses: () => void;
}) {
  const gt = useGT();
  const format = useUsageFormat();
  const roleLabel = useRoleLabel();
  const agentName = useAgentName();
  const toolLabel = useToolLabel();
  const totals = filteredTotals(report, filter);
  const agents = agentRows(report, filter).filter(
    (row) => filter.agent === null || row.node.threadId === filter.agent,
  );
  const roles = roleRows(report, filter);
  const models = modelRows(report, filter, metric);
  const tools = toolRows(report, filter);
  const matchingTurns = report.turns.filter(turnMatcher(report, filter));
  const missSummary = summarizeCacheMisses(matchingTurns, cacheMisses);
  const stats = useStats(
    totals,
    agents.length,
    roles
      .filter((row) => filter.role === null || row.role === filter.role)
      .map((row) => roleLabel(row.role)),
  );
  const primary = (row: { readonly totals: ThreadUsageTotals }) =>
    metric === "tokens"
      ? (format.tokens(totalTokens(row.totals)) ?? <Unreported />)
      : (format.usd(row.totals.costUsd) ?? <Unreported label={gt`Unpriced`} />);
  const secondary = (row: { readonly totals: ThreadUsageTotals }) =>
    metric === "tokens" ? format.usd(row.totals.costUsd) : format.tokens(totalTokens(row.totals));
  const hitRateLabel = (row: { readonly totals: ThreadUsageTotals }) => {
    const rate = cacheHitRate(row.totals);
    return rate === null ? gt`Cache not reported` : gt`${{ rate: format.percent(rate) }} hit`;
  };
  const rowDetail = (row: { readonly totals: ThreadUsageTotals }) =>
    [secondary(row), hitRateLabel(row)].filter((entry) => entry !== null).join(", ");
  const bar = (
    key: string,
    label: BarRow["label"],
    title: string,
    row: { readonly totals: ThreadUsageTotals },
    rest: Pick<BarRow, "color" | "selected" | "onSelect">,
  ): BarRow => ({
    key,
    label,
    value: metricValue(row.totals, metric),
    display: primary(row),
    detail: rowDetail(row),
    tooltip: <TotalsTooltip title={title} totals={row.totals} />,
    ...rest,
  });
  const reasoning = totals.reasoningTokens ?? 0;
  const other = totals.otherUsage;

  return (
    <div className="flex flex-col gap-8">
      <StatTiles stats={stats} />
      {missSummary.count > 0 ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>
            {gt`${plural(
              { n: missSummary.count },
              {
                one: part`${{ count: format.count(missSummary.count) }} cache miss`,
                other: part`${{ count: format.count(missSummary.count) }} cache misses`,
              },
            )}`}
          </AlertTitle>
          <AlertDescription>
            {gt`${plural(
              { n: missSummary.uncachedTokens },
              {
                one: part`${{ tokens: format.tokens(missSummary.uncachedTokens) ?? "" }} uncached token read at full price`,
                other: part`${{ tokens: format.tokens(missSummary.uncachedTokens) ?? "" }} uncached tokens read at full price`,
              },
            )}`}
          </AlertDescription>
          <AlertAction>
            <Button variant="outline" size="xs" onClick={onShowCacheMisses}>
              {gt`View turns`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {totalTokens(totals) !== null ? (
        <UsageShareBar
          label={gt`Tokens by type`}
          segments={tokenTypeSegments(tokenTypes(totals))}
          format={(value) => format.tokens(value) ?? ""}
          aside={
            reasoning > 0 ? (
              <span className="text-xs text-muted-foreground">
                {gt`Output includes ${{ tokens: format.tokens(reasoning) ?? "" }} reasoning`}
              </span>
            ) : null
          }
        />
      ) : null}
      <div className="grid gap-x-10 gap-y-8 md:grid-cols-2">
        {roles.length > 1 ? (
          <RankedBars
            title={gt`By role`}
            rows={rankRows(roles, metric).map((row) =>
              bar(
                row.role,
                <>
                  <RoleIcon role={row.role} />
                  <span className="truncate">{roleLabel(row.role)}</span>
                  {row.agents > 1 ? (
                    <span className="text-muted-foreground tabular-nums">×{row.agents}</span>
                  ) : null}
                </>,
                roleLabel(row.role),
                row,
                {
                  selected: filter.role === row.role,
                  onSelect: () =>
                    onFilter({ ...filter, role: filter.role === row.role ? null : row.role }),
                },
              ),
            )}
          />
        ) : null}
        {agents.length > 1 ? (
          <RankedBars
            title={gt`Top agents`}
            aside={
              agents.length > TOP_ROWS ? (
                <Button variant="link" size="xs" onClick={onShowAgents}>
                  {gt`See all ${{ count: format.count(agents.length) }}`}
                </Button>
              ) : null
            }
            rows={rankRows(agents, metric)
              .slice(0, TOP_ROWS)
              .map((row) =>
                bar(
                  row.node.threadId,
                  <>
                    <RoleIcon role={row.node.role} />
                    <span className="truncate">{agentName(row.node)}</span>
                  </>,
                  agentName(row.node),
                  row,
                  {
                    onSelect: () => onFilter({ ...filter, agent: row.node.threadId }),
                  },
                ),
              )}
          />
        ) : null}
        <RankedBars
          title={gt`By model`}
          rows={models.map((row) =>
            bar(
              row.key,
              <span className="truncate">{row.model ?? gt`Unknown model`}</span>,
              row.model ?? gt`Unknown model`,
              row,
              {
                color: providerColor(row.driver),
                selected: filter.model === row.key,
                onSelect: () =>
                  onFilter({ ...filter, model: filter.model === row.key ? null : row.key }),
              },
            ),
          )}
        />
        {tools === null ? (
          <p className="self-start px-2 text-xs text-muted-foreground">
            {gt`Tool calls are not split by model. Clear the model filter to see them.`}
          </p>
        ) : tools.length > 0 ? (
          <RankedBars
            title={gt`Tool calls`}
            aside={<span className="text-xs text-muted-foreground">{gt`Calls, not tokens`}</span>}
            rows={tools.slice(0, 10).map((tool) => ({
              key: tool.name,
              label: <span className="truncate">{toolLabel(tool.name)}</span>,
              value: tool.count,
              display: format.count(tool.count),
              tooltip: gt`${plural(
                { n: tool.count },
                {
                  one: part`${{ tool: tool.name }}: ${{ count: format.exact(tool.count) }} call`,
                  other: part`${{ tool: tool.name }}: ${{ count: format.exact(tool.count) }} calls`,
                },
              )}`,
            }))}
          />
        ) : null}
      </div>
      {other ? (
        <p className="text-xs text-muted-foreground">
          {gt`Providers also reported ${{ input: format.tokens(other.inputTokens) ?? "" }} input and ${{ output: format.tokens(other.outputTokens) ?? "" }} output they could not split by agent, such as compaction. They are not in the totals above.`}
        </p>
      ) : null}
    </div>
  );
}

function TurnsView({
  report,
  filter,
  metric,
  cacheMisses,
  order,
  onOrder,
  loadingMore,
  onLoadMore,
}: {
  readonly report: ThreadUsageReport;
  readonly filter: ThreadUsageFilter;
  readonly metric: ThreadUsageMetric;
  readonly cacheMisses: ReadonlyMap<ProviderTurnId, TurnCacheMiss>;
  readonly order: TurnsOrder;
  readonly onOrder: (order: TurnsOrder) => void;
  readonly loadingMore: boolean;
  readonly onLoadMore: () => void;
}) {
  const gt = useGT();
  const format = useUsageFormat();
  const [shown, setShown] = useState(TURN_STEP);
  const matching = report.turns.filter(turnMatcher(report, filter));
  const misses = summarizeCacheMisses(matching, cacheMisses).count;
  const sorted =
    order === "largest"
      ? rankTurns(matching, metric)
      : order === "misses"
        ? rankTurnsByCacheMiss(matching, cacheMisses)
        : matching;
  const visible = sorted.slice(0, shown);
  const total = filteredTotals(report, filter).turnCount;
  const nodes = new Map(report.nodes.map((node) => [node.threadId, node]));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="px-2 text-xs text-muted-foreground tabular-nums">
          {gt`${plural(
            { n: total },
            {
              one: part`${{ shown: format.count(visible.length) }} of ${{ total: format.count(total) }} turn`,
              other: part`${{ shown: format.count(visible.length) }} of ${{ total: format.count(total) }} turns`,
            },
          )}`}
        </span>
        <div className="max-w-full overflow-x-auto">
          <ToggleGroup
            variant="segmented"
            aria-label={gt`Turn order`}
            value={[order]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "time" || value === "largest" || value === "misses") onOrder(value);
            }}
          >
            <Toggle value="time">
              <ListOrderedIcon aria-hidden className="hidden size-3.5 sm:block" />
              {gt({ context: "sort turns by time" })`In order`}
            </Toggle>
            <Toggle value="largest">
              <ArrowDownWideNarrowIcon aria-hidden className="hidden size-3.5 sm:block" />
              {gt`Largest first`}
            </Toggle>
            <Toggle value="misses">
              <TriangleAlertIcon aria-hidden className="hidden size-3.5 sm:block" />
              {gt`Cache misses`}
              {misses > 0 ? (
                <Badge size="sm" variant="warning">
                  {format.count(misses)}
                </Badge>
              ) : null}
            </Toggle>
          </ToggleGroup>
        </div>
      </div>
      <TurnsTable turns={visible} nodes={nodes} cacheMisses={cacheMisses} />
      <div className="flex justify-center gap-2">
        {visible.length < sorted.length ? (
          <Button variant="outline" size="sm" onClick={() => setShown(shown + TURN_STEP)}>
            {gt`Show more`}
          </Button>
        ) : report.nextTurnOffset !== null ? (
          <Button variant="outline" size="sm" disabled={loadingMore} onClick={onLoadMore}>
            {loadingMore ? <Spinner /> : null}
            {gt`Load later turns`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
