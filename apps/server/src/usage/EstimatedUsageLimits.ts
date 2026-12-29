import type {
  EstimatedUsageLimitActivePreset,
  EstimatedUsageLimitResetMode,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { EstimatedUsageLimitOverride } from "@t3tools/contracts/settings";
import { clampPercent } from "@t3tools/provider-core/server/usageLimits";
import {
  ANTIGRAVITY_TEAM_PREMIUM_INFER_THRESHOLD_USD,
  ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
  ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
} from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "./UsageService.ts";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const ESTIMATE_HISTORY_LOOKBACK_MS = 35 * 24 * 60 * 60 * 1000;
const WEEKLY_WINDOW_MINUTES = 7 * 24 * 60;
const DEFAULT_RESET_MODE: EstimatedUsageLimitResetMode = "rolling-7d";

const PACIFIC_TIME_ZONE = "America/Los_Angeles";
const pacificPartsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface EstimatedUsageRecord {
  readonly timestampMs: number;
  readonly costUsd: number;
  readonly priced: boolean;
  readonly totalTokens: number;
}

export interface EstimatedUsageWindowMetrics {
  readonly spentUsd: number;
  readonly recent5hUsd: number;
  readonly resetsAt: string | undefined;
  readonly windowRecords: number;
  readonly unpricedRecords: number;
  readonly windowTokens: number;
  readonly peak7dSpendUsd: number;
}

export interface WeeklySundayPtWindowMetrics extends EstimatedUsageWindowMetrics {
  readonly windowStartMs: number;
  readonly resetsAtMs: number;
  readonly resetsAt: string;
}

export interface ResolvedEstimatedBudget {
  readonly preset: EstimatedUsageLimitActivePreset;
  readonly inferred: boolean;
  readonly weeklyBudgetUsd: number;
  readonly resetMode: EstimatedUsageLimitResetMode;
}

export interface EnrichUsageLimitsOptions {
  readonly fresh?: boolean;
}

export class EstimatedUsageLimits extends Context.Service<
  EstimatedUsageLimits,
  {
    readonly enrichProvider: (
      provider: ServerProvider,
      options?: EnrichUsageLimitsOptions,
    ) => Effect.Effect<ServerProvider>;
    readonly enrichProviders: (
      providers: ReadonlyArray<ServerProvider>,
      options?: EnrichUsageLimitsOptions,
    ) => Effect.Effect<ReadonlyArray<ServerProvider>>;
  }
>()("t3/usage/EstimatedUsageLimits") {}

function safeCost(record: EstimatedUsageRecord): number {
  return record.priced && Number.isFinite(record.costUsd) && record.costUsd > 0
    ? record.costUsd
    : 0;
}

function safeTokens(record: EstimatedUsageRecord): number {
  return Number.isFinite(record.totalTokens) && record.totalTokens > 0
    ? Math.trunc(record.totalTokens)
    : 0;
}

function validSortedRecords(
  records: ReadonlyArray<EstimatedUsageRecord>,
  nowMs: number,
): ReadonlyArray<EstimatedUsageRecord> {
  return records
    .filter((record) => Number.isFinite(record.timestampMs) && record.timestampMs <= nowMs)
    .toSorted((left, right) => left.timestampMs - right.timestampMs);
}

function sumRecent5hUsd(sorted: ReadonlyArray<EstimatedUsageRecord>, nowMs: number): number {
  const cutoff = nowMs - FIVE_HOURS_MS;
  let total = 0;
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const record = sorted[index]!;
    if (record.timestampMs < cutoff) break;
    total += safeCost(record);
  }
  return total;
}

