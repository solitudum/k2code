import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  EstimatedUsageLimitBasis,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  CHATGPT_USAGE_URL,
  collectEstimatableAccounts,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type EstimatableLimitAccount,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, Var, useGT, useLocale, useMessages, plural, part } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  InfoIcon,
  SlidersHorizontalIcon,
  TicketIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ensureLocalApi } from "../../localApi";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useEnvironmentsWithScope } from "../../state/session";
import {
  deriveProviderInstanceEntries,
  resolveProviderInstanceInitials,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { EstimatedLimitConfigDialog } from "./EstimatedLimitConfigDialog";
import { PaceIcon, ResetCreditDialog, barColor, usePaceMark, useResetCredit } from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatEstimatePresetLabel,
  formatEstimateResetModeLabel,
  formatResetsIn,
  type LimitNotice,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";

interface EstimateDialogTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly accountLabel: string;
  readonly email?: string | undefined;
  readonly driver: ProviderDriverKind;
  readonly workspaceManaged?: boolean | undefined;
  readonly currentEstimate?: EstimatedUsageLimitBasis | undefined;
  readonly preferEnabled?: boolean | undefined;
}

type PooledLimitPresentations = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly target: { readonly label: string } };
    readonly serverConfig: {
      readonly providers: readonly ServerProvider[];
      readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
      readonly environment?:
        | {
            readonly capabilities?:
              | { readonly usageLimitEstimates?: boolean | undefined }
              | undefined;
          }
        | undefined;
    } | null;
  }
>;

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

type LimitPresentations = Parameters<typeof collectLimitAccounts>[0];

/** The model picker's initials for the instance that names this account. */
function pickerInitials(account: LimitAccount, presentations: LimitPresentations) {
  if (!account.namedBy) return undefined;
  const { environmentId, instanceId } = account.namedBy;
  const entries = sortProviderInstanceEntries(
    deriveProviderInstanceEntries(presentations.get(environmentId)?.serverConfig?.providers ?? []),
  );
  const entry = entries.find((candidate) => candidate.instanceId === instanceId);
  return entry && resolveProviderInstanceInitials(entry, entries);
}

