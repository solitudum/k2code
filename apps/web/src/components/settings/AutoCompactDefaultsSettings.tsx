import { Link } from "@tanstack/react-router";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import {
  AUTO_COMPACT_DEFAULT_DRIVERS,
  AUTO_COMPACT_INSTANCE_FIELDS,
  isValidAutoCompactValue,
  type AutoCompactDefaultDriver,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState } from "react";

import { readEnvironment } from "../../state/environments";
import { managedInstanceLocks } from "@t3tools/client-runtime/provider-instance-settings";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { toastManager } from "../ui/toast";
import { k2Descriptions } from "./k2Settings";
import type { ScopedSettingsTarget } from "./scopedSettings";
import {
  SettingResetButton,
  SettingsInertControl,
  SettingsRow,
  useSettingsControlLock,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const AUTO_COMPACT_DRIVER_LABELS: Readonly<Record<AutoCompactDefaultDriver, string>> = {
  antigravity: "Antigravity",
  codex: "Codex",
  claudeAgent: "Claude",
};

export function asAutoCompactDefaultDriver(driver: string): AutoCompactDefaultDriver | null {
  return AUTO_COMPACT_DEFAULT_DRIVERS.find((candidate) => candidate === driver) ?? null;
}

export function scopedAutoCompactDefault(
  targets: readonly Pick<ScopedSettingsTarget, "settings">[],
  driver: AutoCompactDefaultDriver,
): { readonly value: string; readonly mixed: boolean } {
  const first = targets[0];
  if (first === undefined) return { value: "", mixed: false };
  const firstValue = first.settings.autoCompactDefaults[driver];
  const mixed = targets.some(
    (candidate) => candidate.settings.autoCompactDefaults[driver] !== firstValue,
  );
  return { value: mixed ? "" : firstValue, mixed };
}

export interface AutoCompactAccountOverride {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly driver: AutoCompactDefaultDriver;
  readonly displayName: string;
  readonly value: string;
  readonly instance: ProviderInstanceConfig;
  readonly managed: boolean;
}

export interface AutoCompactOverrideEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly settings: Pick<ServerSettings, "providerInstances">;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
}