interface PacificParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function getPacificParts(epochMs: number): PacificParts {
  let year = 0;
  let month = 1;
  let day = 1;
  let weekday = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of pacificPartsFormatter.formatToParts(epochMs)) {
    switch (part.type) {
      case "year":
        year = Number.parseInt(part.value, 10);
        break;
      case "month":
        month = Number.parseInt(part.value, 10);
        break;
      case "day":
        day = Number.parseInt(part.value, 10);
        break;
      case "weekday":
        weekday = WEEKDAY_INDEX[part.value] ?? 0;
        break;
      case "hour":
        hour = Number.parseInt(part.value, 10) % 24;
        break;
      case "minute":
        minute = Number.parseInt(part.value, 10);
        break;
      case "second":
        second = Number.parseInt(part.value, 10);
        break;
    }
  }
  return { year, month, day, weekday, hour, minute, second };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function utcEpochFromParts(parts: {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour?: number;
  readonly minute?: number;
  readonly second?: number;
}): number {
  const year = String(parts.year).padStart(4, "0");
  const iso = `${year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour ?? 0)}:${pad2(parts.minute ?? 0)}:${pad2(parts.second ?? 0)}.000Z`;
  return DateTime.toEpochMillis(DateTime.makeUnsafe(iso));
}

function pacificMidnightToUtcMs(year: number, month: number, day: number): number {
  const targetWallUtc = utcEpochFromParts({ year, month, day });
  // 00:00 PT is never ambiguous or skipped on US DST transitions (which occur at 02:00).
  let guess = targetWallUtc + 8 * 60 * 60 * 1000;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const rendered = getPacificParts(guess);
    const renderedWallUtc = utcEpochFromParts(rendered);
    const delta = targetWallUtc - renderedWallUtc;
    if (delta === 0) return guess;
    guess += delta;
  }
  return guess;
}

function pacificSundayRange(epochMs: number): {
  readonly windowStartMs: number;
  readonly resetsAtMs: number;
} {
  const parts = getPacificParts(epochMs);
  const currentDayUtc = DateTime.makeUnsafe(
    `${String(parts.year).padStart(4, "0")}-${pad2(parts.month)}-${pad2(parts.day)}T00:00:00.000Z`,
  );
  const sundayUtc = DateTime.subtract(currentDayUtc, { days: parts.weekday });
  const nextSundayUtc = DateTime.add(sundayUtc, { days: 7 });
  const sundayParts = DateTime.toPartsUtc(sundayUtc);
  const nextSundayParts = DateTime.toPartsUtc(nextSundayUtc);
  return {
    windowStartMs: pacificMidnightToUtcMs(sundayParts.year, sundayParts.month, sundayParts.day),
    resetsAtMs: pacificMidnightToUtcMs(
      nextSundayParts.year,
      nextSundayParts.month,
      nextSundayParts.day,
    ),
  };
}

export function computeRolling7dWindow(
  records: ReadonlyArray<EstimatedUsageRecord>,
  nowMs: number,
): EstimatedUsageWindowMetrics {
  const sorted = validSortedRecords(records, nowMs);
  const recent5hUsd = sumRecent5hUsd(sorted, nowMs);
  if (sorted.length === 0) {
    return {
      spentUsd: 0,
      recent5hUsd: 0,
      resetsAt: undefined,
      windowRecords: 0,
      unpricedRecords: 0,
      windowTokens: 0,
      peak7dSpendUsd: 0,
    };
  }

  let cycleStart = sorted[0]!.timestampMs;
  let cycleSpent = 0;
  let cycleRecords = 0;
  let cycleUnpriced = 0;
  let cycleTokens = 0;
  let peak7dSpendUsd = 0;

  for (const record of sorted) {
    if (record.timestampMs >= cycleStart + SEVEN_DAYS_MS) {
      if (cycleSpent > peak7dSpendUsd) {
        peak7dSpendUsd = cycleSpent;
      }
      cycleStart = record.timestampMs;
      cycleSpent = 0;
      cycleRecords = 0;
      cycleUnpriced = 0;
      cycleTokens = 0;
    }
    cycleSpent += safeCost(record);
    cycleRecords += 1;
    if (!record.priced) {
      cycleUnpriced += 1;
    }
    cycleTokens += safeTokens(record);
  }
  if (cycleSpent > peak7dSpendUsd) {
    peak7dSpendUsd = cycleSpent;
  }

  if (nowMs >= cycleStart + SEVEN_DAYS_MS) {
    return {
      spentUsd: 0,
      recent5hUsd,
      resetsAt: undefined,
      windowRecords: 0,
      unpricedRecords: 0,
      windowTokens: 0,
      peak7dSpendUsd,
    };
  }

  return {
    spentUsd: cycleSpent,
    recent5hUsd,
    resetsAt: DateTime.formatIso(DateTime.makeUnsafe(cycleStart + SEVEN_DAYS_MS)),
    windowRecords: cycleRecords,
    unpricedRecords: cycleUnpriced,
    windowTokens: cycleTokens,
    peak7dSpendUsd,
  };
}

