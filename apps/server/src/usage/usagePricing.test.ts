import { describe, expect, it } from "@effect/vitest";
import type { UsageSpeed } from "@t3tools/provider-core/server/usage";
import {
  createOverrideRateTable,
  lookupRate,
  parseRateTable,
  priceUsageWithCacheSavings,
  sameRateTable,
} from "./usagePricing.ts";

const rate = (input: number, cacheRead?: number) => ({
  input_cost_per_token: input,
  output_cost_per_token: input * 5,
  ...(cacheRead === undefined ? {} : { cache_read_input_token_cost: cacheRead }),
});

describe("usage pricing", () => {
  const totals = {
    uncachedInputTokens: 1_000_000,
    cachedInputTokens: 1_000_000,
    cacheCreationTokens: 1_000_000,
    outputTokens: 1_000_000,
    reasoningTokens: 500_000,
  };
  const record = (
    model: string,
    reportedCostUsd: number | null = null,
    speed: UsageSpeed = "standard",
  ) => ({
    model,
    totals,
    reportedCostUsd,
    speed,
  });

  it("keeps cache savings unknown when the cache read price is unpublished", () => {
    const unpublished = parseRateTable({ "example-model": rate(1e-6) });
    const fullPrice = parseRateTable({ "example-model": rate(1e-6, 1e-6) });
    expect(priceUsageWithCacheSavings(unpublished, record("example-model", 2))).toMatchObject({
      costUsd: 2,
      cacheSavingsUsd: null,
    });
    expect(priceUsageWithCacheSavings(unpublished, record("example-model"))).toMatchObject({
      costUsd: 8,
      cacheSavingsUsd: null,
    });
    expect(priceUsageWithCacheSavings(fullPrice, record("example-model")).cacheSavingsUsd).toBe(0);
    expect(sameRateTable(unpublished, fullPrice)).toBe(false);
  });

  it("merges aliases that differ only in whether the cache read price is published", () => {
    for (const document of [
      { "provider-a/mixed": rate(1e-6), "provider-b/mixed": rate(1e-6, 1e-6) },
      { "provider-b/mixed": rate(1e-6, 1e-6), "provider-a/mixed": rate(1e-6) },
    ]) {
      expect(priceUsageWithCacheSavings(parseRateTable(document), record("mixed"))).toMatchObject({
        costUsd: 8,
        costSource: "modelPriced",
        cacheSavingsUsd: null,
      });
    }
  });

  it("uses custom token rates ahead of public and provider-reported costs", () => {
    const table = parseRateTable({ "example-model": rate(1) });
    const overrides = createOverrideRateTable({
      "example-model": {
        inputCostPerMillionTokens: 2,
        outputCostPerMillionTokens: 8,
        cacheReadCostPerMillionTokens: 0.5,
        cacheWriteCostPerMillionTokens: 3,
      },
    });

    for (const reportedCostUsd of [null, 99]) {
      expect(
        priceUsageWithCacheSavings(table, record("example-model", reportedCostUsd), overrides),
      ).toMatchObject({
        costUsd: 13.5,
        costSource: "modelPriced",
      });
    }
    expect(
      priceUsageWithCacheSavings(table, record("example-model"), overrides).cacheSavingsUsd,
    ).toBe(1.5);
  });

  it("falls back to estimates for negative costs but respects a reported zero", () => {
    const table = parseRateTable({ "example-model": rate(1e-6) });
    expect(priceUsageWithCacheSavings(table, record("example-model", -1))).toEqual(
      priceUsageWithCacheSavings(table, record("example-model")),
    );
    expect(priceUsageWithCacheSavings(table, record("unknown-model", -1))).toMatchObject({
      costUsd: 0,
      costSource: "unpriced",
    });
    expect(priceUsageWithCacheSavings(table, record("example-model", 0))).toMatchObject({
      costUsd: 0,
      costSource: "providerReported",
    });
  });

  it("splits cost by category and prices the speed premium", () => {
    const table = parseRateTable({
      "claude-opus-5-5": {
        ...rate(4e-6, 4e-7),
        cache_creation_input_token_cost: 5e-6,
        provider_specific_entry: { fast: 2 },
      },
    });
    const split = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
      input: expect.closeTo(input),
      cacheRead: expect.closeTo(cacheRead),
      cacheWrite: expect.closeTo(cacheWrite),
      output: expect.closeTo(output),
    });

    expect(priceUsageWithCacheSavings(table, record("claude-opus-5-5", null, "fast"))).toEqual({
      costUsd: expect.closeTo(58.8),
      costSource: "modelPriced",
      categoryCostUsd: split(8, 0.8, 10, 40),
      speedPremiumUsd: expect.closeTo(29.4),
      cacheSavingsUsd: expect.closeTo(7.2),
    });
    expect(priceUsageWithCacheSavings(table, record("claude-opus-5-5", 29.4, "fast"))).toEqual({
      costUsd: 29.4,
      costSource: "providerReported",
      categoryCostUsd: split(4, 0.4, 5, 20),
      speedPremiumUsd: expect.closeTo(14.7),
      cacheSavingsUsd: expect.closeTo(7.2),
    });
    expect(priceUsageWithCacheSavings(table, record("unknown-model", 29.4, "fast"))).toMatchObject({
      costUsd: 29.4,
      categoryCostUsd: null,
      speedPremiumUsd: 0,
    });
  });

  it("prices Codex priority and ultrafast requests at their published tier rates", () => {
    const table = parseRateTable({
      "gpt-6-astra": {
        ...rate(1e-5, 1e-6),
        input_cost_per_token_priority: 2e-5,
        output_cost_per_token_priority: 1e-4,
        cache_read_input_token_cost_priority: 2e-6,
        input_cost_per_token_ultrafast: 6e-5,
        output_cost_per_token_ultrafast: 3e-4,
      },
      "gpt-6-sol": rate(2e-6, 2e-7),
    });
    const savings = (speed: UsageSpeed) =>
      priceUsageWithCacheSavings(table, record("gpt-6-astra", null, speed)).cacheSavingsUsd!;
    const cost = (model: string, speed: UsageSpeed) =>
      priceUsageWithCacheSavings(table, record(model, null, speed)).costUsd;
    const standard = cost("gpt-6-astra", "standard");

    expect(cost("gpt-6-astra", "fast")).toBeCloseTo(2 * standard);
    expect(cost("gpt-6-astra", "ultrafast")).toBeCloseTo(6 * standard);
    expect(savings("ultrafast")).toBeCloseTo(6 * savings("standard"));
    expect(cost("gpt-6-sol", "ultrafast")).toBe(cost("gpt-6-sol", "standard"));
  });

  it("prices a request above the model's long-context threshold at its above-tier rates", () => {
    const table = parseRateTable({
      "claude-haiku-5-5": {
        input_cost_per_token: 1e-6,
        output_cost_per_token: 5e-6,
        cache_read_input_token_cost: 1e-7,
        cache_creation_input_token_cost: 1.25e-6,
        input_cost_per_token_above_100k_tokens: 2e-6,
        output_cost_per_token_above_100k_tokens: 7.5e-6,
        cache_read_input_token_cost_above_100k_tokens: 2e-7,
        cache_creation_input_token_cost_above_100k_tokens: 2.5e-6,
      },
      "gpt-6-sol": {
        ...rate(2e-6, 2e-7),
        input_cost_per_token_priority: 4e-6,
        output_cost_per_token_priority: 2e-5,
        cache_read_input_token_cost_priority: 4e-7,
        input_cost_per_token_above_272k_tokens_priority: 8e-6,
        output_cost_per_token_above_272k_tokens_priority: 3e-5,
        cache_read_input_token_cost_above_272k_tokens_priority: 8e-7,
      },
    });
    const longRequest = (
      model: string,
      speed: UsageSpeed,
      totals: { uncached: number; cacheRead: number; cacheWrite: number; output: number },
    ) => ({
      model,
      speed,
      reportedCostUsd: null,
      totals: {
        uncachedInputTokens: totals.uncached,
        cachedInputTokens: totals.cacheRead,
        cacheCreationTokens: totals.cacheWrite,
        outputTokens: totals.output,
        reasoningTokens: 0,
      },
    });

    // The Claude prompt is input + cache read + cache write: 120K, above the 100K tier.
    expect
      .soft(
        priceUsageWithCacheSavings(
          table,
          longRequest("claude-haiku-5-5", "standard", {
            uncached: 10_000,
            cacheRead: 100_000,
            cacheWrite: 10_000,
            output: 1_000,
          }),
        ).costUsd,
      )
      .toBeCloseTo(10_000 * 2e-6 + 100_000 * 2e-7 + 10_000 * 2.5e-6 + 1_000 * 7.5e-6, 12);
    expect(
      priceUsageWithCacheSavings(
        table,
        longRequest("gpt-6-sol", "fast", {
          uncached: 20_000,
          cacheRead: 280_000,
          cacheWrite: 0,
          output: 1_000,
        }),
      ).costUsd,
    ).toBeCloseTo(20_000 * 8e-6 + 280_000 * 8e-7 + 1_000 * 3e-5, 12);
  });

  it("treats tables as equal only when every key, alias, speed, cache rate and tier matches", () => {
    const opus = {
      ...rate(5e-6, 5e-7),
      cache_creation_input_token_cost: 6.25e-6,
      cache_creation_input_token_cost_above_1hr: 1e-5,
      input_cost_per_token_priority: 1e-5,
      output_cost_per_token_priority: 5e-5,
      input_cost_per_token_above_200k_tokens: 1e-5,
      output_cost_per_token_above_200k_tokens: 3.75e-5,
      input_cost_per_token_above_200k_tokens_priority: 2e-5,
      output_cost_per_token_above_200k_tokens_priority: 7.5e-5,
    };
    const shared = rate(2e-6, 2e-7);
    const base = {
      "anthropic/claude-opus-5-5": opus,
      "vertex_ai/claude-opus-5-5": opus,
      "vertex_ai/shared-model": shared,
      "bedrock/shared-model": shared,
      "gpt-6-sol": rate(2e-6),
    };
    const {
      input_cost_per_token_above_200k_tokens: _input,
      output_cost_per_token_above_200k_tokens: _output,
      input_cost_per_token_above_200k_tokens_priority: _priorityInput,
      output_cost_per_token_above_200k_tokens_priority: _priorityOutput,
      ...untiered
    } = opus;
    const { "vertex_ai/claude-opus-5-5": _vertex, ...withoutVertex } = base;
    const table = parseRateTable(base);

    expect(
      sameRateTable(table, parseRateTable(Object.fromEntries(Object.entries(base).toReversed()))),
    ).toBe(true);
    for (const changed of [
      withoutVertex,
      { ...base, "bedrock/shared-model": rate(2.5e-6, 2e-7) },
      {
        ...base,
        "anthropic/claude-opus-5-5": { ...opus, cache_creation_input_token_cost_above_1hr: 1.2e-5 },
      },
      { ...base, "gpt-6-sol": { ...rate(2e-6), cache_read_input_token_cost: 2e-7 } },
      { ...base, "anthropic/claude-opus-5-5": { ...opus, output_cost_per_token_priority: 6e-5 } },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...opus,
          input_cost_per_token_ultrafast: 3e-5,
          output_cost_per_token_ultrafast: 1.5e-4,
        },
      },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...opus,
          output_cost_per_token_above_200k_tokens_priority: 8e-5,
        },
      },
      {
        ...base,
        "anthropic/claude-opus-5-5": {
          ...untiered,
          input_cost_per_token_above_272k_tokens: 1e-5,
          output_cost_per_token_above_272k_tokens: 3.75e-5,
        },
      },
    ]) {
      expect(sameRateTable(table, parseRateTable(changed))).toBe(false);
    }
  });

  it("prices a bracketed context-tier variant at the base model's rate", () => {
    const table = parseRateTable({ "claude-fable-5-1": rate(1e-5, 2.5e-7) });

    expect(lookupRate(table, "claude-fable-5-1[1m]")).toEqual(
      lookupRate(table, "claude-fable-5-1"),
    );
    expect(lookupRate(table, "anthropic/Claude-Fable-5-1[1m]")).toBeNull();
  });

  it("adds a bare alias when every qualified entry has the same rate", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(1),
    });

    expect(lookupRate(table, "example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
  });

  it("applies a base-model price override to effort and context variants unless overridden directly", () => {
    const table = parseRateTable({});
    const overrides = createOverrideRateTable({
      "gemini-4-neon": {
        inputCostPerMillionTokens: 2,
        outputCostPerMillionTokens: 10,
        cacheReadCostPerMillionTokens: 0.2,
        cacheWriteCostPerMillionTokens: 2,
      },
      "gemini-4-neon-xhigh": {
        inputCostPerMillionTokens: 4,
        outputCostPerMillionTokens: 20,
        cacheReadCostPerMillionTokens: 0.4,
        cacheWriteCostPerMillionTokens: 4,
      },
    });

    expect(
      priceUsageWithCacheSavings(
        table,
        { ...record("gemini-4-neon-high"), rateModel: "gemini-4-neon" },
        overrides,
      ),
    ).toMatchObject({ costUsd: 14.2, costSource: "modelPriced" });
    expect(priceUsageWithCacheSavings(table, record("gemini-4-neon[1m]"), overrides)).toMatchObject(
      {
        costUsd: 14.2,
        costSource: "modelPriced",
      },
    );
    expect(
      priceUsageWithCacheSavings(
        table,
        { ...record("gemini-4-neon-xhigh"), rateModel: "gemini-4-neon" },
        overrides,
      ),
    ).toMatchObject({ costUsd: 28.4, costSource: "modelPriced" });
  });

  it("prices a name LiteLLM lists only as alias_of at its target's rate", () => {
    const table = parseRateTable({
      "gemini/gemini-4-helium": { alias_of: "gemini/gemini-helium" },
      "gemini/gemini-helium": rate(1.5e-6, 1.5e-7),
    });

    const target = lookupRate(table, "gemini/gemini-helium");
    expect(target).not.toBeNull();
    expect(lookupRate(table, "gemini/gemini-4-helium")).toEqual(target);
    expect(lookupRate(table, "gemini-4-helium")).toEqual(target);
  });

  it("leaves a bare name unpriced when an alias points at one of its conflicting entries", () => {
    const table = parseRateTable({
      "provider-a/example-model": rate(1),
      "provider-b/example-model": rate(2),
      "provider-c/example-model": { alias_of: "provider-a/example-model" },
    });

    expect(lookupRate(table, "provider-c/example-model")).toEqual(
      lookupRate(table, "provider-a/example-model"),
    );
    expect(lookupRate(table, "example-model")).toBeNull();
  });

  it("keeps a priced entry's bare name when aliases of it point at other prices", () => {
    const table = parseRateTable({
      "fireworks_ai/routers/kimi-latest": rate(2e-6),
      "azure_ai/kimi-latest": { alias_of: "azure_ai/kimi-k3" },
      "azure_ai/kimi-k3": rate(3e-6),
      "together_ai/kimi-latest": { alias_of: "together_ai/kimi-k3" },
      "together_ai/kimi-k3": rate(4e-6),
    });

    expect(lookupRate(table, "kimi-latest")).toEqual(
      lookupRate(table, "fireworks_ai/routers/kimi-latest"),
    );
    expect(lookupRate(table, "azure_ai/kimi-latest")).toEqual(
      lookupRate(table, "azure_ai/kimi-k3"),
    );
  });

  it("prices a bare name at the maker's alias_of rate over a reseller's price", () => {
    const resellers = { "fireworks_ai/routers/kimi-latest": rate(2e-6, 2e-7) };
    const makers = {
      "moonshot/kimi-latest": { alias_of: "moonshot/kimi-k3" },
      "moonshot/kimi-k3": rate(3e-6, 3e-7),
      short: { alias_of: "kimi-latest" },
      "moonshot/direct-model": rate(5e-6),
      "zai/direct-model": { alias_of: "moonshot/kimi-k3" },
    };

    for (const document of [
      { ...resellers, ...makers },
      { ...makers, ...resellers },
    ]) {
      const table = parseRateTable(document);
      const maker = lookupRate(table, "moonshot/kimi-k3");
      expect(lookupRate(table, "kimi-latest")).toEqual(maker);
      expect(lookupRate(table, "short")).toEqual(maker);
      expect(lookupRate(table, "direct-model")?.inputCostPerToken).toBe(5e-6);
    }

    // kimi-k3 is corrected first, which makes the makers disagree on kimi-latest: the reseller's price stays.
    const disagreeing = parseRateTable({
      "fireworks_ai/kimi-latest": rate(5e-6),
      "fireworks_ai/kimi-k3": rate(2e-6),
      "moonshot/kimi-v3": rate(3e-6),
      "moonshot/kimi-k3": { alias_of: "moonshot/kimi-v3" },
      "moonshot/kimi-latest": { alias_of: "kimi-k3" },
      "zai/kimi-latest": { alias_of: "fireworks_ai/kimi-k3" },
      short: { alias_of: "kimi-latest" },
    });
    expect(lookupRate(disagreeing, "kimi-k3")?.inputCostPerToken).toBe(3e-6);
    expect(lookupRate(disagreeing, "kimi-latest")?.inputCostPerToken).toBe(5e-6);
    expect(lookupRate(disagreeing, "short")?.inputCostPerToken).toBe(5e-6);

    // Corrections that depend on each other keep the resellers' prices, whatever else the table holds.
    const circular = {
      "fireworks_ai/kimi-latest": rate(5e-6),
      "fireworks_ai/kimi-k3": rate(2e-6),
      "moonshot/kimi-k3": { alias_of: "kimi-latest" },
      "moonshot/kimi-latest": { alias_of: "kimi-k3" },
      "zai/kimi-latest": { alias_of: "fireworks_ai/kimi-k3" },
      short: { alias_of: "kimi-latest" },
    };
    for (const document of [circular, { ...circular, "reseller/unrelated": rate(7e-6) }]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "kimi-latest")?.inputCostPerToken).toBe(5e-6);
      expect(lookupRate(table, "kimi-k3")?.inputCostPerToken).toBe(2e-6);
      expect(lookupRate(table, "short")?.inputCostPerToken).toBe(5e-6);
    }
  });

  it("prices a bare name at the model maker's rate when a reseller marks it up", () => {
    const reseller = { "kyma/gemini-4-argon": rate(5.4e-6) };
    const makers = {
      "gemini/gemini-4-argon": rate(2e-6, 1e-7),
      "vertex_ai/gemini-4-argon": rate(2e-6, 1e-7),
    };

    for (const document of [
      { ...reseller, ...makers },
      { ...makers, ...reseller },
    ]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "gemini-4-argon")).toEqual(
        lookupRate(table, "gemini/gemini-4-argon"),
      );
    }
  });

  it("resolves LiteLLM alias_of entries, chained aliases, and first-party bare aliases while ignoring cycles", () => {
    const table = parseRateTable({
      "gemini/gemini-helium": {
        ...rate(1.5e-6, 7.5e-8),
        input_cost_per_token_priority: 2.7e-6,
        output_cost_per_token_priority: 13.5e-6,
        cache_read_input_token_cost_priority: 1.35e-7,
      },
      "gemini/gemini-4-helium": { alias_of: "gemini/gemini-helium" },
      "gemini-helium-latest": { alias_of: "gemini-4-helium" },
      "claude-opus-5-5": rate(4e-6, 2e-7),
      "claude-opus-latest": { alias_of: "claude-opus-5-5" },
      "cycle-a": { alias_of: "cycle-b" },
      "cycle-b": { alias_of: "cycle-a" },
      "dangling-alias": { alias_of: "missing-model" },
    });

    const helium = lookupRate(table, "gemini/gemini-helium");
    expect(helium).not.toBeNull();
    expect(lookupRate(table, "gemini/gemini-4-helium")).toEqual(helium);
    expect(lookupRate(table, "gemini-4-helium")).toEqual(helium);
    expect(lookupRate(table, "gemini-helium")).toEqual(helium);
    expect(lookupRate(table, "gemini-helium-latest")).toEqual(helium);
    expect(lookupRate(table, "claude-opus-latest")).toEqual(lookupRate(table, "claude-opus-5-5"));
    expect(lookupRate(table, "cycle-a")).toBeNull();
    expect(lookupRate(table, "dangling-alias")).toBeNull();
  });

  it("parses LiteLLM tiered_pricing entries into base rates and context tiers", () => {
    const table = parseRateTable({
      "dashscope/qwen3.6-plus": {
        tiered_pricing: [
          {
            range: [0, 256_000],
            input_cost_per_token: 5e-7,
            output_cost_per_token: 3e-6,
            explicit_cache_read_input_token_cost: 5e-8,
            cache_creation_input_token_cost: 6.25e-7,
          },
          {
            range: [256_000, 1_000_000],
            input_cost_per_token: 2e-6,
            output_cost_per_token: 6e-6,
            explicit_cache_read_input_token_cost: 2e-7,
            cache_creation_input_token_cost: 2.5e-6,
          },
        ],
      },
      "reseller/qwen3.6-plus": rate(9e-7, 9e-8),
      "exa_ai/search": {
        tiered_pricing: [{ input_cost_per_query: 0.005, max_results_range: [0, 25] }],
      },
    });

    const shortPrompt = {
      model: "qwen3.6-plus",
      speed: "standard" as const,
      reportedCostUsd: null,
      totals: {
        uncachedInputTokens: 10_000,
        cachedInputTokens: 10_000,
        cacheCreationTokens: 0,
        outputTokens: 1_000,
        reasoningTokens: 0,
      },
    };
    const longPrompt = {
      ...shortPrompt,
      totals: {
        uncachedInputTokens: 10_000,
        cachedInputTokens: 290_000,
        cacheCreationTokens: 0,
        outputTokens: 1_000,
        reasoningTokens: 0,
      },
    };

    expect(priceUsageWithCacheSavings(table, shortPrompt).costUsd).toBeCloseTo(
      10_000 * 5e-7 + 10_000 * 5e-8 + 1_000 * 3e-6,
      12,
    );
    expect(priceUsageWithCacheSavings(table, longPrompt).costUsd).toBeCloseTo(
      10_000 * 2e-6 + 290_000 * 2e-7 + 1_000 * 6e-6,
      12,
    );
    expect(lookupRate(table, "exa_ai/search")).toBeNull();
  });

  it("fills omitted cache rates when merging reseller bare aliases and scopes DashScope first-party precedence to Qwen", () => {
    const document = {
      "gmi/anthropic/claude-opus-4": {
        input_cost_per_token: 1.5e-5,
        output_cost_per_token: 7.5e-5,
      },
      "vercel_ai_gateway/anthropic/claude-opus-4": {
        input_cost_per_token: 1.5e-5,
        output_cost_per_token: 7.5e-5,
        cache_read_input_token_cost: 1.5e-6,
        cache_creation_input_token_cost: 1.875e-5,
      },
      "provider-a/conflicting-cache": rate(2e-6, 1e-7),
      "provider-b/conflicting-cache": rate(2e-6, 3e-7),
      "zai/glm-5.3": rate(1.4e-6, 2.6e-7),
      "kyma/glm-5.3": rate(2e-6, 4e-7),
      "deepseek/deepseek-v4-pro": rate(1.32e-6, 4.4e-8),
      "dashscope/deepseek-v4-pro": rate(2e-6, 2e-7),
    };
    const forward = parseRateTable(document);
    const reversed = parseRateTable(Object.fromEntries(Object.entries(document).toReversed()));

    expect(sameRateTable(forward, reversed)).toBe(true);
    expect(lookupRate(forward, "claude-opus-4")).toEqual(
      lookupRate(forward, "vercel_ai_gateway/anthropic/claude-opus-4"),
    );
    expect(lookupRate(forward, "conflicting-cache")).toBeNull();
    expect(lookupRate(forward, "glm-5.3")).toEqual(lookupRate(forward, "zai/glm-5.3"));
    expect(lookupRate(forward, "deepseek-v4-pro")).toEqual(
      lookupRate(forward, "deepseek/deepseek-v4-pro"),
    );
  });

  it("prices Z.AI, Moonshot and MiniMax bare names at the maker's rate when resellers disagree", () => {
    const resellers = {
      "kyma/glm-5.3": rate(1.178e-6),
      "together_ai/zai-org/GLM-5.3": rate(1.26e-6),
      "kyma/kimi-k3.1-pro": rate(2.7e-6),
      "azure_ai/kimi-k3.1-pro": rate(2.3e-6),
      "kyma/minimax-m3.1-flash": rate(2.025e-7),
      "refuseless/minimax-m3.1-flash": rate(5e-8),
    };
    const makers = {
      "zai/glm-5.3": rate(1.4e-6),
      "moonshot/kimi-k3.1-pro": rate(2e-6),
      "minimax/MiniMax-M3.1-Flash": rate(1.5e-7),
    };

    for (const document of [
      { ...resellers, ...makers },
      { ...makers, ...resellers },
    ]) {
      const table = parseRateTable(document);
      expect(lookupRate(table, "glm-5.3")).toEqual(lookupRate(table, "zai/glm-5.3"));
      expect(lookupRate(table, "kimi-k3.1-pro")).toEqual(
        lookupRate(table, "moonshot/kimi-k3.1-pro"),
      );
      expect(lookupRate(table, "minimax-m3.1-flash")).toEqual(
        lookupRate(table, "minimax/MiniMax-M3.1-Flash"),
      );
    }
  });
});