function readConfigAutoCompactValue(
  config: unknown,
  driver: AutoCompactDefaultDriver,
): string | null {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return null;
  const raw = (config as Record<string, unknown>)[AUTO_COMPACT_INSTANCE_FIELDS[driver]];
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

export function collectAutoCompactAccountOverrides(
  environments: readonly AutoCompactOverrideEnvironmentInput[],
): ReadonlyArray<AutoCompactAccountOverride> {
  const overrides: AutoCompactAccountOverride[] = [];
  for (const environment of environments) {
    const instances = environment.settings.providerInstances ?? {};
    const wholeMapLocked = isManagedSettingPath(environment.managedPolicy, "providerInstances");
    for (const driver of AUTO_COMPACT_DEFAULT_DRIVERS) {
      const driverKind = ProviderDriverKind.make(driver);
      const defaultId = defaultInstanceIdForDriver(driverKind);
      const field = AUTO_COMPACT_INSTANCE_FIELDS[driver];
      const fieldLocked =
        wholeMapLocked ||
        managedInstanceLocks(environment.managedPolicy, driverKind)?.configKeys.has(field) === true;
      const entries = Object.entries(instances).filter(
        ([, instance]) => instance.driver === driver,
      );
      entries.sort(([leftId], [rightId]) =>
        leftId === defaultId ? -1 : rightId === defaultId ? 1 : 0,
      );
      for (const [rawId, instance] of entries) {
        const value = readConfigAutoCompactValue(instance.config, driver);
        if (value === null) continue;
        const instanceId = ProviderInstanceId.make(rawId);
        const displayName =
          instance.displayName?.trim() ||
          (instanceId === defaultId ? AUTO_COMPACT_DRIVER_LABELS[driver] : rawId);
        overrides.push({
          environmentId: environment.environmentId,
          environmentLabel: environment.label,
          instanceId,
          driver,
          displayName,
          value,
          instance,
          managed: fieldLocked,
        });
      }
    }
  }
  return overrides;
}

export function withoutAutoCompactOverride(
  instance: ProviderInstanceConfig,
  driver: AutoCompactDefaultDriver,
): ProviderInstanceConfig {
  if (
    instance.config === null ||
    typeof instance.config !== "object" ||
    Array.isArray(instance.config)
  ) {
    return instance;
  }
  const field = AUTO_COMPACT_INSTANCE_FIELDS[driver];
  const nextConfig: Record<string, unknown> = {};
  let removed = false;
  for (const [key, value] of Object.entries(instance.config)) {
    if (key === field) {
      removed = true;
      continue;
    }
    nextConfig[key] = value;
  }
  if (!removed) return instance;
  const { config: _omit, ...rest } = instance;
  return Object.keys(nextConfig).length > 0
    ? ({ ...rest, config: nextConfig } as ProviderInstanceConfig)
    : (rest as ProviderInstanceConfig);
}

/** The Providers panel can render without a settings scope, as its tests do; this row needs one. */
export function AutoCompactDefaultsRow() {
  return useOptionalSettingsScope() === null ? null : <ScopedAutoCompactDefaultsRow />;
}

function AutoCompactDefaultField({
  driver,
  scopeKey,
  persisted,
  mixed,
  lockReason,
  unavailable,
  onCommit,
}: {
  readonly driver: AutoCompactDefaultDriver;
  readonly scopeKey: string;
  readonly persisted: string;
  readonly mixed: boolean;
  readonly lockReason: string | undefined;
  readonly unavailable: boolean;
  readonly onCommit: (driver: AutoCompactDefaultDriver, next: string) => void;
}) {
  const gt = useGT();
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const labelId = `${baseId}-label`;
  const errorId = `${baseId}-error`;
  const [rejectedState, setRejectedState] = useState<{
    readonly scopeKey: string;
    readonly persisted: string;
    readonly value: string;
  } | null>(null);
  const rejected =
    rejectedState !== null &&
    rejectedState.scopeKey === scopeKey &&
    rejectedState.persisted === persisted
      ? rejectedState.value
      : null;

  const label = AUTO_COMPACT_DRIVER_LABELS[driver];
  const locked = lockReason !== undefined;
  const placeholder = mixed
    ? gt({ context: "values differ across targets" })`Mixed`
    : driver === "antigravity"
      ? gt`e.g. 300000 or 80%`
      : driver === "codex"
        ? gt`e.g. 200000`
        : gt`e.g. 300000`;
  const validationError =
    driver === "antigravity"
      ? gt`Enter at least 50,000 tokens or 10% to 100%.`
      : driver === "codex"
        ? gt`Enter at least 50,000 tokens.`
        : gt`Enter 100,000 to 1,000,000 tokens.`;

  const input = (
    <DraftInput
      id={inputId}
      size="sm"
      className="w-full max-w-full"
      autoComplete="off"
      value={rejected ?? persisted}
      placeholder={placeholder}
      aria-describedby={rejected !== null ? errorId : undefined}
      aria-invalid={rejected !== null || undefined}
      spellCheck={false}
      onCommit={(next) => {
        const trimmed = next.trim();
        if (!isValidAutoCompactValue(driver, trimmed)) {
          setRejectedState({ scopeKey, persisted, value: next });
          return;
        }
        setRejectedState(null);
        if (trimmed === "" && mixed) return;
        if (trimmed !== persisted || mixed) {
          onCommit(driver, trimmed);
        }
      }}
    />
  );

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-h-5 items-center justify-between gap-1">
        <label
          id={labelId}
          htmlFor={inputId}
          className="truncate text-xs font-medium text-foreground"
        >
          {label}
        </label>
        {!locked && (mixed || persisted.length > 0 || rejected !== null) ? (
          <SettingResetButton
            ariaLabel={gt`Clear ${{ provider: label }} auto-compact default`}
            tooltip={gt`Clear default`}
            onClick={() => {
              setRejectedState(null);
              if (mixed || persisted.length > 0) {
                onCommit(driver, "");
              }
            }}
          />
        ) : null}
      </div>
      {lockReason !== undefined && !unavailable ? (
        <SettingsInertControl reason={lockReason} labelledBy={labelId} className="w-full">
          {input}
        </SettingsInertControl>
      ) : (
        input
      )}
      {rejected !== null ? (
        <p id={errorId} role="alert" className="text-2xs leading-snug text-destructive">
          {validationError}
        </p>
      ) : null}
    </div>
  );
}

