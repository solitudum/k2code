import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  type EstimatedUsageLimitOverride,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { resolveAntigravityInstanceDirectories } from "../provider/antigravityAuthSupport.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import { antigravityRateModel } from "../provider/Drivers/antigravityUsageReader.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as EstimatedUsageLimits from "./EstimatedUsageLimits.ts";
import * as UsageService from "./UsageService.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WORKSPACE_NOTICE =
  "Your Google Workspace administrator manages this account's quota, so Google does not report limits for it.";

const isoMs = (iso: string): number => DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

function makeProvider(overrides?: {
  readonly instanceId?: string;
  readonly driver?: string;
  readonly auth?: ServerProvider["auth"];
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
}): ServerProvider {
  const driver = ProviderDriverKind.make(overrides?.driver ?? "antigravity");
  const instanceId = ProviderInstanceId.make(overrides?.instanceId ?? driver);
  return {
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: overrides?.auth ?? { status: "authenticated", email: "worker@company.com" },
    checkedAt: "2026-12-19T12:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...(overrides?.usageLimits === undefined ? {} : { usageLimits: overrides.usageLimits }),
  };
}

function makeWorkspaceUnsupportedLimits(
  overrides?: Partial<ServerProviderUsageLimits>,
): ServerProviderUsageLimits {
  return {
    checkedAt: "2026-12-19T12:00:00.000Z",
    windows: [],
    workspaceManaged: true,
    unavailable: {
      reason: "unsupported",
      message: WORKSPACE_NOTICE,
    },
    ...overrides,
  };
}

function makeLiveLimits(): ServerProviderUsageLimits {
  return {
    checkedAt: "2026-12-19T12:00:00.000Z",
    windows: [
      {
        id: "gemini-5h",
        kind: "session",
        label: "Session",
        usedPercent: 32,
        resetsAt: "2026-12-19T17:00:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 18,
        resetsAt: "2026-12-25T00:00:00.000Z",
        windowDurationMins: 10080,
      },
    ],
  };
}

describe("antigravityRateModel", () => {
  it("maps short Gemini 4 aliases missing -4- to canonical priced ids", () => {
    expect(antigravityRateModel("gemini-neon-xhigh")).toBe("gemini-4-neon");
    expect(antigravityRateModel("gemini-carbon-high")).toBe("gemini-4-carbon");
    expect(antigravityRateModel("gemini-hydrogen-tiered-high")).toBe("gemini-4-hydrogen");
    expect(antigravityRateModel("gemini-helium-medium")).toBe("gemini-4-helium");
    expect(antigravityRateModel("gemini-argon-low")).toBe("gemini-4-argon");
    expect(antigravityRateModel("gemini-neon-h")).toBe("gemini-4-neon");
    expect(antigravityRateModel("gemini-neon")).toBe("gemini-4-neon");
    expect(antigravityRateModel("gemini-4-neon-xhigh")).toBe("gemini-4-neon");
  });
});

