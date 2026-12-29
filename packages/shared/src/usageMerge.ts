import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  USAGE_MERGE_COMPATIBLE_SINCE,
  type CodexAccountUsage,
  type UsageBucket,
  type UsageProviderKind,
  type UsageSource,
  type UsageSourceFingerprint,
  type UsageSummary,
  type UsageTokenTotals,
} from "@t3tools/contracts/usage";

const GEMINI_4_SHORT_ALIASES: ReadonlyMap<string, string> = new Map([
  ["gemini-neon", "gemini-4-neon"],
  ["gemini-carbon", "gemini-4-carbon"],
  ["gemini-hydrogen", "gemini-4-hydrogen"],
  ["gemini-helium", "gemini-4-helium"],
  ["gemini-argon", "gemini-4-argon"],
]);

const BRACKET_VARIANT_SUFFIX = /\[[^\]]+\]$/;
const DATED_SNAPSHOT_SUFFIX = /(?:[-@]20\d{6}|-20\d{2}-\d{2}-\d{2})$/;
const ANTIGRAVITY_VARIANT_SUFFIX =
  /(?:-(?:extra-low|minimal|low|medium|xhigh|high|tiered|control|thinking|agent|orchestrator|trial|n|r))+$/i;
const GENERIC_EFFORT_SUFFIX = /(?:-(?:extra-low|minimal|low|medium|xhigh|high|thinking))+$/i;
const CURSOR_EFFORT_SUFFIX = /(?:-(?:none|minimal|low|medium|high|xhigh))+$/i;

function stripSuffixPreservingBase(value: string, pattern: RegExp): string {
  const next = value.replace(pattern, "");
  return next.length > 0 ? next : value;
}

// Claude 4+ IDs put family before version (`claude-opus-4-6`); Claude 3.x keeps version first (`claude-3-5-sonnet`).
function normalizeClaudeModelName(leaf: string): string {
  if (!/^claude-/i.test(leaf)) return leaf;
  return leaf
    .replace(/^claude-((?:[4-9]|\d{2,})(?:\.\d+)?)-(sonnet|opus|haiku|fable)/i, "claude-$2-$1")
    .replace(/^(claude-(?:sonnet|opus|haiku|fable)-\d+)\.(\d+)/i, "$1-$2");
}

function stripSafeMaxSuffix(value: string): string {
  if (/(?:^|-)codex-max$/i.test(value) || /^qwen.*-max$/i.test(value)) return value;
  return stripSuffixPreservingBase(value, /-max$/i);
}

function stripSafeFastSuffix(value: string): string {
  if (/^grok-/i.test(value)) return value;
  return stripSuffixPreservingBase(value, /-fast$/i);
}

/**
 * Collapses effort, thinking, context-window, snapshot-date, and routing variants
 * of one model into a canonical display/group name while preserving distinct models.
 */
export function usageModelGroup(
  provider: UsageProviderKind | ProviderDriverKind | string | null | undefined,
  model: string,
): string {
  const trimmed = model.trim();
  if (trimmed.length === 0) return trimmed;

  const slash = trimmed.lastIndexOf("/");
  const prefix = slash === -1 ? "" : trimmed.slice(0, slash + 1);
  let leaf = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  if (leaf.length === 0) return trimmed;

  leaf = stripSuffixPreservingBase(leaf, BRACKET_VARIANT_SUFFIX);

  if (provider === "antigravity") {
    const lower = leaf.toLowerCase();
    if (/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(lower)) {
      return `${prefix}gemini-3.5-flash`;
    }
    if (lower === "gemini-3.7-flash-safety-le") {
      return `${prefix}gemini-3.7-flash`;
    }
    if (lower === "gemini-pro-agent") {
      return `${prefix}gemini-3.1-pro-preview`;
    }
    if (lower === "gemini-pro-orchestrator-neon") {
      return `${prefix}gemini-4-neon`;
    }
    if (lower === "gemini-pro-orchestrator-helium") {
      return `${prefix}gemini-4-helium`;
    }
    if (lower === "gemini-pro-orchestrator-hydrogen") {
      return `${prefix}gemini-4-hydrogen`;
    }
    if (lower === "gemini-pro-orchestrator-argon" || lower === "gemini-pro-orchestrator-g1-pro") {
      return `${prefix}gemini-4-argon`;
    }
    if (lower === "gemini-pro-orchestrator" || lower === "gemini-pro-orchestrator-carbon") {
      return `${prefix}gemini-4-carbon`;
    }
    let next = leaf;
    for (;;) {
      let updated = stripSuffixPreservingBase(next, ANTIGRAVITY_VARIANT_SUFFIX);
      if (/^gemini-/i.test(updated) && /-h$/i.test(updated)) {
        updated = stripSuffixPreservingBase(updated, /-h$/i);
      }
      updated = stripSafeMaxSuffix(updated);
      updated = stripSafeFastSuffix(updated);
      updated = stripSuffixPreservingBase(updated, DATED_SNAPSHOT_SUFFIX);
      if (updated === next) break;
      next = updated;
    }
    const lowerNext = next.toLowerCase();
    const mapped =
      lowerNext === "gemini-3-flash"
        ? "gemini-3-flash-preview"
        : lowerNext === "gemini-3.1-pro"
          ? "gemini-3.1-pro-preview"
          : lowerNext === "gemini-3-pro"
            ? "gemini-3-pro-preview"
            : (GEMINI_4_SHORT_ALIASES.get(lowerNext) ?? normalizeClaudeModelName(next));
    return `${prefix}${mapped}`;
  }

  if (provider === "cursor") {
    let next = stripSuffixPreservingBase(leaf, /^cursor-/i);
    for (;;) {
      let updated = stripSafeFastSuffix(next);
      updated = stripSuffixPreservingBase(updated, CURSOR_EFFORT_SUFFIX);
      updated = stripSafeMaxSuffix(updated);
      updated = stripSuffixPreservingBase(updated, /-thinking$/i);
      updated = stripSuffixPreservingBase(updated, DATED_SNAPSHOT_SUFFIX);
      if (updated === next) break;
      next = updated;
    }
    return `${prefix}${normalizeClaudeModelName(next)}`;
  }

  let next = leaf;
  for (;;) {
    let updated = stripSuffixPreservingBase(next, GENERIC_EFFORT_SUFFIX);
    if (/^gemini-/i.test(updated)) {
      updated = stripSuffixPreservingBase(updated, /-(?:tiered|h)$/i);
    }
    updated = stripSuffixPreservingBase(updated, DATED_SNAPSHOT_SUFFIX);
    if (updated === next) break;
    next = updated;
  }
  const lowerNext = next.toLowerCase();
  const mapped = GEMINI_4_SHORT_ALIASES.get(lowerNext) ?? normalizeClaudeModelName(next);
  return `${prefix}${mapped}`;
}

