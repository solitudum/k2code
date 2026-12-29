import {
  type DesignBoard,
  DesignBridgeMessage,
  type DesignComment,
  DesignCommentId,
  type DesignSelectedElement,
} from "@t3tools/contracts/design";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeBoardMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      DesignBridgeMessage,
      Schema.Struct({ type: Schema.Literal("pin"), commentId: DesignCommentId }),
    ]),
  ),
);

export function parseBoardMessage(data: string, revision: number) {
  const message = Option.getOrNull(decodeBoardMessage(data));
  if (message?.type === "pin") return message;
  return message?.type === "select" && message.revision === revision ? message : null;
}

export function commentAnchor(
  board: Pick<DesignBoard, "width" | "height">,
  rect: DesignSelectedElement["rect"],
) {
  const inset = (start: number, size: number) =>
    Math.max(0, Math.min(size - 1, Math.round(start + 8)));
  return { x: inset(rect.x, board.width), y: inset(rect.y, board.height) };
}

/** Each of a board's comments numbered in the order it was pinned, matching web. */
export function commentNumbers(comments: ReadonlyArray<DesignComment>): Map<string, number> {
  return new Map(
    [...comments]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((comment, index) => [comment.id, index + 1]),
  );
}
