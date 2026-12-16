import type { EnvironmentId, ThreadGroup } from "@t3tools/contracts";

import { copyGroupInstructions } from "../state/groupInstructions";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../state/entities";

/**
 * The group a group draft's first send starts its thread in, under the group's current name.
 * Undefined when the draft has no group or the machine it sends to has Thread groups off.
 */
export async function draftSendGroup(
  group: ThreadGroup | undefined,
  environmentId: EnvironmentId,
): Promise<ThreadGroup | undefined> {
  if (!group || !readEnvironmentThreadGroupsEnabled(environmentId)) return undefined;
  await copyGroupInstructions(group.id, [environmentId]);
  return readThreadShells().find((thread) => thread.group?.id === group.id)?.group ?? group;
}