export interface AutoCompactDefaultFieldModel {
  readonly driver: AutoCompactDefaultDriver;
  readonly persisted: string;
  readonly mixed: boolean;
  readonly lockReason: string | undefined;
}

export function AutoCompactDefaultsContent({
  scopeKey,
  fields,
  unavailable,
  overrides,
  hasMultipleEnvironments,
  canClearOverrides,
  isClearingOverrides,
  onCommit,
  onClearOverrides,
}: {
  readonly scopeKey: string;
  readonly fields: ReadonlyArray<AutoCompactDefaultFieldModel>;
  readonly unavailable: boolean;
  readonly overrides: ReadonlyArray<AutoCompactAccountOverride>;
  readonly hasMultipleEnvironments: boolean;
  readonly canClearOverrides: boolean;
  readonly isClearingOverrides: boolean;
  readonly onCommit: (driver: AutoCompactDefaultDriver, next: string) => void;
  readonly onClearOverrides: () => void;
}) {
  const gt = useGT();
  return (
    <div className="mt-3 space-y-2.5 pb-2.5">
      <div className="grid grid-cols-1 gap-2.5 @min-[32rem]/settings-row:grid-cols-3">
        {fields.map((field) => (
          <AutoCompactDefaultField
            key={field.driver}
            driver={field.driver}
            scopeKey={scopeKey}
            persisted={field.persisted}
            mixed={field.mixed}
            lockReason={field.lockReason}
            unavailable={unavailable}
            onCommit={onCommit}
          />
        ))}
      </div>
      {overrides.length > 0 ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-2 text-xs text-muted-foreground">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="shrink-0">
              <T>Account overrides:</T>
            </span>
            {overrides.map((override, index) => (
              <span
                key={`${override.environmentId}:${override.instanceId}`}
                className="inline-flex min-w-0 items-baseline"
              >
                <InlineButton
                  className="min-w-0 max-w-full"
                  render={
                    <Link
                      to="/settings/providers"
                      search={
                        hasMultipleEnvironments
                          ? {
                              environmentId: override.environmentId,
                              instanceId: override.instanceId,
                            }
                          : { instanceId: override.instanceId }
                      }
                      hash={`provider-instance-${override.instanceId}-runtime`}
                      hashScrollIntoView={false}
                    />
                  }
                >
                  <span className="max-w-44 truncate">
                    {hasMultipleEnvironments
                      ? `${override.displayName}, ${override.environmentLabel}`
                      : override.displayName}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                    ({override.value})
                  </span>
                </InlineButton>
                {index < overrides.length - 1 ? <span aria-hidden>,</span> : null}
              </span>
            ))}
          </div>
          {canClearOverrides ? (
            <InlineButton tone="muted" disabled={isClearingOverrides} onClick={onClearOverrides}>
              {isClearingOverrides ? gt`Clearing overrides...` : gt`Clear overrides`}
            </InlineButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ScopedAutoCompactDefaultsRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const { connectedEnvironments, targets } = useSettingsScope();
  const baseLock = useSettingsControlLock({ serverScoped: true });
  const manageableEnvironments = useEnvironmentsWithScope(
    connectedEnvironments,
    AuthProvidersManageScope,
  );
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const [isClearingOverrides, setIsClearingOverrides] = useState(false);
  const clearingRef = useRef(false);

  const effectiveTargets = targets.length > 0 ? targets : [{ settings }];
  const scopeKey = connectedEnvironments.map((environment) => environment.environmentId).join(",");

  const settingsByEnvironmentId = new Map(
    targets.map((target) => [target.environmentId, target.settings] as const),
  );
  const overrideInputs: AutoCompactOverrideEnvironmentInput[] = connectedEnvironments.flatMap(
    (environment) => {
      const envSettings =
        settingsByEnvironmentId.get(environment.environmentId) ??
        environment.serverConfig?.settings;
      if (envSettings === undefined) return [];
      return [
        {
          environmentId: environment.environmentId,
          label: environment.label,
          settings: envSettings,
          managedPolicy: environment.serverConfig?.managedPolicy,
        },
      ];
    },
  );
  const overrides = collectAutoCompactAccountOverrides(overrideInputs);
  const hasMultipleEnvironments = connectedEnvironments.length > 1;
  const clearableOverrides = overrides.filter(
    (entry) => manageableEnvironments.has(entry.environmentId) && !entry.managed,
  );

  const commitDefault = (driver: AutoCompactDefaultDriver, next: string) => {
    updateSettings({ autoCompactDefaults: { [driver]: next } });
  };

  const clearOverrides = async () => {
    if (clearingRef.current || clearableOverrides.length === 0) return;
    clearingRef.current = true;
    setIsClearingOverrides(true);
    const failures: string[] = [];
    for (const entry of clearableOverrides) {
      if (!readEnvironmentScope(entry.environmentId, AuthProvidersManageScope)) continue;
      const latest =
        readEnvironment(entry.environmentId)?.serverConfig?.settings.providerInstances[
          entry.instanceId
        ] ?? entry.instance;
      const nextInstance = withoutAutoCompactOverride(latest, entry.driver);
      if (nextInstance === latest) continue;
      const result = await mutateProviderInstance({
        environmentId: entry.environmentId,
        input: {
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: entry.instanceId,
            instance: nextInstance,
          },
        },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        const message =
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : gt`The settings update failed.`;
        failures.push(`${entry.displayName}: ${message}`);
      }
    }
    clearingRef.current = false;
    setIsClearingOverrides(false);
    if (failures.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not clear account overrides`,
        description: failures.join("\n"),
      });
    }
  };

  const fields: AutoCompactDefaultFieldModel[] = AUTO_COMPACT_DEFAULT_DRIVERS.map((driver) => {
    const scoped = scopedAutoCompactDefault(effectiveTargets, driver);
    const driverManagedBy = connectedEnvironments
      .map((environment) => environment.serverConfig?.managedPolicy)
      .find(
        (policy) =>
          policy !== undefined && isManagedSettingPath(policy, `autoCompactDefaults.${driver}`),
      )?.organization;
    return {
      driver,
      persisted: scoped.value,
      mixed: scoped.mixed,
      lockReason:
        driverManagedBy !== undefined
          ? gt`Managed by ${{ organization: driverManagedBy }}.`
          : baseLock.reason,
    };
  });

  return (
    <SettingsRow
      serverScoped
      settingKeys={["autoCompactDefaults"]}
      {...setting("auto-compact-after")}
      description={m(k2Descriptions.compact)}
    >
      <AutoCompactDefaultsContent
        scopeKey={scopeKey}
        fields={fields}
        unavailable={baseLock.unavailable}
        overrides={overrides}
        hasMultipleEnvironments={hasMultipleEnvironments}
        canClearOverrides={clearableOverrides.length > 0 && !baseLock.isProjectScope}
        isClearingOverrides={isClearingOverrides}
        onCommit={commitDefault}
        onClearOverrides={() => void clearOverrides()}
      />
    </SettingsRow>
  );
}