export interface EnvironmentUsage {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly summary: UsageSummary;
}

export interface ProviderTotals {
  readonly provider: UsageProviderKind;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly tokens: UsageTokenTotals;
  readonly records: number;
  readonly sessions: number;
  readonly costShare: number;
  readonly tokenShare: number;
}

export interface EnvironmentTotals {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly tokens: UsageTokenTotals;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly unpricedTokens: number;
  readonly sessions: number;
  readonly costShare: number;
  readonly tokenShare: number;
  readonly byProvider: ReadonlyMap<UsageProviderKind, { costUsd: number; totalTokens: number }>;
}

export type CacheHitRateInput =
  | {
      readonly inputTokens?: number | undefined;
      readonly cachedInputTokens?: number | undefined;
      readonly cacheCreationTokens?: number | undefined;
      readonly cacheReportedInputTokens?: number | undefined;
      readonly uncachedInputTokens?: never;
    }
  | {
      readonly uncachedInputTokens?: number | undefined;
      readonly cachedInputTokens?: number | undefined;
      readonly cacheCreationTokens?: number | undefined;
      readonly inputTokens?: never;
      readonly cacheReportedInputTokens?: never;
    };

/** Share of total input read from cache for folded (thread) or split (bucket) token totals. */
export function cacheHitRate(counts: CacheHitRateInput): number | null {
  const cached = counts.cachedInputTokens;
  if (cached === undefined || !Number.isFinite(cached) || cached < 0) return null;
  let input: number | undefined;
  if (counts.uncachedInputTokens !== undefined) {
    const writes = counts.cacheCreationTokens ?? 0;
    if (
      !Number.isFinite(counts.uncachedInputTokens) ||
      counts.uncachedInputTokens < 0 ||
      !Number.isFinite(writes) ||
      writes < 0
    ) {
      return null;
    }
    // Usage logs record a cache counter they never saw as 0, so no cache traffic at all reads as unreported.
    if (cached === 0 && writes === 0) return null;
    input = counts.uncachedInputTokens + cached + writes;
  } else {
    input = counts.cacheReportedInputTokens ?? counts.inputTokens;
  }
  if (input === undefined || !Number.isFinite(input) || input <= 0) return null;
  return Math.min(1, Math.max(0, cached / input));
}

export interface ModelVariantTotals {
  readonly model: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly tokens: UsageTokenTotals;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly unpricedTokens: number;
  readonly costShare: number;
  readonly tokenShare: number;
}

export interface ModelTotals {
  readonly model: string;
  readonly provider: UsageProviderKind;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly tokens: UsageTokenTotals;
  readonly records: number;
  readonly unpricedRecords: number;
  readonly unpricedTokens: number;
  readonly costShare: number;
  readonly tokenShare: number;
  readonly variants: readonly ModelVariantTotals[];
}

/** When every record lacks rates, costUsd is unknown and must not be displayed as a dollar figure. */
export function isModelCostUnknown(
  model: Pick<ModelTotals, "records" | "unpricedRecords">,
): boolean {
  return model.records > 0 && model.unpricedRecords >= model.records;
}

export function splitOutputTokens({ outputTokens, reasoningTokens }: UsageTokenTotals) {
  const thinking = Math.min(outputTokens, reasoningTokens);
  return { thinking, otherOutput: outputTokens - thinking };
}

