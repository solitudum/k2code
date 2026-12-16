# Maintenance tasks

In **Settings → Maintenance**, choose a project and turn on a check. You can also search for **Set up maintenance** in the command palette. K2 Code creates a [scheduled task](./project-settings.md#scheduled-tasks-and-webhooks) that runs daily at 03:00 in the environment’s local time. Leave the host running overnight.

To use your own [recipe](./recipes.md), select it in **Scheduled tasks**, fill in its inputs and turn on **Maintenance**. Each run uses the current recipe text. The task has its own model, permissions and workspace settings.

## Choose what happens overnight

Edit the task to choose days, time, scope, model, permissions and a time limit. By default, each run gets a new thread and a new worktree from the default branch. K2 Code requests an interruption after 30 minutes.

- **Report only** asks the agent to use read-only checks and leave files unchanged. The provider and permission mode determine what the agent can actually do. A command that needs approval may wait until the time limit.
- **Fix in its worktree** lets the agent leave local changes for review.
- **Fix and open a draft PR** asks the agent to use K2 Code’s built-in pull request tool for fixes. If the tool is unavailable, review the changes locally.

## Review results

Open the last run’s thread from **Maintenance** to read the report. By default you get a notification for findings, errors or an inconclusive report. You can choose to receive all or no completion notifications.

A scheduled check skips a default-branch commit it already checked successfully. Turn this off for checks that can change without a new commit, such as security advisories. **Run now** ignores the unchanged-branch check. If you’re already running an agent in the project or worktree, maintenance skips the run and shows why.

Switch a task off to pause it and back on to resume. Resetting to template defaults keeps a paused task paused. Delete it from **Scheduled tasks** to remove its saved configuration.
