import {
  type DesignBoard,
  type DesignBoardId,
  DesignError,
  DesignBoard as DesignBoardSchema,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

interface BoardRow {
  readonly thread_id: string;
  readonly board_id: string;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SourceRow extends BoardRow {
  readonly html: string;
}

const decodeBoard = Schema.decodeUnknownEffect(DesignBoardSchema);

const storeError = (problem: string) => (cause: unknown) =>
  new DesignError({
    problem: `${problem}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const boardOf = (row: BoardRow) =>
  decodeBoard({
    id: row.board_id,
    threadId: row.thread_id,
    title: row.title,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storeError("Could not read a design board")));

export interface StoredBoard {
  readonly board: DesignBoard;
  readonly html: string;
}

export class DesignStore extends Context.Service<
  DesignStore,
  {
    /** Oldest first, without their HTML. */
    readonly listThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<DesignBoard>, DesignError>;
    readonly get: (
      threadId: ThreadId,
      boardId: DesignBoardId,
    ) => Effect.Effect<StoredBoard | null, DesignError>;
    readonly put: (stored: StoredBoard) => Effect.Effect<void, DesignError>;
    readonly remove: (
      threadId: ThreadId,
      boardId: DesignBoardId,
    ) => Effect.Effect<void, DesignError>;
    readonly removeThread: (threadId: ThreadId) => Effect.Effect<void, DesignError>;
  }
>()("t3/design/DesignStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Created here rather than as a numbered migration: this fork's migration ids would collide
  // with the ones upstream adds next, and the migrator skips ids by number.
  yield* sql`CREATE TABLE IF NOT EXISTS k2_design_boards (
    thread_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    title TEXT NOT NULL,
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    html TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, board_id)
  )`;

  return DesignStore.of({
    listThread: Effect.fn("DesignStore.listThread")(function* (threadId) {
      const rows = yield* sql<BoardRow>`SELECT thread_id, board_id, title, x, y, width, height,
          revision, created_at, updated_at
        FROM k2_design_boards WHERE thread_id = ${threadId}
        ORDER BY created_at, board_id`.pipe(
        Effect.mapError(storeError("Could not read the thread's design boards")),
      );
      return yield* Effect.forEach(rows, boardOf);
    }),
    get: Effect.fn("DesignStore.get")(function* (threadId, boardId) {
      const rows = yield* sql<SourceRow>`SELECT * FROM k2_design_boards
        WHERE thread_id = ${threadId} AND board_id = ${boardId}`.pipe(
        Effect.mapError(storeError("Could not read the design board")),
      );
      const row = rows[0];
      return row === undefined ? null : { board: yield* boardOf(row), html: row.html };
    }),
    put: Effect.fn("DesignStore.put")(function* ({ board, html }) {
      yield* sql`INSERT INTO k2_design_boards
          (thread_id, board_id, title, x, y, width, height, revision, html, created_at, updated_at)
        VALUES (${board.threadId}, ${board.id}, ${board.title}, ${board.x}, ${board.y},
          ${board.width}, ${board.height}, ${board.revision}, ${html}, ${board.createdAt},
          ${board.updatedAt})
        ON CONFLICT (thread_id, board_id) DO UPDATE SET
          title = excluded.title, x = excluded.x, y = excluded.y, width = excluded.width,
          height = excluded.height, revision = excluded.revision, html = excluded.html,
          updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storeError("Could not save the design board")),
      );
    }),
    remove: Effect.fn("DesignStore.remove")(function* (threadId, boardId) {
      yield* sql`DELETE FROM k2_design_boards
        WHERE thread_id = ${threadId} AND board_id = ${boardId}`.pipe(
        Effect.mapError(storeError("Could not delete the design board")),
      );
    }),
    removeThread: Effect.fn("DesignStore.removeThread")(function* (threadId) {
      yield* sql`DELETE FROM k2_design_boards WHERE thread_id = ${threadId}`.pipe(
        Effect.mapError(storeError("Could not delete the thread's design boards")),
      );
    }),
  });
});

export const layer = Layer.effect(DesignStore, make);
