import { assert, it } from "@effect/vitest";
import { maintenanceDefaults, resetMaintenance } from "@t3tools/shared/maintenance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { currentRecipeValues, renderRecipe } from "@t3tools/contracts/recipe";
import type { ScheduledTaskListResult } from "@t3tools/contracts/scheduledTask";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Recipes from "../recipes/RecipeService.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { continueRestartedRun } from "./RestartContinuation.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

const projectId = ProjectId.make("project:launch-test");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const codexAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

interface LaunchFixtureOptions {
  readonly workspaceRoot: string;
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly taskFolders?: Layer.Layer<TaskFolders.TaskFolders>;
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
}

const makeLaunchFixture = (options: LaunchFixtureOptions) => {
  const project = {
    id: projectId,
    title: "Project",
    workspaceRoot: options.workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: modelSelection,
    defaultThreadEnvMode: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-06-20T00:00:00.000Z",
    updatedAt: "2026-06-20T00:00:00.000Z",
    deletedAt: null,
  } as const;

  const setupCalls: Array<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput> = [];
  const base = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-launch-test-",
    name: "thread-launch",
    baseDir: options.workspaceRoot,
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
    ...(options.serverSettings === undefined ? {} : { settings: options.serverSettings }),
  });
  const overrides = Layer.mergeAll(
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (service) =>
        ProjectService.ProjectService.of({
          ...service,
          getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
          getByWorkspaceRoot: () => Effect.succeedSome(project),
        }),
      ),
    ),
    Layer.succeed(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        runForThread: (input) => {
          setupCalls.push(input);
          return options.runSetup?.(input) ?? Effect.succeed({ status: "no-script" as const });
        },
      }),
    ),
    Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (service) =>
        TextGeneration.TextGeneration.of({
          ...service,
          generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
          generateBranchName:
            options.generateBranchName ?? (() => Effect.succeed({ branch: "generated-branch" })),
        }),
      ),
    ),
    options.taskFolders ??
      layerTaskFoldersWithGit({
        workspaceRoot: options.workspaceRoot,
        trackedFolders: [],
        thread: null,
      }).pipe(Layer.orDie),
    Layer.effect(
      ManagedProjectFolders.ManagedProjectFolders,
      Effect.map(ManagedProjectFolders.ManagedProjectFolders, (service) =>
        ManagedProjectFolders.ManagedProjectFolders.of({
          ...service,
          scratchRoot: Effect.succeedNone,
          settledScratchRoot: Effect.succeedNone,
          isScratchProject: () => Effect.succeed(false),
          folderForThread: () => Effect.succeedNone,
          namedProjectsRoot: "/projects",
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(Layer.provideMerge(overrides));
  return {
    setupCalls,
    layer: Layer.merge(layerLaunch, EffectOutbox.layer.pipe(Layer.provide(overrides))),
  };
};

const makeGitRepo = Effect.fn("launchTest.makeGitRepo")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const repo = path.join(tmp, "repo");
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "launch@example.test"],
    ["config", "user.name", "Launch"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "launch-test", cwd: repo, args });
  }
  return { tmp, repo, git };
});