export interface DailyTotals {
  readonly day: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly byProvider: ReadonlyMap<UsageProviderKind, { costUsd: number; totalTokens: number }>;
}

export interface HourlyTotals {
  readonly day: string;
  readonly hourStart: string;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly byProvider: ReadonlyMap<UsageProviderKind, { costUsd: number; totalTokens: number }>;
}

export interface CostQuality {
  readonly providerReportedShare: number;
  readonly modelPricedShare: number;
  readonly unpricedShare: number;
  readonly cacheSavingsUsd: number;
  readonly cacheSavingsStatus: "complete" | "partial" | "unavailable";
}

export class CacheSavings {
  #hasRecords = false;
  #hasPriced = false;
  #hasUnknown = false;
  amount = 0;

  add(bucket: UsageBucket): void {
    this.#hasRecords ||= bucket.records > 0;
    const cached = bucket.totals.cachedInputTokens;
    if (cached === 0) return;
    this.amount += bucket.cacheSavingsUsd;
    const priced = bucket.pricedCachedInputTokens;
    if (priced !== undefined) {
      this.#hasPriced ||= priced > 0;
      this.#hasUnknown ||= priced < cached;
      return;
    }
    // Older summaries only price savings for records split by category, so any unsplit cost is unknown.
    const category = bucket.categoryCostUsd;
    const known =
      bucket.unpricedRecords === 0 &&
      (category === undefined
        ? bucket.costSource === "modelPriced"
        : bucket.costUsd -
            (category.input + category.cacheRead + category.cacheWrite + category.output) <
          1e-5);
    this.#hasPriced ||= known || bucket.cacheSavingsUsd !== 0;
    this.#hasUnknown ||= !known;
  }