export function computeWeeklySundayPtWindow(
  records: ReadonlyArray<EstimatedUsageRecord>,
  nowMs: number,
): WeeklySundayPtWindowMetrics {
  const sorted = validSortedRecords(records, nowMs);
  const recent5hUsd = sumRecent5hUsd(sorted, nowMs);
  const { windowStartMs, resetsAtMs } = pacificSundayRange(nowMs);

  let spentUsd = 0;
  let windowRecords = 0;
  let unpricedRecords = 0;
  let windowTokens = 0;
  let peak7dSpendUsd = 0;

  if (sorted.length > 0) {
    let bucket = pacificSundayRange(sorted[0]!.timestampMs);
    let bucketSpend = 0;
    for (const record of sorted) {
      const cost = safeCost(record);
      if (record.timestampMs >= bucket.resetsAtMs) {
        if (bucketSpend > peak7dSpendUsd) {
          peak7dSpendUsd = bucketSpend;
        }
        bucket = pacificSundayRange(record.timestampMs);
        bucketSpend = 0;
      }
      bucketSpend += cost;
      if (record.timestampMs >= windowStartMs) {
        spentUsd += cost;
        windowRecords += 1;
        if (!record.priced) {
          unpricedRecords += 1;
        }
        windowTokens += safeTokens(record);
      }
    }
    if (bucketSpend > peak7dSpendUsd) {
      peak7dSpendUsd = bucketSpend;
    }
  }

  return {
    windowStartMs,
    resetsAtMs,
    spentUsd,
    recent5hUsd,
    resetsAt: DateTime.formatIso(DateTime.makeUnsafe(resetsAtMs)),
    windowRecords,
    unpricedRecords,
    windowTokens,
    peak7dSpendUsd,
  };
}

export function hasLiveUsageLimits(limits: ServerProviderUsageLimits | undefined): boolean {
  return (
    limits !== undefined &&
    limits.windows.length > 0 &&
    limits.estimate === undefined &&
    limits.unavailable === undefined
  );
}

export function unwrapEstimatedUsageLimits(
  limits: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  if (limits.estimate === undefined) {
    return limits;
  }
  const { estimate, ...rest } = limits;
  const upstreamNotice = estimate.upstreamNotice?.trim();
  return {
    ...rest,
    windows: [],
    unavailable: {
      reason: "unsupported",
      ...(upstreamNotice ? { message: upstreamNotice } : {}),
    },
  };
}