const withGitRepo = <A, E>(
  prefix: string,
  run: (ctx: {
    readonly tmp: string;
    readonly repo: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const ctx = yield* makeGitRepo(prefix);
    return yield* run(ctx);
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

function launchInput(options: {
  readonly command: string;
  readonly thread?: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchInput["workspaceStrategy"];
}): ThreadLaunch.ThreadLaunchInput {
  return {
    commandId: CommandId.make(options.command),
    ...(options.thread === undefined ? {} : { threadId: ThreadId.make(options.thread) }),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: options.workspace ?? { type: "root" },
    ...(options.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${options.command}:message`),
            text: options.message,
            attachments: [],
          },
        }),
    createdBy: "user",
    creationSource: "web",
  };
}

const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const initial = yield* threads.getThreadProjection(threadId);
    const initialStatus = initial.runs[0]?.status;
    if (
      initialStatus === "starting" ||
      initialStatus === "failed" ||
      initialStatus === "cancelled"
    ) {
      return initial;
    }
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter((stored) => {
        if (stored.event.type !== "run.updated") return false;
        const status = stored.event.payload.status;
        return status === "starting" || status === "failed" || status === "cancelled";
      }),
      Stream.take(1),
      Stream.runDrain,
    );
    return yield* threads.getThreadProjection(threadId);
  });

it.live("bounds concurrent first launches to one thread per command and replays idempotently", () =>
  withGitRepo("launch-concurrent-", ({ repo }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const reviewPullRequest = {
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url: "https://github.com/acme/app/pull/42",
        };
        const request = {
          reviewPullRequest,
          ...launchInput({
            command: "command:launch:concurrent",
            message: "Race me",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        };
        const results = yield* Effect.all(
          [launches.launch(request).pipe(Effect.exit), launches.launch(request).pipe(Effect.exit)],
          { concurrency: "unbounded" },
        );
        const winner = results.find(Exit.isSuccess);
        assert.isDefined(winner);
        const threadId = winner!.value.threadId;
        for (const result of results) {
          if (Exit.isSuccess(result)) {
            assert.equal(result.value.threadId, threadId);
            continue;
          }
          const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
          assert.equal(error._tag, "ThreadLaunchError");
          const retried = yield* launches.launch(request);
          assert.equal(retried.threadId, threadId);
        }

        const replayed = yield* launches.launch(request);
        assert.equal(replayed.threadId, threadId);

        const listed = yield* threads.listProjectThreads({
          projectId,
          includeSubagents: false,
        });
        assert.equal(listed.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(projection.thread.pullRequests, [
          {
            ...reviewPullRequest,
            source: "agent",
            reviewTarget: true,
            linkedAt: DateTime.formatIso(projection.thread.createdAt),
            snapshot: null,
            stack: null,
          },
        ]);
        assert.equal(projection.messages.length, 1);
        assert.equal(projection.runs.length, 1);
        yield* Deferred.await(setupEntered);
        assert.equal(fixture.setupCalls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
        const settled = yield* preparationSettled(threadId);
        assert.equal(settled.runs[0]?.status, "starting");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a client without a base can launch in a plain folder but must choose a branch in a Git repository",
  () =>
    withGitRepo("launch-check-project-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const plain = (yield* Path.Path).join(tmp, "plain");
        yield* fs.makeDirectory(plain);
        const request = { projectId, workspaceStrategy: { type: "worktree" } } as const;
        const resolve = Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy(request),
        );
        assert.deepEqual(
          yield* resolve.pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: plain }).layer)),
          { type: "root" },
        );
        const error = yield* resolve.pipe(
          Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer),
          Effect.flip,
        );
        assert.instanceOf(error, ThreadLaunch.ThreadLaunchBaseRefRequiredError);
        const selected = yield* Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy({
            projectId,
            workspaceStrategy: {
              type: "worktree",
              plainProjectBaseRef: "release",
              repositories: [{ path: repo }],
            },
          }),
        ).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: tmp }).layer));
        assert.deepEqual(selected, {
          type: "worktree",
          baseRef: "release",
          repositories: [{ path: repo }],
        });
      }),
    ),
);

it.live("an agent's launch never starts work above the modes it asks for", () =>
  withGitRepo("launch-mode-ceiling-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const created = yield* launches.launch(
        launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
      );
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: "command:launch:narrowed-retry",
            thread: "thread:narrowed",
            message: "Run this",
          }),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadLaunchError");
      if (failed._tag === "ThreadLaunchError") {
        assert.equal(failed.operation, "dispatch-message");
      }
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(projection.runs.length, 0);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live("a run asked for a result stores what its agent submits once it fits the schema", () =>
  withGitRepo("launch-output-schema-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo, runSetup: () => Effect.never });
    const outputSchema = {
      type: "object",
      properties: { verdict: { enum: ["merge", "fix-first"] } },
      required: ["verdict"],
    };
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:output:launch",
        thread: "thread:output",
        message: "Review it",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch({
        ...input,
        initialMessage: { ...input.initialMessage!, outputSchema },
      });
      const submit = (command: string, json: string) =>
        threads.submitRunOutput({
          threadId: launched.threadId,
          commandId: CommandId.make(command),
          json,
        });

      const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
      assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
      const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
      assert.include(unparsed.message, "not valid JSON");

      const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
      const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
        (run) => run.id === accepted.runId,
      );
      assert.deepStrictEqual(stored?.outputSchema, outputSchema);
      assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

      // Asking for a structured result queues instead of steering into an active run.
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:output:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:next"),
        text: "Review it again",
        attachments: [],
        mode: "steer",
        outputSchema,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(next.delivery, "queued");
      assert.deepStrictEqual(next.run.outputSchema, outputSchema);
      assert.isUndefined(next.run.output);

      const unusable = yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make("command:output:unusable"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:output:unusable"),
          text: "Review it again",
          attachments: [],
          mode: "queue",
          outputSchema: { $ref: "#/$defs/Missing" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(unusable));
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "a worktree launch runs setup scripts and layout commands only with full-access permission",
  () =>
    withGitRepo("launch-layout-auth-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ran = path.join(tmp, "ran");
        yield* fs.writeFileString(
          path.join(repo, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        );
        const state: TaskFoldersTestState = {
          workspaceRoot: repo,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(repo, { prefix: "t3-launch-layout-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );
        const readRan = fs.readFileString(ran).pipe(Effect.orElseSucceed(() => ""));

        yield* Effect.gen(function* () {
          yield* approveLayoutCommands;
          const fixture = makeLaunchFixture({
            workspaceRoot: repo,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const threads = yield* ThreadManagement.ThreadManagementService;

            // Link below full access is refused before running the layout command.
            const limitedLink = yield* launches.launch({
              ...launchInput({
                command: "launch:limited-link",
                thread: "thread:limited-link",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/limited-link" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "auto-accept-edits",
              },
            });
            const limitedResult = yield* preparationSettled(limitedLink.threadId);
            assert.equal(limitedResult.runs[0]?.status, "failed");
            assert.isNull(limitedResult.thread.worktreePath);
            assert.equal(yield* readRan, "");

            // Agent asker below full access is also refused even when requesting full-access child.
            const askerId = ThreadId.make("thread:asker-auto");
            yield* threads.dispatch({
              type: "thread.create",
              commandId: CommandId.make("asker:auto"),
              threadId: askerId,
              projectId,
              title: "Asker",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const belowInput = launchInput({
              command: "launch:below-asker",
              thread: "thread:below-asker",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/below-asker" },
            });
            const below = yield* launches.launch({
              ...belowInput,
              initialMessage: { ...belowInput.initialMessage!, senderThreadId: askerId },
              createdBy: "agent",
              creationSource: "mcp",
            });
            assert.equal((yield* preparationSettled(below.threadId)).runs[0]?.status, "failed");
            assert.equal(yield* readRan, "");

            // Full-access link runs both the approved layout command and setup script.
            const full = yield* launches.launch({
              ...launchInput({
                command: "launch:full",
                thread: "thread:full",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/full" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "full-access",
              },
            });
            const fullSettled = yield* preparationSettled(full.threadId);
            assert.equal(fullSettled.runs[0]?.status, "starting");
            assert.equal(yield* readRan, "create\n");
            assert.equal(fixture.setupCalls.length, 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live("a plain worktree checkout skips project setup scripts for links below full access", () =>
  withGitRepo("launch-plain-setup-auth-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const limited = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-limited",
          thread: "thread:plain-limited",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-limited" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      });
      assert.equal((yield* preparationSettled(limited.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 0);

      const full = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-full",
          thread: "thread:plain-full",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-full" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "full-access",
        },
      });
      assert.equal((yield* preparationSettled(full.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.setupCalls.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "cancels tracked worktree setup before provider work is released and cleans up the worktree",
  () =>
    withGitRepo("launch-cancel-setup-", ({ repo, git }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const input = launchInput({
            command: "command:launch:cancel-setup",
            thread: "thread:cancel-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          });
          const launched = yield* launches.launch(input);
          yield* Deferred.await(setupEntered);
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
          assert.isTrue(yield* tracker.cancel(launched.threadId));
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.isNull(projection.thread.worktreePath);
          assert.isEmpty(
            yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
          );
          assert.notInclude(yield* git.listLocalBranchNames(repo), "generated-branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live.each([
  // The agent already works in the worktree, so its packages must still finish installing.
  {
    name: "leaves a background setup script running",
    holdsAgent: false,
    expected: { phase: "done", script: "done", keepsWorktree: true },
  },
  {
    name: "cancels a setup script the agent waits for",
    holdsAgent: true,
    expected: { phase: "cancelled", script: "skipped", keepsWorktree: false },
  },
])("Stop $name", ({ holdsAgent, expected }) =>
  withGitRepo("launch-stop-setup-", ({ repo }) =>
    Effect.gen(function* () {
      const scriptStarted = yield* Deferred.make<void>();
      const scriptExited = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: ({ worktreePath }) =>
          Effect.succeed({
            status: "started" as const,
            scriptId: "install",
            scriptName: "Install",
            scriptCommand: "npm install",
            terminalId: "setup-install",
            cwd: worktreePath,
            async: !holdsAgent,
            completion: Deferred.succeed(scriptStarted, undefined).pipe(
              Effect.andThen(Deferred.await(scriptExited)),
              Effect.as({ exitCode: 0, durationMs: 0 }),
            ),
          }),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const { threadId, projection } = yield* launches.launch(
          launchInput({
            command: "command:launch:stop-setup",
            thread: "thread:stop-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        yield* Deferred.await(scriptStarted);
        if (!holdsAgent) {
          assert.equal((yield* preparationSettled(threadId)).runs[0]?.status, "starting");
        }
        yield* threads.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("command:stop-setup"),
          threadId,
          runId: projection.runs[0]!.id,
        });
        yield* threads.streamStoredEventsFrom({ threadId }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "run.updated" &&
              (event.payload.status === "interrupted" || event.payload.status === "cancelled"),
          ),
          Stream.runHead,
        );
        if (!holdsAgent) yield* Deferred.succeed(scriptExited, undefined);
        const setup = yield* tracker.stream({ threadId }).pipe(
          Stream.filter((snapshot) => snapshot !== null && snapshot.phase !== "running"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        yield* tracker.awaitWorkspaceRelease(threadId);
        const { thread } = yield* threads.getThreadProjection(threadId);
        assert.deepEqual(
          {
            phase: setup!.phase,
            script: setup!.stages.find((stage) => stage.id === "setup-script")!.status,
            keepsWorktree: thread.worktreePath !== null,
          },
          expected,
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

const launchInExistingTaskFolder = <E>(
  prefix: string,
  run: (folder: {
    readonly projectPath: string;
    readonly api: string;
    readonly branch: string;
    readonly current: (cwd: string) => Effect.Effect<string>;
  }) => Effect.Effect<
    void,
    E,
    ThreadLaunch.ThreadLaunchService | ThreadManagement.ThreadManagementService
  >,
) =>
  withGitRepo(prefix, ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({ operation: "launch-test", cwd: repo, args: ["clone", repo, "api"] });
      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const folders = yield* TaskFolders.TaskFolders;
        const branch = "t3/aaaa1111";
        const plan = yield* folders.plan({ projectId });
        assert(plan !== null);
        const { taskFolder } = yield* folders.create({
          plan,
          branch,
          projectStart: { refName: "main", baseRefName: "main" },
          startFromOrigin: false,
          projectCommands: "permitted",
        });
        const current = (cwd: string) =>
          git.execute({ operation: "launch-test", cwd, args: ["branch", "--show-current"] }).pipe(
            Effect.map(({ stdout }) => stdout.trim()),
            Effect.orDie,
          );
        yield* run({
          projectPath: taskFolder.projectPath,
          api: taskFolder.repositories[0]!.worktreePath,
          branch,
          current,
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

it.live("an existing task folder moves every checkout and its threads to the new branch", () =>
  launchInExistingTaskFolder("launch-existing-folder-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const siblingId = ThreadId.make("thread:api-sibling");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("sibling:create"),
        threadId: siblingId,
        projectId,
        title: "API",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch,
        worktreePath: api,
        createdBy: "user",
        creationSource: "web",
      });
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-folder",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: projectPath, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(projectPath), "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(
        (yield* threads.getThreadProjection(siblingId)).thread.branch,
        "generated-branch",
      );
    }),
  ),
);

it.live("a thread on one checkout of a task folder renames only that checkout", () =>
  launchInExistingTaskFolder("launch-existing-nested-", ({ projectPath, api, branch, current }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:existing-nested",
          message: "Start",
          workspace: { type: "existing_worktree", worktreePath: api, branch },
        }),
      );
      const settled = yield* preparationSettled(launched.threadId);
      assert.equal(settled.thread.branch, "generated-branch");
      assert.equal(yield* current(api), "generated-branch");
      assert.equal(yield* current(projectPath), branch);
    }),
  ),
);

it.live("a chosen thread or task title names the branch without asking a model", () =>
  withGitRepo("launch-title-branch-", ({ repo }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const workspace = { type: "worktree", baseRef: "main" } as const;
      const launch = Effect.fnUntraced(function* (name: string, title: string) {
        const launched = yield* launches.launch({
          ...launchInput({
            command: `command:launch:${name}`,
            thread: `thread:${name}`,
            message: "Fix the login redirect",
            workspace,
          }),
          title,
          titleRenamed: true,
        });
        return yield* preparationSettled(launched.threadId);
      });
      const parent = yield* launch("first", "Expired sessions");
      assert.equal(parent.thread.branch, "t3/expired-sessions");
      assert.equal(
        (yield* launch("second", "Expired sessions")).thread.branch,
        "t3/expired-sessions-1",
      );
      // The start of the prompt was not chosen, so the model still names it.
      assert.equal((yield* launch("prompt", "Fix the login")).thread.branch, "generated-branch");

      const delegate = Effect.fnUntraced(function* (name: string, title?: string) {
        const run = parent.runs[0]!;
        const commandId = CommandId.make(`command:delegate:${name}`);
        const { storedEvents } = yield* threads.dispatch({
          type: "delegated_task.request",
          commandId,
          parentThreadId: parent.thread.id,
          parentRunId: run.id,
          parentNodeId: run.rootNodeId!,
          task: "Check how long a session lasts",
          ...(title === undefined ? {} : { title }),
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          workspaceStrategy: workspace,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const child = storedEvents.flatMap(({ event }) =>
          event.type === "run.created" ? [event.payload] : [],
        )[0]!;
        yield* launches.prepareRun({ commandId, threadId: child.threadId, runId: child.id });
        return (yield* preparationSettled(child.threadId)).thread.branch;
      });
      assert.equal(yield* delegate("titled", "Session length"), "t3/session-length");
      assert.equal(yield* delegate("untitled"), "generated-branch-1");
    }).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer)),
  ),
);

it.live("a custom generated branch name that is taken gets a free suffix", () =>
  withGitRepo("launch-custom-taken-", ({ repo, git }) =>
    Effect.gen(function* () {
      yield* git.execute({
        operation: "launch-test",
        cwd: repo,
        args: ["branch", "generated-branch"],
      });
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        serverSettings: { branchNamingMode: "custom" },
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const launched = yield* launches.launch(
          launchInput({
            command: "command:launch:custom-taken",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          }),
        );
        const settled = yield* preparationSettled(launched.threadId);
        assert.equal(settled.runs[0]?.status, "starting");
        assert.equal(settled.thread.branch, "generated-branch-1");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live("refuses a new worktree whose explicit branch already exists", () =>
  withGitRepo("launch-branch-exists-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const temporaryBranch = "t3code/0b5e7a1c-3f2d-4e8a-9b6c-1d2e3f4a5b6c";
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "launch-test", cwd: repo, args });
      yield* command(["branch", "feature/idle"]);
      yield* command(["branch", temporaryBranch]);
      yield* command(["tag", "refs/heads/feature/tagged"]);
      yield* command(["worktree", "add", "-b", "feature/taken", `${tmp}/taken`]);

      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const check = (branch: string, baseRef = "main") =>
          launches
            .checkWorktreeBase({
              projectId,
              workspaceStrategy: { type: "worktree", baseRef, branch },
            })
            .pipe(
              Effect.match({
                onSuccess: () => [branch, "accepted"],
                onFailure: (error) => [branch, error._tag],
              }),
            );
        assert.deepEqual(
          yield* Effect.forEach(
            ["feature/idle", "feature/taken", temporaryBranch, "feature/fresh", "feature/tagged"],
            (branch) => check(branch),
          ),
          [
            ["feature/idle", "ThreadLaunchBranchExistsError"],
            ["feature/taken", "ThreadLaunchBranchExistsError"],
            [temporaryBranch, "ThreadLaunchBranchExistsError"],
            ["feature/fresh", "accepted"],
            ["feature/tagged", "accepted"],
          ],
        );
        assert.deepEqual(yield* check("feature/taken", ":/initial"), [
          "feature/taken",
          "ThreadLaunchBranchExistsError",
        ]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a worktree child of a thread at the root of a plain folder with more than 8 repositories gets a checkout",
  () =>
    withGitRepo("launch-child-many-repos-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: 9 }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: repositories.map((repository) => ({
            path: repository,
            name: path.basename(repository),
          })),
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-many-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            // delegate_task has no way to name repositories, so a parent at the project root
            // must still get a worktree child that holds some of them.
            const exit = yield* Effect.exit(
              launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
            assert.isTrue(Exit.isSuccess(exit), String(exit));
            assert.deepStrictEqual(
              Exit.isSuccess(exit) ? exit.value?.map((repository) => repository.path) : null,
              repositories,
            );
            // A layout command chooses its own checkouts from an empty selection.
            yield* fs.writeFileString(
              path.join(umbrella, "t3.json"),
              JSON.stringify({ worktreeLayout: { create: "true" } }),
            );
            assert.isUndefined(
              yield* launches.childWorktreeRepositories({ projectId, parentWorktreePath: null }),
            );
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live(
  "a worktree child of a root thread with more than 8 discovered repositories skips a broken one",
  () =>
    withGitRepo("launch-child-broken-", ({ tmp, git }) =>
      Effect.gen(function* () {
        const count = 9;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const umbrella = path.join(tmp, "umbrella");
        const repositories = Array.from({ length: count }, (_, index) =>
          path.join(umbrella, `repo${index + 1}`),
        );
        for (const repository of repositories) {
          yield* fs.makeDirectory(repository, { recursive: true });
          for (const args of [
            ["init", "-b", "main"],
            ["config", "user.email", "launch@example.test"],
            ["config", "user.name", "Launch"],
            ["commit", "--allow-empty", "-m", "initial"],
          ]) {
            yield* git.execute({ operation: "launch-test", cwd: repository, args });
          }
        }
        // Make one auto-discovered nested repository unable to create a worktree.
        yield* fs.writeFileString(path.join(repositories.at(-1)!, ".git", "worktrees"), "");
        const state: TaskFoldersTestState = {
          workspaceRoot: umbrella,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(umbrella, { prefix: "t3-launch-broken-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );

        yield* Effect.gen(function* () {
          const taskFolders = yield* TaskFolders.TaskFolders;
          const fixture = makeLaunchFixture({
            workspaceRoot: umbrella,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, taskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const childRepositories = yield* launches.childWorktreeRepositories({
              projectId,
              parentWorktreePath: null,
            });
            const launched = yield* launches.launch({
              ...launchInput({
                command: "launch:child-broken",
                thread: "thread:child-broken",
                message: "Start",
                workspace: {
                  type: "worktree",
                  baseRef: "HEAD",
                  // As delegate_task passes them for a parent at the project root.
                  ...(childRepositories === undefined
                    ? {}
                    : { repositories: childRepositories, discoveredOptional: true }),
                },
              }),
              createdBy: "agent",
              creationSource: "mcp",
            });
            const settled = yield* preparationSettled(launched.threadId);
            assert.equal(settled.runs[0]?.status, "starting");
            const worktreePath = settled.thread.worktreePath;
            assert(worktreePath !== null);
            const createdFolder = yield* taskFolders.find(worktreePath);
            assert.lengthOf(createdFolder?.repositories ?? [], count - 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

const reviewRecipe = {
  name: "Review",
  template: "Review",
  description: "",
  variables: [],
  projectId,
  modelSelection,
  runtimeMode: "approval-required",
  interactionMode: "default",
  workspaceStrategy: { type: "root" },
} as const;

const otherProjectId = ProjectId.make("project:launch-other");
const recipeProject = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: modelSelection,
  defaultThreadEnvMode: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-06-20T00:00:00.000Z",
  updatedAt: "2026-06-20T00:00:00.000Z",
  deletedAt: null,
} as const;
const otherRecipeProject = {
  ...recipeProject,
  id: otherProjectId,
  title: "Other",
  workspaceRoot: "/other-repo",
} as const;
const claudeModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus-5-5",
} as const;
const worktreeStrategy = { type: "worktree", baseRef: "main", startFromOrigin: true } as const;

function scheduledTaskInput(id: string, targetProjectId: ProjectId) {
  return {
    id: ScheduledTaskId.make(id),
    title: "Daily summary",
    prompt: "Summarize the day.",
    enabled: false,
    schedule: { type: "interval" as const, everyMs: 60_000 },
    projectId: targetProjectId,
    threadId: null,
    workspaceStrategy: worktreeStrategy,
    modelSelection,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
  };
}

function recipeLayer(remoteHead: string | null = "main") {
  const base = McpToolkitSupport.makeMcpTestSupportLayer({
    prefix: "t3-launch-recipes-",
    name: "thread-launch-recipes",
    adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([codexAdapter]),
    providerRegistry: ProviderRegistryMock.layer([
      {
        instanceId: modelSelection.instanceId,
        driver: codexAdapter.driver,
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: recipeProject.createdAt,
        models: [
          {
            slug: modelSelection.model,
            aliases: ["review-alias"],
            name: "Codex",
            isCustom: false,
            capabilities: {
              optionDescriptors: [
                {
                  id: "effort",
                  label: "Effort",
                  type: "select",
                  options: [{ id: "high", label: "High" }],
                },
                { id: "fast", label: "Fast", type: "boolean" },
              ],
            },
          },
        ],
        skills: [],
        slashCommands: [],
      },
    ]),
  });
  const overrides = Layer.mergeAll(
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (service) =>
        ProjectService.ProjectService.of({
          ...service,
          getById: (requestedId) =>
            Effect.succeed(
              requestedId === projectId
                ? Option.some(recipeProject)
                : requestedId === otherProjectId
                  ? Option.some(otherRecipeProject)
                  : Option.none(),
            ),
        }),
      ),
    ),
    Layer.effect(
      CheckpointStore.CheckpointStore,
      Effect.map(CheckpointStore.CheckpointStore, (service) =>
        CheckpointStore.CheckpointStore.of({
          ...service,
          isGitRepository: () => Effect.succeed(true),
        }),
      ),
    ),
    Layer.effect(
      GitWorkflow.GitWorkflowService,
      Effect.map(GitWorkflow.GitWorkflowService, (service) =>
        GitWorkflow.GitWorkflowService.of({
          ...service,
          repositoryRoot: () => Effect.succeed(recipeProject.workspaceRoot),
          createWorktree: (input) =>
            Effect.succeed({
              worktree: {
                path: "/repo-worktrees/feature",
                refName: input.newRefName,
                headSha: "abc",
              },
            } as never),
          renameBranch: (input) => Effect.succeed({ branch: input.newBranch }),
          fetchWorktreeBaseCommit: () =>
            Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
          hasCommit: () => Effect.succeed(true),
          currentBranch: () => Effect.succeed(null),
          resolveWorktreeBaseRemote: () =>
            Effect.succeed({ remoteName: "origin", branchName: "main" }),
          resolvePrimaryRemoteName: () => Effect.succeed("origin"),
          resolveDefaultBranchName: () => Effect.succeed("main"),
          remoteExists: () => Effect.succeed(true),
          remoteBranchExists: () => Effect.succeed(true),
          listLocalBranchNames: () => Effect.succeed([]),
          removeWorktree: () => Effect.void,
          deleteLocalBranch: () => Effect.void,
        }),
      ),
    ),
    Layer.effect(
      GitVcsDriver.GitVcsDriver,
      Effect.map(GitVcsDriver.GitVcsDriver, (service) =>
        GitVcsDriver.GitVcsDriver.of({
          ...service,
          resolvePrimaryRemoteName: () => Effect.succeed("origin"),
          readRemoteHead: () => Effect.succeed(remoteHead),
          fetchWorktreeBaseCommit: () =>
            Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
        }),
      ),
    ),
    Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: () => Effect.succeed({ status: "no-script" as const }),
    }),
    Layer.effect(
      TextGeneration.TextGeneration,
      Effect.map(TextGeneration.TextGeneration, (service) =>
        TextGeneration.TextGeneration.of({
          ...service,
          generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
          generateBranchName: () => Effect.succeed({ branch: "generated-branch" }),
        }),
      ),
    ),
    Layer.effect(
      TaskFolders.TaskFolders,
      Effect.map(TaskFolders.TaskFolders, (service) =>
        TaskFolders.TaskFolders.of({
          ...service,
          plan: () => Effect.succeed(null),
        }),
      ),
    ),
    Layer.effect(
      ManagedProjectFolders.ManagedProjectFolders,
      Effect.map(ManagedProjectFolders.ManagedProjectFolders, (service) =>
        ManagedProjectFolders.ManagedProjectFolders.of({
          ...service,
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
          folderForThread: () => Effect.succeedNone,
        }),
      ),
    ),
  ).pipe(Layer.provideMerge(base));
  const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(Layer.provideMerge(overrides));
  const layerRecipes = Layer.fresh(Recipes.layer).pipe(Layer.provideMerge(layerLaunch));
  const layerOutbox = EffectOutbox.layer.pipe(Layer.provide(overrides));
  return Layer.merge(
    Layer.fresh(ScheduledTasks.layer).pipe(Layer.provideMerge(layerRecipes)),
    layerOutbox,
  );
}
it.effect(
  "maintenance respects a live user's work and resets an ordinary scheduled task without resuming it",
  () =>
    Effect.gen(function* () {
      const service = yield* ScheduledTasks.ScheduledTaskService;
      const defaults = maintenanceDefaults(projectId, modelSelection, "docs");
      const { task } = yield* service.upsert(defaults);
      assert.deepEqual(task.schedule, { type: "fixed_time", timeOfDay: "03:00" });
      assert.equal(task.runtimeMode, "approval-required");
      assert.equal(task.workspaceStrategy.type, "worktree");
      assert.deepEqual(task.maintenance, {
        templateId: "docs",
        templateVersion: 1,
        action: "report",
        notify: "findings",
        skipUnchanged: true,
        maxMinutes: 30,
        defaultBranch: true,
      });
      assert.match(task.prompt, /entire project/);
      assert.deepEqual((yield* service.list()).tasks, [task]);
      const { task: edited } = yield* service.upsert({
        ...defaults,
        id: task.id,
        enabled: false,
        maintenance: { ...defaults.maintenance, action: "draft", maxMinutes: 5 },
      });
      const { task: reset } = yield* service.upsert(resetMaintenance(edited, modelSelection));
      assert.deepEqual(reset.maintenance, task.maintenance);
      assert.isFalse(reset.enabled);
      const launch = yield* ThreadLaunch.ThreadLaunchService;
      yield* launch.launch(
        launchInput({ command: "maintenance:busy", thread: "thread:busy", message: "User work" }),
      );
      const skipped = yield* service.runNow({ id: task.id });
      assert.isNull(skipped.threadId);
      assert.equal(skipped.task.maintenanceRun?.skipped, "busy", skipped.task.lastRunError ?? "");
      assert.equal(skipped.task.runCount, 0);
    }).pipe(Effect.provide(recipeLayer())),
);

it.effect("nightly maintenance skips an unchanged default branch but Run now still runs", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T02:59:57"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTasks.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const { task } = yield* service.upsert(
        maintenanceDefaults(projectId, modelSelection, "docs"),
      );
      const prior = yield* service.runNow({ id: task.id });
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* threads.getThreadProjection(prior.threadId!);
      assert.equal(launched.thread.maintenanceAction, "report");
      assert.deepInclude(launched.runs[0]?.workspacePreparation, {
        baseRef: "remote-main-sha",
        startFromOrigin: false,
      });
      yield* sql`UPDATE scheduled_tasks SET pending_outcome_message_id=NULL, pending_outcome_thread_id=NULL WHERE task_id=${task.id}`;
      yield* TestClock.adjust("6 seconds");
      const skipped = (yield* service.list()).tasks[0]!;
      assert.equal(skipped.maintenanceRun?.skipped, "unchanged");
      assert.equal(skipped.maintenanceRun?.threadId, prior.threadId);
      assert.equal(skipped.runCount, 1);
      assert.notEqual(skipped.nextRunAt, task.nextRunAt);
      const manual = yield* service.runNow({ id: task.id });
      assert.isNotNull(manual.threadId, manual.task.lastRunError ?? "");
      assert.equal(manual.task.maintenanceRun?.commit, "remote-main-sha");
      assert.equal(manual.task.maintenanceRun?.skipped, undefined);
    }).pipe(Effect.provide(recipeLayer()));
  }),
);

it.effect("maintenance rechecks the same SHA after a scope change or a recipe revision", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T02:59:57"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTasks.ScheduledTaskService;
      const recipes = yield* Recipes.RecipeService;
      const sql = yield* SqlClient.SqlClient;
      const saved = yield* recipes.save({ draft: reviewRecipe });
      const defaults = maintenanceDefaults(projectId, modelSelection, "docs");
      const first = yield* service.upsert(defaults);
      const second = yield* service.upsert(
        maintenanceDefaults(projectId, modelSelection, { id: saved.id, values: {} }),
      );
      for (const { task } of [first, second]) {
        const prior = yield* service.runNow({ id: task.id });
        assert.isNotNull(prior.threadId);
      }
      yield* sql`UPDATE scheduled_tasks SET pending_outcome_message_id=NULL, pending_outcome_thread_id=NULL`;
      yield* service.upsert({
        ...defaults,
        id: first.task.id,
        maintenance: { ...defaults.maintenance, scope: "docs/user", action: "draft" },
      });
      yield* recipes.save({ editing: saved, draft: { ...reviewRecipe, template: "Review again" } });
      yield* TestClock.adjust("6 seconds");
      for (const task of (yield* service.list()).tasks) {
        assert.equal(task.runCount, 2);
        assert.isTrue(task.maintenanceRun?.pending);
      }
    }).pipe(Effect.provide(recipeLayer()));
  }),
);

it.effect(
  "an unknown remote HEAD records a failed maintenance report without starting a provider",
  () =>
    Effect.gen(function* () {
      const service = yield* ScheduledTasks.ScheduledTaskService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const defaults = maintenanceDefaults(projectId, modelSelection, "docs");
      for (const notify of ["findings", "always", "never"] as const) {
        const { task } = yield* service.upsert({
          ...defaults,
          maintenance: { ...defaults.maintenance, notify },
        });
        const failed = yield* service.runNow({ id: task.id });
        assert.match(failed.task.lastRunError ?? "", /default branch/);
        const report = failed.task.maintenanceRun?.threadId;
        assert.isDefined(report);
        const shell = yield* threads.getThreadShell(report!);
        assert.equal(shell?.latestMaintenanceOutcome, notify === "never" ? "quiet" : "failed");
        const projection = yield* threads.getThreadProjection(report!);
        assert.lengthOf(projection.providerThreads, 0);
        assert.equal(projection.turnItems[0]?.type, "error");
      }
    }).pipe(Effect.provide(recipeLayer(null))),
);

it.effect("a maintenance failure after retrying stopped preparation stays visible", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const input = launchInput({ command: "maintenance:start", thread: "thread:maintenance" });
    const threadId = input.threadId!;
    yield* threads.dispatch({
      ...input,
      threadId,
      type: "thread.create",
      branch: null,
      worktreePath: null,
      initialMessage: {
        messageId: MessageId.make("maintenance:message"),
        scheduledTaskId: ScheduledTaskId.make("maintenance"),
        maintenanceNotify: "always",
        maintenanceAction: "report",
        workspaceStrategy: worktreeStrategy,
        text: "Check the docs.",
        attachments: [],
      },
    });
    const runId = (yield* threads.getThreadProjection(threadId)).runs[0]!.id;
    yield* threads.interruptThread({
      projectId,
      threadId,
      commandId: CommandId.make("maintenance:stop"),
    });
    yield* launches.retryPreparation({
      commandId: CommandId.make("maintenance:retry"),
      threadId,
      runId,
    });
    const run = (yield* preparationSettled(threadId)).runs[0]!;
    assert.equal(run.id, runId);
    assert.equal(run.status, "starting");
    const occurredAt = DateTime.add(yield* DateTime.now, { seconds: 1 });
    yield* store.apply({
      id: EventId.make("event:provider-failure"),
      type: "run.updated",
      threadId,
      occurredAt,
      payload: { ...run, status: "failed", completedAt: occurredAt },
    });
    const shell = yield* threads.getThreadShell(threadId);
    assert.equal(shell?.latestMaintenanceOutcome, "failed");
    assert.notEqual(shell?.latestRunQuiet, true);
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(recipeLayer())))),
);

it.effect("maintenance interrupts its own turn at the configured deadline", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTasks.ScheduledTaskService;
    const defaults = maintenanceDefaults(projectId, modelSelection, "advisories");
    const { task } = yield* service.upsert({
      ...defaults,
      enabled: false,
      maintenance: { ...defaults.maintenance, maxMinutes: 1 },
    });
    const result = yield* service.runNow({ id: task.id });
    assert.isNotNull(result.threadId, result.task.lastRunError ?? "");
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projection = yield* threads.getThreadProjection(result.threadId!);
    assert.equal(projection.runs[0]?.maintenanceNotify, "findings");
    assert.match(projection.messages[0]?.text ?? "", /K2_MAINTENANCE=CLEAN/);
    const finished = yield* service.subscribeList().pipe(
      Stream.filter((r) => r.tasks[0]?.maintenanceRun?.pending === false),
      Stream.runHead,
      Effect.forkChild,
    );
    yield* TestClock.adjust("1 minute");
    const recorded = Option.getOrThrow(yield* Fiber.join(finished)).tasks[0]!;
    assert.match(recorded.lastRunError ?? "", /time limit/);
    const shell = yield* threads.getThreadShell(result.threadId!);
    assert.isTrue(shell?.latestRunStopRequested || shell?.status === "interrupted");
    assert.equal(shell?.latestMaintenanceOutcome, "failed");
  }).pipe(Effect.provide(recipeLayer())),
);

it.effect("maintenance reports a failed provider turn when no continuation takes over", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTasks.ScheduledTaskService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { task } = yield* service.upsert(maintenanceDefaults(projectId, modelSelection, "docs"));
    const result = yield* service.runNow({ id: task.id });
    const threadId = result.threadId!;
    const run = (yield* store.getThreadProjection(threadId)).runs[0]!;
    const occurredAt = yield* DateTime.now;
    yield* store.apply({
      id: EventId.make("event:provider-failure"),
      type: "run.updated",
      threadId,
      occurredAt,
      payload: { ...run, status: "failed", completedAt: occurredAt },
    });
    yield* TestClock.adjust("30 minutes");
    const recorded = yield* service.find(task.id);
    assert.equal(recorded?.maintenanceRun?.pending, false);
    assert.equal(recorded?.lastRunStatus, "failed");
    assert.equal((yield* store.getThreadShell(threadId))?.latestMaintenanceOutcome, "failed");
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(recipeLayer())))),
);

const completeCleanMaintenance = Effect.fnUntraced(function* (
  run: OrchestrationV2Run,
  occurredAt: DateTime.Utc,
  nodeId = run.rootNodeId,
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const { threadId } = run;
  yield* store.apply({
    id: EventId.make("event:answer"),
    type: "message.updated",
    threadId,
    occurredAt,
    payload: {
      id: MessageId.make("message:reply"),
      threadId,
      nodeId,
      runId: run.id,
      createdBy: "agent",
      creationSource: "provider",
      role: "assistant",
      text: "OK\n\nK2_MAINTENANCE=CLEAN",
      streaming: false,
      attachments: [],
      createdAt: occurredAt,
      updatedAt: occurredAt,
    },
  });
  yield* store.apply({
    id: EventId.make("event:completion"),
    type: "run.updated",
    threadId,
    occurredAt,
    payload: { ...run, status: "completed", completedAt: occurredAt },
  });
});

it.effect("a restart continuation settles maintenance once against the original deadline", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTasks.ScheduledTaskService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { task } = yield* service.upsert(maintenanceDefaults(projectId, modelSelection, "docs"));
    const { threadId: id } = yield* service.runNow({ id: task.id });
    const threadId = id!;
    const original = (yield* store.getThreadProjection(threadId)).runs[0]!;
    const now = yield* DateTime.now;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* outbox.enqueue([
      {
        id: `effect:restart-continuation:${original.id}`,
        commandId: CommandId.make("command:restart"),
        threadId,
        request: { type: "provider-runtime.continue", sourceRunId: original.id },
      },
    ]);
    yield* store.apply({
      id: EventId.make("event:restart"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...original, status: "cancelled", completedAt: now },
    });
    assert.isUndefined((yield* threads.getThreadShell(threadId))?.latestMaintenanceOutcome);
    yield* continueRestartedRun({ threadId, sourceRunId: original.id }).pipe(
      Effect.provide(ServerSettings.layerTest({ continueThreadsAfterServerUpdate: true })),
    );
    const resumed = (yield* store.getThreadProjection(threadId)).runs.at(-1)!;
    assert.notEqual(resumed.id, original.id);
    assert.equal(resumed.maintenanceMessageId, original.userMessageId);
    const occurredAt = DateTime.add(now, { minutes: 30, seconds: 1 });
    yield* completeCleanMaintenance(resumed, occurredAt);
    yield* TestClock.adjust("30 minutes");
    const recorded = yield* service.find(task.id);
    assert.equal(recorded?.maintenanceRun?.pending, false);
    assert.equal(recorded?.lastRunError, "Maintenance exceeded its time limit.");
    const projection = yield* store.getThreadProjection(threadId);
    assert.equal(
      ProjectionStore.threadShellFromProjection(projection).latestMaintenanceOutcome,
      "failed",
    );
    assert.deepEqual(
      projection.runs.map((run) => run.maintenanceOutcome),
      [undefined, "failed"],
    );
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(recipeLayer())))),
);

it.effect("maintenance reads a provider reply on a child node in both shell projections", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTasks.ScheduledTaskService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { task } = yield* service.upsert(maintenanceDefaults(projectId, modelSelection, "docs"));
    const result = yield* service.runNow({ id: task.id });
    const threadId = result.threadId!;
    const initial = yield* store.getThreadProjection(threadId);
    const run = initial.runs[0]!;
    const root = initial.nodes.find((node) => node.id === run.rootNodeId)!;
    const occurredAt = yield* DateTime.now;
    const nodeId = NodeId.make("node:answer");
    yield* store.apply({
      id: EventId.make("event:answer-node"),
      type: "node.updated",
      threadId,
      occurredAt,
      payload: {
        ...root,
        id: nodeId,
        parentNodeId: root.id,
        kind: "assistant_message",
        status: "completed",
        completedAt: occurredAt,
      },
    });
    yield* completeCleanMaintenance(run, occurredAt, nodeId);
    const sqlClient = yield* SqlClient.SqlClient;
    yield* sqlClient`UPDATE orchestration_v2_projection_messages SET payload_json=json_set(payload_json,'$.text','redacted') WHERE message_id='message:reply'`;
    const memory = ProjectionStore.threadShellFromProjection(
      yield* store.getThreadProjection(threadId),
    );
    assert.isTrue(memory.latestRunQuiet);
    const sql = (yield* store.getShellSnapshot()).threads.find((row) => row.id === threadId);
    assert.isTrue(sql?.latestRunQuiet);
  }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(recipeLayer())))),
);

it("only a valid final clean maintenance verdict silences findings notifications", () => {
  for (const answer of [
    null,
    "",
    "K2_MAINTENANCE=unknown",
    "Example output:\nK2_MAINTENANCE=CLEAN",
    "Audit failed, example output:\n- > output\nK2_MAINTENANCE=CLEAN",
    "The API returned:\n```\nfailed\n    ```\nK2_MAINTENANCE=CLEAN",
    "Failed\n```text\nK2_MAINTENANCE=CLEAN",
    "~~~\nK2_MAINTENANCE=CLEAN",
    "> Quoting output\nK2_MAINTENANCE=CLEAN",
    "> ```\n\nK2_MAINTENANCE=CLEAN",
    "- ```text\nK2_MAINTENANCE=CLEAN",
    '"Quoted output\nK2_MAINTENANCE=CLEAN',
    "Failed <blockquote>\nK2_MAINTENANCE=CLEAN",
    "> K2_MAINTENANCE=CLEAN",
    "    K2_MAINTENANCE=CLEAN",
    "<blockquote>\nK2_MAINTENANCE=CLEAN",
    "K2_MAINTENANCE=CLEAN\nmore",
    "K2_MAINTENANCE=FINDINGS\nK2_MAINTENANCE=CLEAN",
  ]) {
    assert.isFalse(ProjectionStore.quietMaintenanceRun("findings", "completed", answer));
  }
  assert.isTrue(
    ProjectionStore.quietMaintenanceRun("findings", "completed", "Done\n\nK2_MAINTENANCE=CLEAN\n"),
  );
  assert.isTrue(
    ProjectionStore.quietMaintenanceRun(
      "findings",
      "completed",
      "```text\nok\n   ```\nK2_MAINTENANCE=CLEAN",
    ),
  );
  assert.isFalse(
    ProjectionStore.quietMaintenanceRun("always", "completed", "K2_MAINTENANCE=CLEAN"),
  );
  assert.isTrue(ProjectionStore.quietMaintenanceRun("never", "failed"));
});

it.effect(
  "only referenced recipes wake schedules and only visible changes reach a subscriber",
  () =>
    Effect.gen(function* () {
      const recipes = yield* Recipes.RecipeService;
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      const signals = yield* recipes.scheduleChanges;
      const saved = yield* recipes.save({ draft: reviewRecipe });
      yield* tasks.upsert({
        ...scheduledTaskInput("recipe", projectId),
        recipe: { id: saved.id, values: {} },
      });
      yield* recipes.save({ draft: { ...reviewRecipe, name: "Unrelated" } });
      assert.deepEqual(yield* PubSub.takeUpTo(signals, 1), []);
      const projected = yield* Deferred.make<void>();
      const pull = yield* Stream.toPull(
        tasks.subscribeList((result) => ({
          ...result,
          tasks: result.tasks.map((task) => {
            if (!task.modelSelection.options) return task;
            Deferred.doneUnsafe(projected, Effect.void);
            const { options: _options, ...selection } = task.modelSelection;
            return { ...task, modelSelection: selection };
          }),
        })),
      );
      const prompt = (result: ScheduledTaskListResult) =>
        result.tasks.find((task) => task.recipe)?.prompt;
      assert.equal(prompt((yield* pull)[0]), "Review");
      const next = yield* Effect.forkChild(pull);
      const edited = yield* recipes.save({
        editing: saved,
        draft: {
          ...saved,
          modelSelection: { ...modelSelection, options: [{ id: "fast", value: true }] },
        },
      });
      yield* Deferred.await(projected);
      const renamed = yield* recipes.save({
        editing: edited,
        draft: { ...edited, name: "Updated" },
      });
      assert.equal(prompt((yield* Fiber.join(next))[0]), "Updated");
      yield* recipes.remove(renamed);
      assert.isTrue((yield* pull)[0].tasks.find((task) => task.recipe)?.recipeMissing);
    }).pipe(Effect.provide(recipeLayer())),
);

it.effect("a scheduled task and its recipe reference change together", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const recipes = yield* Recipes.RecipeService;
    const tasks = yield* ScheduledTasks.ScheduledTaskService;
    const saved = yield* recipes.save({ draft: reviewRecipe });
    const input = {
      ...scheduledTaskInput("review", projectId),
      workspaceStrategy: reviewRecipe.workspaceStrategy,
      recipe: { id: saved.id, values: {} },
    };
    yield* tasks.upsert(input);
    yield* sql`CREATE TRIGGER reject_recipe_delete BEFORE DELETE ON k2_scheduled_task_recipes
      BEGIN SELECT RAISE(ABORT, 'cannot clear recipe'); END`;
    const plain = { ...input, title: "Plain task", recipe: null };
    yield* Effect.flip(tasks.upsert(plain));
    assert.equal((yield* tasks.find(input.id))?.title, input.title);
    yield* sql`DROP TRIGGER reject_recipe_delete`;
    yield* tasks.upsert(plain);
    assert.isUndefined((yield* tasks.find(input.id))?.recipe);
    yield* tasks.upsert(input);
    assert.deepEqual((yield* tasks.find(input.id))?.recipe, input.recipe);
    yield* tasks.delete({ id: input.id });
    assert.deepEqual(yield* sql`SELECT * FROM k2_scheduled_task_recipes`, []);
  }).pipe(Effect.provide(recipeLayer())),
);

