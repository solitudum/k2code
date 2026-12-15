import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_recipes (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    draft_json TEXT NOT NULL
  )`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN recipe_json TEXT`;
});
