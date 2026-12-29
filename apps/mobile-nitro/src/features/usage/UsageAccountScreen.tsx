import { useAtomValue } from "@effect/atom-react";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { resetCreditFailureText } from "@t3tools/client-runtime/state/usage";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  EstimatedUsageLimitBasis,
  EstimatedUsageLimitPreset,
  EstimatedUsageLimitResetMode,
  ProviderConsumeResetCreditInput,
  ProviderConsumeResetCreditOutcome,
  ServerProviderResetCredits,
} from "@t3tools/contracts/providerUsageLimits";
import type { EstimatedUsageLimitOverride } from "@t3tools/contracts/settings";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import {
  ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
  ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
  collectLimitAccounts,
  collectLimitPools,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import {
  formatEstimatePresetLabel,
  formatEstimateResetModeLabel,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, part, plural } from "gt-i18n";
import { type ReactNode, useState } from "react";
import { useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import type { UsageRoutes } from "../../routes.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  environmentSession,
  readEnvironmentScope,
  serverEnvironment,
  sessionHasScope,
  useEnvironmentScope,
} from "../../state/server.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { selectPresentations, useNowMinuteMs } from "./UsageLimits.tsx";
import { refreshEnvironmentLimits } from "./usageLimitsRefresh.ts";

const wholeUsdFormatters = new Map<string, Intl.NumberFormat>();

function formatWholeUsd(value: number, locale: string): string {
  const resolved = locale === "en" ? "en-US" : locale;
  let formatter = wholeUsdFormatters.get(resolved);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(resolved, {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    });
    wholeUsdFormatters.set(resolved, formatter);
  }
  return formatter.format(value);
}

const OUTCOME_TEXT: Record<ProviderConsumeResetCreditOutcome, string> = {
  reset: msg("Reset applied. Your windows have cleared."),
  nothingToReset: msg("Nothing to reset right now."),
  noCredit: msg("No reset credit left."),
  alreadyRedeemed: msg("That credit was already redeemed."),
};

function Card(props: { readonly children: ReactNode; readonly gap?: number }) {
  const theme = useTheme();
  return (
    <View
      layout={{ gap: props.gap ?? 12, padding: 16 }}
      style={{ background: theme.groupedCard, cornerRadius: 24, cornerCurve: "continuous" }}
    >
      {props.children}
    </View>
  );
}

function PillButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const active = props.active === true;
  return (
    <Pressable
      onPress={props.onPress}
      disabled={props.disabled}
      layout={{
        minHeight: 36,
        justifyContent: "center",
        paddingLeft: 14,
        paddingRight: 14,
        borderWidth: 1,
      }}
      style={{
        background: active ? theme.primary : theme.subtle,
        borderColor: active ? theme.primary : theme.borderSubtle,
        cornerRadius: 18,
        opacity: props.disabled ? 0.45 : 1,
      }}
    >
      <Text
        fontSize={13}
        fontWeight="medium"
        color={active ? theme.primaryForeground : theme.foreground}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function BreakdownRow(props: { readonly label: string; readonly value: string }) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      }}
    >
      <Text fontSize={13} color={theme.secondary}>
        {props.label}
      </Text>
      <Text
        fontSize={13}
        fontWeight="medium"
        color={theme.foreground}
        textAlign="end"
        numberOfLines={0}
        layout={{ flexShrink: 1 }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function EstimateControls(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly workspaceManaged: boolean;
  readonly estimate: EstimatedUsageLimitBasis;
  readonly override: EstimatedUsageLimitOverride | undefined;
  readonly locale: string;
}) {
  const { environmentId, instanceId, workspaceManaged, estimate, override, locale } = props;
  const theme = useTheme();
  const m = useMessages();
  const canWriteScope = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canWriteScope || !canUpdateSettings) return null;

  const currentPreset: EstimatedUsageLimitPreset = override?.preset ?? "auto";
  const currentResetMode: EstimatedUsageLimitResetMode = override?.resetMode ?? estimate.resetMode;

  const saveEstimate = async (next: EstimatedUsageLimitOverride | null) => {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    setSaving(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId,
        input: {
          patch: {
            usageLimitEstimates: {
              [instanceId]: next,
            },
          },
        },
      },
      { reportFailure: false },
    );
    setSaving(false);
    if (result._tag === "Success") {
      void refreshEnvironmentLimits(appAtomRegistry, environmentId);
      return;
    }
    setError(mNow(msg("Could not update estimate settings.")));
  };

  const selectPreset = (preset: "auto" | "team-standard" | "team-premium" | "off") => {
    if (saving || preset === currentPreset) return;
    const next: EstimatedUsageLimitOverride | null =
      preset === "auto" && currentResetMode === "rolling-7d" && workspaceManaged
        ? null
        : { preset, resetMode: currentResetMode };
    void saveEstimate(next);
  };

  const selectResetMode = (resetMode: EstimatedUsageLimitResetMode) => {
    if (saving || resetMode === currentResetMode) return;
    const next: EstimatedUsageLimitOverride | null =
      currentPreset === "auto" && resetMode === "rolling-7d" && workspaceManaged
        ? null
        : {
            preset: currentPreset,
            resetMode,
            ...(currentPreset === "custom" && override?.weeklyBudgetUsd !== undefined
              ? { weeklyBudgetUsd: override.weeklyBudgetUsd }
              : {}),
          };
    void saveEstimate(next);
  };

  const presetOptions = [
    { preset: "auto" as const, label: formatEstimatePresetLabel("auto", m) },
    {
      preset: "team-standard" as const,
      label: m(
        msg`${{ preset: formatEstimatePresetLabel("team-standard", m) }} (${{ amount: formatWholeUsd(ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD, locale) }})`,
      ),
    },
    {
      preset: "team-premium" as const,
      label: m(
        msg`${{ preset: formatEstimatePresetLabel("team-premium", m) }} (${{ amount: formatWholeUsd(ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD, locale) }})`,
      ),
    },
    { preset: "off" as const, label: formatEstimatePresetLabel("off", m) },
  ];

  const resetOptions = [
    { mode: "rolling-7d" as const, label: formatEstimateResetModeLabel("rolling-7d", m) },
    {
      mode: "weekly-sunday-pt" as const,
      label: formatEstimateResetModeLabel("weekly-sunday-pt", m),
    },
  ];

  return (
    <View layout={{ gap: 12 }}>
      <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />
      <View layout={{ gap: 8 }}>
        <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
          {m(msg("Estimate preset"))}
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {presetOptions.map((option) => (
            <PillButton
              key={option.preset}
              label={option.label}
              active={currentPreset === option.preset}
              disabled={saving}
              onPress={() => selectPreset(option.preset)}
            />
          ))}
        </View>
      </View>
      <View layout={{ gap: 8 }}>
        <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
          {m(msg("Reset cadence"))}
        </Text>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {resetOptions.map((option) => (
            <PillButton
              key={option.mode}
              label={option.label}
              active={currentResetMode === option.mode}
              disabled={saving}
              onPress={() => selectResetMode(option.mode)}
            />
          ))}
        </View>
      </View>
      {error === null ? null : (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {error}
        </Text>
      )}
    </View>
  );
}

