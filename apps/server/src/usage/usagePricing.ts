import type {
  UsageCategoryCost,
  UsageCostSource,
  UsageModelPriceOverride,
  UsageTokenTotals,
} from "@t3tools/contracts";

import type { UsageRecord, UsageSpeed } from "@t3tools/provider-core/server/usage";
import { usageModelGroup } from "@t3tools/shared/usageMerge";

export interface TokenRates {
  readonly inputCostPerToken: number;
  readonly outputCostPerToken: number;
  readonly cacheReadCostPerToken: number;
  readonly cacheCreationCostPerToken: number;
  /** Cache writes with a 1-hour TTL; the 5-minute rate when unpublished. */
  readonly cacheCreation1hCostPerToken: number;
}

interface SpeedRates extends TokenRates {
  readonly fast: TokenRates | null;
  readonly ultrafast: TokenRates | null;
}

/** A request whose prompt exceeds `thresholdTokens` bills every token at this tier. */
interface ContextTier {
  readonly thresholdTokens: number;
  readonly rate: SpeedRates;
}

/** Omits LiteLLM's flex and batches variants, which transcripts do not record. */
export interface ModelRate extends SpeedRates {
  /** Sorted by descending threshold. */
  readonly contextTiers: readonly ContextTier[];
}

export type RateTable = ReadonlyMap<string, ModelRate>;

