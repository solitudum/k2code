import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  CrossReviewLoopId,
  CrossReviewScope,
  CrossReviewStartInput,
} from "@t3tools/contracts/crossReview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { getMessages, msg } from "gt-react";

import { registerThreadOverlay } from "../components/chat/threadOverlayRetention";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export const hasCrossReviewAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .crossReview === true,
  ).pipe(Atom.withLabel(`cross-review:available:${environmentId}`)),
);

export const canCrossReviewAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(hasCrossReviewAtom(environmentId)) &&
      get(serverEnvironment.startCrossReview.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`cross-review:can-start:${environmentId}`)),
);

/** Whether `environmentId` also runs full audits; older servers would review changes instead. */
export const canFullAuditAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(canCrossReviewAtom(environmentId)) &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .fullAudit === true,
  ).pipe(Atom.withLabel(`cross-review:full-audit:${environmentId}`)),
);

/** Whether `environmentId` saves a full audit's choices apart; older servers share one set. */
export const hasFullAuditSettingsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .fullAuditSettings === true,
  ).pipe(Atom.withLabel(`cross-review:full-audit-settings:${environmentId}`)),
);

export type CrossReviewDialog =
  | {
      readonly view: "start";
      readonly threadRef: ScopedThreadRef;
      readonly scope?: CrossReviewScope;
    }
  | {
      readonly view: "details";
      readonly threadRef: ScopedThreadRef;
      readonly loopId: CrossReviewLoopId;
    };

/** The open cross-review dialog. Menus close as their command runs, so the root renders it. */
export const crossReviewDialogAtom = Atom.make<CrossReviewDialog | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("cross-review:dialog"),
);

registerThreadOverlay((shown) => {
  const current = appAtomRegistry.get(crossReviewDialogAtom);
  if (current !== null && !shown(scopedThreadKey(current.threadRef))) {
    appAtomRegistry.set(crossReviewDialogAtom, null);
  }
});

export function openCrossReviewDialog(dialog: CrossReviewDialog): void {
  appAtomRegistry.set(crossReviewDialogAtom, dialog);
}

export function closeCrossReviewDialog(): void {
  appAtomRegistry.set(crossReviewDialogAtom, null);
}

/** Side chats, subagents and workflow steps belong to another thread's review. */
export function crossReviewable(thread: {
  readonly lineage: OrchestrationV2AppThreadLineage;
}): boolean {
  return isListedThreadLineage(thread.lineage);
}

export function readCanCrossReview(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canCrossReviewAtom(environmentId));
}

export function readCanFullAudit(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canFullAuditAtom(environmentId));
}

/** Starts a cross-review of the thread; what the input leaves out comes from settings. */
export async function startCrossReview(
  threadRef: ScopedThreadRef,
  input: Omit<CrossReviewStartInput, "threadId"> = {},
): Promise<boolean> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.startCrossReview,
    { environmentId: threadRef.environmentId, input: { ...input, threadId: threadRef.threadId } },
    { reportFailure: false },
  );
  if (result._tag !== "Failure") return true;
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title:
          input.scope === "project"
            ? m(msg("Could not start the full audit"))
            : m(msg("Could not start the cross-review")),
        ...(error instanceof Error ? { description: error.message } : {}),
      }),
    );
  }
  return false;
}

export const hasCrossReviewRulingsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .crossReviewRulings === true,
  ).pipe(Atom.withLabel(`cross-review:rulings:${environmentId}`)),
);

export const hasCrossReviewTrackRecordAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment.capabilities
        .crossReviewTrackRecord === true,
  ).pipe(Atom.withLabel(`cross-review:track-record:${environmentId}`)),
);