describe("computeRolling7dWindow", () => {
  it("computes active cycle totals, reset timestamp, recent 5h spend, and unpriced counts", () => {
    const start = isoMs("2026-12-15T10:00:00.000Z");
    const now = start + 2 * DAY_MS + 6 * HOUR_MS;
    const result = EstimatedUsageLimits.computeRolling7dWindow(
      [
        { timestampMs: now - HOUR_MS, costUsd: 12.5, priced: true, totalTokens: 50_000 },
        { timestampMs: start, costUsd: 25, priced: true, totalTokens: 100_000 },
        { timestampMs: now - 4 * HOUR_MS, costUsd: 0, priced: false, totalTokens: 8_000 },
        { timestampMs: now - 6 * HOUR_MS, costUsd: 7.5, priced: true, totalTokens: 20_000 },
      ],
      now,
    );

    expect(result.spentUsd).toBeCloseTo(45, 6);
    expect(result.recent5hUsd).toBeCloseTo(12.5, 6);
    expect(result.resetsAt).toBe("2026-12-22T10:00:00.000Z");
    expect(result.windowRecords).toBe(4);
    expect(result.unpricedRecords).toBe(1);
    expect(result.windowTokens).toBe(178_000);
    expect(result.peak7dSpendUsd).toBeCloseTo(45, 6);
  });

  it("resets to zero after a 7-day gap while retaining peak7dSpendUsd from history", () => {
    const start = isoMs("2026-12-01T00:00:00.000Z");
    const now = start + 9 * DAY_MS;
    const result = EstimatedUsageLimits.computeRolling7dWindow(
      [
        { timestampMs: start, costUsd: 90, priced: true, totalTokens: 100_000 },
        { timestampMs: start + 2 * DAY_MS, costUsd: 70, priced: true, totalTokens: 80_000 },
      ],
      now,
    );

    expect(result.spentUsd).toBe(0);
    expect(result.recent5hUsd).toBe(0);
    expect(result.resetsAt).toBeUndefined();
    expect(result.windowRecords).toBe(0);
    expect(result.unpricedRecords).toBe(0);
    expect(result.windowTokens).toBe(0);
    expect(result.peak7dSpendUsd).toBeCloseTo(160, 6);
  });

  it("advances cycles across multi-week chains and tracks the peak completed cycle", () => {
    const week1Start = isoMs("2026-11-20T08:00:00.000Z");
    const week2Start = week1Start + 8 * DAY_MS;
    const week3Start = week2Start + 7 * DAY_MS + HOUR_MS;
    const now = week3Start + DAY_MS;

    const result = EstimatedUsageLimits.computeRolling7dWindow(
      [
        { timestampMs: week1Start, costUsd: 100, priced: true, totalTokens: 10_000 },
        { timestampMs: week1Start + 3 * DAY_MS, costUsd: 80, priced: true, totalTokens: 10_000 },
        { timestampMs: week2Start, costUsd: 40, priced: true, totalTokens: 5_000 },
        { timestampMs: week3Start, costUsd: 15, priced: true, totalTokens: 2_000 },
        { timestampMs: now - 2 * HOUR_MS, costUsd: 10, priced: true, totalTokens: 3_000 },
      ],
      now,
    );

    expect(result.spentUsd).toBeCloseTo(25, 6);
    expect(result.recent5hUsd).toBeCloseTo(10, 6);
    expect(result.resetsAt).toBe(DateTime.formatIso(DateTime.makeUnsafe(week3Start + 7 * DAY_MS)));
    expect(result.windowRecords).toBe(2);
    expect(result.windowTokens).toBe(5_000);
    expect(result.peak7dSpendUsd).toBeCloseTo(180, 6);
  });
});

describe("computeWeeklySundayPtWindow", () => {
  it("computes PST Sunday 00:00 boundaries (UTC-8)", () => {
    // Wednesday 2026-01-14 15:00 PST = 2026-01-14T23:00:00.000Z
    const now = isoMs("2026-01-14T23:00:00.000Z");
    const result = EstimatedUsageLimits.computeWeeklySundayPtWindow(
      [
        // Saturday 23:59:59 PST -> previous week
        {
          timestampMs: isoMs("2026-01-11T07:59:59.000Z"),
          costUsd: 200,
          priced: true,
          totalTokens: 1_000,
        },
        // Sunday 00:00:00 PST -> current week
        {
          timestampMs: isoMs("2026-01-11T08:00:00.000Z"),
          costUsd: 30,
          priced: true,
          totalTokens: 2_000,
        },
        // Within last 5h
        { timestampMs: now - HOUR_MS, costUsd: 12, priced: true, totalTokens: 3_000 },
      ],
      now,
    );

    expect(result.windowStartMs).toBe(isoMs("2026-01-11T08:00:00.000Z"));
    expect(result.resetsAtMs).toBe(isoMs("2026-01-18T08:00:00.000Z"));
    expect(result.resetsAt).toBe("2026-01-18T08:00:00.000Z");
    expect(result.spentUsd).toBeCloseTo(42, 6);
    expect(result.recent5hUsd).toBeCloseTo(12, 6);
    expect(result.windowRecords).toBe(2);
    expect(result.windowTokens).toBe(5_000);
    expect(result.peak7dSpendUsd).toBeCloseTo(200, 6);
  });

  it("computes PDT Sunday 00:00 boundaries (UTC-7)", () => {
    // Tuesday 2026-07-14 12:00 PDT = 2026-07-14T19:00:00.000Z
    const now = isoMs("2026-07-14T19:00:00.000Z");
    const result = EstimatedUsageLimits.computeWeeklySundayPtWindow(
      [
        // Saturday 23:59:59 PDT -> previous week
        {
          timestampMs: isoMs("2026-07-12T06:59:59.000Z"),
          costUsd: 50,
          priced: true,
          totalTokens: 1_000,
        },
        // Sunday 00:00:00 PDT -> current week
        {
          timestampMs: isoMs("2026-07-12T07:00:00.000Z"),
          costUsd: 18,
          priced: true,
          totalTokens: 4_000,
        },
      ],
      now,
    );

    expect(result.windowStartMs).toBe(isoMs("2026-07-12T07:00:00.000Z"));
    expect(result.resetsAtMs).toBe(isoMs("2026-07-19T07:00:00.000Z"));
    expect(result.resetsAt).toBe("2026-07-19T07:00:00.000Z");
    expect(result.spentUsd).toBeCloseTo(18, 6);
    expect(result.windowRecords).toBe(1);
  });

  it("handles US Pacific spring-forward (167h) and fall-back (169h) DST weeks", () => {
    // Spring-forward week: Sun 2026-03-08 00:00 PST (08:00Z) -> Sun 2026-03-15 00:00 PDT (07:00Z)
    const spring = EstimatedUsageLimits.computeWeeklySundayPtWindow(
      [],
      isoMs("2026-03-10T18:00:00.000Z"),
    );
    expect(spring.windowStartMs).toBe(isoMs("2026-03-08T08:00:00.000Z"));
    expect(spring.resetsAtMs).toBe(isoMs("2026-03-15T07:00:00.000Z"));
    expect((spring.resetsAtMs - spring.windowStartMs) / HOUR_MS).toBe(167);

    // Fall-back week: Sun 2026-11-01 00:00 PDT (07:00Z) -> Sun 2026-11-08 00:00 PST (08:00Z)
    const fall = EstimatedUsageLimits.computeWeeklySundayPtWindow(
      [],
      isoMs("2026-11-04T18:00:00.000Z"),
    );
    expect(fall.windowStartMs).toBe(isoMs("2026-11-01T07:00:00.000Z"));
    expect(fall.resetsAtMs).toBe(isoMs("2026-11-08T08:00:00.000Z"));
    expect((fall.resetsAtMs - fall.windowStartMs) / HOUR_MS).toBe(169);
  });
});

