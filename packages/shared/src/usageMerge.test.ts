import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  USAGE_CONTRACT_VERSION,
  USAGE_MERGE_COMPATIBLE_SINCE,
  UsageSummary,
  type UsageBucket,
  type UsageDay,
  type UsageProviderKind,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { cacheHitRate, mergeUsage, usageModelGroup, type EnvironmentUsage } from "./usageMerge.ts";

const decodeSummary = Schema.decodeUnknownSync(UsageSummary);

function bucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: "2026-08-07" as UsageDay,
    provider: "claude",
    model: "claude-fable-5",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 10,
    cacheSavingsUsd: 2,
    costSource: "modelPriced",
    records: 5,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function summary(
  buckets: readonly UsageBucket[],
  sources: readonly {
    provider: UsageProviderKind;
    hostId: string;
    homePath: string;
    volumeId?: string;
    physicalSourceId?: string;
    distinctSessions?: number;
  }[],
  contractVersion: number = USAGE_CONTRACT_VERSION,
): UsageSummary {
  return {
    contractVersion,
    readAt: "2026-08-07T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-08-01" as UsageDay,
    untilDay: "2026-08-31" as UsageDay,
    buckets,
    sources: sources.map((source) => ({
      fingerprint: {
        hostId: source.hostId,
        provider: source.provider,
        resolvedHomePath: source.homePath,
        volumeId: source.volumeId ?? `vol-${source.hostId}`,
        ...(source.physicalSourceId === undefined
          ? {}
          : { physicalSourceId: source.physicalSourceId }),
      },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: source.distinctSessions ?? 1,
      message: null,
    })),
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 1,
  };
}

function environment(id: string, usageSummary: UsageSummary, label = id): EnvironmentUsage {
  return { environmentId: id as EnvironmentId, label, summary: usageSummary };
}