function AccountAvatar({
  account,
  badgeText,
  className,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        badgeText={badgeText}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {providerClients.get(account.driver)?.label ?? String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function SegmentPopover({
  account,
  badgeText,
  window,
  reset,
  now,
  redeem,
  onRedeem,
  canConfigureEstimate,
  canWriteSettings,
  onConfigureEstimate,
}: {
  readonly account: LimitAccount;
  readonly badgeText: string | undefined;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
  readonly canConfigureEstimate: boolean;
  readonly canWriteSettings: boolean;
  readonly onConfigureEstimate: () => void;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const estimated = window.estimated === true;
  const estimate = account.limits.estimate;
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} badgeText={badgeText} />
          <span dir="auto" className="truncate">
            {account.displayName ?? providerClients.get(account.driver)?.label ?? account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="w-fit"
          />
        ) : null}
      </div>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt({ context: "subscription plan" })`Plan`}>{account.plan}</Row>
        ) : null}
        {estimate ? (
          <Row label={gt({ context: "estimated usage limit tier" })`Tier`}>
            {estimate.inferred
              ? gt`${{ preset: formatEstimatePresetLabel(estimate.preset, m) }} (Inferred)`
              : formatEstimatePresetLabel(estimate.preset, m)}
          </Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt`Signed in`
                : gt({ context: "signed in through a source" })`Via`
            }
          >
            {where}
          </Row>
        ) : null}
      </dl>
      <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row
          label={
            showUsed
              ? gt({ context: "consumed usage" })`Used`
              : gt({ context: "remaining usage" })`Left`
          }
        >
          {estimated ? `~${displayed}%` : `${displayed}%`}
        </Row>
        {estimate ? (
          <>
            <Row label={gt({ context: "estimated API-equivalent spend" })`Spend`}>
              {gt`${{ spent: formatUsd(estimate.spentUsd, locale) }} / ${{ budget: formatUsd(estimate.weeklyBudgetUsd, locale) }} (API-eq)`}
            </Row>
            {estimate.recent5hUsd > 0 ? (
              <Row label={gt`Last 5h`}>{formatUsd(estimate.recent5hUsd, locale)}</Row>
            ) : null}
            <Row label={gt({ context: "recorded API calls and tokens in window" })`Activity`}>
              <span>
                {gt`${plural(
                  { count: estimate.windowRecords },
                  {
                    one: part`${{ formatted: formatCount(estimate.windowRecords, locale) }} call`,
                    other: part`${{ formatted: formatCount(estimate.windowRecords, locale) }} calls`,
                  },
                )}, ${{ tokens: formatTokens(estimate.windowTokens, locale) }} tokens`}
              </span>
              {estimate.unpricedRecords > 0 ? (
                <span className="block text-2xs text-muted-foreground">
                  {gt`${plural(
                    { count: estimate.unpricedRecords },
                    {
                      one: part`${{ formatted: formatCount(estimate.unpricedRecords, locale) }} unpriced`,
                      other: part`${{ formatted: formatCount(estimate.unpricedRecords, locale) }} unpriced`,
                    },
                  )}`}
                </span>
              ) : null}
            </Row>
            <Row label={gt({ context: "estimated usage limit reset window" })`Window`}>
              {window.resetsAt ? (
                <span className="block">
                  {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
                  {resetsIn ? ` (${resetsIn})` : ""}
                </span>
              ) : null}
              <span className={window.resetsAt ? "block text-muted-foreground" : undefined}>
                {formatEstimateResetModeLabel(estimate.resetMode, m)}
              </span>
            </Row>
          </>
        ) : window.resetsAt ? (
          <Row label={gt({ context: "when the usage window resets" })`Resets`}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` (${resetsIn})` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt`Even pace`}>
            {showUsed
              ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
              : gt`${{ timeLeft }}% left by now`}
          </Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt({ context: "a reset credit restores part of the pool" })`Restores`}>
            {gt`+${{ percent: reset.restoresPercent }}% of pool`}
          </Row>
        ) : null}
      </dl>
      {estimate ? (
        <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
          <p className="text-2xs leading-relaxed text-muted-foreground">
            <T>Local estimate. Switches to live limits automatically if reported.</T>
          </p>
          {canConfigureEstimate ? (
            <div className="flex justify-end">
              <Button
                size="xs"
                variant="outline"
                disabled={!canWriteSettings}
                onClick={onConfigureEstimate}
              >
                <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
                <T>Configure estimate</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busyKey !== null || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busyKey === choice.key ? gt`Using…` : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<
  Parameters<typeof SegmentPopover>[0],
  | "badgeText"
  | "now"
  | "onRedeem"
  | "canConfigureEstimate"
  | "canWriteSettings"
  | "onConfigureEstimate"
>;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  presentations,
  now,
  supportsEstimates,
  writableEnvironmentIds,
  onConfigureEstimate,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly supportsEstimates: (environmentId: EnvironmentId) => boolean;
  readonly writableEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onConfigureEstimate: (target: EstimateDialogTarget) => void;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.window.estimated) === Boolean(payload.window.estimated) &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);

  const primaryEnv = payload.account.environments[0];
  const instanceId = payload.account.instanceId;
  const canConfigureEstimate =
    payload.account.limits.estimate !== undefined &&
    instanceId !== null &&
    primaryEnv !== undefined &&
    supportsEstimates(primaryEnv.environmentId);
  const canWriteSettings =
    primaryEnv !== undefined && writableEnvironmentIds.has(primaryEnv.environmentId);

  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        badgeText={pickerInitials(payload.account, presentations)}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
        canConfigureEstimate={canConfigureEstimate}
        canWriteSettings={canWriteSettings}
        onConfigureEstimate={() => {
          handle.close();
          if (instanceId === null || primaryEnv === undefined) return;
          onConfigureEstimate({
            environmentId: primaryEnv.environmentId,
            instanceId,
            accountLabel:
              payload.account.displayName ??
              providerClients.get(payload.account.driver)?.label ??
              String(payload.account.driver),
            email: payload.account.email,
            driver: payload.account.driver,
            workspaceManaged: payload.account.limits.workspaceManaged,
            currentEstimate: payload.account.limits.estimate,
          });
        }}
      />
    </PopoverPopup>
  );
}