it.effect("interrupting a committed recipe write still refreshes cached and live summaries", () =>
  Effect.gen(function* () {
    const recipes = yield* Recipes.RecipeService;
    const pull = yield* Stream.toPull(recipes.subscribe());
    assert.deepEqual(yield* pull, [[]]);
    const interruptOnCommit: Statement.Transformer = (statement, _sql, fiber, span) => {
      const end = span.end.bind(span);
      span.end = (...args) => {
        end(...args);
        fiber.interruptUnsafe();
      };
      return Effect.succeed(statement);
    };
    const save = yield* recipes
      .save({ draft: reviewRecipe })
      .pipe(
        Effect.provideService(Statement.CurrentTransformer, interruptOnCommit),
        Effect.forkChild,
      );
    assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(save)));
    const [saved] = yield* recipes.list;
    assert.isDefined(saved);
    assert.deepEqual(yield* pull, [[saved]]);
    const remove = yield* recipes
      .remove(saved)
      .pipe(
        Effect.provideService(Statement.CurrentTransformer, interruptOnCommit),
        Effect.forkChild,
      );
    assert.isTrue(Exit.hasInterrupts(yield* Fiber.await(remove)));
    yield* Effect.flip(recipes.get(saved));
    assert.deepEqual(yield* recipes.list, []);
    assert.deepEqual(yield* pull, [[]]);
  }).pipe(Effect.provide(recipeLayer())),
);