describe("mergeUsage", () => {
  it("counts Codex account subtotals once across shared sources", () => {
    const source = { provider: "codex" as const, hostId: "host", homePath: "/codex" };
    const usageBucket = bucket({
      provider: "codex",
      sourcePath: source.homePath,
      codexAccounts: [
        {
          instanceId: ProviderInstanceId.make("codex"),
          totalTokens: 725,
          costUsd: 6,
          records: 3,
          unpricedRecords: 0,
        },
        { instanceId: null, totalTokens: 435, costUsd: 4, records: 2, unpricedRecords: 0 },
      ],
    });
    const shared = summary([usageBucket], [source]);
    const merged = mergeUsage(
      [environment("one", shared), environment("two", summary([usageBucket], [source]))],
      USAGE_CONTRACT_VERSION,
    );
    expect(merged.totalTokens).toBe(1160);
    expect(
      merged.codexAccounts.map(({ instanceId, totalTokens }) => [instanceId, totalTokens]),
    ).toEqual([
      ["codex", 725],
      [null, 435],
    ]);
  });

  it("distinguishes missing rates from zero savings across servers", () => {
    const reported = bucket({ costSource: "providerReported", cacheSavingsUsd: 0 });
    const costs = (...buckets: UsageBucket[]) =>
      mergeUsage(
        buckets.map((b, index) => {
          const hostId = String(index);
          return environment(
            hostId,
            summary([b], [{ provider: "claude", hostId, homePath: "/a" }]),
          );
        }),
        USAGE_CONTRACT_VERSION,
      ).costQuality;

    expect(costs(reported).cacheSavingsStatus).toBe("unavailable");
    expect(costs({ ...reported, pricedCachedInputTokens: 1000 })).toMatchObject({
      cacheSavingsUsd: 0,
      cacheSavingsStatus: "complete",
    });
    expect(costs(bucket(), { ...reported, pricedCachedInputTokens: 0 })).toMatchObject({
      cacheSavingsUsd: 2,
      cacheSavingsStatus: "partial",
    });

    const split = { input: 4, cacheRead: 1, cacheWrite: 1, output: 4 };
    expect(costs(bucket({ categoryCostUsd: split })).cacheSavingsStatus).toBe("complete");
    // An older server's mixed bucket: model-priced records split by category beside an unsplit charge.
    const mixed = bucket({ categoryCostUsd: { ...split, output: 1 } });
    expect(costs(mixed).cacheSavingsStatus).toBe("partial");
  });

  it("counts a shared transcript directory once", () => {
    const shared = { provider: "claude" as const, hostId: "mac", homePath: "/home/theo/.claude" };
    const merged = mergeUsage(
      [
        environment("env-a", summary([bucket()], [shared])),
        environment("env-b", summary([bucket()], [shared])),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(10);
    expect(merged.records).toBe(5);
    expect(merged.sessions).toBe(1);
    expect(merged.duplicateSources).toHaveLength(1);
    expect(merged.contributingEnvironments).toEqual(["env-a"]);
  });

  it("drops only the duplicated provider, keeping the environment's other one", () => {
    const sharedClaude = {
      provider: "claude" as const,
      hostId: "mac",
      homePath: "/home/theo/.claude",
    };
    const merged = mergeUsage(
      [
        environment("env-a", summary([bucket()], [sharedClaude])),
        environment(
          "env-b",
          summary(
            [bucket(), bucket({ provider: "codex", model: "gpt-5.6-sol", costUsd: 4 })],
            [sharedClaude, { provider: "codex", hostId: "mac", homePath: "/home/theo/.codex" }],
          ),
        ),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(14);
    expect(merged.providers.map((provider) => provider.provider).sort()).toEqual([
      "claude",
      "codex",
    ]);
    expect(
      Object.fromEntries(
        merged.providers.map((provider) => [provider.provider, cacheHitRate(provider.tokens)]),
      ),
    ).toEqual({ claude: 1000 / 1110, codex: 1000 / 1110 });
    expect(merged.sessions).toBe(2);
    expect(
      Object.fromEntries(
        merged.providers.map((provider) => [provider.provider, provider.sessions]),
      ),
    ).toEqual({ claude: 1, codex: 1 });
  });

  it("counts overlapping provider roots once while keeping each environment's unique root", () => {
    const source = (homePath: string) => ({
      provider: "opencode" as const,
      hostId: "host",
      homePath,
    });
    const usage = (sourcePath: string, costUsd: number) =>
      bucket({ provider: "opencode", sourcePath, costUsd });
    const merged = mergeUsage(
      [
        environment(
          "env-a",
          summary([usage("/shared", 10), usage("/a", 2)], [source("/shared"), source("/a")]),
        ),
        environment(
          "env-b",
          summary([usage("/shared", 10), usage("/b", 3)], [source("/shared"), source("/b")]),
        ),
      ],
      USAGE_CONTRACT_VERSION,
    );
    expect(merged.costUsd).toBe(15);
    expect(merged.sessions).toBe(3);
  });

  it("uses the newest scan when environments share the same transcript directory", () => {
    const source = { provider: "claude" as const, hostId: "mac", homePath: "/home/theo/.claude" };
    const environments = [
      environment("env-a", summary([bucket({ costUsd: 4, records: 2 })], [source])),
      environment("env-b", {
        ...summary([bucket()], [source]),
        readAt: "2026-08-07T01:00:00.000Z",
      }),
    ];

    for (const ordered of [environments, environments.toReversed()]) {
      const merged = mergeUsage(ordered, USAGE_CONTRACT_VERSION);
      expect(merged.costUsd).toBe(10);
      expect(merged.records).toBe(5);
      expect(merged.sessions).toBe(1);
      expect(merged.contributingEnvironments).toEqual(["env-b"]);
      expect(merged.duplicateSources).toEqual(["env-a: /home/theo/.claude"]);
    }
  });

  it("prefers a complete scan over a newer partial scan of the same directory", () => {
    const source = { provider: "claude" as const, hostId: "mac", homePath: "/home/theo/.claude" };
    const incomplete = summary([bucket({ costUsd: 4, records: 2 })], [source]);
    const partial = environment("new", {
      ...incomplete,
      readAt: "2026-08-07T01:00:00.000Z",
      sources: incomplete.sources.map((entry) => ({ ...entry, status: "partial" as const })),
    });
    const complete = environment("old", summary([bucket()], [source]));

    for (const ordered of [
      [partial, complete],
      [complete, partial],
    ]) {
      const merged = mergeUsage(ordered, USAGE_CONTRACT_VERSION);
      expect(merged.costUsd).toBe(10);
      expect(merged.contributingEnvironments).toEqual(["old"]);
      expect(merged.duplicateSources).toEqual(["new: /home/theo/.claude"]);
    }
    expect(mergeUsage([partial], USAGE_CONTRACT_VERSION).costUsd).toBe(4);
  });

  it("keeps new cells from a later partial scan without recounting older cells", () => {
    const source = { provider: "claude" as const, hostId: "mac", homePath: "/home/theo/.claude" };
    const complete = environment(
      "old",
      summary([bucket()], [source], USAGE_MERGE_COMPATIBLE_SINCE),
    );
    const partialSummary = summary(
      [
        bucket({ sourcePath: source.homePath, costUsd: 4, records: 2 }),
        bucket({
          day: "2026-08-08" as UsageDay,
          sourcePath: source.homePath,
          costUsd: 3,
          records: 1,
        }),
      ],
      [{ ...source, distinctSessions: 2 }],
    );
    const partial = environment("new", {
      ...partialSummary,
      readAt: "2026-08-08T01:00:00.000Z",
      sources: partialSummary.sources.map((entry) => ({ ...entry, status: "partial" as const })),
    });

    for (const ordered of [
      [complete, partial],
      [partial, complete],
    ]) {
      const merged = mergeUsage(ordered, USAGE_CONTRACT_VERSION);
      expect(merged.costUsd).toBe(13);
      expect(merged.records).toBe(6);
      expect(merged.sessions).toBe(2);
      expect(merged.daily.map(({ day, costUsd }) => [day, costUsd])).toEqual([
        ["2026-08-07", 10],
        ["2026-08-08", 3],
      ]);
      expect(merged.contributingEnvironments).toEqual(
        ordered.map(({ environmentId }) => environmentId),
      );
      expect(merged.duplicateSources).toEqual(["new: /home/theo/.claude"]);
    }

    const filtered = environment("new", {
      ...partial.summary,
      modelFilter: { exclude: [{ model: "claude-fable-5" }] },
    });
    const merged = mergeUsage([complete, filtered], USAGE_CONTRACT_VERSION);
    expect(merged.costUsd).toBe(10);
    expect(merged.sessions).toBe(1);
  });

  it("identifies an environment reporting an older contract version", () => {
    const merged = mergeUsage(
      [
        environment(
          "env-a",
          summary([bucket()], [{ provider: "claude", hostId: "mac", homePath: "/a" }]),
        ),
        environment(
          "env-b",
          summary(
            [bucket()],
            [{ provider: "claude", hostId: "linux", homePath: "/b" }],
            USAGE_MERGE_COMPATIBLE_SINCE - 1,
          ),
        ),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(10);
    expect(merged.contractMismatches).toEqual([
      {
        environmentId: "env-b",
        direction: "serverBehind",
        contractVersion: USAGE_MERGE_COMPATIBLE_SINCE - 1,
      },
    ]);
  });

  it("keeps known usage when newer providers and bucket variants cannot be decoded", () => {
    const known = summary([bucket()], [{ provider: "claude", hostId: "mac", homePath: "/a" }]);
    const decoded = decodeSummary({
      ...known,
      buckets: [
        ...known.buckets,
        { ...bucket(), provider: "future-provider", costUsd: 100 },
        { ...bucket(), costSource: "future-pricing", costUsd: 200 },
      ],
      sources: [
        ...known.sources,
        {
          ...known.sources[0],
          fingerprint: {
            ...known.sources[0]?.fingerprint,
            provider: "future-provider",
          },
        },
      ],
    });
    expect(decoded).toEqual(known);
    const merged = mergeUsage([environment("env-a", decoded)], USAGE_CONTRACT_VERSION);
    expect(merged.costUsd).toBe(10);
    expect(merged.totalTokens).toBe(1160);
    expect(merged.contractMismatches).toEqual([]);
  });

  it("keeps two machines apart when hostname and home path collide", () => {
    const shape = { provider: "claude" as const, hostId: "mac", homePath: "/Users/theo/.claude" };
    const merged = mergeUsage(
      [
        environment("env-a", summary([bucket()], [{ ...shape, volumeId: "16777220:1234" }])),
        environment("env-b", summary([bucket()], [{ ...shape, volumeId: "16777221:9999" }])),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(20);
    expect(merged.duplicateSources).toHaveLength(0);
  });

  describe("one directory seen from both sides of a Windows and WSL boundary", () => {
    // Fingerprints the reporter captured for one NTFS directory, read natively by
    // Windows and through the drvfs mount by WSL. Path and dev:ino both differ.
    const physicalSourceId = "physical-claude-projects";
    const windows = {
      provider: "claude" as const,
      hostId: "MainPC",
      homePath: "C:\\Users\\user\\.claude\\projects",
      volumeId: "1280555009:3659174697951285",
      physicalSourceId,
      distinctSessions: 142,
    };
    const wsl = {
      provider: "claude" as const,
      hostId: "MainPC",
      homePath: "/mnt/c/Users/user/.claude/projects",
      volumeId: "112:3659174697951287",
      physicalSourceId,
      distinctSessions: 142,
    };

    it("counts it once, whichever scan is newer", () => {
      const environments = [
        environment(
          "windows",
          summary([bucket({ sourcePath: windows.homePath, records: 22433 })], [windows]),
        ),
        environment("wsl", {
          ...summary([bucket({ sourcePath: wsl.homePath, records: 22432 })], [wsl]),
          readAt: "2026-08-07T00:05:00.000Z",
        }),
      ];

      for (const ordered of [environments, environments.toReversed()]) {
        const merged = mergeUsage(ordered, USAGE_CONTRACT_VERSION);
        expect(merged.sessions).toBe(142);
        expect(merged.records).toBe(22432);
        expect(merged.costUsd).toBe(10);
        expect(merged.contributingEnvironments).toEqual(["wsl"]);
        expect(merged.duplicateSources).toEqual([`windows: ${windows.homePath}`]);
      }
    });
  });

  describe("per-environment totals", () => {
    it("aggregates totals, shares, sessions, and provider splits sorted by cost then tokens then label", () => {
      const macClaude = {
        provider: "claude" as const,
        hostId: "mac",
        homePath: "/Users/dev/.claude",
        distinctSessions: 3,
      };
      const macCodex = {
        provider: "codex" as const,
        hostId: "mac",
        homePath: "/Users/dev/.codex",
        distinctSessions: 2,
      };
      const winClaude = {
        provider: "claude" as const,
        hostId: "win",
        homePath: "C:\\Users\\dev\\.claude",
        distinctSessions: 4,
      };
      const linuxCodex = {
        provider: "codex" as const,
        hostId: "linux-a",
        homePath: "/home/dev/.codex",
        distinctSessions: 1,
      };
      const boxCodex = {
        provider: "codex" as const,
        hostId: "linux-b",
        homePath: "/home/box/.codex",
        distinctSessions: 1,
      };

      const merged = mergeUsage(
        [
          environment(
            "env-linux",
            summary(
              [
                bucket({
                  provider: "codex",
                  model: "gpt-5.4",
                  sourcePath: linuxCodex.homePath,
                  costUsd: 0,
                  records: 2,
                  unpricedRecords: 2,
                }),
              ],
              [linuxCodex],
            ),
            "Zeta Linux",
          ),
          environment(
            "env-mac",
            summary(
              [
                bucket({
                  provider: "claude",
                  sourcePath: macClaude.homePath,
                  costUsd: 12,
                  records: 3,
                }),
                bucket({
                  provider: "codex",
                  model: "gpt-5.4",
                  sourcePath: macCodex.homePath,
                  costUsd: 8,
                  records: 2,
                }),
              ],
              [macClaude, macCodex],
            ),
            "Mac",
          ),
          environment(
            "env-box",
            summary(
              [
                bucket({
                  provider: "codex",
                  model: "gpt-5.4",
                  sourcePath: boxCodex.homePath,
                  costUsd: 0,
                  records: 2,
                  unpricedRecords: 2,
                }),
              ],
              [boxCodex],
            ),
            "Alpha Box",
          ),
          environment(
            "env-win",
            summary(
              [
                bucket({
                  provider: "claude",
                  sourcePath: winClaude.homePath,
                  costUsd: 30,
                  records: 6,
                }),
              ],
              [winClaude],
            ),
            "Windows",
          ),
        ],
        USAGE_CONTRACT_VERSION,
      );

      expect(merged.environments.map((entry) => entry.label)).toEqual([
        "Windows",
        "Mac",
        "Alpha Box",
        "Zeta Linux",
      ]);

      const [win, mac, alphaBox] = merged.environments;
      expect(win).toMatchObject({
        environmentId: "env-win",
        label: "Windows",
        costUsd: 30,
        totalTokens: 1160,
        records: 6,
        unpricedRecords: 0,
        unpricedTokens: 0,
        sessions: 4,
        costShare: 30 / 50,
        tokenShare: 1160 / (1160 * 5),
      });
      expect(win?.byProvider.get("claude")).toEqual({ costUsd: 30, totalTokens: 1160 });
      expect(win?.byProvider.size).toBe(1);

      expect(mac).toMatchObject({
        environmentId: "env-mac",
        label: "Mac",
        costUsd: 20,
        totalTokens: 2320,
        records: 5,
        unpricedRecords: 0,
        unpricedTokens: 0,
        sessions: 5,
        costShare: 20 / 50,
        tokenShare: 2320 / (1160 * 5),
      });
      expect(mac?.byProvider.get("claude")).toEqual({ costUsd: 12, totalTokens: 1160 });
      expect(mac?.byProvider.get("codex")).toEqual({ costUsd: 8, totalTokens: 1160 });

      expect(alphaBox).toMatchObject({
        environmentId: "env-box",
        costUsd: 0,
        totalTokens: 1160,
        records: 2,
        unpricedRecords: 2,
        unpricedTokens: 1160,
        sessions: 1,
        costShare: 0,
        tokenShare: 1160 / (1160 * 5),
      });
    });

    it("counts shared sources once on the winning environment and keeps empty results empty", () => {
      expect(mergeUsage([], USAGE_CONTRACT_VERSION).environments).toEqual([]);

      const sharedClaude = {
        provider: "claude" as const,
        hostId: "mac",
        homePath: "/Users/dev/.claude",
        distinctSessions: 3,
      };
      const localCodex = {
        provider: "codex" as const,
        hostId: "win",
        homePath: "C:\\Users\\dev\\.codex",
        distinctSessions: 2,
      };

      const winnerSummary = {
        ...summary(
          [bucket({ provider: "claude", sourcePath: sharedClaude.homePath, costUsd: 15 })],
          [sharedClaude],
        ),
        readAt: "2026-08-07T02:00:00.000Z",
      };
      const loserWithExtra = summary(
        [
          bucket({ provider: "claude", sourcePath: sharedClaude.homePath, costUsd: 15 }),
          bucket({ provider: "codex", sourcePath: localCodex.homePath, costUsd: 5 }),
        ],
        [sharedClaude, localCodex],
      );
      const loserOnlyShared = summary(
        [bucket({ provider: "claude", sourcePath: sharedClaude.homePath, costUsd: 15 })],
        [sharedClaude],
      );

      const merged = mergeUsage(
        [
          environment("env-loser-only", loserOnlyShared, "Duplicate"),
          environment("env-loser-extra", loserWithExtra, "Windows"),
          environment("env-winner", winnerSummary, "Mac"),
        ],
        USAGE_CONTRACT_VERSION,
      );

      expect(merged.environments.map((entry) => entry.environmentId)).toEqual([
        "env-winner",
        "env-loser-extra",
      ]);
      expect(merged.environments[0]).toMatchObject({
        label: "Mac",
        costUsd: 15,
        totalTokens: 1160,
        sessions: 3,
        costShare: 15 / 20,
        tokenShare: 0.5,
      });
      expect(merged.environments[1]).toMatchObject({
        label: "Windows",
        costUsd: 5,
        totalTokens: 1160,
        sessions: 2,
        costShare: 5 / 20,
        tokenShare: 0.5,
      });
      expect([...(merged.environments[1]?.byProvider.keys() ?? [])]).toEqual(["codex"]);
    });

    it("breaks cost ties by descending tokens and includes session-only environments", () => {
      const heavy = {
        provider: "claude" as const,
        hostId: "heavy",
        homePath: "/heavy",
        distinctSessions: 1,
      };
      const light = {
        provider: "claude" as const,
        hostId: "light",
        homePath: "/light",
        distinctSessions: 1,
      };
      const sessionOnly = {
        provider: "claude" as const,
        hostId: "idle",
        homePath: "/idle",
        distinctSessions: 2,
      };

      const merged = mergeUsage(
        [
          environment(
            "env-light",
            summary([bucket({ sourcePath: light.homePath, costUsd: 10 })], [light]),
            "A Light",
          ),
          environment(
            "env-heavy",
            summary(
              [
                bucket({
                  sourcePath: heavy.homePath,
                  costUsd: 10,
                  totals: {
                    uncachedInputTokens: 2000,
                    cachedInputTokens: 0,
                    cacheCreationTokens: 0,
                    outputTokens: 500,
                    reasoningTokens: 0,
                  },
                }),
              ],
              [heavy],
            ),
            "Z Heavy",
          ),
          environment("env-idle", summary([], [sessionOnly]), "Idle"),
        ],
        USAGE_CONTRACT_VERSION,
      );

      expect(merged.environments.map((entry) => entry.label)).toEqual([
        "Z Heavy",
        "A Light",
        "Idle",
      ]);
      expect(merged.environments[2]).toMatchObject({
        environmentId: "env-idle",
        costUsd: 0,
        totalTokens: 0,
        sessions: 2,
        costShare: 0,
        tokenShare: 0,
      });
    });
  });
});

describe("cacheHitRate", () => {
  it("computes hit rate for folded thread totals and keeps absent or zero input unreported", () => {
    expect(
      cacheHitRate({
        inputTokens: 100_000,
        cachedInputTokens: 75_000,
        cacheCreationTokens: 15_000,
      }),
    ).toBe(0.75);
    expect(cacheHitRate({ inputTokens: 100_000, cachedInputTokens: 0 })).toBe(0);
    expect(
      cacheHitRate({
        inputTokens: 100_000,
        cachedInputTokens: 30_000,
        cacheReportedInputTokens: 60_000,
      }),
    ).toBe(0.5);
    expect(cacheHitRate({ inputTokens: 100_000 })).toBeNull();
    expect(cacheHitRate({ cachedInputTokens: 50_000 })).toBeNull();
    expect(cacheHitRate({ inputTokens: 0, cachedInputTokens: 0 })).toBeNull();
    expect(cacheHitRate({})).toBeNull();
  });

  it("computes hit rate for split usage-page totals including cache writes, and no cache traffic as unreported", () => {
    expect(
      cacheHitRate({
        uncachedInputTokens: 20_000,
        cachedInputTokens: 60_000,
        cacheCreationTokens: 20_000,
      }),
    ).toBe(0.6);
    expect(
      cacheHitRate({
        uncachedInputTokens: 50_000,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
      }),
    ).toBeNull();
    expect(
      cacheHitRate({
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
      }),
    ).toBeNull();
    expect(
      cacheHitRate({
        uncachedInputTokens: undefined,
        cachedInputTokens: 10_000,
        cacheCreationTokens: 5_000,
      }),
    ).toBeNull();
  });
});

describe("usageModelGroup", () => {
  it("groups effort, thinking, context, date, and routing variants while keeping distinct models separate", () => {
    expect(usageModelGroup("antigravity", "gemini-4-neon")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-4-neon-xhigh")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-4-neon-high")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-4-neon-h")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-neon-xhigh")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-helium-minimal")).toBe("gemini-4-helium");
    expect(usageModelGroup("antigravity", "gemini-pro-orchestrator-neon")).toBe("gemini-4-neon");
    expect(usageModelGroup("antigravity", "gemini-pro-orchestrator-helium")).toBe(
      "gemini-4-helium",
    );
    expect(usageModelGroup("antigravity", "gemini-pro-orchestrator-hydrogen")).toBe(
      "gemini-4-hydrogen",
    );
    expect(usageModelGroup("antigravity", "gemini-pro-orchestrator-carbon")).toBe(
      "gemini-4-carbon",
    );
    expect(usageModelGroup("antigravity", "gemini-pro-agent")).toBe("gemini-3.1-pro-preview");
    expect(usageModelGroup("antigravity", "gemini-3.1-pro-low")).toBe("gemini-3.1-pro-preview");
    expect(usageModelGroup("antigravity", "gemini-4-hydrogen-tiered-high")).toBe(
      "gemini-4-hydrogen",
    );
    expect(usageModelGroup("antigravity", "gemini-3-flash-a")).toBe("gemini-3.5-flash");
    expect(usageModelGroup("antigravity", "claude-opus-5-5-high")).toBe("claude-opus-5-5");
    expect(usageModelGroup("antigravity", "glm-4.7-h")).toBe("glm-4.7-h");
    expect(usageModelGroup("antigravity", "gemini-2.5-flash-lite")).toBe("gemini-2.5-flash-lite");

    expect(usageModelGroup("cursor", "claude-4.6-opus-thinking-high-fast")).toBe("claude-opus-4-6");
    expect(usageModelGroup("cursor", "claude-fable-5.2-high")).toBe("claude-fable-5-2");
    expect(usageModelGroup("cursor", "cursor-claude-sonnet-4-6-max-fast")).toBe(
      "claude-sonnet-4-6",
    );
    expect(usageModelGroup("cursor", "gpt-5.1-codex-max-high-fast")).toBe("gpt-5.1-codex-max");
    expect(usageModelGroup("cursor", "grok-4-fast")).toBe("grok-4-fast");

    expect(usageModelGroup("claude", "claude-opus-4-6[1m]")).toBe("claude-opus-4-6");
    expect(usageModelGroup("claude", "claude-haiku-4-5-20251001")).toBe("claude-haiku-4-5");
    expect(usageModelGroup("claude", "claude-sonnet-4-5@20250929[1m]")).toBe("claude-sonnet-4-5");
    expect(usageModelGroup("claude", "claude-3-5-sonnet-20241022")).toBe("claude-3-5-sonnet");

    expect(usageModelGroup("codex", "gpt-6.2-sol")).toBe("gpt-6.2-sol");
    expect(usageModelGroup("codex", "gpt-6.2-astra")).toBe("gpt-6.2-astra");
    expect(usageModelGroup("codex", "gpt-5.3-codex-spark")).toBe("gpt-5.3-codex-spark");
    expect(usageModelGroup("codex", "gpt-5.1-codex-max")).toBe("gpt-5.1-codex-max");
    expect(usageModelGroup("codex", "gpt-5.4-xhigh")).toBe("gpt-5.4");

    expect(usageModelGroup("pi", "anthropic/claude-opus-4-6-thinking")).toBe(
      "anthropic/claude-opus-4-6",
    );
    expect(usageModelGroup("pi", "Tools/summaries")).toBe("Tools/summaries");
  });

  it("merges grouped variants into one ModelTotals row with per-variant breakdowns", () => {
    const ag = { provider: "antigravity" as const, hostId: "mac", homePath: "/ag" };
    const codex = { provider: "codex" as const, hostId: "mac", homePath: "/codex" };
    const merged = mergeUsage(
      [
        environment(
          "env-a",
          summary(
            [
              bucket({
                provider: "antigravity",
                model: "gemini-4-neon",
                sourcePath: ag.homePath,
                costUsd: 6,
                records: 3,
              }),
              bucket({
                provider: "antigravity",
                model: "gemini-4-neon-xhigh",
                sourcePath: ag.homePath,
                costUsd: 9,
                records: 4,
              }),
              bucket({
                provider: "antigravity",
                model: "gemini-4-neon-high",
                sourcePath: ag.homePath,
                costUsd: 3,
                records: 2,
              }),
              bucket({
                provider: "codex",
                model: "gpt-6.2-sol",
                sourcePath: codex.homePath,
                costUsd: 5,
                records: 2,
              }),
              bucket({
                provider: "codex",
                model: "gpt-6.2-astra",
                sourcePath: codex.homePath,
                costUsd: 2,
                records: 1,
              }),
            ],
            [ag, codex],
          ),
        ),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.models.map((entry) => [entry.provider, entry.model, entry.costUsd])).toEqual([
      ["antigravity", "gemini-4-neon", 18],
      ["codex", "gpt-6.2-sol", 5],
      ["codex", "gpt-6.2-astra", 2],
    ]);
    expect(merged.models[0]?.variants.map((variant) => [variant.model, variant.costUsd])).toEqual([
      ["gemini-4-neon-xhigh", 9],
      ["gemini-4-neon", 6],
      ["gemini-4-neon-high", 3],
    ]);
  });
});