describe("resolveEstimatedBudget and buildEstimatedUsageLimits", () => {
  const nowMs = isoMs("2026-12-19T12:00:00.000Z");

  it("auto-infers Team Standard when peak 7d spend <= $135 and Team Premium when > $135", () => {
    const provider = makeProvider({ usageLimits: makeWorkspaceUnsupportedLimits() });

    const standard = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider,
      nowMs,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 135, priced: true, totalTokens: 10_000 }],
    });
    expect(standard?.unavailable).toBeUndefined();
    expect(standard?.workspaceManaged).toBe(true);
    expect(standard?.windows).toHaveLength(1);
    expect(standard?.windows[0]).toMatchObject({
      id: "gemini-weekly",
      kind: "weekly",
      label: "Weekly",
      usedPercent: 100,
      estimated: true,
      windowDurationMins: 10_080,
    });
    expect(standard?.estimate).toMatchObject({
      preset: "team-standard",
      inferred: true,
      resetMode: "rolling-7d",
      weeklyBudgetUsd: 120,
      spentUsd: 135,
      upstreamNotice: WORKSPACE_NOTICE,
    });

    const premium = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider,
      nowMs,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 136, priced: true, totalTokens: 10_000 }],
    });
    expect(premium?.estimate).toMatchObject({
      preset: "team-premium",
      inferred: true,
      weeklyBudgetUsd: 600,
      spentUsd: 136,
    });
    expect(premium?.windows[0]?.usedPercent).toBeCloseTo((136 / 600) * 100, 4);
  });

  it("uses auth.label before spend inference and honors explicit overrides", () => {
    const labeledPremium = makeProvider({
      auth: { status: "authenticated", label: "Gemini Teams Premium" },
      usageLimits: makeWorkspaceUnsupportedLimits(),
    });
    const resolvedFromLabel = EstimatedUsageLimits.resolveEstimatedBudget({
      provider: labeledPremium,
      peak7dSpendUsd: 20,
    });
    expect(resolvedFromLabel).toEqual({
      preset: "team-premium",
      inferred: false,
      weeklyBudgetUsd: 600,
      resetMode: "rolling-7d",
    });

    const labeledStandard = makeProvider({
      auth: { status: "authenticated", label: "Google AI Pro" },
      usageLimits: makeWorkspaceUnsupportedLimits(),
    });
    expect(
      EstimatedUsageLimits.resolveEstimatedBudget({
        provider: labeledStandard,
        peak7dSpendUsd: 250,
      }),
    ).toEqual({
      preset: "team-standard",
      inferred: false,
      weeklyBudgetUsd: 120,
      resetMode: "rolling-7d",
    });

    const customOverride: EstimatedUsageLimitOverride = {
      preset: "custom",
      weeklyBudgetUsd: 300,
      resetMode: "weekly-sunday-pt",
    };
    const customLimits = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider: makeProvider({
        driver: "claudeAgent",
        usageLimits: {
          checkedAt: "2026-12-19T12:00:00.000Z",
          windows: [],
          unavailable: { reason: "unsupported", message: "No limits reported." },
        },
      }),
      nowMs,
      override: customOverride,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 75, priced: true, totalTokens: 5_000 }],
    });
    expect(customLimits?.windows[0]).toMatchObject({
      id: "estimated-weekly",
      usedPercent: 25,
      estimated: true,
    });
    expect(customLimits?.estimate).toMatchObject({
      preset: "custom",
      inferred: false,
      resetMode: "weekly-sunday-pt",
      weeklyBudgetUsd: 300,
      spentUsd: 75,
    });
  });

  it("supports preset: 'off' as a clean reverse state and leaves non-workspace accounts unestimated by default", () => {
    const workspaceProvider = makeProvider({ usageLimits: makeWorkspaceUnsupportedLimits() });
    const estimated = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider: workspaceProvider,
      nowMs,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 40, priced: true, totalTokens: 2_000 }],
    });
    expect(estimated?.estimate).toBeDefined();

    // Turning off restores the original unsupported state with its upstream notice.
    const turnedOff = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider: makeProvider({ usageLimits: estimated }),
      nowMs,
      override: { preset: "off", resetMode: "rolling-7d" },
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 40, priced: true, totalTokens: 2_000 }],
    });
    expect(turnedOff?.estimate).toBeUndefined();
    expect(turnedOff?.windows).toEqual([]);
    expect(turnedOff?.workspaceManaged).toBe(true);
    expect(turnedOff?.unavailable).toEqual({
      reason: "unsupported",
      message: WORKSPACE_NOTICE,
    });

    // Non-workspace unsupported account stays unestimated without an explicit override.
    const nonWorkspace = makeProvider({
      driver: "codex",
      usageLimits: {
        checkedAt: "2026-12-19T12:00:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported", message: "API key account." },
      },
    });
    const unchanged = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider: nonWorkspace,
      nowMs,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 40, priced: true, totalTokens: 2_000 }],
    });
    expect(unchanged).toEqual(nonWorkspace.usageLimits);
  });

  it("never overrides live limits, needsUsageAccess, probeFailed, or unauthenticated accounts", () => {
    const liveLimits = makeLiveLimits();
    const override: EstimatedUsageLimitOverride = {
      preset: "custom",
      weeklyBudgetUsd: 500,
      resetMode: "rolling-7d",
    };

    const withLive = EstimatedUsageLimits.buildEstimatedUsageLimits({
      provider: makeProvider({ usageLimits: liveLimits }),
      nowMs,
      override,
      records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 250, priced: true, totalTokens: 10_000 }],
    });
    expect(withLive).toBe(liveLimits);

    const needsAccess = makeProvider({
      usageLimits: makeWorkspaceUnsupportedLimits({ needsUsageAccess: true }),
    });
    expect(
      EstimatedUsageLimits.buildEstimatedUsageLimits({
        provider: needsAccess,
        nowMs,
        override,
        records: [],
      }),
    ).toBe(needsAccess.usageLimits);

    const probeFailed = makeProvider({
      usageLimits: {
        checkedAt: "2026-12-19T12:00:00.000Z",
        windows: [],
        unavailable: { reason: "probeFailed", message: "Network unreachable." },
      },
    });
    expect(
      EstimatedUsageLimits.buildEstimatedUsageLimits({
        provider: probeFailed,
        nowMs,
        override,
        records: [],
      }),
    ).toBe(probeFailed.usageLimits);

    const unauthenticated = makeProvider({
      auth: { status: "unauthenticated" },
      usageLimits: makeWorkspaceUnsupportedLimits(),
    });
    expect(
      EstimatedUsageLimits.buildEstimatedUsageLimits({
        provider: unauthenticated,
        nowMs,
        override,
        records: [],
      }),
    ).toBe(unauthenticated.usageLimits);

    // Pre-session Workspace probes have auth.status "unknown" with workspaceManaged: true.
    const unknownWorkspace = makeProvider({
      auth: { status: "unknown" },
      usageLimits: makeWorkspaceUnsupportedLimits(),
    });
    expect(
      EstimatedUsageLimits.buildEstimatedUsageLimits({
        provider: unknownWorkspace,
        nowMs,
        records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 60, priced: true, totalTokens: 5_000 }],
      })?.estimate?.spentUsd,
    ).toBeCloseTo(60, 6);

    // Signed-out or unchecked non-workspace accounts with auth.status "unknown" stay unestimated.
    const unknownNonWorkspace = makeProvider({
      auth: { status: "unknown" },
      usageLimits: {
        checkedAt: "2026-12-19T12:00:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported", message: "Sign in with Google." },
      },
    });
    expect(
      EstimatedUsageLimits.buildEstimatedUsageLimits({
        provider: unknownNonWorkspace,
        nowMs,
        override,
        records: [{ timestampMs: nowMs - HOUR_MS, costUsd: 60, priced: true, totalTokens: 5_000 }],
      }),
    ).toBe(unknownNonWorkspace.usageLimits);
  });
});

