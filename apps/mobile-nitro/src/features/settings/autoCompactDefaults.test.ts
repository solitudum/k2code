import { describe, expect, it } from "@effect/vitest";
import { matchingK2Groups } from "@t3tools/client-runtime/k2-settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  AUTO_COMPACT_DEFAULT_DRIVERS,
  DEFAULT_SERVER_SETTINGS,
  type AutoCompactDefaultDriver,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { mSource } from "gt-i18n";

import {
  autoCompactDriverCopy,
  autoCompactDriverLabel,
  formatAutoCompactDefaultValue,
  resolveAutoCompactCapableTargets,
  uniformAutoCompactDefault,
  validateAutoCompactDefaultInput,
} from "./autoCompactDefaults.ts";
import { managedSettingReason, resolveMobileSettingsTargets } from "./scopedServerSettings.ts";

function makeEnvironment(
  id: string,
  options?: {
    autoCompactDefaults?: Partial<ServerSettings["autoCompactDefaults"]>;
    autoCompactCapability?: boolean;
    connected?: boolean;
    managedPolicy?: { organization: string; lockedSettings: readonly string[] };
  },
) {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    connection: {
      phase: (options?.connected ?? true) ? ("connected" as const) : ("offline" as const),
    },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        autoCompactDefaults: {
          ...DEFAULT_SERVER_SETTINGS.autoCompactDefaults,
          ...options?.autoCompactDefaults,
        },
      },
      ...(options?.managedPolicy ? { managedPolicy: options.managedPolicy } : {}),
      providers: [],
      environment: {
        environmentId: EnvironmentId.make(id),
        label: id,
        serverVersion: "1.0.0",
        platform: { os: "darwin", arch: "arm64" },
        capabilities: options?.autoCompactCapability ? { autoCompactDefaults: true } : {},
      },
    } as unknown as ServerConfig,
  };
}

describe("autoCompactDefaults (mobile-nitro)", () => {
  it("gates capable targets on environment scope, connection, and autoCompactDefaults capability", () => {
    const targets = resolveMobileSettingsTargets(
      [
        makeEnvironment("capable", { autoCompactCapability: true }),
        makeEnvironment("legacy", { autoCompactCapability: false }),
        makeEnvironment("offline", { autoCompactCapability: true, connected: false }),
      ],
      null,
    );

    const envScoped = resolveAutoCompactCapableTargets(targets, null);
    expect(envScoped.map((t) => t.environment.environmentId)).toEqual([
      EnvironmentId.make("capable"),
    ]);
    expect(resolveAutoCompactCapableTargets(targets, "project-key")).toEqual([]);
  });

  it("computes per-driver uniform and mixed values and managed lock notices", () => {
    const targets = resolveMobileSettingsTargets(
      [
        makeEnvironment("env-a", {
          autoCompactCapability: true,
          autoCompactDefaults: { antigravity: "80%", codex: "200000", claudeAgent: "" },
        }),
        makeEnvironment("env-b", {
          autoCompactCapability: true,
          autoCompactDefaults: { antigravity: "80%", codex: "300000", claudeAgent: "" },
          managedPolicy: {
            organization: "Acme",
            lockedSettings: ["autoCompactDefaults.codex"],
          },
        }),
      ],
      null,
    );

    expect(uniformAutoCompactDefault(targets, "antigravity")).toBe("80%");
    expect(uniformAutoCompactDefault(targets, "codex")).toBeNull();
    expect(uniformAutoCompactDefault(targets, "claudeAgent")).toBe("");
    expect(formatAutoCompactDefaultValue("80%", mSource)).toBe("80%");
    expect(formatAutoCompactDefaultValue(null, mSource)).toBe("Mixed");
    expect(formatAutoCompactDefaultValue("", mSource)).toBe("Default");

    expect(managedSettingReason(targets, ["autoCompactDefaults"], mSource)).toBe(
      "Managed by Acme.",
    );
    expect(managedSettingReason(targets, ["autoCompactDefaults.codex"], mSource)).toBe(
      "Managed by Acme.",
    );
    expect(
      managedSettingReason(targets, ["autoCompactDefaults.antigravity"], mSource),
    ).toBeUndefined();
  });

  it.each<{
    driver: AutoCompactDefaultDriver;
    valid: readonly string[];
    invalid: readonly string[];
  }>([
    {
      driver: "antigravity",
      valid: ["", "50000", " 300000 ", "9999999", "10%", "80%", "100%"],
      invalid: ["49999", "10000000", "5%", "101%", "abc"],
    },
    {
      driver: "codex",
      valid: ["", "50000", " 200000 ", "9999999"],
      invalid: ["49999", "10000000", "80%", "abc"],
    },
    {
      driver: "claudeAgent",
      valid: ["", "100000", " 300000 ", "1000000"],
      invalid: ["50000", "99999", "1000001", "80%", "abc"],
    },
  ])("validates $driver auto-compact inputs", ({ driver, valid, invalid }) => {
    for (const raw of valid) {
      expect(validateAutoCompactDefaultInput(driver, raw, null, mSource)).toEqual({
        kind: "save",
        value: raw.trim(),
        patch: { autoCompactDefaults: { [driver]: raw.trim() } },
      });
    }
    for (const raw of invalid) {
      expect(validateAutoCompactDefaultInput(driver, raw, "", mSource).kind).toBe("invalid");
    }
  });

  it("matches K2 search terms for autoCompact and produces middle-dot-free copy", () => {
    expect(
      matchingK2Groups("auto-compact", mSource, { autoCompact: true }).has("autoCompact"),
    ).toBe(true);
    expect(matchingK2Groups("compaction", mSource, { autoCompact: true }).has("autoCompact")).toBe(
      true,
    );
    expect(
      matchingK2Groups("auto-compact", mSource, { autoCompact: false }).has("autoCompact"),
    ).toBe(false);

    expect(AUTO_COMPACT_DEFAULT_DRIVERS.map(autoCompactDriverLabel)).toEqual([
      "Antigravity",
      "Codex",
      "Claude",
    ]);
    for (const driver of AUTO_COMPACT_DEFAULT_DRIVERS) {
      const copy = autoCompactDriverCopy(driver, mSource);
      for (const text of Object.values(copy)) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain("·");
      }
    }
  });
});
