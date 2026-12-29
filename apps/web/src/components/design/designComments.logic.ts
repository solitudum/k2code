import type {
  DesignAddCommentInput,
  DesignBoard,
  DesignComment,
  DesignSelectedElement,
} from "@t3tools/contracts/design";

import type { CanvasSize, CanvasView } from "./designCanvas.logic";

const ANCHOR_INSET = 8;
const FOCUS_MIN_ZOOM = 0.5;
const ELEMENT_TEXT_MAX = 200;

/** Where a pin for `element` goes, in board px, plus the fingerprint that names the element. */
export function commentTarget(
  board: Pick<DesignBoard, "width" | "height">,
  element: DesignSelectedElement,
): Omit<DesignAddCommentInput, "threadId" | "boardId" | "text"> {
  const clamp = (value: number, max: number) => Math.round(Math.min(max, Math.max(0, value)));
  return {
    elementId: element.id,
    anchor: {
      x: clamp(element.rect.x + Math.min(ANCHOR_INSET, element.rect.width / 2), board.width),
      y: clamp(element.rect.y + Math.min(ANCHOR_INSET, element.rect.height / 2), board.height),
    },
    elementTag: element.tagName.slice(0, 32),
    elementText: element.text.slice(0, ELEMENT_TEXT_MAX),
  };
}

/** Each comment's number on its board, counted in the order they were pinned. */
export function commentNumbers(comments: ReadonlyArray<DesignComment>): Map<string, number> {
  const numbers = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const comment of [...comments].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const next = (counts.get(comment.boardId) ?? 0) + 1;
    counts.set(comment.boardId, next);
    numbers.set(comment.id, next);
  }
  return numbers;
}

/** Open comments first, then by board position and pin order. */
export function sortComments(
  comments: ReadonlyArray<DesignComment>,
  boards: ReadonlyArray<Pick<DesignBoard, "id" | "x" | "y">>,
): DesignComment[] {
  const order = new Map(
    [...boards]
      .toSorted((a, b) => a.y - b.y || a.x - b.x)
      .map((board, index) => [board.id, index] as const),
  );
  return [...comments].toSorted(
    (a, b) =>
      Number(a.status === "resolved") - Number(b.status === "resolved") ||
      (order.get(a.boardId) ?? 0) - (order.get(b.boardId) ?? 0) ||
      a.createdAt.localeCompare(b.createdAt),
  );
}

/** A view centred on a pin, zoomed in enough to read the element around it. */
export function viewAtComment(
  view: CanvasView,
  size: CanvasSize,
  board: Pick<DesignBoard, "x" | "y">,
  comment: Pick<DesignComment, "anchor">,
): CanvasView {
  const zoom = Math.max(view.zoom, FOCUS_MIN_ZOOM);
  return {
    zoom,
    x: size.width / 2 - (board.x + comment.anchor.x) * zoom,
    y: size.height / 2 - (board.y + comment.anchor.y) * zoom,
  };
}

// Read by the agent, so it stays English.
export function commentsRequest(comments: ReadonlyArray<DesignComment>): string {
  const place = (comment: DesignComment) =>
    `${comment.id} on board ${comment.boardId}${
      comment.elementTag === null ? "" : `, <${comment.elementTag}>`
    }${comment.elementText === "" ? "" : ` "${comment.elementText.slice(0, 60)}"`}`;
  const [only] = comments;
  // A single comment leads with its own words, which the composer chip shows.
  if (comments.length === 1 && only !== undefined) {
    return [
      only.text,
      "",
      `Pinned design comment: ${place(only)}.`,
      "Pass its id in resolveComments when you change the board.",
    ].join("\n");
  }
  return [
    "Address these pinned design comments.",
    ...comments.map((comment) => `- ${place(comment)}: ${comment.text}`),
    "Pass their ids in resolveComments when you change the boards.",
  ].join("\n");
}
