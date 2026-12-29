import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { registerThreadOverlay } from "../chat/threadOverlayRetention";

/** Whether `environmentId` serves thread usage reports and this client may read one there. */
export const canViewThreadUsageAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .threadUsageReport === true &&
      get(serverEnvironment.threadUsageReport.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`thread-usage:available:${environmentId}`)),
);

/**
 * Which thread has its usage dialog open. The details card, the thread menu and the command
 * palette can each close as they open it, so the root renders the dialog once.
 */
export const threadUsageDialogAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-usage:dialog-thread"),
);

registerThreadOverlay((shown) => {
  const current = appAtomRegistry.get(threadUsageDialogAtom);
  if (current !== null && !shown(scopedThreadKey(current))) {
    appAtomRegistry.set(threadUsageDialogAtom, null);
  }
});

export function readCanViewThreadUsage(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canViewThreadUsageAtom(environmentId));
}

export function openThreadUsageDialog(threadRef: ScopedThreadRef): void {
  appAtomRegistry.set(threadUsageDialogAtom, threadRef);
}

export function closeThreadUsageDialog(): void {
  appAtomRegistry.set(threadUsageDialogAtom, null);
}
