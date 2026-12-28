import * as Schema from "effect/Schema";

import {
  isNonBlank,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const DESIGN_BOARD_HTML_MAX_CHARS = 262_144;
const DESIGN_BOARD_MAX_SIZE = 8_000;
const DESIGN_BOARD_TITLE_MAX_CHARS = 120;
export const DESIGN_BOARDS_PER_THREAD = 40;
const DESIGN_TEXT_MAX_CHARS = 10_000;
export const DESIGN_COMMENT_TEXT_MAX_CHARS = 2_000;
const DESIGN_CANVAS_EXTENT = 1_000_000;

export const DesignBoardId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9-]+$/),
).pipe(Schema.brand("DesignBoardId"));
export type DesignBoardId = typeof DesignBoardId.Type;

export const DesignStyleSetName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/),
);
export type DesignStyleSetName = typeof DesignStyleSetName.Type;

/** An element's position among the elements written in a board's source, in document order. */
export const DesignElementId = Schema.String.check(Schema.isPattern(/^\d{1,6}$/));
export type DesignElementId = typeof DesignElementId.Type;

export const DesignBoardTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(DESIGN_BOARD_TITLE_MAX_CHARS),
);
export const DesignBoardSize = PositiveInt.check(Schema.isLessThanOrEqualTo(DESIGN_BOARD_MAX_SIZE));
export const DesignCanvasCoordinate = Schema.Int.check(
  Schema.isBetween({ minimum: -DESIGN_CANVAS_EXTENT, maximum: DESIGN_CANVAS_EXTENT }),
);

/** A board's place on its thread's canvas. Its HTML is served over HTTP, never sent in events. */
export const DesignBoard = Schema.Struct({
  id: DesignBoardId,
  threadId: ThreadId,
  title: DesignBoardTitle,
  styleSet: Schema.optional(DesignStyleSetName),
  x: DesignCanvasCoordinate,
  y: DesignCanvasCoordinate,
  width: DesignBoardSize,
  height: DesignBoardSize,
  /** Bumped by every change to the board's HTML, by the agent or the user. */
  revision: PositiveInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type DesignBoard = typeof DesignBoard.Type;

export const DesignBoardsAtInput = Schema.Struct({
  threadId: ThreadId,
  at: Schema.DateTimeUtcFromString,
});
export type DesignBoardsAtInput = typeof DesignBoardsAtInput.Type;

export const DesignBoardSnapshot = Schema.Struct({
  ...DesignBoard.fields,
  snapshotId: PositiveInt,
  historyTrimmed: Schema.optional(Schema.Literal(true)),
});
export type DesignBoardSnapshot = typeof DesignBoardSnapshot.Type;

const styleSetContent = {
  name: DesignStyleSetName,
  css: Schema.String.check(Schema.isMaxLength(DESIGN_BOARD_HTML_MAX_CHARS)),
  svg: Schema.String.check(Schema.isMaxLength(DESIGN_BOARD_HTML_MAX_CHARS)),
};

export const DesignStyleSet = Schema.Struct({
  ...styleSetContent,
  revision: PositiveInt,
  updatedAt: IsoDateTime,
  boardIds: Schema.Array(DesignBoardId),
});
export type DesignStyleSet = typeof DesignStyleSet.Type;

export const DesignSaveStyleSetInput = Schema.Struct({
  threadId: ThreadId,
  ...styleSetContent,
  baseRevision: Schema.optional(PositiveInt),
});
export type DesignSaveStyleSetInput = typeof DesignSaveStyleSetInput.Type;

export const DesignListStyleSetsResult = Schema.Struct({
  sets: Schema.Array(DesignStyleSet),
  codeSync: Schema.optional(Schema.Boolean),
});
export type DesignListStyleSetsResult = typeof DesignListStyleSetsResult.Type;

export const DesignSaveStyleSetResult = Schema.Struct({
  set: DesignStyleSet,
  boards: Schema.Array(DesignBoard),
  /** The thread's code sync setting when the set was saved; absent from older servers. */
  codeSync: Schema.optional(Schema.Boolean),
});
export type DesignSaveStyleSetResult = typeof DesignSaveStyleSetResult.Type;

export const DesignSetCodeSyncInput = Schema.Struct({
  threadId: ThreadId,
  enabled: Schema.Boolean,
});
export type DesignSetCodeSyncInput = typeof DesignSetCodeSyncInput.Type;

export const DesignSetCodeSyncResult = Schema.Struct({
  enabled: Schema.Boolean,
});
export type DesignSetCodeSyncResult = typeof DesignSetCodeSyncResult.Type;

export const DesignThreadInput = Schema.Struct({ threadId: ThreadId });
export type DesignThreadInput = typeof DesignThreadInput.Type;

/** A thread's boards: all of them on subscribe, then each change. */
export const DesignThreadEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), boards: Schema.Array(DesignBoard) }),
  Schema.Struct({ type: Schema.Literal("upsert"), board: DesignBoard }),
  Schema.Struct({ type: Schema.Literal("remove"), boardId: DesignBoardId }),
]);
export type DesignThreadEvent = typeof DesignThreadEvent.Type;

