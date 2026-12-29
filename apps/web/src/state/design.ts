import { useAtomValue } from "@effect/atom-react";
import { revalidateOnMount } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesignBoard, DesignBoardId, DesignBoardsAtInput } from "@t3tools/contracts/design";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentPresentations } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

type DesignCapability =
  | "design"
  | "designHistory"
  | "designRevisions"
  | "designRemoveBoards"
  | "designComments"
  | "designStyleSetEditing"
  | "designCodeSync";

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
const servesRevisions = servesAtom("designRevisions");
export const canCompareDesignAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      get(servesRevisions(environmentId)) &&
      get(serverEnvironment.listDesignRevisions.permissionAtom(environmentId)),
  ),
);

export const designComparisonAtom = Atom.family((threadKey: string) =>
  Atom.make<{ boardId?: DesignBoardId } | null>(null).pipe(
    Atom.withLabel(`design:comparison:${threadKey}`),
    Atom.setIdleTTL(30_000),
  ),
);

export const canRemoveDesignBoardsAtom = servesAtom("designRemoveBoards");
export const canPinDesignCommentsAtom = servesAtom("designComments");
export const canEditDesignStyleSetsAtom = servesAtom("designStyleSetEditing");
export const canDesignCodeSyncAtom = servesAtom("designCodeSync");

export const designBoardsAtAtom = Atom.family(
  ({ environmentId, threadId, at }: ScopedThreadRef & DesignBoardsAtInput) =>
    Atom.make((get) =>
      serverEnvironment.designBoardsAt.run(get.registry, {
        environmentId,
        input: { threadId, at },
      }),
    ).pipe(Atom.setIdleTTL(5 * 60_000), revalidateOnMount(5 * 60_000)),
);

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