export function resolveEstimatedBudget(input: {
  readonly provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits">;
  readonly override?: EstimatedUsageLimitOverride | undefined;
  readonly peak7dSpendUsd: number;
}): ResolvedEstimatedBudget | null {
  const { provider, override, peak7dSpendUsd } = input;
  const resetMode = override?.resetMode ?? DEFAULT_RESET_MODE;

  if (override?.preset === "off") {
    return null;
  }
  if (override?.preset === "custom") {
    if (
      override.weeklyBudgetUsd === undefined ||
      !Number.isFinite(override.weeklyBudgetUsd) ||
      override.weeklyBudgetUsd <= 0
    ) {
      return null;
    }
    return {
      preset: "custom",
      inferred: false,
      weeklyBudgetUsd: override.weeklyBudgetUsd,
      resetMode,
    };
  }
  if (override?.preset === "team-premium") {
    return {
      preset: "team-premium",
      inferred: false,
      weeklyBudgetUsd: ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
      resetMode,
    };
  }
  if (override?.preset === "team-standard") {
    return {
      preset: "team-standard",
      inferred: false,
      weeklyBudgetUsd: ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
      resetMode,
    };
  }

  const workspaceManaged = provider.usageLimits?.workspaceManaged === true;
  if (!workspaceManaged && override?.preset !== "auto") {
    return null;
  }

  const label = provider.auth.label?.toLowerCase() ?? "";
  if (label.includes("premium") || label.includes("ultra")) {
    return {
      preset: "team-premium",
      inferred: false,
      weeklyBudgetUsd: ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
      resetMode,
    };
  }
  if (label.includes("standard") || label.includes("pro")) {
    return {
      preset: "team-standard",
      inferred: false,
      weeklyBudgetUsd: ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
      resetMode,
    };
  }
  if (peak7dSpendUsd > ANTIGRAVITY_TEAM_PREMIUM_INFER_THRESHOLD_USD) {
    return {
      preset: "team-premium",
      inferred: true,
      weeklyBudgetUsd: ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
      resetMode,
    };
  }
  return {
    preset: "team-standard",
    inferred: true,
    weeklyBudgetUsd: ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
    resetMode,
  };
}

export function isAuthenticatedForEstimate(
  provider: Pick<ServerProvider, "auth">,
  limits: ServerProviderUsageLimits | undefined,
): boolean {
  return (
    provider.auth.status === "authenticated" ||
    (provider.auth.status === "unknown" && limits?.workspaceManaged === true)
  );
}

export function buildEstimatedUsageLimits(input: {
  readonly provider: Pick<ServerProvider, "driver" | "auth" | "usageLimits">;
  readonly records: ReadonlyArray<EstimatedUsageRecord>;
  readonly nowMs: number;
  readonly override?: EstimatedUsageLimitOverride | undefined;
}): ServerProviderUsageLimits | undefined {
  const { provider, records, nowMs, override } = input;
  const limits = provider.usageLimits;
  if (limits === undefined) {
    return undefined;
  }
  // Live reported limits (including retained real windows) must never be replaced by an estimate.
  if (limits.windows.length > 0 && limits.estimate === undefined) {
    return limits;
  }

  const baseLimits = unwrapEstimatedUsageLimits(limits);
  if (
    baseLimits.needsUsageAccess === true ||
    !isAuthenticatedForEstimate(provider, baseLimits) ||
    baseLimits.unavailable?.reason !== "unsupported"
  ) {
    return baseLimits;
  }

  if (override?.preset === "off") {
    return baseLimits;
  }
  if (override === undefined && baseLimits.workspaceManaged !== true) {
    return baseLimits;
  }

  const resetMode = override?.resetMode ?? DEFAULT_RESET_MODE;
  const metrics =
    resetMode === "weekly-sunday-pt"
      ? computeWeeklySundayPtWindow(records, nowMs)
      : computeRolling7dWindow(records, nowMs);
  const budget = resolveEstimatedBudget({
    provider: {
      driver: provider.driver,
      auth: provider.auth,
      usageLimits: baseLimits,
    },
    override,
    peak7dSpendUsd: metrics.peak7dSpendUsd,
  });
  if (budget === null) {
    return baseLimits;
  }

  const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
  const usedPercent = clampPercent((metrics.spentUsd / budget.weeklyBudgetUsd) * 100);
  const windowId = provider.driver === "antigravity" ? "gemini-weekly" : "estimated-weekly";
  const window: ServerProviderUsageWindow = {
    id: windowId,
    kind: "weekly",
    label: "Weekly",
    usedPercent,
    ...(metrics.resetsAt !== undefined ? { resetsAt: metrics.resetsAt } : {}),
    windowDurationMins: WEEKLY_WINDOW_MINUTES,
    estimated: true,
  };
  const upstreamNotice = baseLimits.unavailable?.message?.trim();
  const { unavailable: _unavailable, ...preserved } = baseLimits;

  return {
    ...preserved,
    checkedAt: nowIso,
    windows: [window],
    ...(baseLimits.workspaceManaged === true ? { workspaceManaged: true as const } : {}),
    estimate: {
      preset: budget.preset,
      inferred: budget.inferred,
      resetMode: budget.resetMode,
      weeklyBudgetUsd: budget.weeklyBudgetUsd,
      spentUsd: metrics.spentUsd,
      recent5hUsd: metrics.recent5hUsd,
      windowRecords: metrics.windowRecords,
      unpricedRecords: metrics.unpricedRecords,
      windowTokens: metrics.windowTokens,
      ...(upstreamNotice ? { upstreamNotice } : {}),
    },
  };
}

