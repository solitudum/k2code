<p align="center">
  <img src="./assets/prod/logo.svg" width="96" height="96" alt="K2 Code logo" />
</p>

<h1 align="center">K2 Code</h1>

<p align="center">
  <strong>Run all your coding agents from one app, and put them to work as a team.</strong>
</p>

<p align="center">
  K2 Code is an unofficial source fork of T3 Code, independent of T3 Tools, Inc.
</p>

<p align="center">
  <a href="https://github.com/solitudum/k2code/releases/latest"><img src="https://img.shields.io/github/v/release/solitudum/k2code?label=release&style=flat-square&color=black" alt="Latest K2 Code release" /></a>
</p>

<p align="center">
  <a href="#install-k2-code"><strong>Install</strong></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#what-k2-code-adds"><strong>Features</strong></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#performance-and-reliability"><strong>Performance</strong></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="./docs/user/README.md"><strong>User guide</strong></a>
  &nbsp;&nbsp;|&nbsp;&nbsp;
  <a href="#build-from-source"><strong>Build from source</strong></a>
</p>

![The K2 Code design canvas with two product page boards, one with a numbered comment pin](docs/user/images/k2/design-canvas.webp)

K2 Code runs coding agents on your own machine, using the subscriptions you already have. Start a thread on your desktop, then pick it up in a browser or on your phone over your local network, Tailscale or [T3 Connect](./docs/user/remote-access.md).

It works with **Claude Code**, **Codex**, **OpenCode**, **Grok Build**, **Antigravity**, **Kiro**, **Pi**, **Muse Code**, **fx**, **GitHub Copilot** and any [ACP](./docs/user/providers-acp.md) agent.

## What K2 Code adds

You get everything T3 Code does, plus the features below. K2 Code follows T3 Code's main branch, so upstream features and fixes arrive here too.

<table>
  <tr>
    <td width="33%" valign="top">
      <strong><a href="#accounts-quotas-and-usage">Accounts and usage</a></strong><br />
      Several accounts per provider, with quotas, costs and limits in one place.
    </td>
    <td width="33%" valign="top">
      <strong><a href="#teams-and-reviews">Teams and reviews</a></strong><br />
      One model leads, others do the work, and different models review the result.
    </td>
    <td width="33%" valign="top">
      <strong><a href="#design-canvas">Design canvas</a></strong><br />
      Editable boards beside the chat, from a prompt or a screenshot to code.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <strong><a href="#project-rules-and-checks">Rules and checks</a></strong><br />
      Shared project rules, and checks that can block a pull request.
    </td>
    <td width="33%" valign="top">
      <strong><a href="#recipes-and-maintenance">Recipes and maintenance</a></strong><br />
      Reusable prompts, nightly upkeep and disk cleanup.
    </td>
    <td width="33%" valign="top">
      <strong><a href="#voice-and-mobile">Voice and mobile</a></strong><br />
      Hands-free conversations and one inbox for every approval.
    </td>
  </tr>
</table>

Linked feature names open their guide. **Settings → K2 Code**, the first section in Settings on desktop, web and mobile, gathers their options in one searchable place.

### Accounts, quotas and usage

