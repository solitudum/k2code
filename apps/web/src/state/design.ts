import { useAtomValue } from "@effect/atom-react";
import type { DesignBoard, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentPresentations } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

type DesignCapability = "design" | "designHistory" | "designComments" | "designStyleSetEditing";

const servesAtom = (capability: DesignCapability) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(environmentPresentations.serverConfigsAtom).get(environmentId)?.environment
          .capabilities[capability] === true,
    ).pipe(Atom.withLabel(`${capability}:available:${environmentId}`)),
  );

/** Whether `environmentId` keeps design canvases; older servers have none. */
export const canDesignAtom = servesAtom("design");
export const canViewDesignHistoryAtom = servesAtom("designHistory");
export const canPinDesignCommentsAtom = servesAtom("designComments");
export const canEditDesignStyleSetsAtom = servesAtom("designStyleSetEditing");

/** The thread's design boards, oldest first, or null while they load or where there are none to load. */
export function useDesignBoards(
  threadRef: ScopedThreadRef,
  enabled = true,
): ReadonlyArray<DesignBoard> | null {
  const available = useAtomValue(canDesignAtom(threadRef.environmentId));
  return useEnvironmentQuery(
    available && enabled
      ? serverEnvironment.designBoards({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  ).data;
}
