import {
  formatResetsIn,
  pickerQuotaFamilies,
  type pickerQuotaDetails,
} from "@t3tools/shared/usageLimitsCopy";
import { msg, useLocale, useMessages } from "gt-react";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";

type PickerQuota = ReturnType<typeof pickerQuotaDetails>["windows"][number];

export function ModelPickerQuotaMeters({
  quotas,
  docked = false,
  now,
}: {
  quotas: ReadonlyArray<PickerQuota>;
  docked?: boolean;
  now?: number;
}) {
  const m = useMessages();
  const locale = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  const detailed = now !== undefined;

  return (
    <span
      className={cn(
        docked ? "grid gap-x-8" : "grid gap-x-2",
        quotas.length === 1 ? "grid-cols-1" : "grid-cols-2",
        detailed && "gap-y-2",
      )}
      aria-hidden={detailed ? undefined : true}
    >
      {quotas.map(({ window, label, remaining }) => {
        const exhausted = remaining === 0;
        const low = remaining <= 15;
        const reset = detailed ? formatResetsIn(window, now, m) : null;

        return (
          <span
            key={window.id}
            className={cn(
              "flex min-w-0 flex-col gap-0.5",
              docked &&
                "relative gap-1 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:gap-2 even:before:absolute even:before:-start-4 even:before:h-5 even:before:border-s even:before:border-border",
            )}
          >
            <span
              className={cn(
                "flex text-2xs leading-tight",
                docked
                  ? "justify-between items-center gap-2 text-xs font-medium"
                  : detailed
                    ? "items-baseline justify-between gap-1 @max-[12rem]:flex-col @max-[12rem]:items-start @max-[12rem]:gap-0"
                    : "flex-col items-start",
              )}
            >
              <span className="max-w-full truncate text-muted-foreground">{label}</span>
              <span
                className={cn(
                  "shrink-0 font-medium tabular-nums",
                  exhausted
                    ? "text-destructive"
                    : low
                      ? "text-warning-foreground"
                      : docked && "text-success-foreground",
                )}
              >
                {detailed ? m(msg`${{ remaining }}% left`) : percent.format(remaining / 100)}
              </span>
            </span>
            <span
              className={cn(
                "block h-0.75 overflow-hidden rounded-full bg-foreground/10",
                docked &&
                  "h-1.5 rounded-xs [mask-image:repeating-linear-gradient(90deg,black_0,black_calc(100%/12-2px),transparent_calc(100%/12-2px),transparent_calc(100%/12))] @min-[36rem]:min-w-8 @min-[36rem]:flex-1",
                exhausted && "bg-destructive/25",
              )}
              aria-hidden="true"
            >
              <span
                className={cn(
                  "block h-full",
                  !docked && "rounded-full",
                  low ? "bg-warning" : "bg-success",
                )}
                style={{ width: `${remaining}%` }}
              />
            </span>
            {reset ? (
              <span
                className={cn(
                  "text-2xs leading-tight text-muted-foreground",
                  docked && "min-w-0 first-letter:uppercase sm:text-xs",
                )}
              >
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
  docked = false,
}: {
  docked?: boolean;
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
        docked
          ? "grid min-h-13 content-center-safe border-t border-border/70 bg-background/15 px-4 py-3 sm:px-5"
          : "mx-2 mt-2 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5",
        families && "max-h-36",
      )}
    >
      <div className={docked ? "sr-only" : "mb-1 truncate text-xs font-medium"}>{account}</div>
      {families ? (
        <div className="flex flex-col gap-1.5">
          {families.map(({ family, quotas: familyQuotas }) => (
            <div key={family} role="group" aria-label={family}>
              <div className="mb-0.5 truncate text-2xs font-medium leading-tight">{family}</div>
              <ModelPickerQuotaMeters docked={docked} quotas={familyQuotas} now={now} />
            </div>
          ))}
        </div>
      ) : (
        <ModelPickerQuotaMeters docked={docked} quotas={quotas} now={now} />
      )}
    </div>
  );
}
