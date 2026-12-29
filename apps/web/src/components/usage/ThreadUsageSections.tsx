import type { ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ThreadUsageNode, ThreadUsageTotals, ThreadUsageTurn } from "@t3tools/contracts/usage";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { part, plural, useGT, useLocale, useMessages } from "gt-react";
import {
  CircleDashedIcon,
  GitForkIcon,
  type LucideIcon,
  MessageSquareIcon,
  ScanSearchIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { usePrimarySettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import {
  type AgentRow,
  cacheHitRate,
  metricValue,
  type ThreadUsageMetric,
  type ThreadUsageRole,
  totalTokens,
  type TurnCacheMiss,
  turnDurationMs,
} from "./threadUsage.logic";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const ROLE_ICONS: Record<ThreadUsageRole, LucideIcon> = {
  main: MessageSquareIcon,
  delegate: UsersIcon,
  subagent: GitForkIcon,
  audit: ShieldCheckIcon,
  review: ScanSearchIcon,
  other: CircleDashedIcon,
};

export function useRoleLabel() {
  const gt = useGT();
  return (role: ThreadUsageRole) => {
    switch (role) {
      case "main":
        return gt`Main thread`;
      case "delegate":
        return gt({ context: "an agent the thread handed work to" })`Delegate`;
      case "subagent":
        return gt`Subagent`;
      case "audit":
        return gt({ context: "a project audit reviewer" })`Audit`;
      case "review":
        return gt({ context: "a cross-review reviewer" })`Review`;
      case "other":
        return gt({ context: "an agent of another kind" })`Other`;
    }
  };
}

export function useAgentName() {
  const gt = useGT();
  return (node: ThreadUsageNode) => {
    const name = node.role === "main" ? node.title : (node.label ?? node.title);
    return name.trim() || gt`Untitled thread`;
  };
}

/** Item types read as plain words, and MCP tools drop their server prefix. */
export function useToolLabel() {
  const gt = useGT();
  return (name: string) => {
    switch (name) {
      case "command_execution":
        return gt({ context: "tool that runs shell commands" })`Shell`;
      case "file_change":
        return gt`File edit`;
      case "file_search":
        return gt`File search`;
      case "web_search":
        return gt`Web search`;
      default:
        return /^mcp__.+?__(.+)$/.exec(name)?.[1] ?? name;
    }
  };
}

export function useUsageFormat() {
  const locale = useLocale();
  return {
    tokens: (value: number | null | undefined) =>
      value === null || value === undefined ? null : formatTokens(value, locale),
    usd: (value: number | null) => (value === null ? null : formatUsd(value, locale)),
    percent: (share: number) => formatPercent(share, undefined, locale),
    count: (value: number) => formatCount(value, locale),
    exact: (value: number) => value.toLocaleString(locale),
  };
}

export function providerColor(driver: ProviderDriverKind | null) {
  return (
    Object.values(PROVIDER_PRESENTATION).find((entry) => entry.driverKind === driver)?.color ??
    "var(--muted-foreground)"
  );
}

export function RoleIcon({ role, className }: { role: ThreadUsageRole; className?: string }) {
  const Icon = ROLE_ICONS[role];
  return <Icon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}

function DriverIcon({ driver }: { driver: ProviderDriverKind | null }) {
  if (driver === null) return null;
  return (
    <ProviderInstanceIcon
      driverKind={driver}
      displayName={PROVIDER_DISPLAY_NAMES[driver] ?? driver}
      iconClassName="size-3.5"
    />
  );
}

/** A span with a hover hint; without a label it is a plain span. */
function Hint({
  label,
  className,
  children,
}: {
  readonly label: string | undefined;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  if (label === undefined) return <span className={className}>{children}</span>;
  return (
    <SharedTooltipTrigger label={label} render={<span className={className} />}>
      {children}
    </SharedTooltipTrigger>
  );
}

/** Unknown usage reads as a dash with its reason, never as zero. */
export function Unreported({ label }: { label?: string }) {
  const gt = useGT();
  const text = label ?? gt`Not reported`;
  return (
    <Hint label={text} className="text-muted-foreground/70">
      <span aria-hidden>–</span>
      <span className="sr-only">{text}</span>
    </Hint>
  );
}

export interface Stat {
  readonly label: string;
  readonly value: ReactNode;
  readonly detail: string;
}

export function StatTiles({ stats }: { stats: readonly Stat[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-5">
      {stats.map((stat) => (
        <div key={stat.label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-xs text-muted-foreground">{stat.label}</dt>
          <dd className="text-2xl font-semibold text-foreground tabular-nums">{stat.value}</dd>
          <dd className="text-xs text-pretty text-muted-foreground">{stat.detail}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface BarRow {
  readonly key: string;
  readonly label: ReactNode;
  readonly value: number | null;
  readonly display: ReactNode;
  readonly detail?: ReactNode;
  readonly tooltip: ReactNode;
  readonly color?: string;
  readonly selected?: boolean;
  readonly onSelect?: () => void;
}

/** Ranked horizontal bars; the longest bar spans the track. Rows with a handler toggle a filter. */
export function RankedBars({
  title,
  aside,
  rows,
  footer,
}: {
  readonly title: string;
  readonly aside?: ReactNode;
  readonly rows: readonly BarRow[];
  readonly footer?: ReactNode;
}) {
  const max = Math.max(0, ...rows.map((row) => row.value ?? 0));
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3 px-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {aside}
      </div>
      <ul className="flex flex-col">
        {rows.map((row) => {
          const fill = max > 0 && row.value !== null ? (row.value / max) * 100 : 0;
          const content = (
            <>
              <span className="flex min-w-0 items-center gap-1.5 text-foreground">{row.label}</span>
              <span aria-hidden className="relative h-1.5 rounded-full bg-muted">
                {fill > 0 ? (
                  <span
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `max(${fill}%, 4px)`,
                      backgroundColor: row.color ?? "var(--foreground)",
                      opacity: row.color ? 1 : 0.7,
                    }}
                  />
                ) : null}
              </span>
              <span className="flex items-baseline justify-end gap-2 whitespace-nowrap tabular-nums">
                {row.detail ? <span className="text-muted-foreground">{row.detail}</span> : null}
                <span className="min-w-12 text-end font-medium text-foreground">{row.display}</span>
              </span>
            </>
          );
          const className = cn(
            "grid h-8 w-full grid-cols-[minmax(0,11rem)_minmax(2.5rem,1fr)_auto] items-center gap-3 rounded-lg px-2 text-start text-xs",
            row.onSelect &&
              "cursor-pointer outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            row.selected && "bg-accent",
          );
          return (
            <li key={row.key}>
              <SharedTooltipTrigger
                side="top"
                label={row.tooltip}
                render={
                  row.onSelect ? (
                    <button
                      type="button"
                      aria-pressed={row.selected ?? false}
                      className={className}
                      onClick={row.onSelect}
                    />
                  ) : (
                    <div className={className} />
                  )
                }
              >
                {content}
              </SharedTooltipTrigger>
            </li>
          );
        })}
      </ul>
      {footer}
    </section>
  );
}

/** One figure per kind of token, for tooltips. */
export function TotalsTooltip({
  title,
  totals,
}: {
  readonly title: ReactNode;
  readonly totals: ThreadUsageTotals;
}) {
  const gt = useGT();
  const format = useUsageFormat();
  const tokens = totalTokens(totals);
  const hitRate = cacheHitRate(totals);
  const lines = [
    tokens === null ? gt`Tokens: not reported` : gt`Tokens: ${{ tokens: format.exact(tokens) }}`,
    hitRate === null
      ? gt`Cache hit: not reported`
      : gt`Cache hit: ${{ rate: format.percent(hitRate) }}`,
    totals.cachedInputTokens
      ? gt`Cache read: ${{ tokens: format.exact(totals.cachedInputTokens) }}`
      : null,
    totals.reasoningTokens
      ? gt`Reasoning: ${{ tokens: format.exact(totals.reasoningTokens) }}`
      : null,
    totals.costUsd === null
      ? gt`Cost: unpriced`
      : gt`Cost: ${{ cost: format.usd(totals.costUsd) ?? "" }}`,
    gt`Turns: ${{ turns: format.count(totals.turnCount) }}`,
    totals.missingUsageTurns > 0
      ? gt`Without usage: ${{ turns: format.count(totals.missingUsageTurns) }}`
      : null,
  ].filter((line) => line !== null);
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-foreground">{title}</span>
      {lines.map((line) => (
        <span key={line} className="text-muted-foreground">
          {line}
        </span>
      ))}
    </div>
  );
}

export function AgentsTable({
  rows,
  metric,
  selected,
  onSelect,
}: {
  readonly rows: readonly AgentRow[];
  readonly metric: ThreadUsageMetric;
  readonly selected: ThreadId | null;
  readonly onSelect: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const roleLabel = useRoleLabel();
  const agentName = useAgentName();
  const format = useUsageFormat();
  const total = rows.reduce((sum, row) => sum + (metricValue(row.totals, metric) ?? 0), 0);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{gt({ context: "column of agents in a thread" })`Agent`}</TableHead>
          <TableHead>{gt({ context: "column of agent roles" })`Role`}</TableHead>
          <TableHead>
            <div className="text-end">{gt`Turns`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Tokens`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Cache hit`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Cost`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt({ context: "share of the thread total" })`Share`}</div>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ node, depth, totals }) => {
          const value = metricValue(totals, metric);
          const share = total > 0 && value !== null ? value / total : null;
          const tokens = format.tokens(totalTokens(totals));
          const hitRate = cacheHitRate(totals);
          const cost = format.usd(totals.costUsd);
          return (
            <TableRow
              key={node.threadId}
              data-state={selected === node.threadId ? "selected" : undefined}
            >
              <TableCell>
                <button
                  type="button"
                  aria-pressed={selected === node.threadId}
                  className="flex max-w-96 min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  style={{ paddingInlineStart: `${depth * 1.25}rem` }}
                  onClick={() => onSelect(node.threadId)}
                >
                  {depth > 0 ? (
                    <span aria-hidden className="text-muted-foreground/60">
                      └
                    </span>
                  ) : null}
                  <DriverIcon driver={node.driver} />
                  <span className="max-w-56 flex-none truncate font-medium text-foreground">
                    {agentName(node)}
                  </span>
                  {node.models.length > 0 ? (
                    <span className="truncate text-muted-foreground">{node.models.join(", ")}</span>
                  ) : null}
                </button>
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <RoleIcon role={node.role} />
                  {roleLabel(node.role)}
                </span>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">{format.count(totals.turnCount)}</div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">{tokens ?? <Unreported />}</div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">
                  {hitRate === null ? <Unreported /> : format.percent(hitRate)}
                </div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">
                  {cost ?? <Unreported label={gt`Unpriced`} />}
                </div>
              </TableCell>
              <TableCell>
                <div className="flex items-center justify-end gap-2">
                  <span aria-hidden className="relative h-1.5 w-16 rounded-full bg-muted">
                    {share !== null && share > 0 ? (
                      <span
                        className="absolute inset-y-0 left-0 rounded-full bg-foreground/70"
                        style={{ width: `max(${share * 100}%, 3px)` }}
                      />
                    ) : null}
                  </span>
                  <span className="w-12 text-end text-muted-foreground tabular-nums">
                    {share === null ? <Unreported /> : format.percent(share)}
                  </span>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function ToolSummary({ tools }: { tools: ThreadUsageTurn["toolCalls"] }) {
  const gt = useGT();
  const format = useUsageFormat();
  const toolLabel = useToolLabel();
  if (tools.length === 0) return <span className="text-muted-foreground/70">–</span>;
  const sorted = tools.toSorted((left, right) => right.count - left.count);
  const shown = sorted.slice(0, 2);
  const rest = sorted.length - shown.length;
  return (
    <SharedTooltipTrigger
      side="left"
      label={
        <div className="flex flex-col gap-0.5">
          {sorted.map((tool) => (
            <span key={tool.name}>
              <span className="text-foreground">{toolLabel(tool.name)}</span>{" "}
              <span className="text-muted-foreground">× {format.count(tool.count)}</span>
            </span>
          ))}
        </div>
      }
      render={<span className="flex max-w-48 min-w-0 items-center gap-1" />}
    >
      <span className="truncate">
        {shown.map((tool) => `${toolLabel(tool.name)} ×${format.count(tool.count)}`).join(", ")}
      </span>
      {rest > 0 ? <span className="shrink-0 text-muted-foreground">{gt`+${{ rest }}`}</span> : null}
    </SharedTooltipTrigger>
  );
}

export function TurnsTable({
  turns,
  nodes,
  cacheMisses,
}: {
  readonly turns: readonly ThreadUsageTurn[];
  readonly nodes: ReadonlyMap<ThreadId, ThreadUsageNode>;
  readonly cacheMisses: ReadonlyMap<ProviderTurnId, TurnCacheMiss>;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useUsageFormat();
  const agentName = useAgentName();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const cell = (value: number | undefined) => format.tokens(value) ?? <Unreported />;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{gt({ context: "column of when a turn started" })`Started`}</TableHead>
          <TableHead>{gt({ context: "column of agents in a thread" })`Agent`}</TableHead>
          <TableHead>{gt`Model`}</TableHead>
          <TableHead>
            <div className="text-end">{gt({ context: "input tokens" })`Input`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Cache read`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Cache hit`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Output`}</div>
          </TableHead>
          <TableHead>
            <div className="text-end">{gt`Cost`}</div>
          </TableHead>
          <TableHead>{gt`Tools`}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {turns.map((turn) => {
          const node = nodes.get(turn.threadId);
          const duration = turnDurationMs(turn);
          const hitRate = cacheHitRate(turn);
          const miss = cacheMisses.get(turn.providerTurnId);
          const cost = format.usd(turn.costUsd);
          return (
            <TableRow key={turn.providerTurnId}>
              <TableCell>
                <span className="flex items-center gap-1.5">
                  <Hint
                    className="tabular-nums"
                    label={
                      duration === null
                        ? undefined
                        : gt`Took ${{ duration: formatDuration(duration, m) }}`
                    }
                  >
                    {turn.startedAt === null
                      ? gt`Not started`
                      : formatDateTimeTimestamp(turn.startedAt, timestampFormat)}
                  </Hint>
                  {turn.usageStatus === "partial" ? (
                    <Badge size="sm" variant="outline">
                      {gt({ context: "usage was only partly reported" })`Partial`}
                    </Badge>
                  ) : null}
                </span>
              </TableCell>
              <TableCell>
                {node ? (
                  <span className="flex max-w-44 min-w-0 items-center gap-1.5">
                    <RoleIcon role={node.role} />
                    <span className="truncate">{agentName(node)}</span>
                  </span>
                ) : null}
              </TableCell>
              <TableCell>
                <Hint
                  className="flex max-w-44 min-w-0 items-center gap-1.5"
                  label={
                    turn.modelSource === "requested"
                      ? gt`The requested model. The provider did not report which one ran.`
                      : undefined
                  }
                >
                  <DriverIcon driver={turn.driver} />
                  <span
                    className={cn(
                      "truncate",
                      turn.modelSource !== "reported" && "text-muted-foreground",
                    )}
                  >
                    {turn.model ?? gt`Unknown model`}
                  </span>
                </Hint>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">{cell(turn.inputTokens)}</div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">{cell(turn.cachedInputTokens)}</div>
              </TableCell>
              <TableCell>
                <div className="flex items-center justify-end gap-1.5 tabular-nums">
                  {miss !== undefined ? (
                    <Hint
                      className="inline-flex items-center gap-1.5"
                      label={gt`${plural(
                        { n: miss.uncachedTokens },
                        {
                          one: part`Cache missed: ${{ tokens: format.tokens(miss.uncachedTokens) ?? "" }} token read at full price`,
                          other: part`Cache missed: ${{ tokens: format.tokens(miss.uncachedTokens) ?? "" }} tokens read at full price`,
                        },
                      )}`}
                    >
                      <Badge size="sm" variant="warning">
                        <TriangleAlertIcon aria-hidden />
                        {gt`Cache miss`}
                      </Badge>
                      <span>{format.percent(miss.hitRate)}</span>
                    </Hint>
                  ) : hitRate === null ? (
                    <Unreported />
                  ) : (
                    format.percent(hitRate)
                  )}
                </div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">
                  <Hint
                    label={
                      turn.reasoningTokens
                        ? gt`Reasoning: ${{ tokens: format.exact(turn.reasoningTokens) }}`
                        : undefined
                    }
                  >
                    {cell(turn.outputTokens)}
                  </Hint>
                </div>
              </TableCell>
              <TableCell>
                <div className="text-end tabular-nums">
                  {cost ?? <Unreported label={gt`Unpriced`} />}
                </div>
              </TableCell>
              <TableCell>
                <ToolSummary tools={turn.toolCalls} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