  get status(): CostQuality["cacheSavingsStatus"] {
    if (!this.#hasRecords) return "unavailable";
    if (!this.#hasUnknown) return "complete";
    return this.#hasPriced ? "partial" : "unavailable";
  }
}

export interface CategoryCost {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  readonly unsplit: number;
}

export interface SpeedCost {
  readonly standard: number;
  readonly fast: number;
  readonly ultrafast: number;
  readonly premium: number;
}

export interface UsageContractMismatch {
  readonly environmentId: EnvironmentId;
  readonly direction: "serverBehind" | "clientBehind";
  readonly contractVersion: number;
}

export interface MergedUsage {
  readonly costUsd: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly records: number;
  readonly sessions: number;
  readonly providers: readonly ProviderTotals[];
  readonly environments: readonly EnvironmentTotals[];
  readonly codexAccounts: readonly CodexAccountTotals[];
  readonly models: readonly ModelTotals[];
  readonly daily: readonly DailyTotals[];
  readonly hourly: readonly HourlyTotals[];
  readonly costQuality: CostQuality;
  readonly categoryCost: CategoryCost;
  readonly speedCost: SpeedCost;
  readonly duplicateSources: readonly string[];
  readonly contributingEnvironments: readonly EnvironmentId[];
  readonly contractMismatches: readonly UsageContractMismatch[];
}

interface CodexAccountTotals extends CodexAccountUsage {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}

// volumeId distinguishes machines sharing a hostname and home path.
function fingerprintKey(fingerprint: UsageSourceFingerprint): string {
  return [
    fingerprint.hostId,
    fingerprint.provider,
    fingerprint.resolvedHomePath,
    fingerprint.volumeId,
  ].join(" ");
}

// Sources are one directory when either their legacy key or their physicalSourceId matches.
// physicalSourceId joins a directory read natively by Windows and through a WSL mount (path
// and dev:ino both differ); the legacy key still joins installs whose host scopes differ.
export function sourceIdentity(
  fingerprints: Iterable<UsageSourceFingerprint>,
): (fingerprint: UsageSourceFingerprint) => string {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    const next = parent.get(key);
    if (next === undefined || next === key) return key;
    const root = find(next);
    parent.set(key, root);
    return root;
  };
  for (const fingerprint of fingerprints) {
    if (fingerprint.physicalSourceId === undefined) continue;
    const legacy = find(fingerprintKey(fingerprint));
    const physical = find(`\u0000${fingerprint.provider}\u0000${fingerprint.physicalSourceId}`);
    if (legacy !== physical) parent.set(legacy, physical);
  }
  return (fingerprint) => find(fingerprintKey(fingerprint));
}

function bucketsForSource(summary: UsageSummary, source: UsageSource): readonly UsageBucket[] {
  const providerSources = summary.sources.filter(
    (entry) => entry.fingerprint.provider === source.fingerprint.provider,
  );
  return summary.buckets.filter(
    (bucket) =>
      bucket.provider === source.fingerprint.provider &&
      (bucket.sourcePath === source.fingerprint.resolvedHomePath ||
        (bucket.sourcePath === undefined && providerSources.length === 1)),
  );
}

function bucketKey(bucket: UsageBucket): string {
  return JSON.stringify([bucket.day, bucket.hourStart ?? null, bucket.provider, bucket.model]);
}

function claimSources(
  environments: readonly EnvironmentUsage[],
  sourceKey: (fingerprint: UsageSourceFingerprint) => string,
): {
  readonly ownerScanByFingerprint: ReadonlyMap<string, { readonly source: UsageSource }>;
  readonly supplementalBucketsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlySet<UsageBucket>>;
  readonly sessionsByFingerprint: ReadonlyMap<string, number>;
  readonly duplicates: readonly string[];
} {
  const ownerScanByFingerprint = new Map<
    string,
    { environment: EnvironmentUsage; source: UsageSource }
  >();
  const seenBucketKeysByFingerprint = new Map<string, Set<string>>();
  const supplementalBucketsByEnvironment = new Map<EnvironmentId, Set<UsageBucket>>();
  const sessionsByFingerprint = new Map<string, number>();
  const duplicates: string[] = [];

  const ordered = [...environments].sort(
    (a, b) =>
      (Date.parse(b.summary.readAt) || 0) - (Date.parse(a.summary.readAt) || 0) ||
      a.environmentId.localeCompare(b.environmentId),
  );

  for (const status of ["ok", "partial", "failed"] as const) {
    for (const environment of ordered) {
      for (const source of environment.summary.sources) {
        if (source.status !== status) continue;
        const key = sourceKey(source.fingerprint);
        if (ownerScanByFingerprint.has(key)) {
          duplicates.push(`${environment.label}: ${source.fingerprint.resolvedHomePath}`);
          continue;
        }
        ownerScanByFingerprint.set(key, { environment, source });
        sessionsByFingerprint.set(key, source.distinctSessions);
      }
    }
  }

  // Keep cells unique to newer partial scans; aggregates cannot reconcile overlapping records without double-counting.
  for (const environment of ordered) {
    for (const source of environment.summary.sources) {
      if (source.status !== "partial") continue;
      const key = sourceKey(source.fingerprint);
      const owner = ownerScanByFingerprint.get(key);
      // A scan under another model filter counts different records, so its cells are not missing ones.
      if (
        owner?.source.status !== "ok" ||
        Date.parse(environment.summary.readAt) <= Date.parse(owner.environment.summary.readAt) ||
        JSON.stringify(environment.summary.modelFilter) !==
          JSON.stringify(owner.environment.summary.modelFilter)
      ) {
        continue;
      }
      let seen = seenBucketKeysByFingerprint.get(key);
      if (seen === undefined) {
        seen = new Set(bucketsForSource(owner.environment.summary, owner.source).map(bucketKey));
        seenBucketKeysByFingerprint.set(key, seen);
      }
      const supplemental =
        supplementalBucketsByEnvironment.get(environment.environmentId) ?? new Set<UsageBucket>();
      let added = false;
      for (const bucket of bucketsForSource(environment.summary, source)) {
        const cell = bucketKey(bucket);
        if (seen.has(cell)) continue;
        seen.add(cell);
        supplemental.add(bucket);
        added = true;
      }
      if (!added) continue;
      supplementalBucketsByEnvironment.set(environment.environmentId, supplemental);
      sessionsByFingerprint.set(
        key,
        Math.max(sessionsByFingerprint.get(key) ?? 0, source.distinctSessions),
      );
    }
  }

  return {
    ownerScanByFingerprint,
    supplementalBucketsByEnvironment,
    sessionsByFingerprint,
    duplicates,
  };
}

function ownedContribution(
  environment: EnvironmentUsage,
  ownerScanByFingerprint: ReadonlyMap<string, { readonly source: UsageSource }>,
  supplementalBuckets: ReadonlySet<UsageBucket>,
  sessionsByFingerprint: ReadonlyMap<string, number>,
  sourceKey: (fingerprint: UsageSourceFingerprint) => string,
): {
  readonly buckets: readonly UsageBucket[];
  readonly sessionsByProvider: ReadonlyMap<UsageProviderKind, number>;
} {
  const ownedProviders = new Set<UsageProviderKind>();
  const ownedSources = new Set<string>();
  const sessionsByProvider = new Map<UsageProviderKind, number>();
  for (const source of environment.summary.sources) {
    if (source.status === "missing") continue;
    const key = sourceKey(source.fingerprint);
    // By source, not environment: one server can reach a directory through two
    // mounts, and only the winning reading may count.
    if (ownerScanByFingerprint.get(key)?.source === source) {
      const provider = source.fingerprint.provider;
      ownedProviders.add(provider);
      ownedSources.add(`${provider}\u0000${source.fingerprint.resolvedHomePath}`);
      // Count distinct sessions per directory; bucket sums overcount sessions spanning days/models.
      sessionsByProvider.set(
        provider,
        (sessionsByProvider.get(provider) ?? 0) +
          (sessionsByFingerprint.get(key) ?? source.distinctSessions),
      );
    }
  }
  return {
    buckets: environment.summary.buckets.filter(
      (bucket) =>
        supplementalBuckets.has(bucket) ||
        (bucket.sourcePath === undefined
          ? ownedProviders.has(bucket.provider)
          : ownedSources.has(`${bucket.provider}\u0000${bucket.sourcePath}`)),
    ),
    sessionsByProvider,
  };
}

function emptyTokenTotals(): UsageTokenTotals {
  return {
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
  };
}

function addTokenTotals(target: UsageTokenTotals, part: UsageTokenTotals): UsageTokenTotals {
  return {
    uncachedInputTokens: target.uncachedInputTokens + part.uncachedInputTokens,
    cachedInputTokens: target.cachedInputTokens + part.cachedInputTokens,
    cacheCreationTokens: target.cacheCreationTokens + part.cacheCreationTokens,
    outputTokens: target.outputTokens + part.outputTokens,
    reasoningTokens: target.reasoningTokens + part.reasoningTokens,
  };
}

function bucketTokens(bucket: UsageBucket): number {
  // reasoningTokens is a subset of outputTokens and must not be added again.
  return (
    bucket.totals.uncachedInputTokens +
    bucket.totals.cachedInputTokens +
    bucket.totals.cacheCreationTokens +
    bucket.totals.outputTokens
  );
}

export function isCompatibleUsageContractVersion(version: number, expected: number): boolean {
  return version >= USAGE_MERGE_COMPATIBLE_SINCE && version <= expected;
}

interface ProviderSpend {
  readonly usd: number;
  readonly t3Usd: number;
}

/** What one computer's own history adds up to. Environments that read the same folder are one. */
export interface ComputerUsage {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  /** Only providers whose history could be read, even if there was none, and the part T3 Code ran. */
  readonly spend: ReadonlyMap<UsageProviderKind, ProviderSpend>;
}

/** Each computer's cost by provider, counting every folder once as `mergeUsage` does. */
export function usageByComputer(
  environments: readonly EnvironmentUsage[],
  expectedContractVersion: number,
): ReadonlyArray<ComputerUsage> {
  const current = environments.filter(({ summary }) =>
    isCompatibleUsageContractVersion(summary.contractVersion, expectedContractVersion),
  );
  const sourceKey = sourceIdentity(
    current.flatMap(({ summary }) => summary.sources.map(({ fingerprint }) => fingerprint)),
  );
  const { ownerScanByFingerprint, supplementalBucketsByEnvironment, sessionsByFingerprint } =
    claimSources(current, sourceKey);
  let computers: Array<{
    readonly environmentIds: EnvironmentId[];
    readonly folders: Set<string>;
    readonly spend: Map<UsageProviderKind, ProviderSpend>;
  }> = [];
  const add = (
    spend: Map<UsageProviderKind, ProviderSpend>,
    provider: UsageProviderKind,
    more: ProviderSpend,
  ) => {
    const known = spend.get(provider) ?? { usd: 0, t3Usd: 0 };
    spend.set(provider, { usd: known.usd + more.usd, t3Usd: known.t3Usd + more.t3Usd });
  };
  for (const environment of current) {
    const read = environment.summary.sources.filter(({ status }) => status !== "failed");
    const computer = {
      environmentIds: [environment.environmentId],
      // Cursor's usage belongs to an account, which several computers can share.
      folders: new Set(
        read.flatMap(({ fingerprint }) =>
          fingerprint.provider === "cursor" ? [] : [sourceKey(fingerprint)],
        ),
      ),
      spend: new Map<UsageProviderKind, ProviderSpend>(
        read.map(({ fingerprint }) => [fingerprint.provider, { usd: 0, t3Usd: 0 }]),
      ),
    };
    const { buckets } = ownedContribution(
      environment,
      ownerScanByFingerprint,
      supplementalBucketsByEnvironment.get(environment.environmentId) ?? new Set(),
      sessionsByFingerprint,
      sourceKey,
    );
    for (const { provider, costUsd, t3CostUsd = 0 } of buckets) {
      add(computer.spend, provider, { usd: costUsd, t3Usd: t3CostUsd });
    }
    const shared = computers.filter(({ folders }) =>
      [...folders].some((folder) => computer.folders.has(folder)),
    );
    computers = computers.filter((known) => !shared.includes(known));
    for (const known of shared) {
      computer.environmentIds.unshift(...known.environmentIds);
      for (const folder of known.folders) computer.folders.add(folder);
      for (const [provider, spend] of known.spend) add(computer.spend, provider, spend);
    }
    computers.push(computer);
  }
  return computers;
}

const EMPTY_MERGED: MergedUsage = {
  costUsd: 0,
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  records: 0,
  sessions: 0,
  providers: [],
  environments: [],
  codexAccounts: [],
  models: [],
  daily: [],
  hourly: [],
  costQuality: {
    providerReportedShare: 0,
    modelPricedShare: 0,
    unpricedShare: 0,
    cacheSavingsUsd: 0,
    cacheSavingsStatus: "unavailable",
  },
  categoryCost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 },
  speedCost: { standard: 0, fast: 0, ultrafast: 0, premium: 0 },
  duplicateSources: [],
  contributingEnvironments: [],
  contractMismatches: [],
};