it.effect(
  "recipes capture only advertised choices and reject credentials and unauthorized rendered commands",
  () =>
    Effect.gen(function* () {
      const recipes = yield* Recipes.RecipeService;
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const webhook = "https://local.invalid/api/hooks/scheduled-task%3Areview/synthetic";
      const source = yield* launches.launch({
        ...launchInput({ command: "source", thread: "source", message: "{{action}}" }),
        modelSelection: {
          ...modelSelection,
          options: [
            { id: "effort", value: "high" },
            { id: "fast", value: true },
            { id: "AWS_SECRET_ACCESS_KEY", value: "synthetic" },
            { id: "notes", value: "free text" },
            { id: "webhook", value: webhook },
          ],
        },
      });
      const draft = yield* recipes.capture(source.threadId);
      assert.deepEqual(draft.modelSelection.options, [
        { id: "effort", value: "high" },
        { id: "fast", value: true },
      ]);
      const hook = yield* launches.launch(
        launchInput({ command: "hook", thread: "hook", message: webhook }),
      );
      assert.match((yield* Effect.flip(recipes.capture(hook.threadId))).message, /credentials/);
      for (const value of [
        webhook,
        "AWS_SECRET_ACCESS_KEY=synthetic",
        "Authorization: Basic synthetic",
        "https://example.invalid/guest#test.signature",
      ]) {
        const rejected = yield* Effect.flip(
          recipes.save({
            draft: { ...draft, variables: [{ name: "action", defaultValue: value }] },
          }),
        );
        assert.match(rejected.message, /credentials/);
      }
      const assembled = yield* Effect.flip(
        recipes.save({
          draft: {
            ...draft,
            template: "https://local.invalid/api/{{action}}",
            variables: [{ name: "action", defaultValue: "hooks/task/synthetic" }],
          },
        }),
      );
      assert.match(assembled.message, /credentials/);
      const tooLong = yield* Effect.flip(
        recipes.save({ draft: { ...draft, template: "x".repeat(64_001) } }),
      );
      assert.match(tooLong.message, /64,000/);
      const saved = yield* recipes.save({ draft });
      const schedule = {
        title: "Review",
        enabled: true,
        projectId,
        modelSelection,
        schedule: { type: "interval", everyMs: 60_000 },
        threadMode: "new_thread",
        workspaceStrategy: { type: "root" },
        runtimeMode: "approval-required",
        interactionMode: "default",
      } as const;
      for (const [action, reason] of [
        ["  /LOGOUT ", /management permission/],
        [webhook, /credentials/],
        ["x".repeat(8_193), /8,192/],
      ] as const) {
        const recipe = { id: saved.id, values: { action } };
        const error = yield* Effect.flip(
          recipes.run({ ...recipe, commandId: CommandId.make("denied") }),
        );
        assert.match(error.message, reason);
        const denied = yield* Effect.flip(tasks.upsert({ ...schedule, recipe }));
        assert.match(denied.message, reason);
      }
      const titleError = yield* Effect.flip(
        tasks.upsert({
          ...schedule,
          title: webhook,
          recipe: { id: saved.id, values: { action: "review" } },
        }),
      );
      assert.match(titleError.message, /credentials/);
      assert.deepEqual((yield* tasks.list()).tasks, []);
      const ordinary = yield* tasks.upsert({ ...schedule, title: webhook, prompt: "Review" });
      assert.equal(ordinary.task.title, webhook);
      const permitted = yield* recipes.run(
        {
          id: saved.id,
          values: { action: "/logout" },
          commandId: CommandId.make("allowed"),
        },
        true,
      );
      assert.isDefined(permitted.threadId);
    }).pipe(Effect.provide(recipeLayer())),
);

