import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A task may move or be deleted while its original provider turn is still running.
  yield* sql`CREATE TABLE maintenance_deadlines (
    message_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    deadline TEXT NOT NULL
  )`;
  yield* sql`INSERT INTO maintenance_deadlines
    SELECT pending_outcome_message_id, task_id, pending_outcome_thread_id, last_run_at,
      json_extract(schedule_json, '$.maintenanceRun.deadline')
    FROM scheduled_tasks
    WHERE pending_outcome_message_id IS NOT NULL AND pending_outcome_thread_id IS NOT NULL
      AND last_run_at IS NOT NULL AND task_id IS NOT NULL
      AND CASE WHEN json_valid(schedule_json) THEN json_extract(schedule_json, '$.maintenanceRun.deadline') IS NOT NULL END`;
});
