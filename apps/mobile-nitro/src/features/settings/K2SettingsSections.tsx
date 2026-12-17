import {
  k2AccountsDescription,
  k2GroupsHint,
  k2ProjectHint,
  matchingK2Groups,
} from "@t3tools/client-runtime/k2-settings";
import { msg } from "gt-i18n";
import type { ReactNode } from "react";
import { useNavigation, type StackNavigationProp } from "nitro-ui-navigation";
import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Note, TextBlock } from "./controls.tsx";
import { useSettingsScopeFilter } from "./EnvironmentPicker.tsx";
import { ProjectStandardsSection } from "./ProjectStandardsSection.tsx";
import { MaintenanceTasks } from "./ScheduledTasksScreen.tsx";
import type { ScopedMobileSettingsTarget } from "./scopedServerSettings.ts";

export function K2SettingsSections({
  query,
  targets,
  handoff,
}: {
  query: string;
  targets: readonly ScopedMobileSettingsTarget[];
  handoff: ReactNode;
}) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsScopeFilter();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const maintenance = targets.filter(
    ({ environment }) => environment.serverConfig.environment.capabilities.maintenance,
  );
  const standards = targets.filter(
    ({ environment }) => environment.serverConfig.environment.capabilities.projectStandards,
  );
  const visible = matchingK2Groups(query, m, {
    limits: handoff !== null,
    groups: selectedTargets.some(
      (target) => target.serverConfig.environment.capabilities.threadGroups,
    ),
    accounts: selectedTargets.length > 0,
    standards: standards.length > 0,
    maintenance: maintenance.length > 0,
  });
  return (
    <>
      {!visible.size && <Note>{m(msg("No results"))}</Note>}
      {visible.has("groups") && (
        <GroupedSection title={m(msg("Threads"))} footer={m(k2GroupsHint)}>
          <GroupedRow
            title={m(msg("Thread groups"))}
            icon="square.grid.2x2"
            chevron
            onPress={() => navigation.push("Labs")}
          />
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
    </>
  );
}
