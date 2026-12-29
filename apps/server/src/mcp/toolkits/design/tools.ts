import { PositiveInt } from "@t3tools/contracts/baseSchemas";
import {
  DESIGN_BOARD_HTML_MAX_CHARS,
  DesignBoardId,
  DesignBoardRevision,
  DesignBoardSize,
  DesignBoardTitle,
  DesignCanvasCoordinate,
  DesignComment,
  DesignCommentId,
  DesignRemoveBoardsInput,
  DesignRemoveBoardsResult,
  DesignStyleSetName,
} from "@t3tools/contracts/design";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as DesignService from "../../../design/DesignService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const Board = Schema.Struct({
  boardId: DesignBoardId,
  title: Schema.String,
  styleSet: Schema.optional(DesignStyleSetName),
  revision: Schema.Int,
  x: Schema.Int,
  y: Schema.Int,
  width: Schema.Int,
  height: Schema.Int,
});

const ResolveComments = Schema.optional(Schema.Array(DesignCommentId));

const BaseRevision = PositiveInt.annotate({
  description: "The board's revision you last wrote or read. A board changed since is refused.",
});

const Edits = Schema.Array(Schema.Struct({ oldText: Schema.String, newText: Schema.String })).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(50),
);
const SharedText = Schema.String.check(Schema.isMaxLength(DESIGN_BOARD_HTML_MAX_CHARS));

const StyleSetSummary = Schema.Struct({
  name: DesignStyleSetName,
  revision: PositiveInt,
  cssChars: Schema.Int,
  svgChars: Schema.Int,
  boardIds: Schema.Array(DesignBoardId),
});

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  DesignService.DesignService,
];

const DesignWriteTool = Tool.make("design_write", {
  description:
    "Draw a board on this thread's design canvas, a panel beside the chat where the user views boards, moves them, edits their text and comments on elements. Use it for design work the user will iterate on, such as screens, layouts and variations, or when asked to design something; for a one-off chart or diagram in your reply, use html_render. Static HTML and CSS only: scripts do not run, and images must be https or data URLs. A board is a fixed artboard of width × height CSS pixels; content past its height is cut off. Before drawing several boards, put the CSS and icons they share in design_shared once and pass its name as styleSet on each board. For a variant of a board, such as another theme, state or data set, pass copyOf and edits instead of html; the copy keeps its size and inherits its styleSet unless you specify another. Omit boardId to add a board, placed right of the others; pass boardId with baseRevision to replace one. Pass the ids of comments this change addresses in resolveComments.",
  parameters: Schema.Struct({
    boardId: Schema.optional(DesignBoardId),
    title: DesignBoardTitle,
    styleSet: Schema.optional(DesignStyleSetName),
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
    resolveComments: ResolveComments,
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
    "Edit board HTML in order: each oldText must occur once. Prefer edits to rewrites to keep user changes. Pass addressed comment ids in resolveComments. Or pass only boardId, baseRevision and restoreSnapshotId from design_read to request a restore with user approval.",
  parameters: Schema.Struct({
    boardId: DesignBoardId,
    baseRevision: BaseRevision,
    edits: Schema.optional(Edits),
    restoreSnapshotId: Schema.optional(PositiveInt),
    resolveComments: ResolveComments,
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

const DesignRemoveTool = Tool.make("design_remove", {
  description:
    "Permanently remove boards and their revisions, text edits and comments from this thread's canvas. Use only for boards the user asked to remove or clean up. Find IDs with design_read. To change a board, use design_write or design_edit.",
  parameters: DesignRemoveBoardsInput.mapFields(Struct.pick(["boardIds"])),
  success: DesignRemoveBoardsResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Remove design boards")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesignReadTool = Tool.make("design_read", {
  description:
    "List this thread's boards, open comments and style sets. Pass styleSet for CSS, SVG and revision, boardId for current HTML (users can edit it), or boardId and history:true for saved revisions newest first.",
  parameters: Schema.Struct({
    boardId: Schema.optional(DesignBoardId),
    styleSet: Schema.optional(DesignStyleSetName),
    history: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    revisions: Schema.optional(
      Schema.Array(
        DesignBoardRevision.mapFields(
          Struct.pick(["snapshotId", "revision", "title", "updatedAt", "origin"]),
        ),
      ),
    ),
    boards: Schema.optional(Schema.Array(Board)),
    sets: Schema.optional(Schema.Array(StyleSetSummary)),
    comments: Schema.optional(
      Schema.Array(
        DesignComment.mapFields(
          Struct.pick(["id", "boardId", "elementId", "elementTag", "elementText", "text"]),
        ),
      ),
    ),
    codeSyncNote: Schema.optional(Schema.String),
    revision: Schema.optional(PositiveInt),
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
    'Create a named set of CSS and SVG icons for related boards on this canvas, so boards stop repeating them: fonts, theme colors and variables, classes, image URLs, and <symbol> or <defs> icons used with <use href="#id"/>. Define light and dark themes here so a copy only changes <html data-theme="dark">. Pass the name as styleSet in design_write. To replace a set, pass its current revision as baseRevision. Only boards using that set reload at a new revision.',
  parameters: Schema.Struct({
    name: DesignStyleSetName,
    css: SharedText,
    svg: Schema.optional(SharedText),
    baseRevision: Schema.optional(PositiveInt),
  }),
  success: Schema.Struct({ set: StyleSetSummary, boards: Schema.Array(Board) }),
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
  DesignRemoveTool,
  DesignReadTool,
  DesignSharedTool,
);
