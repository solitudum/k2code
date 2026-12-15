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
      const boards = yield* design.setShared({ ...input, threadId }).pipe(Effect.mapError(refused));
      return { boards: boards.map(summary) };
    }),
  ),
  design_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_read");
      const design = yield* DesignService.DesignService;
      if (input.shared) {
        return yield* design.readShared(threadId).pipe(Effect.mapError(refused));
      }
      if (input.boardId === undefined) {
        const { boards, shared } = yield* design
          .describeCanvas(threadId)
          .pipe(Effect.mapError(refused));
        return { boards: boards.map(summary), shared };
      }
      const stored = yield* design.read(threadId, input.boardId).pipe(Effect.mapError(refused));
      return { board: summary(stored.board), html: stored.html };
    }),
  ),
});