function protoNumber(field: number, value: number): number[] {
  const varint = (number: number) => {
    const bytes: number[] = [];
    do {
      const byte = number % 128;
      number = Math.floor(number / 128);
      bytes.push(byte + (number > 0 ? 128 : 0));
    } while (number > 0);
    return bytes;
  };
  return [...varint(field * 8), ...varint(value)];
}

function protoBytes(field: number, bytes: readonly number[]): number[] {
  const encoded = protoNumber(field, bytes.length);
  encoded[0] = encoded[0]! + 2;
  return [...encoded, ...bytes];
}

function protoText(field: number, value: string): number[] {
  return protoBytes(field, [...Buffer.from(value)]);
}

const seedAntigravityConversation = Effect.fn("seedAntigravityConversation")(function* (input: {
  readonly conversationsDir: string;
  readonly fileName: string;
  readonly modelName: string;
  readonly inputTokens: number;
  readonly timestampSec: number;
  readonly responseId: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(input.conversationsDir, { recursive: true });
  const dbPath = path.join(input.conversationsDir, input.fileName);
  const stamp = protoNumber(1, input.timestampSec);
  const usage = [...protoNumber(2, input.inputTokens), ...protoText(11, input.responseId)];
  const generation = protoBytes(1, [
    ...protoBytes(4, usage),
    ...protoText(19, input.modelName),
    ...protoBytes(9, protoBytes(4, stamp)),
  ]);
  yield* Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(NodeSqliteClient.layer({ filename: dbPath }));
      const sql = Context.get(context, SqlClient.SqlClient);
      yield* sql.unsafe("CREATE TABLE gen_metadata (idx INTEGER, data BLOB)");
      yield* sql.unsafe("INSERT INTO gen_metadata VALUES (?, ?)", [0, new Uint8Array(generation)]);
    }),
  );
});

