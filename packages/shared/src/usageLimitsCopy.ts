import type {
  EstimatedUsageLimitPreset,
  EstimatedUsageLimitResetMode,
  ProviderConsumeResetCreditInput,
  ServerProvider,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { mSource, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  accountUsageWindows,
  antigravityWindowFamily,
  antigravityWindowMeters,
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  type LimitPool,
  type LimitPresentations,
  providersWithLimits,
  type ResetCreditChoice,
  remainingPercent,
  resetCountdown,
  unshownFailedHubAccounts,
} from "./usageLimits.ts";

const FIVE_HOUR_LABEL = msg({ context: "five-hour usage window" })`5h`;
const WEEKLY_LABEL = msg("Weekly");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string | Msg; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg({ context: "usage limit covering the whole plan" })`Overall`,
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function pickerQuotaDetails(
  provider: Pick<ServerProvider, "driver" | "models" | "usageLimits"> | undefined,
  resolve: M = mSource,
  model?: string,
) {
  const antigravity = provider?.driver === "antigravity";
  const meters =
    provider?.driver === "antigravity" && model !== undefined
      ? antigravityWindowMeters(provider, model)
      : undefined;
  const accountWindows = accountUsageWindows(provider?.usageLimits, model).filter(
    (window) => meters?.(window) ?? true,
  );
  const families = new Set(
    antigravity ? accountWindows.map((window) => antigravityWindowFamily(window)) : [],
  );
  const windows = accountWindows.map((window) => {
    const family = antigravity ? antigravityWindowFamily(window) : undefined;
    const windowLabel =
      family === undefined
        ? pickerWindowLabel(window, resolve)
        : familyWindowLabel(window, resolve);
    // One family needs no name; several share window names, so each says its family.
    const label =
      family === undefined || families.size < 2 ? windowLabel : `${family} ${windowLabel}`;
    const remaining = remainingPercent(window);
    const estimated = window.estimated === true;
    const estimate = estimated ? provider?.usageLimits?.estimate : undefined;
    return {
      window,
      label,
      family,
      windowLabel,
      remaining,
      estimated,
      estimate,
      description: estimated
        ? resolve(msg`${{ label }}: ~${{ remaining }}% left (est.)`)
        : resolve(msg`${{ label }}: ${{ remaining }}% left`),
    };
  });
  const limiting = windows.reduce<(typeof windows)[number] | undefined>(
    (lowest, window) =>
      lowest === undefined || window.remaining < lowest.remaining ? window : lowest,
    undefined,
  );
  return {
    windows,
    limiting,
    summary: windows.map((window) => window.description).join(", ") || undefined,
  };
}

type PickerQuota = ReturnType<typeof pickerQuotaDetails>["windows"][number];

/** Antigravity meters Gemini and Claude/GPT models apart; the picker shows each family on its own. */
export function pickerQuotaFamilies(quotas: readonly PickerQuota[]) {
  const families = new Map<string, PickerQuota[]>();
  for (const quota of quotas) {
    if (quota.family === undefined) return undefined;
    const entry = { ...quota, label: quota.windowLabel };
    const members = families.get(quota.family);
    if (members) members.push(entry);
    else families.set(quota.family, [entry]);
  }
  return families.size > 0
    ? [...families].map(([family, members]) => ({ family, quotas: members }))
    : undefined;
}

function pickerWindowLabel(window: ServerProviderUsageWindow, resolve: M): string {
  if (window.label === "Session" && window.windowDurationMins === 300) {
    return resolve(FIVE_HOUR_LABEL);
  }
  return window.label === "Weekly" ? resolve(WEEKLY_LABEL) : window.label;
}

function familyWindowLabel(window: ServerProviderUsageWindow, resolve: M): string {
  if (window.kind === "session" && window.windowDurationMins === 300) {
    return resolve(FIVE_HOUR_LABEL);
  }
  if (window.kind === "weekly") return resolve(WEEKLY_LABEL);
  const separator = window.label.indexOf(" · ");
  return separator > 0 ? window.label.slice(separator + 3) : window.label;
}

export function pickerQuotaSummary(
  provider: Pick<ServerProvider, "driver" | "models" | "usageLimits"> | undefined,
  resolve: M = mSource,
) {
  return pickerQuotaDetails(provider, resolve).summary;
}

/** @public */
export function cursorUsageWindowDetails(id: string, pool: LimitPool, resolve: M = mSource) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(presentations: LimitPresentations, resolve: M = mSource) {
  return collectExternalUsageLinksWith(presentations, (provider, environment) =>
    resolve(msg`${{ provider }} on ${{ environment }}`),
  );
}

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: M = mSource,
): string | null {
  if (limits.needsUsageAccess) {
    return resolve(msg("Allow usage access to show this agent's limits."));
  }
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? resolve(msg("This account has no subscription limits."));
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? resolve(msg("Could not read limits."));
  }
  return limits.windows.length === 0 ? resolve(msg("No limits reported.")) : null;
}

