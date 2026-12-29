import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  isValidAutoCompactValue,
  type AutoCompactDefaultDriver,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { mSource, msg, type Msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";
import type { ScopedMobileSettingsTarget } from "./scopedServerSettings.ts";

const DRIVER_LABELS: Readonly<Record<AutoCompactDefaultDriver, string>> = {
  antigravity: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("antigravity")] ?? "Antigravity",
  codex: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("codex")] ?? "Codex",
  claudeAgent: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("claudeAgent")] ?? "Claude",
};

const DRIVER_COPY: Readonly<
  Record<
    AutoCompactDefaultDriver,
    {
      readonly promptMessage: string | Msg;
      readonly placeholder: string | Msg;
      readonly invalidMessage: string | Msg;
    }
  >
> = {
  antigravity: {
    promptMessage: msg(
      "Compact at 50,000 to 9,999,999 tokens, or 10% to 100% of the context window (for example, 300000 or 80%). Leave empty to use Antigravity's default.",
    ),
    placeholder: msg("e.g. 300000 or 80%"),
    invalidMessage: msg(
      "Enter 50,000 to 9,999,999 tokens, a percentage from 10% to 100% (such as 80%), or leave empty to use the default.",
    ),
  },
  codex: {
    promptMessage: msg(
      "Compact at 50,000 to 9,999,999 tokens (for example, 200000). Leave empty to use Codex's default.",
    ),
    placeholder: msg("e.g. 200000"),
    invalidMessage: msg(
      "Enter 50,000 to 9,999,999 tokens (such as 200000), or leave empty to use the default.",
    ),
  },
  claudeAgent: {
    promptMessage: msg(
      "Compact after 100,000 to 1,000,000 tokens (for example, 300000). Leave empty to use Claude's default.",
    ),
    placeholder: msg("e.g. 300000"),
    invalidMessage: msg(
      "Enter 100,000 to 1,000,000 tokens (such as 300000), or leave empty to use the default.",
    ),
  },
};

export function autoCompactDriverLabel(driver: AutoCompactDefaultDriver): string {
  return DRIVER_LABELS[driver];
}

export function autoCompactDriverCopy(
  driver: AutoCompactDefaultDriver,
  resolve: MessageResolver = mSource,
) {
  const entry = DRIVER_COPY[driver];
  return {
    promptTitle: resolve(msg`${{ provider: DRIVER_LABELS[driver] }} auto-compact`),
    promptMessage: resolve(entry.promptMessage),
    placeholder: resolve(entry.placeholder),
    invalidTitle: resolve(msg("Invalid auto-compact limit")),
    invalidMessage: resolve(entry.invalidMessage),
  };
}

export function resolveAutoCompactCapableTargets<T extends ScopedMobileSettingsTarget>(
  targets: readonly T[],
  selectedProjectKey: string | null,
): readonly T[] {
  if (selectedProjectKey !== null) return [];
  return targets.filter(
    (target) =>
      supportsSharedSettingsSync({
        connection: target.environment.connection ?? { phase: "connected" },
        serverConfig: target.environment.serverConfig,
      }) && target.environment.serverConfig.environment.capabilities.autoCompactDefaults === true,
  );
}

export function uniformAutoCompactDefault(
  targets: readonly Pick<ScopedMobileSettingsTarget, "settings">[],
  driver: AutoCompactDefaultDriver,
): string | null {
  const reference = targets[0];
  if (!reference) return null;
  const value = reference.settings.autoCompactDefaults[driver].trim();
  return targets.every((target) => target.settings.autoCompactDefaults[driver].trim() === value)
    ? value
    : null;
}

export function formatAutoCompactDefaultValue(
  value: string | null,
  resolve: MessageResolver = mSource,
): string {
  if (value === null) return resolve(msg("Mixed"));
  return value.length === 0 ? resolve(msg("Default")) : value;
}

export type AutoCompactInputValidationResult =
  | { readonly kind: "invalid"; readonly title: string; readonly message: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "save"; readonly value: string; readonly patch: ServerSettingsPatch };

export function validateAutoCompactDefaultInput(
  driver: AutoCompactDefaultDriver,
  raw: string,
  currentValue: string | null,
  resolve: MessageResolver = mSource,
): AutoCompactInputValidationResult {
  const trimmed = raw.trim();
  if (!isValidAutoCompactValue(driver, trimmed)) {
    const copy = autoCompactDriverCopy(driver, resolve);
    return {
      kind: "invalid",
      title: copy.invalidTitle,
      message: copy.invalidMessage,
    };
  }
  if (currentValue !== null && trimmed === currentValue) {
    return { kind: "unchanged" };
  }
  return {
    kind: "save",
    value: trimmed,
    patch: { autoCompactDefaults: { [driver]: trimmed } },
  };
}
