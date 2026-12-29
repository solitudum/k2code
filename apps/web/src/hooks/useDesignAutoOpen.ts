import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent, useRef } from "react";

import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import { useDesignBoards } from "../state/design";

/** Opens the right panel on the Design tab when the agent draws a new board while the panel is closed. */
export function useDesignAutoOpen(threadRef: ScopedThreadRef, enabled: boolean) {
  const boards = useDesignBoards(threadRef, enabled);
  const threadKey = scopedThreadKey(threadRef);
  const seen = useRef<{ readonly threadKey: string; readonly ids: ReadonlySet<string> } | null>(
    null,
  );
  const openDesign = useEffectEvent(() => {
    const panels = useRightPanelStore.getState();
    if (selectThreadRightPanelState(panels.byThreadKey, threadRef).isOpen) return;
    panels.openProactive(
      threadRef,
      { id: "design", kind: "design" },
      panels.getUserActionRevision(threadRef),
      true,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the Design tab in the right panel store when the board subscription reports a new board
  useEffect(() => {
    if (boards === null) return;
    const previous = seen.current;
    seen.current = { threadKey, ids: new Set(boards.map((board) => board.id)) };
    if (previous?.threadKey !== threadKey) return;
    if (boards.some((board) => !previous.ids.has(board.id))) openDesign();
  }, [boards, threadKey]);
}
