import { currentThreadGroup } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";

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
  return currentThreadGroup(group, readThreadShells());
}
