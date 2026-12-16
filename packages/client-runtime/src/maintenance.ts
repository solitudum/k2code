import * as Schema from "effect/Schema";
import { ScheduledTaskError } from "@t3tools/contracts";
import { maintenanceTemplates } from "@t3tools/shared/maintenance";
import { msg, type M } from "gt-i18n";
import type { MaintenanceTemplateId, MaintenanceOptions, ScheduledTask } from "@t3tools/contracts";

export const maintenanceWorkspaceWarning = msg(
  "This runs directly in the project folder without worktree isolation. The agent may change your files.",
);
export const maintenanceWorkspaceChoice = msg("Run in the project folder");
const isScheduledTaskError = Schema.is(ScheduledTaskError);
export const maintenanceWorktreeUnavailable = (error: unknown) =>
  isScheduledTaskError(error) && error.worktreeUnavailable === true;

export const maintenanceCatalog = {
  dependencies: [
    msg("Dependency updates"),
    msg("Find outdated packages and deprecated dependencies."),
  ],
  advisories: [msg("Security advisories"), msg("Audit packages for known vulnerabilities.")],
  tests: [msg("Failing or flaky tests"), msg("Identify failures and intermittent test results.")],
  lint: [msg("Type checks and lint"), msg("Group type errors and lint warnings by cause.")],
  todos: [msg("TODO and FIXME triage"), msg("Find obsolete comments and prioritize follow-ups.")],
  docs: [msg("Documentation drift"), msg("Compare instructions and examples with the code.")],
  unused: [msg("Unused code and exports"), msg("Check references before suggesting removals.")],
  translations: [
    msg("Translation gaps"),
    msg("Check for missing translations in multilingual projects."),
  ],
  branches: [
    msg("Stale branches and worktrees"),
    msg("Report inactive checkouts without deleting them."),
  ],
  release: [msg("Release notes"), msg("Draft a changelog since the last tag.")],
} as const satisfies Record<MaintenanceTemplateId, readonly [string, string]>;

const maintenanceIds = Object.keys(maintenanceCatalog) as MaintenanceTemplateId[];
export const maintenanceActions = {
  report: msg("Report only"),
  fix: msg("Fix in its worktree"),
  draft: msg("Fix and open a draft PR"),
} satisfies Record<MaintenanceOptions["action"], string>;
export const maintenanceNotifications = {
  findings: msg("Only when it finds something"),
  always: msg("Always"),
  never: msg("Never"),
} satisfies Record<MaintenanceOptions["notify"], string>;

export function scheduledTaskTitle(task: ScheduledTask, resolve: M) {
  const id = task.maintenance?.templateId;
  return id && task.title === maintenanceTemplates[id][0]
    ? resolve(maintenanceCatalog[id][0])
    : task.title;
}

export function maintenanceStatus(task: ScheduledTask, resolve: M) {
  const run = task.maintenanceRun;
  if (run?.limitEnforcementFailed) return resolve(msg("Time limit enforcement failed. Retrying."));
  if (run?.skipped === "busy") return resolve(msg("Skipped while the project was busy"));
  if (run?.skipped === "unchanged") return resolve(msg("Skipped because nothing changed"));
  if (run?.pending || task.lastRunStatus === "running") return resolve(msg("Running"));
  if (task.lastRunStatus === "stopped") return resolve(msg("Stopped"));
  if (task.lastRunStatus === "failed") return resolve(msg("Failed"));
  if (task.lastRunStatus === "succeeded") return resolve(msg("Succeeded"));
  return resolve(msg("Never run"));
}

export function maintenanceRows(tasks: readonly ScheduledTask[], projectId: string) {
  const active = tasks.filter((task) => task.projectId === projectId && task.maintenance);
  const rows: { id: MaintenanceTemplateId | null; task: ScheduledTask | null }[] = [];
  for (const id of maintenanceIds) {
    const matches = active.filter((task) => task.maintenance?.templateId === id);
    if (!matches.length) rows.push({ id, task: null });
    for (const task of matches) rows.push({ id, task });
  }
  for (const task of active) if (task.recipe) rows.push({ id: null, task });
  return rows;
}
