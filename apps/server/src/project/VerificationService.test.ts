import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import {
  AuthSessionId,
  CheckpointRef,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type VerificationCheck, verificationActive } from "@t3tools/contracts/verification";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Deferred from "effect/Deferred";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerActivation } from "../serverActivation.ts";
import * as Exit from "effect/Exit";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { vi } from "vite-plus/test";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Config from "../config.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as Events from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Projects from "../orchestration-v2/ProjectStore.ts";
import * as Threads from "../orchestration-v2/ProjectionStore.ts";
import * as Database from "../persistence/Sqlite.ts";
import * as Policy from "../policy/ManagedPolicy.ts";
import * as Processes from "../processRunner.ts";
import * as Vcs from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
// oxlint-disable-next-line t3code/no-layout-command-approval-writes -- The fixture acts as the approving client.
import * as Writes from "./ProjectStandardsApprovalWrites.ts";
import * as Standards from "./ProjectStandardsService.ts";
import * as Detector from "./StandardsDetection.ts";
import * as Runner from "./VerificationRunner.ts";
import * as Verification from "./VerificationService.ts";
import * as Store from "./VerificationStore.ts";

const testLayer = (processLayer = Processes.layer, gitLayer = Git.layer) =>
  Layer.mergeAll(Verification.layer, Writes.layer, Detector.layer, Runner.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Projects.layer,
        gitLayer,
        Events.layer.pipe(Layer.provide(Layer.merge(Threads.layer, EventStore.layer))),
        Threads.layer,
        Store.layer,
        Standards.layer,
        processLayer,
        Policy.layerTest(),
        Checkpoints.layer,
      ),
    ),
    Layer.provideMerge(Vcs.layer),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(Database.layerMemory),
    Layer.provideMerge(Config.ServerConfig.layerTest(process.cwd(), { prefix: "k2-verify-" })),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
const layer = testLayer();
const projectId = ProjectId.make("project");
const threadId = ThreadId.make("thread");
const runId = RunId.make("turn");
const check: VerificationCheck = {
  name: "unit",
  command: "echo ok",
  phase: "fast",
  required: true,
  cwd: ".",
  timeoutSeconds: 300,
};
const externalFailure = {
  ...check,
  command: `node -e "process.exit(Number(require('fs').existsSync('.git/fail')))"`,
};

