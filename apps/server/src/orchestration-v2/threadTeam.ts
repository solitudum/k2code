import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThread,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { openQuestionsText } from "../peer/remoteQuestion.ts";

const memberLine = (member: ModelSelection, providerName: string | undefined) => {
  const target = JSON.stringify({
    providerInstanceId: member.instanceId,
    model: member.model,
    ...(member.options === undefined || member.options.length === 0
      ? {}
      : { options: member.options }),
  });
  return `- ${providerName ?? member.instanceId} (${member.model}): ${target}`;
};

/**
 * What the lead agent of a thread with a team reads after the user's words on each turn, so a
 * compacted conversation or an edited team still reaches it. Delegated work never leads a team.
 */
export const threadTeamBrief = (
  thread: Pick<OrchestrationV2AppThread, "team" | "lineage">,
  providerName: (instanceId: ProviderInstanceId) => string | undefined,
): string | undefined => {
  const team = thread.team ?? [];
  if (team.length === 0 || !isListedThreadLineage(thread.lineage)) return undefined;
  return [
    "<k2_team>",
    "The user gave this thread a team, and you lead it. Split the work into tasks, give each to the member that suits it with `delegate_task` and that member's `target`, check what comes back against the code, and give fixes to a member with a new `delegate_task`. Do parts yourself when that is quicker. A small request needs no member.",
    ...team.map((member) => memberLine(member, providerName(member.instanceId))),
    'A member sees only its `task`, so write each one to stand alone. Members work in your checkout: give members that run at once separate files, or `isolation:"worktree"`.',
    "</k2_team>",
  ].join("\n");
};

const DELEGATED_RESULT_INLINE_BYTES = 16_000;

export function delegatedCompletionWakeDetail(
  taskIds: ReadonlyArray<string>,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): string {
  let remainingBytes = DELEGATED_RESULT_INLINE_BYTES;
  const results = taskIds
    .map((taskId) => {
      const task = tasks.find((candidate) => candidate.id === taskId);
      // A follow-up gets a fresh task id; the child thread links it to the task delegate_task returned.
      const thread = task?.childThreadId == null ? "" : ` in child thread ${task.childThreadId}`;
      const title = task?.title?.replace(/\s+/g, " ").trim();
      const label =
        task === undefined
          ? `Delegated task ${taskId} reached a terminal state`
          : `Delegated task ${title ? `"${title}" ` : ""}[${task.status}]${thread} (…${taskId.slice(-4)})`;
      if (task?.result != null) {
        const detail = `${label}:\n${task.result}`;
        const bytes = Buffer.byteLength(detail);
        if (bytes <= remainingBytes) {
          remainingBytes -= bytes;
          return detail;
        }
      }
      return `${label}. Use task_status with taskId ${taskId} to read the result.`;
    })
    .join("\n\n");
  return openQuestionsText(tasks.filter((task) => taskIds.includes(task.id))) + results;
}
