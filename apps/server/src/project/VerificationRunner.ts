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
import { windowsPowerShellPath, windowsSystem32Path } from "@t3tools/shared/windowsSystem";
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
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import { scrubFeedbackText } from "../feedback/scrubFeedback.ts";
import * as Events from "../orchestration-v2/EventSink.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as ProcessRunner from "../processRunner.ts";
import { CHECKPOINT_REFS_PREFIX } from "../vcs/VcsDriver.ts";
import { discoverFolders } from "../workspace/WorkspaceFolders.ts";
import * as Store from "./VerificationStore.ts";
import type { Job } from "./VerificationStore.ts";

// The shell may exit while grandchildren still hold the pipes. Put the launcher itself in
// a kill-on-close job before spawning cmd so every descendant inherits membership.
const windowsLauncher = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class VerificationJob {
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObjectW(IntPtr attributes, IntPtr name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int info, byte[] data, int length);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  public static void Enter() {
    IntPtr job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION.BasicLimitInformation.LimitFlags
    byte[] limits = new byte[IntPtr.Size == 8 ? 144 : 112];
    BitConverter.GetBytes(0x2000).CopyTo(limits, 16);
    if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, limits, limits.Length) ||
        !AssignProcessToJobObject(job, new IntPtr(-1))) throw new InvalidOperationException();
  }
}
'@
  [VerificationJob]::Enter()
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.UseShellExecute = $false
  $start.FileName = $env:K2_CHECK_SHELL
  $start.Arguments = '/d /s /c "' + $env:K2_CHECK_COMMAND + '"'
  Remove-Item Env:K2_CHECK_COMMAND, Env:K2_CHECK_SHELL
  $child = [System.Diagnostics.Process]::Start($start)
  $child.WaitForExit()
  exit $child.ExitCode
} catch { exit 126 }
`;

export function redact(text: string, maxChars = 32768) {
  return scrubFeedbackText(
    text
      .replaceAll(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      .replaceAll(
        /-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi,
        "[redacted]",
      )
      .replaceAll(
        /(?:authorization|bearer|password|passwd|secret|token|api[_-]?key|private[_-]?key|cookie|session(?:[_-]?(?:id|key))?|sid)["']*[\s:=]+[^\n]+/gi,
        "[redacted]",
      ),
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
  const events = yield* Events.EventSinkV2;
  const driver = yield* Git.GitVcsDriver;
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

  const git = Effect.fn("VerificationRunner.git")(
    function* (cwd: string, args: string[]) {
      const output = yield* driver.execute({
        operation: "VerificationRunner.git",
        cwd,
        args: ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
        maxOutputBytes: 65536,
        appendTruncationMarker: args[0] === "status",
        timeoutMs: 15000,
      });
      return output.stdout.replace(/\n$/, "");
    },
    Effect.provideService(Git.RepositoryHooks, { _tag: "none" }),
    Effect.mapError((cause) => new StandardsError({ reason: "invalid", cause })),
  );

  const member = Effect.fn("VerificationRunner.member")(
    function* (workspace: string, cwd: string) {
      if (workspace === cwd) return true;
      const common = Effect.fn("VerificationRunner.common")(function* (dir: string) {
        return yield* fs.realPath(
          path.resolve(dir, yield* git(dir, ["rev-parse", "--git-common-dir"])),
        );
      });
      if ((yield* common(workspace)) !== (yield* common(cwd))) return false;
      const registered = yield* git(workspace, ["worktree", "list", "--porcelain", "-z"]);
      return registered
        .split("\0")
        .some((item) => item.startsWith("worktree ") && path.resolve(item.slice(9)) === cwd);
    },
    Effect.orElseSucceed(() => false),
  );

  const cleanHead = Effect.fn("VerificationRunner.cleanHead")(function* (cwd: string) {
    const head = yield* git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
    const args = [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=normal",
      "--ignore-submodules=none",
      "--",
      ":/",
    ];
    const status = yield* git(cwd, args);
    if (!status) return head;
    if (status.split("\0").some((entry) => entry && !entry.startsWith("?? "))) return null;
    // Separate repositories are checkpointed independently. Never hide a tracked change.
    const folders = yield* discoverFolders(cwd).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    if (!folders.length) return null;
    const exclude = folders.map(
      (folder) => ":(exclude,literal)" + path.relative(cwd, folder.path).split(path.sep).join("/"),
    );
    return (yield* git(cwd, [...args, ...exclude])) === "" ? head : null;
  });

  const changed = Effect.fn("VerificationRunner.changed")(function* (inputs: Job["inputs"]) {
    if (!inputs.length) return yield* new StandardsError({ reason: "invalid" });
    let different = false;
    for (const { cwd, valid, baseline, ref } of inputs) {
      if (!valid || !baseline || !ref) return yield* new StandardsError({ reason: "invalid" });
      const before = yield* git(cwd, ["rev-parse", "--verify", baseline + "^{tree}"]);
      const after = yield* git(cwd, ["rev-parse", "--verify", ref + "^{tree}"]);
      if (before !== after) different = true;
    }
    return different;
  });
  const snapshot = Effect.fn("VerificationRunner.snapshot")(function* (job: Job) {
    const primary = job.inputs[0];
    if (primary && (yield* fs.realPath(primary.cwd)) !== job.cwd)
      return { fingerprint: "", stale: true };
    if (job.inputs.length <= 1) {
      const commit = yield* cleanHead(job.cwd);
      if (commit) {
        const stale = primary?.ref
          ? (yield* git(job.cwd, ["rev-parse", "--verify", primary.ref + "^{tree}"])) !==
            (yield* git(job.cwd, ["rev-parse", "--verify", commit + "^{tree}"]))
          : false;
        return { fingerprint: commit, stale, ...(stale ? {} : { commit }) };
      }
      if (job.trigger === "pr") return { fingerprint: "", stale: true };
    }
    const sources = job.inputs.length
      ? job.inputs
      : [{ cwd: job.cwd, excludePaths: [], ref: null, baseline: null, valid: true }];
    const hashes: string[] = [];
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
        const after = yield* git(cwd, ["rev-parse", "--verify", ref + "^{tree}"]);
        if (tree !== after) stale = true;
      }
    }
    return { fingerprint: hashes.join(":"), stale };
  });
  const writer = Effect.fn("VerificationRunner.writer")(function* (job: Job) {
    const rows = yield* sql<{
      cwd: string;
      thread_id: string;
    }>`SELECT DISTINCT r.thread_id, COALESCE(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root) AS cwd
      FROM orchestration_v2_projection_runs r INDEXED BY orchestration_v2_projection_runs_recovery_idx JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
      JOIN projection_projects p ON p.project_id=json_extract(t.payload_json,'$.projectId')
      WHERE r.status IN ('queued','preparing','starting','running','waiting') AND r.status <> 'queued' AND r.thread_id <> ${job.threadId}`;
    for (const row of rows)
      if ((yield* fs.realPath(row.cwd).pipe(Effect.orElseSucceed(() => row.cwd))) === job.cwd)
        return row.thread_id;
    return null;
  });
  const awaitWriters = Effect.fn("VerificationRunner.awaitWriters")(function* (job: Job) {
    while (true) {
      // Subscribe from before the read so a writer finishing during path resolution still wakes us.
      const afterSequence = yield* events.latestSequence();
      const threadId = yield* writer(job);
      if (threadId === null) return;
      yield* events.stream({ afterSequence, eventType: "run.updated" }).pipe(
        Stream.filter(({ event }) => event.threadId === threadId),
        Stream.runHead,
      );
    }
  });
  const execute = Effect.fn("VerificationRunner.execute")(function* (
    job: Job,
    validate: (job: Job) => Effect.Effect<VerificationStatus | null, StandardsError>,
    applicable: boolean,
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

    if (!applicable) return yield* persist("skipped");
    const refused = yield* validate(job);
    if (refused) return yield* persist(refused);
    const before = yield* snapshot(job);
    current = {
      ...current,
      ...(before.commit ? { commit: before.commit } : {}),
      fingerprint: before.fingerprint,
      started: start,
    };
    if (before.stale) return yield* persist("stale");
    const previous = completed.get(job.cwd);
    if (
      job.trigger === "turn" &&
      previous &&
      previous.updated >= job.started &&
      previous.projectId === job.projectId &&
      previous.digest === job.digest &&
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
        ...(windows
          ? {
              command: windowsPowerShellPath(host),
              args: [
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-EncodedCommand",
                Buffer.from(windowsLauncher, "utf16le").toString("base64"),
              ],
              env: {
                ...env,
                K2_CHECK_SHELL: windowsSystem32Path(host, "cmd.exe"),
                K2_CHECK_COMMAND: check.command,
              },
            }
          : { command: "/bin/sh", args: ["-c", check.command], env }),
        cwd,
        extendEnv: false,
        timeout: check.timeoutSeconds * 1000,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 16384,
        outputMode: "truncate",
        stdin: "",
      });
      const sanitized = redact([output.stdout, output.stderr].filter(Boolean).join("\n"));
      yield* store.log(job.id, index, sanitized.text);
      const infrastructure =
        output.code === null ||
        output.code === 126 ||
        output.code === 127 ||
        output.code < 0 ||
        output.code >= 128 ||
        (output.code !== 0 &&
          /\b(?:oom(?:killed)?|out of memory|cannot allocate memory|heap limit)\b/i.test(
            sanitized.text,
          ));
      const status = output.timedOut
        ? "timeout"
        : infrastructure
          ? "unverified"
          : output.code === 0
            ? "verified"
            : "failed";
      update(index, {
        ...check,
        status,
        exitCode: output.code,
        durationMs: (yield* Clock.currentTimeMillis) - began,
        truncated: sanitized.cut || output.stderrTruncated || output.stdoutTruncated,
      });
      if (status === "unverified") {
        current = { ...current, reason: "command" };
        return yield* persist(status);
      }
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
      const applicable =
        job.results.length > 0 && (job.trigger !== "turn" || (yield* changed(job.inputs)));
      if (!applicable) return yield* execute(job, validate, false);
      if (job.trigger === "turn") yield* awaitWriters(job);
      return yield* locks.withLock(job.cwd, slots.withPermit(execute(job, validate, true)));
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
  return { run, snapshot, cleanHead, member, changed, withCheckout: locks.withLock };
});
export class VerificationRunner extends Context.Service<
  VerificationRunner,
  Effect.Success<typeof make>
>()("t3/project/VerificationRunner") {}
export const layer = Layer.effect(VerificationRunner, make);
