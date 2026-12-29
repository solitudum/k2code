import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  collectAutoCompactAccountOverrides,
  scopedAutoCompactDefault,
  withoutAutoCompactOverride,
} from "./AutoCompactDefaultsSettings";

const laptopId = EnvironmentId.make("laptop");
const vpsId = EnvironmentId.make("vps");

describe("scopedAutoCompactDefault", () => {
  it("reports empty when there are no targets", () => {
    expect(scopedAutoCompactDefault([], "antigravity")).toEqual({ value: "", mixed: false });
  });

  it("returns the shared value when all targets match and marks differing drivers mixed", () => {
    const targets = [
      {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          autoCompactDefaults: { antigravity: "80%", codex: "200000", claudeAgent: "" },
        },
      },
      {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          autoCompactDefaults: { antigravity: "80%", codex: "150000", claudeAgent: "" },
        },
      },
    ];

    expect(scopedAutoCompactDefault(targets, "antigravity")).toEqual({
      value: "80%",
      mixed: false,
    });
    expect(scopedAutoCompactDefault(targets, "codex")).toEqual({ value: "", mixed: true });
    expect(scopedAutoCompactDefault(targets, "claudeAgent")).toEqual({ value: "", mixed: false });
  });
});

describe("collectAutoCompactAccountOverrides", () => {
  it("collects non-empty overrides per driver with default instances first and respects managed locks", () => {
    const codexPolicy: ManagedPolicySummary = {
      organization: "Acme",
      lockedSettings: [],
      limits: {
        providers: {
          lockedInstanceFields: {
            [ProviderDriverKind.make("codex")]: ["config.autoCompactTokenLimit"],
          },
        },
      },
    };
    const overrides = collectAutoCompactAccountOverrides([
      {
        environmentId: laptopId,
        label: "Laptop",
        managedPolicy: codexPolicy,
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("codex_batur")]: {
              driver: ProviderDriverKind.make("codex"),
              displayName: "Batur",
              config: { autoCompactTokenLimit: "200000", setupMode: "managed" },
            },
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              config: { autoCompactTokenLimit: "180000" },
            },
            [ProviderInstanceId.make("antigravity_work")]: {
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Work AGY",
              config: { autoCompactAt: " 75% " },
            },
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { autoCompactWindow: "   " },
            },
            [ProviderInstanceId.make("opencode")]: {
              driver: ProviderDriverKind.make("opencode"),
              config: { autoCompactAt: "80%" },
            },
          },
        },
      },
      {
        environmentId: vpsId,
        label: "VPS",
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("claude_pro")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { autoCompactWindow: "300000" },
            },
          },
        },
      },
    ]);

    expect(
      overrides.map(({ environmentId, instanceId, driver, displayName, value, managed }) => ({
        environmentId,
        instanceId,
        driver,
        displayName,
        value,
        managed,
      })),
    ).toEqual([
      {
        environmentId: laptopId,
        instanceId: ProviderInstanceId.make("antigravity_work"),
        driver: "antigravity",
        displayName: "Work AGY",
        value: "75%",
        managed: false,
      },
      {
        environmentId: laptopId,
        instanceId: ProviderInstanceId.make("codex"),
        driver: "codex",
        displayName: "Codex",
        value: "180000",
        managed: true,
      },
      {
        environmentId: laptopId,
        instanceId: ProviderInstanceId.make("codex_batur"),
        driver: "codex",
        displayName: "Batur",
        value: "200000",
        managed: true,
      },
      {
        environmentId: vpsId,
        instanceId: ProviderInstanceId.make("claude_pro"),
        driver: "claudeAgent",
        displayName: "claude_pro",
        value: "300000",
        managed: false,
      },
    ]);
  });
});

describe("withoutAutoCompactOverride", () => {
  it("strips only the driver auto-compact key while preserving sibling config and instance fields", () => {
    const instance: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      displayName: "Batur",
      config: {
        setupMode: "managed",
        shadowHomePath: "/tmp/codex-batur",
        autoCompactTokenLimit: "200000",
      },
    };

    expect(withoutAutoCompactOverride(instance, "codex")).toEqual({
      driver: ProviderDriverKind.make("codex"),
      enabled: true,
      displayName: "Batur",
      config: {
        setupMode: "managed",
        shadowHomePath: "/tmp/codex-batur",
      },
    });
  });

  it("omits config when the auto-compact key was the only entry and returns the same ref when absent", () => {
    const onlyOverride: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Personal",
      config: { autoCompactAt: "80%" },
    };
    const cleared = withoutAutoCompactOverride(onlyOverride, "antigravity");
    expect(cleared).toEqual({
      driver: ProviderDriverKind.make("antigravity"),
      displayName: "Personal",
    });
    expect("config" in cleared).toBe(false);
    expect(withoutAutoCompactOverride(cleared, "antigravity")).toBe(cleared);
  });
});
