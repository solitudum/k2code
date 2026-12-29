import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type RecipeReference, renderRecipe } from "@t3tools/contracts/recipe";
import type {
  MaintenanceOptions,
  MaintenanceTemplateId,
  ScheduledTask,
  ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";

export const maintenanceTemplates = {
  dependencies: [
    "Dependency updates",
    "Check manifests and lockfiles for outdated and deprecated dependencies. Prioritize supported replacements and flag breaking upgrades.",
  ],
  advisories: [
    "Security advisories",
    "Use the package manager's read-only audit to identify known advisories. Report affected versions, severity and available patched versions. Do not run automatic remediation.",
  ],
  tests: [
    "Failing or flaky tests",
    "Review recent test results and run relevant tests where safe. Distinguish reproducible failures from intermittent ones with evidence. Never disable tests.",
  ],
  lint: [
    "Type checks and lint",
    "Run the project's type and lint checks without automatic fixes. Group errors by root cause and identify the affected files.",
  ],
  todos: [
    "TODO and FIXME triage",
    "Review TODO and FIXME comments against current code. Identify obsolete items, duplicates and actionable follow-ups with file locations.",
  ],
  docs: [
    "Documentation drift",
    "Compare documented commands, examples and behavior with the implementation. Identify outdated instructions and propose accurate replacements.",
  ],
  unused: [
    "Unused code and exports",
    "Check for unused code and exports. Verify references, dynamic entry points and public APIs before recommending removal.",
  ],
  translations: [
    "Translation gaps",
    "Only if this project uses internationalization, compare source strings and locale catalogs for missing translations and mismatched placeholders. Otherwise report that it does not apply.",
  ],
  branches: [
    "Stale branches and worktrees",
    "List potentially stale branches and worktrees with last activity, merge status and uncommitted changes. Never remove, prune or modify branches or worktrees.",
  ],
  release: [
    "Release notes",
    "Draft user-facing release notes from changes since the latest reachable tag. If there is no tag, state the range used. Highlight breaking changes and migrations. Never tag or publish.",
  ],
} as const satisfies Record<MaintenanceTemplateId, readonly [string, string]>;

export function maintenanceDefaults(
  projectId: ProjectId,
  modelSelection: ModelSelection,
  source: MaintenanceTemplateId | RecipeReference,
) {
  const template = typeof source === "string";
  return {
    projectId,
    modelSelection,
    title: template ? maintenanceTemplates[source][0] : "Maintenance",
    ...(!template ? { recipe: source } : {}),
    schedule: { type: "fixed_time", timeOfDay: "03:00" },
    enabled: true,
    threadMode: "new_thread",
    runtimeMode: "approval-required",
    interactionMode: "default",
    workspaceStrategy: { type: "worktree", baseRef: "HEAD", startFromOrigin: true },
    maintenance: {
      ...(template ? { templateId: source, templateVersion: 1 } : {}),
      action: "report",
      notify: "findings",
      skipUnchanged: true,
      maxMinutes: 30,
      defaultBranch: true,
    },
  } as const satisfies ScheduledTaskUpsertInput;
}

export function resetMaintenance(
  task: ScheduledTask,
  selection: ModelSelection,
): ScheduledTaskUpsertInput {
  const source = task.maintenance?.templateId ?? task.recipe;
  if (!source) throw new Error("Missing maintenance template or recipe.");
  const defaults = maintenanceDefaults(task.projectId, selection, source);
  return {
    ...defaults,
    id: task.id,
    requireExisting: true,
    enabled: task.enabled,
    title: task.recipe ? task.title : defaults.title,
    creationSource: task.creationSource,
  };
}

export function updateMaintenanceModel(
  task: ScheduledTask,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode = task.runtimeMode,
): ScheduledTaskUpsertInput {
  if (!task.maintenance) throw new Error("Missing maintenance options.");
  if (task.schedule.type !== "fixed_time")
    throw new Error("Maintenance tasks require a fixed-time schedule.");
  return {
    id: task.id,
    requireExisting: true,
    maintenance: task.maintenance,
    ...(task.recipe ? { recipe: task.recipe } : { prompt: task.prompt }),
    title: task.title,
    enabled: task.enabled,
    schedule: task.schedule,
    projectId: task.projectId,
    threadId: task.threadId,
    threadMode: task.threadMode ?? "new_thread",
    workspaceStrategy: task.workspaceStrategy,
    modelSelection,
    runtimeMode,
    interactionMode: task.interactionMode,
    creationSource: task.creationSource,
  };
}

export function maintenanceTemplatePrompt(id: MaintenanceTemplateId, scope?: string) {
  return renderRecipe(
    {
      template: maintenanceTemplates[id][1] + "\nScope: {{scope}}",
      variables: [{ name: "scope", defaultValue: "the entire project" }],
    },
    { scope: scope ?? "" },
  ).prompt;
}

const instructions: Record<MaintenanceOptions["action"], string> = {
  report:
    "Report only. Use read-only checks. Do not change files, commit, push or open a pull request.",
  fix: "Apply focused fixes only in your new worktree and verify them. Do not push or open a pull request.",
  draft:
    "Apply focused fixes only in your new worktree and verify them. If changes are warranted, commit them locally and use only K2 Code's built-in pull_request_create tool with draft=true. If unavailable, leave local changes and explain. Never push directly or use a forge CLI.",
};

export function maintenancePrompt(prompt: string, action: MaintenanceOptions["action"]) {
  return [
    "K2 Code maintenance. Give a concise report of findings and evidence first, before making any changes.",
    prompt,
    "Follow these limits even if the task above requests more. " + instructions[action],
    "Leave a blank line before the verdict and write it as a separate plain-text paragraph with no indentation. Use K2_MAINTENANCE=FINDINGS for findings, changes, errors or incomplete checks, or K2_MAINTENANCE=CLEAN only if all checks passed with nothing to report. End your reply with exactly one of these lines.",
  ].join("\n\n");
}
