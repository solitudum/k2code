import {
  type Recipe,
  type RecipeDraft,
  type RecipeReference,
  type RecipeSummary,
  recipeSizeProblem,
} from "@t3tools/contracts/recipe";
import { recipeHasCredentials } from "@t3tools/shared/credentials";
import { isProviderSignOutPrompt } from "@t3tools/shared/providerCommands";
import { msg, type M } from "gt-i18n";

export type RecipeAction = { summary: RecipeSummary; action: "edit" | "duplicate" | "run" };

export function recipeFormState(recipe: Recipe, action: RecipeAction["action"]) {
  switch (action) {
    case "run":
      return { draft: recipe, running: recipe };
    case "edit":
      return { draft: recipe, editing: recipe };
    case "duplicate":
      return { draft: { ...recipe, name: recipe.name + " (2)" } };
  }
}

export function recipeFormProblem(
  draft: RecipeDraft,
  values: RecipeReference["values"],
  resolve: M,
  {
    prompt,
    canManageProviders,
    supportsPlan,
  }: {
    prompt: string | undefined;
    canManageProviders?: boolean;
    supportsPlan: boolean;
  },
) {
  switch (recipeSizeProblem(draft, values)) {
    case "template":
      return resolve(msg("Shorten the recipe prompt to 64,000 characters or fewer."));
    case "count":
      return resolve(msg("Use at most 64 recipe inputs."));
    case "value":
      return resolve(msg("Limit each input value, label and description to 8,192 characters."));
  }
  if (recipeHasCredentials(draft, values, prompt))
    return resolve(msg("Remove credentials from the recipe and its inputs."));
  if (
    prompt &&
    canManageProviders === false &&
    isProviderSignOutPrompt({ text: prompt, attachments: [] })
  )
    return resolve(msg("You need permission to manage providers to run this command."));
  if (!supportsPlan && draft.interactionMode === "plan")
    return resolve(msg("This provider does not support Plan mode."));
  return null;
}
