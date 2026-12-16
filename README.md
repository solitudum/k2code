# K2 Code

K2 Code is an unofficial source fork of T3 Code, independent of T3 Tools, Inc.

K2 Code runs coding agents on your machine. Use your existing subscriptions and pick up the same thread on desktop, in a browser, or on your phone. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent.

[Install K2 Code](#install-k2-code) or [build from source](#build-from-source).

## What K2 Code adds

### Multiple accounts in the model picker

Keep work and personal accounts signed in at the same time. Open **Settings → Providers → Add account**, choose [ChatGPT](./docs/user/providers-codex.md#use-multiple-accounts), [Claude](./docs/user/providers-claude.md#multiple-accounts-and-presets), or [Antigravity](./docs/user/providers-antigravity.md#multiple-accounts-and-removal), and sign in. Click the model in the composer to compare quotas and reset times. Choose an account, model, and effort level. Compatible Codex accounts can continue the same thread.

![Model picker with account quotas, reset times, and effort controls](docs/user/images/k2/model-picker.png)

### Usage by account

K2 Code splits a thread’s usage across the Codex accounts that ran its turns. Open **Usage** in the sidebar, allow access to Codex history, and choose **Tokens** or **Cost**. **Usage by Codex account** shows totals for the selected period. Costs are estimates at API prices. Unmatched turns appear under **Unattributed usage**. For Antigravity quotas, open **Usage → Limits** and choose **Verify account** if prompted. [Usage and limits](./docs/user/usage.md)

### Thread usage and prompt caching

Inspect tokens, estimated cost, and tool calls across a thread and its subagents, delegates, reviews, and audits. On web or desktop, click **Tokens** on the thread details card or choose **Thread usage** from the thread menu. Filter by role, agent, or model. Check the prompt cache hit rate or choose **Turns → Cache misses** to find sudden drops. [Thread usage](./docs/user/usage.md#one-threads-usage)

![Thread usage with token totals, cache hit rate, and a breakdown by agent](docs/user/images/k2/thread-usage.png)

### Automatic switching at usage limits

When 5% or less of a model’s quota remains, K2 Code can switch models before the next turn. If a limit interrupts work, it tries to continue immediately. Enable **Settings → Threads → Usage limits → Switch models at usage limits**. The replacement receives part of the conversation and uses its own quota. Team members and reviewers report progress in the main thread when their quota runs low. [How switching works](./docs/user/thread-sidebar.md#usage-limits-subagents-and-thread-details)

### Context and automatic compaction

Hover over the ring beside the attach button to see how much context the thread has used. To choose when the agent summarizes a long conversation, open **Settings → Providers** and select a [Codex](./docs/user/providers-codex.md#features-and-options) or [Antigravity](./docs/user/providers-antigravity.md#models-planning-and-goals) account. Set **Runtime → Auto-compact after** to at least 50,000 tokens. Antigravity also accepts a percentage such as `80%`.

### Claude API credits

New Claude sessions can use your plan’s monthly API credits. In **Settings → Providers**, open a Claude account signed in through Anthropic Console, or configure an API key from the organization linked to your plan. Turn on **Runtime → Use API credits**. New sessions count as Agent SDK usage. [Claude account setup](./docs/user/providers-claude.md#use-your-plans-api-credits)

### Teams of models

The thread’s model can split a request into tasks, assign them to other models, and check their work before replying. On web or desktop, click the **Team** button beside the model picker. Choose **Add member**, pick each member’s account, model, and effort, then select **Save**. The next turn uses the team. [Teams](./docs/user/subagents.md#teams)

### Cross-review and full audits

Reviewers check the work independently. The thread’s agent fixes findings it accepts and explains the rest. In the thread menu, choose **Cross-review…** for the thread’s changes or **Full audit…** for the entire project. Pick reviewers and rounds, or send `/cross-review` or `/audit` to use saved choices. Try `/audit sign-in` to focus on authentication. Set separate defaults and choose where to save Markdown reports in **Settings → Chat**. [Cross-review and audits](./docs/user/cross-review.md)

### Reviewer history and disagreements

Expand **Track record** under **Reviewers** to see how often each reviewer’s findings held up in this project. After a review, open **Details → Disagreements** to compare a finding with the agent’s reasoning. Choose **Side with reviewer** to require a fix. For a rejected finding, **Side with implementer** marks it as a false alarm for future reviews. [Resolve disagreements](./docs/user/cross-review.md#resolve-disagreements)

![Cross-review details with a disputed finding and the agent’s response](docs/user/images/k2/cross-review.png)

### Design canvas

Send `/design` with a description, or attach a screenshot and send `/recreate` to get an editable board beside the conversation. Return via **Open canvas** on the thread details card. Drag boards to arrange them, double-click text to edit it, or select an element to format it and pin a comment. Use **Preview size** to check different screen widths. On mobile, tap the paintbrush in the thread header to review and comment. [Design canvas](./docs/user/design-canvas.md)

![Two design variants with a pinned comment and a selected element](docs/user/images/k2/design-canvas.png)

### Shared styles, code, and exports

Reuse colors, type, and icons across boards. In **Shared styles**, choose **Import from code** to ask the agent for your project’s design tokens. Enable **Sync with code** to queue token updates in the composer as you edit styles. Choose **Code** on a board or element, pick a target, and send the prepared request. Hover over a board’s title to view it full screen or export HTML or PNG. Select an element to copy or save just its image. [Working with boards](./docs/user/design-canvas.md#work-on-boards)

### Time travel and board revisions

Revisit earlier turns without changing your checkout. On web or desktop, choose **Time travel** in the **Diff** or **Design** panel and drag the slider. Select **Back to now** to return. To compare two versions of a board, hover over its title and choose **Compare revisions**. **Restore** brings back the older content as a new revision using current shared styles. [Turn diffs](./docs/user/diffs.md#diff-pane) and [board revisions](./docs/user/design-canvas.md#compare-and-restore-revisions)

![Two saved board revisions in the side-by-side comparison](docs/user/images/k2/design-revisions.png)

### Project standards

Give agents, reviewers, and scheduled tasks the same project instructions. In **Settings → Projects**, choose a project and select **Project standards → Add rule**. To reuse rules, select an environment without a project and choose **Create profile**. Agents can propose changes. Select **Review** in the thread to approve or reject them. [Project standards](./docs/user/project-standards.md)

### Verification checks

Send `/standards` on its own and choose **Use a preset** to preview project checks. Select **Review**, decide whether to trust the commands to run automatically, then choose **Approve**. In **Full access** with the default interaction mode, trusted fast checks run after turns that change files. Expensive checks can run before a pull request. Choose **Run checks** in the command palette to run both. Enable **Automatic repairs** to let the agent try to fix failures. [Verification setup](./docs/user/project-standards.md)

### Pull request evidence

When you open a pull request through **Git actions**, K2 Code adds a **Checks run by K2 Code** table if the project has checks. It lists results and durations for the published commit. It also notes when checks ran on identical content before you committed it. Enable **Require checks before opening a PR** during setup to block this action until required checks pass. [Verification results](./docs/user/project-standards.md)

### GitHub forks

When a project has both `origin` and `upstream`, K2 Code prefers `origin` for GitHub issues and pull requests. Keep your fork as `origin` and the parent as `upstream`. To target a different repository, set an explicit default with `gh repo set-default`. [Source control](./docs/user/source-control.md)

### Reusable recipes

Save a thread’s first prompt and launch settings for similar work. Choose **Save as recipe** in the thread menu. Replace changing details with inputs such as `{{area}}` and remove private information. In **Settings → Recipes**, choose **Run**, fill in the inputs, then select **Open as draft** or **Start now**. You can also use recipes in scheduled tasks. [Recipes](./docs/user/recipes.md)

### Scheduled maintenance

Check for outdated dependencies, flaky tests, or documentation drift overnight. In **Settings → Maintenance**, choose a project and enable a template. By default, it runs daily at 03:00 in the host’s time zone and reports findings. Leave the host running. Edit the task to change the schedule, allow fixes in a worktree, or open a draft PR. [Maintenance tasks](./docs/user/maintenance.md)

### Hands-free conversations

Choose transcription and **Read aloud** in **Settings → Voice**. In an existing thread, select the headphones beside the microphone or choose **Start hands-free mode** in the web or desktop command palette. Speak when you see **Listening**. After a pause, K2 Code sends your message, reads the reply, and listens again. Handle requests on screen, then choose **Resume**. Say “Stop” to end the session. Hands-free mode is unavailable when the thread or a child thread has an HTTP MCP server enabled. [Voice input](./docs/user/voice-input.md)

### Mobile approval inbox

See which threads need you across connected environments, even without push notifications. Tap **Waiting for you** at the top of the mobile thread list. Review a request and tap **Approve** to allow it once or **Decline**. Open the thread to answer a question, sign in, or see more requests. [Mobile requests](./docs/user/mobile-notifications.md#review-requests-in-k2-code)

![Waiting for you on mobile with a pending command and a thread that needs input](docs/user/images/k2/waiting-for-you.png)

### Browser task updates

With **Settings → Browser → Agent browser access** enabled, ask Codex to check a page. When Codex sends a `::browser-complete` line, K2 Code shows **Browser task finished** with the task title. Copying the reply preserves the label and title. [Agent browser access](./docs/user/browser.md#agent-browser-access)

### Sidebar artwork

Stable builds include a **Mist** background for the sidebar header. To use it on web or desktop, choose a built-in theme and open **Settings → Appearance → Environment identification**. Select **Mist** to show the background or **None** to hide it. [Appearance and themes](./docs/user/appearance.md)

## Install K2 Code

| Platform              | How to install                                                                                                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| macOS (Apple Silicon) | Download the signed `.dmg` from the [latest K2 Code release](https://github.com/solitudum/k2code/releases/latest). Move K2 Code to Applications.                                                 |
| Windows x64           | Download the unsigned `.exe` installer from the [latest K2 Code release](https://github.com/solitudum/k2code/releases/latest). Windows SmartScreen may show a warning.                           |
| iOS                   | If you have an invitation to an internal K2 Code testing group, install the app and updates through TestFlight.                                                                                  |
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
