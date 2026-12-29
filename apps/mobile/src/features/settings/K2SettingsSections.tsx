import { useAtomValue } from "@effect/atom-react";
import {
  k2AccountsDescription,
  k2AutoSettleDescription,
  k2GroupsHint,
  k2HandoffDescription,
  k2LatestModelDescription,
  k2ProjectHint,
  k2VoiceDescription,
  matchingK2Groups,
} from "@t3tools/client-runtime/k2-settings";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { handsFreeCopy } from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_HANDS_FREE_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  HANDS_FREE_DELAYS,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { AutoCompactDefaultsSection } from "./AutoCompactDefaultsSection";
import { ProjectStandardsSection } from "./ProjectStandardsSection";
import { MaintenanceTasks } from "./SettingsScheduledTasksRouteScreen";
import { SettingsRow } from "./components/SettingsRow";
import { WorktreeDiskCleanerSection } from "./components/WorktreeDiskCleanerSection";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  type ScopedMobileSettingsTarget,
  uniformMobileSetting,
} from "./settings-scoped-server";

function HandsFreeDelay() {
  const m = useMessages();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const handsFree =
    (AsyncResult.isSuccess(preferences) ? preferences.value.handsFree : null) ??
    DEFAULT_HANDS_FREE_SETTINGS;
  return (
    <SettingsSection title={m(handsFreeCopy.delay)} footer={m(k2VoiceDescription)}>
      {HANDS_FREE_DELAYS.map((silenceMs) => (
        <ListChoiceRow
          key={silenceMs}
          label={`${silenceMs} ms`}
          selected={silenceMs === handsFree.silenceMs}
          disabled={!ready}
          onPress={() => void save({ handsFree: { silenceMs } })}
        />
      ))}
    </SettingsSection>
  );
}

