# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Usage access**: K2 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent in **Settings → Providers → Usage access** (web/desktop). Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.

**Usage by Codex account** shows token and estimated cost totals for the selected period once a turn can be linked to a Codex account. A thread can contribute to more than one account after a switch. Standalone CLI turns and older records without a matching turn appear as **Unattributed usage**.

- **Breakdown by environment**: Switch **Breakdown** between **Model**, **Environment**, and **Day** / **Hour** on web and desktop (mobile shows **By environment** when more than one environment has usage). Environment totals deduplicate shared usage sources, show session counts and provider mix, and let you click a machine row on web or desktop to filter the page to it (click again to return to all environments).
- **Grouped model variants**: Effort, thinking, context-window, snapshot-date, and routing variants (such as `gemini-4-neon-xhigh` and `gemini-4-neon-high`) are grouped under their canonical model across **Usage**, **Thread usage**, and **Model prices**. Click a grouped model row on web or desktop to open its **Variants** breakdown.

- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

## One thread's usage

On web and desktop, click **Tokens** on the thread details card to open **Thread usage**. You can also open it from the thread menu or command palette. The row shows total tokens and estimated cost when available. To hide or show it, go to **Settings → K2 Code → Thread details → Tokens**. Drag the row on the card to move it.

The totals include the thread and every delegate, subagent, cross-review, and audit it started. Open **Thread usage** to see tool calls and a turn-by-turn table. Filter by role, agent, or model to see what each part of the team spent. A turn whose provider reported no usage shows as **Not reported**.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Filter models**: Add `usageModelFilter` to `<t3-home>/userdata/settings.json` (applied before **Map to**):

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

## Subscription limits

**Usage → Limits** pools subscription quotas per provider across connected environments and hubs (deduplicating the same account signed in on multiple machines).

- **In chat**: Run `/usage-limits` in the composer to view the current model's snapshot without running the agent, or enable **Settings → Appearance → Thread details → Usage limits** (web/desktop). Drag the grip at an item's left edge to move it on the thread details card.
- **Reset credits**: Click an account segment/row to inspect plan details and redeem banked Codex/Claude reset credits via **Use reset** (Claude resets unavailable on macOS Keychain logins).
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`).
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Personal Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. Google Workspace (Gemini for business) accounts have no live 5-hour or weekly limits reported by Google because quota is managed by the Workspace administrator; K2 Code automatically shows an estimated weekly bar from local API-equivalent spend unless you turn estimation **Off**. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

### Estimated limits

When an authenticated account does not report live subscription limits, K2 Code can estimate weekly allowance from locally recorded API-equivalent spend:

- **Automatic for Workspace accounts**: Antigravity Google Workspace (Gemini for business) accounts enable estimation automatically in **Auto** mode, inferring **Team Standard** ($120/week) or **Team Premium** ($600/week) from the account plan and recorded spend.
- **Opt-in for other accounts**: Open **Usage → Limits** and choose **Estimate usage** on an unsupported account (or **Configure estimate** on an account already showing an estimate) to pick **Auto**, **Team Standard**, **Team Premium**, a **Custom** weekly USD budget, or **Off**, and choose between **Rolling 7 days** (from first activity in the cycle) and **Weekly (Sun 00:00 PT)** reset cycles.
- **Advisory only**: Estimated windows appear with `~` and dashed bars across **Usage → Limits**, the model picker, composer usage limits, thread details, and mobile widgets. They never block turns or trigger automatic model switching, and real upstream limits take precedence automatically if the provider begins reporting them.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage providers → Add hub**, choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

## Connect an HTTP quota source

Open **Settings → Providers → Usage providers → Add HTTP source** with a GET endpoint (and optional bearer token) returning:

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

`kind` is `session`, `weekly`, `monthly`, or `other`. Setting `providerInstanceId` binds the quota windows to that instance's thread details card.
