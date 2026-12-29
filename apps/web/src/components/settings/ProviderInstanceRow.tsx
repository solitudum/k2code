import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { useGT, useMessages } from "gt-react";
import { ArrowUpCircleIcon, InfoIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import {
  type ProjectOverrideControl,
  providerInstanceView,
  ProviderTitleIcon,
} from "./ProviderInstanceParts";

/** A link can open a provider whose row is scrolled out of the list. Leaves the page where it is. */
function scrollIntoList(row: HTMLElement | null) {
  const list = row?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
  if (!row || !list) return;
  const bounds = list.getBoundingClientRect();
  const { left, right, top, bottom } = row.getBoundingClientRect();
  if (left < bounds.left || right > bounds.right) list.scrollLeft += left - bounds.left - 24;
  if (top < bounds.top || bottom > bounds.bottom) list.scrollTop += top - bounds.top - 24;
}

const DOT_CLASS_NAMES = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  muted: "bg-muted-foreground/50",
} as const;

/** A provider beside the open one: its version, and whether it is signed in and working. */
export function ProviderInstanceRow({
  instance,
  provider,
  projectOverride,
  isUpdateDispatching,
  selected,
  onSelect,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly provider: ServerProvider | undefined;
  readonly projectOverride: Pick<ProjectOverrideControl, "effectiveEnabled" | "mixed"> | undefined;
  readonly isUpdateDispatching: boolean;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const email = provider?.auth.status === "authenticated" ? provider.auth.email?.trim() : null;
  const { name, enabled, tone, summary, version, versionLabel, hasCompatibilityWarning } =
    providerInstanceView({ instance, provider, projectOverride, isUpdateDispatching }, m);
  // Next to a green dot, the plan alone says it is signed in.
  const plan = version.progress === null ? summary.account : undefined;
  const versionWarning = version.problem !== null || hasCompatibilityWarning;
  const versionNotice = version.problem ?? version.advisory?.title;
  const VersionIcon =
    version.problem === null && version.advisory?.checkFailed ? InfoIcon : ArrowUpCircleIcon;

  return (
    <div
      ref={selected ? scrollIntoList : undefined}
      className={cn(
        "relative flex w-56 shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors @min-[48rem]/providers:w-full",
        selected
          ? "bg-foreground/[0.08] forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
          : "hover:bg-foreground/[0.04]",
      )}
    >
      {/* As wide as an icon with its initials badge, so every name starts at the same place. */}
      <span className={cn("flex w-8 shrink-0 justify-center", !enabled && "opacity-50")}>
        <ProviderTitleIcon instance={instance} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <button
            type="button"
            aria-current={selected ? "true" : undefined}
            onClick={onSelect}
            dir="auto"
            className={cn(
              "min-w-0 cursor-pointer truncate text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring",
              enabled ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {name}
          </button>
          {versionLabel ? (
            <span className="max-w-24 min-w-0 flex-[1_1_0] truncate text-xs text-muted-foreground tabular-nums">
              {versionLabel}
            </span>
          ) : null}
          {versionNotice ? (
            <>
              <VersionIcon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 self-center",
                  versionWarning ? "text-warning" : "text-muted-foreground",
                )}
              />
              <span className="sr-only">{versionNotice}</span>
            </>
          ) : null}
        </span>
        {email && !version.progress && (
          <RedactedSensitiveText
            value={email}
            ariaLabel={gt`Toggle account email visibility`}
            revealTooltip={gt`Click to reveal email`}
            hideTooltip={gt`Click to hide email`}
            className="max-w-full truncate"
          />
        )}
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden
            className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS_NAMES[tone])}
          />
          {plan ? (
            <>
              <span aria-hidden className="min-w-0 truncate">
                {plan}
              </span>
              <span className="sr-only">{summary.headline}</span>
            </>
          ) : (
            <span className="min-w-0 truncate">{version.progress ?? summary.headline}</span>
          )}
        </span>
      </span>
    </div>
  );
}
