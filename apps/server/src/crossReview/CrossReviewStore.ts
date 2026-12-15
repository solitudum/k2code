import {
  CrossReviewError,
  CrossReviewLoop,
  CrossReviewLoopId,
  ThreadId,
  type ProjectId,
  type CrossReviewFalseAlarm,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export const reviewerThreadId = (loopId: string, index: number) =>
  ThreadId.make(`crossreview:${loopId}:reviewer:${index}`);

export function reviewerRef(threadId: ThreadId) {
  const match = /^crossreview:(.+):reviewer:(\d+)$/.exec(threadId);
  return match && { loopId: CrossReviewLoopId.make(match[1]!), index: Number(match[2]) };
}

const LoopJson = Schema.fromJsonString(CrossReviewLoop);
const encodeLoop = Schema.encodeEffect(LoopJson);
const decodeLoop = Schema.decodeUnknownEffect(LoopJson);

interface LoopRow {
  readonly loop_id: string;
  readonly payload_json: string;
}

const storeError = (problem: string) => (cause: unknown) =>
  new CrossReviewError({
    problem: `${problem}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

export class CrossReviewStore extends Context.Service<
  CrossReviewStore,
  {
    readonly put: (loop: CrossReviewLoop) => Effect.Effect<void, CrossReviewError>;
    readonly get: (
      loopId: CrossReviewLoopId,
    ) => Effect.Effect<CrossReviewLoop | null, CrossReviewError>;
    /** Oldest first. */
    readonly listThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<CrossReviewLoop>, CrossReviewError>;
    readonly recentProjectLoops: (
      projectId: ProjectId,
    ) => Effect.Effect<ReadonlyArray<CrossReviewLoop>, CrossReviewError>;
    readonly falseAlarms: (
      projectId: ProjectId,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<CrossReviewFalseAlarm>, CrossReviewError>;
    readonly markFalseAlarm: (
      alarm: CrossReviewFalseAlarm,
      detail: string,
    ) => Effect.Effect<void, CrossReviewError>;
    readonly removeFalseAlarm: (
      loopId: CrossReviewLoopId,
      findingId: string,
    ) => Effect.Effect<void, CrossReviewError>;
    readonly listActive: () => Effect.Effect<ReadonlyArray<CrossReviewLoop>, CrossReviewError>;
  }
>()("t3/crossReview/CrossReviewStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Created here rather than as a numbered migration: this fork's migration ids would collide
  // with the ones upstream adds next, and the migrator skips ids by number.
  yield* sql`CREATE TABLE IF NOT EXISTS k2_cross_review_loops (
    loop_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    phase TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_cross_review_loops_thread
    ON k2_cross_review_loops (thread_id, created_at)`;

  yield* sql`CREATE INDEX IF NOT EXISTS k2_cross_review_loops_project
    ON k2_cross_review_loops (json_extract(payload_json, '$.projectId'), created_at, loop_id)
    WHERE json_valid(payload_json)`;
  yield* sql`CREATE TABLE IF NOT EXISTS k2_cross_review_false_alarms (
    project_id TEXT NOT NULL,
    loop_id TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    file TEXT,
    line INTEGER,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (loop_id, finding_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_cross_review_alarms_project
    ON k2_cross_review_false_alarms (project_id, created_at)`;

  // A row this build cannot read is left alone and skipped, never rewritten.
  const decodeRows = (rows: ReadonlyArray<LoopRow>) =>
    Effect.forEach(rows, (row) =>
      decodeLoop(row.payload_json).pipe(
        Effect.map((loop): ReadonlyArray<CrossReviewLoop> => [loop]),
        Effect.catch((cause) =>
          Effect.logWarning("Skipped a cross-review loop this build cannot read", {
            loopId: row.loop_id,
            cause: String(cause),
          }).pipe(Effect.as([])),
        ),
      ),
    ).pipe(Effect.map((loops) => loops.flat()));

  return CrossReviewStore.of({
    put: Effect.fn("CrossReviewStore.put")(function* (loop) {
      const payload = yield* encodeLoop(loop).pipe(
        Effect.mapError(storeError("Could not encode the cross-review loop")),
      );
      yield* sql`INSERT INTO k2_cross_review_loops
          (loop_id, thread_id, phase, payload_json, created_at, updated_at)
        VALUES (${loop.id}, ${loop.threadId}, ${loop.phase}, ${payload}, ${loop.createdAt}, ${loop.updatedAt})
        ON CONFLICT (loop_id) DO UPDATE SET
          phase = excluded.phase,
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at`.pipe(
        Effect.mapError(storeError("Could not save the cross-review loop")),
      );
    }),
    get: Effect.fn("CrossReviewStore.get")(function* (loopId) {
      const rows = yield* sql<LoopRow>`SELECT loop_id, payload_json FROM k2_cross_review_loops
        WHERE loop_id = ${loopId}`.pipe(
        Effect.mapError(storeError("Could not read the cross-review loop")),
      );
      const loops = yield* decodeRows(rows);
      return loops[0] ?? null;
    }),
    listThread: Effect.fn("CrossReviewStore.listThread")(function* (threadId) {
      const rows = yield* sql<LoopRow>`SELECT loop_id, payload_json FROM k2_cross_review_loops
        WHERE thread_id = ${threadId} ORDER BY created_at, loop_id`.pipe(
        Effect.mapError(storeError("Could not read the thread's cross-review loops")),
      );
      return yield* decodeRows(rows);
    }),
    recentProjectLoops: Effect.fn("CrossReviewStore.recentProjectLoops")(function* (projectId) {
      const rows = yield* sql<LoopRow>`SELECT loop_id, payload_json FROM k2_cross_review_loops
        WHERE json_valid(payload_json) AND json_extract(payload_json, '$.projectId') = ${projectId}
        ORDER BY created_at DESC, loop_id DESC LIMIT 200`.pipe(
        Effect.mapError(storeError("Could not read the project's cross-review loops")),
      );
      return yield* decodeRows(rows);
    }),
    falseAlarms: Effect.fn("CrossReviewStore.falseAlarms")(function* (projectId, limit = -1) {
      return yield* sql<CrossReviewFalseAlarm>`SELECT project_id AS projectId, loop_id AS loopId,
        finding_id AS findingId, file, line, severity, title, note, created_at AS createdAt
        FROM k2_cross_review_false_alarms WHERE project_id = ${projectId}
        ORDER BY created_at DESC, rowid DESC LIMIT ${limit}`.pipe(
        Effect.mapError(storeError("Could not read the project's false alarms")),
      );
    }),
    markFalseAlarm: Effect.fn("CrossReviewStore.markFalseAlarm")(function* (alarm, detail) {
      yield* sql`INSERT INTO k2_cross_review_false_alarms
        (project_id, loop_id, finding_id, file, line, severity, title, detail, note, created_at)
        VALUES (${alarm.projectId}, ${alarm.loopId}, ${alarm.findingId}, ${alarm.file}, ${alarm.line},
          ${alarm.severity}, ${alarm.title}, ${detail}, ${alarm.note}, ${alarm.createdAt})
        ON CONFLICT (loop_id, finding_id) DO NOTHING`.pipe(
        Effect.mapError(storeError("Could not save the false alarm")),
      );
    }),
    removeFalseAlarm: Effect.fn("CrossReviewStore.removeFalseAlarm")(function* (loopId, findingId) {
      yield* sql`DELETE FROM k2_cross_review_false_alarms
        WHERE loop_id = ${loopId} AND finding_id = ${findingId}`.pipe(
        Effect.mapError(storeError("Could not remove the false alarm")),
      );
    }),
    listActive: Effect.fn("CrossReviewStore.listActive")(function* () {
      const rows = yield* sql<LoopRow>`SELECT loop_id, payload_json FROM k2_cross_review_loops
        WHERE phase <> 'finished' ORDER BY created_at, loop_id`.pipe(
        Effect.mapError(storeError("Could not read the active cross-review loops")),
      );
      return yield* decodeRows(rows);
    }),
  });
});

export const layer = Layer.effect(CrossReviewStore, make);
