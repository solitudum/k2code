# Project standards

Open **Settings → Projects → Project standards** or search for **Project standards** in the command palette on web or desktop. Choose a project and add an instruction, such as “Use pnpm for package changes.” Projects start without rules. To open the current project’s rules from chat, assign **Project standards** a shortcut in **Settings → Keybindings**.

To reuse rules, select an environment with no project selected. Create a profile, add rules and optionally make it the environment default. In a project, pick a saved profile or **No profile**. Editing or disabling an inherited rule changes it only in that project. Disabling a saved profile pauses its rules in all projects using it. Local rules stay active. Reset one override to follow its profile again. Resetting the whole project removes local rules and restores the environment default. Each environment keeps its own approvals.

## Review a proposal

Ask an agent to propose a rule. Open **Review** in the thread or choose the project in Settings. Compare the current and proposed instructions, edit the proposal if needed, then approve or reject it. Agents cannot approve their own changes. If the rules have changed, review the new version before approving. If the original rule is gone, reject the proposal and ask for a new one. On mobile you can read the rules, approve current proposals and reject proposals.

## What agents receive

K2 Code sends enabled rules to every agent it starts for the project, including reviewers and scheduled work. Changes apply on the next prompt. If you change a rule while OpenCode is working, it takes effect with your next message after the turn ends. Native commands, work already in progress and subagents managed directly by a provider may miss updates. Start a new thread if the earlier rules still appear in conversation history.

A model can miss an instruction. Project standards do not run checks or block changes. Deterministic checks belong to the verification gate, which is not available yet.
