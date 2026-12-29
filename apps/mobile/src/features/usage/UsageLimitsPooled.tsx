import { usageLimitsShowUsedAtom } from "../../state/preferences";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  EstimatedUsageLimitBasis,
  EstimatedUsageLimitPreset,
  EstimatedUsageLimitResetMode,
} from "@t3tools/contracts/providerUsageLimits";
import type { EstimatedUsageLimitOverride } from "@t3tools/contracts/settings";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import {
  ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
  ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type LimitAccount,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatEstimatePresetLabel,
  formatEstimateResetModeLabel,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useGT, useMessages, Var, plural, part } from "gt-react-native";
import { type ReactNode, use, useContext, useId, useState } from "react";
import { Pressable, View } from "react-native";
import { useNowMinuteMs } from "../../lib/clock";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Defs, Path, Pattern, Rect, Svg } from "react-native-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MessageResolver } from "../../i18n/messages";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useAtomValueWhileVisible } from "../home/home-route-visibility";
import { refillLabel, ResetCredits, resetLabels } from "./UsageLimitsSection";
import { refreshEnvironmentLimits } from "./usageLimitsRefresh";
import { usageProviderKind, useProviderColors } from "./usageProviders";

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

function EstimatedBadge({ full = false }: { readonly full?: boolean }) {
  const gt = useGT();
  return (
    <View className="rounded-full border border-dashed border-border bg-subtle px-1.5 py-0.5">
      <Text className="text-3xs font-t3-medium text-foreground-muted">
        {full
          ? gt({ context: "usage limit estimate badge" })`Estimated`
          : gt({ context: "short usage limit estimate badge" })`Est.`}
      </Text>
    </View>
  );
}

const PACE_LABEL = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
} as const;

function accountName(account: LimitAccount, resolve: MessageResolver) {
  if (account.displayName) return account.displayName;
  if (!account.email) return providerClients.get(account.driver)?.label ?? account.driver;
  return (
    emailInitials(account.email) || resolve(msg({ context: "fallback account name" })`Account`)
  );
}

function emailInitials(email: string) {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase();
}

function accountHue(email: string) {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

// Same hashed hue as the web account chip, so an account keeps its color across clients.
function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  return (
    <View
      className="size-5 items-center justify-center rounded-full"
      style={{ backgroundColor: `hsl(${hue}, 45%, 82%)` }}
    >
      <Text className="text-[9px] font-t3-bold" style={{ color: `hsl(${hue}, 45%, 28%)` }}>
        {emailInitials(email)}
      </Text>
    </View>
  );
}

// Same gap-and-tick as the Limits rows; labeled pooled bars use edge notches to stay off text.
function PaceGap({
  timeLeft,
  children,
  notched = false,
}: {
  readonly timeLeft: number | null;
  readonly children: ReactNode;
  readonly notched?: boolean;
}) {
  const [width, setWidth] = useState(0);
  const tickX =
    timeLeft === null || width < 6
      ? null
      : Math.min(Math.max((width * timeLeft) / 100, 3), width - 3);
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {tickX === null || notched
        ? children
        : (
            [
              [0, tickX - 3],
              [tickX + 3, width],
            ] as const
          ).map(([start, end]) => (
            <View
              key={start}
              className="absolute top-0 bottom-0 overflow-hidden"
              style={{ left: start, width: end - start }}
            >
              <View className="absolute top-0 bottom-0" style={{ left: -start, width }}>
                {children}
              </View>
            </View>
          ))}
      {tickX !== null && notched ? (
        (["top", "bottom"] as const).map((edge) => (
          <View
            key={edge}
            className={
              edge === "top"
                ? "absolute top-0 h-1.5 w-1.5 items-center rounded-b-[2px] bg-grouped-card py-px"
                : "absolute bottom-0 h-1.5 w-1.5 items-center rounded-t-[2px] bg-grouped-card py-px"
            }
            style={{ left: tickX - 3 }}
          >
            <View className="w-0.5 flex-1 rounded-full bg-foreground" />
          </View>
        ))
      ) : tickX !== null ? (
        <View
          className="absolute top-0.5 bottom-0.5 w-0.5 rounded-full bg-foreground"
          style={{ left: tickX - 1 }}
        />
      ) : null}
    </View>
  );
}

