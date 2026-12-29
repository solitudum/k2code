import { CheckpointRef } from "@t3tools/contracts/baseSchemas";
import { StandardsError } from "@t3tools/contracts/standards";
import { VcsError } from "@t3tools/contracts/vcs";
import {
  verificationActive,
  type VerificationStatus,
  type VerificationResult,
} from "@t3tools/contracts/verification";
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
import { scrubFeedbackText } from "@t3tools/shared/telemetryScrub";
import * as Events from "../orchestration-v2/EventSink.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { CHECKPOINT_REFS_PREFIX } from "../vcs/VcsDriver.ts";
import { discoverFolders } from "../workspace/WorkspaceFolders.ts";
import * as Store from "./VerificationStore.ts";
import type { Job } from "./VerificationStore.ts";
import { readWorktreePaths } from "./worktreeContainer.ts";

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
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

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
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const path = yield* Path.Path;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const checkpoints = yield* Checkpoints.CheckpointStore;
  const store = yield* Store.VerificationStore;
  const sql = yield* SqlClient.SqlClient;
  const locks = yield* KeyedLock.make<string>();
  const slots = yield* Semaphore.make(2);
  const random = yield* SecureRandom.SecureRandom;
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
        args: ["--no-optional-locks", ...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS, ...args],
        maxOutputBytes: 65536,
        appendTruncationMarker: args[0] === "status",
        timeoutMs: 15000,
      });
      return output.stdout.replace(/\n$/, "");
    },
    Effect.provideService(Git.RepositoryHooks, { _tag: "none" }),
    Effect.mapError((cause) => new StandardsError({ reason: "invalid", cause })),
  );

  const checkout = Effect.fn("VerificationRunner.checkout")(function* (cwd: string) {
    const root = yield* fs.realPath(yield* git(cwd, ["rev-parse", "--show-toplevel"]));
    return { root, directory: path.relative(root, cwd) };
  });
  const projectDirectory = Effect.fn("VerificationRunner.projectDirectory")(
    function* (workspace: string, cwd: string) {
      if (workspace === cwd) return cwd;
      const home = yield* checkout(workspace);
      const target = yield* checkout(cwd);
      if (target.directory && target.directory !== home.directory) return null;
      if (target.root === home.root) return workspace;
      const common = Effect.fn("VerificationRunner.common")(function* (dir: string) {
        return yield* fs.realPath(
          path.resolve(dir, yield* git(dir, ["rev-parse", "--git-common-dir"])),
        );
      });
      if ((yield* common(home.root)) !== (yield* common(target.root))) return null;
      const registered = yield* readWorktreePaths(path, (args) =>
        git(home.root, args).pipe(Effect.orElseSucceed(() => null)),
      );
      if (!registered?.roots.includes(target.root)) return null;
      const directory = path.resolve(target.root, home.directory);
      if (
        directory !== target.root &&
        ((yield* fs.realPath(directory)) !== directory ||
          (yield* checkout(directory)).root !== target.root)
      )
        return null;
      return directory;
    },
    Effect.orElseSucceed(() => null),
  );

  const cleanHead = Effect.fn("VerificationRunner.cleanHead")(function* (root: string) {
    const status = yield* git(root, [
      "status",
      "--porcelain=v2",
      "--branch",
      "--no-ahead-behind",
      "-z",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ]);
    const entries = status.split("\0");
    const head = entries.find((entry) => entry.startsWith("# branch.oid "))?.slice(13);
    if (!head || !/^[0-9a-f]{40,64}$/.test(head))
      return yield* new StandardsError({ reason: "invalid" });
    const changes = entries.filter((entry) => entry && !entry.startsWith("# "));
    if (changes.length) {
      if (changes.some((entry) => !entry.startsWith("? "))) return { head, clean: false };
      // Only independent repositories are excluded. Tracked changes always count.
      const folders = yield* discoverFolders(root).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      const excluded = new Set(folders.map((folder) => folder.path));
      if (changes.some((entry) => !excluded.has(path.resolve(root, entry.slice(2)))))
        return { head, clean: false };
    }
    const flagged = yield* Git.scanFlaggedIndexEntries(root).pipe(
      Effect.provideService(VcsProcess.VcsProcess, vcsProcess),
    );
    return { head, clean: !flagged };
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
  const snapshot = Effect.fn("VerificationRunner.snapshot")(function* (job: Job, root?: string) {
    const staleSnapshot = { fingerprint: "", stale: true, head: undefined, commit: undefined };
    const primary = job.inputs[0];
    const checkoutRoot = root ?? (yield* checkout(job.cwd)).root;
    if (primary) {
      const directory = yield* fs.realPath(primary.cwd);
      if (directory !== checkoutRoot && directory !== job.cwd) return staleSnapshot;
    }
    const { head, clean } = yield* cleanHead(checkoutRoot);
    if (job.expectedCommit && (!clean || head !== job.expectedCommit)) return staleSnapshot;
    if (job.inputs.length <= 1 && clean) {
      const stale = primary?.ref
        ? (yield* git(job.cwd, ["rev-parse", "--verify", primary.ref + "^{tree}"])) !==
          (yield* git(job.cwd, ["rev-parse", "--verify", head + "^{tree}"]))
        : false;
      return { fingerprint: head, stale, head, ...(stale ? {} : { commit: head }) };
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
    return { fingerprint: hashes.join(":"), stale, head, ...(clean ? { commit: head } : {}) };
  });
  const matchesTree = Effect.fn("VerificationRunner.matchesTree")(function* (
    root: string,
    job: Job,
    commit: string,
  ) {
    if (!objectId.test(commit)) return false;
    const published = commit + "^{tree}";
    if (job.commit) {
      if (job.fingerprint !== job.commit || !objectId.test(job.commit)) return false;
      const [tree, checked] = (yield* git(root, [
        "--no-replace-objects",
        "rev-parse",
        published,
        job.commit + "^{tree}",
      ])).split("\n");
      return !!tree && objectId.test(tree) && tree === checked;
    }
    const [base, tree, ...rest] = job.fingerprint.split(":");
    if (!base || !objectId.test(base) || !tree || !objectId.test(tree) || rest.length) return false;
    return (
      tree === (yield* git(root, ["--no-replace-objects", "rev-parse", "--verify", published]))
    );
  });
  const writer = Effect.fn("VerificationRunner.writer")(function* (job: Job, root: string) {
    const rows = yield* sql<{
      cwd: string;
      thread_id: string;
    }>`SELECT DISTINCT r.thread_id, COALESCE(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root) AS cwd
      FROM orchestration_v2_projection_runs r INDEXED BY orchestration_v2_projection_runs_recovery_idx JOIN orchestration_v2_projection_threads t ON t.thread_id=r.thread_id
      JOIN projection_projects p ON p.project_id=json_extract(t.payload_json,'$.projectId')
      WHERE r.status IN ('queued','preparing','starting','running','waiting') AND r.status <> 'queued' AND r.thread_id <> ${job.threadId}`;
    for (const row of rows) {
      const cwd = yield* fs.realPath(row.cwd).pipe(Effect.orElseSucceed(() => row.cwd));
      if (cwd === job.cwd || cwd === root) return row.thread_id;
      if (
        cwd.startsWith(path.join(root, path.sep)) &&
        (yield* checkout(cwd).pipe(Effect.orElseSucceed(() => null)))?.root === root
      )
        return row.thread_id;
    }
    return null;
  });
  const awaitWriters = Effect.fn("VerificationRunner.awaitWriters")(function* (
    job: Job,
    root: string,
  ) {
    while (true) {
      // Subscribe from before the read so a writer finishing during path resolution still wakes us.
      const afterSequence = yield* events.latestSequence();
      const threadId = yield* writer(job, root);
      if (threadId === null) return;
      yield* events.stream({ afterSequence, eventType: "run.updated" }).pipe(
        Stream.filter(({ event }) => event.threadId === threadId),
        Stream.runHead,
      );
    }
  });
  const run = Effect.fn("VerificationRunner.run")(function* (
    job: Job,
    validate: (job: Job) => Effect.Effect<VerificationStatus | null, StandardsError>,
  ) {
    const queuedAt = yield* Clock.currentTimeMillis;
    const timeoutMs = 15 * 60 * 1000;
    let start = queuedAt;
    let current = job;
    let key: Store.CheckoutKey | undefined;
    const persist = Effect.fn("VerificationRunner.persist")(function* (status: VerificationStatus) {
      const updated = yield* Clock.currentTimeMillis;
      const next = {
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
      yield* store.save(next, verificationActive(status) ? undefined : key);
      current = next;
      return current;
    }, Effect.uninterruptible);

    const finishFailure = Effect.fn("VerificationRunner.finishFailure")(function* (
      cause: Cause.Cause<unknown>,
    ) {
      if (!verificationActive(current.status)) return current;
      const error = Cause.squash(cause);
      if (Cause.hasInterruptsOnly(cause)) {
        // The outer deadline interrupts the job before releasing its checkout lock.
        return yield* persist(
          (yield* Clock.currentTimeMillis) - queuedAt >= timeoutMs ? "timeout" : "cancelled",
        );
      }
      if (Cause.isTimeoutError(error)) return yield* persist("timeout");
      const reason = unverifiedReason(error);
      yield* Effect.logWarning("Verification could not finish", {
        trigger: job.trigger,
        reason,
        cause: diagnostic(error),
      });
      current = { ...current, reason };
      return yield* persist("unverified");
    }, Effect.uninterruptible);

    const execute = Effect.fn("VerificationRunner.execute")(function* (
      location: Effect.Success<ReturnType<typeof checkout>>,
    ) {
      start = yield* Clock.currentTimeMillis;
      const refused = yield* validate(job);
      if (refused) return yield* persist(refused);
      const before = yield* snapshot(job, location.root);
      if (before.head && job.digest) key = { ...location, head: before.head, digest: job.digest };
      current = {
        ...current,
        ...(before.commit ? { commit: before.commit } : {}),
        fingerprint: before.fingerprint,
        started: start,
      };
      if (before.stale) return yield* persist("stale");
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
        const cwd = yield* fs.realPath(path.resolve(job.cwd, check.cwd)).pipe(
          Effect.catchIf(
            (error) => !check.required && error.reason._tag === "NotFound",
            () => Effect.succeed(null),
          ),
        );
        if (cwd === null) {
          update(index, { ...check, status: "skipped" });
          continue;
        }
        if (cwd !== job.cwd && !cwd.startsWith(path.join(job.cwd, path.sep)))
          return yield* persist("blocked");
        const began = yield* Clock.currentTimeMillis;
        update(index, { ...check, status: "checking" });
        yield* persist("checking");
        const denied = yield* validate(job);
        if (denied) return yield* persist(denied);
        const output = yield* processRunner
          .run({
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
          })
          .pipe(
            Effect.catch((error) =>
              Effect.succeed({
                code: null,
                timedOut: false,
                stdout: "",
                stderr: diagnostic(error),
                stdoutTruncated: false,
                stderrTruncated: false,
              }),
            ),
          );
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
        if (status === "unverified" && check.required) {
          current = { ...current, reason: "command" };
          return yield* persist(status);
        }
        yield* persist("checking");
      }
      const after = yield* snapshot(job, location.root);
      if (after.stale || after.fingerprint !== before.fingerprint || after.commit !== before.commit)
        return yield* persist("stale");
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
    const queued = Effect.gen(function* () {
      const applicable =
        job.results.length > 0 && (job.trigger !== "turn" || (yield* changed(job.inputs)));
      if (!applicable) return yield* persist("skipped");
      const location = yield* checkout(job.cwd);
      if (job.trigger === "turn") yield* awaitWriters(job, location.root);
      return yield* locks.withLock(
        location.root,
        slots.withPermit(
          Effect.uninterruptibleMask((restore) =>
            restore(execute(location)).pipe(Effect.catchCause(finishFailure)),
          ),
        ),
      );
    });
    return yield* queued.pipe(
      Effect.timeout(timeoutMs),
      // Once keyed, a failed completion write must never be retried outside the lock.
      Effect.catchCause((cause) =>
        key && verificationActive(current.status) ? Effect.failCause(cause) : finishFailure(cause),
      ),
    );
  });
  return {
    run,
    snapshot,
    matchesTree,
    checkout,
    cleanHead,
    projectDirectory,
    changed,
    withCheckout: locks.withLock,
  };
});
export class VerificationRunner extends Context.Service<
  VerificationRunner,
  Effect.Success<typeof make>
>()("t3/project/VerificationRunner") {}
export const layer = Layer.effect(VerificationRunner, make);
