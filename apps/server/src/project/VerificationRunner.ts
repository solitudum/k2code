import {
  CheckpointRef,
  VcsError,
  verificationActive,
  StandardsError,
  type VerificationStatus,
  type VerificationResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import { scrubFeedbackText } from "../feedback/scrubFeedback.ts";
import * as ProcessRunner from "../processRunner.ts";
import { CHECKPOINT_REFS_PREFIX } from "../vcs/VcsDriver.ts";
import * as Store from "./VerificationStore.ts";
import type { Job } from "./VerificationStore.ts";

function redact(text: string, maxChars = 32768) {
  return scrubFeedbackText(
    text
      .replaceAll(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replaceAll(
        /(?:authorization|bearer|password|passwd|secret|token|api[_-]?key|private[_-]?key)["']*[\s:=]+[^\n]+/gi,
        "[redacted]",
      )
      .replaceAll(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/g, "[redacted]"),
    [],
    maxChars,
  );
}

const isStandardsError = Schema.is(StandardsError);
const isProcessError = Schema.is(ProcessRunner.ProcessRunError);
const isVcsError = Schema.is(VcsError);

function unverifiedReason(error: unknown): NonNullable<Job["reason"]> {
  if (PlatformError.isPlatformError(error)) return "directory";
  if (SqlError.isSqlError(error)) return "storage";
  if (isProcessError(error)) return error.command === "git" ? "checkpoint" : "command";
  if (isVcsError(error)) return "checkpoint";
  if (isStandardsError(error)) {
    if (error.reason === "invalid") return "checkpoint";
    if (error.reason === "storage") return "storage";
  }
  return "internal";
}

// Child process causes can include the entire shell command. Keep the error chain and system codes only.
function diagnostic(error: unknown) {
  const parts: string[] = [];
  while (error instanceof Error && parts.length < 4) {
    let part = error.name;
    if (isStandardsError(error)) part += ` (${error.reason})`;
    else if (PlatformError.isPlatformError(error) || SqlError.isSqlError(error))
      part += ` (${error.reason._tag})`;
    else if ("code" in error && typeof error.code === "string") part += ` (${error.code})`;
    parts.push(part);
    error = error.cause;
  }
  return redact(parts.join(" → "), 240).text || "Unknown";
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const checkpoints = yield* Checkpoints.CheckpointStore;
  const store = yield* Store.VerificationStore;
  const sql = yield* SqlClient.SqlClient;
  const locks = yield* KeyedLock.make<string>();
  const slots = yield* Semaphore.make(2);
  const random = yield* SecureRandom.SecureRandom;
  const completed = new Map<string, Job>();
  const windows = yield* HostProcess.isWindows;
  const host = yield* HostProcess.Environment;
  const env: NodeJS.ProcessEnv = { CI: "1", NO_COLOR: "1" };
  for (const key of [
    "HOME",
    "PATH",
    "Path",
    "USERPROFILE",
    "SystemRoot",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "PATHEXT",
  ])
    if (host[key]) env[key] = host[key];

  const git = Effect.fn("VerificationRunner.git")(function* (cwd: string, args: string[]) {
    const output = yield* processRunner.run({
      command: "git",
      args,
      cwd,
      env,
      extendEnv: false,
      maxOutputBytes: 2048,
      timeout: "15 seconds",
    });
    if (output.code !== 0) return yield* new StandardsError({ reason: "invalid" });
    return output.stdout.trim();
  });
  const snapshot = Effect.fn("VerificationRunner.snapshot")(function* (job: Job) {
    if (job.trigger === "turn" && !job.inputs.length)
      return yield* new StandardsError({ reason: "invalid" });
    if (job.inputs[0] && (yield* fs.realPath(job.inputs[0].cwd)) !== job.cwd)
      return { fingerprint: "", changed: false, stale: true };
    const sources = job.inputs.length
      ? job.inputs
      : [{ cwd: job.cwd, excludePaths: [], ref: null, baseline: null, valid: true }];
    const hashes: string[] = [];
    let changed = false;
    let stale = false;
    for (const source of sources) {
      const { cwd, ref, baseline, excludePaths } = source;
      if (!source.valid) return yield* new StandardsError({ reason: "invalid" });
      const head = yield* git(cwd, ["rev-parse", "--verify", "HEAD"]);
      const scratch = CheckpointRef.make(
        CHECKPOINT_REFS_PREFIX + "/verification/" + (yield* random.uuidV4()),
      );
      const tree = yield* Effect.gen(function* () {
        yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: scratch, excludePaths });
        return yield* git(cwd, ["rev-parse", "--verify", scratch + "^{tree}"]);
      }).pipe(
        Effect.ensuring(
          checkpoints.deleteCheckpointRefs({ cwd, checkpointRefs: [scratch] }).pipe(Effect.ignore),
        ),
      );
      hashes.push(head, tree);
      if (ref && baseline) {
        const before = yield* git(cwd, ["rev-parse", "--verify", baseline + "^{tree}"]);
        const after = yield* git(cwd, ["rev-parse", "--verify", ref + "^{tree}"]);
        if (before !== after) changed = true;
        if (tree !== after) stale = true;
      }
    }
    return { fingerprint: hashes.join(":"), changed, stale };
  });
  const writer = Effect.fn("VerificationRunner.writer")(function* (job: Job) {
    const rows = yield* sql<{
      cwd: string;
    }>`SELECT DISTINCT COALESCE(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root) AS cwd
      FROM orchestration_v2_projection_runs r JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
      JOIN projection_projects p ON p.project_id=json_extract(t.payload_json,'$.projectId')
      WHERE r.status IN ('preparing','starting','running','waiting') AND r.thread_id <> ${job.threadId}`;
    for (const row of rows)
      if ((yield* fs.realPath(row.cwd).pipe(Effect.orElseSucceed(() => row.cwd))) === job.cwd)
        return true;
    return false;
  });
  const execute = Effect.fn("VerificationRunner.execute")(function* (
    job: Job,
    validate: (job: Job) => Effect.Effect<VerificationStatus | null, StandardsError>,
  ) {
    const start = yield* Clock.currentTimeMillis;
    let current = job;
    const persist = Effect.fn("VerificationRunner.persist")(function* (status: VerificationStatus) {
      const updated = yield* Clock.currentTimeMillis;
      current = {
        ...current,
        status,
        updated,
        durationMs: updated - start,
        results: verificationActive(status)
          ? current.results
          : current.results.map((result) =>
              verificationActive(result.status) ? { ...result, status } : result,
            ),
      };
      if (status === "verified" && job.trigger === "turn") {
        if (completed.size >= 32) completed.delete(completed.keys().next().value ?? "");
        completed.set(job.cwd, current);
      }
      yield* store.save(current);
      return current;
    });

    const refused = yield* validate(job);
    if (refused) return yield* persist(refused);
    const before = yield* snapshot(job);
    current = { ...current, fingerprint: before.fingerprint, started: start };
    if (before.stale) return yield* persist("stale");
    if (job.trigger === "turn" && !before.changed) return yield* persist("skipped");
    if (!job.results.length) return yield* persist("skipped");
    const previous = completed.get(job.cwd);
    if (
      job.trigger === "turn" &&
      previous &&
      previous.updated >= job.started &&
      previous.projectId === job.projectId &&
      previous.revision === job.revision &&
      previous.fingerprint === before.fingerprint
    ) {
      current = { ...current, results: previous.results, completed: previous.completed };
      for (const [index] of previous.results.entries()) {
        const text = yield* store.output(previous.id, index);
        if (text) yield* store.log(job.id, index, text);
      }
      return yield* persist("verified");
    }
    const results = [...job.results];
    const update = (index: number, result: VerificationResult) => {
      results[index] = result;
      current = {
        ...current,
        results: [...results],
        failed: results.filter((r) => r.status === "failed" || r.status === "timeout").length,
        completed: results.filter((r) => r.status !== "queued" && r.status !== "checking").length,
      };
    };
    for (const [index, check] of results.entries()) {
      if (!check.command.trim()) {
        update(index, { ...check, status: check.required ? "blocked" : "skipped" });
        continue;
      }
      const cwd = yield* fs.realPath(path.resolve(job.cwd, check.cwd));
      if (cwd !== job.cwd && !cwd.startsWith(path.join(job.cwd, path.sep)))
        return yield* persist("blocked");
      const began = yield* Clock.currentTimeMillis;
      update(index, { ...check, status: "checking" });
      yield* persist("checking");
      const denied = yield* validate(job);
      if (denied) return yield* persist(denied);
      const output = yield* processRunner.run({
        // Node's cmd.exe shell mode preserves embedded quotes with /d /s /c and verbatim arguments.
        ...(windows
          ? { command: windowsSystem32Path(host, "cmd.exe"), args: [], shellScript: check.command }
          : { command: "/bin/sh", args: ["-c", check.command] }),
        cwd,
        env,
        extendEnv: false,
        timeout: check.timeoutSeconds * 1000,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 16384,
        outputMode: "truncate",
        stdin: "",
      });
      const sanitized = redact([output.stdout, output.stderr].filter(Boolean).join("\n"));
      yield* store.log(job.id, index, sanitized.text);
      const status = output.timedOut ? "timeout" : output.code === 0 ? "verified" : "failed";
      update(index, {
        ...check,
        status,
        exitCode: output.code,
        durationMs: (yield* Clock.currentTimeMillis) - began,
        truncated: sanitized.cut || output.stderrTruncated || output.stdoutTruncated,
      });
      yield* persist("checking");
    }
    const after = yield* snapshot(job);
    if (after.stale || after.fingerprint !== before.fingerprint) return yield* persist("stale");
    const final = yield* validate(job);
    return yield* persist(
      final ??
        (results.some((c) => c.required && c.status === "blocked")
          ? "blocked"
          : current.failed
            ? "failed"
            : results.some((c) => c.status === "verified")
              ? "verified"
              : "skipped"),
    );
  });
  const run = Effect.fn("VerificationRunner.run")(function* (
    job: Job,
    validate: Parameters<typeof execute>[1],
  ) {
    const queued = Effect.gen(function* () {
      if (job.trigger === "turn") while (yield* writer(job)) yield* Effect.sleep("500 millis");
      return yield* locks.withLock(job.cwd, slots.withPermit(execute(job, validate)));
    });
    const done = yield* queued.pipe(
      Effect.timeout("15 minutes"),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          const error = Cause.squash(cause);
          const status = Cause.hasInterruptsOnly(cause)
            ? "cancelled"
            : Cause.isTimeoutError(error)
              ? "timeout"
              : "unverified";
          const reason = status === "unverified" ? unverifiedReason(error) : undefined;
          if (reason)
            yield* Effect.logWarning("Verification could not finish", {
              trigger: job.trigger,
              reason,
              cause: diagnostic(error),
            });
          const last = yield* store.get(job.threadId, job.id);
          const updated = yield* Clock.currentTimeMillis;
          const ended: Job = {
            ...last,
            status,
            ...(reason ? { reason } : {}),
            updated,
            durationMs: updated - last.started,
            results: last.results.map((result) =>
              result.status === "checking" || result.status === "queued"
                ? { ...result, status }
                : result,
            ),
          };
          yield* store.save(ended);
          return ended;
        }).pipe(Effect.uninterruptible),
      ),
    );
    return done;
  });
  return { run, snapshot };
});
export class VerificationRunner extends Context.Service<
  VerificationRunner,
  Effect.Success<typeof make>
>()("t3/project/VerificationRunner") {}
export const layer = Layer.effect(VerificationRunner, make);
