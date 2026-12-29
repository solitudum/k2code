import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  EstimatedUsageLimitBasis,
  EstimatedUsageLimitPreset,
  EstimatedUsageLimitResetMode,
} from "@t3tools/contracts/providerUsageLimits";
import type { EstimatedUsageLimitOverride } from "@t3tools/contracts/settings";
import {
  ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD,
  ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD,
} from "@t3tools/shared/usageLimits";
import {
  formatEstimatePresetLabel,
  formatEstimateResetModeLabel,
} from "@t3tools/shared/usageLimitsCopy";
import { T, Var, useGT, useLocale, useMessages } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";

const MIN_WEEKLY_BUDGET_USD = 1;
const MAX_WEEKLY_BUDGET_USD = 100_000;

export interface EstimatedLimitConfigDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly accountLabel: string;
  readonly email?: string | undefined;
  readonly driver: ProviderDriverKind;
  readonly workspaceManaged?: boolean | undefined;
  readonly currentEstimate?: EstimatedUsageLimitBasis | undefined;
  /** When opening from the reverse-state "Estimate usage" action on a disabled account, default to enabling. */
  readonly preferEnabled?: boolean | undefined;
}

function formatWholeUsd(amount: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(amount);
}

function defaultBudgetString(
  saved: EstimatedUsageLimitOverride | undefined,
  currentEstimate: EstimatedUsageLimitBasis | undefined,
): string {
  const initial =
    saved?.weeklyBudgetUsd ??
    currentEstimate?.weeklyBudgetUsd ??
    ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD;
  return String(initial);
}