const fixture = Effect.fn("setup")(function* (mode: RuntimeMode = "full-access") {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped();
  const proc = yield* VcsProcess.VcsProcess;
  const gate = yield* Verification.VerificationService;
  const projects = yield* Projects.ProjectStoreV2;
  const threads = yield* Threads.ProjectionStoreV2;
  const writes = yield* Writes.ProjectStandardsApprovalWrites;
  const standards = yield* Standards.ProjectStandardsService;
  const git = (...args: string[]) =>
    proc.run({ operation: "Verification.test", cwd, command: "git", args });
  yield* git("init");
  yield* git("config", "user.name", "test");
  yield* git("config", "user.email", "test@example.com");
  yield* fs.writeFileString(cwd + "/file", "first");
  yield* git("add", "file");
  yield* git("commit", "-m", "first");
  const now = yield* DateTime.now;
  const createdAt = DateTime.formatIso(now);
  yield* projects.apply({
    sequence: 0,
    eventId: EventId.make("project"),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "App",
      workspaceRoot: cwd,
      defaultModelSelection: null,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
  const providerInstanceId = ProviderInstanceId.make("codex");
  const providerThreadId = ProviderThreadId.make("provider");
  const modelSelection = { instanceId: providerInstanceId, model: "test" };
  const messageId = MessageId.make("message");
  const createThread = (threadId: ThreadId) =>
    threads.apply({
      threadId,
      occurredAt: now,
      id: EventId.make("create:" + threadId),
      type: "thread.created",
      payload: {
        id: threadId,
        projectId,
        title: "Test",
        providerInstanceId,
        modelSelection,
        createdBy: "user",
        creationSource: "web",
        runtimeMode: mode,
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: providerThreadId,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    });
  yield* createThread(threadId);
  const createRun = (id: RunId, ordinal: number, active = false, owner = threadId) =>
    threads.apply({
      threadId: owner,
      occurredAt: now,
      id: EventId.make("run:" + id),
      type: "run.created",
      payload: {
        id,
        threadId: owner,
        ordinal,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: null,
        activeAttemptId: null,
        status: active ? "running" : "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: active ? null : now,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
  yield* createRun(runId, 1);
  const configure = Effect.fn("test.configure")(function* (
    checks: readonly VerificationCheck[],
    trust = true,
    retryLimit: 0 | 1 | 2 = 0,
    strict = true,
  ) {
    yield* writes.save(
      {
        projectId,
        revision: (yield* standards.get(projectId)).revision,
        change: { type: "configure", verification: { checks, strict, retryLimit }, trust },
      },
      AuthSessionId.make("owner"),
    );
    return (yield* standards.get(projectId)).revision;
  });
  const wait = (id: string, owner = threadId) =>
    gate.subscribe(owner).pipe(
      Stream.filter((job) => job?.id === id && !verificationActive(job.status)),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  const run = Effect.fn("test.run")(function* (trigger: "manual" | "agent" = "manual") {
    const job = yield* gate.submit(threadId, trigger);
    yield* wait(job.id);
    return yield* gate.get(threadId, job.id);
  });
  const checkpoints = yield* Checkpoints.CheckpointStore;
  const baseline = CheckpointRef.make("refs/t3/verify/base");
  const ref = CheckpointRef.make("refs/t3/verify/end");
  yield* checkpoints.captureCheckpoint({ cwd, checkpointRef: baseline });
  yield* fs.writeFileString(cwd + "/file", "second");
  yield* checkpoints.captureCheckpoint({
    cwd,
    checkpointRef: ref,
    previousCheckpointRef: baseline,
  });
  const request = {
    type: "verification.run",
    projectId,
    runId,
    messageId,
    inputs: [{ cwd, baseline, ref, excludePaths: [], valid: true }],
  } as const;
  return { cwd, gate, configure, run, wait, request, fs, createThread, git, createRun };
});
it.effect("compares real checkpoint trees, runs only fast checks and blocks stale PR results", () =>
  Effect.gen(function* () {
    const { gate, request, configure, wait, cwd, fs, git } = yield* fixture();
    const revision = yield* configure([check, { ...check, phase: "expensive", command: "exit 9" }]);
    const job = yield* gate.submit(threadId, "turn", { ...request, revision });
    expect(yield* wait(job.id)).toMatchObject({ status: "verified", total: 1 });
    yield* git("commit", "-am", "second");
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
    expect((yield* gate.latest(threadId))?.failed).toBe(1);
    yield* configure([{ ...check, command: "git ls-files --error-unmatch file" }]);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(
      (yield* git("rev-parse", "HEAD")).stdout.trim(),
    );
    yield* fs.remove(cwd + "/file");
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
  }).pipe(Effect.provide(layer)),
);
it.effect.each(["unreadable", "missing"] as const)("never verifies a %s checkpoint", (kind) =>
  Effect.gen(function* () {
    const { gate, request, configure, wait } = yield* fixture();
    const revision = yield* configure([check]);
    const job = yield* gate.submit(threadId, "turn", {
      ...request,
      revision,
      inputs: [
        {
          ...request.inputs[0],
          ...(kind === "missing"
            ? { baseline: CheckpointRef.make("refs/absent") }
            : { valid: false }),
        },
      ],
    });
    expect(yield* wait(job.id)).toMatchObject({ status: "unverified", completed: 0 });
    expect((yield* gate.get(threadId, job.id)).reason).toBe("checkpoint");
  }).pipe(Effect.provide(layer)),
);
it.effect("requires project trust and full access, but lets a human run restricted checks", () =>
  Effect.gen(function* () {
    const { run, configure, gate, cwd, git } = yield* fixture("approval-required");
    yield* git("restore", "file");
    yield* configure([check]);
    expect((yield* run("agent")).status).toBe("blocked");
    const job = yield* run();
    expect(job.status).toBe("verified");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(job.commit);
    yield* configure(
      [
        {
          ...check,
          command: `node -e "console.log('TOKEN=xyz123\\nCookie: id=foo123\\nsession_id=bar123\\n-----BEGIN PRIVATE KEY-----\\nbody123\\n-----END PRIVATE KEY-----\\n' + 'x'.repeat(20000))"`,
        },
      ],
      false,
    );
    const logs = yield* run();
    const page = yield* gate.logs({ threadId, id: logs.id, index: 0, offset: 0 });
    expect(page.text).not.toMatch(/xyz123|foo123|bar123|body123/);
    expect(page.next).toBe(4096);
    expect(logs.results[0]?.truncated).toBe(true);
    expect(
      (yield* gate.logs({ threadId: ThreadId.make("other"), id: logs.id, index: 0, offset: 0 }))
        .text,
    ).toBe("");
  }).pipe(Effect.provide(layer)),
);
it.effect("invalidates changed inputs and recovers only queued jobs", () =>
  Effect.gen(function* () {
    const { gate, configure, run, wait } = yield* fixture();
    yield* configure([{ ...check, command: "echo changed > file" }]);
    const job = yield* run();
    expect(job.status).toBe("stale");
    const store = yield* Store.VerificationStore;
    yield* store.save({ ...job, id: "running", status: "checking" });
    const revision = yield* configure([check]);
    yield* store.save({
      ...job,
      id: "waiting",
      revision,
      digest: (yield* (yield* Standards.ProjectStandardsService).verificationState(projectId))
        .identity!.digest,
      status: "queued",
      results: [{ ...job.results[0]!, status: "queued", command: "echo ok" }],
    });
    const activate = yield* Deferred.make<void>();
    yield* gate
      .recover({ dispatch: () => Effect.die("unexpected repair") })
      .pipe(Effect.provideService(ServerActivation, Deferred.await(activate)));
    expect(gate.active(threadId)).toBe(false);
    expect((yield* store.get(threadId, "waiting")).status).toBe("queued");
    yield* Deferred.succeed(activate, undefined);
    expect((yield* store.get(threadId, "running")).status).toBe("interrupted");
    expect((yield* wait("waiting"))?.status).toBe("verified");
  }).pipe(Effect.provide(layer)),
);
it.effect("discovery prefers project scripts and never runs watch or fix targets", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* fixture();
    yield* fs.writeFileString(
      cwd + "/package.json",
      '{"packageManager":"pnpm@10","scripts":{"lint":"eslint --fix .","typecheck":"tsc","test":"vitest --watch","test:ci":"vitest run"}}',
    );
    const { checks } = yield* (yield* Detector.StandardsDetector).detect(
      projectId,
      "TypeScript web",
    );
    expect(checks.map((c) => c.command)).toEqual(["pnpm run typecheck", "", "pnpm run test:ci"]);
  }).pipe(Effect.provide(layer)),
);

it.live(
  "serializes one checkout, validates cancellation ownership and reaps the spawned shell tree",
  () =>
    Effect.gen(function* () {
      const windows = yield* HostProcess.isWindows;
      const ready = yield* Deferred.make<number>();
      const observed = Layer.effect(
        Processes.ProcessRunner,
        Effect.gen(function* () {
          const process = yield* Processes.make();
          return Processes.ProcessRunner.of({
            run: (input) =>
              process.run({
                ...input,
                onStdoutChunk: (chunk) =>
                  Deferred.doneUnsafe(ready, Exit.succeed(Number(new TextDecoder().decode(chunk)))),
              }),
          });
        }),
      );
      yield* Effect.gen(function* () {
        const other = ThreadId.make("other");
        const { gate, configure, createThread } = yield* fixture();
        yield* createThread(other);
        const command = windows
          ? 'node -e "console.log(process.pid); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,60000)"'
          : "sh -c 'echo $$; exec sleep 60' & wait";
        yield* configure([{ ...check, command }]);
        const first = yield* gate.submit(threadId, "manual");
        const pid = yield* Deferred.await(ready);
        expect(pid).toBeGreaterThan(1);
        const next = yield* gate.submit(other, "manual");
        expect((yield* gate.cancel(other, first.id).pipe(Effect.flip)).reason).toBe("stale");
        expect((yield* gate.get(other, next.id)).status).toBe("queued");
        yield* gate.cancel(other, next.id);
        yield* gate.cancel(threadId, first.id);
        expect((yield* gate.get(threadId, first.id)).status).toBe("cancelled");
        expect((yield* gate.get(other, next.id)).status).toBe("cancelled");
        const processes = yield* Processes.ProcessRunner;
        if (windows) {
          const state = yield* processes.run({
            command: windowsSystem32Path(yield* HostProcess.Environment, "tasklist.exe"),
            args: ["/fi", "PID eq " + pid, "/fo", "csv", "/nh"],
          });
          expect(state.code).toBe(0);
          expect(state.stdout).not.toContain('"' + pid + '"');
          return;
        }
        const state = yield* processes.run({
          command: "ps",
          args: ["-p", String(pid), "-o", "stat="],
        });
        expect(state.stdout.trim()).toMatch(/^(Z.*)?$/);
      }).pipe(Effect.provide(testLayer(observed)));
    }),
);
it.effect("requires trust, deduplicates outbox redelivery and stops a repeated repair", () =>
  Effect.gen(function* () {
    const { gate, configure, request, run, createRun, fs, cwd } = yield* fixture();
    yield* fs.writeFileString(cwd + "/.git/diagnostic", "first failure");
    const fail = {
      ...check,
      command: `node -e "console.log('TOKEN=credential'); console.log(require('fs').readFileSync('.git/diagnostic','utf8')); process.exitCode=1"`,
    };
    yield* configure([fail], false);
    expect((yield* run("agent")).status).toBe("blocked");
    const revision = yield* configure([fail], true, 2);
    const messages: string[] = [];
    const sender: Parameters<typeof gate.fix>[0] = {
      dispatch: (command) =>
        Effect.sync(() => {
          if (command.type === "message.dispatch") messages.push(command.text);
          return { sequence: 1, storedEvents: [] };
        }),
    };
    const result = yield* gate.submit(threadId, "turn", { ...request, revision }, sender);
    expect(yield* gate.awaitTurn(projectId, threadId, runId)).toBe(false);
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toContain("credential");
    yield* gate.submit(threadId, "turn", { ...request, revision }, sender);
    const retry = RunId.make("retry");
    yield* createRun(retry, 2);
    yield* gate.submit(
      threadId,
      "turn",
      {
        ...request,
        revision,
        runId: retry,
        messageId: MessageId.make("verification-fix:" + result.id),
      },
      sender,
    );
    expect(yield* gate.awaitTurn(projectId, threadId, retry)).toBe(false);
    expect(messages).toHaveLength(1);
    yield* fs.writeFileString(cwd + "/.git/diagnostic", "different failure");
    const final = RunId.make("different");
    yield* createRun(final, 3);
    yield* gate.submit(
      threadId,
      "turn",
      {
        ...request,
        revision,
        runId: final,
        messageId: MessageId.make("verification-fix:" + result.id),
      },
      sender,
    );
    expect(yield* gate.awaitTurn(projectId, threadId, final)).toBe(false);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toContain("different failure");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "skips an unchanged checkpoint and refuses a working directory outside the checkout",
  () =>
    Effect.gen(function* () {
      const { fs, cwd, gate, configure, request, run, wait, git } = yield* fixture();
      const revision = yield* configure([{ ...check, command: "exit 1" }]);
      const [input] = request.inputs;
      const job = yield* gate.submit(threadId, "turn", {
        ...request,
        revision,
        inputs: [{ ...input, baseline: input.ref }],
      });
      expect((yield* wait(job.id))?.status).toBe("skipped");
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.symlink(outside, cwd + "/linked");
      yield* configure([{ ...check, cwd: "linked", command: "touch escaped" }]);
      expect((yield* run()).status).toBe("blocked");
      expect(yield* fs.exists(outside + "/escaped")).toBe(false);
      yield* fs.remove(cwd + "/linked");
      yield* git("restore", "file");
      yield* configure([{ ...check, command: "" }]);
      expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
      expect((yield* gate.latest(threadId))?.status).toBe("blocked");
    }).pipe(Effect.provide(layer)),
);

it.effect("detects CI scripts statically and gives K2 its affected-package command", () =>
  Effect.gen(function* () {
    const { fs, cwd } = yield* fixture();
    yield* fs.makeDirectory(cwd + "/.github/workflows", { recursive: true });
    yield* fs.writeFileString(
      cwd + "/.github/workflows/test.yml",
      "steps:\n  - run: pnpm run test:ci --runInBand\n",
    );
    yield* fs.writeFileString(
      cwd + "/package.json",
      JSON.stringify({
        scripts: {
          "test:ci": "jest",
          test: "jest --watch",
          "check:changed": "node scripts/check-changed.ts",
        },
      }),
    );
    const detector = yield* Detector.StandardsDetector;
    expect((yield* detector.detect(projectId)).checks[0]?.command).toBe("vp run check:changed");
    expect(
      (yield* detector.detect(projectId, "TypeScript web")).checks.find((c) => c.name === "test")
        ?.command,
    ).toBe("pnpm run test:ci --runInBand");
  }).pipe(Effect.provide(layer)),
);

it.effect("never accepts a receipt earned on an uncommitted edit for the published commit", () =>
  Effect.gen(function* () {
    const { run, configure, gate, cwd, git, fs } = yield* fixture("approval-required");
    yield* configure([{ ...check, command: "git grep second -- file" }]);
    expect((yield* run()).status).toBe("verified");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    yield* git("restore", "file");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    yield* configure([check]);
    const job = yield* run();
    expect(job.status).toBe("verified");
    yield* fs.writeFileString(cwd + "/another", "pending");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    yield* git("add", "another");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("excludes separate nested repositories but still rejects ordinary untracked files", () =>
  Effect.gen(function* () {
    const { run, configure, gate, cwd, git, fs } = yield* fixture();
    yield* git("restore", "file");
    yield* git("init", "nested");
    yield* fs.writeFileString(cwd + "/nested/file", "other project");
    yield* configure([check]);
    const pass = yield* run();
    expect(pass.commit).toBe((yield* git("rev-parse", "HEAD")).stdout.trim());
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(pass.commit);
    yield* fs.writeFileString(cwd + "/extra", "untracked");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("a later failing fast check supersedes an older receipt on a clean commit", () =>
  Effect.gen(function* () {
    const { run, configure, gate, cwd, git, fs, request, wait } = yield* fixture();
    yield* git("commit", "-am", "second");
    const revision = yield* configure([externalFailure]);
    const pass = yield* run();
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(pass.commit);
    yield* fs.writeFileString(cwd + "/.git/fail", "fail");
    const turn = yield* gate.submit(threadId, "turn", { ...request, revision });
    expect((yield* wait(turn.id))?.status).toBe("failed");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    yield* fs.remove(cwd + "/.git/fail");
    expect(yield* gate.beforePr(projectId, threadId, cwd, "confirm")).toBe(false);
    expect((yield* gate.latest(threadId))?.id).toBe(turn.id);
  }).pipe(Effect.provide(layer)),
);

it.effect("validates a clean receipt without executing repository hooks or writing refs", () =>
  Effect.gen(function* () {
    const { run, configure, gate, cwd, git, fs } = yield* fixture("approval-required");
    yield* git("restore", "file");
    yield* configure([check]);
    yield* run();
    const marker = cwd + "/.git/executed";
    const hook = cwd + "/.git/hooks/reference-transaction";
    yield* fs.writeFileString(hook, "#!/bin/sh\necho hook >> .git/executed\n");
    yield* fs.chmod(hook, 0o755);
    yield* git("config", "hook.probe.command", "echo configured >> .git/executed");
    yield* git("config", "hook.probe.event", "reference-transaction");
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBeTruthy();
    expect(yield* fs.exists(marker)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("ignores approvals after a symlink retarget or a switch to an unrelated worktree", () =>
  Effect.gen(function* () {
    const { run, configure, cwd, git, fs } = yield* fixture();
    const sql = yield* SqlClient.SqlClient;
    const parent = yield* fs.makeTempDirectoryScoped();
    const link = parent + "/checkout";
    const other = parent + "/other";
    yield* git("clone", "-q", cwd, other);
    yield* fs.symlink(cwd, link);
    yield* sql`UPDATE projection_projects SET workspace_root=${link}`;
    yield* configure([{ ...check, command: "echo ran > .git/executed" }]);
    yield* fs.remove(link);
    yield* fs.symlink(other, link);
    expect((yield* run("agent")).status).toBe("blocked");
    yield* fs.remove(link);
    yield* fs.symlink(cwd, link);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',${other})`;
    expect((yield* run("agent")).status).toBe("blocked");
    expect(yield* fs.exists(other + "/.git/executed")).toBe(false);
    const linked = parent + "/linked";
    yield* git("worktree", "add", "-b", "linked", linked);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',${linked})`;
    yield* configure([check]);
    expect((yield* run("agent")).status).toBe("verified");
  }).pipe(Effect.provide(layer)),
);

it.effect.each(["fast", "expensive"] as const)(
  "skips an unchanged restricted turn with optional %s checks",
  (phase) =>
    Effect.gen(function* () {
      const { gate, request, configure, wait } = yield* fixture("approval-required");
      const revision = yield* configure([{ ...check, phase, required: false }]);
      const job = yield* gate.submit(threadId, "turn", {
        ...request,
        revision,
        inputs: [{ ...request.inputs[0], baseline: request.inputs[0].ref }],
      });
      expect(yield* gate.awaitTurn(projectId, threadId, runId)).toBe(true);
      expect((yield* wait(job.id))?.status).toBe("skipped");
    }).pipe(Effect.provide(layer)),
);

it.effect("invalidates a live badge when reviewed checks change", () =>
  Effect.gen(function* () {
    const { gate, run, configure } = yield* fixture();
    yield* configure([check]);
    const job = yield* run();
    const pull = yield* Stream.toPull(gate.subscribe(threadId));
    expect((yield* pull)[0]?.status).toBe("verified");
    yield* configure([{ ...check, command: "exit 3" }], false);
    expect((yield* gate.latest(threadId))?.status).toBe("stale");
    expect((yield* gate.get(threadId, job.id)).status).toBe("stale");
    expect((yield* pull)[0]).toMatchObject({ status: "stale", trusted: false });
    expect((yield* gate.rerun(threadId, job.id).pipe(Effect.flip)).reason).toBe("stale");
  }).pipe(Effect.provide(layer)),
);
it.effect.each([
  "exit 137",
  "exit 143",
  "node -e \"console.error('out of memory'); process.exitCode=1\"",
])("does not dispatch a repair after infrastructure termination (%s)", (command) =>
  Effect.gen(function* () {
    const { gate, request, configure } = yield* fixture();
    const revision = yield* configure([{ ...check, command }], true, 2);
    let sent = false;
    yield* gate.submit(
      threadId,
      "turn",
      { ...request, revision },
      {
        dispatch: () =>
          Effect.sync(() => {
            sent = true;
            return { sequence: 1, storedEvents: [] };
          }),
      },
    );
    expect(yield* gate.awaitTurn(projectId, threadId, runId)).toBe(false);
    expect(sent).toBe(false);
    expect((yield* gate.latest(threadId))?.status).toBe("unverified");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "checks the latest receipt across threads and allows a foreground caller to use a clean receipt",
  () =>
    Effect.gen(function* () {
      const { gate, configure, run, createRun, git, cwd, fs, createThread } = yield* fixture();
      yield* git("restore", "file");
      const other = ThreadId.make("other");
      yield* createThread(other);
      yield* configure([externalFailure]);
      const pass = yield* run();
      yield* createRun(RunId.make("foreground"), 2, true);
      expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(pass.commit);
      yield* fs.writeFileString(cwd + "/.git/fail", "fail");
      const failed = yield* gate.submit(other, "manual");
      expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
      expect((yield* gate.get(other, failed.id)).status).toBe("failed");
      expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps an on-demand job when a post-turn request has no applicable checks", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const observed = Layer.effect(
      Processes.ProcessRunner,
      Effect.gen(function* () {
        const process = yield* Processes.make();
        return Processes.ProcessRunner.of({
          run: (input) =>
            Deferred.succeed(ready, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(process.run(input)),
            ),
        });
      }),
    );
    yield* Effect.gen(function* () {
      const { gate, configure, request, wait } = yield* fixture();
      const revision = yield* configure([{ ...check, phase: "expensive" }]);
      const job = yield* gate.submit(threadId, "agent");
      yield* Deferred.await(ready);
      yield* gate.submit(threadId, "turn", { ...request, revision });
      expect((yield* gate.get(threadId, job.id)).status).toBe("checking");
      yield* Deferred.succeed(release, undefined);
      expect((yield* wait(job.id))?.status).toBe("verified");
    }).pipe(Effect.provide(testLayer(observed)));
  }),
);

it.effect.each(["assume-unchanged", "skip-worktree"])(
  "rejects a pass earned from hidden edits with --%s",
  (flag) =>
    Effect.gen(function* () {
      const { configure, gate, cwd, git, run } = yield* fixture();
      yield* configure([
        {
          ...check,
          command:
            "node -e \"process.exit(Number(require('fs').readFileSync('file','utf8') !== 'second'))\"",
        },
      ]);
      yield* git("update-index", "--" + flag, "file");
      const job = yield* run();
      expect(job.status).toBe("verified");
      expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
      yield* git("update-index", "--no-" + flag, "file");
      yield* git("restore", "file");
      expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
      expect((yield* gate.latest(threadId))?.status).toBe("failed");
    }).pipe(Effect.provide(layer)),
);

it.effect("uses the project directory for checks and the entire Git checkout for cleanliness", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, run, fs } = yield* fixture();
    const nested = cwd + "/nested";
    yield* fs.makeDirectory(nested);
    yield* fs.writeFileString(nested + "/project", "app");
    yield* git("add", "nested/project");
    yield* git("commit", "-am", "nested");
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE projection_projects SET workspace_root=${nested}`;
    yield* configure([{ ...check, command: "git ls-files --error-unmatch project" }]);
    const pass = yield* run();
    expect(pass.status).toBe("verified");
    expect(yield* gate.beforePr(projectId, undefined, nested)).toBe(pass.commit);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(pass.commit);
    const linked = (yield* fs.makeTempDirectoryScoped()) + "/linked";
    yield* git("worktree", "add", "-b", "linked", linked);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',${linked})`;
    expect(yield* gate.beforePr(projectId, undefined, linked)).toBe(false);
    expect(yield* gate.beforePr(projectId, threadId, linked)).toBe(pass.commit);
    yield* git("update-index", "--assume-unchanged", "file");
    yield* fs.writeFileString(cwd + "/file", "hidden");
    expect(yield* gate.beforePr(projectId, undefined, nested)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "orders cross-thread receipts by completion when an earlier turn waits for a writer",
  () =>
    Effect.gen(function* () {
      const { configure, gate, cwd, git, fs, createRun, createThread, request, wait } =
        yield* fixture();
      yield* git("commit", "-am", "second");
      const other = ThreadId.make("writer");
      const writer = RunId.make("writing");
      yield* createThread(other);
      yield* createRun(writer, 1, true, other);
      const revision = yield* configure([externalFailure]);
      const queued = yield* gate.submit(threadId, "turn", { ...request, revision });
      const pass = yield* gate.submit(other, "manual");
      expect((yield* wait(pass.id, other))?.status).toBe("verified");
      expect((yield* gate.get(threadId, queued.id)).status).toBe("queued");
      yield* fs.writeFileString(cwd + "/.git/fail", "fail");
      const run = yield* (yield* Threads.ProjectionStoreV2).getRun(other, writer);
      const now = yield* DateTime.now;
      yield* (yield* Events.EventSinkV2).write({
        events: [
          {
            type: "run.updated",
            threadId: other,
            id: EventId.make("done"),
            occurredAt: now,
            payload: { ...run!, status: "completed", completedAt: now },
          },
        ],
      });
      expect((yield* wait(queued.id))?.status).toBe("failed");
      expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
      yield* fs.remove(cwd + "/.git/fail");
      expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(
        (yield* git("rev-parse", "HEAD")).stdout.trim(),
      );
      expect((yield* gate.latest(threadId))?.status).toBe("verified");
    }).pipe(Effect.provide(layer)),
);

it.effect("a multi-repository turn can invalidate a primary receipt but cannot issue one", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, fs, run, request, wait, createRun } = yield* fixture();
    yield* git("commit", "-am", "second");
    yield* git("clone", "-q", cwd, "nested");
    const [primary] = request.inputs;
    const nested = cwd + "/nested";
    yield* (yield* Checkpoints.CheckpointStore).captureCheckpoint({
      cwd: nested,
      checkpointRef: primary.ref,
    });
    const inputs = [
      { ...primary, excludePaths: ["nested"] },
      { ...primary, cwd: nested, baseline: primary.ref },
    ];
    const revision = yield* configure([externalFailure]);
    const pass = yield* run();
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(pass.commit);
    yield* fs.writeFileString(cwd + "/.git/fail", "fail");
    const failed = yield* gate.submit(threadId, "turn", { ...request, revision, inputs });
    expect((yield* wait(failed.id))?.status).toBe("failed");
    expect((yield* gate.get(threadId, failed.id)).commit).toBe(pass.commit);
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    yield* fs.remove(cwd + "/.git/fail");
    const retry = RunId.make("retry");
    yield* createRun(retry, 2);
    const passed = yield* gate.submit(threadId, "turn", {
      ...request,
      runId: retry,
      revision,
      inputs,
    });
    expect((yield* wait(passed.id))?.status).toBe("verified");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(pass.commit);
    yield* fs.writeFileString(cwd + "/file", "dirty");
    yield* fs.writeFileString(cwd + "/.git/fail", "fail");
    const dirty = yield* run();
    expect(dirty.status).toBe("failed");
    expect(dirty.commit).toBeUndefined();
    yield* git("restore", "file");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects an old receipt when policy changes during the clean status read", () => {
  let onStatus: Effect.Effect<void> | undefined;
  const observed = Layer.effect(
    Git.GitVcsDriver,
    Effect.gen(function* () {
      const git = yield* Git.GitVcsDriver;
      return Git.GitVcsDriver.of({
        ...git,
        execute: (input) =>
          git
            .execute(input)
            .pipe(
              Effect.tap(() =>
                input.args.includes("status") && onStatus ? onStatus : Effect.void,
              ),
            ),
      });
    }),
  ).pipe(Layer.provide(Git.layer));
  return Effect.gen(function* () {
    const { configure, gate, cwd, git, run } = yield* fixture();
    yield* git("restore", "file");
    yield* configure([check]);
    const pass = yield* run();
    onStatus = configure([{ ...check, command: "exit 3" }]).pipe(
      Effect.map(() => {
        onStatus = undefined;
      }),
      Effect.orDie,
    );
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
    expect((yield* gate.get(threadId, pass.id)).status).toBe("stale");
    expect(yield* gate.latest(threadId)).toMatchObject({ status: "failed", completed: 1 });
  }).pipe(Effect.provide(testLayer(Processes.layer, observed)));
});

it.effect("supersedes a recovered queued job when another turn wins the active slot", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, run, request, wait } = yield* fixture();
    yield* git("commit", "-am", "second");
    const revision = yield* configure([check]);
    const store = yield* Store.VerificationStore;
    const seed = yield* run();
    yield* store.save({ ...seed, id: "recovered", status: "queued" });
    const activate = yield* Deferred.make<void>();
    yield* gate
      .recover({ dispatch: () => Effect.die("unexpected repair") })
      .pipe(Effect.provideService(ServerActivation, Deferred.await(activate)));
    const turn = yield* gate.submit(threadId, "turn", { ...request, revision });
    yield* Deferred.succeed(activate, undefined);
    expect((yield* wait(turn.id))?.status).toBe("verified");
    expect(yield* store.get(threadId, "recovered")).toMatchObject({
      status: "cancelled",
      supersededBy: turn.id,
    });
    expect(yield* store.open).toEqual([]);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(seed.commit);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "continues past optional infrastructure errors without losing diagnostics or repairing",
  () =>
    Effect.gen(function* () {
      const { configure, gate, cwd, git, request } = yield* fixture();
      yield* git("commit", "-am", "second");
      const revision = yield* configure(
        [
          ...[
            "exit 127",
            "exit 137",
            "exit 143",
            "node -e \"console.error('out of memory'); process.exitCode=1\"",
          ].map((command) => ({ ...check, command, required: false })),
          check,
        ],
        true,
        2,
      );
      const turn = yield* gate.submit(
        threadId,
        "turn",
        { ...request, revision },
        {
          dispatch: () => Effect.die("unexpected repair"),
        },
      );
      expect(yield* gate.awaitTurn(projectId, threadId, runId)).toBe(true);
      const job = yield* gate.get(threadId, turn.id);
      expect(job.status).toBe("verified");
      expect(job.results.map((c) => c.status)).toEqual([
        "unverified",
        "unverified",
        "unverified",
        "unverified",
        "verified",
      ]);
      expect((yield* gate.logs({ threadId, id: job.id, index: 3, offset: 0 })).text).toContain(
        "out of memory",
      );
      expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(job.commit);
    }).pipe(Effect.provide(layer)),
);

it.effect("preserves an optional spawn error and runs the next required check", () => {
  let fail = true;
  const observed = Layer.effect(
    Processes.ProcessRunner,
    Effect.gen(function* () {
      const process = yield* Processes.make();
      return Processes.ProcessRunner.of({
        run: (input) => {
          if (!fail) return process.run(input);
          fail = false;
          return new Processes.ProcessSpawnError({
            command: input.command,
            argumentCount: input.args.length,
            cause: new Error("spawn"),
          });
        },
      });
    }),
  );
  return Effect.gen(function* () {
    const { configure, gate, cwd, git, run } = yield* fixture();
    yield* git("restore", "file");
    yield* configure([{ ...check, required: false }, check]);
    const job = yield* run();
    expect(job.results.map((c) => c.status)).toEqual(["unverified", "verified"]);
    expect((yield* gate.logs({ threadId, id: job.id, index: 0, offset: 0 })).text).toContain(
      "ProcessSpawnError",
    );
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(job.commit);
  }).pipe(Effect.provide(testLayer(observed)));
});

it.effect("runs required expensive checks even after a failed optional fast phase", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, request, wait } = yield* fixture();
    yield* git("commit", "-am", "second");
    const revision = yield* configure([
      { ...check, command: "exit 1", required: false },
      { ...check, phase: "expensive" },
    ]);
    const turn = yield* gate.submit(threadId, "turn", { ...request, revision });
    expect((yield* wait(turn.id))?.status).toBe("failed");
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(
      (yield* git("rev-parse", "HEAD")).stdout.trim(),
    );
    expect(yield* gate.latest(threadId)).toMatchObject({ completed: 2, failed: 1 });
  }).pipe(Effect.provide(layer)),
);

it.effect("records expensive PR checks without blocking publication when strict is disabled", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git } = yield* fixture();
    yield* git("restore", "file");
    yield* configure([{ ...check, phase: "expensive", command: "exit 1" }], true, 0, false);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(true);
    expect(yield* gate.latest(threadId)).toMatchObject({ completed: 1, status: "failed" });
  }).pipe(Effect.provide(layer)),
);

it.effect("orders a failed check even when a later directory lookup aborts the job", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, fs, run } = yield* fixture();
    yield* git("restore", "file");
    yield* fs.makeDirectory(cwd + "/empty");
    yield* configure([externalFailure, { ...check, cwd: "empty" }]);
    const pass = yield* run();
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(pass.commit);
    yield* fs.writeFileString(cwd + "/.git/fail", "fail");
    yield* fs.remove(cwd + "/empty", { recursive: true });
    const failed = yield* run();
    expect(failed.results.map((result) => result.status)).toEqual(["failed", "unverified"]);
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect("skips a missing optional directory without losing a required result", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, run } = yield* fixture();
    yield* git("restore", "file");
    yield* configure([{ ...check, required: false, cwd: "missing" }, check]);
    const job = yield* run();
    expect(job.results.map((result) => result.status)).toEqual(["skipped", "verified"]);
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(job.commit);
  }).pipe(Effect.provide(layer)),
);

it.effect("recognizes a linked project with spaces in its path on Git before 2.36", () =>
  Effect.gen(function* () {
    const { cwd, git, fs } = yield* fixture();
    const linked = (yield* fs.makeTempDirectoryScoped()) + "/linked project\u00a0";
    yield* git("worktree", "add", "-b", "linked", linked);
    const driver = yield* Git.GitVcsDriver;
    const execute = driver.execute;
    using _oldGit = vi
      .spyOn(driver, "execute")
      .mockImplementation((input) =>
        execute(
          input.args.includes("worktree") && input.args.includes("-z")
            ? { ...input, args: [...input.args, "--unsupported"] }
            : input,
        ),
      );
    const runner = yield* Runner.VerificationRunner;
    const target = yield* fs.realPath(linked);
    expect(yield* runner.projectDirectory(yield* fs.realPath(cwd), target)).toBe(target);
  }).pipe(Effect.provide(layer)),
);

it.effect("checks a linked turn at the checkout root and runs in the nested project", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, fs, request, wait } = yield* fixture();
    const nested = cwd + "/nested";
    yield* fs.makeDirectory(nested);
    yield* fs.writeFileString(nested + "/project", "app");
    yield* git("add", "nested/project");
    yield* git("commit", "-am", "nested");
    const linked = (yield* fs.makeTempDirectoryScoped()) + "/linked";
    yield* git("worktree", "add", "-b", "linked", linked);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE projection_projects SET workspace_root=${nested}`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.worktreePath',${linked})`;
    const revision = yield* configure([
      { ...check, command: "git ls-files --error-unmatch project" },
    ]);
    const job = yield* gate.submit(threadId, "turn", {
      ...request,
      revision,
      inputs: [{ ...request.inputs[0], cwd: linked, ref: CheckpointRef.make("HEAD") }],
    });
    expect(yield* wait(job.id)).toMatchObject({ status: "verified", completed: 1 });
    expect(yield* gate.beforePr(projectId, undefined, linked)).toBe(
      (yield* git("rev-parse", "HEAD")).stdout.trim(),
    );
  }).pipe(Effect.provide(layer)),
);

const busyCheckout = Effect.fn("test.busyCheckout")(function* (cwd: string) {
  const runner = yield* Runner.VerificationRunner;
  const entered = yield* Deferred.make<void>();
  const release = yield* Deferred.make<void>();
  const waiting = yield* Deferred.make<void>();
  const { root } = yield* runner.checkout(yield* (yield* FileSystem.FileSystem).realPath(cwd));
  const lock = runner.withCheckout;
  yield* Effect.forkScoped(
    lock(root, Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))),
  );
  yield* Deferred.await(entered);
  const spy = vi
    .spyOn(runner, "withCheckout")
    .mockImplementation(<A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
      Deferred.succeed(waiting, undefined).pipe(Effect.andThen(lock(key, effect))),
    );
  yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
  return { release, waiting };
});

it.effect("rechecks strict policy when an advisory PR waits for the checkout", () =>
  Effect.gen(function* () {
    const { configure, gate, cwd, git, createRun } = yield* fixture();
    yield* git("restore", "file");
    const checks = [{ ...check, phase: "expensive", command: "exit 1" }] as const;
    yield* configure(checks, true, 0, false);
    const { release, waiting } = yield* busyCheckout(cwd);
    const pr = yield* Effect.forkChild(gate.beforePr(projectId, threadId, cwd));
    yield* Deferred.await(waiting);
    yield* createRun(RunId.make("foreground"), 2, true);
    yield* configure(checks);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(pr)).toBe(false);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "an active advisory caller returns without waiting for another project's checkout lock",
  () =>
    Effect.gen(function* () {
      const { configure, gate, cwd, createRun, fs } = yield* fixture();
      const nested = cwd + "/nested";
      yield* fs.makeDirectory(nested);
      yield* (yield* SqlClient.SqlClient)`UPDATE projection_projects SET workspace_root=${nested}`;
      yield* configure([{ ...check, phase: "expensive" }], true, 0, false);
      yield* createRun(RunId.make("foreground"), 2, true);
      const { waiting } = yield* busyCheckout(cwd);
      const result = yield* Effect.raceFirst(
        gate.beforePr(projectId, threadId, nested),
        Deferred.await(waiting),
      );
      expect(result).toBe(true);
    }).pipe(Effect.provide(layer)),
);
