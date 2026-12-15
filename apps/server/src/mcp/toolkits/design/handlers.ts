import { type DesignBoard, type DesignError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as DesignService from "../../../design/DesignService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { DesignToolkit } from "./tools.ts";

const refused = (error: DesignError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.problem });

const summary = (board: DesignBoard) => ({
  boardId: board.id,
  title: board.title,
  styleSet: board.styleSet,
  revision: board.revision,
  x: board.x,
  y: board.y,
  width: board.width,
  height: board.height,
});

// Every tool works on the calling thread's own canvas; no input names another thread.
const callerThread = (operation: string) =>
  McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, operation)),
    Effect.map(({ thread }) => thread.threadId),
  );

export const layer = McpToolAccess.toLayer(DesignToolkit, {
  design_write: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_write");
      const design = yield* DesignService.DesignService;
      const board = yield* design.write({ ...input, threadId }).pipe(Effect.mapError(refused));
      return { board: summary(board) };
    }),
  ),
  design_edit: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_edit");
      const design = yield* DesignService.DesignService;
      const board = yield* design.edit({ ...input, threadId }).pipe(Effect.mapError(refused));
      return { board: summary(board) };
    }),
  ),
  design_shared: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_shared");
      const design = yield* DesignService.DesignService;
      const { set, boards } = yield* design
        .saveStyleSet({ ...input, threadId, svg: input.svg ?? "" })
        .pipe(Effect.mapError(refused));
      return { set: DesignService.styleSetSummary(set), boards: boards.map(summary) };
    }),
  ),
  design_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_read");
      const design = yield* DesignService.DesignService;
      if (input.styleSet !== undefined) {
        return yield* design.readStyleSet(threadId, input.styleSet).pipe(Effect.mapError(refused));
      }
      if (input.boardId === undefined) {
        const { boards, sets, comments, codeSyncNote } = yield* design
          .describeCanvas(threadId)
          .pipe(Effect.mapError(refused));
        return {
          boards: boards.map(summary),
          sets,
          comments,
          ...(codeSyncNote === undefined ? {} : { codeSyncNote }),
        };
      }
      const stored = yield* design.read(threadId, input.boardId).pipe(Effect.mapError(refused));
      const codeSync = yield* design.getCodeSync(threadId).pipe(Effect.mapError(refused));
      return {
        board: summary(stored.board),
        html: stored.html,
        ...(codeSync ? { codeSyncNote: DesignService.DESIGN_CODE_SYNC_NOTE } : {}),
      };
    }),
  ),
});
