import {
  AUTO_COMPACT_DEFAULT_DRIVERS,
  DEFAULT_SERVER_SETTINGS,
  type AutoCompactDefaultDriver,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  autoCompactDriverCopy,
  autoCompactDriverLabel,
  formatAutoCompactDefaultValue,
  uniformAutoCompactDefault,
  validateAutoCompactDefaultInput,
} from "./autoCompactDefaults";

function target(autoCompactDefaults: Partial<ServerSettings["autoCompactDefaults"]> = {}) {
  return {
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      autoCompactDefaults: {
        ...DEFAULT_SERVER_SETTINGS.autoCompactDefaults,
        ...autoCompactDefaults,
      },
    },
  };
}

describe("autoCompactDefaults (mobile)", () => {
  it("resolves uniform, empty, and mixed values per driver across environments", () => {
    const targets = [
      target({ antigravity: "80%", codex: "200000", claudeAgent: "" }),
      target({ antigravity: "80%", codex: "300000", claudeAgent: "" }),
    ];

    expect(uniformAutoCompactDefault(targets, "antigravity")).toBe("80%");
    expect(uniformAutoCompactDefault(targets, "codex")).toBeNull();
    expect(uniformAutoCompactDefault(targets, "claudeAgent")).toBe("");
    expect(uniformAutoCompactDefault([], "codex")).toBeNull();

    expect(formatAutoCompactDefaultValue("80%")).toBe("80%");
    expect(formatAutoCompactDefaultValue("")).toBe("Default");
    expect(formatAutoCompactDefaultValue(null)).toBe("Mixed");
  });

  it.each<{
    driver: AutoCompactDefaultDriver;
    valid: readonly string[];
    invalid: readonly string[];
  }>([
    {
      driver: "antigravity",
      valid: ["", "50000", " 300000 ", "9999999", "10%", " 80% ", "100%"],
      invalid: ["49999", "10000000", "5%", "101%", "0%", "80k", "300,000", "abc"],
    },
    {
      driver: "codex",
      valid: ["", "50000", " 200000 ", "9999999"],
      invalid: ["49999", "10000000", "80%", "200k", "200,000", "abc"],
    },
    {
      driver: "claudeAgent",
      valid: ["", "100000", " 300000 ", "1000000"],
      invalid: ["50000", "99999", "1000001", "80%", "300k", "abc"],
    },
  ])("validates $driver auto-compact inputs", ({ driver, valid, invalid }) => {
    for (const raw of valid) {
      const result = validateAutoCompactDefaultInput(driver, raw, null);
      expect(result).toEqual({
        kind: "save",
        value: raw.trim(),
        patch: { autoCompactDefaults: { [driver]: raw.trim() } },
      });
    }
    for (const raw of invalid) {
      const result = validateAutoCompactDefaultInput(driver, raw, "");
      expect(result.kind).toBe("invalid");
    }
  });

  it("skips writes when unchanged and saves clears from both set and mixed states", () => {
    expect(validateAutoCompactDefaultInput("codex", " 200000 ", "200000")).toEqual({
      kind: "unchanged",
    });
    expect(validateAutoCompactDefaultInput("codex", "   ", "")).toEqual({
      kind: "unchanged",
    });
    expect(validateAutoCompactDefaultInput("codex", "   ", "200000")).toEqual({
      kind: "save",
      value: "",
      patch: { autoCompactDefaults: { codex: "" } },
    });
    expect(validateAutoCompactDefaultInput("codex", "", null)).toEqual({
      kind: "save",
      value: "",
      patch: { autoCompactDefaults: { codex: "" } },
    });
  });

  it("provides labels and clean copy without middle dots", () => {
    expect(AUTO_COMPACT_DEFAULT_DRIVERS.map(autoCompactDriverLabel)).toEqual([
      "Antigravity",
      "Codex",
      "Claude",
    ]);
    for (const driver of AUTO_COMPACT_DEFAULT_DRIVERS) {
      const copy = autoCompactDriverCopy(driver);
      for (const text of Object.values(copy)) {
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toContain("·");
      }
    }
  });
});
