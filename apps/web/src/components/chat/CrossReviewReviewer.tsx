import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import {
  createModelSelection,
  getProviderOptionCurrentLabel,
  pickModelSelection,
  withImplicitFastModeDefault,
} from "@t3tools/shared/model";
import { useMessages } from "gt-react";

import { cn } from "~/lib/utils";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "~/modelSelection";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { getProviderModelCapabilities } from "~/providerModels";
import { SpeedControl } from "./ComposerModelEffort";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  getTraitsSectionVisibility,
  TraitsPicker,
  type TraitsSelectionInput,
} from "./TraitsPicker";
import { getTraitsSpeedDisplay } from "./TraitsSpeed";

type MessageResolver = ReturnType<typeof useMessages>;

const driverOf = (providers: ReadonlyArray<ServerProvider>, selection: ModelSelection) =>
  providers.find((provider) => provider.instanceId === selection.instanceId)?.driver;

/** Saved reviewers keep one model per kind of provider, so a pick replaces that kind's last one. */
export function withCrossReviewer(
  saved: ReadonlyArray<ModelSelection>,
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): ReadonlyArray<ModelSelection> {
  const driver = driverOf(providers, selection);
  return [...saved.filter((entry) => driverOf(providers, entry) !== driver), selection];
}

/** The effort and speed a reviewer runs with, when it was given its own. */
export function reviewerTraits(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  resolve: MessageResolver,
) {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (provider === undefined || (selection.options?.length ?? 0) === 0) return null;
  const traits = getTraitsSectionVisibility({
    provider: provider.driver,
    models: provider.models,
    model: selection.model,
    modelOptions: selection.options,
    allowPromptInjectedEffort: false,
    includePlanAgent: selectsPlanAgent(selection.options),
    resolve,
  });
  if (!traits.hasAnyControls) return null;
  let speedLabel: string | null = null;
  for (const descriptor of traits.descriptors) {
    const speed = getTraitsSpeedDisplay(descriptor, resolve);
    if (speed?.speedIcon) {
      speedLabel = speed.label;
      break;
    }
  }
  const effort = getProviderOptionCurrentLabel(traits.primarySelectDescriptor, selection);
  return { effort, speedLabel };
}

export function crossReviewerModelLabel(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  resolve: MessageResolver,
): string {
  const model = providers
    .find((provider) => provider.instanceId === selection.instanceId)
    ?.models.find((candidate) => candidate.slug === selection.model);
  const traits = reviewerTraits(providers, selection, resolve);
  const label = model?.name ?? selection.model;
  const detail = [traits?.effort, traits?.speedLabel].filter(Boolean).join(" ");
  return detail ? `${label} (${detail})` : label;
}

export function crossReviewerLabel(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  resolve: MessageResolver,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return `${provider?.displayName ?? selection.instanceId}: ${crossReviewerModelLabel(providers, selection, resolve)}`;
}

/** A reviewer's model, effort and speed, picked the way the composer picks them. */
export function CrossReviewerPicker({
  environmentId,
  selection,
  instanceEntries,
  providers,
  settings,
  disabled = false,
  className,
  triggerClassName,
  settingLabel,
  getModelDisabledReason,
  modelLabel,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly selection: ModelSelection;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: UnifiedSettings;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly triggerClassName?: string;
  readonly settingLabel?: string;
  readonly modelLabel?: string;
  readonly getModelDisabledReason?: (
    instanceId: ProviderInstanceId,
    model: string,
  ) => string | null;
  readonly onChange: (selection: ModelSelection) => void;
}) {
  const entry = instanceEntries.find((candidate) => candidate.instanceId === selection.instanceId);
  const includePlanAgent = selectsPlanAgent(selection.options);
  const traits =
    entry === undefined
      ? null
      : ({
          provider: entry.driverKind,
          instanceId: entry.instanceId,
          models: entry.models,
          model: selection.model,
          modelOptions:
            withImplicitFastModeDefault(
              getProviderModelCapabilities(
                entry.models,
                selection.model,
                entry.driverKind,
                includePlanAgent,
              ),
              selection.options,
            ) ?? [],
          allowPromptInjectedEffort: false,
          includePlanAgent,
          onModelOptionsChange: (options) =>
            onChange(createModelSelection(selection.instanceId, selection.model, options)),
        } satisfies TraitsSelectionInput);
  // These pickers live in dialogs and settings, not the composer footer, so they keep the regular size.
  const trigger = cn(
    "sm:h-7 sm:px-2 sm:text-sm sm:[&_svg:not([class*='size-'])]:size-4",
    triggerClassName,
  );
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", className)}>
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={selection.instanceId}
        {...(modelLabel ? { triggerLabel: modelLabel } : {})}
        {...(settingLabel ? { settingLabel } : {})}
        {...(getModelDisabledReason ? { getModelDisabledReason } : {})}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          settings,
          providers,
          selection.instanceId,
          selection.model,
        )}
        isComposerOwned={false}
        disabled={disabled}
        triggerClassName={trigger}
        onInstanceModelChange={(instanceId, model) =>
          onChange(pickModelSelection(selection, instanceId, model))
        }
      />
      {traits === null ? null : (
        <>
          <TraitsPicker {...traits} omitSpeed disabled={disabled} triggerClassName={trigger} />
          <SpeedControl traits={traits} disabled={disabled} />
        </>
      )}
    </div>
  );
}