describe("EstimatedUsageLimits service", () => {
  it.effect(
    "enriches eligible providers from isolated per-instance usage and respects settings overrides",
    () =>
      Effect.gen(function* () {
        const nowMs = isoMs("2026-12-19T12:00:00.000Z");
        yield* TestClock.setTime(nowMs);
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-estimated-limits-" });
        const baseDir = path.join(root, "base");
        const homeDir = path.join(root, "home");

        const teamId = ProviderInstanceId.make("antigravity-team");
        const otherId = ProviderInstanceId.make("antigravity-other");
        const offId = ProviderInstanceId.make("antigravity-off");
        const timestampSec = Math.floor((nowMs - HOUR_MS) / 1_000);

        const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [teamId]: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
              usageAccess: "allowed",
            },
            [otherId]: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
              usageAccess: "allowed",
            },
            [offId]: {
              driver: ProviderDriverKind.make("antigravity"),
              enabled: true,
              usageAccess: "allowed",
            },
          },
          usageLimitEstimates: {
            [offId]: {
              preset: "off",
              resetMode: "rolling-7d",
            },
          },
        });

        const baseEnv = Layer.mergeAll(
          NodeCrypto.layer,
          ServerConfig.layerTest(root, baseDir),
          settingsLayer,
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.succeed(HostProcess.Hostname, "estimated-limits-test"),
          Layer.succeed(HostProcess.HomeDirectory, homeDir),
          Layer.succeed(HostProcess.Environment, { HOME: homeDir }),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  Response.json({
                    "gemini-4-neon": {
                      input_cost_per_token: 2e-6,
                      output_cost_per_token: 12e-6,
                    },
                  }),
                ),
              ),
            ),
          ),
        ).pipe(Layer.provideMerge(NodeServices.layer));

        const usageDependencies = Layer.mergeAll(
          AntigravityUsage.layer,
          Layer.fresh(CursorUsageAccounts.layer).pipe(Layer.provide(CursorAccountReader.layer)),
          Layer.succeed(
            MuseUsageHome.MuseUsageHome,
            MuseUsageHome.MuseUsageHome.of({ resolve: () => Effect.succeedSome(undefined) }),
          ),
          CodexUsageHistory.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)),
        ).pipe(
          Layer.provideMerge(ProviderHostLive.layer),
          Layer.provideMerge(
            BackgroundPolicy.layer.pipe(
              Layer.provide(
                Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make()),
              ),
            ),
          ),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(baseEnv),
        );

        const usageLayer = UsageService.layer.pipe(Layer.provideMerge(usageDependencies));
        const estimatedLayer = EstimatedUsageLimits.layer.pipe(Layer.provideMerge(usageLayer));

        const live = makeProvider({
          instanceId: "antigravity-live",
          usageLimits: makeLiveLimits(),
        });
        const workspace = makeProvider({
          instanceId: teamId,
          usageLimits: makeWorkspaceUnsupportedLimits(),
        });
        const disabled = makeProvider({
          instanceId: offId,
          usageLimits: makeWorkspaceUnsupportedLimits(),
        });

        const [enrichedLive, enrichedWorkspace, enrichedDisabled] = yield* Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const teamDirs = yield* resolveAntigravityInstanceDirectories(config.stateDir, teamId);
          const otherDirs = yield* resolveAntigravityInstanceDirectories(config.stateDir, otherId);

          // 30M input tokens at $2/1M = $60 for antigravity-team via short alias gemini-neon-xhigh.
          yield* seedAntigravityConversation({
            conversationsDir: path.join(teamDirs.profile, "antigravity-acp", "conversations"),
            fileName: "team-session.db",
            modelName: "gemini-neon-xhigh",
            inputTokens: 30_000_000,
            timestampSec,
            responseId: "team-r1",
          });
          // Separate account with $500 spend must never bleed into antigravity-team.
          yield* seedAntigravityConversation({
            conversationsDir: path.join(otherDirs.profile, "antigravity-acp", "conversations"),
            fileName: "other-session.db",
            modelName: "gemini-neon-xhigh",
            inputTokens: 250_000_000,
            timestampSec,
            responseId: "other-r1",
          });

          const service = yield* EstimatedUsageLimits.EstimatedUsageLimits;
          return yield* service.enrichProviders([live, workspace, disabled], { fresh: true });
        }).pipe(Effect.provide(estimatedLayer));

        expect(enrichedLive).toBe(live);
        expect(enrichedWorkspace?.usageLimits?.estimate).toMatchObject({
          preset: "team-standard",
          inferred: true,
          weeklyBudgetUsd: 120,
          spentUsd: 60,
          recent5hUsd: 60,
          windowRecords: 1,
          unpricedRecords: 0,
        });
        expect(enrichedWorkspace?.usageLimits?.windows[0]?.usedPercent).toBeCloseTo(50, 4);
        expect(enrichedDisabled?.usageLimits?.estimate).toBeUndefined();
        expect(enrichedDisabled?.usageLimits?.unavailable?.reason).toBe("unsupported");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
  );

  it.effect("layerNoop returns providers unchanged", () =>
    Effect.gen(function* () {
      const service = yield* EstimatedUsageLimits.EstimatedUsageLimits;
      const provider = makeProvider({ usageLimits: makeWorkspaceUnsupportedLimits() });
      expect(yield* service.enrichProvider(provider)).toBe(provider);
      expect(yield* service.enrichProviders([provider])).toEqual([provider]);
    }).pipe(Effect.provide(EstimatedUsageLimits.layerNoop)),
  );
});
