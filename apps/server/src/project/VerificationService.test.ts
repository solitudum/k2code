import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import {
  AuthSessionId,
  CheckpointRef,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type RuntimeMode,
  type VerificationCheck,
  verificationActive,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Checkpoints from "../checkpointing/CheckpointStore.ts";
import * as Config from "../config.ts";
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
import * as Verification from "./VerificationService.ts";
import * as Store from "./VerificationStore.ts";

const testLayer = (processLayer = Processes.layer) =>
  Layer.mergeAll(Verification.layer, Writes.layer, Detector.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Projects.layer,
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
  command: "printf ok",
  phase: "fast",
  required: true,
  cwd: ".",
  timeoutSeconds: 300,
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
  yield* threads.apply({
    threadId,
    occurredAt: now,
    id: EventId.make("run"),
    type: "run.created",
    payload: {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId,
      modelSelection,
      providerThreadId,
      userMessageId: messageId,
      rootNodeId: null,
      activeAttemptId: null,
      status: "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  const configure = Effect.fn("test.configure")(function* (
    checks: readonly VerificationCheck[],
    trust = true,
    retryLimit: 0 | 1 | 2 = 0,
  ) {
    yield* writes.save(
      {
        projectId,
        revision: (yield* standards.get(projectId)).revision,
        change: { type: "configure", verification: { checks, strict: true, retryLimit }, trust },
      },
      AuthSessionId.make("owner"),
    );
    return (yield* standards.get(projectId)).revision;
  });
  const wait = (id: string) =>
    gate.subscribe(threadId).pipe(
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
  return { cwd, gate, configure, run, wait, request, fs, createThread };
});
it.effect("compares real checkpoint trees, runs only fast checks and blocks stale PR results", () =>
  Effect.gen(function* () {
    const { gate, request, configure, wait, cwd, fs } = yield* fixture();
    const revision = yield* configure([check, { ...check, phase: "expensive", command: "exit 9" }]);
    const job = yield* gate.submit(threadId, "turn", { ...request, revision });
    expect(yield* wait(job.id)).toMatchObject({ status: "verified", total: 1 });
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(false);
    expect((yield* gate.latest(threadId))?.failed).toBe(1);
    yield* configure([{ ...check, command: "test -f file" }]);
    expect(yield* gate.beforePr(projectId, threadId, cwd)).toBe(true);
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
    const { run, configure, gate, cwd } = yield* fixture("approval-required");
    yield* configure([check]);
    expect((yield* run("agent")).status).toBe("blocked");
    const job = yield* run();
    expect(job.status).toBe("verified");
    expect(yield* gate.beforePr(projectId, undefined, cwd)).toBe(true);
    yield* configure(
      [{ ...check, command: "printf 'TOKEN=xyz123\\n'; printf '%20000s' x" }],
      false,
    );
    const logs = yield* run();
    const page = yield* gate.logs({ threadId, id: logs.id, index: 0, offset: 0 });
    expect(page.text).not.toContain("xyz123");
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
    yield* configure([{ ...check, command: "printf changed > file" }]);
    const job = yield* run();
    expect(job.status).toBe("stale");
    const store = yield* Store.VerificationStore;
    yield* store.save({ ...job, id: "running", status: "checking" });
    const revision = yield* configure([check]);
    yield* store.save({
      ...job,
      id: "waiting",
      revision,
      status: "queued",
      results: [{ ...job.results[0]!, status: "queued", command: "printf ok" }],
    });
    yield* gate.recover({ dispatch: () => Effect.die("unexpected repair") });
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
      const ready = yield* Deferred.make<number>();
      const observed = Layer.effect(
        Processes.ProcessRunner,
        Effect.gen(function* () {
          const process = yield* Processes.make();
          return Processes.ProcessRunner.of({
            run: (input) =>
              process.run(
                input.command !== "/bin/sh"
                  ? input
                  : {
                      ...input,
                      onStdoutChunk: (chunk) =>
                        Deferred.doneUnsafe(
                          ready,
                          Exit.succeed(Number(new TextDecoder().decode(chunk))),
                        ),
                    },
              ),
          });
        }),
      );
      yield* Effect.gen(function* () {
        const other = ThreadId.make("other");
        const { gate, configure, createThread } = yield* fixture();
        yield* createThread(other);
        yield* configure([{ ...check, command: "sh -c 'echo $$; exec sleep 60' & wait" }]);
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
    const { gate, configure, request, run } = yield* fixture();
    const fail = { ...check, command: "printf 'TOKEN=%s\\n' secret; exit 1" };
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
    expect(messages[0]).not.toContain("TOKEN=secret\n");
    yield* gate.submit(threadId, "turn", { ...request, revision }, sender);
    expect(messages).toHaveLength(1);
    const job = yield* gate.get(threadId, result.id);
    yield* (yield* Store.VerificationStore).save({ ...job, attempt: 1, previousFailure: "0" });
    yield* gate.fix(sender, threadId, result.id, true);
    expect(messages).toHaveLength(1);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "skips an unchanged checkpoint and refuses a working directory outside the checkout",
  () =>
    Effect.gen(function* () {
      const { fs, cwd, gate, configure, request, run, wait } = yield* fixture();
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