/** apps/mobile confirms in an alert; Nitro has none, so the confirmation opens in place. */
export function ResetCredits(props: {
  readonly environmentId: EnvironmentId;
  readonly input: ProviderConsumeResetCreditInput;
  readonly credits: ServerProviderResetCredits;
  readonly now: number;
}) {
  const theme = useTheme();
  const m = useMessages();
  const canManage = useAtomValue(
    environmentSession.sessionStateAtom(props.environmentId),
    (result) => sessionHasScope(result, AuthProvidersManageScope),
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const redeem = async (choice: ResetCreditChoice) => {
    if (!readEnvironmentScope(props.environmentId, AuthProvidersManageScope)) return;
    setConfirming(null);
    setBusyKey(choice.key);
    setStatus(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.consumeResetCredit,
      { environmentId: props.environmentId, input: choice.input },
      { reportFailure: false },
    );
    setBusyKey(null);
    setStatus(
      result._tag === "Success"
        ? (result.value.warning ?? mNow(OUTCOME_TEXT[result.value.outcome]))
        : resetCreditFailureText(result, mNow),
    );
  };

  return (
    <View layout={{ gap: 8 }}>
      {resetCreditChoices(props.credits, props.input, props.now, false, m).map((choice) => (
        <View key={choice.key} layout={{ gap: 8 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
            <Text fontSize={12} color={theme.tertiary} numberOfLines={0} layout={{ flexShrink: 1 }}>
              {choice.summary}
            </Text>
            {choice.availableCount > 0 && confirming !== choice.key ? (
              <PillButton
                label={
                  busyKey === choice.key
                    ? m(msg({ context: "reset credit is being used" })`Using…`)
                    : choice.actionLabel
                }
                disabled={busyKey !== null || !canManage}
                onPress={() => setConfirming(choice.key)}
              />
            ) : null}
          </View>
          {confirming === choice.key ? (
            <View layout={{ gap: 8 }}>
              <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                {m(msg("Use a reset credit?"))}
              </Text>
              <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
                {choice.confirmDescription}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <PillButton label={m(msg("Cancel"))} onPress={() => setConfirming(null)} />
                <PillButton label={m(msg("Use credit"))} onPress={() => void redeem(choice)} />
              </View>
            </View>
          ) : null}
        </View>
      ))}
      {canManage ? null : (
        <Text fontSize={12} color={theme.tertiary}>
          {m(msg("This connection cannot manage provider accounts."))}
        </Text>
      )}
      {status === null ? null : (
        <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
          {status}
        </Text>
      )}
    </View>
  );
}

export function UsageAccountScreen() {
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const theme = useTheme();
  const m = useMessages();
  const locale = useFormattingLocale();
  const { accountKey, windowId, windowKind, environmentIds } = useRoute()
    .params as UsageRoutes["UsageAccount"];
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const now = useNowMinuteMs();
  const [revealed, setRevealed] = useState(false);
  const selected = selectPresentations(
    presentations,
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id))),
  );
  const accounts = collectLimitAccounts(selected);
  const account = accounts.find((candidate) => candidate.key === accountKey);
  const pool = collectLimitPools(accounts, now)
    .find((candidate) => candidate.driver === account?.driver)
    ?.windows.find(
      (candidate) =>
        candidate.id === windowId &&
        candidate.kind === windowKind &&
        candidate.members.some((member) => member.account.key === accountKey),
    );
  const window = pool?.members.find((member) => member.account.key === accountKey)?.window;
  const evenPace = window ? paceRemainingPercent(window, now) : null;
  const reset = pool?.resets.find((candidate) => candidate.member.account.key === accountKey);
  const estimate = account?.limits.estimate;
  const isEstimated = window?.estimated === true || estimate !== undefined;
  const primaryEnvironment = account?.environments[0];
  const primaryConfig = primaryEnvironment
    ? (presentations.get(primaryEnvironment.environmentId)?.serverConfig ?? null)
    : null;
  const canConfigureEstimate =
    estimate !== undefined &&
    account?.instanceId !== null &&
    account?.instanceId !== undefined &&
    primaryEnvironment !== undefined &&
    primaryConfig?.environment.capabilities.usageLimitEstimates === true;

  return (
    <ScrollPage
      gap={20}
      paddingTop={20}
      paddingBottom={20}
      paddingHorizontal={20}
      background={theme.screen}
    >
      {!account || !window ? (
        <Text fontSize={16} color={theme.secondary} numberOfLines={0}>
          {m(msg("This account is no longer reporting limits on the selected environments."))}
        </Text>
      ) : (
        <>
          <View layout={{ gap: 8 }}>
            <Text fontSize={20} fontWeight="bold" color={theme.foreground}>
              {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
            </Text>
            {account.email ? (
              <Pressable
                onPress={() => setRevealed((value) => !value)}
                layout={{ minHeight: 44, justifyContent: "center" }}
              >
                <Text fontSize={14} color={theme.secondary}>
                  {revealed ? account.email : "••••••@••••••"}
                </Text>
              </Pressable>
            ) : null}
            {account.plan ? (
              <Text fontSize={14} color={theme.secondary}>
                {account.plan}
              </Text>
            ) : null}
          </View>
          <Card>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                {window.label}
              </Text>
              {isEstimated ? (
                <View
                  layout={{
                    paddingLeft: 8,
                    paddingRight: 8,
                    paddingTop: 2,
                    paddingBottom: 2,
                    borderWidth: 1,
                  }}
                  style={{
                    background: theme.subtle,
                    borderColor: theme.border,
                    cornerRadius: 999,
                  }}
                >
                  <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
                    {m(msg({ context: "usage limit estimate badge" })`Estimated`)}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text fontSize={30} fontWeight="bold" color={theme.foreground}>
              {showUsed
                ? isEstimated
                  ? m(
                      msg`~${{ used: usageLimitDisplayPercent(remainingPercent(window), true) }}% used`,
                    )
                  : m(
                      msg`${{ used: usageLimitDisplayPercent(remainingPercent(window), true) }}% used`,
                    )
                : isEstimated
                  ? m(msg`~${{ remaining: remainingPercent(window) }}% left`)
                  : m(msg`${{ remaining: remainingPercent(window) }}% left`)}
            </Text>
            {window.resetsAt ? (
              <Text fontSize={14} color={theme.secondary}>
                {m(
                  msg`Resets ${{
                    time: new Date(window.resetsAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }),
                  }}`,
                )}
              </Text>
            ) : null}
            {evenPace === null ? null : (
              <Text fontSize={14} color={theme.secondary}>
                {showUsed
                  ? m(
                      msg`Even pace: ${{ elapsed: usageLimitDisplayPercent(evenPace, true) }}% used by now`,
                    )
                  : m(msg`Even pace: ${{ evenPace }}% left by now`)}
              </Text>
            )}
            {reset && reset.restoresPercent > 0 ? (
              <Text fontSize={14} color={theme.secondary}>
                {m(msg`Restores ${{ percent: reset.restoresPercent }}% of the pool`)}
              </Text>
            ) : null}
            {estimate ? (
              <View layout={{ gap: 8 }}>
                <View layout={{ height: 1 }} style={{ background: theme.borderSubtle }} />
                <BreakdownRow
                  label={m(msg({ context: "estimated usage limit tier" })`Plan`)}
                  value={
                    estimate.inferred
                      ? m(
                          msg`${{ preset: formatEstimatePresetLabel(estimate.preset, m) }} (Inferred)`,
                        )
                      : formatEstimatePresetLabel(estimate.preset, m)
                  }
                />
                <BreakdownRow
                  label={m(msg({ context: "estimated usage spend vs budget" })`Spend`)}
                  value={`${formatUsd(estimate.spentUsd, locale)} / ${formatUsd(estimate.weeklyBudgetUsd, locale)}`}
                />
                {estimate.recent5hUsd > 0 ? (
                  <BreakdownRow
                    label={m(msg({ context: "spend over the last 5 hours" })`Last 5h`)}
                    value={formatUsd(estimate.recent5hUsd, locale)}
                  />
                ) : null}
                <BreakdownRow
                  label={m(msg({ context: "estimated usage calls and tokens" })`Activity`)}
                  value={m(
                    msg`${plural(
                      { calls: estimate.windowRecords },
                      {
                        one: part`${{ formatted: formatCount(estimate.windowRecords, locale) }} call`,
                        other: part`${{ formatted: formatCount(estimate.windowRecords, locale) }} calls`,
                      },
                    )}, ${plural(
                      { tokenCount: estimate.windowTokens },
                      {
                        one: part`${{ tokens: formatTokens(estimate.windowTokens, locale) }} token`,
                        other: part`${{ tokens: formatTokens(estimate.windowTokens, locale) }} tokens`,
                      },
                    )}`,
                  )}
                />
                <BreakdownRow
                  label={m(msg({ context: "estimated usage reset schedule" })`Reset cadence`)}
                  value={formatEstimateResetModeLabel(estimate.resetMode, m)}
                />
                <Text fontSize={12} color={theme.tertiary} numberOfLines={0}>
                  {m(msg("Local estimate. Switches to live limits automatically if reported."))}
                </Text>
                {estimate.upstreamNotice ? (
                  <Text fontSize={12} color={theme.tertiary} numberOfLines={0}>
                    {estimate.upstreamNotice}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {canConfigureEstimate && account.instanceId && primaryEnvironment ? (
              <EstimateControls
                environmentId={primaryEnvironment.environmentId}
                instanceId={account.instanceId}
                workspaceManaged={account.limits.workspaceManaged === true}
                estimate={estimate}
                override={primaryConfig?.settings.usageLimitEstimates[account.instanceId]}
                locale={locale}
              />
            ) : null}
          </Card>
          <Card gap={8}>
            <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
              {account.environments.length
                ? m(
                    msg({
                      context: "heading for environments signed in to the account",
                    })`Signed in`,
                  )
                : m(msg({ context: "heading for where account limits come from" })`Source`)}
            </Text>
            {account.environments.length ? (
              account.environments.map((environment) => (
                <Text key={environment.environmentId} fontSize={14} color={theme.secondary}>
                  {environment.label}
                </Text>
              ))
            ) : (
              <Text fontSize={14} color={theme.secondary}>
                {account.sourceLabel ?? ""}
              </Text>
            )}
          </Card>
          {account.redeem && account.limits.resetCredits ? (
            <Card>
              <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                {m(msg("Reset credits"))}
              </Text>
              <ResetCredits
                key={account.key}
                environmentId={account.redeem.environmentId}
                input={account.redeem.input}
                credits={account.limits.resetCredits}
                now={now}
              />
            </Card>
          ) : null}
        </>
      )}
    </ScrollPage>
  );
}
