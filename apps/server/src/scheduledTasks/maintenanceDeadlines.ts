import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // A task may move or be deleted while its original provider turn is still running.
    yield* sql`CREATE TABLE IF NOT EXISTS k2_maintenance_deadlines (
      message_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      deadline TEXT NOT NULL
    )`;
  }),
);