/** @public */
export interface LimitNotice {
  readonly text: string;
  readonly action?: {
    readonly label: string;
    readonly url: string;
  };
}

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: M = mSource,
): readonly LimitNotice[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${subject} (${environmentLabel})` : subject;
  const notices = new Map<string, LimitNotice>();
  const addNotice = (text: string, action?: LimitNotice["action"]) => {
    const existing = notices.get(text);
    if (!existing || (!existing.action && action)) {
      notices.set(text, action ? { text, action } : { text });
    }
  };
  // A failed hub read needs no notice when another report already shows the account's row.
  const failedAccounts = unshownFailedHubAccounts(presentations);
  for (const presentation of presentations.values()) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      // A bare unsupported means the account has no limits; an external usage link shows its message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message || limits.externalUsage)
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, resolve) : null;
      const name = provider.displayName?.trim() || String(provider.driver);
      if (notice)
        addNotice(`${label(environmentLabel, name)}: ${notice}`, limits?.unavailable?.action);
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.error) {
        addNotice(`${label(environmentLabel, source.label)}: ${source.error}`);
      } else if (source.accounts.length === 0 && source.unreadProviders?.length) {
        addNotice(
          resolve(
            msg`${{ source: label(environmentLabel, source.label) }}: No Codex, Claude, or Grok accounts. Skipped ${{ providers: source.unreadProviders.join(", ") }}.`,
          ),
        );
      } else if (
        (source.kind === "cliproxy"
          ? source.accounts.length
          : (source.quotaAccounts?.length ?? 0)) === 0
      ) {
        addNotice(
          resolve(msg`${{ source: label(environmentLabel, source.label) }}: No accounts reported.`),
        );
      }
      for (const account of source.accounts) {
        const name = failedAccounts.get(account);
        if (name === undefined) continue;
        const notice = limitsNotice(account.usageLimits, resolve);
        if (notice) {
          const target =
            presentations.size > 1
              ? `${source.label} (${environmentLabel}, ${name})`
              : `${source.label} (${name})`;
          addNotice(`${target}: ${notice}`, account.usageLimits.unavailable?.action);
        }
      }
    }
  }
  return [...notices.values()];
}

/** @public */
export function formatDuration(ms: number, resolve: M = mSource): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  // Time still left under a minute counts as a minute, so a countdown never reads "0m" early.
  return resolve(msg`${{ minutes: remaining > 0 ? Math.max(1, minutes) : 0 }}m`);
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: M = mSource,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      const values = { label: option.label, count: option.availableCount };
      return {
        key: option.creditId,
        summary: expires
          ? resolve(
              msg`${{ label: values.label }}: ${{ count: values.count }} left, expires in ${{ expires }}`,
            )
          : resolve(msg`${{ label: values.label }}: ${{ count: values.count }} left`),
        actionLabel: resolve(msg({ context: "button that redeems a reset credit" })`Use`),
        confirmDescription: resolve(
          msg`${{ label: option.label }}: ${{ description: option.description }} This cannot be undone.`,
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg`${{ count }} banked, expires in ${{ expires }}`)
              : resolve(msg`${{ count }} banked`)
            : expires
              ? resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked, next expires in ${{ expires }}`,
                      other: part`${{ count }} reset credits banked, next expires in ${{ expires }}`,
                    },
                  )}`,
                )
              : resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked`,
                      other: part`${{ count }} reset credits banked`,
                    },
                  )}`,
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: M = mSource,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(msg({ context: "time until a usage window resets" })`in ${{ duration }}`);
  }
  if (style === "refill") return resolve(msg`↻ ${{ duration }}`);
  return resolve(msg`resets in ${{ duration }}`);
}

/** @public */
export function formatEstimatePresetLabel(
  preset: EstimatedUsageLimitPreset,
  resolve: M = mSource,
): string {
  switch (preset) {
    case "auto":
      return resolve(msg({ context: "automatic estimated limit tier" })`Auto`);
    case "team-premium":
      return resolve(msg("Team Premium"));
    case "team-standard":
      return resolve(msg("Team Standard"));
    case "custom":
      return resolve(msg({ context: "custom estimated limit budget" })`Custom`);
    case "off":
      return resolve(msg({ context: "estimated limit disabled" })`Off`);
  }
}

/** @public */
export function formatEstimateResetModeLabel(
  resetMode: EstimatedUsageLimitResetMode,
  resolve: M = mSource,
): string {
  return resetMode === "weekly-sunday-pt"
    ? resolve(msg("Weekly (Sun 00:00 PT)"))
    : resolve(msg("Rolling 7 days"));
}