it.effect(
  "recipes launch the saved first prompt, track edits and fail closed on deleted schedules",
  () => {
    const layer = recipeLayer();
    return Effect.gen(function* () {
      const recipes = yield* Recipes.RecipeService;
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const first = yield* launches.launch({
        ...launchInput({
          command: "recipe:source",
          thread: "recipe:source",
          message: "Review {{area}} then {{area}}.",
        }),
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
      const worktree = yield* launches.launch(
        launchInput({
          command: "recipe:worktree",
          thread: "recipe:worktree",
          workspace: { type: "worktree", baseRef: "main", startFromOrigin: true },
          message: "Work in a new checkout",
        }),
      );
      const captured = yield* recipes.capture(worktree.threadId);
      assert.deepEqual(captured.workspaceStrategy, {
        type: "worktree",
        baseRef: "main",
        startFromOrigin: true,
      });
      const draft = yield* recipes.capture(first.threadId);
      assert.equal(draft.template, "Review {{area}} then {{area}}.");
      assert.deepEqual(draft.variables, [{ name: "area" }]);
      const saved = yield* recipes.save({
        draft: { ...draft, projectId: null, variables: [{ name: "area", defaultValue: "UI" }] },
      });
      const reference = { id: saved.id, values: { area: "{{area}} $&" } };
      const snapshot = Option.getOrThrow(yield* Stream.runHead(recipes.subscribe()));
      assert.deepEqual(snapshot[0]?.variables, [{ name: "area" }]);
      assert.isFalse("template" in snapshot[0]!);
      assert.deepEqual(yield* recipes.get(saved), saved);
      const started = yield* recipes.run({
        ...reference,
        modelSelection: { ...modelSelection, model: "REVIEW-alias" },
        projectId: otherProjectId,
        commandId: CommandId.make("recipe:run"),
      });
      const projection = yield* threads.getThreadProjection(started.threadId);
      assert.equal(projection.thread.projectId, otherProjectId);
      assert.equal(projection.thread.modelSelection.model, modelSelection.model);
      assert.equal(projection.thread.runtimeMode, "approval-required");
      assert.equal(projection.thread.interactionMode, "plan");
      assert.deepEqual(
        projection.messages.map((m) => m.text),
        ["Review {{area}} $& then {{area}} $&."],
      );
      const unavailable = yield* Effect.flip(
        recipes.run({
          ...reference,
          projectId,
          commandId: CommandId.make("recipe:missing"),
          modelSelection: claudeModelSelection,
        }),
      );
      assert.match(unavailable.message, /unavailable/);
      const { task } = yield* tasks.upsert({
        title: "Weekly review",
        enabled: false,
        schedule: { type: "interval", everyMs: 60000 },
        projectId,
        threadMode: "new_thread",
        recipe: { id: saved.id, values: {} },
        modelSelection,
        workspaceStrategy: { type: "root" },
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
      const edited = yield* recipes.save({
        draft: { ...saved, template: "Check {{area}}." },
        editing: saved,
      });
      assert.equal((yield* recipes.list)[0]?.revision, edited.revision);
      yield* Effect.flip(recipes.get(saved));
      const stale = yield* Effect.flip(recipes.save({ draft, editing: saved }));
      assert.match(stale.message, /changed/);
      const run = yield* tasks.runNow({ id: task.id });
      assert.isNotNull(run.threadId);
      const scheduled = yield* threads.getThreadProjection(run.threadId!);
      assert.equal(scheduled.messages[0]?.text, "Check UI.");
      assert.equal(scheduled.messages[0]?.scheduledTaskId, task.id);
      const changed = yield* recipes.save({
        draft: { ...edited, template: "Review {{area}} for {{risk}}" },
        editing: edited,
      });
      const values = currentRecipeValues(changed, { area: "API", obsolete: "legacy" });
      assert.deepEqual(values, { area: "API" });
      assert.deepEqual(renderRecipe(changed, values), { error: "missing", name: "risk" });
      yield* recipes.remove(changed);
      assert.equal((yield* tasks.list()).tasks[0]?.recipeMissing, true);
      const failed = yield* tasks.runNow({ id: task.id });
      assert.equal(failed.threadId, null);
      assert.match(failed.task.lastRunError ?? "", /deleted/);
      yield* Effect.flip(recipes.save({ draft: { ...draft, description: "password=private" } }));
      yield* Effect.flip(
        recipes.save({
          draft: {
            ...draft,
            template: "{{apiKey}}",
            variables: [{ name: "apiKey", defaultValue: "private" }],
          },
        }),
      );
      yield* Effect.flip(
        recipes.save({
          draft: {
            ...draft,
            modelSelection: { ...modelSelection, options: [{ id: "token", value: "private" }] },
          },
        }),
      );
      assert.deepEqual(yield* recipes.list, []);
    }).pipe(Effect.provide(layer));
  },
);
