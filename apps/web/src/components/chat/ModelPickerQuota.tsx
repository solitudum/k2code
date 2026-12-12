import {
  formatResetsIn,
  pickerQuotaFamilies,
  type pickerQuotaDetails,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, useMessages } from "gt-react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

type PickerQuota = ReturnType<typeof pickerQuotaDetails>["windows"][number];

function ModelPickerQuotaMeters({
  quotas,
  now,
}: {
  quotas: ReadonlyArray<PickerQuota>;
  now: number;
}) {
  const m = useMessages();
  return (
    <span
      className={cn("grid gap-x-6 gap-y-2", quotas.length === 1 ? "grid-cols-1" : "grid-cols-2")}
    >
      {quotas.map(({ window, label, remaining }) => {
        const exhausted = remaining === 0;
        const low = remaining <= 15;
        const reset = formatResetsIn(window, now, m);

        return (
          <span
            key={window.id}
            className="relative flex min-w-0 flex-col gap-1 last:odd:col-span-full @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:gap-2 even:before:absolute even:before:-start-3 even:before:h-5 even:before:border-s even:before:border-border"
          >
            <span className="flex items-center justify-between gap-2 text-xs font-medium leading-tight">
              <span className="max-w-full truncate text-muted-foreground">
                {label.replaceAll(" · ", " ")}
              </span>
              <span
                className={cn(
                  "shrink-0 font-medium tabular-nums",
                  exhausted
                    ? "text-destructive"
                    : low
                      ? "text-warning-foreground"
                      : "text-success-foreground",
                )}
              >
                {m(msg`${{ remaining }}% left`)}
              </span>
            </span>
            <span
              className={cn(
                "block overflow-hidden bg-foreground/10",
                "h-1.5 rounded-xs [mask-image:repeating-linear-gradient(90deg,black_0,black_calc(100%/12-2px),transparent_calc(100%/12-2px),transparent_calc(100%/12))] @min-[36rem]:min-w-8 @min-[36rem]:flex-1",
                exhausted && "bg-destructive/25",
              )}
              aria-hidden="true"
            >
              <span
                className={cn("block h-full", low ? "bg-warning" : "bg-success")}
                style={{ width: `${remaining}%` }}
              />
            </span>
            {reset ? (
              <span className="min-w-0 text-2xs leading-tight text-muted-foreground first-letter:uppercase sm:text-xs">
                {reset}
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
}: {
  account: string;
  quotas: ReadonlyArray<PickerQuota>;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}Z`);
  const families = pickerQuotaFamilies(quotas);

  return (
    <div
      role="group"
      aria-label={m(msg("Usage limits"))}
      className={cn(
        "@container max-h-27 shrink-0 overflow-y-auto overscroll-contain",
        "grid min-h-10 content-center-safe border-t border-border/70 bg-background/15 px-4 py-1.5",
        families && "max-h-36",
      )}
    >
      <div className="sr-only">{account}</div>
      {families ? (
        <div className="flex flex-col gap-1 @min-[36rem]:gap-2">
          {families.map(({ family, quotas: familyQuotas }) => (
            <div
              key={family}
              role="group"
              aria-label={family}
              className="@min-[36rem]:grid @min-[36rem]:grid-cols-[3.5rem_minmax(0,1fr)] @min-[36rem]:items-center @min-[36rem]:gap-2"
            >
              <div className="mb-0.5 wrap-anywhere text-2xs font-medium leading-tight @min-[36rem]:mb-0">
                {family}
              </div>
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
