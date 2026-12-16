import * as Git from "../vcs/GitVcsDriver.ts";
import * as Projects from "../project/ProjectService.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Recipes from "../recipes/RecipeService.ts";
import * as ScheduledTasks from "./ScheduledTaskService.ts";

export const layer = ScheduledTasks.layer.pipe(
  Layer.provide(
    Layer.merge(Layer.mock(Git.GitVcsDriver)({}), Layer.mock(Projects.ProjectService)({})),
  ),
  Layer.provide(
    Layer.mock(Recipes.RecipeService)({
      scheduleChanges: PubSub.sliding<void>(1).pipe(Effect.flatMap(PubSub.subscribe)),
    }),
  ),
);
