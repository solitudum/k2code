import * as Schema from "effect/Schema";
import type { ServerProvider } from "./server.ts";
import {
  CommandId,
  GitRefName,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "./chatAttachment.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

const variablePattern = /\{\{([a-zA-Z_][a-zA-Z0-9_-]{0,63})\}\}/g;
const RecipeVariable = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/)),
  label: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  defaultValue: Schema.optionalKey(Schema.String),
});
export type RecipeVariable = typeof RecipeVariable.Type;

export function recipeVariables(template: string, previous: readonly RecipeVariable[] = []) {
  const names = new Set(Array.from(template.matchAll(variablePattern), (match) => match[1]!));
  return Array.from(names, (name) => previous.find((item) => item.name === name) ?? { name });
}

export const RecipeDraft = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(200)),
  description: Schema.String,
  template: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  variables: Schema.Array(RecipeVariable).check(Schema.isMaxLength(64)),
  projectId: Schema.NullOr(ProjectId),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  workspaceStrategy: Schema.Union([
    Schema.Struct({ type: Schema.Literal("root") }),
    Schema.Struct({
      type: Schema.Literal("worktree"),
      baseRef: GitRefName,
      startFromOrigin: Schema.optionalKey(Schema.Boolean),
    }),
  ]),
});
export type RecipeDraft = typeof RecipeDraft.Type;

const recipeKey = {
  id: TrimmedNonEmptyString,
  revision: Schema.Int,
};
export const Recipe = Schema.Struct({ ...RecipeDraft.fields, ...recipeKey });
export type Recipe = typeof Recipe.Type;
export const RecipeSaveInput = Schema.Struct({
  draft: RecipeDraft,
  editing: Schema.optionalKey(Schema.Struct(recipeKey)),
});
export type RecipeSaveInput = typeof RecipeSaveInput.Type;
export const RecipeDeleteInput = Schema.Struct(recipeKey);
export const RecipeCaptureInput = Schema.Struct({ threadId: ThreadId });
export const RecipeReference = Schema.Struct({
  id: TrimmedNonEmptyString,
  values: Schema.Record(Schema.String, Schema.String),
});
export type RecipeReference = typeof RecipeReference.Type;
export const RecipeRunInput = Schema.Struct({
  ...recipeKey,
  values: RecipeReference.fields.values,
  projectId: ProjectId,
  commandId: CommandId,
  source: Schema.optionalKey(Schema.Literals(["web", "mobile"])),
  modelSelection: Schema.optionalKey(ModelSelection),
});
export type RecipeRunInput = typeof RecipeRunInput.Type;
export const RecipeRunResult = Schema.Struct({ threadId: ThreadId });
export class RecipeError extends Schema.TaggedError<RecipeError>()("RecipeError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export function recipeModelAvailable(
  providers: readonly ServerProvider[],
  selection: ModelSelection,
  cwd?: string,
) {
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  if (
    !provider?.enabled ||
    !provider.installed ||
    provider.status === "error" ||
    provider.status === "disabled" ||
    provider.auth.status === "unauthenticated" ||
    provider.availability === "unavailable"
  )
    return false;
  const models = provider.workspaceSnapshots?.find((s) => s.cwd === cwd)?.models ?? provider.models;
  const model = models.find((m) => m.slug === selection.model);
  return (
    !!model &&
    !provider.subProviders?.some((s) => s.name === model.subProvider && s.unavailableReason)
  );
}

export function renderRecipe(recipe: RecipeDraft, values: RecipeReference["values"]) {
  const variables = new Map(recipe.variables.map((v) => [v.name, v]));
  const parts: string[] = [];
  let offset = 0;
  let length = 0;
  for (const match of recipe.template.matchAll(variablePattern)) {
    const name = match[1]!;
    const value =
      Object.hasOwn(values, name) && values[name]?.trim()
        ? values[name]
        : variables.get(name)?.defaultValue;
    if (!value?.trim()) return { error: "missing", name } as const;
    length += match.index - offset + value.length;
    if (length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) return { error: "length" } as const;
    parts.push(recipe.template.slice(offset, match.index), value);
    offset = match.index + match[0].length;
  }
  if (length + recipe.template.length - offset > PROVIDER_SEND_TURN_MAX_INPUT_CHARS)
    return { error: "length" } as const;
  parts.push(recipe.template.slice(offset));
  return { prompt: parts.join("") } as const;
}
