import { expect, it } from "@effect/vitest";
import { EnvironmentId, EventId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Launch from "../orchestration-v2/ThreadLaunchService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as Recipes from "../recipes/RecipeService.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const environment = descriptorOf("schedule-test", "Schedule test");

const layerCore = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-schedules-test-",
  name: "mcp-schedules-test",
  environmentDescriptor: environment,
});

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = Schedules.ScheduledTaskService.of({
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    });
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layerCore)),
);

it.effect(
  "MCP edits and policy checks follow the current recipe and allow recovery after deletion",
  () => {
    const projectId = ProjectId.make("project");
    const checkedAt = "2026-06-20T00:00:00.000Z";
    const modelSelection = { instanceId: ProviderInstanceId.make("test"), model: "workspace" };
    const provider: ServerProvider = {
      instanceId: modelSelection.instanceId,
      driver: ProviderDriverKind.make("test"),
      checkedAt,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      showInteractionModeToggle: false,
      models: [],
      skills: [],
      slashCommands: [],
    };
    const maintenanceModel = {
      ...modelSelection,
      instanceId: ProviderInstanceId.make("supervised"),
    };
    const supervised: ServerProvider = {
      ...provider,
      instanceId: maintenanceModel.instanceId,
      supportedRuntimeModes: ["approval-required"],
      models: [{ slug: "workspace", name: "Workspace", isCustom: false, capabilities: null }],
    };
    const managedPolicy = {
      schemaVersion: 1,
      organization: "Example",
      limits: { maxRuntimeMode: "auto" },
    } as const;
    const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "t3-mcp-schedules-recipe-test-",
      name: "mcp-schedules-recipe-test",
      environmentDescriptor: environment,
      managedPolicy,
    });
    const layerSeed = Layer.effectDiscard(
      Effect.gen(function* () {
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        yield* projectStore.apply({
          sequence: 1,
          eventId: EventId.make("seed:project:schedule-recipe"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: checkedAt,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Project",
            workspaceRoot: "/repo",
            defaultModelSelection: null,
            scripts: [],
            createdAt: checkedAt,
            updatedAt: checkedAt,
          },
        });
      }),
    );
    const layerProviders = Layer.effect(
      Providers.ProviderRegistry,
      Effect.map(Providers.ProviderRegistry, (real) =>
        Providers.ProviderRegistry.of({
          ...real,
          refreshWorkspaceSnapshot: ({ cwd }) =>
            Effect.succeed([
              {
                ...provider,
                workspaceSnapshots: [
                  {
                    cwd,
                    checkedAt,
                    skills: [],
                    slashCommands: [],
                    models: [
                      {
                        slug: "workspace",
                        name: "Workspace",
                        isCustom: false,
                        capabilities: {
                          optionDescriptors: [
                            {
                              id: "permission",
                              role: "mode",
                              type: "select",
                              label: "Mode",
                              options: [{ id: "all", label: "All" }],
                            },
                          ],
                        },
                      },
                    ],
                  },
                ],
              },
            ]),
        }),
      ),
    ).pipe(Layer.provide(ProviderRegistryMock.layer([provider, supervised])));
    const layerLaunch = Layer.effect(
      Launch.ThreadLaunchService,
      Effect.map(Launch.ThreadLaunchService, (real) =>
        Launch.ThreadLaunchService.of({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
        }),
      ),
    );
    const layerProjects = Layer.effect(
      Projects.ProjectService,
      Effect.map(Projects.ProjectService, (real) =>
        Projects.ProjectService.of({
          ...real,
          workspaceScanDirectory: Effect.succeed,
        }),
      ),
    );
    const services = Layer.mergeAll(
      layerSeed,
      ManagedPolicy.layerTest(managedPolicy),
      layerProviders,
      layerLaunch,
      layerProjects,
    ).pipe(Layer.provideMerge(layerBase));
    const recipeLayer = Mcp.layer.pipe(
      Layer.provideMerge(Layer.fresh(Schedules.layer)),
      Layer.provideMerge(Layer.fresh(Recipes.layer)),
      Layer.provideMerge(services),
    );
    return Effect.gen(function* () {
      const recipes = yield* Recipes.RecipeService;
      const schedules = yield* Schedules.ScheduledTaskService;
      const mcp = yield* Mcp.OrchestratorMcpService;
      const draft = {
        name: "Review",
        description: "",
        template: "Review {{area}}",
        variables: [{ name: "area" }],
        projectId,
        modelSelection,
        workspaceStrategy: { type: "root" },
        runtimeMode: "approval-required",
        interactionMode: "default",
      } as const;
      const plan = yield* Effect.flip(
        recipes.save({ draft: { ...draft, interactionMode: "plan" } }),
      );
      expect(plan.message).toMatch(/Plan mode/);
      const saved = yield* recipes.save({ draft });
      const recipe = { id: saved.id, values: { area: "billing" } };
      const { task } = yield* schedules.upsert({
        title: "Scheduled review",
        recipe,
        projectId,
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        threadMode: "new_thread",
        modelSelection,
        workspaceStrategy: draft.workspaceStrategy,
        runtimeMode: draft.runtimeMode,
        interactionMode: draft.interactionMode,
      });
      const target = { scheduledTaskId: task.id };
      yield* mcp.updateScheduledTask(client, { ...target, title: "Renamed" });
      expect((yield* schedules.list()).tasks[0]).toMatchObject({ title: "Renamed", recipe });
      const paused = yield* mcp.updateScheduledTask(client, { ...target, enabled: false });
      expect(paused.enabled).toBe(false);
      const limited = {
        ...client,
        client: { sessionId: "limited", label: "Limited", access: "approval-required" as const },
      };
      const listed = yield* mcp.listScheduledTasks(limited, { includeMaintenanceTemplates: true });
      expect(Object.keys(listed.maintenanceTemplates ?? {})).toHaveLength(10);
      expect(listed.maintenanceTemplates?.docs).toBe("Documentation drift");
      const escalation = yield* Effect.flip(
        mcp.scheduleTask(limited, {
          projectId,
          prompt: "Maintenance",
          schedule: { type: "fixed_time", timeOfDay: "03:00" },
          maintenance: { templateId: "docs", modelSelection, runtimeMode: "auto" },
        }),
      );
      expect(escalation.code).toBe("runtime_mode_escalation_denied");
      expect((yield* schedules.list()).tasks).toHaveLength(1);
      let current = saved;
      const racing = yield* Mcp.OrchestratorMcpService.pipe(
        Effect.provide(Layer.fresh(Mcp.layer)),
        Effect.provideService(Schedules.ScheduledTaskService, {
          ...schedules,
          list: () =>
            Effect.gen(function* () {
              const snapshot = yield* schedules.list();
              current = yield* recipes
                .save({ editing: current, draft: { ...draft, runtimeMode: "auto" } })
                .pipe(Effect.orDie);
              return snapshot;
            }),
        }),
      );
      for (const mutation of [
        racing.updateScheduledTask(limited, { ...target, enabled: true }).pipe(Effect.asVoid),
        racing
          .updateScheduledTask(limited, { ...target, title: "Unauthorized" })
          .pipe(Effect.asVoid),
        racing.deleteScheduledTask(limited, target).pipe(Effect.asVoid),
      ]) {
        expect((yield* Effect.flip(mutation)).code).toBe("runtime_mode_escalation_denied");
        expect(yield* schedules.find(task.id)).toMatchObject({
          title: "Renamed",
          enabled: false,
          runtimeMode: "auto",
        });
        current = yield* recipes.save({ editing: current, draft });
      }
      const edited = yield* recipes.save({
        editing: current,
        draft: { ...draft, runtimeMode: "full-access" },
      });
      const pick = { ...modelSelection, options: [{ id: "permission", value: "all" }] };
      expect(
        (yield* Effect.flip(
          mcp.scheduleTask(limited, {
            projectId,
            prompt: "Maintenance",
            schedule: { type: "fixed_time", timeOfDay: "03:00" },
            maintenance: { templateId: "docs", modelSelection: pick },
          }),
        )).code,
      ).toBe("runtime_mode_escalation_denied");
      const maintenance = yield* mcp.scheduleTask(limited, {
        projectId,
        prompt: "Maintenance",
        schedule: { type: "fixed_time", timeOfDay: "04:30" },
        maintenance: { recipe, modelSelection: maintenanceModel, notify: "never" },
      });
      const maintenanceTarget = { scheduledTaskId: maintenance.scheduledTaskId };
      const unsupportedPlan = yield* Effect.flip(
        recipes.resolve({
          ...recipe,
          modelSelection: maintenanceModel,
          taskModes: { runtimeMode: "approval-required", interactionMode: "plan" },
        }),
      );
      expect(unsupportedPlan.message).toMatch(/Plan mode/);
      expect(yield* schedules.find(maintenance.scheduledTaskId)).toMatchObject({
        recipe,
        runtimeMode: "approval-required",
        workspaceStrategy: { type: "worktree" },
        maintenance: { notify: "never" },
      });
      for (const reset of [false, true]) {
        const blocked = yield* Effect.flip(
          mcp.updateScheduledTask(limited, {
            ...maintenanceTarget,
            maintenance: { reset, modelSelection: pick },
          }),
        );
        expect(blocked.code).toBe("runtime_mode_escalation_denied");
      }
      expect((yield* schedules.find(maintenance.scheduledTaskId))?.modelSelection).toEqual(
        maintenanceModel,
      );
      const raised = yield* Effect.flip(
        mcp.updateScheduledTask(limited, {
          ...maintenanceTarget,
          maintenance: { runtimeMode: "auto" },
        }),
      );
      expect(raised.code).toBe("runtime_mode_escalation_denied");
      expect(
        yield* mcp.updateScheduledTask(limited, {
          ...maintenanceTarget,
          enabled: false,
          maintenance: { reset: true },
        }),
      ).toMatchObject({
        enabled: false,
        schedule: { type: "fixed_time", timeOfDay: "03:00" },
        maintenance: { notify: "findings" },
      });
      yield* mcp.deleteScheduledTask(limited, maintenanceTarget);
      const denied = yield* Effect.flip(mcp.deleteScheduledTask(limited, target));
      expect(denied.code).toBe("runtime_mode_escalation_denied");
      expect((yield* mcp.listScheduledTasks(client, target)).tasks[0]?.runtimeMode).toBe(
        "full-access",
      );
      const blocked = yield* Effect.flip(schedules.setEnabled({ id: task.id, enabled: true }));
      expect(blocked.message).toMatch(/Example/);
      const restored = yield* recipes.save({ editing: edited, draft });
      yield* mcp.updateScheduledTask(client, { ...target, enabled: true });
      yield* recipes.remove(restored);
      expect((yield* mcp.updateScheduledTask(client, { ...target, enabled: false })).enabled).toBe(
        false,
      );
      yield* Effect.flip(mcp.updateScheduledTask(client, { ...target, enabled: true }));
      yield* mcp.deleteScheduledTask(client, target);
      expect((yield* schedules.list()).tasks).toEqual([]);
    }).pipe(Effect.provide(recipeLayer));
  },
);