function AccountSegment({
  remaining,
  color,
  refillPercent,
  solid = false,
  estimated = false,
}: {
  readonly remaining: number;
  readonly color: string;
  readonly refillPercent: number;
  readonly solid?: boolean;
  readonly estimated?: boolean;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const patternId = useId().replace(/:/g, "");
  const estPatternId = `${patternId}-est`;
  const [size, setSize] = useState({ width: 0, height: 0 });
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const borderRadius = solid ? size.height / 2 : 6;
  return (
    <View
      pointerEvents="none"
      className="absolute inset-0"
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) =>
          previous.width === width && previous.height === height ? previous : { width, height },
        );
      }}
    >
      {size.width > 0 && size.height > 0 ? (
        // Numeric canvas dimensions clear Android SVG geometry cached before a segment resized.
        // The shapes are numeric too: iOS resolves percentages against the canvas size it first drew.
        <Svg width={size.width} height={size.height} accessible={false}>
          <Defs>
            <Pattern id={patternId} width={6} height={6} patternUnits="userSpaceOnUse">
              <Path d="M-1 1L1 -1M0 6L6 0M5 7L7 5" stroke={color} strokeWidth={1} opacity={0.22} />
            </Pattern>
            {estimated ? (
              <Pattern id={estPatternId} width={6} height={6} patternUnits="userSpaceOnUse">
                <Path
                  d="M-1 1L1 -1M0 6L6 0M5 7L7 5"
                  stroke={color}
                  strokeWidth={1.25}
                  opacity={solid ? 0.42 : 0.34}
                />
              </Pattern>
            ) : null}
          </Defs>
          <Rect
            width={(size.width * displayed) / 100}
            height={size.height}
            fill={color}
            opacity={estimated ? (solid ? 0.48 : 0.2) : solid ? 0.85 : 0.35}
          />
          {estimated && displayed > 0 ? (
            <Rect
              width={(size.width * displayed) / 100}
              height={size.height}
              fill={`url(#${estPatternId})`}
            />
          ) : null}
          {refillPercent > 0 ? (
            <Rect
              x={
                (size.width *
                  (showUsed
                    ? Math.max(0, 100 - remaining - refillPercent)
                    : 100 - Math.min(100 - remaining, refillPercent))) /
                100
              }
              width={(size.width * Math.min(100 - remaining, refillPercent)) / 100}
              height={size.height}
              fill={`url(#${patternId})`}
            />
          ) : null}
          {estimated && size.width > 2 && size.height > 2 ? (
            <Rect
              x={0.5}
              y={0.5}
              width={size.width - 1}
              height={size.height - 1}
              rx={borderRadius}
              ry={borderRadius}
              fill="none"
              stroke={color}
              strokeWidth={1}
              strokeOpacity={0.5}
              strokeDasharray="3 2.5"
            />
          ) : null}
        </Svg>
      ) : null}
    </View>
  );
}

