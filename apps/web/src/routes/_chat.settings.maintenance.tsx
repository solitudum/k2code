import { createFileRoute } from "@tanstack/react-router";
import { MaintenanceSettings } from "../components/settings/ScheduledTasksSettings";
import { MaintenanceSettingsPanel } from "../components/settings/SettingsPanels";

export const Route = createFileRoute("/_chat/settings/maintenance")({
  component: () => (
    <MaintenanceSettingsPanel>
      <MaintenanceSettings />
    </MaintenanceSettingsPanel>
  ),
});
