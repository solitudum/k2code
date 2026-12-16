# Project standards

Open **Settings → Projects → Project standards** or search for **Project standards** in the command palette on web or desktop. Choose a project and add an instruction, such as “Use pnpm for package changes.” Projects start without rules or checks. To open the current project’s rules from chat, assign **Project standards** a shortcut in **Settings → Keybindings**.

To reuse rules, select an environment with no project selected. Create a profile, add rules and optionally make it the environment default. In a project, pick a saved profile or **No profile**. Editing or disabling an inherited rule changes it only in that project. Disabling a saved profile pauses its rules in all projects using it. Local rules stay active. Reset one override to follow its profile again. Resetting the whole project removes local rules and restores the environment default. Each environment keeps its own approvals.

## Set up checks

Send `/standards` by itself in chat on web, desktop or mobile. It also works in a new thread before you send your first message.

- **Use a preset** to preview checks for your stack. K2 Code reads project scripts, manifests and CI configuration. Detection runs no commands. Fill in or remove any unconfigured checks. An unconfigured required check blocks verification. On mobile, finish setting up incomplete presets on web or desktop before approving them.
- **Use a saved profile** to apply shared instructions and checks. On web or desktop, open **Verification checks** in Settings to customize the list for a project or edit the shared profile.
- **Set up with the agent** prepares a message. Send it to ask the agent to inspect your project, discuss conventions and propose checks for review.

Review each shell command, its working directory relative to the project folder, and its timeout. Commands run on the computer hosting the project. A command such as `npm test` can execute code from the checkout. Only trust projects whose code you are willing to run. Cancel setup to keep your current settings.

Choose **Trust these commands to run automatically in this project** and approve to enable automatic checks. Each project needs its own trust, even when it inherits a profile. Changing the checks or redirecting the project folder to another checkout requires renewed trust. To turn automatic execution off, edit the project’s checks, choose **Review**, turn trust off and approve. You can still run approved checks manually with permission to run commands.

## Review a proposal

Ask an agent to propose a rule. Open **Review** in the thread or choose the project in Settings. Compare the current and proposed instructions, edit the proposal if needed, then approve or reject it. Review the exact commands before approving a proposal that includes checks. Only people can approve changes or trust commands for automatic execution. If the rules have changed, review the new version before approving. If the original rule is gone, reject the proposal and ask for a new one. On mobile you can read the rules, approve current proposals and reject proposals.

## What agents receive

K2 Code sends enabled rules to every agent it starts for the project, including reviewers and scheduled work. Changes apply on the next prompt. If you change a rule while OpenCode is working, it takes effect with your next message after the turn ends. Native commands, work already in progress and subagents managed directly by a provider may miss updates. Start a new thread if the earlier rules still appear in conversation history.

A model can miss an instruction. The verification gate enforces the required checks you configure. A passing result covers only what those commands tested.

## Run checks and read the result

In **Full access** with the default interaction mode, trusted fast checks run after a completed turn changes files. When you choose **Run checks**, K2 Code runs fast and expensive checks together. In an idle, trusted thread with the same access, K2 Code also runs expensive checks before opening a pull request. Turning off **Require checks before opening a PR** lets the PR proceed even if those checks fail. On web and desktop you can run checks from the command palette or assign a shortcut. In restricted modes, an authorized person can run checks manually.

Expand the status in chat to see individual results or cancel a run. **Rerun** is available for the current trusted checks. On web and desktop, expand a check for its log. Output is limited and redacted. Each command defaults to five minutes. You can set a timeout of up to fifteen minutes per command. The entire job has a fifteen-minute limit.

- **Stale** means the checkout or settings changed. Run the checks again.
- **Unverified** means K2 Code couldn't establish what changed or finish verification. Check that the project has a Git baseline.
- **Blocked** means a required command is missing or execution is restricted. Review the commands, trust and access mode.
- **Interrupted** means the server stopped during execution. Review the output before rerunning. Queued checks resume when the server restarts.

With **Require checks before opening a PR** enabled, commit or set aside staged, unstaged and untracked changes across the Git checkout first. Clear any `assume-unchanged` or `skip-worktree` flags, which can hide edits from Git.

K2 Code can reuse the latest completed result across threads when it covers the same checks, project folder, checkout and commit. Only a run on one clean checkout can qualify. If a later run fails, including a turn that checked several repositories, K2 Code runs the checks again before opening the PR when automatic execution is allowed. Optional failures remain visible and do not block the PR. If an optional check’s working directory is missing, K2 Code skips that check.

An agent can open a PR during a turn if the clean commit already passed the required checks. Otherwise, run the checks and retry. Keep the same branch checked out during verification. K2 Code pushes the verified commit and confirms the branch at the push URL before opening the PR. If the remote has advanced, reconcile the branch and verify the new commit.

When K2 Code opens a pull request for a project with checks, it adds a **Checks run by K2 Code** table at the top of the description’s **Verification** section, adding that section if needed. The table names the commit the pull request points at and lists each check’s result and duration for that commit only. Results from an earlier commit, from uncommitted changes or from before the project’s standards changed show as **Not verified**. With advisory checks, the table says how many required checks failed. Your own notes in that section stay below the table. The table isn’t updated if you edit the description later.

**Automatic repairs** are off by default. Choose one or two attempts to let the agent work on failed checks in the same thread. Repairs stop on repeated failures, new work, permission changes or infrastructure errors. Reviewer side chats never start automatic repairs. You can also choose **Fix** on a failed result on web or desktop.

### Current limits for strict verification

Strict mode checks the project, branch and commit before K2 Code opens a pull request through its built-in flow. Agents with shell access in **Full access** mode can still push commits or open pull requests directly. Anyone who changes the Git configuration while K2 Code prepares a pull request can also publish to a different destination than the one K2 Code verified.

- **Separate Git metadata.** If you used `git init --separate-git-dir`, K2 Code can’t confirm required checks, so open the PR outside K2 Code or use a standard checkout.
- **Projects sharing a repository.** If any K2 Code project requires checks for a folder, PRs from that folder or its subfolders need passing checks in every worktree, even when another project there uses advisory checks. K2 Code refuses the PR if more than one strict project applies or the project folder is missing or points outside the branch’s checkout.
- **Remotes and forks.** Use a remote K2 Code recognizes, with one fetch URL and one identical push URL for the PR branch. Git URL rewrites that change the configured URL and multiple push destinations are unsupported. For a fork, use a separate remote on the same host with the same port settings. K2 Code must be able to select the fork explicitly as `owner:branch`. GitHub and Forgejo require a same-named fork. GitLab also gets the full source project path. For a private PR, the remote must match the provider’s private companion repository.

These limits apply to the built-in PR flow when at least one check is required. Advisory checks never block a PR because of the project or remote setup.