function PoolWindowRow({
  pool,
  color,
  now,
  environmentIds,
  label,
  heading,
  accountLabel,
  description,
  wide,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly environmentIds: readonly string[] | null;
  readonly label?: string | null;
  readonly heading?: ReactNode;
  readonly accountLabel: string;
  readonly description?: string;
  readonly wide: boolean;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const [barWidth, setBarWidth] = useState(0);
  // Each segment needs room for its account, percent and reset to label itself.
  const segmentWidth = barWidth / Math.max(pool.columns.length, 1);
  const inlineLabels = wide && segmentWidth >= 96;
  const inlineReset = wide && segmentWidth >= 150;
  const inlineName = wide && segmentWidth >= 220;
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  const openAccount = (account: LimitAccount) =>
    navigation.navigate("SettingsUsageAccount", {
      accountKey: account.key,
      windowId: pool.id,
      windowKind: pool.kind,
      environmentIds,
    });
  const single = pool.columns.length === 1 ? pool.members[0] : undefined;
  const refill = nextRefill
    ? refillLabel(nextRefill.member.window, now, nextRefill.restoresPercent, m)
    : null;
  const reset = refill ?? (single && resetLabels(single.window, now, m)?.full);
  const timeLeft = single ? paceRemainingPercent(single.window, now) : null;
  const quotaLabel = showUsed
    ? pool.estimated
      ? gt`~${{ used: usageLimitDisplayPercent(pool.remainingPercent, true) }}% used`
      : gt`${{ used: usageLimitDisplayPercent(pool.remainingPercent, true) }}% used`
    : pool.estimated
      ? gt`~${{ remaining: pool.remainingPercent }}% left`
      : gt`${{ remaining: pool.remainingPercent }}% left`;
  const spendCaption =
    pool.estimated && pool.estimatedSpentUsd !== null && pool.estimatedBudgetUsd !== null
      ? `${formatUsd(pool.estimatedSpentUsd, locale)} / ${formatUsd(pool.estimatedBudgetUsd, locale)}`
      : null;
  const summary = (
    <View className="gap-1.5">
      <View className="flex-row items-center gap-2">
        {heading ??
          (label !== null ? (
            <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
              <Text className="shrink text-base font-t3-medium text-foreground">
                {label ?? pool.label}
              </Text>
              {pool.estimated ? <EstimatedBadge /> : null}
            </View>
          ) : pool.estimated ? (
            <View className="min-w-0 flex-1 flex-row items-center">
              <EstimatedBadge />
            </View>
          ) : null)}
        {heading && pool.estimated ? <EstimatedBadge /> : null}
        <Text className="text-base font-t3-medium tabular-nums text-foreground">{quotaLabel}</Text>
        {single ? (
          <SymbolView
            name="chevron.right"
            size={12}
            tintColorClassName="accent-foreground-tertiary"
          />
        ) : null}
      </View>
      {description ? <Text className="text-sm text-foreground-muted">{description}</Text> : null}
      {single ? (
        <View className="h-2.5">
          <PaceGap
            timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}
          >
            <View className="absolute inset-0 overflow-hidden rounded-full bg-subtle">
              <AccountSegment
                remaining={pool.remainingPercent}
                color={normalizeProviderAccentColor(single.account.accentColor) ?? color}
                refillPercent={single.window.resetsAt ? single.refillPercent : 0}
                solid
                estimated={pool.estimated}
              />
            </View>
          </PaceGap>
        </View>
      ) : null}
      {spendCaption || reset || pool.pace ? (
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            {spendCaption ? (
              <Text className="text-xs tabular-nums text-foreground-muted">{spendCaption}</Text>
            ) : null}
            {reset ? (
              <Text className="text-sm tabular-nums text-foreground-muted">{reset}</Text>
            ) : null}
          </View>
          {pool.pace ? (
            <Text className="text-sm text-foreground-muted">{m(PACE_LABEL[pool.pace])}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  if (single) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[
          accountLabel,
          label === null ? null : (label ?? pool.label),
          pool.estimated ? gt({ context: "usage limit estimate badge" })`Estimated` : null,
          description,
          quotaLabel,
          spendCaption,
          timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
          reset,
          pool.pace && m(PACE_LABEL[pool.pace]),
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint={gt`Show account details`}
        onPress={() => openAccount(single.account)}
        className="min-h-[44px] justify-center active:opacity-60"
      >
        {summary}
      </Pressable>
    );
  }
  const bar = (
    <View
      className="flex-row gap-1"
      onLayout={(event) => setBarWidth(event.nativeEvent.layout.width)}
    >
      {pool.columns.map((member, index) => {
        if (!member.window)
          return (
            <View
              key={member.account.key}
              className={wide ? "h-9 min-w-0 flex-1" : "h-7 min-w-0 flex-1"}
            />
          );
        const { account, window } = member;
        const segmentEstimated = window.estimated === true;
        const remaining = remainingPercent(window);
        const used = usageLimitDisplayPercent(remaining, true);
        const timeLeft = paceRemainingPercent(window, now);
        const credits = account.limits.resetCredits?.availableCount ?? 0;
        const resetsIn = resetLabels(window, now, m)?.compact;
        const baseSegmentLabel = showUsed
          ? timeLeft === null
            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used`
            : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ timeLeft }}% of the window left`
          : timeLeft === null
            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left`
            : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ timeLeft }}% of the window left`;
        return (
          <Pressable
            key={account.key}
            accessibilityRole="button"
            accessibilityLabel={
              segmentEstimated
                ? `${baseSegmentLabel}, ${gt({ context: "usage limit estimate badge" })`Estimated`}`
                : baseSegmentLabel
            }
            accessibilityHint={gt`Show account details`}
            onPress={() => openAccount(account)}
            className={wide ? "h-9 min-w-0 flex-1 rounded-md" : "h-7 min-w-0 flex-1 rounded-md"}
          >
            <PaceGap
              timeLeft={timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed)}
              notched
            >
              <View className="absolute inset-0 rounded-md bg-subtle" />
              <View className="absolute inset-0 overflow-hidden rounded-md">
                <AccountSegment
                  remaining={remainingPercent(window)}
                  color={normalizeProviderAccentColor(account.accentColor) ?? color}
                  refillPercent={window.resetsAt ? member.refillPercent : 0}
                  estimated={segmentEstimated}
                />
              </View>
            </PaceGap>
            {inlineLabels ? (
              <View
                pointerEvents="none"
                className="absolute inset-0 flex-row items-center justify-between gap-2 overflow-hidden rounded-md px-2"
              >
                <View className="min-w-0 shrink flex-row items-center gap-1.5">
                  {account.email ? <AccountChip email={account.email} /> : null}
                  {account.email && !(account.displayName && inlineName) ? null : (
                    <Text
                      numberOfLines={1}
                      className="min-w-0 shrink text-xs font-t3-medium text-foreground"
                    >
                      {accountName(account, m)}
                    </Text>
                  )}
                  <Text className="text-sm font-t3-bold tabular-nums text-foreground">
                    {segmentEstimated ? "~" : ""}
                    {usageLimitDisplayPercent(remainingPercent(window), showUsed)}%
                  </Text>
                </View>
                {inlineReset && (resetsIn || credits) ? (
                  <View className="shrink-0 flex-row items-center gap-1 rounded bg-grouped-card/85 px-1.5 py-0.5">
                    {resetsIn ? (
                      <>
                        <SymbolView
                          name="arrow.clockwise"
                          size={11}
                          tintColorClassName="accent-foreground-muted"
                        />
                        <Text className="text-xs tabular-nums text-foreground-muted">
                          {resetsIn}
                        </Text>
                      </>
                    ) : null}
                    {credits ? (
                      <>
                        <SymbolView name="ticket" size={12} tintColorClassName="accent-icon" />
                        <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                          {credits}
                        </Text>
                      </>
                    ) : null}
                  </View>
                ) : null}
              </View>
            ) : (
              <View
                pointerEvents="none"
                className="absolute inset-0 items-center justify-center overflow-hidden rounded-md"
              >
                <Text
                  numberOfLines={1}
                  className="max-w-full shrink text-xs font-t3-medium tabular-nums text-foreground"
                >
                  {index + 1}
                </Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
  const legend = (
    <View>
      {pool.columns.map(({ account, window }, index) => {
        if (!window) return null;
        const segmentColor = normalizeProviderAccentColor(account.accentColor) ?? color;
        const segmentEstimated = window.estimated === true;
        const remaining = remainingPercent(window);
        const used = usageLimitDisplayPercent(remaining, true);
        const credits = account.limits.resetCredits?.availableCount ?? 0;
        const reset = resetLabels(window, now, m);
        const resetsIn = reset?.full;
        const baseLegendLabel = showUsed
          ? resetsIn && credits
            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ resetsIn }}, ${plural(
                { credits },
                {
                  one: part`${{ credits }} reset credit banked`,
                  other: part`${{ credits }} reset credits banked`,
                },
              )}`
            : resetsIn
              ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${{ resetsIn }}`
              : credits
                ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used, ${plural(
                    { credits },
                    {
                      one: part`${{ credits }} reset credit banked`,
                      other: part`${{ credits }} reset credits banked`,
                    },
                  )}`
                : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ used }}% used`
          : resetsIn && credits
            ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ resetsIn }}, ${plural(
                { credits },
                {
                  one: part`${{ credits }} reset credit banked`,
                  other: part`${{ credits }} reset credits banked`,
                },
              )}`
            : resetsIn
              ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${{ resetsIn }}`
              : credits
                ? gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left, ${plural(
                    { credits },
                    {
                      one: part`${{ credits }} reset credit banked`,
                      other: part`${{ credits }} reset credits banked`,
                    },
                  )}`
                : gt`Segment ${{ index: index + 1 }}, ${{ account: accountName(account, m) }}, ${{ remaining }}% left`;
        return (
          <Pressable
            key={account.key}
            accessibilityRole="button"
            accessibilityLabel={
              segmentEstimated
                ? `${baseLegendLabel}, ${gt({ context: "usage limit estimate badge" })`Estimated`}`
                : baseLegendLabel
            }
            accessibilityHint={gt`Show account details`}
            onPress={() => openAccount(account)}
            className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
          >
            <View
              className={
                segmentEstimated
                  ? "relative size-5 items-center justify-center overflow-hidden rounded-md border border-dashed border-border bg-subtle-strong"
                  : "relative size-5 items-center justify-center overflow-hidden rounded-md bg-subtle-strong"
              }
            >
              <View
                pointerEvents="none"
                className="absolute inset-0"
                style={{ backgroundColor: segmentColor, opacity: segmentEstimated ? 0.22 : 0.35 }}
              />
              <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                {index + 1}
              </Text>
            </View>
            <Text
              numberOfLines={1}
              className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
            >
              {accountName(account, m)}
            </Text>
            <Text className="text-sm font-t3-medium tabular-nums text-foreground">
              {segmentEstimated ? "~" : ""}
              {usageLimitDisplayPercent(remainingPercent(window), showUsed)}%
            </Text>
            <View className="flex-row items-center gap-2.5">
              {resetsIn ? (
                <View className="flex-row items-center gap-1">
                  <SymbolView
                    name="arrow.clockwise"
                    size={12}
                    tintColorClassName="accent-foreground-muted"
                  />
                  <Text className="text-xs tabular-nums text-foreground-muted">
                    {reset?.compact}
                  </Text>
                </View>
              ) : null}
              {credits ? (
                <View className="flex-row items-center gap-1">
                  <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                  <Text className="text-xs font-t3-medium tabular-nums text-foreground">
                    {credits}
                  </Text>
                </View>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
  if (wide) {
    return (
      <View className="flex-row items-center gap-6">
        <View className="w-44 gap-1">{summary}</View>
        <View className="min-w-0 flex-1 gap-1">
          {bar}
          {inlineLabels ? null : legend}
        </View>
      </View>
    );
  }
  return (
    <View className="gap-2">
      {summary}
      {bar}
      {legend}
    </View>
  );
}

export function UsageLimitsSection({
  now,
  failedLabels,
  selectedEnvironmentIds,
  wide = false,
}: {
  readonly now: number;
  readonly failedLabels: readonly string[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly wide?: boolean;
}) {
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValueWhileVisible(
    environmentPresentations.presentationsWithProvidersAtom,
    use(NativeWorkspaceTabActivityContext)?.active ?? true,
  );
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const pools = collectLimitPools(collectLimitAccounts(selected), now);
  const quotaSources = collectHttpQuotaSources(selected);
  const m = useMessages();
  const notices = collectLimitNotices(selected, m);
  const externalLinks = collectExternalUsageLinks(selected, m);
  const colors = useProviderColors();
  const gt = useGT();
  return (
    <View className="gap-4">
      {pools.length === 0 &&
      notices.length === 0 &&
      failedLabels.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <Text className="py-12 text-center text-base text-foreground-muted">
          {selected.size === 0
            ? gt`Select an environment to see limits.`
            : gt`No provider on the selected environments reports subscription limits.`}
        </Text>
      ) : null}
      {quotaSources.map((source) => (
        <View key={source.key} className="gap-3 rounded-[24px] bg-grouped-card p-4">
          <Text className="text-base font-t3-medium text-foreground">{source.label}</Text>
          {source.quotaAccounts?.map((account) => (
            <View key={account.id} className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground">{account.label}</Text>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = resetLabels(window, now, m);
                return (
                  <View key={window.id} className="gap-1.5 py-1">
                    <View className="flex-row justify-between gap-3">
                      <Text className="shrink text-sm text-foreground-muted">{window.label}</Text>
                      <Text className="text-sm text-foreground-muted">
                        {showUsed
                          ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                          : gt`${{ remaining }}% left`}
                        {reset ? ` (${reset.compact})` : ""}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      ))}
      {pools.map((pool) => {
        const windows = displayLimitWindows(pool);
        const single = pool.accounts.length === 1 ? pool.accounts[0] : undefined;
        const provider = providerClients.get(pool.driver)?.label ?? pool.driver;
        const account = single && accountName(single, m);
        const count = single?.limits.resetCredits?.availableCount ?? 0;
        const credits =
          count > 0
            ? gt`${plural({ count }, { one: part`${{ count }} reset credit banked`, other: part`${{ count }} reset credits banked` })}`
            : undefined;
        const accountLabel = [provider, account === provider ? null : account, credits]
          .filter(Boolean)
          .join(", ");
        const heading = (
          <View className="min-w-0 grow shrink flex-row items-center gap-2">
            <ProviderIcon provider={pool.driver} size={20} />
            <View className="min-w-0 flex-1">
              <Text className="text-base font-t3-medium text-foreground">{provider}</Text>
              {account && account !== provider ? (
                <Text numberOfLines={1} className="text-sm text-foreground-muted">
                  {account}
                </Text>
              ) : null}
            </View>
            {count > 0 ? (
              <View className="flex-row items-center gap-1" accessible accessibilityLabel={credits}>
                <SymbolView name="ticket" size={13} tintColorClassName="accent-icon" />
                <Text className="text-sm font-t3-medium tabular-nums text-foreground">{count}</Text>
              </View>
            ) : null}
          </View>
        );
        const rows = windows.map((window) => ({
          window,
          details:
            pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined,
        }));
        const inlineHeading = rows.length === 1 && rows[0]?.details?.label === null;
        return (
          <View
            key={pool.driver}
            className="gap-4 rounded-[24px] border-continuous bg-grouped-card p-4"
          >
            {inlineHeading ? null : heading}
            {rows.map(({ window, details }) => (
              <PoolWindowRow
                key={`${window.estimated ? "estimated:" : ""}${window.kind}:${window.id}`}
                pool={window}
                color={colors[usageProviderKind(pool.driver) ?? "codex"]}
                now={now}
                environmentIds={
                  selectedEnvironmentIds === null ? null : [...selectedEnvironmentIds]
                }
                heading={inlineHeading ? heading : null}
                accountLabel={accountLabel}
                label={details?.label}
                description={details?.description}
                wide={wide}
              />
            ))}
          </View>
        );
      })}
      {externalLinks.map((link) => (
        <View
          key={`${link.driver}:${link.url}`}
          className="gap-3 rounded-xl border border-border-subtle p-4"
        >
          <Text className="text-base font-t3-medium text-foreground">{link.label}</Text>
          <Text className="text-xs text-foreground-muted">{link.accounts.join(", ")}</Text>
          {link.message ? (
            <Text className="text-sm text-foreground-muted">{link.message}</Text>
          ) : null}
          <Pressable
            accessibilityRole="link"
            className="min-h-11 justify-center"
            onPress={() => void tryOpenExternalUrl(link.url)}
          >
            <Text className="text-sm font-t3-medium text-primary-text">
              <T>Manage usage</T>
            </Text>
          </Pressable>
        </View>
      ))}
      {notices.length > 0 || failedLabels.length > 0 ? (
        <View
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="flex-row items-start gap-2 rounded-xl border border-warning-border bg-warning px-3.5 py-3"
        >
          <SymbolView
            name="exclamationmark.triangle"
            size={16}
            tintColorClassName="accent-warning-foreground"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            {notices.map((notice) => {
              const action = notice.action;
              return (
                <View key={notice.text} className="gap-1">
                  <Text className="text-sm font-t3-medium text-warning-foreground">
                    {notice.text}
                  </Text>
                  {action ? (
                    <Pressable
                      accessibilityRole="link"
                      className="min-h-11 justify-center self-start"
                      onPress={() => void tryOpenExternalUrl(action.url)}
                    >
                      <Text className="text-sm font-t3-medium text-warning-foreground underline">
                        {action.label}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
            {failedLabels.length > 0 ? (
              <Text className="text-sm font-t3-medium text-warning-foreground">
                <T>
                  <Var>{failedLabels.join(", ")}</Var> could not refresh limits. Showing the last
                  known values.
                </T>
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

type AccountScreenProps = StaticScreenProps<{
  accountKey: string;
  windowId: string;
  windowKind: LimitPoolWindow["kind"];
  environmentIds: readonly string[] | null;
}>;

function EstimateBreakdownRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  return (
    <View className="flex-row items-baseline justify-between gap-3">
      <Text className="text-xs text-foreground-muted">{label}</Text>
      <Text className="shrink text-right text-xs font-t3-medium tabular-nums text-foreground">
        {value}
      </Text>
    </View>
  );
}

function EstimateControls({
  environmentId,
  instanceId,
  workspaceManaged,
  estimate,
  override,
  locale,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly workspaceManaged: boolean;
  readonly estimate: EstimatedUsageLimitBasis;
  readonly override: EstimatedUsageLimitOverride | undefined;
  readonly locale: string;
}) {
  const registry = useContext(RegistryContext);
  const canWriteScope = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gt = useGT();
  const m = useMessages();

  if (!canWriteScope || !canUpdateSettings) return null;

  const currentPreset: EstimatedUsageLimitPreset = override?.preset ?? "auto";
  const currentResetMode: EstimatedUsageLimitResetMode = override?.resetMode ?? estimate.resetMode;

  const saveEstimate = async (next: EstimatedUsageLimitOverride | null) => {
    if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    setSaving(true);
    setError(null);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          usageLimitEstimates: {
            [instanceId]: next,
          },
        },
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      void refreshEnvironmentLimits(registry, environmentId);
      return;
    }
    setError(gt`Could not update estimate settings.`);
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
      label: gt`${{ preset: formatEstimatePresetLabel("team-standard", m) }} (${{ amount: formatWholeUsd(ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD, locale) }})`,
    },
    {
      preset: "team-premium" as const,
      label: gt`${{ preset: formatEstimatePresetLabel("team-premium", m) }} (${{ amount: formatWholeUsd(ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD, locale) }})`,
    },
    { preset: "off" as const, label: formatEstimatePresetLabel("off", m) },
  ];

  const resetOptions = [
    {
      mode: "rolling-7d" as const,
      label: gt({ context: "short rolling 7-day reset cadence" })`Rolling 7d`,
      accessibilityLabel: formatEstimateResetModeLabel("rolling-7d", m),
    },
    {
      mode: "weekly-sunday-pt" as const,
      label: gt({ context: "short Sunday midnight Pacific reset cadence" })`Sun PT`,
      accessibilityLabel: formatEstimateResetModeLabel("weekly-sunday-pt", m),
    },
  ];

  return (
    <View className="gap-3 border-t border-border-subtle pt-3">
      <View className="gap-1.5">
        <Text className="text-xs font-t3-medium text-foreground-muted">
          <T>Estimate preset</T>
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {presetOptions.map((option) => {
            const selected = currentPreset === option.preset;
            return (
              <Pressable
                key={option.preset}
                accessibilityRole="button"
                accessibilityState={{ selected, disabled: saving }}
                disabled={saving}
                onPress={() => selectPreset(option.preset)}
                className={
                  selected
                    ? "min-h-[36px] justify-center rounded-full border border-primary bg-primary px-3 py-1.5 disabled:opacity-[0.45]"
                    : "min-h-[36px] justify-center rounded-full border border-border-subtle bg-subtle px-3 py-1.5 active:opacity-60 disabled:opacity-[0.45]"
                }
              >
                <Text
                  className={
                    selected
                      ? "text-xs font-t3-medium text-primary-foreground"
                      : "text-xs font-t3-medium text-foreground"
                  }
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      <View className="gap-1.5">
        <Text className="text-xs font-t3-medium text-foreground-muted">
          <T>Reset cadence</T>
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {resetOptions.map((option) => {
            const selected = currentResetMode === option.mode;
            return (
              <Pressable
                key={option.mode}
                accessibilityRole="button"
                accessibilityLabel={option.accessibilityLabel}
                accessibilityState={{ selected, disabled: saving }}
                disabled={saving}
                onPress={() => selectResetMode(option.mode)}
                className={
                  selected
                    ? "min-h-[36px] justify-center rounded-full border border-primary bg-primary px-3 py-1.5 disabled:opacity-[0.45]"
                    : "min-h-[36px] justify-center rounded-full border border-border-subtle bg-subtle px-3 py-1.5 active:opacity-60 disabled:opacity-[0.45]"
                }
              >
                <Text
                  className={
                    selected
                      ? "text-xs font-t3-medium text-primary-foreground"
                      : "text-xs font-t3-medium text-foreground"
                  }
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
      {error ? <Text className="text-xs text-danger-foreground">{error}</Text> : null}
    </View>
  );
}

export function UsageLimitAccountScreen({ route }: AccountScreenProps) {
  const insets = useSafeAreaInsets();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom) === true;
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const { accountKey, windowId, windowKind, environmentIds } = route.params;
  const now = useNowMinuteMs();
  const selectedIds =
    environmentIds === null ? null : new Set(environmentIds.map((id) => EnvironmentId.make(id)));
  const selected =
    selectedIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedIds.has(id)));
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
  const [revealed, setRevealed] = useState(false);
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  return (
    <SettingsScreen title={gt({ context: "screen title" })`Account`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        {!account || !window ? (
          <Text className="text-base text-foreground-muted">
            <T>This account is no longer reporting limits on the selected environments.</T>
          </Text>
        ) : (
          <>
            <View className="gap-2">
              <View className="flex-row items-center gap-2">
                <ProviderIcon provider={account.driver} size={24} />
                <Text className="flex-1 text-xl font-t3-bold text-foreground">
                  {account.displayName ??
                    providerClients.get(account.driver)?.label ??
                    account.driver}
                </Text>
              </View>
              {account.email ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={revealed ? gt`Hide account email` : gt`Reveal account email`}
                  onPress={() => setRevealed((value) => !value)}
                  className="min-h-[44px] justify-center"
                >
                  <Text className="text-sm text-foreground-muted">
                    {revealed ? account.email : "••••••@••••••"}
                  </Text>
                </Pressable>
              ) : null}
              {account.plan ? (
                <Text selectable className="text-sm text-foreground-muted">
                  {account.plan}
                </Text>
              ) : null}
            </View>
            <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="text-sm font-t3-medium text-foreground">{window.label}</Text>
                {isEstimated ? <EstimatedBadge full /> : null}
              </View>
              <Text className="text-3xl font-t3-bold tabular-nums text-foreground">
                {showUsed ? (
                  isEstimated ? (
                    <T>
                      ~<Var>{usageLimitDisplayPercent(remainingPercent(window), true)}</Var>% used
                    </T>
                  ) : (
                    <T>
                      <Var>{usageLimitDisplayPercent(remainingPercent(window), true)}</Var>% used
                    </T>
                  )
                ) : isEstimated ? (
                  <T>
                    ~<Var>{remainingPercent(window)}</Var>% left
                  </T>
                ) : (
                  <T>
                    <Var>{remainingPercent(window)}</Var>% left
                  </T>
                )}
              </Text>
              {window.resetsAt ? (
                <Text selectable className="text-sm text-foreground-muted">
                  <T>
                    Resets{" "}
                    <Var>
                      {new Date(window.resetsAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </Var>
                  </T>
                </Text>
              ) : null}
              {evenPace !== null ? (
                <Text className="text-sm text-foreground-muted">
                  {showUsed ? (
                    <T>
                      Even pace: <Var>{usageLimitDisplayPercent(evenPace, true)}</Var>% used by now
                    </T>
                  ) : (
                    <T>
                      Even pace: <Var>{evenPace}</Var>% left by now
                    </T>
                  )}
                </Text>
              ) : null}
              {reset && reset.restoresPercent > 0 ? (
                <Text className="text-sm text-foreground-muted">
                  <T>
                    Restores <Var>{reset.restoresPercent}</Var>% of the pool
                  </T>
                </Text>
              ) : null}
              {estimate ? (
                <View className="gap-2 border-t border-border-subtle pt-3">
                  <EstimateBreakdownRow
                    label={gt({ context: "estimated usage limit tier" })`Plan`}
                    value={
                      estimate.inferred
                        ? gt`${{ preset: formatEstimatePresetLabel(estimate.preset, m) }} (Inferred)`
                        : formatEstimatePresetLabel(estimate.preset, m)
                    }
                  />
                  <EstimateBreakdownRow
                    label={gt({ context: "estimated usage spend vs budget" })`Spend`}
                    value={`${formatUsd(estimate.spentUsd, locale)} / ${formatUsd(estimate.weeklyBudgetUsd, locale)}`}
                  />
                  {estimate.recent5hUsd > 0 ? (
                    <EstimateBreakdownRow
                      label={gt({ context: "spend over the last 5 hours" })`Last 5h`}
                      value={formatUsd(estimate.recent5hUsd, locale)}
                    />
                  ) : null}
                  <EstimateBreakdownRow
                    label={gt({ context: "estimated usage calls and tokens" })`Activity`}
                    value={gt`${plural(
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
                    )}`}
                  />
                  <EstimateBreakdownRow
                    label={gt({ context: "estimated usage reset schedule" })`Reset cadence`}
                    value={formatEstimateResetModeLabel(estimate.resetMode, m)}
                  />
                  <Text className="pt-1 text-xs text-foreground-tertiary">
                    <T>Local estimate. Switches to live limits automatically if reported.</T>
                  </Text>
                  {estimate.upstreamNotice ? (
                    <Text className="text-xs text-foreground-tertiary">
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
            </View>
            <View className="gap-2 rounded-[24px] border-continuous bg-grouped-card p-4">
              <Text className="text-sm font-t3-medium text-foreground">
                {account.environments.length
                  ? gt({ context: "heading for environments signed in to the account" })`Signed in`
                  : gt({ context: "heading for where account limits come from" })`Source`}
              </Text>
              {account.environments.length ? (
                account.environments.map((environment) => (
                  <Text key={environment.environmentId} className="text-sm text-foreground-muted">
                    {environment.label}
                  </Text>
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">{account.sourceLabel}</Text>
              )}
            </View>
            {account.redeem && account.limits.resetCredits ? (
              <View className="gap-3 rounded-[24px] border-continuous bg-grouped-card p-4">
                <Text className="text-sm font-t3-medium text-foreground">
                  <T>Reset credits</T>
                </Text>
                <ResetCredits
                  key={account.key}
                  environmentId={account.redeem.environmentId}
                  input={account.redeem.input}
                  credits={account.limits.resetCredits}
                  now={now}
                />
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