function isEligibleForEstimate(
  provider: Pick<ServerProvider, "auth" | "usageLimits">,
  baseLimits: ServerProviderUsageLimits,
  override: EstimatedUsageLimitOverride | undefined,
): boolean {
  if (
    !isAuthenticatedForEstimate(provider, baseLimits) ||
    baseLimits.needsUsageAccess === true ||
    baseLimits.unavailable?.reason !== "unsupported"
  ) {
    return false;
  }
  if (override?.preset === "off") {
    return false;
  }
  if (override?.preset === "custom") {
    return (
      override.weeklyBudgetUsd !== undefined &&
      Number.isFinite(override.weeklyBudgetUsd) &&
      override.weeklyBudgetUsd > 0
    );
  }
  return baseLimits.workspaceManaged === true || override !== undefined;
}

const make = Effect.gen(function* () {
  const usageService = yield* UsageService.UsageService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const enrichProvider = Effect.fn("EstimatedUsageLimits.enrichProvider")(function* (
    provider: ServerProvider,
    options?: EnrichUsageLimitsOptions,
  ) {
    const limits = provider.usageLimits;
    if (limits === undefined) {
      return provider;
    }
    if (limits.windows.length > 0 && limits.estimate === undefined) {
      return provider;
    }

    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const override = settings?.usageLimitEstimates?.[provider.instanceId];
    const baseLimits = unwrapEstimatedUsageLimits(limits);

    if (!isEligibleForEstimate(provider, baseLimits, override)) {
      return baseLimits === limits ? provider : { ...provider, usageLimits: baseLimits };
    }

    const nowMs = yield* Clock.currentTimeMillis;
    const sinceMs = Math.max(0, nowMs - ESTIMATE_HISTORY_LOOKBACK_MS);
    const { records } = yield* usageService.readInstanceUsage({
      instanceId: provider.instanceId,
      driver: provider.driver,
      sinceMs,
      ...(options?.fresh === true ? { fresh: true } : {}),
    });

    const nextLimits = buildEstimatedUsageLimits({
      provider,
      records,
      nowMs,
      override,
    });
    if (nextLimits === limits) {
      return provider;
    }
    return {
      ...provider,
      ...(nextLimits === undefined ? {} : { usageLimits: nextLimits }),
    };
  });

  const enrichProviders = Effect.fn("EstimatedUsageLimits.enrichProviders")(function* (
    providers: ReadonlyArray<ServerProvider>,
    options?: EnrichUsageLimitsOptions,
  ) {
    return yield* Effect.forEach(providers, (provider) => enrichProvider(provider, options), {
      concurrency: "unbounded",
    });
  });

  return EstimatedUsageLimits.of({
    enrichProvider,
    enrichProviders,
  });
});

export const layer = Layer.effect(EstimatedUsageLimits, make);

export const layerNoop: Layer.Layer<EstimatedUsageLimits> = Layer.succeed(
  EstimatedUsageLimits,
  EstimatedUsageLimits.of({
    enrichProvider: Effect.fn("EstimatedUsageLimits.enrichProvider")((provider) =>
      Effect.succeed(provider),
    ),
    enrichProviders: Effect.fn("EstimatedUsageLimits.enrichProviders")((providers) =>
      Effect.succeed(providers),
    ),
  }),
);
