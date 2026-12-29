# Subagents and delegation

K2 Code supports running parallel agents—either spawned natively by a provider or delegated through K2 Code's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Fewer status updates**: Turn on **Settings → Labs → Fold background updates** on each device to fold short subagent and pull request updates once a newer reply replaces them. Answers to your messages and longer updates stay in view.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Deleting**: On web and desktop, open the subagent in the main view and choose **Delete** from its title menu. On mobile, touch and hold a finished subagent in **Agents** and choose **Delete**.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **Speed**: `service_tier` in Codex's `config.toml` does not turn on Fast or Ultrafast for a task on a different model than its parent. Those speeds need the agent to pick them, or you to save them with your default or fallback model.
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).

## Delete finished subagents

K2 Code keeps every finished subagent until you delete its parent thread. To remove them sooner, open **Settings → K2 Code → Storage**, turn on **Delete finished subagents**, and choose how many days to keep them after their last activity. It is off by default and applies to the whole machine.

- **What goes**: The subagent's conversation and command output. You can no longer open it or send it a follow-up, and this can't be undone.
- **What stays**: The result it gave the parent thread and its token use in **Thread usage**, without its tool counts. The provider's own session files are not removed.
- **What is never removed**: Subagents that are still working or haven't delivered their result, are pinned, have a side chat, an open terminal or an enabled scheduled task, or whose own worktree still exists. Subagents a provider runs itself go when you delete their parent thread.
- **Large backlogs**: Each hourly run removes up to 250. The database file usually shrinks by itself over the following hours. If **Settings → Maintenance** shows **Reclaim freed database space**, use it to shrink the file.

## Teams

Give a thread a team of models, and its agent leads them: it splits your request into tasks, hands each one to the member that suits it, and checks what comes back before it answers you. A small request may need no member.

- **Set it up**: Choose the team button next to the model picker in the composer (web and desktop). Add members with any provider, account, model, effort, and speed (**Fast**, where the model has it). The thread's own model leads; change the lead with the model picker.
- **Before or after the first message**: A new thread starts with the team you set. Change or clear an existing thread's team at any time; the next turn uses it.
- **Each task starts fresh**: A member sees only the task it is given, not your conversation or its own earlier tasks. The lead writes each task to stand alone.
- **Usage limits** — Delegated tasks keep the account, model and options the lead chose. If a member hits a limit, its task stops and the parent thread shows a notice with the reset time when available. Expand **Progress report** to read or copy what the member finished and what remains. **Open task** takes you to the child thread. The lead can assign the remaining work to another member. Enable [Switch models at usage limits](thread-sidebar.md#usage-limits-subagents-and-thread-details) for an early report at 5% or less while work continues.
- **Low quota on the lead** — With [Switch models at usage limits](thread-sidebar.md#usage-limits-subagents-and-thread-details) on, K2 Code tries the lead's model and settings on another account with the same provider before trying other models.
- **Same checkout**: Members work in the thread's checkout unless the lead gives them their own worktree.
- **Leads need K2 Code's tools**: A lead whose provider can't call K2 Code's tools, such as an ACP agent without MCP support, works on its own.