export const applyDesignThreadEvent = (
  boards: ReadonlyArray<DesignBoard>,
  event: DesignThreadEvent,
): ReadonlyArray<DesignBoard> => {
  if (event.type === "snapshot") return event.boards;
  if (event.type === "remove") return boards.filter((board) => board.id !== event.boardId);
  const index = boards.findIndex((board) => board.id === event.board.id);
  if (index === -1) return [...boards, event.board];
  return boards.map((board, at) => (at === index ? event.board : board));
};

const boardTarget = { threadId: ThreadId, boardId: DesignBoardId } as const;

export const DesignListRevisionsInput = Schema.Struct(boardTarget);
export type DesignListRevisionsInput = typeof DesignListRevisionsInput.Type;

export const DesignRevisionOrigin = Schema.Struct({
  author: Schema.Literals(["user", "agent"]),
  turn: Schema.optional(PositiveInt),
  action: Schema.Literals(["write", "edit", "text", "style", "shared", "restore"]),
  restoredFrom: Schema.optional(PositiveInt),
});
export type DesignRevisionOrigin = typeof DesignRevisionOrigin.Type;

export const DesignBoardRevision = Schema.Struct({
  ...DesignBoardSnapshot.fields,
  origin: Schema.NullOr(DesignRevisionOrigin),
  sharedStylesChanged: Schema.optional(Schema.Literal(true)),
});
export type DesignBoardRevision = typeof DesignBoardRevision.Type;

export const DesignRestoreRevisionInput = Schema.Struct({
  ...boardTarget,
  snapshotId: PositiveInt,
  baseRevision: PositiveInt,
});
export type DesignRestoreRevisionInput = typeof DesignRestoreRevisionInput.Type;

export const DesignCommentId = Schema.String.check(Schema.isUUID());
export type DesignCommentId = typeof DesignCommentId.Type;

const DesignCommentStatus = Schema.Literals(["open", "resolved"]);
export const DesignAddCommentInput = Schema.Struct({
  ...boardTarget,
  elementId: Schema.NullOr(DesignElementId),
  /** Position on the board in CSS pixels. */
  anchor: Schema.Struct({ x: NonNegativeInt, y: NonNegativeInt }),
  elementTag: Schema.NullOr(Schema.String.check(Schema.isLowercased(), Schema.isMaxLength(32))),
  elementText: Schema.String.check(Schema.isMaxLength(200)),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(DESIGN_COMMENT_TEXT_MAX_CHARS)),
});
export type DesignAddCommentInput = typeof DesignAddCommentInput.Type;

export const DesignComment = Schema.Struct({
  id: DesignCommentId,
  ...DesignAddCommentInput.fields,
  status: DesignCommentStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
  resolvedBy: Schema.NullOr(Schema.Literals(["user", "agent"])),
});
export type DesignComment = typeof DesignComment.Type;

export const DesignListCommentsResult = Schema.Struct({ comments: Schema.Array(DesignComment) });
export type DesignListCommentsResult = typeof DesignListCommentsResult.Type;

const commentTarget = { threadId: ThreadId, commentId: DesignCommentId };
export const DesignSetCommentStatusInput = Schema.Struct({
  ...commentTarget,
  status: DesignCommentStatus,
});
export type DesignSetCommentStatusInput = typeof DesignSetCommentStatusInput.Type;

export const DesignRemoveCommentInput = Schema.Struct(commentTarget);
export type DesignRemoveCommentInput = typeof DesignRemoveCommentInput.Type;

export const DesignEditTextInput = Schema.Struct({
  ...boardTarget,
  /** The revision the user edited; a board changed since then refuses the edit. */
  revision: PositiveInt,
  elementId: DesignElementId,
  text: Schema.String.check(Schema.isMaxLength(DESIGN_TEXT_MAX_CHARS)),
});
export type DesignEditTextInput = typeof DesignEditTextInput.Type;

export const DESIGN_STYLE_PROPERTIES = [
  "font-weight",
  "font-style",
  "text-decoration-line",
  "text-align",
  "font-size",
  "color",
  "background-color",
] as const;
export const DesignStyleProperty = Schema.Literals(DESIGN_STYLE_PROPERTIES);
export type DesignStyleProperty = typeof DesignStyleProperty.Type;

export const DesignStyleValue = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[\w\s#(),.%+-]*$/),
  isNonBlank,
);
export type DesignStyleValue = typeof DesignStyleValue.Type;

export const DesignStyleChange = Schema.Struct({
  property: DesignStyleProperty,
  value: Schema.NullOr(DesignStyleValue),
});
export type DesignStyleChange = typeof DesignStyleChange.Type;

