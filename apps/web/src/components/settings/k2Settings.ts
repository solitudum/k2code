import {
  k2AccountsDescription,
  k2AutoSettleDescription,
  k2HandoffDescription,
  k2LatestModelDescription,
  k2VoiceDescription,
} from "@t3tools/client-runtime/k2-settings";
import { maintenanceCatalog } from "@t3tools/client-runtime/maintenance";
import { msg } from "gt-react";
import type { SettingsSearchItem } from "./settingsSearch";

export const handoffDescription = k2HandoffDescription;
export const k2Groups = {
  details: {
    title: msg("Thread details"),
    description: msg("Choose what appears on the thread details card."),
  },
  threads: {
    title: msg("Threads"),
    description: msg("Choose what threads start with and when they settle."),
  },
  limits: {
    title: msg("Usage limits"),
    description: msg("Choose how agents continue when a model runs out of quota."),
  },
  providers: {
    title: msg("Providers"),
    description: msg("Manage accounts and change runtime settings for each provider instance."),
  },
  automation: {
    title: msg("Automations"),
    description: msg("Reuse prompts and schedule recurring checks."),
  },
  storage: {
    title: msg("Storage"),
    description: msg("Free the disk space that finished work leaves behind."),
  },
  related: {
    title: msg("Related settings"),
    description: msg("Some options belong to a specific thread, group or shortcut."),
  },
  voice: {
    title: msg("Hands-free mode"),
    description: k2VoiceDescription,
  },
} as const;
export const reviewDescriptions = {
  "full-audit-reviewers": msg(
    "The model and effort each provider audits with. A thread's own provider sits out unless the next setting is on.",
  ),
  "cross-review-reviewers": msg(
    "The model and effort each provider reviews with. A thread's own provider sits out unless the next setting is on.",
  ),
  "full-audit-include-implementer": msg(
    "The thread's own model also audits, in a thread of its own, so its findings sit beside everyone else's.",
  ),
  "cross-review-include-implementer": msg(
    "The thread's own model also reviews, in a thread of its own, so it reads the change without its earlier reasoning.",
  ),
  "full-audit-rounds": msg(
    "How many times auditors look again after the agent applies their findings. Later rounds review only the fixes.",
  ),
  "cross-review-rounds": msg(
    "How many times reviewers look again after the agent applies their findings. A cross-review also ends when they find nothing new.",
  ),
  "full-audit-ask-each-step": msg(
    "Pause when audits come in and after each round, so you choose which findings reach the agent and whether to audit again.",
  ),
  "cross-review-ask-each-step": msg(
    "Pause when reviews come in and after each round, so you choose which findings reach the agent and whether to review again.",
  ),
  "cross-review-folder": msg(
    "A path inside the project. Each cross-review gets a folder of its own here.",
  ),
};
export const reviewFileDescriptions = {
  off: msg("Reviews stay in K2 Code."),
  local: msg("Each review is saved as Markdown in the project. Git ignores it on this machine."),
  git: msg("Each review is saved as Markdown in the project, for git to track."),
};
export const reviewGroupDescriptions = {
  changes: msg("Choose who reviews a thread’s changes and when to ask for approval."),
  project: msg("Choose who audits the whole project and how often."),
  files: msg("Where cross-reviews and full audits keep their reports."),
};
export const k2Descriptions = {
  tokens: msg("Show token usage and estimated cost for this thread."),
  canvas: msg("Show a shortcut to the design canvas."),
  autoSettle: k2AutoSettleDescription,
  latestModel: k2LatestModelDescription,
  subagents: msg(
    "Delete the conversations of finished subagents and team tasks after this many days. Their results stay in the parent thread. This can't be undone.",
  ),
  groups: msg("Edit a group in the sidebar to share instructions across its threads."),
  team: msg("Choose a lead and team members in the thread composer."),
  mist: msg("Choose the artwork in the sidebar header."),
  fallback: msg("Used for new threads when the default model's provider is out of usage."),
  accounts: k2AccountsDescription,
  blurEmails: msg(
    "Hide account emails and names until you click them. Turn off to always show them.",
  ),
  compact: msg(
    "Default context limit for every account of each provider. Individual accounts can override this in Launch settings.",
  ),
  credits: msg("Choose whether a Claude account uses API credits in Launch settings."),
  recipes: msg("Save a prompt, model and inputs to use again."),
  scheduled: msg("Use a recipe or customize a maintenance task."),
  shortcuts: msg("Assign shortcuts for hands-free mode, project standards and checks."),
  standards: msg(
    "K2 Code sends enabled rules to agents as instructions. Models can miss them. Native commands and provider subagents may not receive updates.",
  ),
};
const { details, threads, limits, providers, automation, storage, voice, related } = k2Groups;
const groupTerms = (group: { title: string; description: string }) => [
  group.title,
  group.description,
];