export function mergeUsage(
  environments: readonly EnvironmentUsage[],
  expectedContractVersion: number,
): MergedUsage {
  if (environments.length === 0) return EMPTY_MERGED;

  const current: EnvironmentUsage[] = [];
  const contractMismatches: UsageContractMismatch[] = [];
  for (const environment of environments) {
    if (
      isCompatibleUsageContractVersion(environment.summary.contractVersion, expectedContractVersion)
    ) {
      current.push(environment);
    } else {
      contractMismatches.push({
        environmentId: environment.environmentId,
        direction:
          environment.summary.contractVersion < expectedContractVersion
            ? "serverBehind"
            : "clientBehind",
        contractVersion: environment.summary.contractVersion,
      });
    }
  }

  const sourceKey = sourceIdentity(
    current.flatMap((environment) =>
      environment.summary.sources.map((source) => source.fingerprint),
    ),
  );
  const {
    ownerScanByFingerprint,
    supplementalBucketsByEnvironment,
    sessionsByFingerprint,
    duplicates,
  } = claimSources(current, sourceKey);

  let costUsd = 0;
  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let records = 0;
  let sessions = 0;
  const savings = new CacheSavings();
  let providerReportedRecords = 0;
  let unpricedRecords = 0;
  const categoryCost = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const speedCost = { fast: 0, ultrafast: 0, premium: 0 };

  const providerAccumulator = new Map<
    UsageProviderKind,
    {
      costUsd: number;
      totalTokens: number;
      tokens: UsageTokenTotals;
      records: number;
      sessions: number;
    }
  >();
  const environmentAccumulator = new Map<
    EnvironmentId,
    {
      environmentId: EnvironmentId;
      label: string;
      costUsd: number;
      totalTokens: number;
      tokens: UsageTokenTotals;
      records: number;
      unpricedRecords: number;
      unpricedTokens: number;
      sessions: number;
      byProvider: Map<UsageProviderKind, { costUsd: number; totalTokens: number }>;
    }
  >();
  const codexAccounts = new Map<string, CodexAccountTotals>();
  const modelAccumulator = new Map<
    string,
    {
      model: string;
      provider: UsageProviderKind;
      costUsd: number;
      totalTokens: number;
      tokens: UsageTokenTotals;
      records: number;
      unpricedRecords: number;
      unpricedTokens: number;
      variants: Map<
        string,
        {
          costUsd: number;
          totalTokens: number;
          tokens: UsageTokenTotals;
          records: number;
          unpricedRecords: number;
          unpricedTokens: number;
        }
      >;
    }
  >();
  const dailyAccumulator = new Map<
    string,
    {
      costUsd: number;
      totalTokens: number;
      byProvider: Map<UsageProviderKind, { costUsd: number; totalTokens: number }>;
    }
  >();
  const hourlyAccumulator = new Map<
    string,
    {
      day: string;
      hourStart: string;
      costUsd: number;
      totalTokens: number;
      byProvider: Map<UsageProviderKind, { costUsd: number; totalTokens: number }>;
    }
  >();
  const contributingEnvironments: EnvironmentId[] = [];

  for (const environment of current) {
    const { buckets, sessionsByProvider } = ownedContribution(
      environment,
      ownerScanByFingerprint,
      supplementalBucketsByEnvironment.get(environment.environmentId) ?? new Set(),
      sessionsByFingerprint,
      sourceKey,
    );
    if (buckets.length > 0) contributingEnvironments.push(environment.environmentId);

    let envSessions = 0;
    for (const [providerKind, providerSessions] of sessionsByProvider) {
      sessions += providerSessions;
      envSessions += providerSessions;
      if (providerSessions === 0) continue;
      const provider = providerAccumulator.get(providerKind) ?? {
        costUsd: 0,
        totalTokens: 0,
        tokens: emptyTokenTotals(),
        records: 0,
        sessions: 0,
      };
      provider.sessions += providerSessions;
      providerAccumulator.set(providerKind, provider);
    }

    const envEntry =
      buckets.length > 0 || envSessions > 0
        ? (environmentAccumulator.get(environment.environmentId) ?? {
            environmentId: environment.environmentId,
            label: environment.label,
            costUsd: 0,
            totalTokens: 0,
            tokens: emptyTokenTotals(),
            records: 0,
            unpricedRecords: 0,
            unpricedTokens: 0,
            sessions: 0,
            byProvider: new Map<UsageProviderKind, { costUsd: number; totalTokens: number }>(),
          })
        : undefined;
    if (envEntry !== undefined) {
      envEntry.sessions += envSessions;
      environmentAccumulator.set(environment.environmentId, envEntry);
    }

    for (const bucket of buckets) {
      const tokens = bucketTokens(bucket);
      const bucketUnpricedTokens =
        bucket.unpricedTokens !== undefined
          ? bucket.unpricedTokens
          : bucket.records > 0
            ? (tokens * bucket.unpricedRecords) / bucket.records
            : 0;

      if (bucket.provider === "codex") {
        const accounts = bucket.codexAccounts ?? [
          {
            instanceId: null,
            totalTokens: tokens,
            costUsd: bucket.costUsd,
            records: bucket.records,
            unpricedRecords: bucket.unpricedRecords,
          },
        ];
        for (const account of accounts) {
          const key = JSON.stringify([environment.environmentId, account.instanceId]);
          const previous = codexAccounts.get(key);
          codexAccounts.set(key, {
            environmentId: environment.environmentId,
            environmentLabel: environment.label,
            instanceId: account.instanceId,
            totalTokens: (previous?.totalTokens ?? 0) + account.totalTokens,
            costUsd: (previous?.costUsd ?? 0) + account.costUsd,
            records: (previous?.records ?? 0) + account.records,
            unpricedRecords: (previous?.unpricedRecords ?? 0) + account.unpricedRecords,
          });
        }
      }

      costUsd += bucket.costUsd;
      savings.add(bucket);
      uncachedInputTokens += bucket.totals.uncachedInputTokens;
      cachedInputTokens += bucket.totals.cachedInputTokens;
      cacheCreationTokens += bucket.totals.cacheCreationTokens;
      outputTokens += bucket.totals.outputTokens;
      reasoningTokens += bucket.totals.reasoningTokens;
      records += bucket.records;
      unpricedRecords += bucket.unpricedRecords;
      if (bucket.costSource === "providerReported") providerReportedRecords += bucket.records;
      if (bucket.categoryCostUsd !== undefined) {
        categoryCost.input += bucket.categoryCostUsd.input;
        categoryCost.cacheRead += bucket.categoryCostUsd.cacheRead;
        categoryCost.cacheWrite += bucket.categoryCostUsd.cacheWrite;
        categoryCost.output += bucket.categoryCostUsd.output;
      }
      speedCost.fast += bucket.fastCostUsd ?? 0;
      speedCost.ultrafast += bucket.ultrafastCostUsd ?? 0;
      speedCost.premium += bucket.speedPremiumUsd ?? 0;

      const provider = providerAccumulator.get(bucket.provider) ?? {
        costUsd: 0,
        totalTokens: 0,
        tokens: emptyTokenTotals(),
        records: 0,
        sessions: 0,
      };
      provider.costUsd += bucket.costUsd;
      provider.totalTokens += tokens;
      provider.tokens = addTokenTotals(provider.tokens, bucket.totals);
      provider.records += bucket.records;
      providerAccumulator.set(bucket.provider, provider);

      if (envEntry !== undefined) {
        envEntry.costUsd += bucket.costUsd;
        envEntry.totalTokens += tokens;
        envEntry.tokens = addTokenTotals(envEntry.tokens, bucket.totals);
        envEntry.records += bucket.records;
        envEntry.unpricedRecords += bucket.unpricedRecords;
        envEntry.unpricedTokens += bucketUnpricedTokens;
        const envProvider = envEntry.byProvider.get(bucket.provider) ?? {
          costUsd: 0,
          totalTokens: 0,
        };
        envProvider.costUsd += bucket.costUsd;
        envProvider.totalTokens += tokens;
        envEntry.byProvider.set(bucket.provider, envProvider);
      }

      const groupedModel = usageModelGroup(bucket.provider, bucket.model);
      const modelKey = `${bucket.provider}\u0000${groupedModel}`;
      const model = modelAccumulator.get(modelKey) ?? {
        model: groupedModel,
        provider: bucket.provider,
        costUsd: 0,
        totalTokens: 0,
        tokens: emptyTokenTotals(),
        records: 0,
        unpricedRecords: 0,
        unpricedTokens: 0,
        variants: new Map(),
      };
      model.costUsd += bucket.costUsd;
      model.totalTokens += tokens;
      model.tokens = addTokenTotals(model.tokens, bucket.totals);
      model.records += bucket.records;
      model.unpricedRecords += bucket.unpricedRecords;
      model.unpricedTokens += bucketUnpricedTokens;
      const variant = model.variants.get(bucket.model) ?? {
        costUsd: 0,
        totalTokens: 0,
        tokens: emptyTokenTotals(),
        records: 0,
        unpricedRecords: 0,
        unpricedTokens: 0,
      };
      variant.costUsd += bucket.costUsd;
      variant.totalTokens += tokens;
      variant.tokens = addTokenTotals(variant.tokens, bucket.totals);
      variant.records += bucket.records;
      variant.unpricedRecords += bucket.unpricedRecords;
      variant.unpricedTokens += bucketUnpricedTokens;
      model.variants.set(bucket.model, variant);
      modelAccumulator.set(modelKey, model);

      const day = dailyAccumulator.get(bucket.day) ?? {
        costUsd: 0,
        totalTokens: 0,
        byProvider: new Map<UsageProviderKind, { costUsd: number; totalTokens: number }>(),
      };
      day.costUsd += bucket.costUsd;
      day.totalTokens += tokens;
      const dayProvider = day.byProvider.get(bucket.provider) ?? { costUsd: 0, totalTokens: 0 };
      dayProvider.costUsd += bucket.costUsd;
      dayProvider.totalTokens += tokens;
      day.byProvider.set(bucket.provider, dayProvider);
      dailyAccumulator.set(bucket.day, day);

      if (bucket.hourStart !== undefined) {
        const hour = hourlyAccumulator.get(bucket.hourStart) ?? {
          day: bucket.day,
          hourStart: bucket.hourStart,
          costUsd: 0,
          totalTokens: 0,
          byProvider: new Map<UsageProviderKind, { costUsd: number; totalTokens: number }>(),
        };
        hour.costUsd += bucket.costUsd;
        hour.totalTokens += tokens;
        const hourProvider = hour.byProvider.get(bucket.provider) ?? {
          costUsd: 0,
          totalTokens: 0,
        };
        hourProvider.costUsd += bucket.costUsd;
        hourProvider.totalTokens += tokens;
        hour.byProvider.set(bucket.provider, hourProvider);
        hourlyAccumulator.set(bucket.hourStart, hour);
      }
    }
  }

  const totalTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens + outputTokens;

  const providers: ProviderTotals[] = [...providerAccumulator.entries()]
    .map(([provider, totals]) => ({
      provider,
      costUsd: totals.costUsd,
      totalTokens: totals.totalTokens,
      tokens: totals.tokens,
      records: totals.records,
      sessions: totals.sessions,
      costShare: costUsd === 0 ? 0 : totals.costUsd / costUsd,
      tokenShare: totalTokens === 0 ? 0 : totals.totalTokens / totalTokens,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);

  const environmentTotals: EnvironmentTotals[] = [...environmentAccumulator.values()]
    .map((totals) => ({
      environmentId: totals.environmentId,
      label: totals.label,
      costUsd: totals.costUsd,
      totalTokens: totals.totalTokens,
      tokens: totals.tokens,
      records: totals.records,
      unpricedRecords: totals.unpricedRecords,
      unpricedTokens: totals.unpricedTokens,
      sessions: totals.sessions,
      costShare: costUsd === 0 ? 0 : totals.costUsd / costUsd,
      tokenShare: totalTokens === 0 ? 0 : totals.totalTokens / totalTokens,
      byProvider: totals.byProvider,
    }))
    .sort(
      (a, b) =>
        b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.label.localeCompare(b.label),
    );

  const models: ModelTotals[] = [...modelAccumulator.values()]
    .map((totals) => ({
      model: totals.model,
      provider: totals.provider,
      costUsd: totals.costUsd,
      totalTokens: totals.totalTokens,
      tokens: totals.tokens,
      records: totals.records,
      unpricedRecords: totals.unpricedRecords,
      unpricedTokens: totals.unpricedTokens,
      costShare: costUsd === 0 ? 0 : totals.costUsd / costUsd,
      tokenShare: totalTokens === 0 ? 0 : totals.totalTokens / totalTokens,
      variants: [...totals.variants.entries()]
        .map(([variantModel, variant]) => ({
          model: variantModel,
          costUsd: variant.costUsd,
          totalTokens: variant.totalTokens,
          tokens: variant.tokens,
          records: variant.records,
          unpricedRecords: variant.unpricedRecords,
          unpricedTokens: variant.unpricedTokens,
          costShare: costUsd === 0 ? 0 : variant.costUsd / costUsd,
          tokenShare: totalTokens === 0 ? 0 : variant.totalTokens / totalTokens,
        }))
        .sort(
          (a, b) =>
            b.costUsd - a.costUsd ||
            b.totalTokens - a.totalTokens ||
            a.model.localeCompare(b.model),
        ),
    }))
    .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

  const daily: DailyTotals[] = [...dailyAccumulator.entries()]
    .map(([day, totals]) => ({
      day,
      costUsd: totals.costUsd,
      totalTokens: totals.totalTokens,
      byProvider: totals.byProvider,
    }))
    .sort((a, b) => a.day.localeCompare(b.day));

  const hourly: HourlyTotals[] = [...hourlyAccumulator.values()].sort((a, b) =>
    a.hourStart.localeCompare(b.hourStart),
  );

  return {
    costUsd,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    records,
    sessions,
    providers,
    environments: environmentTotals,
    codexAccounts: [...codexAccounts.values()],
    models,
    daily,
    hourly,
    costQuality: {
      providerReportedShare: records === 0 ? 0 : providerReportedRecords / records,
      unpricedShare: records === 0 ? 0 : unpricedRecords / records,
      modelPricedShare:
        records === 0 ? 0 : (records - providerReportedRecords - unpricedRecords) / records,
      cacheSavingsUsd: savings.amount,
      cacheSavingsStatus: savings.status,
    },
    categoryCost: {
      ...categoryCost,
      unsplit: Math.max(
        0,
        costUsd -
          categoryCost.input -
          categoryCost.cacheRead -
          categoryCost.cacheWrite -
          categoryCost.output,
      ),
    },
    speedCost: {
      ...speedCost,
      standard: Math.max(0, costUsd - speedCost.fast - speedCost.ultrafast),
    },
    duplicateSources: duplicates,
    contributingEnvironments,
    contractMismatches,
  };
}
