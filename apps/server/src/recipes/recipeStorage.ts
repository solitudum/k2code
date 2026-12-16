import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS k2_thread_recipes (
      id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      draft_json TEXT NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS k2_scheduled_task_recipes (
      task_id TEXT PRIMARY KEY,
      recipe_json TEXT NOT NULL
    )`;
    // A cascading foreign key would also erase references if upstream rebuilt scheduled_tasks.
    yield* sql`CREATE TRIGGER IF NOT EXISTS k2_scheduled_task_recipe_delete
      AFTER DELETE ON scheduled_tasks BEGIN
        DELETE FROM k2_scheduled_task_recipes WHERE task_id = OLD.task_id;
      END`;
  }),
);
