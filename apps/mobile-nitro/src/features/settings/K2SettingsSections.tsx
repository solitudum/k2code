import {
  k2AccountsDescription,
  k2AutoCompactDescription,
  k2AutoSettleDescription,
  k2GroupsHint,
  k2LatestModelDescription,
  k2ProjectHint,
  matchingK2Groups,
} from "@t3tools/client-runtime/k2-settings";
import {
  AUTO_COMPACT_DEFAULT_DRIVERS,
  DEFAULT_SERVER_SETTINGS,
  type AutoCompactDefaultDriver,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert, prompt } from "../../ui/uikit.ts";
import {
  autoCompactDriverCopy,
  autoCompactDriverLabel,
  formatAutoCompactDefaultValue,
  resolveAutoCompactCapableTargets,
  uniformAutoCompactDefault,
  validateAutoCompactDefaultInput,
} from "./autoCompactDefaults.ts";
import { Note, SETTINGS_SECTION_GAP, TextBlock, ToggleRow } from "./controls.tsx";
import { type SettingsTarget, useSettingsScopeFilter } from "./EnvironmentPicker.tsx";
import { ProjectStandardsSection } from "./ProjectStandardsSection.tsx";
import { MaintenanceTasks } from "./ScheduledTasksScreen.tsx";
import {
  managedSettingReason,
  type ScopedMobileSettingsTarget,
  uniformMobileSetting,
} from "./scopedServerSettings.ts";
import { WorktreeDiskCleanerSection } from "./WorktreeDiskCleanerSection.tsx";

export function K2SettingsSections({
  query,
  targets,
  handoff,
  disabled,
  write,
}: {
  query: string;
  targets: readonly ScopedMobileSettingsTarget<SettingsTarget>[];
  handoff: ReactNode;
  disabled: boolean;
  write: (patch: ServerSettingsPatch) => void;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsScopeFilter();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const autoCompactCapable = resolveAutoCompactCapableTargets(targets, selectedProjectKey);
  const autoCompactLocked = managedSettingReason(autoCompactCapable, ["autoCompactDefaults"], m);
  const environmentTargets = selectedProjectKey === null ? targets : [];
  const settleCapable = environmentTargets.filter(({ environment }) =>
    supportsSharedSettingsSync(environment),
  );
  const settleLocked = managedSettingReason(
    settleCapable,
    ["sidebarAutoSettleOnMerge", "sidebarAutoSettleAfterDays"],
    m,
  );
  const latestModelCapable = environmentTargets.filter(
    ({ environment }) =>
      environment.serverConfig.environment.capabilities.latestDefaultModel === true,
  );
  const latestModelLocked = managedSettingReason(
    latestModelCapable,
    ["defaultModelFollowsLatest"],
    m,
  );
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
    limits: handoff !== null,
    groups: threadGroups || settleCapable.length > 0 || latestModelCapable.length > 0,
    accounts: selectedTargets.length > 0,
    autoCompact: autoCompactCapable.length > 0,
    standards: standards.length > 0,
    maintenance: maintenance.length > 0,
    storage: targets.some(
      ({ environment }) =>
        environment.serverConfig.environment.capabilities.worktreeDiskScan === true,
    ),
  });

  const editAutoCompactDefault = async (
    driver: AutoCompactDefaultDriver,
    currentValue: string | null,
  ) => {
    const copy = autoCompactDriverCopy(driver, m);
    const raw = await prompt({
      title: copy.promptTitle,
      message: copy.promptMessage,
      placeholder: copy.placeholder,
      initialValue: currentValue ?? "",
      confirmText: m(msg("Save")),
    });
    if (raw === undefined) return;
    const result = validateAutoCompactDefaultInput(driver, raw, currentValue, m);
    if (result.kind === "invalid") {
      alert(result.title, result.message);
    } else if (result.kind === "save") {
      write(result.patch);
    }
  };
  return (
    <View layout={{ gap: SETTINGS_SECTION_GAP }}>
      {!visible.size && <Note>{m(msg("No results"))}</Note>}
      {visible.has("groups") && (
        <GroupedSection
          title={m(msg("Threads"))}
          {...(threadGroups ? { footer: m(k2GroupsHint) } : {})}
        >
          {settleCapable.length > 0 && (
            <ToggleRow
              title={m(msg("Settle threads automatically"))}
              description={settleLocked ?? m(k2AutoSettleDescription)}
              value={settleCapable.some(
                ({ settings }) =>
                  settings.sidebarAutoSettleOnMerge || settings.sidebarAutoSettleAfterDays !== null,
              )}
              disabled={disabled || settleLocked !== undefined}
              onChange={(value) =>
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
            <ToggleRow
              title={m(msg("Always use the latest model version"))}
              description={latestModelLocked ?? m(k2LatestModelDescription)}
              value={uniformMobileSetting(latestModelCapable, "defaultModelFollowsLatest")}
              disabled={disabled || latestModelLocked !== undefined}
              onChange={(value) => write({ defaultModelFollowsLatest: value })}
            />
          )}
          {threadGroups && (
            <GroupedRow
              title={m(msg("Thread groups"))}
              icon="square.grid.2x2"
              chevron
              onPress={() => navigation.push("Labs")}
            />
          )}
        </GroupedSection>
      )}
      {visible.has("limits") && (
        <GroupedSection title={m(msg("Usage limits"))}>{handoff}</GroupedSection>
      )}
      {visible.has("accounts") && (
        <GroupedSection title={m(msg("Providers"))} footer={m(k2AccountsDescription)}>
          <GroupedRow
            title={m(msg("Add account"))}
            icon="person.crop.circle"
            chevron
            onPress={() => navigation.push("Providers")}
          />
        </GroupedSection>
      )}
      {visible.has("autoCompact") && (
        <GroupedSection
          title={m(msg("Auto-compact after"))}
          footer={autoCompactLocked ?? m(k2AutoCompactDescription)}
        >
          {AUTO_COMPACT_DEFAULT_DRIVERS.map((driver) => {
            const currentValue = uniformAutoCompactDefault(autoCompactCapable, driver);
            const rowLocked = managedSettingReason(
              autoCompactCapable,
              [`autoCompactDefaults.${driver}`],
              m,
            );
            const rowDisabled = disabled || rowLocked !== undefined;
            return (
              <GroupedRow
                key={driver}
                title={autoCompactDriverLabel(driver)}
                detail={formatAutoCompactDefaultValue(currentValue, m)}
                chevron={!rowDisabled}
                disabled={rowDisabled}
                onPress={() => void editAutoCompactDefault(driver, currentValue)}
              />
            );
          })}
        </GroupedSection>
      )}
      {visible.has("storage") && (
        <WorktreeDiskCleanerSection
          targets={targets}
          projectSelected={selectedProjectKey !== null}
        />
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
          <GroupedSection title={m(msg("Project standards"))}>
            <TextBlock lines={[m(k2ProjectHint)]} />
          </GroupedSection>
        ))}
      {visible.has("maintenance") &&
        maintenance.map(({ environment, projectId }) => (
          <MaintenanceTasks
            key={JSON.stringify([environment.environmentId, projectId])}
            environmentId={environment.environmentId}
            projectId={projectId}
            label={`${m(msg("Maintenance tasks"))} (${environment.label})`}
          />
        ))}
    </View>
  );
}
