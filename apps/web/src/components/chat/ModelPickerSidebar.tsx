import { pickerQuotaDetails, pickerQuotaFamilies } from "@t3tools/shared/usageLimitsCopy";
import { accountUsageWindows } from "@t3tools/shared/usageLimits";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { memo } from "react";
import { msg, T, useMessages } from "gt-react";
import { ChevronRightIcon, PlusIcon, StarIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ModelPickerQuotaMeters } from "./ModelPickerQuota";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = entry.displayName;
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg`${{ label }}: Disabled in settings.`);
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg`${{ label }}: Unavailable. ${{ message }}`
        : entry.status === "warning"
          ? msg`${{ label }}: Limited. ${{ message }}`
          : msg`${{ label }}: Not ready. ${{ message }}`,
    );
  }
  return resolve(
    entry.status === "error"
      ? msg`${{ label }}: Unavailable.`
      : entry.status === "warning"
        ? msg`${{ label }}: Limited.`
        : msg`${{ label }}: Not ready.`,
  );
}

function lowestQuotas<T extends { readonly remaining: number }>(
  quotas: readonly T[],
  count: number,
): readonly T[] {
  return quotas.length > count
    ? quotas.toSorted((a, b) => a.remaining - b.remaining).slice(0, count)
    : quotas;
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative flex w-full min-w-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/10 aria-pressed:text-foreground";
const RAIL_NAV_BUTTON_CLASS_NAME = cn(
  RAIL_BUTTON_CLASS_NAME,
  "aria-pressed:before:absolute aria-pressed:before:inset-s-0 aria-pressed:before:top-1/2 aria-pressed:before:h-4 aria-pressed:before:w-0.5 aria-pressed:before:-translate-y-1/2 aria-pressed:before:rounded-full aria-pressed:before:bg-foreground/80",
);

export function pickerProviderLabel(entry: ProviderInstanceEntry) {
  const provider = PROVIDER_DISPLAY_NAMES[entry.driverKind];
  const suffix =
    provider && entry.displayName.startsWith(provider + " ")
      ? entry.displayName.slice(provider.length).trim()
      : "";
  const account =
    /^[-–—·]\s+/u.test(suffix) || entry.driverKind === "antigravity"
      ? suffix.replace(/^[-–—·]\s+/u, "").trim()
      : "";
  return {
    name: account ? provider : entry.displayName,
    account,
    text: account ? `${provider} ${account}` : entry.displayName,
  };
}

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  selected: boolean;
  named: boolean;
  docked: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  getDisabledInstanceTooltip: ((entry: ProviderInstanceEntry) => string) | undefined;
  messageResolver: MessageResolver;
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
}) {
  const isUnavailable = !isProviderInstancePickerReady(props.entry);
  const isContextDisabled = props.disabledInstanceIds?.has(props.entry.instanceId) ?? false;
  const unavailableSelectionIsReachable =
    props.selectableUnavailableInstanceIds?.has(props.entry.instanceId) ?? false;
  const isDisabled = (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
  const showInstanceBadge = shouldShowInstanceBadge(props.entry, props.instanceEntries);
  const label = pickerProviderLabel(props.entry);
  const tooltip = isUnavailable
    ? describeUnavailableInstance(props.entry, props.messageResolver)
    : isContextDisabled
      ? (props.getDisabledInstanceTooltip?.(props.entry) ?? props.entry.displayName)
      : props.docked
        ? label.text
        : props.entry.displayName;

  const { windows, summary } = pickerQuotaDetails(props.entry.snapshot, props.messageResolver);
  const description = props.docked
    ? [tooltip, ...windows.map((window) => window.description)].join(", ")
    : summary
      ? `${tooltip} · ${summary}`
      : tooltip;
  const families = pickerQuotaFamilies(windows)?.map(({ family, quotas }) => ({
    ...quotas.reduce((lowest, quota) => (quota.remaining < lowest.remaining ? quota : lowest)),
    label: family,
  }));
  const previewQuotas = lowestQuotas(families ?? windows, props.docked ? 1 : 2);
  const limiting = previewQuotas[0];

  const button = (
    <Toolbar.Button
      className={cn(
        props.docked
          ? cn(
              RAIL_BUTTON_CLASS_NAME,
              "h-9.25 justify-start gap-2 rounded-lg px-2.5 text-foreground/90 sm:justify-between",
            )
          : RAIL_NAV_BUTTON_CLASS_NAME,
        props.docked
          ? undefined
          : props.named
            ? "flex-col items-stretch gap-1.5 px-2 py-1.5 text-start"
            : "h-9",
        isDisabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
      )}
      data-provider-accent-color={props.entry.accentColor}
      onClick={() => !isDisabled && props.onSelectInstance(props.entry.instanceId)}
      disabled={isDisabled}
      focusableWhenDisabled={!isDisabled}
      aria-pressed={props.selected}
      type="button"
      aria-label={description}
    >
      <span className={cn("flex min-w-0 items-center", props.docked ? "gap-2.5" : "gap-2")}>
        <ProviderInstanceIcon
          driverKind={props.entry.driverKind}
          displayName={props.entry.displayName}
          accentColor={props.entry.accentColor}
          acpRegistryAgentId={props.entry.acpRegistryAgentId}
          acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
          showBadge={showInstanceBadge && (!props.named || !!props.entry.accentColor)}
          badgeContent={props.named ? "none" : "initials"}
          className={props.named ? "size-5" : "size-6"}
          iconClassName={props.named && !props.docked ? "size-4" : "size-5"}
          {...(props.named ? { badgeClassName: "size-2 min-w-0 p-0" } : {})}
        />
        {props.docked ? (
          <>
            <span className="min-w-0 truncate text-sm font-medium">{label.name}</span>
            {label.account && (
              <span
                className={cn(
                  "max-w-1/2 shrink-0 truncate rounded-md px-1.75 py-0.5 text-2xs font-semibold leading-4 ring-1 ring-inset",
                  props.entry.instanceId === defaultInstanceIdForDriver(props.entry.driverKind)
                    ? "bg-info/10 text-info-foreground ring-info/15"
                    : "bg-picker-accent/12 text-picker-accent ring-picker-accent/15",
                )}
              >
                {label.account}
              </span>
            )}
          </>
        ) : props.named ? (
          <span className="min-w-0 truncate text-xs font-medium">{props.entry.displayName}</span>
        ) : null}
      </span>
      {props.docked && props.selected ? (
        <ChevronRightIcon
          aria-hidden
          className="hidden size-4 shrink-0 text-muted-foreground sm:block"
        />
      ) : props.docked && limiting && limiting.remaining <= 20 ? (
        <span
          className={cn(
            "hidden max-w-1/2 shrink-0 items-center gap-1.5 text-2xs font-medium tabular-nums sm:flex",
            limiting.remaining ? "text-warning-foreground" : "text-destructive-foreground",
          )}
        >
          <svg
            aria-hidden
            className="size-3.5 shrink-0"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
          >
            <circle cx={8} cy={8} r={6.5} opacity={0.2} />
            <circle
              cx={8}
              cy={8}
              r={6.5}
              pathLength={100}
              strokeDasharray={`${limiting.remaining} 100`}
              transform="rotate(-90 8 8)"
              strokeLinecap="round"
            />
          </svg>
          <span className="truncate">
            {limiting.remaining}%{!label.account && ` ${limiting.label}`}
          </span>
        </span>
      ) : !props.docked && props.named && previewQuotas.length > 0 ? (
        <ModelPickerQuotaMeters quotas={previewQuotas} />
      ) : null}
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div
      className={cn(
        "relative w-full",
        props.docked && "max-sm:w-auto max-sm:max-w-64 max-sm:shrink-0",
      )}
      data-model-picker-provider={props.entry.instanceId}
    >
      <Tooltip>
        <TooltipTrigger render={trigger} />
        <TooltipPopup
          side={PICKER_TOOLTIP_SIDE}
          sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
          align="center"
        >
          {description}
        </TooltipPopup>
      </Tooltip>
    </div>
  );
});

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  showFavorites?: boolean;
  docked?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const docked = props.docked ?? false;
  const narrow = useMediaQuery("max-sm");
  const horizontal = docked && narrow;
  const named =
    docked ||
    props.instanceEntries.some(
      ({ snapshot }) => accountUsageWindows(snapshot.usageLimits).length > 0,
    ) ||
    new Set(props.instanceEntries.map((entry) => entry.driverKind)).size <
      props.instanceEntries.length;
  const showFavorites = props.showFavorites ?? true;

  return (
    <Toolbar.Root
      className={cn(
        "flex min-h-0 shrink-0 flex-col overflow-hidden",
        docked
          ? "w-[34%] border-e border-border/70 bg-background/15 px-3 pb-3 max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:gap-1 max-sm:border-e-0 max-sm:border-b max-sm:p-2"
          : "bg-muted/30",
        docked ? undefined : named ? "w-35 sm:w-38" : "w-12",
      )}
      data-model-picker-sidebar="true"
      aria-label={m(msg("Providers"))}
      orientation={horizontal ? "horizontal" : "vertical"}
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === (horizontal ? "ArrowDown" : "ArrowRight")) {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      {docked && (
        <div className="hidden h-10.75 shrink-0 items-center px-2.5 text-xs font-medium text-muted-foreground sm:flex">
          {m(msg("Providers"))}
        </div>
      )}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain [scrollbar-width:thin]",
          docked && "max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:[scrollbar-width:none]",
        )}
      >
        <div className={cn("flex flex-col", docked ? "gap-0.75 max-sm:flex-row" : "gap-0.5 p-1.5")}>
          {showFavorites ? (
            <>
              <div className="relative w-full" data-model-picker-provider="favorites">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={cn(
                          RAIL_NAV_BUTTON_CLASS_NAME,
                          "h-8 gap-2 text-xs font-medium",
                          named && "justify-start px-2",
                        )}
                        onClick={() => props.onSelectInstance("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedInstanceId === "favorites"}
                      >
                        <StarIcon className="size-4 shrink-0" aria-hidden />
                        {named ? (
                          <span className="truncate">
                            <T>Favorites</T>
                          </span>
                        ) : null}
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="my-0.5 border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.instanceEntries.map((entry) => (
            <ModelPickerSidebarItem
              key={entry.instanceId}
              entry={entry}
              instanceEntries={props.instanceEntries}
              selected={props.selectedInstanceId === entry.instanceId}
              named={named}
              docked={docked}
              disabledInstanceIds={props.disabledInstanceIds}
              selectableUnavailableInstanceIds={props.selectableUnavailableInstanceIds}
              getDisabledInstanceTooltip={props.getDisabledInstanceTooltip}
              messageResolver={m}
              onSelectInstance={props.onSelectInstance}
            />
          ))}
        </div>
      </div>
      {props.onAddProvider ? (
        <div className={cn("shrink-0", docked ? "sm:mt-0.75" : "border-t border-border/70 p-1.5")}>
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "h-8 gap-2 text-xs font-medium",
                    named && "justify-start px-2",
                    docked &&
                      "h-9.25 gap-2.5 rounded-lg px-3 text-sm max-sm:justify-center max-sm:px-2",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-4 shrink-0" aria-hidden />
                  {named && !horizontal ? (
                    <span className="truncate">
                      <T>Add provider</T>
                    </span>
                  ) : null}
                </Toolbar.Button>
              }
            />
            <TooltipPopup
              side={PICKER_TOOLTIP_SIDE}
              sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
              align="center"
            >
              <T>Add provider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </Toolbar.Root>
  );
});
