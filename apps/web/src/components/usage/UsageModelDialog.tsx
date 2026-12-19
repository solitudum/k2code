import { T, useGT, useLocale, Var, plural, part } from "gt-react";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import {
  cacheHitRate,
  isModelCostUnknown,
  type ModelTotals,
  type ModelVariantTotals,
} from "@t3tools/shared/usageMerge";

import {
  mergeAnsweredUsage,
  type EnvironmentUsageStatus,
} from "@t3tools/client-runtime/state/usage-selection";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { UsageProviderChart, type UsageChartMetric } from "./UsageProviderChart";
import { UsageShareBar } from "./UsageShareBar";
import {
  costPerMillionTokens,
  costTypeSegments,
  speedCostSegments,
  tokenTypeSegments,
} from "./usageBreakdown";
import { PROVIDER_PRESENTATION } from "./usageProviders";

export interface UsageChartWindow {
  readonly days: readonly string[];
  readonly hours: readonly string[];
  readonly resolution: "day" | "hour";
  readonly timeZone: string;
  readonly referenceTime: string | undefined;
  readonly hour12: boolean;
}

export function UsageModelDialog({
  model,
  environments,
  metric,
  chartWindow,
  onSetPrice,
  onClose,
}: {
  readonly model: ModelTotals;
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly metric: UsageChartMetric;
  readonly chartWindow: UsageChartWindow;
  readonly onSetPrice: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const variantModels = new Set(model.variants.map((variant) => variant.model));
  const usage = mergeAnsweredUsage(
    environments,
    (bucket) => bucket.provider === model.provider && variantModels.has(bucket.model),
  );
  const providers = [model.provider];
  const presentation = PROVIDER_PRESENTATION[model.provider];
  const costUnknown = isModelCostUnknown(model);
  const hitRate = cacheHitRate(model.tokens);
  const perMillion = costPerMillionTokens(model);
  const sortedVariants: readonly ModelVariantTotals[] =
    metric === "tokens"
      ? model.variants.toSorted(
          (left, right) => right.totalTokens - left.totalTokens || right.costUsd - left.costUsd,
        )
      : model.variants;
  const soleRenamedVariant =
    model.variants.length === 1 && model.variants[0]?.model !== model.model
      ? model.variants[0]?.model
      : null;
  const stats = [
    { label: gt`Cost`, value: costUnknown ? gt`Unpriced` : formatUsd(model.costUsd, locale) },
    { label: gt`Tokens`, value: formatTokens(model.totalTokens, locale) },
    perMillion === null ? null : { label: gt`Per 1M tokens`, value: formatUsd(perMillion, locale) },
    {
      label: gt`Cache hit`,
      value: hitRate === null ? gt`Not reported` : formatPercent(hitRate, undefined, locale),
    },
  ].filter((stat) => stat !== null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <ProviderInstanceIcon
              driverKind={presentation.driverKind}
              displayName={presentation.label}
              iconClassName="size-5"
            />
            <DialogTitle>{model.model}</DialogTitle>
          </div>
          <DialogDescription>
            {presentation.label}
            {costUnknown
              ? ""
              : `, ${gt`${{ share: formatPercent(model.costShare, undefined, locale) }} of cost`}`}
            {soleRenamedVariant ? ` (${soleRenamedVariant})` : ""}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-8">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              {stats.map((stat) => (
                <div key={stat.label} className="flex min-w-0 flex-col gap-0.5">
                  <dt className="text-xs text-muted-foreground">{stat.label}</dt>
                  <dd className="text-2xl font-semibold text-foreground">{stat.value}</dd>
                </div>
              ))}
            </dl>

            {/* Unpriced cost is unknown, not zero, so its trend shows tokens. */}
            <UsageProviderChart
              providers={providers}
              days={chartWindow.days}
              daily={usage.daily}
              hours={chartWindow.hours}
              hourly={usage.hourly}
              metric={costUnknown ? "tokens" : metric}
              referenceTime={chartWindow.referenceTime}
              resolution={chartWindow.resolution}
              timeZone={chartWindow.timeZone}
              hour12={chartWindow.hour12}
            />

            <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
              {costUnknown ? null : (
                <UsageShareBar
                  label={gt`Cost by type`}
                  segments={costTypeSegments(usage.categoryCost)}
                  format={(value: number) => formatUsd(value, locale)}
                />
              )}
              <UsageShareBar
                label={gt`Tokens by type`}
                segments={tokenTypeSegments(model.tokens)}
                format={(value) => formatTokens(value, locale)}
              />
              {usage.speedCost.fast + usage.speedCost.ultrafast > 0 ? (
                <UsageShareBar
                  label={gt`Cost by speed`}
                  segments={speedCostSegments(usage.speedCost)}
                  format={(value: number) => formatUsd(value, locale)}
                  aside={<SpeedPremium premiumUsd={usage.speedCost.premium} />}
                />
              ) : null}
            </div>

            {sortedVariants.length > 1 ? (
              <section className="flex flex-col gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  <T>Variants</T>
                </h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-right text-muted-foreground">
                      <th className="w-full py-1.5 text-left font-normal">
                        <T>Model</T>
                      </th>
                      <th className="py-1.5 pl-4 font-normal">
                        <T>Cost</T>
                      </th>
                      <th className="hidden py-1.5 pl-4 font-normal sm:table-cell">
                        <T context="column heading, percentage share">Share</T>
                      </th>
                      <th className="hidden py-1.5 pl-4 font-normal whitespace-nowrap sm:table-cell">
                        <T>Cache hit</T>
                      </th>
                      <th className="py-1.5 pl-4 font-normal">
                        <T>Tokens</T>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedVariants.map((variant) => {
                      const variantUnknown = isModelCostUnknown(variant);
                      const variantShare =
                        metric === "tokens"
                          ? model.totalTokens > 0
                            ? variant.totalTokens / model.totalTokens
                            : null
                          : variantUnknown || model.costUsd <= 0
                            ? null
                            : variant.costUsd / model.costUsd;
                      const variantHitRate = cacheHitRate(variant.tokens);
                      return (
                        <tr
                          key={variant.model}
                          className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums last:border-b-0"
                        >
                          <td className="py-2 text-left whitespace-normal break-words text-foreground">
                            {variant.model}
                          </td>
                          <td className="py-2 pl-4 text-foreground">
                            {variantUnknown ? (
                              <span className="text-muted-foreground">
                                <T>Unpriced</T>
                              </span>
                            ) : (
                              formatUsd(variant.costUsd, locale)
                            )}
                          </td>
                          <td className="hidden py-2 pl-4 sm:table-cell">
                            {variantShare === null
                              ? ""
                              : formatPercent(variantShare, undefined, locale)}
                          </td>
                          <td className="hidden py-2 pl-4 sm:table-cell">
                            {variantHitRate === null
                              ? gt`Not reported`
                              : formatPercent(variantHitRate, undefined, locale)}
                          </td>
                          <td className="py-2 pl-4">{formatTokens(variant.totalTokens, locale)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            ) : null}
          </div>
        </DialogPanel>
        {model.unpricedTokens > 0 ? (
          <DialogFooter variant="bare" className="items-center sm:justify-between">
            <span className="text-xs text-muted-foreground sm:flex-1">
              {gt`${plural(
                { n: Math.round(model.unpricedTokens) },
                {
                  one: part`${{ tokens: formatTokens(model.unpricedTokens, locale) }} token has no known price`,
                  other: part`${{ tokens: formatTokens(model.unpricedTokens, locale) }} tokens have no known price`,
                },
              )}`}
            </span>
            <Button onClick={onSetPrice}>
              <T>Set price</T>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

export function SpeedPremium({ premiumUsd }: { readonly premiumUsd: number }) {
  const locale = useLocale();
  return (
    <span className="text-xs text-muted-foreground">
      <T>
        Premium{" "}
        <span className="text-foreground tabular-nums">
          <Var>{formatUsd(premiumUsd, locale)}</Var>
        </span>
      </T>
    </span>
  );
}
