import {
  type DesignBoard,
  type DesignBoardId,
  DesignComment,
  type DesignCommentId,
  type DesignRemoveCommentInput,
  type DesignSetCommentStatusInput,
  DesignError,
  DesignBoard as DesignBoardSchema,
  type DesignStyleSet,
  type DesignStyleSetName,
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
  readonly style_set: string | null;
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

interface CommentRow {
  readonly id: string;
  readonly thread_id: string;
  readonly board_id: string;
  readonly element_id: string | null;
  readonly anchor_x: number;
  readonly anchor_y: number;
  readonly element_tag: string | null;
  readonly element_text: string;
  readonly text: string;
  readonly status: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly resolved_at: string | null;
  readonly resolved_by: string | null;
}

export type OpenComment = Pick<
  DesignComment,
  "id" | "boardId" | "elementId" | "elementTag" | "elementText" | "text"
>;

const decodeComment = Schema.decodeUnknownEffect(DesignComment);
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
    ...(row.style_set === null ? {} : { styleSet: row.style_set }),
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }).pipe(Effect.mapError(storeError("Could not read a design board")));

const commentOf = (row: CommentRow) =>
  decodeComment({
    id: row.id,
    threadId: row.thread_id,
    boardId: row.board_id,
    elementId: row.element_id,
    anchor: { x: row.anchor_x, y: row.anchor_y },
    elementTag: row.element_tag,
    elementText: row.element_text,
    text: row.text,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
    resolvedBy: row.resolved_by,
  }).pipe(Effect.mapError(storeError("Could not read a design comment")));

export interface StoredBoard {
  readonly board: DesignBoard;
  readonly html: string;
}

export interface SharedDesign {
  readonly css: string;
  readonly svg: string;
}

type StoredStyleSet = Omit<DesignStyleSet, "boardIds">;

interface RenderSource extends SharedDesign {
  readonly html: string;
  readonly revision: number;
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
    readonly getForServe: (
      threadId: ThreadId,
      boardId: DesignBoardId,
    ) => Effect.Effect<RenderSource | null, DesignError>;
    readonly listStyleSets: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<StoredStyleSet>, DesignError>;
    readonly getStyleSet: (
      threadId: ThreadId,
      name: DesignStyleSetName,
    ) => Effect.Effect<StoredStyleSet | null, DesignError>;
    readonly styleSetRevision: (
      threadId: ThreadId,
      name: DesignStyleSetName,
    ) => Effect.Effect<number | undefined, DesignError>;
    readonly saveStyleSet: (
      threadId: ThreadId,
      set: StoredStyleSet,
    ) => Effect.Effect<ReadonlyArray<DesignBoard>, DesignError>;
    readonly getCodeSync: (threadId: ThreadId) => Effect.Effect<boolean, DesignError>;
    readonly setCodeSync: (
      threadId: ThreadId,
      enabled: boolean,
      updatedAt: string,
    ) => Effect.Effect<boolean, DesignError>;
    readonly listComments: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<DesignComment>, DesignError>;
    readonly listOpenComments: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<OpenComment>, DesignError>;
    readonly commentCount: (
      threadId: ThreadId,
      boardId: DesignBoardId,
    ) => Effect.Effect<number | undefined, DesignError>;
    readonly addComment: (comment: DesignComment) => Effect.Effect<void, DesignError>;
    readonly setCommentStatus: (
      input: DesignSetCommentStatusInput,
      updatedAt: string,
    ) => Effect.Effect<DesignComment, DesignError>;
    readonly removeComment: (input: DesignRemoveCommentInput) => Effect.Effect<void, DesignError>;
    readonly put: (
      stored: StoredBoard,
      resolveComments?: ReadonlyArray<DesignCommentId>,
    ) => Effect.Effect<void, DesignError>;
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
    style_set TEXT,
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
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(k2_design_boards)`;
  if (!columns.some(({ name }) => name === "style_set")) {
    yield* sql`ALTER TABLE k2_design_boards ADD COLUMN style_set TEXT`;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS k2_design_style_sets (
    thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    css TEXT NOT NULL,
    svg TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, name)
  )`;

  yield* sql`CREATE TABLE IF NOT EXISTS k2_design_settings (
    thread_id TEXT PRIMARY KEY,
    code_sync INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`;

  yield* sql`CREATE TABLE IF NOT EXISTS k2_design_comments (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    board_id TEXT NOT NULL,
    element_id TEXT,
    anchor_x INTEGER NOT NULL,
    anchor_y INTEGER NOT NULL,
    element_tag TEXT,
    element_text TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT,
    FOREIGN KEY (thread_id, board_id) REFERENCES k2_design_boards(thread_id, board_id) ON DELETE CASCADE
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_design_comments_board
    ON k2_design_comments(thread_id, board_id)`;