/**
 * The confirm is a sibling of the popover, not a child: dialogs stack under
 * popovers, and the popover closes as the confirm opens.
 */
function PoolSegment({
  account,
  ...props
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  return account.redeem ? (
    <RedeemableSegment account={account} redeemAt={account.redeem} {...props} />
  ) : (
    <SegmentTriggers account={account} redeem={null} {...props} />
  );
}

function RedeemableSegment({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SegmentTriggers>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const gt = useGT();
  return (
    <>
      <SegmentTriggers redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {/* The popover closed before the confirm, so progress and the outcome need a home outside it. */}
      {redeem.busyKey !== null || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName account={props.account} className="font-medium text-foreground" />{" "}
          {redeem.busyKey !== null ? gt`Using reset credit…` : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function SegmentTriggers({
  account,
  window,
  reset,
  redeem,
  refillPercent,
  color,
  now,
  index,
  showAccountName,
}: SegmentPayload & {
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const payload: SegmentPayload = { account, window, reset, redeem };
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const estimated = window.estimated === true;
  const timeLeft = paceRemainingPercent(window, now);
  const pacePercent = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const [segmentRef, paceMark] = usePaceMark(pacePercent);
  const fullHeightMarker = !showAccountName && pacePercent !== null;
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m);
  const refillIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const gt = useGT();
  const name =
    account.displayName ?? (account.email ? accountInitials(account.email) : account.driver);
  const segmentLabel = [
    showUsed
      ? estimated
        ? gt`${{ name }}: ~${{ used: displayed }}% used (estimated)`
        : gt`${{ name }}: ${{ used: displayed }}% used`
      : estimated
        ? gt`${{ name }}: ~${{ remaining }}% left (estimated)`
        : gt`${{ name }}: ${{ remaining }}% left`,
    resetsIn,
    timeLeft === null ? null : gt`${{ timeLeft }}% of the window left`,
    credits
      ? gt`${plural(
          { count: credits },
          {
            one: part`${{ count: credits }} reset credit banked`,
            other: part`${{ count: credits }} reset credits banked`,
          },
        )}`
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  const showRefillHatch = remaining < 100 && Boolean(reset) && refillPercent > 0;
  const hatchWidth = Math.min(100 - remaining, refillPercent);
  // A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
  const hatchPattern = {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
  };
  const estimateStripePattern = {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 3px, ${color} 3px 4px, transparent 4px 50%)`,
    backgroundSize: "8px 8px",
  };
  return (
    <>
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            ref={segmentRef}
            type="button"
            style={{ gridColumn: index, gridRow: 1 }}
            aria-label={segmentLabel}
            className={cn(
              "relative h-5 min-w-0 cursor-pointer rounded-md bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border @2xl/pool:h-8",
              estimated && "border border-dashed border-border/70",
            )}
          />
        }
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          <div
            aria-hidden
            className="absolute inset-y-0 left-0 overflow-hidden rounded-md"
            style={{ width: `${displayed}%` }}
          >
            <div
              className={cn("absolute inset-0", estimated ? "opacity-25" : "opacity-35")}
              style={{ backgroundColor: color }}
            />
            {estimated ? (
              <div
                aria-hidden
                className="absolute inset-0 opacity-30"
                style={estimateStripePattern}
              />
            ) : null}
            {showUsed && showRefillHatch && displayed > 0 ? (
              <div
                aria-hidden
                className="absolute inset-y-0 right-0 opacity-20"
                style={{
                  width: `${(hatchWidth / displayed) * 100}%`,
                  ...hatchPattern,
                }}
              />
            ) : null}
          </div>
          {!showUsed && showRefillHatch ? (
            <div
              aria-hidden
              className="absolute inset-y-0 right-0 opacity-20"
              style={{
                width: `${hatchWidth}%`,
                ...hatchPattern,
              }}
            />
          ) : null}
          {paceMark ? (
            <span
              className="absolute inset-y-0 flex w-1.5 -translate-x-1/2 flex-col justify-between"
              style={paceMark.tick}
            >
              {/* Keep the middle clear when the bar carries an account name or a segment number. */}
              <span
                className={cn(
                  "flex h-1 justify-center rounded-b-xs bg-background pb-px @2xl/pool:h-1.5 @2xl/pool:py-px",
                  fullHeightMarker && "@2xl/pool:h-full @2xl/pool:rounded-none @2xl/pool:py-0.5",
                )}
              >
                <span className="w-0.5 rounded-full bg-foreground" />
              </span>
              <span
                className={cn(
                  "flex h-1 justify-center rounded-t-xs bg-background pt-px @2xl/pool:h-1.5 @2xl/pool:py-px",
                  fullHeightMarker && "@2xl/pool:hidden",
                )}
              >
                <span className="w-0.5 rounded-full bg-foreground" />
              </span>
            </span>
          ) : null}
        </div>
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-md text-3xs leading-none font-semibold text-foreground/80 tabular-nums @2xl/pool:hidden"
        >
          {index}
        </span>
        <div className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-2 text-xs @2xl/pool:flex">
          {showAccountName ? (
            <AccountName
              account={account}
              className="min-w-0 truncate font-medium text-foreground"
            />
          ) : null}
          {/* A single-account bar repeats the headline percentage. */}
          {showAccountName ? (
            <span className="shrink-0 font-semibold text-foreground tabular-nums">
              {estimated ? `~${displayed}%` : `${displayed}%`}
            </span>
          ) : null}
          {resetsIn || credits ? (
            <span
              className={cn(
                "flex min-w-0 items-center gap-2 overflow-hidden rounded-sm bg-background/85 px-1.5 py-0.5 text-2xs whitespace-nowrap text-foreground tabular-nums",
                // The marker uses physical left even in RTL. Keep the badge in the opposite half.
                fullHeightMarker
                  ? ["max-w-[calc(50%-0.5rem)]", pacePercent > 50 ? "mr-auto" : "ml-auto"]
                  : "ms-auto",
              )}
            >
              {refillIn ?? ""}
              {credits ? (
                <span aria-hidden className="inline-flex items-center gap-0.5 font-semibold">
                  <TicketIcon className="size-3" aria-hidden />
                  {credits}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      </PopoverTrigger>
      <LegendRow payload={payload} color={color} now={now} index={index} />
    </>
  );
}

function LegendRow({
  payload,
  color,
  now,
  index,
}: {
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { account, window } = payload;
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const estimated = window.estimated === true;
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const gt = useGT();
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
      render={<Button variant="ghost" size="compact" />}
      className="min-w-0 @2xl/pool:hidden"
    >
      <span
        className={cn(
          "relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-3xs leading-none font-semibold text-foreground/80 tabular-nums",
          estimated && "border border-dashed border-border/70",
        )}
      >
        <span
          aria-hidden
          className={cn("absolute inset-0 rounded-sm", estimated ? "opacity-25" : "opacity-35")}
          style={{ backgroundColor: color }}
        />
        <span className="sr-only">{`${gt`Segment`} `}</span>
        <span className="relative">{index}</span>
      </span>
      <AccountName account={account} className="min-w-0 truncate font-medium text-foreground" />
      <span className="shrink-0 font-semibold text-foreground tabular-nums">
        {estimated ? `~${displayed}%` : `${displayed}%`}
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-2 text-2xs text-muted-foreground tabular-nums">
        {resetsIn ?? ""}
        {credits ? (
          <>
            <span
              aria-hidden
              className="inline-flex items-center gap-0.5 font-semibold text-foreground"
            >
              <TicketIcon className="size-3" aria-hidden />
              {credits}
            </span>
            <span className="sr-only">
              {gt`${plural(
                { count: credits },
                {
                  one: part`${{ count: credits }} reset credit banked`,
                  other: part`${{ count: credits }} reset credits banked`,
                },
              )}`}
            </span>
          </>
        ) : null}
      </span>
    </PopoverTrigger>
  );
}

function PoolBar({
  pool,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const gt = useGT();
  return (
    <div className="@container/pool min-w-0">
      <div
        className="grid gap-x-1 gap-y-1"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member, position) =>
          member.window ? (
            <PoolSegment
              key={member.account.key}
              account={member.account}
              window={member.window}
              reset={restores.get(member.account.key)}
              refillPercent={member.refillPercent}
              color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
              now={now}
              index={position + 1}
              showAccountName={pool.columns.length > 1}
            />
          ) : pool.kind === "monthly" && member.account.limits.zeroSpendCap ? (
            <div
              key={member.account.key}
              style={{ gridColumn: position + 1, gridRow: 1 }}
              className="flex h-5 min-w-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border text-3xs whitespace-nowrap text-muted-foreground @2xl/pool:h-8 @2xl/pool:justify-start @2xl/pool:px-2 @2xl/pool:text-xs"
            >
              <AccountName
                account={member.account}
                className="hidden min-w-0 truncate @2xl/pool:inline-flex"
              />
              {gt`$0 cap`}
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

function PoolWindowCard({
  pool,
  color,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const displayed = usageLimitDisplayPercent(pool.remainingPercent, showUsed);
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  return (
    <div
      className={cn(
        "grid items-center gap-x-6 gap-y-3 rounded-lg border p-4 md:grid-cols-[11rem_minmax(0,1fr)]",
        pool.estimated ? "border-dashed border-border/80 bg-card/30" : "border-border/60",
      )}
    >
      <div className="flex flex-col gap-1">
        {label !== null || pool.estimated ? (
          <span className="flex flex-wrap items-center gap-1.5">
            {label !== null ? (
              <span className="text-sm font-medium text-foreground">{label ?? pool.label}</span>
            ) : null}
            {pool.estimated ? (
              <Badge variant="secondary" size="sm">
                <SlidersHorizontalIcon aria-hidden="true" />
                <T context="short label for estimated usage limit">Est.</T>
              </Badge>
            ) : null}
          </span>
        ) : null}
        <span className="flex items-baseline gap-2">
          <span className="text-3xl font-semibold text-foreground tabular-nums">
            {pool.estimated ? `~${displayed}%` : `${displayed}%`}
          </span>
          <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <span>
              {showUsed ? (
                <T context="consumed usage percentage">used</T>
              ) : (
                <T context="remaining usage percentage">left</T>
              )}
            </span>
            {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          </span>
        </span>
        {pool.estimated && pool.estimatedSpentUsd !== null && pool.estimatedBudgetUsd !== null ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {gt`${{ spent: formatUsd(pool.estimatedSpentUsd, locale) }} / ${{ budget: formatUsd(pool.estimatedBudgetUsd, locale) }}`}
          </span>
        ) : null}
        {nextRefill && pool.columns.length > 1 ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            <T context="usage limit refill">
              <span className="font-medium text-foreground">
                ↻ +<Var>{nextRefill.restoresPercent}</Var>%
              </span>{" "}
              in <Var>{formatDuration(nextRefill.at - now, m)}</Var>
            </T>
          </span>
        ) : null}
      </div>
      <PoolBar pool={pool} color={color} now={now} />
      {description ? (
        <p className="text-xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      K2 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PoolSection({
  pool,
  now,
  links,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
}) {
  const color = barColor(pool.driver);
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  const m = useMessages();
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--background)"
            className="size-5"
            iconClassName="size-4 text-foreground/80"
          />
          {label}
        </h2>
        {links.map((link) => (
          <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
        ))}
      </div>
      {windows.map((window) => {
        const details =
          pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
        return (
          <PoolWindowCard
            key={`${window.estimated ? "estimated:" : ""}${window.kind}:${window.id}`}
            pool={window}
            color={color}
            now={now}
            label={details?.label}
            description={details?.description}
          />
        );
      })}
    </section>
  );
}

function matchesLimitNotice(
  noticeText: string,
  account: EstimatableLimitAccount,
  multiEnvironment: boolean,
  fallbackMessage: string,
): boolean {
  const message = account.notice ?? fallbackMessage;
  const names = [account.displayName, String(account.driver)];
  return names.some((name) => {
    const subject = multiEnvironment ? `${name} (${account.environmentLabel})` : name;
    return noticeText === `${subject}: ${message}`;
  });
}

export function UsageLimitsPooled({
  presentations,
  now,
}: {
  readonly presentations: PooledLimitPresentations;
  readonly now: number;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const [estimateDialog, setEstimateDialog] = useState<{
    readonly open: boolean;
    readonly target: EstimateDialogTarget | null;
  }>({ open: false, target: null });

  const writableEnvironmentIds = useEnvironmentsWithScope(
    [...presentations.keys()].map((environmentId) => ({ environmentId })),
    AuthSettingsWriteScope,
  );
  const supportsEstimates = (environmentId: EnvironmentId) =>
    presentations.get(environmentId)?.serverConfig?.environment?.capabilities
      ?.usageLimitEstimates === true;

  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations, m);
  const estimatableAccounts = collectEstimatableAccounts(presentations).filter(
    (account) =>
      supportsEstimates(account.environmentId) && writableEnvironmentIds.has(account.environmentId),
  );
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );

  const openEstimateDialog = (target: EstimateDialogTarget) => {
    setEstimateDialog({ open: true, target });
  };

  const liveDialogProvider = estimateDialog.target
    ? presentations
        .get(estimateDialog.target.environmentId)
        ?.serverConfig?.providers.find(
          (provider) => provider.instanceId === estimateDialog.target?.instanceId,
        )
    : undefined;

  const hasWorkspaceEstimatable = estimatableAccounts.some((account) => account.workspaceManaged);

  return (
    <div className="flex flex-col gap-8">
      {pools.length === 0 &&
      notices.length === 0 &&
      !hasWorkspaceEstimatable &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {pools.map((pool) => (
          <Fragment key={pool.driver}>
            <PoolSection
              pool={pool}
              now={now}
              links={externalLinks.filter((link) => link.driver === pool.driver)}
            />
          </Fragment>
        ))}
      </SegmentPopoverContext>
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={pools}
              presentations={presentations}
              now={now}
              supportsEstimates={supportsEstimates}
              writableEnvironmentIds={writableEnvironmentIds}
              onConfigureEstimate={openEstimateDialog}
            />
          ) : null
        }
      </Popover>
      {quotaSources.map((source) => (
        <section key={source.key} className="space-y-3 rounded-xl border p-4">
          <h2 className="text-sm font-medium">{source.label}</h2>
          {source.quotaAccounts?.map((account) => (
            <div key={account.id} className="space-y-1">
              <h3 className="text-sm font-medium">{account.label}</h3>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = formatResetsIn(window, now, m);
                return (
                  <div key={window.id} className="space-y-1.5 py-1">
                    <div className="flex justify-between gap-3 text-sm text-muted-foreground">
                      <span>{window.label}</span>
                      <span className="tabular-nums">
                        {showUsed
                          ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                          : gt`${{ remaining }}% left`}
                        {reset ? ` (${reset})` : ""}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices
        notices={notices}
        estimatableAccounts={estimatableAccounts}
        multiEnvironment={presentations.size > 1}
        onEstimateAccount={(account) =>
          openEstimateDialog({
            environmentId: account.environmentId,
            instanceId: account.instanceId,
            accountLabel: account.displayName,
            email: account.email,
            driver: account.driver,
            workspaceManaged: account.workspaceManaged,
            currentEstimate: undefined,
            preferEnabled: true,
          })
        }
      />
      {estimateDialog.target ? (
        <EstimatedLimitConfigDialog
          open={estimateDialog.open}
          onOpenChange={(open) => setEstimateDialog((prev) => ({ ...prev, open }))}
          environmentId={estimateDialog.target.environmentId}
          instanceId={estimateDialog.target.instanceId}
          accountLabel={estimateDialog.target.accountLabel}
          email={estimateDialog.target.email}
          driver={estimateDialog.target.driver}
          workspaceManaged={
            liveDialogProvider?.usageLimits?.workspaceManaged ??
            estimateDialog.target.workspaceManaged
          }
          currentEstimate={
            liveDialogProvider?.usageLimits?.estimate ?? estimateDialog.target.currentEstimate
          }
          preferEnabled={estimateDialog.target.preferEnabled}
        />
      ) : null}
    </div>
  );
}

function LimitNotices({
  notices,
  estimatableAccounts,
  multiEnvironment,
  onEstimateAccount,
}: {
  readonly notices: readonly LimitNotice[];
  readonly estimatableAccounts: readonly EstimatableLimitAccount[];
  readonly multiEnvironment: boolean;
  readonly onEstimateAccount: (account: EstimatableLimitAccount) => void;
}) {
  const gt = useGT();
  const fallbackUnsupported = gt`This account has no subscription limits.`;
  const matchedKeys = new Set<string>();
  const rows = notices.map((notice) => {
    const matched = estimatableAccounts.filter((account) =>
      matchesLimitNotice(notice.text, account, multiEnvironment, fallbackUnsupported),
    );
    for (const account of matched) matchedKeys.add(account.key);
    return { notice, matched };
  });
  const unmatchedWorkspace = estimatableAccounts.filter(
    (account) => account.workspaceManaged && !matchedKeys.has(account.key),
  );

  if (rows.length === 0 && unmatchedWorkspace.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {rows.map(({ notice, matched }) => {
        const action = notice.action;
        return (
          <AlertTitle key={notice.text} className="break-words">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span>{notice.text}</span>
              {action || matched.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {matched.map((account) => (
                    <Button
                      key={account.key}
                      variant="outline"
                      size="xs"
                      onClick={() => onEstimateAccount(account)}
                    >
                      <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
                      {matched.length > 1
                        ? gt`Estimate ${{ name: account.displayName }}`
                        : gt`Estimate usage`}
                    </Button>
                  ))}
                  {action ? (
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => void ensureLocalApi().shell.openExternal(action.url)}
                    >
                      {action.label}
                      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </AlertTitle>
        );
      })}
      {unmatchedWorkspace.map((account) => {
        const subject = multiEnvironment
          ? `${account.displayName} (${account.environmentLabel})`
          : account.displayName;
        const text = account.notice
          ? `${subject}: ${account.notice}`
          : gt`${{ subject }}: Live usage limits are not reported for this workspace account.`;
        return (
          <AlertTitle key={account.key} className="break-words">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span>{text}</span>
              <Button variant="outline" size="xs" onClick={() => onEstimateAccount(account)}>
                <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
                <T>Estimate usage</T>
              </Button>
            </div>
          </AlertTitle>
        );
      })}
    </Alert>
  );
}
