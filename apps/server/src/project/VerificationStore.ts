import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { StandardsError } from "@t3tools/contracts/standards";
import {
  VerificationDetails,
  VerificationSummary,
  type VerificationLogInput,
} from "@t3tools/contracts/verification";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { VerificationRequest } from "../orchestration-v2/EffectOutbox.ts";
import { storageError } from "./ProjectStandardsRepository.ts";

export const Job = Schema.Struct({
  ...VerificationDetails.fields,
  projectId: ProjectId,
  threadId: ThreadId,
  cwd: Schema.String,
  revision: Schema.String,
  trigger: Schema.Literals(["turn", "pr", "agent", "manual", "rerun"]),
  inputs: VerificationRequest.fields.inputs,
  chain: Schema.String,
  attempt: Schema.Int,
  previousFailure: Schema.String,
  started: Schema.Number,
  updated: Schema.Number,
  fingerprint: Schema.String,
  digest: Schema.optionalKey(Schema.String),
  commit: Schema.optionalKey(Schema.String),
  expectedCommit: Schema.optionalKey(Schema.String),
  supersededBy: Schema.optionalKey(Schema.String),
});
export type Job = typeof Job.Type;
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Job));
const encode = Schema.encodeEffect(Schema.fromJsonString(Job));
const encodeSummary = Schema.encodeEffect(Schema.fromJsonString(VerificationSummary));
const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(VerificationSummary));

export function summary({
  id,
  runId,
  status,
  total,
  completed,
  failed,
  durationMs,
}: Job): VerificationSummary {
  return { id, runId, status, total, completed, failed, durationMs };
}