export function K2SettingsSections({
  query,
  targets,
  disabled,
  write,
}: {
  query: string;
  targets: readonly ScopedMobileSettingsTarget[];
  disabled: boolean;
  write: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const capable = targets.filter((target) => supportsSharedSettingsSync(target.environment));
  const autoCompactCapable =
    selectedProjectKey === null
      ? capable.filter(
          ({ environment }) =>
            environment.serverConfig.environment.capabilities.autoCompactDefaults === true,
        )
      : [];
  const latestModelCapable =
    selectedProjectKey === null
      ? targets.filter(
          ({ environment }) =>
            environment.serverConfig.environment.capabilities.latestDefaultModel === true,
        )
      : [];
  const settleCapable = selectedProjectKey === null ? capable : [];
  const threadGroups = selectedTargets.some(
    (target) => target.serverConfig.environment.capabilities.threadGroups,
  );
  const maintenance = targets.filter(
    ({ environment }) => environment.serverConfig.environment.capabilities.maintenance,
  );
  const standards = targets.filter(
    ({ environment }) => environment.serverConfig.environment.capabilities.projectStandards,
  );
  const visible = matchingK2Groups(query, m, {
    limits: selectedProjectKey === null && capable.length > 0,
    groups: threadGroups || settleCapable.length > 0 || latestModelCapable.length > 0,
    accounts: selectedTargets.length > 0,
    autoCompact: autoCompactCapable.length > 0,
    standards: standards.length > 0,
    maintenance: maintenance.length > 0,
    storage: targets.some(
      ({ environment }) =>
        environment.serverConfig.environment.capabilities.worktreeDiskScan === true,
    ),
    voice: true,
    recipes: selectedTargets.some((target) => target.serverConfig.environment.capabilities.recipes),
  });
  const locked = managedSettingReason(capable, ["autoHandoffLimitedLeads"], m);
  const settleLocked = managedSettingReason(
    settleCapable,
    ["sidebarAutoSettleOnMerge", "sidebarAutoSettleAfterDays"],
    m,
  );
  const latestModelLocked = managedSettingReason(
    latestModelCapable,
    ["defaultModelFollowsLatest"],
    m,
  );
  return (
    <>
      {!visible.size && (
        <Text className="px-2 text-base text-foreground-muted">{gt`No results`}</Text>
      )}
      {visible.has("groups") && (
        <SettingsSection title={gt`Threads`} footer={threadGroups ? m(k2GroupsHint) : undefined}>
          {settleCapable.length > 0 && (
            <SettingsSwitchRow
              icon="checkmark.circle"
              label={gt`Settle threads automatically`}
              subtitle={settleLocked ?? m(k2AutoSettleDescription)}
              value={settleCapable.some(
                ({ settings }) =>
                  settings.sidebarAutoSettleOnMerge || settings.sidebarAutoSettleAfterDays !== null,
              )}
              disabled={disabled || settleLocked !== undefined}
              onValueChange={(value) =>
                write(
                  value
                    ? {
                        sidebarAutoSettleOnMerge: DEFAULT_SERVER_SETTINGS.sidebarAutoSettleOnMerge,
                        sidebarAutoSettleAfterDays:
                          DEFAULT_SERVER_SETTINGS.sidebarAutoSettleAfterDays,
                      }
                    : { sidebarAutoSettleOnMerge: false, sidebarAutoSettleAfterDays: null },
                )
              }
            />
          )}
          {latestModelCapable.length > 0 && (
            <SettingsSwitchRow
              icon="arrow.up.circle"
              label={gt`Always use the latest model version`}
              subtitle={latestModelLocked ?? m(k2LatestModelDescription)}
              value={uniformMobileSetting(latestModelCapable, "defaultModelFollowsLatest")}
              disabled={disabled || latestModelLocked !== undefined}
              onValueChange={(value) => write({ defaultModelFollowsLatest: value })}
            />
          )}
          {threadGroups && (
            <SettingsRow label={gt`Thread groups`} icon="square.grid.2x2" target="SettingsLabs" />
          )}
        </SettingsSection>
      )}
      {visible.has("limits") && (
        <SettingsSection title={gt`Usage limits`} footer={locked}>
          <SettingsSwitchRow
            icon="arrow.triangle.branch"
            label={gt`Switch models at usage limits`}
            subtitle={m(k2HandoffDescription)}
            value={uniformMobileSetting(capable, "autoHandoffLimitedLeads")}
            disabled={disabled || locked !== undefined}
            onValueChange={(value) => write({ autoHandoffLimitedLeads: value })}
          />
        </SettingsSection>
      )}
      {visible.has("accounts") && (
        <SettingsSection title={gt`Providers`} footer={m(k2AccountsDescription)}>
          <SettingsRow
            icon="person.crop.circle"
            label={gt`Add account`}
            target="SettingsProviderAccounts"
          />
        </SettingsSection>
      )}
      {visible.has("autoCompact") && (
        <AutoCompactDefaultsSection
          targets={autoCompactCapable}
          disabled={disabled}
          write={write}
        />
      )}
      {visible.has("storage") && (
        <WorktreeDiskCleanerSection
          targets={targets}
          projectSelected={selectedProjectKey !== null}
        />
      )}
      {visible.has("voice") && <HandsFreeDelay />}
      {visible.has("recipes") && (
        <SettingsSection title={gt`Automations`}>
          <SettingsRow icon="text.bubble" label={gt`Recipes`} target="SettingsRecipes" />
        </SettingsSection>
      )}
      {visible.has("standards") &&
        (project ? (
          standards.map(({ environment, projectId }) => {
            const member = project.members.find(
              (entry) =>
                entry.project.id === projectId &&
                entry.project.environmentId === environment.environmentId,
            )?.project;
            return (
              member && (
                <ProjectStandardsSection
                  key={JSON.stringify([environment.environmentId, projectId])}
                  member={member}
                  environmentLabel={environment.label}
                />
              )
            );
          })
        ) : (
          <SettingsSection title={gt`Project standards`}>
            <Text className="p-4 text-foreground-muted">{m(k2ProjectHint)}</Text>
          </SettingsSection>
        ))}
      {visible.has("maintenance") &&
        maintenance.map(({ environment, projectId }) => (
          <MaintenanceTasks
            key={JSON.stringify([environment.environmentId, projectId])}
            environmentId={environment.environmentId}
            projectId={projectId}
            label={`${gt`Maintenance tasks`} (${environment.label})`}
          />
        ))}
    </>
  );
}
