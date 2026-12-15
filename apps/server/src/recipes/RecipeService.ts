import {
  type CommandId,
  type MessageId,
  type ModelSelection,
  type ProjectId,
  Recipe,
  RecipeDraft,
  RecipeError,
  type RecipeReference,
  type RecipeSaveInput,
  type ScheduledTask,
  type ThreadId,
  recipeVariables,
  recipeModelAvailable,
  renderRecipe,
} from "@t3tools/contracts";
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
import * as Stream from "effect/Stream";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Providers from "../provider/ProviderRegistry.ts";
import { containsCredential } from "../feedback/scrubFeedback.ts";

type Selection = RecipeReference & {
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
    readonly list: Effect.Effect<readonly Recipe[], RecipeError>;
    readonly subscribe: () => Stream.Stream<readonly Recipe[], RecipeError>;
    readonly deletions: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
    readonly capture: (threadId: ThreadId) => Effect.Effect<RecipeDraft, RecipeError>;
    readonly save: (input: RecipeSaveInput) => Effect.Effect<Recipe, RecipeError>;
    readonly remove: (input: Pick<Recipe, "id" | "revision">) => Effect.Effect<void, RecipeError>;
    readonly resolve: (
      input: Selection,
    ) => Effect.Effect<
      { recipe: Recipe; prompt: string; projectId: ProjectId; modelSelection: ModelSelection },
      RecipeError
    >;
    readonly run: (input: Run) => Effect.Effect<{ threadId: ThreadId }, RecipeError>;
  }
>()("t3/recipes/RecipeService") {}

const storageError = (cause: unknown) =>
  new RecipeError({ message: "Could not access recipes.", cause });
const conflict = "Recipe changed or was deleted. Reopen it to continue.";
const secrets = "Remove credentials before saving or running a recipe.";
const encodeDraft = Schema.encodeEffect(Schema.fromJsonString(RecipeDraft));
const decodeModel = Schema.decodeEffect(Schema.fromJsonString(RecipeDraft.fields.modelSelection));
const sensitive = /(?:password|api[_-]?key|(?:access|auth)?[_-]?token|secret)$/iu;
function sensitiveOptions(model: ModelSelection) {
  return model.options?.some(
    ({ id, value }) => sensitive.test(id) || containsCredential(String(value)),
  );
}
function hasSecrets(draft: RecipeDraft) {
  return (
    sensitiveOptions(draft.modelSelection) ||
    draft.variables.some((v) => v.defaultValue && sensitive.test(v.name)) ||
    [draft.template, draft.name, draft.description].some(containsCredential)
  );
}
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
  const deleted = yield* PubSub.sliding<void>(1);
  const list = Effect.fn("RecipeService.list")(function* () {
    const rows =
      yield* sql<Row>`SELECT * FROM thread_recipes ORDER BY json_extract(draft_json, '$.name') COLLATE NOCASE, id`.pipe(
        Effect.mapError(storageError),
      );
    return yield* Effect.forEach(rows, decode);
  });
  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const updates = yield* PubSub.subscribe(changed);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(updates).pipe(Stream.mapEffect(list)),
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
    const modelSelection = yield* decodeModel(row.model).pipe(Effect.mapError(storageError));
    const draft = yield* decodeCapture({
      name: row.title.slice(0, 200),
      description: "",
      template,
      variables: recipeVariables(template),
      projectId: row.project_id,
      modelSelection,
      runtimeMode: row.mode,
      interactionMode: row.interaction,
      workspaceStrategy:
        row.base || row.worktree
          ? {
              type: "worktree",
              baseRef: row.base ?? "HEAD",
              ...(row.origin === null ? {} : { startFromOrigin: row.origin === 1 }),
            }
          : { type: "root" },
    }).pipe(Effect.mapError(storageError));
    if (
      hasSecrets(draft) ||
      containsCredential(yield* encodeDraft(draft).pipe(Effect.mapError(storageError)))
    )
      return yield* new RecipeError({ message: secrets });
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
    const json = yield* encodeDraft(normalized).pipe(Effect.mapError(storageError));
    if (hasSecrets(normalized) || containsCredential(json))
      return yield* new RecipeError({ message: secrets });
    if (normalized.variables.length > 64 || json.length > 256000)
      return yield* new RecipeError({ message: "Recipe too large." });
    const id = editing?.id ?? (yield* random.uuidV4().pipe(Effect.mapError(storageError)));
    const revision = (editing?.revision ?? 0) + 1;
    const rows = yield* (
      editing
        ? sql`UPDATE thread_recipes SET revision=${revision}, draft_json=${json} WHERE id=${id} AND revision=${editing.revision} RETURNING id`
        : sql`INSERT INTO thread_recipes(id,revision,draft_json) VALUES (${id},${revision},${json}) RETURNING id`
    ).pipe(Effect.mapError(storageError));
    if (!rows.length) return yield* new RecipeError({ message: conflict });
    yield* PubSub.publish(changed, undefined);
    return { ...normalized, id, revision };
  });
  const remove = Effect.fn("RecipeService.remove")(function* ({
    id,
    revision,
  }: Pick<Recipe, "id" | "revision">) {
    const rows =
      yield* sql`DELETE FROM thread_recipes WHERE id=${id} AND revision=${revision} RETURNING id`.pipe(
        Effect.mapError(storageError),
      );
    if (!rows.length) return yield* new RecipeError({ message: conflict });
    yield* PubSub.publish(changed, undefined);
    yield* PubSub.publish(deleted, undefined);
  });
  const resolve = Effect.fn("RecipeService.resolve")(function* (input: Selection) {
    const [row] = yield* sql<Row>`SELECT * FROM thread_recipes WHERE id=${input.id}`.pipe(
      Effect.mapError(storageError),
    );
    if (!row)
      return yield* new RecipeError({ message: "Recipe was deleted. Choose another recipe." });
    const recipe = yield* decode(row);
    if (input.revision !== undefined && recipe.revision !== input.revision)
      return yield* new RecipeError({ message: conflict });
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
    if (
      sensitiveOptions(modelSelection) ||
      Object.entries(input.values).some(
        ([name, value]) => value && (sensitive.test(name) || containsCredential(value)),
      ) ||
      containsCredential(result.prompt)
    )
      return yield* new RecipeError({ message: secrets });
    const project = yield* projects.getById(projectId).pipe(Effect.mapError(storageError));
    if (Option.isNone(project))
      return yield* new RecipeError({ message: "Project no longer exists." });
    const catalog = yield* providers.getProviders;
    if (!recipeModelAvailable(catalog, modelSelection, project.value.workspaceRoot)) {
      return yield* new RecipeError({
        message: "Provider or model unavailable. Choose another model.",
      });
    }
    const provider = catalog.find((p) => p.instanceId === modelSelection.instanceId);
    if (
      provider?.supportedRuntimeModes?.length &&
      !provider.supportedRuntimeModes.includes(recipe.runtimeMode)
    )
      return yield* new RecipeError({
        message: "Provider does not support this permission mode. Edit the recipe.",
      });
    return { recipe, prompt: result.prompt, projectId, modelSelection };
  });
  const run = Effect.fn("RecipeService.run")(function* (input: Run) {
    const { recipe, prompt, projectId, modelSelection } = yield* resolve(input);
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
    list: list(),
    subscribe,
    deletions: PubSub.subscribe(deleted),
    capture,
    save,
    remove,
    resolve,
    run,
  });
});
export const layer = Layer.effect(RecipeService, make);
