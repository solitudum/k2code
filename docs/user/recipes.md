# Recipes

Save a prompt and its launch settings to start similar work in a new thread. Recipes belong to one K2 Code environment and are available on every connected device with access to it.

1. Open a thread’s menu and choose **Save as recipe**. Review the first user message and remove private details. K2 Code leaves out attachments and the rest of the conversation. Never include credentials in a recipe or its inputs.
2. Name the recipe and replace changing text with inputs, for example `Review {{area}} for {{risk}}.` Give each input a label, description or default if useful. Inputs without defaults are required.
3. Review the provider, model, options, permissions, interaction mode and workspace. Pick a project or **Choose when running**. For a new worktree, check that the base branch exists in the target project. Save.

Choose **Run recipe…** in the command palette or go to **Settings → K2 Code → Recipes**. Find the recipe, choose **Run** and fill in the inputs. **Start now** sends the prompt in a new thread. **Open as draft** lets you review and edit it first. If the saved model is unavailable, choose a replacement for this run or edit the recipe.

Use **Settings → K2 Code → Recipes** to edit, duplicate or delete a recipe. In [Scheduled tasks](./project-settings.md#scheduled-tasks-and-webhooks), a timed task can use a recipe and saved input values. Each run uses the current recipe in a new thread.

For overnight checks, turn on [Maintenance](./maintenance.md) when scheduling a recipe.

If the project is unavailable, edit the recipe to choose another project or select **Choose when running**. You can also delete the recipe. After changing a project or adding, removing or renaming inputs, reopen each affected task, check the destination, fill in any required inputs and save. If you deleted the recipe, choose another recipe or switch to a plain prompt.