  return DesignStore.of({
    listThread: Effect.fn("DesignStore.listThread")(function* (threadId) {
      const rows =
        yield* sql<BoardRow>`SELECT thread_id, board_id, title, style_set, x, y, width, height,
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
    getForServe: Effect.fn("DesignStore.getForServe")(function* (threadId, boardId) {
      const [source] = yield* sql<RenderSource>`SELECT b.html, b.revision,
          coalesce(s.css, '') AS css, coalesce(s.svg, '') AS svg
        FROM k2_design_boards b LEFT JOIN k2_design_style_sets s
          ON s.thread_id = b.thread_id AND s.name = b.style_set
        WHERE b.thread_id = ${threadId} AND b.board_id = ${boardId}`.pipe(
        Effect.mapError(storeError("Could not load the design board")),
      );
      return source ?? null;
    }),
    listStyleSets: Effect.fn("DesignStore.listStyleSets")(function* (threadId) {
      return yield* sql<StoredStyleSet>`SELECT name, css, svg, revision, updated_at AS updatedAt
        FROM k2_design_style_sets WHERE thread_id = ${threadId} ORDER BY name`.pipe(
        Effect.mapError(storeError("Could not list the design style sets")),
      );
    }),
    getStyleSet: Effect.fn("DesignStore.getStyleSet")(function* (threadId, name) {
      const [set] =
        yield* sql<StoredStyleSet>`SELECT name, css, svg, revision, updated_at AS updatedAt
        FROM k2_design_style_sets WHERE thread_id = ${threadId} AND name = ${name}`.pipe(
          Effect.mapError(storeError("Could not read the shared styles and icons")),
        );
      return set ?? null;
    }),
    styleSetRevision: Effect.fn("DesignStore.styleSetRevision")(function* (threadId, name) {
      const [set] = yield* sql<{ revision: number }>`SELECT revision FROM k2_design_style_sets
        WHERE thread_id = ${threadId} AND name = ${name}`.pipe(
        Effect.mapError(storeError("Could not read the design style set revision")),
      );
      return set?.revision;
    }),
    saveStyleSet: Effect.fn("DesignStore.saveStyleSet")(function* (threadId, set) {
      const { name, css, svg, revision, updatedAt } = set;
      const rows = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO k2_design_style_sets (thread_id, name, css, svg, revision, updated_at)
            VALUES (${threadId}, ${name}, ${css}, ${svg}, ${revision}, ${updatedAt})
            ON CONFLICT (thread_id, name) DO UPDATE SET
              css = excluded.css, svg = excluded.svg, revision = excluded.revision, updated_at = excluded.updated_at`;
            return yield* sql<BoardRow>`UPDATE k2_design_boards
            SET revision = revision + 1, updated_at = ${updatedAt}
            WHERE thread_id = ${threadId} AND style_set = ${name}
            RETURNING thread_id, board_id, title, style_set, x, y, width, height, revision, created_at, updated_at`;
          }),
        )
        .pipe(Effect.mapError(storeError("Could not save the shared styles and icons")));
      return yield* Effect.forEach(rows, boardOf);
    }),
    getCodeSync: Effect.fn("DesignStore.getCodeSync")(function* (threadId) {
      const [row] = yield* sql<{ code_sync: number }>`SELECT code_sync FROM k2_design_settings
        WHERE thread_id = ${threadId}`.pipe(
        Effect.mapError(storeError("Could not read the design code-sync setting")),
      );
      return row?.code_sync === 1;
    }),
    setCodeSync: Effect.fn("DesignStore.setCodeSync")(function* (threadId, enabled, updatedAt) {
      yield* sql`INSERT INTO k2_design_settings (thread_id, code_sync, updated_at)
        VALUES (${threadId}, ${enabled ? 1 : 0}, ${updatedAt})
        ON CONFLICT (thread_id) DO UPDATE SET
          code_sync = excluded.code_sync, updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storeError("Could not save the design code-sync setting")),
      );
      return enabled;
    }),
    listComments: Effect.fn("DesignStore.listComments")(function* (threadId) {
      const rows = yield* sql<CommentRow>`SELECT * FROM k2_design_comments
        WHERE thread_id = ${threadId} ORDER BY created_at, rowid`.pipe(
        Effect.mapError(storeError("Could not list the design comments")),
      );
      return yield* Effect.forEach(rows, commentOf);
    }),
    listOpenComments: Effect.fn("DesignStore.listOpenComments")(function* (threadId) {
      return yield* sql<OpenComment>`SELECT id, board_id AS boardId, element_id AS elementId,
          element_tag AS elementTag, element_text AS elementText, text
        FROM k2_design_comments WHERE thread_id = ${threadId} AND status = 'open'
        ORDER BY created_at, rowid`.pipe(
        Effect.mapError(storeError("Could not list the open design comments")),
      );
    }),
    commentCount: Effect.fn("DesignStore.commentCount")(function* (threadId, boardId) {
      const [row] = yield* sql<{ count: number }>`SELECT count(c.id) AS count
        FROM k2_design_boards b LEFT JOIN k2_design_comments c USING (thread_id, board_id)
        WHERE b.thread_id = ${threadId} AND b.board_id = ${boardId}
        GROUP BY b.board_id`.pipe(
        Effect.mapError(storeError("Could not count the design comments")),
      );
      return row?.count;
    }),
    addComment: Effect.fn("DesignStore.addComment")(function* (comment) {
      yield* sql`INSERT INTO k2_design_comments
        (id, thread_id, board_id, element_id, anchor_x, anchor_y, element_tag, element_text,
          text, status, created_at, updated_at)
        VALUES (${comment.id}, ${comment.threadId}, ${comment.boardId}, ${comment.elementId},
          ${comment.anchor.x}, ${comment.anchor.y}, ${comment.elementTag}, ${comment.elementText},
          ${comment.text}, ${comment.status}, ${comment.createdAt}, ${comment.updatedAt})`.pipe(
        Effect.mapError(storeError("Could not add the design comment")),
      );
    }),
    setCommentStatus: Effect.fn("DesignStore.setCommentStatus")(function* (
      { threadId, commentId, status },
      updatedAt,
    ) {
      const resolved = status === "resolved";
      const [row] = yield* sql<CommentRow>`UPDATE k2_design_comments
        SET status = ${status}, updated_at = ${updatedAt},
          resolved_at = ${resolved ? updatedAt : null}, resolved_by = ${resolved ? "user" : null}
        WHERE thread_id = ${threadId} AND id = ${commentId} RETURNING *`.pipe(
        Effect.mapError(storeError("Could not update the design comment")),
      );
      if (!row)
        return yield* new DesignError({ problem: "This thread has no such design comment." });
      return yield* commentOf(row);
    }),
    removeComment: Effect.fn("DesignStore.removeComment")(function* ({ threadId, commentId }) {
      yield* sql`DELETE FROM k2_design_comments
        WHERE thread_id = ${threadId} AND id = ${commentId}`.pipe(
        Effect.mapError(storeError("Could not remove the design comment")),
      );
    }),
    put: Effect.fn("DesignStore.put")(function* ({ board, html }, resolveComments) {
      const save = sql`INSERT INTO k2_design_boards
          (thread_id, board_id, title, style_set, x, y, width, height, revision, html, created_at, updated_at)
        VALUES (${board.threadId}, ${board.id}, ${board.title}, ${board.styleSet ?? null}, ${board.x}, ${board.y},
          ${board.width}, ${board.height}, ${board.revision}, ${html}, ${board.createdAt},
          ${board.updatedAt})
        ON CONFLICT (thread_id, board_id) DO UPDATE SET
          title = excluded.title, style_set = excluded.style_set, x = excluded.x, y = excluded.y, width = excluded.width,
          height = excluded.height, revision = excluded.revision, html = excluded.html,
          updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storeError("Could not save the design board")),
      );
      if (!resolveComments?.length) {
        yield* save;
        return;
      }
      const ids = [...new Set(resolveComments)];
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* save;
            const resolved = yield* sql`UPDATE k2_design_comments
            SET status = 'resolved', updated_at = ${board.updatedAt},
              resolved_at = ${board.updatedAt}, resolved_by = 'agent'
            WHERE thread_id = ${board.threadId} AND board_id = ${board.id}
              AND ${sql.in("id", ids)} RETURNING id`;
            if (resolved.length !== ids.length) {
              return yield* new DesignError({
                problem:
                  "Each comment in resolveComments must belong to this board. No change was saved.",
              });
            }
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: (cause) =>
              Effect.fail(storeError("Could not save the board and resolve its comments")(cause)),
          }),
        );
    }),
    remove: Effect.fn("DesignStore.remove")(function* (threadId, boardId) {
      yield* sql`DELETE FROM k2_design_boards
        WHERE thread_id = ${threadId} AND board_id = ${boardId}`.pipe(
        Effect.mapError(storeError("Could not delete the design board")),
      );
    }),
    removeThread: Effect.fn("DesignStore.removeThread")(function* (threadId) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM k2_design_boards WHERE thread_id = ${threadId}`;
            yield* sql`DELETE FROM k2_design_style_sets WHERE thread_id = ${threadId}`;
            yield* sql`DELETE FROM k2_design_settings WHERE thread_id = ${threadId}`;
          }),
        )
        .pipe(Effect.mapError(storeError("Could not delete the thread's design canvas")));
    }),
  });
});

export const layer = Layer.effect(DesignStore, make);
