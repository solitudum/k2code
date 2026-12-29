import type { DesignBoard, DesignError } from "@t3tools/contracts/design";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";

import * as DesignService from "../../../design/DesignService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import type { Caller } from "../../threadAccess.ts";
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

const agentAuthor = Effect.fn("Design.agentAuthor")(function* ({ caller, threads }: Caller) {
  const runId = caller?.activeRunId;
  const turn =
    caller && runId
      ? yield* threads.getThreadRecords(caller.id, ["runs"], { runIds: [runId] }).pipe(
          Effect.map(({ runs }) => runs[0]?.ordinal),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  return { author: "agent" as const, turn };
});

export const layer = McpToolAccess.toLayer(DesignToolkit, {
  design_write: McpToolAccess.actsAsCaller((input, context) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_write");
      const design = yield* DesignService.DesignService;
      const board = yield* design
        .write({ ...input, threadId, turn: (yield* agentAuthor(context)).turn })
        .pipe(Effect.mapError(refused));
      return { board: summary(board) };
    }),
  ),
  design_edit: McpToolAccess.actsAsCaller((input, context) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_edit");
      const design = yield* DesignService.DesignService;
      const { boardId, baseRevision, restoreSnapshotId, edits } = input;
      if (restoreSnapshotId !== undefined) {
        if (edits || input.resolveComments) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Restore without edits or resolveComments.",
          });
        }
        const revisions = yield* design
          .listRevisions({ threadId, boardId })
          .pipe(Effect.mapError(refused));
        const source = revisions.find((row) => row.snapshotId === restoreSnapshotId);
        if (!source || source.revision >= baseRevision || revisions[0]?.revision !== baseRevision) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Read the board's history again before restoring an older revision.",
          });
        }
        const target = { threadId, boardId, baseRevision, snapshotId: restoreSnapshotId };
        // Provider adapters match pending approvals by the full question, even for concurrent retries.
        const requestId = yield* randomUuidV4;
        const approval = yield* McpClientInput.askApproval({
          key: "design-restore",
          state: `design-restore:${threadId}:${boardId}:${baseRevision}:${restoreSnapshotId}`,
          message: `Restore revision ${source.revision} (snapshot ${restoreSnapshotId}) of board "${boardId}" as a new revision? Revision ${baseRevision} will stay in history. The board will use current shared styles. Request ${requestId}.`,
        });
        if (approval !== "accepted") {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              approval === "unavailable"
                ? "This client cannot confirm restores. Restore from the design canvas."
                : "Restore not approved.",
          });
        }
        const board = yield* design
          .restoreRevision(target, yield* agentAuthor(context))
          .pipe(Effect.mapError(refused));
        return { board: summary(board) };
      }
      if (!edits)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide edits or restoreSnapshotId.",
        });
      const board = yield* design
        .edit({ ...input, edits, threadId, turn: (yield* agentAuthor(context)).turn })
        .pipe(Effect.mapError(refused));
      return { board: summary(board) };
    }),
  ),
  design_remove: McpToolAccess.actsAsCaller(({ boardIds }) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_remove");
      const design = yield* DesignService.DesignService;
      return yield* design.removeBoards({ threadId, boardIds }).pipe(Effect.mapError(refused));
    }),
  ),
  design_shared: McpToolAccess.actsAsCaller((input, context) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_shared");
      const design = yield* DesignService.DesignService;
      const { set, boards } = yield* design
        .saveStyleSet({ ...input, threadId, svg: input.svg ?? "" }, yield* agentAuthor(context))
        .pipe(Effect.mapError(refused));
      return { set: DesignService.styleSetSummary(set), boards: boards.map(summary) };
    }),
  ),
  design_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const threadId = yield* callerThread("design_read");
      const design = yield* DesignService.DesignService;
      if (input.history) {
        if (!input.boardId || input.styleSet)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Request history with a boardId only.",
          });
        const revisions = yield* design
          .listRevisions({ threadId, boardId: input.boardId })
          .pipe(Effect.mapError(refused));
        return {
          revisions: revisions.map(({ snapshotId, revision, title, updatedAt, origin }) => ({
            snapshotId,
            revision,
            title,
            updatedAt,
            origin,
          })),
        };
      }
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
