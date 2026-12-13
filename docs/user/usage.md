# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent in **Settings → Providers → Usage access** (web/desktop). Grok Build, OpenCode Go, Z.ai, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Group by subscription**: **Cost** and **Tokens** can group usage by subscription instead of by provider: one row and one chart line for each Claude or Codex account, and for each plan used through OpenCode (Z.ai, Ollama Cloud, GitHub Copilot). A provider's usage goes to the account signed in on the machine that recorded it; OpenCode's goes to the plan of the provider that answered. History counts for the account a machine is signed in to now, even where another account recorded it. A machine with two accounts of one provider shows that provider as **account unknown**.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.
- **Ollama Cloud prices**: OpenCode's Ollama Cloud models appear as `ollama-cloud/<model>`, priced at the median of OpenRouter's zero-data-retention endpoints for the same model, because a flat Ollama plan has no per-token price.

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
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`). A Z.ai Coding Plan signed in through OpenCode reports its 5-hour and weekly quota, its monthly tool allowance, and banked quota resets; **Use reset** spends the 5-hour reset, or the weekly one when that is the only kind banked or the weekly quota is the fuller of the two, because a weekly reset also clears the 5-hour quota. An Ollama Cloud subscription signed in through OpenCode reports its monthly credit, or its session and weekly usage on older plans, each with its reset time. Under a monthly credit, Limits also shows how much of the pool the period has used, what the plan costs, and any purchased credit. On a $60 Pro or $300 Max plan, when at least half of that usage was on models OpenRouter prices, it also shows what the usage would have cost at OpenRouter's zero-data-retention rates. Team and custom-sized pools skip that, because their balance can include other members' usage. An Unlid account — pay-as-you-go — shows its balance on Limits: what is left, what is held by open reservations, and what this month has spent. It has no reset and no usage chart; top up at Unlid's billing page. An OpenRouter key signed in through OpenCode (or `OPENROUTER_API_KEY`) reports its active key or guardrail budget (daily, weekly, monthly, or lifetime) automatically when set, along with its remaining prepaid credit balance when readable; keys without a budget stay hidden unless you turn on **Settings → Threads → Usage limits → OpenRouter free-tier limits** to also track the daily `:free` model request quota (50/day, or 1,000/day after $10 in lifetime credits, at 20 requests/min). Each subscription signed in through OpenCode is its own account and counts once across your environments, whatever else each environment is signed in to, once every environment's server is up to date. OpenCode Go and Console spend limits are matched by their Console workspace, and Z.ai and Ollama Cloud by their API key. OpenCode Go counts twice when one environment reads it through a Go API key and another through the Console workspace.
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - **GitHub Copilot**: Both OpenCode (`github-copilot` / `github-copilot-enterprise`) and GitHub Copilot CLI (ACP Registry) report monthly Copilot quotas. When a personal plan, individual user budget, or universal per-user budget applies, Limits shows that user's quota and AI credit usage; otherwise, when the signed-in token can read organization or enterprise billing, it falls back to the shared included credit pool and notes any enterprise/organization overage cap alongside it.
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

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