const DesignStyleChanges = Schema.Array(DesignStyleChange).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(DESIGN_STYLE_PROPERTIES.length),
);

export const DesignEditStyleInput = Schema.Struct({
  ...boardTarget,
  revision: PositiveInt,
  elementId: DesignElementId,
  changes: DesignStyleChanges,
});
export type DesignEditStyleInput = typeof DesignEditStyleInput.Type;

export const DesignMoveBoardInput = Schema.Struct({
  ...boardTarget,
  x: DesignCanvasCoordinate,
  y: DesignCanvasCoordinate,
});
export type DesignMoveBoardInput = typeof DesignMoveBoardInput.Type;

export const DesignRemoveBoardInput = Schema.Struct(boardTarget);
export type DesignRemoveBoardInput = typeof DesignRemoveBoardInput.Type;

export const DesignRemoveBoardsInput = Schema.Struct({
  threadId: ThreadId,
  boardIds: Schema.Array(DesignBoardId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(DESIGN_BOARDS_PER_THREAD),
  ),
});
export type DesignRemoveBoardsInput = typeof DesignRemoveBoardsInput.Type;

export const DesignRemoveBoardsResult = Schema.Struct({
  removedBoardIds: Schema.Array(DesignBoardId),
  remainingCount: NonNegativeInt,
});
export type DesignRemoveBoardsResult = typeof DesignRemoveBoardsResult.Type;

export class DesignError extends Schema.TaggedError<DesignError>()("DesignError", {
  problem: Schema.String,
  reason: Schema.optional(Schema.Literal("snapshot-unavailable")),
}) {
  override get message(): string {
    return this.problem;
  }
}

/**
 * Messages between a served board and the canvas that frames it. The board's only script is the
 * server's bridge, so a message from the frame comes from it; the canvas still checks each one.
 */
export const DESIGN_BRIDGE_TAG = "k2-design";

const FiniteNumber = Schema.Number.check(Schema.isFinite());
const bridgeBase = { [DESIGN_BRIDGE_TAG]: Schema.Literal(1), revision: PositiveInt } as const;

const ComputedStyleValue = Schema.String.check(Schema.isMaxLength(64));
export const DesignElementStyle = Schema.Struct({
  fontWeight: ComputedStyleValue,
  fontStyle: ComputedStyleValue,
  textDecorationLine: ComputedStyleValue,
  textAlign: ComputedStyleValue,
  fontSize: ComputedStyleValue,
  color: ComputedStyleValue,
  backgroundColor: ComputedStyleValue,
});
export type DesignElementStyle = typeof DesignElementStyle.Type;

export const DesignSelectedElement = Schema.Struct({
  id: DesignElementId,
  tagName: Schema.String.check(Schema.isMaxLength(64)),
  /** Page text: shown to the user and quoted to the agent, never acted on. */
  text: Schema.String.check(Schema.isMaxLength(500)),
  html: Schema.String.check(Schema.isMaxLength(4_000)),
  editable: Schema.Boolean,
  style: Schema.optional(DesignElementStyle),
  rect: Schema.Struct({
    x: FiniteNumber,
    y: FiniteNumber,
    width: FiniteNumber,
    height: FiniteNumber,
  }),
});
export type DesignSelectedElement = typeof DesignSelectedElement.Type;

/** What a board's bridge tells the canvas. */
export const DesignBridgeMessage = Schema.Union([
  Schema.Struct({ ...bridgeBase, type: Schema.Literal("ready") }),
  Schema.Struct({
    ...bridgeBase,
    type: Schema.Literal("size"),
    width: NonNegativeInt,
    height: NonNegativeInt,
    viewportWidth: NonNegativeInt,
  }),
  Schema.Struct({
    ...bridgeBase,
    type: Schema.Literal("select"),
    element: Schema.NullOr(DesignSelectedElement),
    editing: Schema.Boolean,
  }),
  /** A Shift-click, which selects the whole board instead of an element. */
  Schema.Struct({ ...bridgeBase, type: Schema.Literal("pick") }),
  Schema.Struct({
    ...bridgeBase,
    type: Schema.Literal("edit"),
    elementId: DesignElementId,
    text: Schema.String.check(Schema.isMaxLength(DESIGN_TEXT_MAX_CHARS)),
  }),
  Schema.Struct({
    ...bridgeBase,
    type: Schema.Literal("style"),
    elementId: DesignElementId,
    changes: DesignStyleChanges,
  }),
  Schema.Struct({
    ...bridgeBase,
    type: Schema.Literal("wheel"),
    deltaX: FiniteNumber,
    deltaY: FiniteNumber,
    deltaMode: Schema.Int,
    zoom: Schema.Boolean,
    clientX: FiniteNumber,
    clientY: FiniteNumber,
  }),
]);
export type DesignBridgeMessage = typeof DesignBridgeMessage.Type;
