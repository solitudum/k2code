import { pickerQuotaDetails } from "@t3tools/shared/usageLimitsCopy";
import { Toolbar } from "@base-ui/react/toolbar";
import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { memo } from "react";
import { msg, T, useMessages } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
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

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;
const RAIL_BUTTON_CLASS_NAME =
  "relative flex w-full min-w-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/10 aria-pressed:text-foreground";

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

export function PickerProviderName({ entry }: { entry: ProviderInstanceEntry }) {
  const label = pickerProviderLabel(entry);
  return (
    <>
      <span className="min-w-0 truncate text-sm">{label.name}</span>
      {label.account && (
        <span
          className={cn(
            "max-w-1/2 shrink-0 truncate rounded-md px-1.75 py-0.5 text-2xs font-semibold leading-4 ring-1 ring-inset",
            entry.instanceId === defaultInstanceIdForDriver(entry.driverKind)
              ? "bg-info/10 text-info-foreground ring-info/15"
              : "bg-picker-accent/12 text-picker-accent ring-picker-accent/15",
          )}
        >
          {label.account}
        </span>
      )}
    </>
  );
}

const ModelPickerSidebarItem = memo(function ModelPickerSidebarItem(props: {
  entry: ProviderInstanceEntry;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  selected: boolean;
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
      : label.text;
  const { windows, limiting } = pickerQuotaDetails(props.entry.snapshot, props.messageResolver);
  const description = [tooltip, ...windows.map((window) => window.description)].join(", ");

  const button = (
    <Toolbar.Button
      className={cn(
        RAIL_BUTTON_CLASS_NAME,
        "h-9.25 sm:h-8 justify-start gap-1 rounded-md px-2 text-foreground/90 sm:justify-between",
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
      <span className="flex min-w-0 items-center gap-2 font-medium">
        <ProviderInstanceIcon
          driverKind={props.entry.driverKind}
          displayName={props.entry.displayName}
          accentColor={props.entry.accentColor}
          acpRegistryAgentId={props.entry.acpRegistryAgentId}
          acpRegistryIconUrl={props.entry.acpRegistryIconUrl}
          showBadge={showInstanceBadge && !!props.entry.accentColor}
          badgeContent="none"
          className="size-4.5"
          iconClassName="size-4.5"
          badgeClassName="size-2 min-w-0 p-0"
        />
        <PickerProviderName entry={props.entry} />
      </span>
      {props.selected ? (
        <ChevronRightIcon
          aria-hidden
          className="hidden size-4 shrink-0 text-muted-foreground sm:block"
        />
      ) : limiting && limiting.remaining <= 20 ? (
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
            {limiting.remaining}%
            {!label.account && (
              <span className="hidden @min-[11.75rem]:inline"> {limiting.label}</span>
            )}
          </span>
        </span>
      ) : null}
    </Toolbar.Button>
  );

  const trigger = isDisabled ? <span className="relative block w-full">{button}</span> : button;

  return (
    <div
      className="relative w-full max-sm:w-auto max-sm:max-w-64 max-sm:shrink-0 sm:@container"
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
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  /** Pins an Add provider action under the scrolling provider list. */
  onAddProvider?: () => void;
}) {
  const m = useMessages();
  const horizontal = useMediaQuery("max-sm");
  return (
    <Toolbar.Root
      className="flex min-h-0 w-[34%] shrink-0 flex-col overflow-hidden border-e border-border/70 bg-background/15 ps-2 pe-1 pb-1.5 max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:gap-1 max-sm:border-e-0 max-sm:border-b max-sm:p-2"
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
      <div className="hidden h-8 shrink-0 items-center px-2.5 text-xs font-medium text-muted-foreground sm:flex">
        {m(msg("Providers"))}
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain sm:scrollbar-gutter-stable max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:[scrollbar-width:none]">
        <div className="flex flex-col gap-0.5 sm:pe-1 max-sm:flex-row">
          {props.instanceEntries.map((entry) => (
            <ModelPickerSidebarItem
              key={entry.instanceId}
              entry={entry}
              instanceEntries={props.instanceEntries}
              selected={props.selectedInstanceId === entry.instanceId}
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
        <div className="shrink-0 sm:mt-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Toolbar.Button
                  className={cn(
                    RAIL_BUTTON_CLASS_NAME,
                    "justify-start font-medium",
                    "h-9.25 sm:h-8 gap-2 rounded-md px-2 text-sm max-sm:justify-center max-sm:px-2",
                  )}
                  onClick={props.onAddProvider}
                  type="button"
                  aria-label={m(msg("Add provider"))}
                >
                  <PlusIcon className="size-4 shrink-0" aria-hidden />
                  {!horizontal ? (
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