// The popup unmounts when closed, so each open starts from the live saved override.
function EstimatedLimitConfigForm({
  environmentId,
  instanceId,
  accountLabel,
  email,
  driver,
  workspaceManaged,
  currentEstimate,
  preferEnabled,
  onSaveStart,
}: Omit<EstimatedLimitConfigDialogProps, "open" | "onOpenChange"> & {
  readonly onSaveStart: () => () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formId = useId();
  const budgetInputId = useId();

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const savedOverride = settings?.usageLimitEstimates?.[instanceId];
  const initialPreset: EstimatedUsageLimitPreset =
    preferEnabled && savedOverride?.preset === "off"
      ? workspaceManaged
        ? "auto"
        : "team-standard"
      : (savedOverride?.preset ?? (workspaceManaged || currentEstimate ? "auto" : "team-standard"));
  const initialResetMode: EstimatedUsageLimitResetMode =
    savedOverride?.resetMode ?? currentEstimate?.resetMode ?? "rolling-7d";

  const [presetDraft, setPresetDraft] = useState<EstimatedUsageLimitPreset | null>(null);
  const [resetModeDraft, setResetModeDraft] = useState<EstimatedUsageLimitResetMode | null>(null);
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const preset = presetDraft ?? initialPreset;
  const resetMode = resetModeDraft ?? initialResetMode;
  const budgetInput = budgetDraft ?? defaultBudgetString(savedOverride, currentEstimate);

  const supportsEstimates = serverConfig?.environment.capabilities.usageLimitEstimates === true;
  const blocked =
    serverConfig === null
      ? gt`Connect to this environment to configure estimated limits.`
      : !supportsEstimates
        ? gt`Update K2 Code on this environment to configure estimated limits.`
        : !canWriteSettings
          ? gt`Your session on this environment cannot change its settings.`
          : null;

  const trimmedBudget = budgetInput.trim();
  const parsedBudget = trimmedBudget === "" ? Number.NaN : Number(trimmedBudget);
  const budgetInRange =
    Number.isFinite(parsedBudget) &&
    parsedBudget >= MIN_WEEKLY_BUDGET_USD &&
    parsedBudget <= MAX_WEEKLY_BUDGET_USD;
  const budgetValid = preset !== "custom" || budgetInRange;
  const budgetError =
    preset === "custom" && trimmedBudget !== "" && !budgetInRange
      ? gt`Enter a weekly budget between ${{ min: formatWholeUsd(MIN_WEEKLY_BUDGET_USD, locale) }} and ${{ max: formatWholeUsd(MAX_WEEKLY_BUDGET_USD, locale) }}.`
      : null;

  const disabled = saving || blocked !== null;
  const canSave = !disabled && budgetValid;

  const standardUsd = formatWholeUsd(ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD, locale);
  const premiumUsd = formatWholeUsd(ANTIGRAVITY_TEAM_PREMIUM_WEEKLY_USD, locale);

  const save = async () => {
    if (!canSave || !readEnvironmentScope(environmentId, AuthSettingsWriteScope)) return;
    const onDone = onSaveStart();
    setSaving(true);
    setSaveError(null);

    const nextOverride: EstimatedUsageLimitOverride | null =
      preset === "auto" && resetMode === "rolling-7d" && workspaceManaged
        ? null
        : preset === "custom"
          ? { preset: "custom", weeklyBudgetUsd: parsedBudget, resetMode }
          : { preset, resetMode };

    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          usageLimitEstimates: {
            [instanceId]: nextOverride,
          },
        },
      },
    });
    setSaving(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setSaveError(
          (cause instanceof Error ? thrownErrorMessage(cause, m) : null) ??
            gt`Could not save estimated limit settings. Try again.`,
        );
      }
      return;
    }

    onDone();
    void refreshProviders({
      environmentId,
      input: { instanceId, limitsOnly: true, fresh: true },
    });
  };

  const optionCardClassName =
    "flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-card/30 px-3 py-2 transition-colors hover:bg-muted/40 has-data-checked:border-primary/60 has-data-checked:bg-primary/6 has-data-disabled:pointer-events-none has-data-disabled:opacity-60";

  return (
    <form
      id={formId}
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <div className="flex items-center gap-2.5">
          <ProviderInstanceIcon
            driverKind={driver}
            displayName={accountLabel}
            className="size-5 shrink-0"
            iconClassName="size-4 text-foreground/85"
          />
          <DialogTitle>
            <T>Estimated usage limit</T>
          </DialogTitle>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/90">{accountLabel}</span>
          {email ? (
            <RedactedSensitiveText
              value={email}
              ariaLabel={gt`Toggle account email visibility`}
              revealTooltip={gt`Click to reveal email`}
              hideTooltip={gt`Click to hide email`}
              className="w-fit"
            />
          ) : null}
        </div>
        <DialogDescription>
          <T>
            Estimate weekly allowance from locally recorded usage when the provider does not report
            live limits.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="flex flex-col gap-3.5">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              <T context="heading for estimated usage limit tier choices">Weekly budget preset</T>
            </span>
            <RadioGroup
              aria-label={gt`Weekly budget preset`}
              value={preset}
              onValueChange={(value) => {
                setPresetDraft(value as EstimatedUsageLimitPreset);
                setSaveError(null);
              }}
              disabled={disabled}
            >
              <label className={optionCardClassName}>
                <span className="mt-0.5 flex shrink-0">
                  <Radio value="auto" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimatePresetLabel("auto", m)}
                    </span>
                    {currentEstimate?.inferred ? (
                      <Badge variant="secondary" size="sm">
                        {formatEstimatePresetLabel(currentEstimate.preset, m)}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {workspaceManaged ? (
                      <T>
                        Infers Team Standard (<Var>{standardUsd}</Var>/wk) or Team Premium (
                        <Var>{premiumUsd}</Var>/wk) from plan and spend.
                      </T>
                    ) : (
                      <T>Infers the weekly tier automatically from plan and recorded spend.</T>
                    )}
                  </span>
                </span>
              </label>

              <label className={optionCardClassName}>
                <span className="mt-0.5 flex shrink-0">
                  <Radio value="team-premium" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimatePresetLabel("team-premium", m)}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-foreground/85 tabular-nums">
                      <T>
                        <Var>{premiumUsd}</Var> / week
                      </T>
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>5× Team Standard allowance</T>
                  </span>
                </span>
              </label>

              <label className={optionCardClassName}>
                <span className="mt-0.5 flex shrink-0">
                  <Radio value="team-standard" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimatePresetLabel("team-standard", m)}
                    </span>
                    <span className="shrink-0 text-xs font-medium text-foreground/85 tabular-nums">
                      <T>
                        <Var>{standardUsd}</Var> / week
                      </T>
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>Baseline weekly allowance (~1× Pro)</T>
                  </span>
                </span>
              </label>

              <div
                className={cn(
                  "rounded-lg border border-border/70 bg-card/30 transition-colors",
                  preset === "custom" ? "border-primary/60 bg-primary/6" : "hover:bg-muted/40",
                  disabled && "pointer-events-none opacity-60",
                )}
              >
                <label className="flex cursor-pointer items-start gap-2.5 px-3 py-2">
                  <span className="mt-0.5 flex shrink-0">
                    <Radio value="custom" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimatePresetLabel("custom", m)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>Set a custom API-equivalent weekly USD budget.</T>
                    </span>
                  </span>
                </label>
                {preset === "custom" ? (
                  <div className="flex flex-col gap-1.5 border-t border-border/60 px-3 pt-2.5 pb-3 ps-10">
                    <Label htmlFor={budgetInputId}>
                      <T>Weekly budget (USD)</T>
                    </Label>
                    <InputGroup>
                      <InputGroupAddon>
                        <span className="text-xs text-muted-foreground" aria-hidden="true">
                          $
                        </span>
                      </InputGroupAddon>
                      <InputGroupInput
                        id={budgetInputId}
                        type="number"
                        inputMode="decimal"
                        font="mono"
                        min={MIN_WEEKLY_BUDGET_USD}
                        max={MAX_WEEKLY_BUDGET_USD}
                        step="any"
                        value={budgetInput}
                        disabled={disabled}
                        aria-invalid={budgetError !== null}
                        placeholder={String(ANTIGRAVITY_TEAM_STANDARD_WEEKLY_USD)}
                        onChange={(event) => {
                          setBudgetDraft(event.target.value);
                          setSaveError(null);
                        }}
                      />
                      <InputGroupAddon align="inline-end">
                        <span className="text-xs text-muted-foreground">
                          <T>/ week</T>
                        </span>
                      </InputGroupAddon>
                    </InputGroup>
                    {budgetError ? (
                      <p role="alert" className="text-xs text-destructive">
                        {budgetError}
                      </p>
                    ) : (
                      <p className="text-2xs text-muted-foreground tabular-nums">
                        <T>
                          <Var>{formatWholeUsd(MIN_WEEKLY_BUDGET_USD, locale)}</Var> –{" "}
                          <Var>{formatWholeUsd(MAX_WEEKLY_BUDGET_USD, locale)}</Var> / week
                        </T>
                      </p>
                    )}
                  </div>
                ) : null}
              </div>

              <label className={optionCardClassName}>
                <span className="mt-0.5 flex shrink-0">
                  <Radio value="off" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium text-foreground">
                    {formatEstimatePresetLabel("off", m)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    <T>Disable local estimation and show the upstream notice only.</T>
                  </span>
                </span>
              </label>
            </RadioGroup>
          </div>

          {preset !== "off" ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                <T>Reset cycle</T>
              </span>
              <RadioGroup
                aria-label={gt`Reset cycle`}
                value={resetMode}
                onValueChange={(value) => {
                  setResetModeDraft(value as EstimatedUsageLimitResetMode);
                  setSaveError(null);
                }}
                disabled={disabled}
                className="grid grid-cols-1 sm:grid-cols-2"
              >
                <label className={optionCardClassName}>
                  <span className="mt-0.5 flex shrink-0">
                    <Radio value="rolling-7d" />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimateResetModeLabel("rolling-7d", m)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>From first activity in cycle</T>
                    </span>
                  </span>
                </label>
                <label className={optionCardClassName}>
                  <span className="mt-0.5 flex shrink-0">
                    <Radio value="weekly-sunday-pt" />
                  </span>
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {formatEstimateResetModeLabel("weekly-sunday-pt", m)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      <T>Fixed weekly calendar reset</T>
                    </span>
                  </span>
                </label>
              </RadioGroup>
            </div>
          ) : null}

          <div className="flex items-start gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p>
              <T>
                Real upstream limits always take precedence automatically if the provider begins
                reporting them.
              </T>
            </p>
          </div>

          {blocked !== null ? <p className="text-xs text-muted-foreground">{blocked}</p> : null}
          {saveError !== null ? (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={saving} />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" form={formId} disabled={!canSave}>
          {saving ? <T>Saving…</T> : <T>Save estimate</T>}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function EstimatedLimitConfigDialog({
  open,
  onOpenChange,
  ...props
}: EstimatedLimitConfigDialogProps) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <EstimatedLimitConfigForm
          key={`${props.environmentId}:${props.instanceId}`}
          {...props}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) handleOpenChange(false);
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
