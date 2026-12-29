import { msg, type M } from "gt-i18n";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { maintenanceCatalog } from "./maintenance.ts";

export const k2HandoffDescription = msg(
  "At 5% left or when a limit stops work, try the same model on another account first, then other enabled models. The replacement receives part of the conversation and uses its own quota. If none qualify, resume at the next known reset. Delegated tasks keep their account and model and stop at the limit. Members and reviewers always report at the limit. Turn this on for an early report at 5% remaining.",
);
export const k2AccountsDescription = msg(
  "Add or remove ChatGPT, Claude and Antigravity accounts in Providers.",
);
export const k2AutoCompactDescription = msg(
  "Default context limit for every account of each provider. Individual accounts can override this in Runtime.",
);
export const k2AutoSettleDescription = msg(
  "Settle threads when their pull request merges or closes, after a scheduled run with nothing to report, or after days without activity. When off, a thread stays until you settle it.",
);
export const k2LatestModelDescription = msg(
  "When a newer version of your default model comes out, new threads start on it. Choosing an older version turns this off.",
);
export const k2VoiceDescription = msg("Choose how long to wait after you stop speaking.");
export const k2ProjectHint = msg("Select a project to review its rules and proposals.");
export const k2GroupsHint = msg("Create and edit groups on web or desktop.");

const terms = {
  limits: [
    msg("Usage limits"),
    msg("Switch models at usage limits"),
    k2HandoffDescription,
    "auto-handoff",
  ],
  groups: [
    msg("Threads"),
    msg("Thread groups"),
    msg("Instructions"),
    k2GroupsHint,
    "shared instructions",
    msg("Settle threads automatically"),
    k2AutoSettleDescription,
    "auto-settle",
    msg("Always use the latest model version"),
    k2LatestModelDescription,
  ],
  accounts: [
    msg("Providers"),
    msg("Add account"),
    msg("Remove account"),
    k2AccountsDescription,
    "Codex",
  ],
  autoCompact: [
    msg("Auto-compact after"),
    k2AutoCompactDescription,
    "Antigravity",
    "Codex",
    "Claude",
    msg("context compaction token limit window percent summary"),
  ],
  standards: [msg("Project standards"), msg("Proposed rule"), msg("Current rule"), k2ProjectHint],
  maintenance: [
    msg("Maintenance tasks"),
    msg("Scheduled tasks"),
    ...Object.values(maintenanceCatalog).flat(),
  ],
  storage: [
    msg("Worktree disk cleaner"),
    msg("Scan worktrees"),
    msg(
      "worktree disk cleaner storage usage space reclaim prune orphaned merged dirty idle remove branches",
    ),
  ],
  voice: [msg("Hands-free mode"), msg("Silence before sending"), k2VoiceDescription],
  recipes: [msg("Automations"), msg("Recipes"), msg("Run recipe…"), msg("Save as recipe")],
};
export const nitroK2Terms = [
  ...terms.limits,
  ...terms.groups,
  ...terms.accounts,
  ...terms.autoCompact,
  ...terms.standards,
  ...terms.maintenance,
  ...terms.storage,
];
export const mobileK2Terms = [...nitroK2Terms, ...terms.voice, ...terms.recipes];

export function matchingK2Groups(
  query: string,
  resolve: M,
  available: Partial<Record<keyof typeof terms, boolean>>,
) {
  const folded = foldSearchQuery(query);
  const tokens = folded.split(" ");
  const visible = new Set<string>();
  for (const key of Object.keys(terms) as (keyof typeof terms)[]) {
    if (!available[key]) continue;
    if (!folded) {
      visible.add(key);
      continue;
    }
    const text = foldSearchQuery(terms[key].flatMap((term) => [term, resolve(term)]).join(" "));
    if (tokens.every((token) => text.includes(token))) visible.add(key);
  }
  return visible;
}
