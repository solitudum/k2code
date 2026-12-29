import {
  type CommandId,
  type MessageId,
  ProjectId,
  IsoDateTime,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type Recipe,
  RecipeSummary,
  RecipeDraft,
  RecipeError,
  type RecipeReference,
  type RecipeSaveInput,
  recipeVariables,
  advertisedModel,
  recipeModel,
  recipeSupportsPlan,
  recipeSizeProblem,
  renderRecipe,
} from "@t3tools/contracts/recipe";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  replaceComposerContextReferences,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";
import * as Stream from "effect/Stream";
import * as RecipeStorage from "./recipeStorage.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import {
  containsCredential,
  isCredentialOption,
  recipeHasCredentials,
} from "@t3tools/shared/credentials";
import { isProviderSignOutPrompt } from "@t3tools/shared/providerCommands";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Exit from "effect/Exit";

type Selection = RecipeReference & {
  readonly taskModes?: Pick<ScheduledTask, "runtimeMode" | "interactionMode">;
  readonly revision?: number;
  readonly projectId?: ProjectId;
  readonly modelSelection?: ModelSelection;
};
type Run = Selection & {
  readonly commandId: CommandId;
  readonly source?: "web" | "mobile";
  readonly schedule?: Pick<ScheduledTask, "id" | "createdBy" | "creationSource" | "title"> & {
    readonly messageId: MessageId;
  };
};
export class RecipeService extends Context.Service<
  RecipeService,
  {
    readonly list: Effect.Effect<readonly RecipeSummary[], RecipeError>;
    readonly subscribe: () => Stream.Stream<readonly RecipeSummary[], RecipeError>;
    readonly get: (input: Pick<Recipe, "id" | "revision">) => Effect.Effect<Recipe, RecipeError>;
    readonly scheduleChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
    readonly capture: (threadId: ThreadId) => Effect.Effect<RecipeDraft, RecipeError>;
    readonly save: (input: RecipeSaveInput) => Effect.Effect<Recipe, RecipeError>;
    readonly remove: (input: Pick<Recipe, "id" | "revision">) => Effect.Effect<void, RecipeError>;
    readonly resolve: (
      input: Selection,
    ) => Effect.Effect<
      { recipe: Recipe; prompt: string; projectId: ProjectId; modelSelection: ModelSelection },
      RecipeError
    >;
    readonly run: (
      input: Run,
      canManageProviders?: boolean,
    ) => Effect.Effect<{ threadId: ThreadId }, RecipeError>;
  }
>()("t3/recipes/RecipeService") {}

const storageError = (cause: unknown) =>
  new RecipeError({ message: "Could not access recipes.", cause });
const conflict = "Recipe changed or was deleted. Reopen it to continue.";
export const credentialMessage = "Remove credentials before saving or running a recipe.";
const encodeDraft = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ...RecipeDraft.fields,
      updatedAt: IsoDateTime,
    }),
  ),
);
const decodeModel = Schema.decodeEffect(Schema.fromJsonString(RecipeDraft.fields.modelSelection));
const sizeErrors = {
  template: "Recipe prompts can have at most 64,000 characters.",
  count: "Recipes can have at most 64 inputs.",
  value: "Recipe input values, labels and descriptions can have at most 8,192 characters each.",
};
function capturedSelection(
  selection: ModelSelection,
  provider: ServerProvider | undefined,
  cwd?: string,
) {
  const { options, ...base } = selection;
  if (!options || !provider) return base;
  const model = advertisedModel(provider, selection.model, cwd);
  const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
  const allowed = options.filter(({ id, value }) => {
    if (isCredentialOption(id) || containsCredential(String(value))) return false;
    const descriptor =
      workspace?.optionDescriptors?.find((d) => d.id === id) ??
      model?.capabilities?.optionDescriptors?.find((d) => d.id === id);
    return descriptor?.type === "boolean"
      ? typeof value === "boolean"
      : descriptor?.type === "select" && descriptor.options.some((choice) => choice.id === value);
  });
  return allowed.length ? { ...base, options: allowed } : base;
}

const planError = "Provider does not support Plan mode. Edit the recipe.";

