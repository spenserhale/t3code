# Usage and limits

Track token usage, cache hit rates, estimated API-equivalent costs, and pooled subscription quotas across all connected environments.

- **Open Usage**: Click **Usage** in the sidebar, press `mod+u` (web/desktop outside terminals), or pick **Usage** on mobile.
- **Quick shortcuts** (web/desktop on Usage): `C` (Cost), `T` (Tokens), `L` (Limits), `mod+Shift+1/2/3/4` (24h / 7d / 30d / 90d), `Esc` (back).

## Understand your usage

Usage aggregates history across Codex, Claude Code, Grok Build, OpenCode, Antigravity, GitHub Copilot, Pi, and Muse Code from your selected environments. Estimates reflect API-equivalent rates (not your subscription bill); **Premium** shows Fast/Ultrafast surcharge, and **Other** shows unsplit provider-reported costs.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Show in Usage**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent with **Show in Usage** in **Settings → Providers**. Grok Build, OpenCode Go, Z.ai, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Group by subscription**: **Cost** and **Tokens** can group usage by subscription instead of by provider: one row and one chart line for each Claude or Codex account, and for each plan used through OpenCode (Z.ai, Ollama Cloud, GitHub Copilot). A provider's usage goes to the account signed in on the machine that recorded it; OpenCode's goes to the plan of the provider that answered. History counts for the account a machine is signed in to now, even where another account recorded it. A machine with two accounts of one provider shows that provider as **account unknown**.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `COPILOT_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.
- **Ollama Cloud prices**: OpenCode's Ollama Cloud models appear as `ollama-cloud/<model>`, priced at the median of OpenRouter's zero-data-retention endpoints for the same model, because a flat Ollama plan has no per-token price.

## See your year in Wrapped

**T3 Code Wrapped 2026** is a short story about your year: your models, your hours, and what your agents did across all your computers. It ends with a card you can share.

- **Open it**: Click the gift in the sidebar, run **Open Wrapped 2026** from the command palette, or type `/wrapped` in the composer. On mobile, it is at the top of **Usage**.
- **All your computers**: Every connected environment counts. One that is offline still counts if this device read it before. An environment on an older T3 Code is read from its threads, so some numbers are missing.
- **Other tools**: Wrapped can compare T3 Code with what your agents cost everywhere. That uses the same permission as Usage, so it asks first. Changing it later in **Settings → Providers** changes both.
- **Prices** are API-equivalent estimates, not what you paid, and start when T3 Code began storing token counts.
- **Privacy**: Rankings are looked up on your device, so Wrapped itself sends no numbers anywhere. The card has no project names, computer names, or prices.

## Read usage from the CLI

Run these commands on the machine hosting your T3 Code server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
t3 usage limits
t3 usage tokens
t3 usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## See usage per thread and turn

Turn on **Settings → Chat → Usage and cost** to see tokens and estimated cost where you work.
It is off by default. The token count is marked with a hexagon, the way `$` marks dollars:

- A turn's "Worked for" summary adds what it used, for example `Worked for 5m 33s using ⬡ 264K,
  $0.14*`. Hover it to see each model's share and where its price came from. Short answers that
  show no "Worked for" summary show no usage either.
- Hovering a thread in the sidebar shows its total, and how long the agent worked on it: the time
  of each finished turn added up, without the time it sat waiting for you.
- **Usage** gains a **Thread** breakdown. Select a column heading to sort by it.

The asterisk marks an estimate at API prices. If you use a subscription, your bill is different.

Thread figures count the main agent's work in turns you ran through T3 Code. They are lower than
the model breakdown, which also includes subagents and work done directly in the provider's own
tools. Threads show them when the provider reports tokens for each turn, as Claude, Codex, OpenCode,
and Pi do. Turns from before T3 Code kept usage per turn show none.

Turns are priced with the same rates as the rest of Usage, including your custom model prices and
model mappings. A price you add later applies to past turns too. A model with no known price shows
its tokens but no cost until you add one. Fast and Ultrafast turns are estimated at standard rates.
Models run through Unlid are priced at Unlid's published rates when no other price is known; a
custom price still wins.

A turn is priced under the model you selected for it. A provider's history sometimes records a
longer ID for the same model, such as one ending in a date, and **Usage** lists that one. A custom
price entered for the longer ID then does not reach the turn. Map the model you selected to it
with **Map to** under **Model prices**, and both use the same price.

## Custom model prices and filtering

- **Custom prices & model mapping**: Open the environment dropdown on **Usage → Model prices** (or click **Set price** on an unpriced model) to set USD per million input/output/cache tokens, or set **Map to** to merge a preview/alias model ID into a target model's totals.
- **Central server**: With a [central server](./central-server.md), **All environments** also saves prices and mappings as its defaults, so a machine that follows it and was offline picks them up at its next sync. Prices saved to chosen environments win over the central server's.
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
- **Groups** (web/desktop): Choose **Groups** on Limits and turn on **Group accounts on Limits** to keep subscriptions that are not interchangeable apart, such as personal and work accounts. Each group gets its own section and pools only its own accounts. Accounts that share an email are grouped together across providers; type a name next to an account to put it in a group of your own, or clear it to return the account to its email. Naming a group turns grouping on. Groups are saved on the device where you set them.
- **Schedules** (web/desktop): A subscription you use only some days, such as a work account, can have a schedule. In **Groups**, choose when each group is used: every day, Monday to Friday, Monday to Friday between 9 and 5, or your own days, hours and time zone. Hours may run overnight, from an evening into the next morning (an end earlier than the start), and belong to the day they begin on. An account that differs can have its own schedule. Pace and the burn-down then count only the scheduled time, so a work account is not shown as behind on a Sunday. Schedules are saved on the device where you set them and apply whether or not grouping is on.
- **Pace** (web/desktop): While Reminders are on, or a Burn-down is open, T3 Code reads the last 90 days of token totals from each connected environment in the background, and learns your usual pattern from them once a provider has two weeks of use (all of a provider's accounts count together). An environment that cannot be reached is asked again later while the others keep their totals. Pace is judged against that pattern, so a heavy Monday is not "ahead", and against even spending until the pattern is known. It reads as how far in reserve or in deficit an account is, what share the pattern would have used by now, and whether the window lasts until the reset or runs out. It is left out for the first few percent of a window. If a reset credit empties a window early, pace and the forecasts count from then.
- **Burn-down** (web/desktop): Each session, weekly and monthly window has a **Burn-down** below its bar. It charts what was left over the window against the pace line, forecasts where the window ends, shows how many points of the window each day used against what the line allows that day, and how much of your last windows you used. Choose the forecast: the run rate so far, the weekday pattern, or your recent trend. T3 Code records readings while it is open, so the history starts when you first open it and has gaps while the app is closed; days it was closed for are estimated from the readings either side.
- **Reminders** (web/desktop): Choose **Reminders** to be nudged when a subscription is about to reset with allowance to spare: a weekly window within a day of its reset, or a monthly one within three days, with at least a quarter of it left and the forecast saying that much will go unused, during the days and hours its schedule says it is used. A window that cannot be forecast yet is left out until it can. One notice lists every window that qualifies, soonest reset first, and mentions each window once per reset. Choose when it comes (as windows come up, once a day for each group, in the app only, or off), how much left triggers it, and whether 5-hour session windows count. Reminders follow your notification settings and permission, and arrive only while T3 Code is open. The same windows are listed as **Use today** at the top of Limits. The sidebar's Usage button shows a dot while there are any.
- **Quick look** (web/desktop): Hover over or tab to **Usage** in the sidebar to see what is left without opening the page. Accounts are ordered by their next known reset within your groups. Each consumption pool keeps its own row, with short and weekly windows side by side and monthly allowances labeled separately. Bars show the percentage left; the tick marks expected remaining allowance by now, not a forecast of what will remain at reset. Early-exhaustion warnings identify windows that may run out before they refresh. A dash beside the reset icon means the window has not started or its reset time is unavailable; a countdown appears when a reset time is reported. Monthly allowances read **Monthly** here; credit amounts stay on the Limits page. To choose what appears here, turn **Show in hover popup** on or off on a limit's card in Limits; Claude's spending budget, Z.ai's non-AI Tools allowance, and Antigravity's Argon and shared Claude/GPT limits are off until you turn them on. The choice is saved on the device. The summary does not start a new check, so an account whose limits have reset since its last reading shows as reset until the next check.
- **Provider notes**:
  - **OpenCode**: OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the connected workspace. Local servers can also report Go usage from a Go API key (`OPENCODE_API_KEY`). A Z.ai Coding Plan signed in through OpenCode reports its 5-hour and weekly quota, its monthly tool allowance, and banked quota resets; **Use reset** spends the 5-hour reset, or the weekly one when that is the only kind banked or the weekly quota is the fuller of the two, because a weekly reset also clears the 5-hour quota. An Ollama Cloud subscription signed in through OpenCode reports its monthly credit, or its session and weekly usage on older plans, each with its reset time. Under a monthly credit, Limits also shows how much of the pool the period has used, what the plan costs, and any purchased credit. On a $60 Pro or $300 Max plan, when at least half of that usage was on models OpenRouter prices, it also shows what the usage would have cost at OpenRouter's zero-data-retention rates. Team and custom-sized pools skip that, because their balance can include other members' usage. An Unlid account — pay-as-you-go — shows its balance on Limits: what is left, what is held by open reservations, and what this month has spent. It has no reset and no usage chart; top up at Unlid's billing page. An OpenRouter key signed in through OpenCode (or `OPENROUTER_API_KEY`) reports its active key or guardrail budget (daily, weekly, monthly, or lifetime) automatically when set, along with its remaining prepaid credit balance when readable; keys without a budget stay hidden unless you turn on **Settings → Threads → Usage limits → OpenRouter free-tier limits** to also track the daily `:free` model request quota (50/day, or 1,000/day after $10 in lifetime credits, at 20 requests/min). Each subscription signed in through OpenCode is its own account and counts once across your environments, whatever else each environment is signed in to, once every environment's server is up to date. OpenCode Go and Console spend limits are matched by their Console workspace, and Z.ai and Ollama Cloud by their API key. OpenCode Go counts twice when one environment reads it through a Go API key and another through the Console workspace.
  - **Grok Build**: Reports monthly Auto + API quotas via `CURSOR_AUTH_TOKEN` or default-endpoint sign-in/`CURSOR_API_KEY`.
  - **Antigravity**: Google sign-ins report the Gemini and Claude/GPT 5-hour and weekly limits through `agy usage`, which needs Antigravity 1.5.22 or newer. The same Google account is not matched across environments, so it can appear once per environment. Managed accounts for which Google returns no quota numbers show a single note with a link instead.
  - **Muse Code**: Reports session/weekly limits after running in a thread (not persisted across restarts).
  - **GitHub Copilot**: Both OpenCode (`github-copilot` / `github-copilot-enterprise`) and GitHub Copilot CLI (ACP Registry) report monthly Copilot quotas. When a personal plan, individual user budget, or universal per-user budget applies, Limits shows that user's quota and AI credit usage; otherwise, when the signed-in token can read organization or enterprise billing, it falls back to the shared included credit pool and notes any enterprise/organization overage cap alongside it.
  - Pure API-key accounts generally do not report subscription limits.
- **Mobile widget**: Add the **Subscription usage** widget on iOS or Android to monitor Codex and Claude quotas from your home screen.

## Connect a CLIProxyAPI hub

Open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub** (**Add usage source** on mobile), choose the environment, and enter the hub URL and management key. Pools Codex, Claude, and Grok accounts under **Usage → Limits** (including Codex **Use reset**). Configure the provider's endpoint to the same URL if you want threads to display that hub's limits.

If Claude threads run through the hub, also [set it up to keep Claude's prompt cache](./providers-claude.md#openrouter-and-local-routers).

## Connect an HTTP quota source

Open **Settings → Providers → Usage sources → Add source → HTTP quota source** (**Add usage source** on mobile) with a GET endpoint (and optional bearer token) returning:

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
