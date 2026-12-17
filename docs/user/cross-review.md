# Cross-review

Have other agents review what a thread changed. Each reviewer reads the change and lists findings. The thread's own agent then weighs every finding, fixes the ones it agrees with and says why it rejected or deferred the rest. Reviewers look again at what changed, round after round, until they find nothing new or the round limit is reached.

## Start a cross-review

- **Menu**: Open the thread's menu (sidebar, command palette, or the mobile thread menu) and choose **Cross-review…**.
- **Composer**: Type `/cross-review` and press Enter. It starts right away with your saved choices.

The start dialog sets up one cross-review:

- **Reviewers**: Select **Choose** to change the reviewers, models, effort or speed for this run. **Use saved list** restores your custom defaults.
- **Also review with the thread's model**: The thread's own model reviews too, in a thread of its own, so it reads the change without its earlier reasoning. Below it, pick another model, effort, or speed from the same provider for this review. Turn this on with no other reviewers for a self-review.
- **Rounds**: 1 to 5, or **Until reviewers find nothing new** (at most 10 rounds).
- **Ask before each step**: Pause when reviews come in and after each round.

On web and desktop, expand **Track record** under **Reviewers** to compare models and accounts across this project's last 200 reviews and audits. The signal rate shows how often a reviewer's findings held up. Each finding counts once. Your ruling takes precedence over the agent's decision. Siding with the reviewer counts as acceptance, and a false alarm counts against the rate. Without a ruling, deferred and undecided findings stay out of the rate.

A cross-review starts when the agent finishes its current turn. Reviewers run in side chats; **Open review thread** in the details shows what a reviewer did.

## Save your default reviewers

On web or desktop, open **Settings → K2 Code** and find **Cross-review** or **Full audit**. Each has its own list. **Automatic** picks one model from each other ready provider. Choose **Custom list** to keep specific reviewers. Adding or removing a reviewer also switches to a custom list.

Use **Add reviewer** to choose a model and account. You can combine models from one provider or use the same model on different accounts. Set each reviewer's effort and speed where available. Use **×** to remove a reviewer. Switch back to **Automatic** to clear the custom list.

Each run can have up to six reviewers. The thread's exact model and account join only when you enable the option below the list and there is room. If a saved account is unavailable, choose a replacement when starting the review. One-time changes leave your saved list intact.

The same defaults apply to `/cross-review`, `/audit` and reviews started from mobile on that server.

## Follow and answer it

A bar above the composer shows where the cross-review stands. **Details** opens every round: each reviewer's verdict, its findings by severity (Blocker, Major, Minor, Nit), and what the agent decided for each one.

With **Ask before each step** on:

- **When reviews come in**: Choose **Choose findings** to untick findings you don't want fixed and add a note for the agent, then send them. **Send all** includes every finding except those you marked as false alarms. **Finish** ends the cross-review without sending.
- **After each round**: **Review again** starts the next round on what changed since the last one; **Finish** ends it.

**Stop** ends a running cross-review and stops its reviewers. Your own messages can still be sent while one runs; it waits for the agent to finish before the next step.

**Copy as Markdown** in the details copies the whole cross-review, ready to paste into a pull request or an issue.

## Resolve disagreements

On web or desktop, open **Details** and select **Disagreements** to compare a finding with the agent's reason for rejecting or deferring it. A finding leaves this view when the agent accepts it or you mark it as a false alarm.

- **Side with reviewer** requires the agent to fix the finding on its next pass. Add an optional note before you choose a side. You can **Undo** until the findings go to the agent. If the review has ended, choose **Send rulings** to start one follow-up turn in the same thread. If the turn stops or fails to return decisions, your rulings and notes go back to the pending list so you can send them again.
- **Side with implementer** marks a rejected finding as a false alarm. You can also choose **Mark false alarm** before sending a finding to the agent. A deferred finding is a real issue outside the current scope, so you can only side with the reviewer.

Future reviews and full audits in the project tell reviewers about recent false alarms and hide matching file and title pairs even if the line moved. If a finding has no file, reviewers still see your note, but K2 Code won’t hide a finding based on its title alone. Expand the hidden count in a review to see which titles matched. To allow a finding again, open **Project false alarms** in the review dialog or the project's **Settings → K2 Code** and choose **Remove**. Removing an entry affects future reports.

## Full audit

A full audit reads the whole project from scratch instead of what a thread changed. Each reviewer, and the thread's own model unless you turn it off, audits the project on its own. The thread's agent then weighs all the findings, fixes the ones it agrees with and says why it rejected or deferred the rest. Later rounds review those fixes, as in a cross-review.

- **Menu**: Choose **Full audit…** in the thread's menu. **Focus** tells every auditor what to look at most closely, such as the sign-in flow or how data is saved.
- **Composer**: Type `/audit`, or `/audit` followed by a focus, and press Enter. It starts right away with your saved choices.
- **Mobile**: Choose **Full audit** in the thread menu. It starts with your saved choices and no focus.

K2 Code remembers a full audit's choices apart from a cross-review's, for the next full audit and for `/audit`. Change them any time in **Settings → K2 Code → Full audit**.

A full audit needs no changes to start: any thread that has sent its first message can run one, and its agent makes the fixes there. Each auditor reports at most 40 findings, the most severe first, so a focus helps in a large project. Reading a whole project takes longer and uses more of each provider's usage than a cross-review.

## When the lead runs low on quota

If a reviewer hits a usage limit, the main thread shows where the review stopped and when the quota resets, if known. Expand **Progress report** to read or copy the partial review, or choose **Open task** to visit the reviewer’s side chat. A partial review never counts as a clean verdict.

[Switch models at usage limits](thread-sidebar.md#usage-limits-subagents-and-thread-details) lets K2 Code look for a replacement for the lead or a reviewer. It also enables an early report when a reviewer has 5% or less left. The same notice updates if the reviewer hits the limit.

When replacing a reviewer, K2 Code skips the providers used by the implementer and the other reviewers. For both leads and reviewers, K2 Code tries the same model on another account with the same provider first. For the lead, it then checks team members and reviewers who finished the round. A replacement can continue the same round with your saved findings, selections and note. If no model takes over, you can choose **Resume** on the thread. **Stop** ends the review.

## Review files

**Settings → K2 Code → Review files → Save reviews** saves each cross-review and full audit as Markdown in the project, in **Review folder** (`docs/reviews` by default):

- **Keep out of git** (default): Git ignores the folder on this machine.
- **Commit with the project**: Git tracks the files like any other change.
- **Don't save**: Reviews stay in K2 Code only.

## Good to know

- Reviewers share the thread's checkout and are told not to edit files. If one changes files anyway, its review is marked in the details.
- A cross-review runs in a main thread, not in a side chat, a subagent or a workflow step.
- Reviewers use their own provider's usage, like any other thread.
- On mobile, the bar above the composer shows a running cross-review with **Stop**, **Send all**, **Review again** and **Finish**. Choosing findings and reading them in detail happen on web and desktop.