function captureText(text: string) {
  const prompt = replaceComposerContextReferences(
    stripAttachmentOnlyBootstrapPrompt(text),
    () => "",
  );
  const parts: string[] = [];
  let offset = 0;
  for (const citation of collectAssistantCitations(prompt)) {
    parts.push(prompt.slice(offset, citation.start), citation.citation.comment ?? "");
    offset = citation.end;
  }
  return (parts.join("") + prompt.slice(offset)).trim();
}
const decodeDraft = Schema.decodeUnknownEffect(Schema.fromJsonString(RecipeDraft));
const decodeCapture = Schema.decodeUnknownEffect(RecipeDraft);
type Row = { id: string; revision: number; draft_json: string };
const decode = Effect.fn("RecipeService.decode")(function* (row: Row) {
  const draft = yield* decodeDraft(row.draft_json).pipe(Effect.mapError(storageError));
  return { ...draft, id: row.id, revision: row.revision };
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threads = yield* ThreadLaunch.ThreadLaunchService;
  const projects = yield* Projects.ProjectService;
  const providers = yield* Providers.ProviderRegistry;
  const changed = yield* PubSub.sliding<void>(1);
  const decodeSummaries = Schema.decodeUnknownEffect(
    Schema.Array(
      Schema.Struct({
        ...RecipeSummary.fields,
        variables: Schema.fromJsonString(RecipeSummary.fields.variables),
      }),
    ),
  );
  const list = Effect.fn("RecipeService.list")(function* () {
    const rows = yield* sql`SELECT id, revision,
        json_extract(draft_json, '$.name') AS name,
        substr(json_extract(draft_json, '$.description'), 1, 200) AS description,
        json_extract(draft_json, '$.projectId') AS projectId,
        json_extract(draft_json, '$.updatedAt') AS updatedAt,
        (SELECT json_group_array(json_object('name', json_extract(value, '$.name')))
          FROM json_each(draft_json, '$.variables')) AS variables
      FROM k2_thread_recipes ORDER BY name COLLATE NOCASE, id`;
    const summaries = yield* decodeSummaries(rows);
    return summaries.filter(
      (item) =>
        ![item.name, item.description, item.projectId, ...item.variables.map((v) => v.name)].some(
          (text) => text && containsCredential(text),
        ),
    );
  }, Effect.mapError(storageError));
  const [summaries, invalidate] = yield* Effect.cachedInvalidateWithTTL(list(), (exit) =>
    Exit.isSuccess(exit) ? Duration.infinity : Duration.zero,
  );
  const scheduleChanges = yield* PubSub.sliding<void>(1);
  const returningScheduled = (id: string) => sql`RETURNING EXISTS (
    SELECT 1 FROM k2_scheduled_task_recipes
    WHERE CASE WHEN json_valid(recipe_json) THEN json_extract(recipe_json, '$.id') END = ${id}
  ) AS scheduled`;
  const commit = Effect.fn("RecipeService.commit")(function* (
    write: Statement.Statement<{ scheduled: number }>,
  ) {
    const [row] = yield* write.pipe(Effect.mapError(storageError));
    if (!row) return yield* new RecipeError({ message: conflict });
    yield* invalidate;
    yield* PubSub.publish(changed, undefined);
    if (row.scheduled) yield* PubSub.publish(scheduleChanges, undefined);
  }, Effect.uninterruptible);
  const get = Effect.fn("RecipeService.get")(function* (input: { id: string; revision?: number }) {
    const [row] = yield* sql<Row>`SELECT * FROM k2_thread_recipes WHERE id=${input.id}`.pipe(
      Effect.mapError(storageError),
    );
    if (!row)
      return yield* new RecipeError({ message: "Recipe was deleted. Choose another recipe." });
    if (input.revision !== undefined && row.revision !== input.revision)
      return yield* new RecipeError({ message: conflict });
    return yield* decode(row);
  });
  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const updates = yield* PubSub.subscribe(changed);
        return Stream.concat(
          Stream.fromEffect(summaries),
          Stream.fromSubscription(updates).pipe(Stream.mapEffect(() => summaries)),
        );
      }),
    );

  const capture = Effect.fn("RecipeService.capture")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      title: string;
      project_id: string;
      template: string;
      model: string;
      mode: string;
      interaction: string;
      worktree: string | null;
      base: string | null;
      origin: number | null;
    }>`
      SELECT t.title, t.project_id, json_extract(m.payload_json,'$.text') AS template,
        coalesce(json_extract(r.payload_json,'$.modelSelection'),json_extract(t.payload_json,'$.modelSelection')) AS model,
        coalesce(json_extract(a.payload_json,'$.startedModes.runtimeMode'),t.runtime_mode) AS mode,
        coalesce(json_extract(a.payload_json,'$.startedModes.interactionMode'),t.interaction_mode) AS interaction,
        json_extract(t.payload_json,'$.worktreePath') AS worktree,
        json_extract(r.payload_json,'$.workspacePreparation.baseRef') AS base,
        json_extract(r.payload_json,'$.workspacePreparation.startFromOrigin') AS origin
      FROM orchestration_v2_projection_threads t
      JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id AND m.role='user'
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id
      LEFT JOIN orchestration_v2_projection_run_attempts a ON a.run_id=r.run_id AND a.attempt_ordinal=1
      WHERE t.thread_id=${threadId} AND t.deleted_at IS NULL
      ORDER BY m.created_at, m.rowid LIMIT 1
    `.pipe(Effect.mapError(storageError));
    if (!row) return yield* new RecipeError({ message: "This thread has no user message." });
    const template = captureText(row.template);
    const selection = yield* decodeModel(row.model).pipe(Effect.mapError(storageError));
    const provider = (yield* providers.getProviders).find(
      (p) => p.instanceId === selection.instanceId,
    );
    const project = yield* projects
      .getById(ProjectId.make(row.project_id))
      .pipe(Effect.mapError(storageError));
    const modelSelection = capturedSelection(
      selection,
      provider,
      Option.getOrUndefined(project)?.workspaceRoot,
    );
    const variables = recipeVariables(template);
    const problem = recipeSizeProblem({ template, variables });
    if (problem) return yield* new RecipeError({ message: sizeErrors[problem] });
    const draft = yield* decodeCapture({
      name: row.title.slice(0, 200),
      description: "",
      template,
      variables,
      projectId: row.project_id,
      modelSelection,
      runtimeMode: row.mode,
      interactionMode: row.interaction,
      workspaceStrategy:
        row.base || row.worktree
          ? {
              type: "worktree",
              baseRef: row.base ?? "HEAD",
              startFromOrigin: row.origin === 1,
            }
          : { type: "root" },
    }).pipe(Effect.mapError(storageError));
    if (recipeHasCredentials(draft)) return yield* new RecipeError({ message: credentialMessage });
    return draft;
  });

  const save = Effect.fn("RecipeService.save")(function* ({ draft, editing }: RecipeSaveInput) {
    if (!draft.name.trim() || !draft.template.trim())
      return yield* new RecipeError({ message: "Enter a name and prompt." });
    const normalized = {
      ...draft,
      name: draft.name.trim(),
      variables: recipeVariables(draft.template, draft.variables),
    };
    const problem = recipeSizeProblem(normalized);
    if (problem) return yield* new RecipeError({ message: sizeErrors[problem] });
    if (recipeHasCredentials(normalized, {}, renderRecipe(normalized, {}).prompt))
      return yield* new RecipeError({ message: credentialMessage });
    if (
      draft.interactionMode === "plan" &&
      !recipeSupportsPlan(yield* providers.getProviders, draft.modelSelection)
    )
      return yield* new RecipeError({ message: planError });
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const json = yield* encodeDraft({ ...normalized, updatedAt }).pipe(
      Effect.mapError(storageError),
    );
    if (json.length > 256000)
      return yield* new RecipeError({
        message: "Recipe exceeds 256,000 characters. Shorten the prompt or inputs.",
      });
    const id = editing?.id ?? (yield* random.uuidV4().pipe(Effect.mapError(storageError)));
    const revision = (editing?.revision ?? 0) + 1;
    yield* commit(
      editing
        ? sql`UPDATE k2_thread_recipes SET revision=${revision}, draft_json=${json}
              WHERE id=${id} AND revision=${editing.revision} ${returningScheduled(id)}`
        : sql`INSERT INTO k2_thread_recipes(id,revision,draft_json)
              VALUES (${id},${revision},${json}) ${returningScheduled(id)}`,
    );
    return { ...normalized, id, revision };
  });
  const remove = Effect.fn("RecipeService.remove")(function* ({
    id,
    revision,
  }: Pick<Recipe, "id" | "revision">) {
    yield* commit(
      sql`DELETE FROM k2_thread_recipes WHERE id=${id} AND revision=${revision} ${returningScheduled(id)}`,
    );
  });
  const resolve = Effect.fn("RecipeService.resolve")(function* (
    input: Selection,
    canManageProviders = false,
  ) {
    const recipe = yield* get(input);
    const problem = recipeSizeProblem(recipe, input.values);
    if (problem) return yield* new RecipeError({ message: sizeErrors[problem] });
    const projectId = recipe.projectId ?? input.projectId;
    if (!projectId || (input.projectId && input.projectId !== projectId))
      return yield* new RecipeError({ message: "Choose a matching project." });
    if (Object.keys(input.values).some((key) => !recipe.variables.some((v) => v.name === key)))
      return yield* new RecipeError({ message: "Recipe variables changed. Review the values." });
    const result = renderRecipe(recipe, input.values);
    if (result.error)
      return yield* new RecipeError({
        message:
          result.error === "length"
            ? "The filled-in prompt is too long."
            : "Fill in the recipe variables.",
      });
    const modelSelection = input.modelSelection ?? recipe.modelSelection;
    if (recipeHasCredentials({ ...recipe, modelSelection }, input.values, result.prompt))
      return yield* new RecipeError({ message: credentialMessage });
    if (!canManageProviders && isProviderSignOutPrompt({ text: result.prompt, attachments: [] }))
      return yield* new RecipeError({
        message: "Provider management permission is required for this command.",
      });
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(storageError));
    if (Option.isNone(project))
      return yield* new RecipeError({ message: "Project no longer exists." });
    const cwd = project.value.workspaceRoot;
    const { instanceId } = modelSelection;
    let catalog = yield* providers.getProviders;
    if (
      !recipeModel(catalog, modelSelection, cwd) &&
      catalog.some((p) => p.instanceId === instanceId)
    ) {
      const scanCwd = yield* projects.workspaceScanDirectory(cwd);
      catalog = yield* providers.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd });
    }
    const model = recipeModel(catalog, modelSelection, cwd);
    if (!model)
      return yield* new RecipeError({
        message: "Provider or model unavailable. Choose another model.",
      });
    const provider = catalog.find((p) => p.instanceId === instanceId);
    const modes = input.taskModes ?? recipe;
    if (modes.interactionMode === "plan" && !recipeSupportsPlan(catalog, modelSelection))
      return yield* new RecipeError({ message: planError });
    if (
      provider?.supportedRuntimeModes?.length &&
      !provider.supportedRuntimeModes.includes(modes.runtimeMode)
    )
      return yield* new RecipeError({
        message: input.taskModes
          ? "Provider does not support this permission mode. Edit the task."
          : "Provider does not support this permission mode. Edit the recipe.",
      });
    return {
      recipe,
      prompt: result.prompt,
      projectId,
      modelSelection: { ...modelSelection, model: model.slug },
    };
  });
  const run = Effect.fn("RecipeService.run")(function* (input: Run, canManageProviders = false) {
    const { recipe, prompt, projectId, modelSelection } = yield* resolve(input, canManageProviders);
    const { workspaceStrategy, runtimeMode, interactionMode } = recipe;
    const { commandId, schedule } = input;
    if (workspaceStrategy.type === "worktree")
      yield* threads
        .checkWorktreeBase({ commandId, projectId, workspaceStrategy })
        .pipe(Effect.mapError((cause) => new RecipeError({ message: cause.message, cause })));
    const { threadId } = yield* threads
      .launch({
        commandId,
        projectId,
        modelSelection,
        runtimeMode,
        interactionMode,
        workspaceStrategy,
        title: schedule?.title ?? recipe.name,
        initialMessage: {
          text: prompt,
          attachments: [],
          ...(schedule ? { scheduledTaskId: schedule.id, messageId: schedule.messageId } : {}),
        },
        createdBy: schedule?.createdBy ?? "user",
        creationSource: schedule?.creationSource ?? input.source ?? "web",
      })
      .pipe(Effect.mapError((cause) => new RecipeError({ message: cause.message, cause })));
    return { threadId };
  });
  return RecipeService.of({
    list: summaries,
    get,
    subscribe,
    scheduleChanges: PubSub.subscribe(scheduleChanges),
    capture,
    save,
    remove,
    resolve,
    run,
  });
});
export const layer = Layer.effect(RecipeService, make).pipe(Layer.provide(RecipeStorage.layer));