export const K2_SEARCH_ITEMS = [
  { id: "k2", title: msg("K2 Code"), to: "/settings/k2" },
  {
    id: "thread-tokens",
    title: msg("Tokens"),
    to: "/settings/k2",
    searchTerms: [...groupTerms(details), msg("Thread usage"), k2Descriptions.tokens],
  },
  {
    id: "thread-canvas",
    title: msg("Open canvas"),
    to: "/settings/k2",
    searchTerms: [...groupTerms(details), k2Descriptions.canvas],
  },
  {
    id: "k2-thread-groups",
    title: msg("Thread groups"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(related),
      k2Descriptions.groups,
      msg("Group instructions"),
      "shared instructions",
    ],
    secondary: true,
  },
  {
    id: "k2-mist",
    title: msg("Mist"),
    to: "/settings/k2",
    searchTerms: [...groupTerms(related), k2Descriptions.mist],
  },
  {
    id: "auto-settle-threads",
    title: msg("Settle threads automatically"),
    to: "/settings/k2",
    scope: "project-defaults",
    requiresThreadAutoSettlement: true,
    searchTerms: [
      ...groupTerms(threads),
      k2Descriptions.autoSettle,
      msg("auto-settle off never keep threads sidebar merge inactive quiet scheduled"),
    ],
  },
  {
    id: "latest-default-model",
    title: msg("Always use the latest model version"),
    to: "/settings/k2",
    scope: "project-defaults",
    environmentOnly: true,
    searchTerms: [
      ...groupTerms(threads),
      k2Descriptions.latestModel,
      msg("default model newest version upgrade automatically new threads"),
    ],
  },
  {
    id: "auto-handoff-limited-leads",
    title: msg("Switch models at usage limits"),
    to: "/settings/k2",
    environmentOnly: true,
    scope: "environment-defaults",
    searchTerms: [
      ...groupTerms(limits),
      handoffDescription,
      "auto-handoff",
      msg("team audit cross-review quota automatic handoff"),
    ],
  },
  {
    id: "k2-fallback",
    title: msg("Fallback model"),
    to: "/settings/k2",
    environmentOnly: true,
    searchTerms: [...groupTerms(limits), k2Descriptions.fallback],
    secondary: true,
  },
  {
    id: "k2-team",
    title: msg("Team"),
    to: "/settings/k2",
    searchTerms: [...groupTerms(related), k2Descriptions.team, "orchestration"],
  },
  {
    id: "k2-accounts",
    title: msg("Add account"),
    to: "/settings/k2",
    providerSettingsOnly: true,
    searchTerms: [...groupTerms(providers), k2Descriptions.accounts, "Codex"],
  },
  {
    id: "blur-account-emails",
    title: msg("Blur account emails"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(providers),
      k2Descriptions.blurEmails,
      msg("redact privacy reveal hide show account email name"),
    ],
  },
  {
    id: "auto-compact-after",
    title: msg("Auto-compact after"),
    to: "/settings/k2",
    providerSettingsOnly: true,
    searchTerms: [
      ...groupTerms(providers),
      k2Descriptions.compact,
      msg(
        "claude codex antigravity account runtime context compaction token limit window percent summary",
      ),
    ],
  },
  {
    id: "use-api-credits",
    title: msg("Use API credits"),
    to: "/settings/k2",
    providerSettingsOnly: true,
    searchTerms: [
      ...groupTerms(providers),
      k2Descriptions.credits,
      msg("claude max plan api credit promotional billing console agent sdk"),
    ],
  },
  {
    id: "hands-free-delay",
    title: msg("Silence before sending"),
    to: "/settings/k2",
    searchTerms: [...groupTerms(voice), msg("Voice")],
  },
  {
    id: "recipes",
    title: msg("Recipes"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(automation),
      k2Descriptions.recipes,
      msg("Run recipe…"),
      msg("Save as recipe"),
    ],
  },
  {
    id: "k2-shortcuts",
    title: msg("Keyboard shortcuts"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(related),
      k2Descriptions.shortcuts,
      msg("Keybindings"),
      msg("Toggle hands-free mode"),
      msg("Run checks"),
      msg("Project standards"),
    ],
    secondary: true,
  },
  {
    id: "k2-scheduled-tasks",
    title: msg("Scheduled tasks"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(automation),
      k2Descriptions.scheduled,
      msg("What it may do"),
      msg("Time limit (minutes)"),
      msg("Notify"),
      msg("Scope"),
      msg("Skip when the default branch is unchanged"),
      msg("Reset to template defaults"),
    ],
    secondary: true,
  },
  {
    id: "maintenance-tasks",
    title: msg("Maintenance tasks"),
    to: "/settings/k2",
    searchTerms: [
      ...groupTerms(automation),
      ...Object.values(maintenanceCatalog).flat(),
      msg(
        "New tasks run daily at 03:00 and report findings. To use a recipe, select it in Scheduled tasks and turn on Maintenance.",
      ),
      msg("Scheduled tasks"),
      msg("Model"),
    ],
  },
  {
    id: "delete-finished-subagents",
    title: msg("Delete finished subagents"),
    to: "/settings/k2",
    scope: "environment-defaults",
    environmentOnly: true,
    searchTerms: [
      ...groupTerms(storage),
      k2Descriptions.subagents,
      msg("team tasks delegated subagent history database size"),
    ],
  },
  {
    id: "storage-worktree-disk-cleaner",
    title: msg("Worktree disk cleaner"),
    to: "/settings/k2",
    scope: "project-defaults",
    environmentOnly: true,
    searchTerms: [
      ...groupTerms(storage),
      msg("Scan worktrees"),
      msg(
        "worktree disk cleaner storage usage space reclaim prune orphaned merged dirty idle remove branches",
      ),
    ],
  },
  {
    id: "project-standards",
    title: msg("Project standards"),
    to: "/settings/k2",
    scope: "project-defaults",
    standardsOnly: true,
    searchTerms: [
      k2Descriptions.standards,
      msg("Instruction"),
      msg("Proposed rule"),
      msg("Saved profile"),
      msg("Verification checks"),
      msg("Require checks before opening a PR"),
      msg("Automatic repairs"),
      msg("Trust these commands to run automatically in this project"),
      msg("Working directory"),
      msg("Timeout (seconds)"),
      msg("Required"),
      msg("Expensive"),
      msg("Command"),
    ],
  },
  {
    id: "project-false-alarms",
    title: msg("Project false alarms"),
    to: "/settings/k2",
    scope: "project",
    crossReviewOnly: true,
    searchTerms: [msg("Cross-review")],
  },
  {
    id: "cross-review-reviewers",
    title: msg("Cross-review reviewers"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.changes,
      reviewDescriptions["cross-review-reviewers"],
      msg("One model per other provider. Add or remove a reviewer to save a custom list."),
      msg(
        "Choose models from any account. The thread's own model joins only if enabled below and there's room.",
      ),
      msg("Custom list"),
      msg(
        "cross review second opinion reviewer agents providers model effort reasoning codex claude antigravity",
      ),
    ],
  },
  {
    id: "cross-review-include-implementer",
    title: msg("Also review with the thread's model"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.changes,
      reviewDescriptions["cross-review-include-implementer"],
      msg("cross review same model self review own provider"),
    ],
  },
  {
    id: "cross-review-rounds",
    title: msg("Cross-review rounds"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.changes,
      reviewDescriptions["cross-review-rounds"],
      msg("cross review rounds repeat again until clean no new findings"),
    ],
  },
  {
    id: "cross-review-ask-each-step",
    title: msg("Ask before each cross-review step"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.changes,
      reviewDescriptions["cross-review-ask-each-step"],
      msg("cross review findings approve choose pause confirm automatic"),
    ],
  },
  {
    id: "full-audit-reviewers",
    title: msg("Full audit reviewers"),
    to: "/settings/k2",
    scope: "environment-defaults",
    fullAuditSettingsOnly: true,
    searchTerms: [
      reviewGroupDescriptions.project,
      reviewDescriptions["full-audit-reviewers"],
      msg("One model per other provider. Add or remove a reviewer to save a custom list."),
      msg(
        "Choose models from any account. The thread's own model joins only if enabled below and there's room.",
      ),
      msg("Custom list"),
      msg(
        "full audit whole project auditors agents providers model effort reasoning codex claude antigravity",
      ),
    ],
  },
  {
    id: "full-audit-include-implementer",
    title: msg("Also audit with the thread's model"),
    to: "/settings/k2",
    scope: "environment-defaults",
    fullAuditSettingsOnly: true,
    searchTerms: [
      reviewGroupDescriptions.project,
      reviewDescriptions["full-audit-include-implementer"],
      msg("full audit same model own provider self audit"),
    ],
  },
  {
    id: "full-audit-rounds",
    title: msg("Full audit rounds"),
    to: "/settings/k2",
    scope: "environment-defaults",
    fullAuditSettingsOnly: true,
    searchTerms: [
      reviewGroupDescriptions.project,
      reviewDescriptions["full-audit-rounds"],
      msg("full audit rounds repeat again until clean fixes"),
    ],
  },
  {
    id: "full-audit-ask-each-step",
    title: msg("Ask before each full audit step"),
    to: "/settings/k2",
    scope: "environment-defaults",
    fullAuditSettingsOnly: true,
    searchTerms: [
      reviewGroupDescriptions.project,
      reviewDescriptions["full-audit-ask-each-step"],
      msg("full audit findings approve choose pause confirm automatic"),
    ],
  },
  {
    id: "cross-review-files",
    title: msg("Save reviews"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.files,
      ...Object.values(reviewFileDescriptions),
      msg("cross review full audit markdown files git ignore commit save reviews"),
    ],
  },
  {
    id: "cross-review-folder",
    title: msg("Review folder"),
    to: "/settings/k2",
    scope: "environment-defaults",
    crossReviewOnly: true,
    searchTerms: [
      reviewGroupDescriptions.files,
      reviewDescriptions["cross-review-folder"],
      msg("cross review full audit folder path docs reviews markdown"),
    ],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type K2SettingId = (typeof K2_SEARCH_ITEMS)[number]["id"];