| Feature                                                                                                  | What you get                                                                                                                                                                                                                                                                                                                                                                             |
| :------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Multiple accounts**                                                                                    | Keep several [ChatGPT](./docs/user/providers-codex.md#use-multiple-accounts), [Claude](./docs/user/providers-claude.md#multiple-accounts-and-presets) and [Antigravity](./docs/user/providers-antigravity.md#multiple-accounts-and-removal) accounts signed in side by side. Add them in **Settings → Providers → Add account**. Compatible Codex accounts can continue the same thread. |
| **Model picker with quotas**                                                                             | Click the model in the composer to compare each account's remaining quota and reset times, then pick the account, model and effort.                                                                                                                                                                                                                                                      |
| [**Switching at usage limits**](./docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details) | With 5% or less left, or when a limit interrupts work, K2 Code tries the same model on another account before other models. Off by default, in **Settings → K2 Code → Usage limits**.                                                                                                                                                                                                    |
| [**Usage by account**](./docs/user/usage.md#understand-your-usage)                                       | See tokens and estimated API cost for each Codex account. Accounts you turn off or remove keep their past usage.                                                                                                                                                                                                                                                                         |
| [**Machine and model breakdowns**](./docs/user/usage.md#understand-your-usage)                           | Compare cost, tokens and sessions across connected machines. Effort, thinking and other variants are grouped under one model.                                                                                                                                                                                                                                                            |
| [**Thread usage**](./docs/user/usage.md#one-threads-usage)                                               | Click **Tokens** on the thread details card to see what a thread and all its subagents, reviews and audits spent, and which turns missed the prompt cache.                                                                                                                                                                                                                               |
| [**Estimated limits**](./docs/user/usage.md#estimated-limits)                                            | When a provider reports no live quota, as with Antigravity accounts on Google Workspace, K2 Code estimates weekly usage from local spend. Estimates are advisory and give way to live limits.                                                                                                                                                                                            |
| [**Codex context window**](./docs/user/providers-codex.md#features-and-options)                          | Set **500k** or **Max** in the model picker, even in the middle of a thread.                                                                                                                                                                                                                                                                                                             |
| **Auto-compaction**                                                                                      | Choose when [Codex](./docs/user/providers-codex.md#features-and-options), [Claude](./docs/user/providers-claude.md#compact-long-conversations) and [Antigravity](./docs/user/providers-antigravity.md#models-planning-and-goals) compact a long thread, for every account or just one. A ring beside the attach button shows how full the context is.                                    |
| [**Claude API credits**](./docs/user/providers-claude.md#use-your-plans-api-credits)                     | Let a Claude account spend your plan's monthly API credits by turning on **Use API credits**.                                                                                                                                                                                                                                                                                            |

### Teams and reviews

| Feature                                                                        | What you get                                                                                                                                                                                       |
| :----------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Teams**](./docs/user/subagents.md#teams)                                    | Click **Team** beside the model picker and add members with their own account, model and effort. The thread's model splits the request, hands out the tasks and checks the work before it replies. |
| [**Limit notices**](./docs/user/subagents.md#teams)                            | A member that hits its limit leaves a short notice with the reset time and a report of what it finished.                                                                                           |
| [**Cross-review**](./docs/user/cross-review.md)                                | Other models review the thread's changes, round after round. The agent fixes the findings it accepts and explains the rest. Send `/cross-review` to start with your saved choices.                 |
| [**Full audit**](./docs/user/cross-review.md#full-audit)                       | Reviewers read the whole project instead of one change. Send `/audit`, or `/audit billing` to focus on one area.                                                                                   |
| [**Saved reviewers**](./docs/user/cross-review.md#save-your-default-reviewers) | Keep separate reviewer lists for reviews and audits, with up to six reviewers across providers and accounts.                                                                                       |
| [**Track record**](./docs/user/cross-review.md#start-a-cross-review)           | See how often each reviewer's findings held up in this project.                                                                                                                                    |
| [**Disagreements**](./docs/user/cross-review.md#resolve-disagreements)         | Read a disputed finding next to the agent's reasoning and decide who is right. Future reviews remember your false alarms.                                                                          |
| [**Review files**](./docs/user/cross-review.md#review-files)                   | Save every review as Markdown in the project, tracked by Git or kept out of it.                                                                                                                    |
| [**Group instructions**](./docs/user/thread-sidebar.md#thread-groups-beta)     | Put threads from any project or machine in a group and write their shared instructions once.                                                                                                       |

### Design canvas

| Feature                                                                               | What you get                                                                                                                                                                  |
| :------------------------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Boards from a prompt or screenshot**](./docs/user/design-canvas.md#start-a-design) | Send `/design` with a description, or attach a screenshot and send `/recreate`, to get editable boards beside the conversation.                                               |
| [**Direct editing**](./docs/user/design-canvas.md#work-on-boards)                     | Drag boards into place, double-click text to retype it, and select an element to style it.                                                                                    |
| [**Comments**](./docs/user/design-canvas.md#work-on-boards)                           | Pin a comment to any element. The agent reads open pins and resolves them, and you can pin from your phone too.                                                               |
| [**Preview sizes**](./docs/user/design-canvas.md#work-on-boards)                      | Check a board side by side at phone, tablet, laptop, desktop or custom widths.                                                                                                |
| [**Shared styles**](./docs/user/design-canvas.md#work-on-boards)                      | Import your project's design tokens with **Import from code**, and keep both sides matching with **Sync with code**.                                                          |
| [**Board to code**](./docs/user/design-canvas.md#work-on-boards)                      | Choose **Code** on a board or element to send the agent a prepared implementation request.                                                                                    |
| [**Share and export**](./docs/user/design-canvas.md#work-on-boards)                   | Send boards or single elements through the system share menu, in the macOS app and browsers that can share files, or save them as PNG. Boards also export as HTML.            |
| [**Open and clear**](./docs/user/design-canvas.md#clear-the-canvas)                   | **Open canvas** on the thread details card brings the canvas back where you left it. **Clear canvas** deletes every board, or ask the agent to remove only the ones you name. |
| [**Revisions**](./docs/user/design-canvas.md#compare-and-restore-revisions)           | Compare two versions of a board side by side and restore the older one.                                                                                                       |
| **Time travel**                                                                       | Step through earlier turns with a slider in the **Diff** or **Design** panel without touching your checkout. **Back to now** returns.                                         |

![Two revisions of a board compared side by side](docs/user/images/k2/design-revisions.webp)

### Project rules and checks

| Feature                                                                                      | What you get                                                                                                                                                              |
| :------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [**Project standards**](./docs/user/project-standards.md)                                    | Give agents, reviewers and scheduled tasks the same rules, and reuse them across projects with profiles. Agents can propose a rule, but only you can approve it.          |
| [**Verification checks**](./docs/user/project-standards.md#set-up-checks)                    | Send `/standards` and pick a preset for your stack. In **Full access**, trusted fast checks run after turns that change files, and slower ones run before a pull request. |
| [**Automatic repairs**](./docs/user/project-standards.md#run-checks-and-read-the-result)     | Let the agent fix failed checks in the same thread, with one or two attempts. Off by default.                                                                             |
| [**Pull request evidence**](./docs/user/project-standards.md#run-checks-and-read-the-result) | In a project with checks, pull requests opened from K2 Code list each result and duration. **Require checks before opening a PR** blocks the request until they pass.     |

### Recipes and maintenance

| Feature                                                                             | What you get                                                                                                                                                                 |
| :---------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Recipes**](./docs/user/recipes.md)                                               | Save a thread's prompt and launch settings, with inputs such as `{{area}}` for the parts that change. Run it again on demand or on a schedule.                               |
| [**Nightly maintenance**](./docs/user/maintenance.md)                               | Look for outdated dependencies, flaky tests and documentation drift every night, each with its own model. A task can report, fix in a worktree or open a draft pull request. |
| [**Finished subagent cleanup**](./docs/user/subagents.md#delete-finished-subagents) | Delete old subagent conversations after a number of days. Their results and token use stay in the parent thread.                                                             |
| [**Worktree disk cleaner**](./docs/user/project-settings.md#worktree-disk-cleaner)  | Find linked worktrees and leftover folders, see their size and remove the merged and orphaned ones. Main checkouts and active worktrees are protected.                       |

### Voice and mobile

| Feature                                                                              | What you get                                                                                                                                             |
| :----------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Hands-free mode**](./docs/user/voice-input.md#work-hands-free)                    | Speak, pause, and K2 Code sends the message, reads the reply aloud and listens again. Start it with the headphones beside the microphone or `mod+alt+v`. |
| [**Approval inbox**](./docs/user/mobile-notifications.md#review-requests-in-k2-code) | Tap **Waiting for you** on your phone to approve or decline requests from every connected machine, even without push notifications.                      |

### Everyday details

- **Your fork first.** With both `origin` and `upstream` remotes, GitHub issues and pull requests target `origin`. Run `gh repo set-default` to choose another repository.
- **Newest default model.** New threads move to the latest version of [your default model](./docs/user/project-settings.md#default-model) and keep your effort and options. Choose an older version to stay on it.
- **Threads that stay.** Turn off [**Settle threads automatically**](./docs/user/thread-sidebar.md#settlement-rules-and-hooks) to keep every thread until you settle it yourself.
- **Whole groups at once.** On web and desktop, drag a [group's heading](./docs/user/thread-sidebar.md#thread-groups-beta) between **Pinned** and **Active** to pin or unpin all its threads.
- **Links open where you expect.** Images and videos open in a preview, and [other files](./docs/user/diffs.md#workspace-files) open in the side panel. **Settings → Chat → Open file links in** can switch those files to a dialog.
- **Emails stay private.** Provider rows show each account's email and plan. An email is blurred until you click it, unless you turn off **Blur account emails**.
- **Clean browser results.** When Codex finishes a [browser task](./docs/user/browser.md#agent-browser-access), the reply shows its title instead of a raw directive.
- **Mist.** A K2 Code background for the sidebar header, in **Settings → Appearance → Environment identification** with [built-in themes](./docs/user/appearance.md).

## Performance and reliability

Long sessions with many agents should stay fast and light. Each row compares K2 Code right before and right after the linked change, measured during development. Your numbers will differ.

| Measurement                                                 |        Before |         After |                       Change                       |
| :---------------------------------------------------------- | ------------: | ------------: | :------------------------------------------------: |
| Peak server memory, two busy agents                         | 690 to 773 MB | 448 to 463 MB | [#91](https://github.com/solitudum/k2code/pull/91) |
| Peak desktop window memory, same load                       |        642 MB | 391 to 412 MB | [#91](https://github.com/solitudum/k2code/pull/91) |
| Chat frame rate during a burst of tool calls                |        85 fps |       120 fps | [#92](https://github.com/solitudum/k2code/pull/92) |
| Building the **Thread usage** report for 158 agents         |         5.3 s |         37 ms | [#76](https://github.com/solitudum/k2code/pull/76) |
| Panning a canvas with 40 boards, 95th percentile frame      |       46.8 ms |       13.0 ms | [#62](https://github.com/solitudum/k2code/pull/62) |
| Loading the server code on the first launch after an update |        425 ms |        270 ms | [#94](https://github.com/solitudum/k2code/pull/94) |

- **Memory comes back.** Closed chats, images and PDFs no longer stay in memory, and idle device helpers and database readers shut down by themselves.
- **Accounts stay apart.** On macOS, each Antigravity account keeps its own Google sign-in instead of sharing one Keychain entry.
- **Delegates back off.** When a provider connection or proxy fails, new delegated tasks for that account start one at a time and speed up again as they succeed.
- **Rules survive forks and rewinds.** Copied and rewound threads keep the right project standards and group instructions.

## Install K2 Code

| Platform                  | How to install                                                                                                                                                                            |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **macOS** (Apple Silicon) | Download the signed `.dmg` from the [latest release](https://github.com/solitudum/k2code/releases/latest) and move K2 Code to Applications.                                               |
| **Windows** x64           | Download the `.exe` installer from the [latest release](https://github.com/solitudum/k2code/releases/latest). It is unsigned, so Windows SmartScreen may show a warning.                  |
| **iOS**                   | Join the [K2 Code beta on TestFlight](https://testflight.apple.com/join/f61CgPJP) from an iPhone or iPad with TestFlight installed.                                                       |
| **Android**               | Download and open the signed `.apk` from the newest [mobile release](https://github.com/solitudum/k2code/releases?q=mobile-v), tagged `mobile-v*`. Install a newer APK over it to update. |

Both desktop apps update automatically and store local data in `~/.k2` by default. If the `k2` command is missing, choose **Settings → About → k2 command → Install**. Follow [remote access](./docs/user/remote-access.md) to connect your phone.

### Sign in to an agent

You need at least one agent installed and signed in on the machine that runs K2 Code. For example:

| Agent       | Install                                                       | Sign in             |
| :---------- | :------------------------------------------------------------ | :------------------ |
| Claude Code | [Install Claude Code](https://claude.com/product/claude-code) | `claude auth login` |
| Codex       | [Install Codex CLI](https://developers.openai.com/codex/cli)  | `codex login`       |

See [provider setup](./docs/user/install.md#providers) for every other agent.

## Build from source

Install [Vite+](https://viteplus.dev/guide/) and run these commands from the repository root.

```sh
vp i
vp run dev --home-dir "$PWD/.t3" --no-seed
```

Open the pairing URL printed by the dev runner. To build the app on an Apple Silicon Mac, run the following command after `vp i`.

```sh
vp run dist:desktop:artifact --platform mac --target dir --arch arm64 --output-dir release/k2-builds.noindex
```

Copy K2 Code.app from `release/k2-builds.noindex/mac-arm64` to Applications. See the [development guide](./docs/operations/00_development.md) for prerequisites and other platforms.

## Documentation

| Guide                                               | What it covers                                 |
| :-------------------------------------------------- | :--------------------------------------------- |
| [Install and first run](./docs/user/install.md)     | Desktop, mobile, WSL and provider setup        |
| [Remote access](./docs/user/remote-access.md)       | Connecting from a phone or another machine     |
| [Permission modes](./docs/user/permission-modes.md) | When agents ask before they act                |
| [Source control](./docs/user/source-control.md)     | Branches, commits, issues and pull requests    |
| [Outside agents](./docs/user/outside-agents.md)     | Connecting other agents to K2 Code over MCP    |
| [FAQ](./docs/user/faq.md)                           | Common questions on accounts, cost and privacy |

The [user guide](./docs/user/README.md) lists every feature, and the [docs index](./docs/README.md) adds the internals and runbooks.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged, and features need an approved discussion first. Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you open a pull request. The [development runbook](./docs/operations/00_development.md#first-checkout) gets you a working checkout, and the [architecture overview](./docs/internals/01_architecture.md) explains how K2 Code works.

For T3 Code itself, use its [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas) board for feature requests and its [Discord](https://discord.gg/jn4EGJjrvv) for help.

## Looking for T3 Code?

T3 Code has its own apps for macOS, Windows, Linux, iOS and Android. Get them from the [T3 Code download page](https://t3.codes/download), or follow the [T3 Code installation guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md) for package managers, the `t3` command, nightly builds, WSL and NixOS.

## License and trademarks

The source code in this repository is licensed under the [MIT License](./LICENSE).

The MIT License applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding or trade dress, including the **T3 Code** name, wordmark, logos and application icons. K2 Code is not affiliated with, endorsed by or maintained by T3 Tools, Inc.

If you fork, redistribute or build on this source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos and application icons in any public fork, build, website, package or app store listing.
- **Say clearly that your project is unofficial.** Do not use the T3 Code name, wordmark, logo or branding without making it unmistakably clear that your project is not affiliated with or endorsed by T3 Tools, Inc.

Using that branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full policy.
