# Maintenance tasks

In **Settings → K2 Code → Maintenance tasks**, choose a project, pick a model (and effort or speed) for each check if you want something other than the project default, and turn on the checks you want. You can also search for **Set up maintenance** in the command palette. K2 Code creates a [scheduled task](./project-settings.md#scheduled-tasks-and-webhooks) that runs daily at 03:00 in the environment’s local time. Leave the host running overnight.

To use your own [recipe](./recipes.md), select it in **Scheduled tasks**, fill in its inputs and turn on **Maintenance**. Each run uses the current recipe text. The task has its own model, permissions and workspace settings, and you can change its model directly from its row in **Maintenance tasks**.

## Choose what happens overnight

Edit the task to choose days, time, scope, model, permissions and a time limit. Each run gets a new thread. By default, K2 Code checks the remote’s current default branch and creates a worktree at the exact commit it fetched. If the remote doesn’t identify its default branch, choose a base explicitly.

A new worktree requires a Git project. For a report in a non-Git project, choose **Run in the project folder**. This gives the agent direct access to your files without worktree isolation. Resetting the task restores the worktree default, so you’ll need to make that choice again.

- **Report only** asks the agent to use read-only checks and leave files unchanged. This is the default.
- **Fix in its worktree** lets the agent leave local changes for review.
- **Fix and open a draft PR** lets the agent publish fixes. K2 Code requires a draft and refuses to open a PR on a host that cannot create drafts.

K2 Code blocks pushes and pull request creation through its built-in Git and PR tools for the first two options. The publishing rules follow any threads the maintenance agent starts. If you fork a report yourself, the fork uses your usual publishing permissions.

A provider’s own shell follows its permission settings. For example, **Full access** can let a provider run `git push` directly. Maintenance defaults to **Approval required**. A command that needs approval may wait until the time limit.

K2 Code requests an interruption after 30 minutes by default. Editing, moving or deleting a task leaves the current run’s deadline in place. After a restart, K2 Code uses the time remaining. If it cannot stop the run, it shows a warning and retries while the run is active.

## Review results

Open the last run’s thread from **Maintenance** to read the report. By default you get a notification for findings, errors or an inconclusive report. This includes checks that could not start or reached their time limit. Choose **Always** for every result or **Never** to silence results. Approval and input requests still reach you.

A scheduled check skips a commit it already checked successfully with the same settings. Changing the scope, action, base, recipe or inputs makes it run again. Checks in the project folder always run. Turn off skipping for checks that can change without a new commit, such as security advisories. **Run now** ignores the unchanged-branch check. If you’re already running an agent in the project or worktree, maintenance skips the run and shows why.

Switch a task off to pause it and back on to resume. Resetting to template defaults keeps a paused task paused. Delete it from **Scheduled tasks** to remove its saved configuration. In the Nitro mobile client, you can toggle a check, choose its model, open its last report or reset it. Use the web, desktop or React Native app to edit other task settings.