export function createOverrideRateTable(
  overrides: Readonly<Record<string, UsageModelPriceOverride>>,
): RateTable {
  return new Map(
    Object.entries(overrides).map(([model, prices]) => {
      const cacheCreationCostPerToken =
        (prices.cacheWriteCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000;
      return [
        model.trim(),
        {
          inputCostPerToken: prices.inputCostPerMillionTokens / 1_000_000,
          outputCostPerToken: prices.outputCostPerMillionTokens / 1_000_000,
          cacheReadCostPerToken:
            (prices.cacheReadCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000,
          cacheCreationCostPerToken,
          cacheCreation1hCostPerToken: cacheCreationCostPerToken,
          fast: null,
          ultrafast: null,
          contextTiers: [],
        },
      ];
    }),
  );
}

type LiteLlmEntry = Readonly<Record<string, unknown>>;

interface CachePresence {
  readonly read: boolean;
  readonly creation: boolean;
  readonly creation1h: boolean;
}

interface ParsedTokenRates {
  readonly rates: TokenRates;
  readonly cache: CachePresence;
}

interface ParsedModelEntry {
  readonly rate: ModelRate;
  readonly cache: CachePresence;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Missing cache rates fall back to input pricing, and a missing 1-hour write rate to the 5-minute one.
function readParsedTokenRates(
  entry: LiteLlmEntry,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): ParsedTokenRates | null {
  const input = finiteNumber(entry[`input_cost_per_token${suffix}`]);
  const output = finiteNumber(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const rawCacheRead =
    finiteNumber(entry[`cache_read_input_token_cost${suffix}`]) ??
    (suffix === "" ? finiteNumber(entry["explicit_cache_read_input_token_cost"]) : null);
  const rawCacheCreation = finiteNumber(entry[`cache_creation_input_token_cost${suffix}`]);
  const rawCacheCreation1h = finiteNumber(
    entry[`cache_creation_input_token_cost_above_1hr${suffix}`],
  );
  const resolveCache = (
    raw: number | null,
    field: "cacheReadCostPerToken" | "cacheCreationCostPerToken" | "cacheCreation1hCostPerToken",
    fallback = input,
  ) =>
    raw ??
    (standard !== undefined && standard.inputCostPerToken > 0
      ? (standard[field] / standard.inputCostPerToken) * input
      : fallback);
  const cacheCreationCostPerToken = resolveCache(rawCacheCreation, "cacheCreationCostPerToken");
  return {
    rates: {
      inputCostPerToken: input,
      outputCostPerToken: output,
      cacheReadCostPerToken: resolveCache(rawCacheRead, "cacheReadCostPerToken"),
      cacheCreationCostPerToken,
      cacheCreation1hCostPerToken: resolveCache(
        rawCacheCreation1h,
        "cacheCreation1hCostPerToken",
        cacheCreationCostPerToken,
      ),
    },
    cache: {
      read: rawCacheRead !== null,
      creation: rawCacheCreation !== null,
      creation1h: rawCacheCreation1h !== null,
    },
  };
}

function readTokenRates(
  entry: LiteLlmEntry,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): TokenRates | null {
  return readParsedTokenRates(entry, suffix, standard, outputFallback)?.rates ?? null;
}

function scaleTokenRates(rates: TokenRates, multiple: number): TokenRates {
  return {
    inputCostPerToken: rates.inputCostPerToken * multiple,
    outputCostPerToken: rates.outputCostPerToken * multiple,
    cacheReadCostPerToken: rates.cacheReadCostPerToken * multiple,
    cacheCreationCostPerToken: rates.cacheCreationCostPerToken * multiple,
    cacheCreation1hCostPerToken: rates.cacheCreation1hCostPerToken * multiple,
  };
}

function fastMultiplier(entry: LiteLlmEntry): number | null {
  const specific = entry["provider_specific_entry"];
  if (typeof specific !== "object" || specific === null) return null;
  const fast = finiteNumber((specific as Record<string, unknown>)["fast"]);
  return fast !== null && fast > 0 ? fast : null;
}

function readSpeedRates(entry: LiteLlmEntry, standard: TokenRates, suffix = ""): SpeedRates {
  const multiple = fastMultiplier(entry);
  return {
    ...standard,
    fast:
      multiple === null
        ? readTokenRates(entry, `${suffix}_priority`, standard)
        : scaleTokenRates(standard, multiple),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

const CONTEXT_TIER_INPUT_KEY =
  /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;

// Fields a tier omits fall back to base rates, so a priority-only tier still prices standard requests at base.
function readContextTiers(entry: LiteLlmEntry, base: TokenRates): ContextTier[] {
  const thresholds = new Set<string>();
  for (const key of Object.keys(entry)) {
    const match = CONTEXT_TIER_INPUT_KEY.exec(key);
    if (match !== null) thresholds.add(match[1]!);
  }
  return [...thresholds]
    .map((threshold) => {
      const suffix = `_above_${threshold}k_tokens`;
      const standard = readTokenRates(entry, suffix, base, base.outputCostPerToken) ?? base;
      return {
        thresholdTokens: Number(threshold) * 1_000,
        rate: readSpeedRates(entry, standard, suffix),
      };
    })
    .toSorted((a, b) => b.thresholdTokens - a.thresholdTokens);
}

function readTieredPricing(
  entry: LiteLlmEntry,
  fallbackBase?: TokenRates,
): {
  readonly base: ParsedTokenRates | null;
  readonly contextTiers: readonly ContextTier[];
} {
  const rawTiers = entry["tiered_pricing"];
  if (!Array.isArray(rawTiers)) return { base: null, contextTiers: [] };

  const ordered: Array<{ readonly min: number; readonly tierEntry: LiteLlmEntry }> = [];
  for (const raw of rawTiers) {
    if (typeof raw !== "object" || raw === null) continue;
    const tierEntry = raw as LiteLlmEntry;
    const range = tierEntry["range"];
    if (!Array.isArray(range) || range.length === 0) continue;
    const min = finiteNumber(range[0]);
    if (min === null || min < 0) continue;
    ordered.push({ min, tierEntry });
  }
  ordered.sort((a, b) => a.min - b.min);

  let base: ParsedTokenRates | null = null;
  const contextTiers: ContextTier[] = [];
  for (const { min, tierEntry } of ordered) {
    if (min === 0) {
      if (base === null) base = readParsedTokenRates(tierEntry, "");
      continue;
    }
    const parsed = readParsedTokenRates(tierEntry, "", base?.rates ?? fallbackBase);
    if (parsed === null) continue;
    contextTiers.push({
      thresholdTokens: min,
      rate: readSpeedRates(tierEntry, parsed.rates),
    });
  }
  contextTiers.sort((a, b) => b.thresholdTokens - a.thresholdTokens);
  return { base, contextTiers };
}

function parseModelEntry(entry: LiteLlmEntry): ParsedModelEntry | null {
  const direct = readParsedTokenRates(entry, "");
  if (direct !== null) {
    const explicitTiers = readContextTiers(entry, direct.rates);
    const contextTiers =
      explicitTiers.length > 0
        ? explicitTiers
        : readTieredPricing(entry, direct.rates).contextTiers;
    return {
      rate: { ...readSpeedRates(entry, direct.rates), contextTiers },
      cache: direct.cache,
    };
  }
  const tiered = readTieredPricing(entry);
  if (tiered.base === null) return null;
  return {
    rate: { ...readSpeedRates(entry, tiered.base.rates), contextTiers: tiered.contextTiers },
    cache: tiered.base.cache,
  };
}

// LiteLLM prefixes for the model makers' own APIs; their price beats a cloud's or reseller's for a bare name.
const FIRST_PARTY_PROVIDERS = new Set([
  "anthropic",
  "cohere",
  "deepseek",
  "gemini",
  "meta",
  "minimax",
  "mistral",
  "moonshot",
  "openai",
  "xai",
  "zai",
]);

function isFirstPartyProvider(provider: string, alias: string): boolean {
  if (FIRST_PARTY_PROVIDERS.has(provider)) return true;
  // DashScope is Alibaba's first-party API for Qwen models, but also resells third-party models.
  return provider === "dashscope" && /^(?:qwen|qwq|qvq)/.test(alias);
}

function resolveRawAliases(
  entries: Map<string, ParsedModelEntry>,
  rawAliases: Map<string, string>,
): void {
  const visiting = new Set<string>();
  const resolve = (key: string): ParsedModelEntry | undefined => {
    const existing = entries.get(key);
    if (existing !== undefined) return existing;
    const target = rawAliases.get(key);
    if (target === undefined || visiting.has(key)) return undefined;
    visiting.add(key);
    const resolved = resolve(target);
    visiting.delete(key);
    if (resolved !== undefined) {
      entries.set(key, resolved);
      rawAliases.delete(key);
    }
    return resolved;
  };
  for (const key of rawAliases.keys()) {
    resolve(key);
  }
}

/** Drops models missing input or output rates to avoid understating cost. */
export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  if (typeof document !== "object" || document === null) return table;

  const entries = new Map<string, ParsedModelEntry>();
  const rawAliases = new Map<string, string>();
  for (const [name, raw] of Object.entries(document as Record<string, unknown>)) {
    if (typeof raw !== "object" || raw === null) continue;
    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    const entry = raw as LiteLlmEntry;
    const parsed = parseModelEntry(entry);
    if (parsed !== null) {
      entries.set(key, parsed);
      continue;
    }
    const aliasOf = entry["alias_of"];
    if (typeof aliasOf === "string") {
      const target = normalizeRateKey(aliasOf);
      if (target.length > 0 && target !== key) rawAliases.set(key, target);
    }
  }

  resolveRawAliases(entries, rawAliases);

  const aliasCandidates = new Map<
    string,
    { entry: ParsedModelEntry | null; firstParty: boolean }
  >();
  for (const [key, entry] of entries) {
    const slash = key.indexOf("/");
    const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
    if (alias.length === 0 || alias === key || entries.has(alias)) continue;
    const firstParty = slash !== -1 && isFirstPartyProvider(key.slice(0, slash), alias);
    const held = aliasCandidates.get(alias);
    if (held === undefined || (firstParty && !held.firstParty)) {
      aliasCandidates.set(alias, { entry, firstParty });
    } else if (held.entry !== null && firstParty === held.firstParty) {
      aliasCandidates.set(alias, { entry: mergeAliasEntry(held.entry, entry), firstParty });
    }
  }
  for (const [alias, { entry }] of aliasCandidates) {
    if (entry !== null) entries.set(alias, entry);
  }

  resolveRawAliases(entries, rawAliases);

  for (const [key, { rate }] of entries) {
    table.set(key, rate);
  }
  return table;
}

function sameTokenRates(a: TokenRates | null, b: TokenRates | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.inputCostPerToken === b.inputCostPerToken &&
    a.outputCostPerToken === b.outputCostPerToken &&
    a.cacheReadCostPerToken === b.cacheReadCostPerToken &&
    a.cacheCreationCostPerToken === b.cacheCreationCostPerToken &&
    a.cacheCreation1hCostPerToken === b.cacheCreation1hCostPerToken
  );
}

function sameSpeedRates(a: SpeedRates, b: SpeedRates): boolean {
  return (
    sameTokenRates(a, b) &&
    sameTokenRates(a.fast, b.fast) &&
    sameTokenRates(a.ultrafast, b.ultrafast)
  );
}

function sameModelRate(a: ModelRate, b: ModelRate): boolean {
  return (
    sameSpeedRates(a, b) &&
    a.contextTiers.length === b.contextTiers.length &&
    a.contextTiers.every((tier, index) => {
      const other = b.contextTiers[index]!;
      return (
        tier.thresholdTokens === other.thresholdTokens && sameSpeedRates(tier.rate, other.rate)
      );
    })
  );
}

/** Whether two tables price every model, alias and speed identically, regardless of key order. */
export function sameRateTable(a: RateTable, b: RateTable): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [key, rate] of a) {
    const other = b.get(key);
    if (other === undefined || !sameModelRate(rate, other)) return false;
  }
  return true;
}

function mergeCacheChannel(
  aValue: number,
  aExplicit: boolean,
  bValue: number,
  bExplicit: boolean,
  fallback: number,
): { readonly value: number; readonly explicit: boolean } | null {
  if (aExplicit && bExplicit) {
    return aValue === bValue ? { value: aValue, explicit: true } : null;
  }
  if (aExplicit) return { value: aValue, explicit: true };
  if (bExplicit) return { value: bValue, explicit: true };
  return { value: fallback, explicit: false };
}

// Resellers often omit cache rates, speed tiers and context tiers, so omitted fields fill from the other entry.
function mergeBaseTokenRates(
  a: TokenRates,
  aCache: CachePresence,
  b: TokenRates,
  bCache: CachePresence,
): ParsedTokenRates | null {
  if (
    a.inputCostPerToken !== b.inputCostPerToken ||
    a.outputCostPerToken !== b.outputCostPerToken
  ) {
    return null;
  }
  const read = mergeCacheChannel(
    a.cacheReadCostPerToken,
    aCache.read,
    b.cacheReadCostPerToken,
    bCache.read,
    a.inputCostPerToken,
  );
  const creation = mergeCacheChannel(
    a.cacheCreationCostPerToken,
    aCache.creation,
    b.cacheCreationCostPerToken,
    bCache.creation,
    a.inputCostPerToken,
  );
  if (read === null || creation === null) return null;
  const creation1h = mergeCacheChannel(
    a.cacheCreation1hCostPerToken,
    aCache.creation1h,
    b.cacheCreation1hCostPerToken,
    bCache.creation1h,
    creation.value,
  );
  if (creation1h === null) return null;
  return {
    rates: {
      inputCostPerToken: a.inputCostPerToken,
      outputCostPerToken: a.outputCostPerToken,
      cacheReadCostPerToken: read.value,
      cacheCreationCostPerToken: creation.value,
      cacheCreation1hCostPerToken: creation1h.value,
    },
    cache: {
      read: read.explicit,
      creation: creation.explicit,
      creation1h: creation1h.explicit,
    },
  };
}

function mergeSpeedRates(a: SpeedRates, b: SpeedRates): SpeedRates | null {
  const fast = a.fast ?? b.fast;
  const ultrafast = a.ultrafast ?? b.ultrafast;
  if (
    !sameTokenRates(a, b) ||
    !sameTokenRates(fast, b.fast ?? fast) ||
    !sameTokenRates(ultrafast, b.ultrafast ?? ultrafast)
  ) {
    return null;
  }
  return { ...a, fast, ultrafast };
}

function mergeContextTiers(
  a: readonly ContextTier[],
  b: readonly ContextTier[],
): readonly ContextTier[] | null {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  if (a.length !== b.length) return null;
  const merged: ContextTier[] = [];
  for (const [index, tier] of a.entries()) {
    const other = b[index]!;
    const rate = mergeSpeedRates(tier.rate, other.rate);
    if (tier.thresholdTokens !== other.thresholdTokens || rate === null) return null;
    merged.push({ thresholdTokens: tier.thresholdTokens, rate });
  }
  return merged;
}

function mergeAliasEntry(a: ParsedModelEntry, b: ParsedModelEntry): ParsedModelEntry | null {
  const base = mergeBaseTokenRates(a.rate, a.cache, b.rate, b.cache);
  if (base === null) return null;
  const fast = a.rate.fast ?? b.rate.fast;
  const ultrafast = a.rate.ultrafast ?? b.rate.ultrafast;
  if (
    !sameTokenRates(fast, b.rate.fast ?? fast) ||
    !sameTokenRates(ultrafast, b.rate.ultrafast ?? ultrafast)
  ) {
    return null;
  }
  const contextTiers = mergeContextTiers(a.rate.contextTiers, b.rate.contextTiers);
  if (contextTiers === null) return null;
  return {
    rate: { ...base.rates, fast, ultrafast, contextTiers },
    cache: base.cache,
  };
}

function promptTokens(totals: UsageTokenTotals): number {
  return totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
}

// A tier without the requested speed keeps the base tier's rate for that speed.
function ratesAt(
  rate: ModelRate,
  speed: UsageSpeed,
  totals: UsageTokenTotals,
  modelCalls?: number,
): TokenRates {
  // Tiers apply per request; a multi-call turn sums its calls, so compare the average.
  const prompt = promptTokens(totals) / Math.max(1, modelCalls ?? 1);
  const tier = rate.contextTiers.find((tier) => prompt > tier.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

function normalizeRateKey(model: string): string {
  return model.trim().toLowerCase();
}

function bareModelName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

// Only Bedrock's base ID gives a bare alias; its regional (us., eu.) and GovCloud IDs carry markups.
function bedrockBaseModelName(key: string): string {
  return key.startsWith("anthropic.") ? key.slice("anthropic.".length) : key;
}

// Price Claude's bracketed context variants at the base tier, the only name the rate table knows.
function stripVariantSuffix(key: string): string {
  const bracket = key.indexOf("[");
  return bracket === -1 ? key : key.slice(0, bracket);
}

// Synthetic messages are unbilled; bare family names are generation-ambiguous and remain unpriced.
const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable",
]);

// Immutable tables permit caching rates across twice-per-record pricing lookups.
const resolvedRates = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let resolved = resolvedRates.get(table);
  if (resolved === undefined) {
    resolved = new Map();
    resolvedRates.set(table, resolved);
  }
  let rate = resolved.get(model);
  if (rate === undefined) {
    rate = resolveRate(table, model);
    resolved.set(model, rate);
  }
  return rate;
}

/** A priceable model the table has no rate for; a newer table may list it. */
export function isUnlistedModel(table: RateTable, model: string): boolean {
  const bareName = bareModelName(stripVariantSuffix(normalizeRateKey(model)));
  return (
    bareName.length > 0 && !UNPRICEABLE_MODELS.has(bareName) && lookupRate(table, model) === null
  );
}

function resolveRate(table: RateTable, model: string): ModelRate | null {
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? null;
}

export type PricedRecord = Pick<
  UsageRecord,
  | "model"
  | "rateModel"
  | "totals"
  | "cacheCreation1hTokens"
  | "speed"
  | "modelCalls"
  | "reportedCostUsd"
>;

function recordRate(table: RateTable, record: PricedRecord): ModelRate | null {
  const rate = record.rateModel === undefined ? null : lookupRate(table, record.rateModel);
  return rate ?? lookupRate(table, record.model);
}

export interface PricedUsage {
  readonly costUsd: number;
  readonly costSource: UsageCostSource;
  readonly categoryCostUsd: UsageCategoryCost | null;
  readonly speedPremiumUsd: number;
}

export interface PricedUsageWithSavings extends PricedUsage {
  readonly cacheSavingsUsd: number;
}

function costByCategory(record: PricedRecord, rates: TokenRates): UsageCategoryCost {
  const { totals } = record;
  const oneHour = Math.min(record.cacheCreation1hTokens ?? 0, totals.cacheCreationTokens);
  return {
    input: totals.uncachedInputTokens * rates.inputCostPerToken,
    cacheRead: totals.cachedInputTokens * rates.cacheReadCostPerToken,
    cacheWrite:
      (totals.cacheCreationTokens - oneHour) * rates.cacheCreationCostPerToken +
      oneHour * rates.cacheCreation1hCostPerToken,
    output: totals.outputTokens * rates.outputCostPerToken,
  };
}

function sumCategories(cost: UsageCategoryCost): number {
  return cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
}

function lookupOverride(
  overrides: RateTable | undefined,
  record: Pick<PricedRecord, "model" | "rateModel">,
): ModelRate | undefined {
  if (overrides === undefined) return undefined;
  const trimmed = record.model.trim();
  return (
    overrides.get(trimmed) ??
    (record.rateModel === undefined ? undefined : overrides.get(record.rateModel.trim())) ??
    overrides.get(usageModelGroup(undefined, trimmed))
  );
}

export function hasRateOverride(
  overrides: RateTable | undefined,
  record: Pick<PricedRecord, "model" | "rateModel">,
): boolean {
  return lookupOverride(overrides, record) !== undefined;
}

/** Single-pass pricing and cache-savings calculation to avoid repeating rate resolution per record. */
export function priceUsageWithCacheSavings(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsageWithSavings {
  const { totals, reportedCostUsd } = record;
  const override = lookupOverride(overrides, record);
  const reported =
    override === undefined && reportedCostUsd !== null && Number.isFinite(reportedCostUsd)
      ? reportedCostUsd
      : null;
  const unsplit = (
    costUsd: number,
    costSource: UsageCostSource,
    savings: number,
  ): PricedUsageWithSavings => ({
    costUsd,
    costSource,
    categoryCostUsd: null,
    speedPremiumUsd: 0,
    cacheSavingsUsd: savings,
  });
  const rate = override ?? recordRate(table, record);
  if (rate === null) {
    return reported === null ? unsplit(0, "unpriced", 0) : unsplit(reported, "providerReported", 0);
  }

  const effectiveRates = ratesAt(rate, record.speed, totals, record.modelCalls);
  const savings =
    totals.cachedInputTokens *
    (effectiveRates.inputCostPerToken - effectiveRates.cacheReadCostPerToken);
  const listCost = costByCategory(record, effectiveRates);
  const listCostUsd = sumCategories(listCost);
  if (reported !== null && listCostUsd <= 0) return unsplit(reported, "providerReported", savings);
  const premiumUsd =
    record.speed === "standard"
      ? 0
      : listCostUsd -
        sumCategories(costByCategory(record, ratesAt(rate, "standard", totals, record.modelCalls)));
  const scale = reported === null ? 1 : reported / listCostUsd;
  return {
    costUsd: reported ?? listCostUsd,
    costSource: reported === null ? "modelPriced" : "providerReported",
    categoryCostUsd: {
      input: listCost.input * scale,
      cacheRead: listCost.cacheRead * scale,
      cacheWrite: listCost.cacheWrite * scale,
      output: listCost.output * scale,
    },
    speedPremiumUsd: premiumUsd * scale,
    cacheSavingsUsd: savings,
  };
}

/** Reasoning tokens are already included in outputTokens; do not charge twice. */
export function priceUsage(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsage {
  const { cacheSavingsUsd: _savings, ...priced } = priceUsageWithCacheSavings(
    table,
    record,
    overrides,
  );
  return priced;
}

export function cacheSavingsUsd(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): number {
  const rate = lookupOverride(overrides, record) ?? recordRate(table, record);
  if (rate === null) return 0;
  const rates = ratesAt(rate, record.speed, record.totals, record.modelCalls);
  return record.totals.cachedInputTokens * (rates.inputCostPerToken - rates.cacheReadCostPerToken);
}
