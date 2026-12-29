import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";
import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShells } from "./entities";
import { environmentPresentations, environmentSummaries } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const groupMachinesAtom = Atom.make((get) => {
  const connected = get(environmentSummaries.connectedEnvironmentIdsAtom);
  const configs = get(environmentPresentations.serverConfigsAtom);
  return get(environmentSummaries.identitiesAtom).map(({ environmentId, label }) => {
    const config = configs.get(environmentId);
    const online = connected.includes(environmentId);
    const enabled =
      config?.environment.capabilities.threadGroups === true && config.settings.threadGroupsEnabled;
    const supported = enabled && config.environment.capabilities.threadGroupInstructions === true;
    const session = get(environmentSession.sessionStateAtom(environmentId));
    const canGroup = enabled && online && sessionHasScope(session, AuthOrchestrationOperateScope);
    const canWrite =
      supported &&
      canGroup &&
      get(serverEnvironment.setGroupInstructions.permissionAtom(environmentId));
    const result =
      supported && sessionHasScope(session, AuthOrchestrationReadScope)
        ? get(serverEnvironment.groupInstructions({ environmentId, input: {} }))
        : undefined;
    const instructions =
      result && AsyncResult.isSuccess(result) ? new Map(Object.entries(result.value)) : undefined;
    return { environmentId, label, online, supported, canGroup, canWrite, instructions };
  });
});

export function useCanCreateGroup() {
  return useAtomValue(groupMachinesAtom, (machines) =>
    machines.some((machine) => machine.canGroup),
  );
}

export function useGroupHasInstructions(
  id: string,
  members: readonly { readonly environmentId: EnvironmentId }[],
) {
  return useAtomValue(groupMachinesAtom, (machines) =>
    machines.some(
      (machine) =>
        machine.instructions?.has(id) &&
        members.some((t) => t.environmentId === machine.environmentId),
    ),
  );
}

export async function saveGroupInstructions(
  groupId: string,
  text: string,
  targets: ReadonlySet<EnvironmentId>,
) {
  const machines = appAtomRegistry.get(groupMachinesAtom);
  const failed = await Promise.all(
    [...targets].map(async (environmentId) => {
      const machine = machines.find((entry) => entry.environmentId === environmentId);
      if (!machine?.online)
        return (await getMessages())(msg`${{ name: machine?.label ?? environmentId }} (offline)`);
      if (!machine.canWrite) return machine.label;
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.setGroupInstructions,
        { environmentId, input: { groupId, text } },
        { reportFailure: false },
      );
      return result._tag === "Failure" ? machine.label : null;
    }),
  );
  if (failed.some(Boolean)) {
    toastManager.add({
      type: "error",
      title: (await getMessages())(msg("Could not save group instructions")),
      description: failed.filter(Boolean).join(", "),
    });
    return failed.includes(null);
  }
  return true;
}

/** A membership change never overwrites the copy of an existing member machine. */
export async function copyGroupInstructions(
  groupId: string,
  destinations: readonly EnvironmentId[],
) {
  const members = new Set(
    readThreadShells()
      .filter((t) => t.group?.id === groupId)
      .map((t) => t.environmentId),
  );
  const targets = new Set(destinations.filter((id) => !members.has(id)));
  if (!targets.size) return;
  const machines = appAtomRegistry.get(groupMachinesAtom);
  // A new group can still live only in a draft that moved to another machine.
  const sources = machines.filter(
    (machine) => machine.instructions && (members.size === 0 || members.has(machine.environmentId)),
  );
  if (!sources.length) return;
  const text = sources.map((machine) => machine.instructions?.get(groupId)).find(Boolean) ?? "";
  // If a returning machine still has an older copy, honor a clear on the current members.
  for (const machine of machines) {
    if ((machine.instructions?.get(groupId) ?? "") === text) targets.delete(machine.environmentId);
  }
  if (targets.size) await saveGroupInstructions(groupId, text, targets);
}
