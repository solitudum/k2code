import { formatUsd } from "@t3tools/shared/usageFormat";
import {
  formatResetsIn,
  pickerQuotaFamilies,
  type pickerQuotaDetails,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { ClockIcon } from "lucide-react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";

type PickerQuota = ReturnType<typeof pickerQuotaDetails>["windows"][number];

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function QuotaRing(props: {
  remaining: number;
  active?: boolean;
  estimated?: boolean;
  className?: string;
}) {
  const remaining = Math.max(0, Math.min(100, props.remaining));
  const exhausted = remaining === 0;
  const low = !exhausted && remaining <= 20;
  const dash = (remaining / 100) * RING_CIRCUMFERENCE;

  return (
    <svg
      aria-hidden="true"
      className={cn("size-3 shrink-0", props.className)}
      viewBox="0 0 16 16"
      fill="none"
      strokeWidth={2.2}
    >
      <circle
        cx={8}
        cy={8}
        r={RING_RADIUS}
        strokeDasharray={props.estimated ? "2.2 1.8" : undefined}
        className={cn(
          exhausted ? "stroke-destructive/35" : low ? "stroke-warning/25" : "stroke-foreground/12",
        )}
      />
      {remaining > 0 ? (
        <circle
          cx={8}
          cy={8}
          r={RING_RADIUS}
          strokeDasharray={`${dash.toFixed(1)} ${RING_CIRCUMFERENCE.toFixed(1)}`}
          transform="rotate(-90 8 8)"
          strokeLinecap={remaining >= 100 ? "butt" : "round"}
          className={cn(
            low
              ? props.estimated
                ? "stroke-warning/75"
                : "stroke-warning"
              : props.estimated
                ? props.active
                  ? "stroke-success/70"
                  : "stroke-success/55"
                : props.active
                  ? "stroke-success"
                  : "stroke-success/80",
          )}
        />
      ) : null}
    </svg>
  );
}

export function ModelPickerResetStrip({
  account,
  quotas,
  className,
}: {
  account: string;
  quotas: ReadonlyArray<PickerQuota>;
  className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const now = Date.parse(`${useNowMinute()}Z`);
  let previousFamily: string | undefined;
  const resets: Array<{
    id: string;
    label: string;
    reset: string | null;
    estimated: boolean;
    spend: string | null;
  }> = [];
  for (const quota of quotas) {
    const reset = formatResetsIn(quota.window, now, m);
    const spend = quota.estimate
      ? gt`${{ spent: formatUsd(quota.estimate.spentUsd, locale) }} / ${{ budget: formatUsd(quota.estimate.weeklyBudgetUsd, locale) }}`
      : null;
    if (!reset && !spend) continue;
    const label =
      quota.family !== undefined && quota.family === previousFamily
        ? quota.windowLabel
        : quota.label;
    previousFamily = quota.family;
    resets.push({
      id: quota.window.id,
      label: label.replaceAll(" · ", " "),
      reset,
      estimated: quota.estimated,
      spend,
    });
  }
  if (resets.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={m(msg("Usage limits"))}
      className={cn(
        "flex min-h-7.5 shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-border/60 bg-background/15 px-2.5 py-1 text-2xs tabular-nums text-muted-foreground",
        className,
      )}
    >
      <span className="sr-only">{account}</span>
      <ClockIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground/70" />
      {resets.map((item, index) => (
        <span
          key={item.id}
          className={cn(
            "inline-flex items-center gap-1 whitespace-nowrap",
            index > 0 && "border-s border-border/70 ps-1.5",
          )}
        >
          <span>{item.label}</span>
          {item.estimated ? (
            <Badge variant="secondary" size="sm">
              <T context="short label for estimated usage limit">Est.</T>
            </Badge>
          ) : null}
          {item.spend ? <span className="text-muted-foreground">{item.spend}</span> : null}
          {item.reset ? <span className="font-medium text-foreground/85">{item.reset}</span> : null}
        </span>
      ))}
    </div>
  );
}

function ModelPickerQuotaMeters({
  quotas,
  now,
}: {
  quotas: ReadonlyArray<PickerQuota>;
  now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  return (
    <span
      className={cn("grid gap-x-5 gap-y-1.5", quotas.length === 1 ? "grid-cols-1" : "grid-cols-2")}
    >
      {quotas.map(({ window, label, remaining, estimated, estimate }) => {
        const exhausted = remaining === 0;
        const low = !exhausted && remaining <= 20;
        const reset = formatResetsIn(window, now, m);
        const spend = estimate
          ? gt`${{ spent: formatUsd(estimate.spentUsd, locale) }} / ${{ budget: formatUsd(estimate.weeklyBudgetUsd, locale) }}`
          : null;

        return (
          <span
            key={window.id}
            className="relative flex min-w-0 flex-col gap-0.5 text-xs tabular-nums last:odd:col-span-full @min-[30rem]:flex-row @min-[30rem]:items-center @min-[30rem]:gap-1.5 even:before:absolute even:before:-start-2.5 even:before:inset-y-0.5 even:before:border-s even:before:border-border/70"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <QuotaRing remaining={remaining} active estimated={estimated} />
              <span
                className={cn(
                  "shrink-0 font-semibold",
                  exhausted
                    ? "text-destructive-foreground"
                    : low
                      ? "text-warning-foreground"
                      : "text-foreground",
                )}
              >
                {estimated ? `~${remaining}%` : `${remaining}%`}
              </span>
              <span className="truncate text-2xs text-muted-foreground">
                {label.replaceAll(" · ", " ")}
              </span>
              {estimated ? (
                <Badge variant="secondary" size="sm">
                  <T context="short label for estimated usage limit">Est.</T>
                </Badge>
              ) : null}
            </span>
            {spend || reset ? (
              <span className="flex items-center gap-2 ps-4.5 text-2xs text-muted-foreground/80 @min-[30rem]:ms-auto @min-[30rem]:shrink-0 @min-[30rem]:ps-0">
                {spend ? <span>{spend}</span> : null}
                {reset ? <span className="first-letter:uppercase">{reset}</span> : null}
              </span>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

export function ModelPickerAccountUsage({
  account,
  quotas,
  className,
}: {
  account: string;
  quotas: ReadonlyArray<PickerQuota>;
  className?: string;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const families = pickerQuotaFamilies(quotas);

  return (
    <div
      role="group"
      aria-label={m(msg("Usage limits"))}
      className={cn(
        "@container max-h-24 shrink-0 overflow-y-auto overscroll-contain",
        "grid min-h-8 content-center-safe border-t border-border/70 bg-background/15 px-3 py-1",
        families && "max-h-32",
        className,
      )}
    >
      <div className="sr-only">{account}</div>
      {families ? (
        <div className="flex flex-col gap-1">
          {families.map(({ family, quotas: familyQuotas }) => (
            <div
              key={family}
              role="group"
              aria-label={family}
              className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2"
            >
              <div className="truncate text-2xs font-medium text-muted-foreground">{family}</div>
              <ModelPickerQuotaMeters quotas={familyQuotas} now={now} />
            </div>
          ))}
        </div>
      ) : (
        <ModelPickerQuotaMeters quotas={quotas} now={now} />
      )}
    </div>
  );
}
