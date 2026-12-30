# K2 Code

K2 Code is an unofficial source fork of T3 Code, independent of T3 Tools, Inc.

K2 Code runs coding agents on your machine. Use your existing subscriptions and pick up the same thread on desktop, in a browser, or on your phone. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent.

[Install K2 Code](#install-k2-code) or [build from source](#build-from-source).

## What K2 Code adds

Everything T3 Code does, plus the features below. Each one links to its full guide. **Settings → K2 Code**, the first section in Settings on desktop, web and mobile, gathers their settings in one searchable place.

### Accounts, quotas and usage

**Multiple accounts.** Keep work and personal accounts signed in side by side. Open **Settings → Providers → Add account** and sign in to another [ChatGPT](./docs/user/providers-codex.md#use-multiple-accounts), [Claude](./docs/user/providers-claude.md#multiple-accounts-and-presets) or [Antigravity](./docs/user/providers-antigravity.md#multiple-accounts-and-removal) account. Click the model in the composer to compare quotas and reset times, then pick the account, model and effort. Compatible Codex accounts can continue the same thread.

**Usage by account.** Open **Usage** in the sidebar, allow access to Codex history, and choose **Tokens** or **Cost** to see **Usage by Codex account**. Costs are estimates at API prices. Accounts you turn off or remove keep their past usage; turn off **Show in Usage** first to leave one out. For Antigravity quotas, open **Usage → Limits** and choose **Verify account** if asked. [Usage and limits](./docs/user/usage.md)

**Environment and model breakdowns.** In **Usage**, switch **Breakdown** to **Environment** on desktop or web (or check **By environment** on mobile) to compare deduplicated cost, tokens, sessions and provider mix across connected machines; click an environment row to filter the page to that machine and click again to return to all environments. Effort, thinking, context-window, snapshot-date and routing variants (such as `gemini-4-neon-xhigh` and `gemini-4-neon-high`) are grouped under their canonical model across **Usage**, **Thread usage** and **Model prices**; click a model row on desktop or web to inspect its **Variants** breakdown. [Usage and limits](./docs/user/usage.md#understand-your-usage)

**Estimated subscription limits.** When an account does not report live subscription quotas (such as Antigravity Google Workspace / Gemini for business accounts), K2 Code estimates weekly usage from locally recorded API-equivalent spend in **Usage → Limits**, the model picker, composer usage limits, thread details and mobile widgets. Choose **Configure estimate** or **Estimate usage** on an account to pick **Auto**, **Team Standard**, **Team Premium**, a **Custom** weekly USD budget or **Off**, and choose a **Rolling 7 days** or **Weekly (Sun 00:00 PT)** reset cycle. Estimates appear with `~` and dashed bars, are advisory only and switch to live limits automatically if the provider starts reporting them. [Estimated limits](./docs/user/usage.md#estimated-limits)

**Thread usage.** Click **Tokens** on the thread details card, or choose **Thread usage** in the thread menu. You see tokens, estimated cost and tool calls for the thread and its subagents, delegates, reviews and audits. Filter by role, agent or model, and use **Turns → Cache misses** to find turns where the prompt cache stopped hitting. [Thread usage](./docs/user/usage.md#one-threads-usage)

**Switching at usage limits.** Turn on **Settings → K2 Code → Usage limits → Switch models at usage limits**. With 5% or less left before a turn or if a limit interrupts work, K2 Code tries the same model on another account with the same provider before trying other models. Delegated tasks stay with their assigned member and stop at the limit. [How switching works](./docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details)

**Context window.** For a Codex thread, click the model in the composer and set **Context window** to **500k** or **Max**, the largest window the model supports. Changing it mid-thread keeps the conversation. Default model settings take the option too. [Codex options](./docs/user/providers-codex.md#features-and-options)

**Auto-compaction.** Hover over the ring beside the attach button to see how full the context is and when automatic compaction triggers. Set environment-wide **Auto-compact after** defaults once for [Antigravity](./docs/user/providers-antigravity.md#models-planning-and-goals) (50,000+ tokens or a percentage such as `80%`), [Codex](./docs/user/providers-codex.md#features-and-options) (50,000+ tokens), and [Claude](./docs/user/providers-claude.md#compact-long-conversations) (100,000–1,000,000 tokens) in **Settings → K2 Code → Providers** (or **Settings → Providers → Advanced** on web/desktop). To override a default, open the account in **Settings → Providers** and change **Auto-compact after** (under **Launch settings** on web and desktop).

**Claude API credits.** New Claude sessions can draw on your plan's monthly API credits. Open a Claude account in **Settings → Providers** and turn on **Use API credits** (under **Launch settings** on web and desktop). The account must be signed in through Anthropic Console or use an API key from the organization linked to your plan. [Claude setup](./docs/user/providers-claude.md#use-your-plans-api-credits)

### Teams and reviews

**Group instructions.** Choose **New group** in the sidebar, select threads across projects or machines, and write instructions once. New threads in the group get them from their first turn. [Thread groups](./docs/user/thread-sidebar.md#thread-groups-beta)

**Teams.** Click **Team** beside the model picker, choose **Add member**, pick each member's account, model and effort, then select **Save**. From the next turn, the thread's model splits the request into tasks, hands them to members and checks their work before it replies. If a member hits a usage limit, its task stops and the thread shows a short notice with the reset time; expand it to read what the member finished. [Teams](./docs/user/subagents.md#teams)

**Cross-review and audits.** In the thread menu, choose **Cross-review…** to have other models review the thread's changes, or **Full audit…** to review the whole project. Pick reviewers and rounds, or send `/cross-review` or `/audit` to reuse your saved choices (`/audit sign-in` focuses on one area). The agent fixes the findings it accepts and explains the rest. [Cross-review and audits](./docs/user/cross-review.md)

**Reviewer track record.** Expand **Track record** under **Reviewers** to see how often each reviewer's findings held up in this project. After a review, **Details → Disagreements** shows each disputed finding next to the agent's reasoning. **Side with reviewer** requires a fix; **Side with implementer** marks it as a false alarm for future reviews. [Resolve disagreements](./docs/user/cross-review.md#resolve-disagreements)

### Design canvas

**Boards from a prompt or a screenshot.** Send `/design` with a description, or attach a screenshot and send `/recreate`, to get editable boards beside the conversation. Drag boards around, double-click text to edit it, and select an element to style it or pin a comment. **Preview size** checks other screen widths. **Open canvas** on the thread details card brings the canvas back where you left it; on mobile, tap the paintbrush in the thread header. **Clear canvas** in the bottom-right corner deletes every board, or ask the agent to remove only the boards you name. [Design canvas](./docs/user/design-canvas.md)

**Share what you select.** Choose the share button on a board or a selected element to send a PNG of it through your system's share menu: AirDrop, Messages, Mail and more. `Shift`-click several boards to share them together. Available in the macOS app and in browsers that can share files. [Sharing boards](./docs/user/design-canvas.md#work-on-boards)

![Two product page boards on the design canvas, one with a numbered comment pin](docs/user/images/k2/design-canvas.webp)

**Shared styles and code.** In **Shared styles**, **Import from code** asks the agent for your project's design tokens, and **Sync with code** queues token updates in the composer as you edit. Choose **Code** on a board or element to send a prepared implementation request. Hover over a board title to view it full screen or export HTML or PNG. [Working with boards](./docs/user/design-canvas.md#work-on-boards)

**Revisions and time travel.** Hover over a board title and choose **Compare revisions** to see two versions side by side. **Restore** brings the older one back as a new revision. **Time travel** in the **Diff** or **Design** panel steps through earlier turns with a slider without touching your checkout; **Back to now** returns. [Turn diffs](./docs/user/diffs.md#diff-pane) and [board revisions](./docs/user/design-canvas.md#compare-and-restore-revisions)

![Two revisions of a board compared side by side](docs/user/images/k2/design-revisions.webp)

### Project rules and checks

**Project standards.** Give agents, reviewers and scheduled tasks the same project rules in **Settings → K2 Code → Project standards → Add rule**. To reuse rules across projects, select the environment instead of a project and choose **Create profile**. When an agent proposes a rule change, choose **Review** in the thread to accept or reject it. [Project standards](./docs/user/project-standards.md)

**Verification checks.** Send `/standards` and choose **Use a preset**. Review the commands, decide whether they may run on their own, and choose **Approve**. In **Full access** with the default interaction mode, trusted fast checks run after every turn that changes files; slower checks run before a pull request. **Run checks** in the command palette runs them all, and **Automatic repairs** lets the agent fix failures. [Verification](./docs/user/project-standards.md)

**Pull request evidence.** When you open a pull request from **Git actions**, K2 Code adds a **Checks run by K2 Code** table with each check's result and duration for the published commit. Turn on **Require checks before opening a PR** to block the pull request until required checks pass. [Verification results](./docs/user/project-standards.md)

### Recipes and maintenance

**Recipes.** Choose **Save as recipe** in the thread menu to keep a thread's first prompt and launch settings. Replace the parts that change with inputs such as `{{area}}`. Later, choose **Run** in **Settings → K2 Code → Recipes**, fill in the inputs, and select **Open as draft** or **Start now**. Scheduled tasks can run recipes too. [Recipes](./docs/user/recipes.md)

**Nightly maintenance.** In **Settings → K2 Code → Maintenance tasks**, pick a project, choose the model (and effort or speed) for each check right on its row, and turn on templates to look for outdated dependencies, flaky tests or documentation drift. Each check runs daily at 03:00 host time with its own model and reports what it finds. Edit a task to change its schedule, let it fix things in a worktree, or open a draft PR. The host must stay on. [Maintenance tasks](./docs/user/maintenance.md)

**Finished subagent cleanup.** Every subagent and team task keeps its full conversation and command output, which can add gigabytes to K2 Code's database. In **Settings → K2 Code → Storage**, turn on **Delete finished subagents** and choose how many days to keep them. Their results and token use stay in the parent thread. [Delete finished subagents](./docs/user/subagents.md#delete-finished-subagents)

**Worktree disk cleaner.** Open **Settings → K2 Code → Worktree disk cleaner** on desktop, web or mobile, for an environment or a single project, and choose **Scan worktrees**. K2 Code lists linked Git worktrees and leftover managed folders with measured disk size and status (**Active**, **Dirty**, **Merged**, **Orphaned** or **Idle**). Main checkouts and active worktrees (running or queued threads, open terminals, live sessions, scheduled tasks or the server's working directory) are protected and cannot be removed. Use **Select safe** (**Remove safe worktrees** on mobile) to pick merged and orphaned worktrees, turn on **Delete merged local branches** if you want their merged branches pruned too, and confirm before deleting dirty worktrees. [Worktree disk cleaner](./docs/user/project-settings.md#worktree-disk-cleaner)

### Voice and mobile

**Hands-free mode.** Set up transcription and **Read aloud** in **Settings → Voice**. In a thread, select the headphones beside the microphone, press `mod+alt+v`, or choose **Start hands-free mode** in the command palette. Speak when you see **Listening**. After a pause, K2 Code sends your message, reads the reply aloud and listens again. When a request needs you, handle it on screen and choose **Resume**. Say "Stop" to end. Hands-free mode is off while the thread or one of its child threads uses an HTTP MCP server. [Voice input](./docs/user/voice-input.md)

**Approval inbox on mobile.** Tap **Waiting for you** at the top of the thread list to see every request waiting across your connected environments, even without push notifications. Tap **Approve** to allow a request once, or **Decline**. Open the thread to answer a question or sign in. [Mobile requests](./docs/user/mobile-notifications.md#review-requests-in-k2-code)

### Smaller differences

- With both `origin` and `upstream` remotes, GitHub issues and pull requests target `origin`. Run `gh repo set-default` to choose another repository. [Source control](./docs/user/source-control.md)
- The default model moves to its newest version by itself, keeping your effort and options. Choose an older version as the default, or turn off **Settings → K2 Code → Threads → Always use the latest model version**, to stay on it. [Default model](./docs/user/project-settings.md#default-model)
- Turn off **Settings → K2 Code → Threads → Settle threads automatically** to keep every thread until you settle it, even after a quiet scheduled run. [Automatic settlement](./docs/user/thread-sidebar.md)
- On web and desktop, drag a thread group's heading between **Pinned** and **Active** to pin or unpin the whole group. [Thread groups](./docs/user/thread-sidebar.md#thread-groups-beta)
- When Codex finishes a browser task, the reply shows **Browser task finished** with the task title instead of a raw `::browser-complete` line. [Agent browser access](./docs/user/browser.md#agent-browser-access)
- On web and desktop, a click on an image or video link in a chat opens its preview, and any other file opens in the right panel. To open files over the chat instead, set **Settings → Chat → Open file links in** to **Dialog**. [Reading and editing files](./docs/user/diffs.md)
- **Settings → Appearance → Environment identification** offers a **Mist** background for the sidebar header with built-in themes. [Appearance](./docs/user/appearance.md)
- Provider rows in **Settings → Providers** display each account's signed-in email and plan (including Google Workspace plans for Antigravity). Emails stay blurred until clicked; turn off **Settings → K2 Code → Providers → Blur account emails** to always show them. [Antigravity](./docs/user/providers-antigravity.md#models-planning-and-goals)

## Install K2 Code

| Platform              | How to install                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS (Apple Silicon) | Download the signed `.dmg` from the [latest K2 Code release](https://github.com/solitudum/k2code/releases/latest). Move K2 Code to Applications.                                                 |
| Windows x64           | Download the unsigned `.exe` installer from the [latest K2 Code release](https://github.com/solitudum/k2code/releases/latest). Windows SmartScreen may show a warning.                           |
| iOS                   | Join the [K2 Code beta on TestFlight](https://testflight.apple.com/join/f61CgPJP) from an iPhone or iPad with TestFlight installed.                                                              |
| Android               | Download and open the signed `.apk` from the newest [K2 Code Mobile release](https://github.com/solitudum/k2code/releases?q=mobile-v) tagged `mobile-v*`. Install a newer APK over it to update. |

Both desktop apps update automatically and store local data in `~/.k2` by default. If the `k2` command is missing, choose **Settings → About → k2 command → Install**. Follow [remote access](./docs/user/remote-access.md) to connect your phone.

### Sign in to an agent

Install and sign in to at least one agent on the host machine. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. See [provider setup](./docs/user/install.md#providers) for other agents.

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

## Official T3 Code downloads

These downloads install the upstream T3 Code apps. The [T3 Code installation guide](https://github.com/pingdotgg/t3code/blob/main/docs/user/install.md) covers agent setup, nightly builds, AppImage, WSL, and NixOS.

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager.

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, run this in PowerShell.

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
