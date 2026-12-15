import {
  DESIGN_BOARD_HTML_MAX_CHARS,
  DesignBoardId,
  DesignBoardSize,
  DesignBoardTitle,
  DesignCanvasCoordinate,
  OrchestratorMcpFailure,
  PositiveInt,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as DesignService from "../../../design/DesignService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Board = Schema.Struct({
  boardId: DesignBoardId,
  title: Schema.String,
  revision: Schema.Int,
  x: Schema.Int,
  y: Schema.Int,
  width: Schema.Int,
  height: Schema.Int,
});

const BaseRevision = PositiveInt.annotate({
  description: "The board's revision you last wrote or read. A board changed since is refused.",
});

const Edits = Schema.Array(Schema.Struct({ oldText: Schema.String, newText: Schema.String })).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(50),
);
const SharedText = Schema.String.check(Schema.isMaxLength(DESIGN_BOARD_HTML_MAX_CHARS));

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  DesignService.DesignService,
];

const DesignWriteTool = Tool.make("design_write", {
  description:
    "Draw a board on this thread's design canvas, a panel beside the chat where the user views boards, moves them, edits their text and comments on elements. Use it for design work the user will iterate on, such as screens, layouts and variations, or when asked to design something; for a one-off chart or diagram in your reply, use html_render. Static HTML and CSS only: scripts do not run, and images must be https or data URLs. A board is a fixed artboard of width × height CSS pixels; content past its height is cut off. Before drawing several boards, put the CSS and icons they share in design_shared once. For a variant of a board, such as another theme, state or data set, pass copyOf and edits instead of html; the copy keeps its size. Omit boardId to add a board, placed right of the others; pass boardId with baseRevision to replace one.",
  parameters: Schema.Struct({
    boardId: Schema.optional(DesignBoardId),
    title: DesignBoardTitle,
    html: Schema.optional(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(DESIGN_BOARD_HTML_MAX_CHARS)),
    ),
    copyOf: Schema.optional(DesignBoardId),
    edits: Schema.optional(Edits),
    width: Schema.optional(DesignBoardSize),
    height: Schema.optional(DesignBoardSize),
    x: Schema.optional(DesignCanvasCoordinate),
    y: Schema.optional(DesignCanvasCoordinate),
    baseRevision: Schema.optional(BaseRevision),
  }),
  success: Schema.Struct({ board: Board }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Draw design board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesignEditTool = Tool.make("design_edit", {
  description:
    "Change part of a design board: each oldText must appear exactly once in the board's current HTML and is replaced by newText, in order. Prefer this to rewriting a board, so the user's own edits elsewhere stay.",
  parameters: Schema.Struct({
    boardId: DesignBoardId,
    baseRevision: BaseRevision,
    edits: Edits,
  }),
  success: Schema.Struct({ board: Board }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Edit design board")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesignReadTool = Tool.make("design_read", {
  description:
    "List this thread's design boards and the size of their shared CSS and SVG, with boardId return that board's HTML, or with shared return the shared CSS and SVG. The user may have edited text or moved boards since you wrote them.",
  parameters: Schema.Struct({
    boardId: Schema.optional(DesignBoardId),
    shared: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    boards: Schema.optional(Schema.Array(Board)),
    shared: Schema.optional(Schema.Struct({ cssChars: Schema.Int, svgChars: Schema.Int })),
    css: Schema.optional(SharedText),
    svg: Schema.optional(SharedText),
    board: Schema.optional(Board),
    html: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read design canvas")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesignSharedTool = Tool.make("design_shared", {
  description:
    'Replace the CSS and SVG icons every board on this canvas shares, so boards stop repeating them: fonts, theme colors and variables, classes, image URLs, and <symbol> or <defs> icons used with <use href="#id"/>. Define light and dark themes here so a copy only changes <html data-theme="dark">. Every board reloads at a new revision.',
  parameters: Schema.Struct({ css: SharedText, svg: Schema.optional(SharedText) }),
  success: Schema.Struct({ boards: Schema.Array(Board) }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Update shared styles and icons")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DesignToolkit = Toolkit.make(
  DesignWriteTool,
  DesignEditTool,
  DesignReadTool,
  DesignSharedTool,
);