export interface CheckoutKey {
  readonly root: string;
  readonly directory: string;
  readonly head: string;
  readonly digest: string;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS k2_verification_jobs (
    id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, state TEXT NOT NULL, document TEXT NOT NULL, summary TEXT NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_verification_thread ON k2_verification_jobs(thread_id)`;
  // Only jobs completed under the checkout lock have an ordering and a validated checkout key.
  yield* sql`CREATE TABLE IF NOT EXISTS k2_verification_completions (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL,
    root TEXT NOT NULL, directory TEXT NOT NULL, head TEXT NOT NULL, digest TEXT NOT NULL)`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_verification_key ON k2_verification_completions(root, directory, head, digest, sequence)`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_verification_folder ON k2_verification_completions(root, directory, digest, sequence)`;
  yield* sql`CREATE INDEX IF NOT EXISTS k2_verification_open ON k2_verification_jobs(state) WHERE state IN ('checking','queued')`;
  yield* sql`CREATE TABLE IF NOT EXISTS k2_verification_logs (job_id TEXT NOT NULL, position INTEGER NOT NULL, output TEXT NOT NULL, PRIMARY KEY(job_id, position))`;
  const changes = yield* SubscriptionRef.make<{ threadId: ThreadId } | null>(null);
  const read = Effect.fn("VerificationStore.read")(function* (threadId: ThreadId, id: string) {
    const [row] = yield* sql<{
      document: string;
    }>`SELECT document FROM k2_verification_jobs WHERE thread_id=${threadId} AND id=${id}`;
    return row ? yield* decode(row.document) : null;
  }, Effect.mapError(storageError));
  const get = Effect.fn("VerificationStore.get")(function* (threadId: ThreadId, id: string) {
    const job = yield* read(threadId, id);
    if (!job) return yield* new StandardsError({ reason: "invalid" });
    return job;
  });
  const latest = Effect.fn("VerificationStore.latest")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      summary: string;
      digest: string | null;
      projectId: ProjectId;
    }>`SELECT summary,json_extract(document,'$.digest') AS digest,json_extract(document,'$.projectId') AS projectId FROM k2_verification_jobs WHERE thread_id=${threadId} ORDER BY rowid DESC LIMIT 1`;
    return row ? { ...row, summary: yield* decodeSummary(row.summary) } : null;
  }, Effect.mapError(storageError));
  const runningForCheckout = Effect.fn("VerificationStore.runningForCheckout")(function* (
    cwd: string,
  ) {
    const [row] = yield* sql<{
      id: string;
      trigger: Job["trigger"];
    }>`SELECT id,json_extract(document,'$.trigger') AS trigger FROM k2_verification_jobs
      WHERE state IN ('queued','checking') AND json_extract(document,'$.cwd')=${cwd}
      ORDER BY rowid LIMIT 1`;
    return row;
  }, Effect.mapError(storageError));
  const latestForCheckout = Effect.fn("VerificationStore.latestForCheckout")(function* (
    key: CheckoutKey,
    scope: "head" | "folder" = "head",
  ) {
    const [row] = yield* sql<{ document: string }>`SELECT document FROM k2_verification_completions
      JOIN k2_verification_jobs ON id = job_id
      WHERE root=${key.root} AND directory=${key.directory} AND digest=${key.digest}
        ${scope === "head" ? sql`AND head=${key.head}` : sql``}
      ORDER BY sequence DESC LIMIT 1`;
    return row ? yield* decode(row.document) : null;
  }, Effect.mapError(storageError));
  const save = Effect.fn("VerificationStore.save")(function* (job: Job, key?: CheckoutKey) {
    const document = yield* encode(job);
    const compact = yield* encodeSummary(summary(job));
    const write = sql`INSERT INTO k2_verification_jobs(id,thread_id,state,document,summary) VALUES(${job.id},${job.threadId},${job.status},${document},${compact})
      ON CONFLICT(id) DO UPDATE SET state=excluded.state,document=excluded.document,summary=excluded.summary`;
    if (key) {
      yield* sql.withTransaction(
        write.pipe(
          Effect.andThen(sql`INSERT INTO k2_verification_completions(job_id, root, directory, head, digest)
          VALUES (${job.id}, ${key.root}, ${key.directory}, ${key.head}, ${key.digest})`),
        ),
      );
    } else yield* write;
    yield* SubscriptionRef.set(changes, { threadId: job.threadId });
  }, Effect.mapError(storageError));
  const subscribe = (threadId: ThreadId) =>
    SubscriptionRef.changes(changes).pipe(
      Stream.zipWithIndex,
      Stream.filter(([event, index]) => index === 0 || event?.threadId === threadId),
    );
  const log = Effect.fn("VerificationStore.log")(function* (
    id: string,
    index: number,
    text: string,
  ) {
    yield* sql`INSERT INTO k2_verification_logs(job_id,position,output) VALUES (${id},${index},${text})`;
    yield* sql`DELETE FROM k2_verification_logs WHERE rowid <= (SELECT rowid FROM k2_verification_logs ORDER BY rowid DESC LIMIT 1 OFFSET 512)`;
  }, Effect.mapError(storageError));
  const output = Effect.fn("VerificationStore.output")(function* (id: string, index: number) {
    const [row] = yield* sql<{
      output: string;
    }>`SELECT output FROM k2_verification_logs WHERE job_id=${id} AND position=${index}`;
    return row?.output;
  }, Effect.mapError(storageError));
  const logs = Effect.fn("VerificationStore.logs")(function* ({
    threadId,
    id,
    index,
    offset,
  }: typeof VerificationLogInput.Type) {
    const [row] = yield* sql<{
      output: string;
    }>`SELECT output FROM k2_verification_logs JOIN k2_verification_jobs ON id=job_id WHERE thread_id=${threadId} AND job_id=${id} AND position=${index}`;
    const output = row?.output ?? "";
    const next = offset + 4096;
    return { text: output.slice(offset, next), next: next < output.length ? next : null };
  }, Effect.mapError(storageError));
  const open = sql<{
    document: string;
  }>`SELECT document FROM k2_verification_jobs WHERE state IN ('queued','checking') ORDER BY rowid`.pipe(
    Effect.flatMap((rows) => Effect.forEach(rows, (row) => decode(row.document))),
    Effect.mapError(storageError),
  );
  return {
    read,
    get,
    latest,
    runningForCheckout,
    latestForCheckout,
    save,
    subscribe,
    log,
    logs,
    output,
    open,
  };
});

export class VerificationStore extends Context.Service<
  VerificationStore,
  Effect.Success<typeof make>
>()("t3/project/VerificationStore") {}
export const layer = Layer.effect(VerificationStore, make);
