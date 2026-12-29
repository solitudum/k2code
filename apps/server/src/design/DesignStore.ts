import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type DesignBoard,
  type DesignBoardId,
  type DesignBoardsAtInput,
  type DesignBoardRevision,
  type DesignListRevisionsInput,
  DesignRevisionOrigin,
  type DesignBoardSnapshot,
  DesignComment,
  type DesignCommentId,
  type DesignRemoveCommentInput,
  type DesignSetCommentStatusInput,
  DesignError,
  DesignBoard as DesignBoardSchema,
  type DesignStyleSet,
  type DesignStyleSetName,
} from "@t3tools/contracts/design";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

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
const originJson = Schema.NullOr(Schema.fromJsonString(DesignRevisionOrigin));
const decodeOrigin = Schema.decodeUnknownEffect(originJson);
const encodeOrigin = Schema.encodeEffect(originJson);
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

export interface BoardChange extends StoredBoard {
  readonly origin?: DesignRevisionOrigin;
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
    readonly boardsAt: (
      input: DesignBoardsAtInput,
    ) => Effect.Effect<ReadonlyArray<DesignBoardSnapshot>, DesignError>;
    readonly listRevisions: (
      input: DesignListRevisionsInput,
    ) => Effect.Effect<ReadonlyArray<DesignBoardRevision>, DesignError>;
    readonly getSnapshot: (
      threadId: ThreadId,
      boardId: DesignBoardId,
      snapshotId: number,
    ) => Effect.Effect<(StoredBoard & SharedDesign) | null, DesignError>;
    readonly get: (
      threadId: ThreadId,
      boardId: DesignBoardId,
    ) => Effect.Effect<StoredBoard | null, DesignError>;
    readonly getForServe: (
      threadId: ThreadId,
      boardId: DesignBoardId,
      snapshotId?: number,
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
      origin: DesignRevisionOrigin,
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
      stored: BoardChange,
      resolveComments?: ReadonlyArray<DesignCommentId>,
    ) => Effect.Effect<void, DesignError>;
    readonly removeBoards: (
      threadId: ThreadId,
      boardIds: ReadonlyArray<DesignBoardId>,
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
    revision_origin TEXT,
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
  if (!columns.some(({ name }) => name === "revision_origin")) {
    yield* sql`ALTER TABLE k2_design_boards ADD COLUMN revision_origin TEXT`;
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

  // A move keeps the live HTML revision. Snapshot ids distinguish layouts and must never
  // be reused by a later board with the same slug, even after the original is purged.
  const snapshotBoards = (where: Statement.Fragment) => sql`INSERT INTO k2_design_board_revisions
    (thread_id, board_id, title, style_set, style_revision, x, y, width, height, revision,
      source_revision, created_at, updated_at, origin)
    SELECT b.thread_id, b.board_id, b.title, b.style_set, s.revision, b.x, b.y, b.width, b.height,
      b.revision, (SELECT MAX(revision) FROM k2_design_board_sources
        WHERE thread_id = b.thread_id AND board_id = b.board_id), b.created_at, b.updated_at, b.revision_origin
    FROM k2_design_boards b LEFT JOIN k2_design_style_sets s
      ON s.thread_id = b.thread_id AND s.name = b.style_set
    WHERE ${where}`;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      const installed = yield* sql`SELECT 1 FROM sqlite_master
        WHERE type = 'table' AND name = 'k2_design_board_revisions'`;
      yield* sql`CREATE TABLE IF NOT EXISTS k2_design_style_revisions (
        thread_id TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
        css TEXT NOT NULL, svg TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, name, revision),
        FOREIGN KEY (thread_id, name) REFERENCES k2_design_style_sets(thread_id, name) ON DELETE CASCADE
      )`;
      yield* sql`CREATE TABLE IF NOT EXISTS k2_design_board_sources (
        thread_id TEXT NOT NULL, board_id TEXT NOT NULL, revision INTEGER NOT NULL, html TEXT NOT NULL,
        PRIMARY KEY (thread_id, board_id, revision),
        FOREIGN KEY (thread_id, board_id) REFERENCES k2_design_boards(thread_id, board_id) ON DELETE CASCADE
      )`;
      yield* sql`CREATE TABLE IF NOT EXISTS k2_design_board_revisions (
        snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
        thread_id TEXT NOT NULL, board_id TEXT NOT NULL, revision INTEGER NOT NULL,
        title TEXT NOT NULL, style_set TEXT, style_revision INTEGER, source_revision INTEGER NOT NULL,
        x INTEGER NOT NULL, y INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, origin TEXT
      )`;
      const historyColumns = yield* sql<{
        name: string;
      }>`PRAGMA table_info(k2_design_board_revisions)`;
      if (!historyColumns.some(({ name }) => name === "origin")) {
        yield* sql`ALTER TABLE k2_design_board_revisions ADD COLUMN origin TEXT`;
      }
      yield* sql`CREATE INDEX IF NOT EXISTS k2_design_board_time ON k2_design_board_revisions
        (thread_id, board_id, updated_at DESC, snapshot_id DESC)`;
      yield* sql`CREATE INDEX IF NOT EXISTS k2_design_board_snapshots ON k2_design_board_revisions
        (thread_id, board_id, snapshot_id)`;
      yield* sql`CREATE INDEX IF NOT EXISTS k2_design_board_styles ON k2_design_board_revisions
        (thread_id, style_set, style_revision)`;
      yield* sql`DROP TRIGGER IF EXISTS k2_design_board_history_limit`;
      yield* sql`CREATE TRIGGER k2_design_board_history_limit
        AFTER INSERT ON k2_design_board_revisions BEGIN
          INSERT INTO k2_design_style_revisions (thread_id, name, revision, css, svg, updated_at)
            SELECT thread_id, name, revision, css, svg, updated_at FROM k2_design_style_sets
            WHERE thread_id = NEW.thread_id AND name = NEW.style_set AND revision = NEW.style_revision
              AND NOT EXISTS (
                SELECT 1 FROM k2_design_style_revisions
                WHERE thread_id = NEW.thread_id AND name = NEW.style_set AND revision = NEW.style_revision
              );
          DELETE FROM k2_design_board_revisions WHERE snapshot_id IN (
            SELECT snapshot_id FROM k2_design_board_revisions
            WHERE thread_id = NEW.thread_id AND board_id = NEW.board_id
            ORDER BY snapshot_id DESC LIMIT -1 OFFSET 50
          );
        END`;
      yield* sql`DROP TRIGGER IF EXISTS k2_design_board_history_prune`;
      yield* sql`CREATE TRIGGER k2_design_board_history_prune
        AFTER DELETE ON k2_design_board_revisions BEGIN
          DELETE FROM k2_design_board_sources
            WHERE thread_id = OLD.thread_id AND board_id = OLD.board_id AND revision = OLD.source_revision
              AND NOT EXISTS (
                SELECT 1 FROM k2_design_board_revisions
                WHERE thread_id = OLD.thread_id AND board_id = OLD.board_id AND source_revision = OLD.source_revision
              );
          DELETE FROM k2_design_style_revisions
            WHERE thread_id = OLD.thread_id AND name = OLD.style_set AND revision = OLD.style_revision
              AND NOT EXISTS (
                SELECT 1 FROM k2_design_board_revisions
                WHERE thread_id = OLD.thread_id AND style_set = OLD.style_set AND style_revision = OLD.style_revision
              );
        END`;
      const snapshot = snapshotBoards(
        sql`b.thread_id = NEW.thread_id AND b.board_id = NEW.board_id`,
      );
      const saveSource = sql`INSERT INTO k2_design_board_sources (thread_id, board_id, revision, html)
        SELECT NEW.thread_id, NEW.board_id, NEW.revision, NEW.html`;
      yield* sql`DROP TRIGGER IF EXISTS k2_design_board_created`;
      yield* sql`CREATE TRIGGER k2_design_board_created AFTER INSERT ON k2_design_boards BEGIN
          ${saveSource};
          ${snapshot};
        END`;
      const changed = sql`CREATE TRIGGER k2_design_board_changed
        AFTER UPDATE OF title, style_set, x, y, width, height, html ON k2_design_boards
        WHEN OLD.revision != NEW.revision OR OLD.title IS NOT NEW.title OR OLD.style_set IS NOT NEW.style_set
          OR OLD.x != NEW.x OR OLD.y != NEW.y OR OLD.width != NEW.width OR OLD.height != NEW.height
          OR OLD.html != NEW.html
        BEGIN
          ${saveSource} WHERE OLD.html != NEW.html;
          ${snapshot};
        END`;
      const [trigger] = yield* sql<{ sql: string }>`SELECT sql FROM sqlite_master
        WHERE type = 'trigger' AND name = 'k2_design_board_changed'`;
      if (trigger?.sql !== changed.compile()[0]) {
        yield* sql`DROP TRIGGER IF EXISTS k2_design_board_changed`;
        yield* changed;
        // Older triggers skipped identical replacements, including after a downgrade.
        if (installed.length > 0) {
          yield* snapshotBoards(sql`NOT EXISTS (
            SELECT 1 FROM k2_design_board_revisions h WHERE h.thread_id = b.thread_id
              AND h.board_id = b.board_id AND h.revision = b.revision
          )`);
        }
      }
      if (installed.length === 0) {
        yield* sql`INSERT INTO k2_design_board_sources
          SELECT thread_id, board_id, revision, html FROM k2_design_boards`;
        yield* snapshotBoards(sql`1`);
      }
    }),
  );

  const getSnapshot: DesignStore["Service"]["getSnapshot"] = Effect.fn("DesignStore.getSnapshot")(
    function* (threadId, boardId, snapshotId) {
      const [snapshot] = yield* sql<SourceRow & SharedDesign>`SELECT h.*, src.html,
            coalesce(s.css, '') AS css, coalesce(s.svg, '') AS svg
          FROM k2_design_board_revisions h
          JOIN k2_design_board_sources src ON src.thread_id = h.thread_id
            AND src.board_id = h.board_id AND src.revision = h.source_revision
          LEFT JOIN k2_design_style_revisions s ON s.thread_id = h.thread_id
            AND s.name = h.style_set AND s.revision = h.style_revision
          WHERE h.thread_id = ${threadId} AND h.board_id = ${boardId} AND h.snapshot_id = ${snapshotId}`.pipe(
        Effect.mapError(storeError("Could not load the historical design board")),
      );
      if (!snapshot) return null;
      const { html, css, svg } = snapshot;
      return { board: yield* boardOf(snapshot), html, css, svg };
    },
  );

  return DesignStore.of({
    getSnapshot,
    listRevisions: Effect.fn("DesignStore.listRevisions")(function* ({ threadId, boardId }) {
      // Moves create more snapshots of the same revision. Keep the time of the actual edit.
      const rows = yield* sql<
        BoardRow & { snapshot_id: number; style_revision: number | null; origin: string | null }
      >`SELECT *
        FROM k2_design_board_revisions WHERE snapshot_id IN (
          SELECT MIN(snapshot_id) FROM k2_design_board_revisions
          WHERE thread_id = ${threadId} AND board_id = ${boardId} GROUP BY revision
        ) ORDER BY revision DESC`.pipe(
        Effect.mapError(storeError("Could not list design revisions")),
      );
      return yield* Effect.forEach(rows, (row) =>
        Effect.gen(function* () {
          const board = yield* boardOf(row);
          const origin = yield* decodeOrigin(row.origin).pipe(
            Effect.mapError(storeError("Could not read the revision author")),
          );
          const sharedStylesChanged =
            row.style_set !== rows[0]?.style_set || row.style_revision !== rows[0]?.style_revision;
          return {
            ...board,
            snapshotId: row.snapshot_id,
            origin,
            ...(sharedStylesChanged ? { sharedStylesChanged: true as const } : {}),
          };
        }),
      );
    }),
    boardsAt: Effect.fn("DesignStore.boardsAt")(function* ({ threadId, at }) {
      const timestamp = DateTime.formatIso(at);
      const rows = yield* sql<BoardRow & { snapshot_id: number }>`SELECT h.*
        FROM k2_design_boards b JOIN k2_design_board_revisions h ON h.snapshot_id = coalesce(
          (SELECT snapshot_id FROM k2_design_board_revisions
           WHERE thread_id = b.thread_id AND board_id = b.board_id AND updated_at <= ${timestamp}
           ORDER BY updated_at DESC, snapshot_id DESC LIMIT 1),
          (SELECT min(snapshot_id) FROM k2_design_board_revisions
           WHERE thread_id = b.thread_id AND board_id = b.board_id)
        )
        WHERE b.thread_id = ${threadId} AND b.created_at <= ${timestamp}
        ORDER BY h.created_at, h.board_id`.pipe(
        Effect.mapError(storeError("Could not read design history")),
      );
      return yield* Effect.forEach(rows, (row) =>
        boardOf(row).pipe(
          Effect.map((board) => ({
            ...board,
            snapshotId: row.snapshot_id,
            ...(row.updated_at > timestamp ? { historyTrimmed: true as const } : {}),
          })),
        ),
      );
    }),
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
    getForServe: Effect.fn("DesignStore.getForServe")(function* (threadId, boardId, snapshotId) {
      if (snapshotId !== undefined) {
        const snapshot = yield* getSnapshot(threadId, boardId, snapshotId);
        if (!snapshot) return null;
        const { html, css, svg, board } = snapshot;
        return { html, css, svg, revision: board.revision };
      }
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
    saveStyleSet: Effect.fn("DesignStore.saveStyleSet")(function* (threadId, set, origin) {
      const { name, css, svg, revision, updatedAt } = set;
      const attribution = yield* encodeOrigin(origin).pipe(
        Effect.mapError(storeError("Could not save the revision author")),
      );
      const rows = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`INSERT INTO k2_design_style_sets (thread_id, name, css, svg, revision, updated_at)
            VALUES (${threadId}, ${name}, ${css}, ${svg}, ${revision}, ${updatedAt})
            ON CONFLICT (thread_id, name) DO UPDATE SET
              css = excluded.css, svg = excluded.svg, revision = excluded.revision, updated_at = excluded.updated_at`;
            const changed = yield* sql<BoardRow>`UPDATE k2_design_boards
            SET revision = revision + 1, updated_at = ${updatedAt}, revision_origin = ${attribution}
            WHERE thread_id = ${threadId} AND style_set = ${name}
            RETURNING thread_id, board_id, title, style_set, x, y, width, height, revision, created_at, updated_at`;
            yield* snapshotBoards(sql`b.thread_id = ${threadId} AND b.style_set = ${name}`);
            return changed;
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
    put: Effect.fn("DesignStore.put")(function* ({ board, html, origin }, resolveComments) {
      const attribution = yield* encodeOrigin(origin ?? null).pipe(
        Effect.mapError(storeError("Could not save the revision author")),
      );
      const save = sql`INSERT INTO k2_design_boards
          (thread_id, board_id, title, style_set, x, y, width, height, revision, html, created_at, updated_at, revision_origin)
        VALUES (${board.threadId}, ${board.id}, ${board.title}, ${board.styleSet ?? null}, ${board.x}, ${board.y},
          ${board.width}, ${board.height}, ${board.revision}, ${html}, ${board.createdAt},
          ${board.updatedAt}, ${attribution})
        ON CONFLICT (thread_id, board_id) DO UPDATE SET
          title = excluded.title, style_set = excluded.style_set, x = excluded.x, y = excluded.y, width = excluded.width,
          height = excluded.height, revision = excluded.revision, html = excluded.html,
          revision_origin = coalesce(excluded.revision_origin, k2_design_boards.revision_origin),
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
            SqlError: (cause) => Effect.fail(storeError("Could not save the design board")(cause)),
          }),
        );
    }),
    removeBoards: Effect.fn("DesignStore.removeBoards")(function* (threadId, boardIds) {
      const target = sql`thread_id = ${threadId} AND ${sql.in("board_id", boardIds)}`;
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM k2_design_board_revisions WHERE ${target}`;
            yield* sql`DELETE FROM k2_design_boards WHERE ${target}`;
          }),
        )
        .pipe(Effect.mapError(storeError("Could not delete the design board")));
    }),
    removeThread: Effect.fn("DesignStore.removeThread")(function* (threadId) {
      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`DELETE FROM k2_design_board_revisions WHERE thread_id = ${threadId}`;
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
