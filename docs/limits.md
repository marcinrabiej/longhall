# Plan limits

Status in 0.13.0: implemented - generic, multi-provider plan-limit tracking with cross-host reconciliation. Code: `agent/src/limits/` (reading model and reconciliation in `model.mts`, Claude Code in `claude.mts`, Codex in `codex.mts`, Antigravity in `antigravity.mts`, probe infrastructure in `tui.mts`, the agent side in `service.mts`), `server/src/limits.mts` (polling, probe scheduler, API), `web/src/components/PlanLimits.tsx` (usage page).

## The model

Every limit of every provider is one reading shape (`LimitReading`):

| Field | Meaning |
| --- | --- |
| `provider` | `anthropic`, `openai`, `google` (a string: other providers can be added) |
| `account` | e-mail or id when the source shows it (Codex: a hash of the account id), else `null` |
| `tool` | `claude`, `codex`, `antigravity` |
| `limitId` | stable id derived from the provider's own labels / ids, e.g. `anthropic:week:all`, `anthropic:week:fable`, `anthropic:5h`, `openai:codex:primary`, `google:gemini-models:5h`, `google:gemini-4-argon:week`. A new limit gets an id automatically from its label. |
| `label`, `group`, `models` | as the provider shows them ("Current week (Fable)"; Antigravity groups such as "GEMINI MODELS" with "Models within this group: ...") |
| `window` | `{minutes, kind}`, kind `5h`, `week` or `other` |
| `usedPct` | 0-100; screens that show "remaining" are converted to used |
| `resetsAt` | ISO or `null` when the source shows none |
| `source` | `{kind: statusline | codex-rollout | codex-appserver | probe, machine, sessionId?}` |
| `at` | when the reading was taken |

Ids by provider:

- **Anthropic**: `Current week (all models)` = `anthropic:week:all` (the default for routine policies and the weekly notification), `Current week (<scope>)` = `anthropic:week:<scope>` (e.g. `fable`, `sonnet-only`), `Current session` = `anthropic:5h`; statusline keys `five_hour` / `seven_day` map to the same ids, `seven_day_<x>` to `anthropic:week:<x>`, anything else to `anthropic:<key>`.
- **OpenAI**: every entry of `rateLimitsByLimitId` (fallback: the main `rateLimits` snapshot), each window its own limit: `openai:<limit id>:primary` / `:secondary`, labelled "<name> weekly limit" / "<name> 5-hour limit" from the window length.
- **Google**: `google:<group>:<kind>` (`week` / `5h`, otherwise a slug of the label), e.g. `google:claude-and-gpt-models:week`.

## Sources

| Source | Where | What it sees |
| --- | --- | --- |
| Claude Code statusline (`hooks/statusline/statusline.mjs`) | every machine, every interactive session | `rate_limits` of the statusline JSON: `five_hour`, `seven_day` and (behind a gateway) `spend_limit`. Since 0.13.0 every key whose value has `used_percentage` is logged under `limits` in `rate-limits.jsonl`; the `five_hour_*` / `seven_day_*` fields stay for calibration and older readers. Scoped limits such as the weekly Fable limit are **not** in the statusline. |
| Codex rollouts | every machine | the `rate_limits` of the newest `token_count` event of each recent rollout (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, cached tails, last 8 days) |
| Codex app-server | every machine with Codex | `account/rateLimits/read` (cached; the Codex meter refreshes it every 10 minutes) and `account/rateLimits/updated` |
| Claude probe | one machine (default the hub) | the Claude Code `/usage` screen: every "Current week (...)" / "Current session" section with "N% used" and "Resets <Mon D, H[:MM]am/pm> (<IANA zone>)" |
| Antigravity probe | one machine (default the hub) | the agy `/usage` ("Models & Quota") screen: groups, models, limit lines with the remaining %, status lines ("Quota available" or a reset text), the account |
| OpenAI probe | one machine (default the hub) | a live `account/rateLimits/read` through Longhall's own Codex app-server |

Reading Codex limits never starts a model turn.

## Probes

A probe runs a TUI in a hidden tmux session named `lh-probe-<tool>-<time>-<pid>`, in a Longhall-owned empty directory (`<state>/probe/claude`, `<state>/probe/antigravity`), and never submits a prompt:

- **Claude Code**: `env -u CLAUDE_CODE_OAUTH_TOKEN claude --model haiku`, 160 x 60. The folder trust dialog ("Quick safety check ... Yes, I trust this folder") is answered Yes only for that directory (Down, check that "Yes" is selected, Enter). The input box must be empty (a dimmed placeholder counts as empty, read from an SGR capture) and must show exactly `/usage` before Enter; after the "Current week" section appears and the screen is stable it is captured (`capture-pane -p -J`) and parsed; then Escape, `/exit` (again checked on the input line) and the session is killed.
- **Antigravity**: `agy` (`agent.json` `limits.agyPath`, else `~/.local/bin/agy`, Homebrew, `/usr/local/bin`, PATH), 160 x 80. The trust prompt ("Do you trust the contents of this project?") is confirmed for that directory only; `/usage` is typed and checked; the view is scrolled with PageDown while its "(a-b of N lines)" indicator says there is more, and the pages are merged; then Escape, `/exit`, kill.
- A machine without the tool, or a tool that is not logged in, reports `unavailable` (no error spam: the scheduler backs off for an hour).

Guards, on the agent (they hold even when several servers call one agent) and again in the server's scheduler: one probe per provider at a time (a second request joins the running one), at least 2 minutes between starts of one provider, a hard timeout of 45 s (the session is killed even when a step hangs), and before each probe and at agent start leftover `lh-probe-*` sessions older than 2 minutes are killed. No other tmux session is ever touched.

**Where and when**: limits are per account, so probes run on ONE machine per provider: `server.json` `limits.probeMachines.<provider>` or `limits.probeMachine`, default the hub (the machine named like the server's host, else the first machine); `null` for a provider or `limits.probes: false` turns them off. The server probes a provider every 15 minutes (`limits.probeEveryMin`) when a limit the probe reports has no reading in that time, on demand when the usage page is opened and such a limit is older than 5 minutes, and before routine decisions (`LimitsService.fresh`). Admins can force a probe (`POST /api/limits/probe`), still within the guards.

**Fragility**: probes scrape TUIs and may break when Claude Code or agy change their screens. The parsers are tolerant (labels, bars and positions are found generically; reset texts accept "Nov 9, 11am", "9:30am", "9 Nov, 11:00", "in 2h 15m", ISO), and they refuse rather than guess: a screen without a "Current week" section, a value outside 0-100 or an unreadable screen is a probe error, the last good readings are kept and shown with the error, and the last failed screen (truncated to 16 KB; usage screens carry no secrets) is stored in `<state>/limits/probe-<provider>-failed.txt`. Last outcomes and last good readings: `<state>/limits/probe-<provider>.json`.

## Reconciliation

The server collects the readings of every machine (agent `limits.readings` every minute; `limits.latest` from agents older than protocol 5, converted from the statusline log) plus the probe results, and reconciles them per (provider, account, limitId) (`reconcile` in `agent/src/limits/model.mts`):

- A reading without an account joins the provider's only known account (Codex rollouts carry none, the app-server read does); several accounts stay apart.
- Readings of one limit belong to the same window when their resets differ by less than `min(90 min, window / 4)` (probes show minutes or hours, statusline and Codex exact seconds); the window's reset is the exact one when there is one.
- The current window is the newest one. Within it usage only grows, so the value is the **highest** reading (earliest on a tie) and the freshness is the **newest** reading and its source. A window whose reset has passed with no newer reading is unknown (`state: expired`, the last value kept for display) - routines are not blocked by an old value.
- A reset in the middle of the window (0.18.13, `windowSegment`): an early weekly reset in Claude Code keeps `resets_at` and only the percentage drops. A drop of 20 points or more below the window's value starts a new part of the window, and the value is the highest reading since then (`midReset` on the reconciled limit). Statusline readings can be stale - a session that has not called the API since the reset still shows its old value, a resumed idle session its old low one - so the drop counts only when confirmed: two low readings in a row (nothing higher in between), one session's own drop from a reading 20 points higher, a probe or Codex reading (never stale), or a reading the agent marked `since` (it saw the drop confirmed in its full log; `compactReadings` keeps the pair of each part and marks the one after the drop). One low statusline reading is not enough. A higher reading after the drop joins the new part, so a false drop lasts only until the next real reading, and a stale high one is replaced by the next confirmed drop.
- Readings without a reset (e.g. Antigravity "Quota available"): the newest wins, also over an older window.
- A limit whose newest reading is older than 30 minutes is `stale` (the panel fades it).

`currentFromReadings` (the 0.9 weekly logic) is kept; `GET /api/limits` and routine policies now use the reconciled value of a limit (default `anthropic:week:all`, which now includes probe readings), with the test override as before.

## API and panel

- `GET /api/limits/all[?refresh=1][&probe=auto]` (scope `read`): `{at, providers: [{provider, label, tool, limits: ReconciledLimit[], probe: {machine, enabled, running, status, error, lastRunAt, lastOkAt, nextAllowedAt}}], probing, machines, polledAt, defaultLimitId}`; `probe=auto` starts the probes whose limits are older than 5 minutes (not awaited).
- `POST /api/limits/probe {provider}` (admin only): a probe now, awaited; inside the minimum interval it is refused with a reason.
- `GET /api/limits[?limit=<limitId>]`: the 0.9 summary (`pct`, `at`, `machine`, `resetsAt`, `source`) of one limit.
- Routines (0.22.0): `limitRules`, a list of up to 6 `{limitId, skipAtPct, stopAtPct}`, one per limit. A run is skipped (`skipped_limit`) when any rule's reading is at or above its `skipAtPct`, or already at its `stopAtPct`; a running run is interrupted (`stopped_limit`, session left open) when a reading reaches a `stopAtPct`. A rule without a reading neither blocks nor stops. Start decisions read every rule's limit freshly (a probe when due); the stop check runs every scheduler tick on the current readings, and the stop limits of running routines are refreshed in the background at most every 5 minutes. `limitRetryHours` (1-168, default off) retries a scheduled run skipped at a limit once, when the limits allow it, within that window and before the next scheduled run. The older `limitId` (default `null` = `anthropic:week:all`) and `limitThresholdPct` still work and mirror the first rule; the skip reason names every blocking limit.
- MCP: `usage` action `limits` (read-only).
- Panel: Usage > Plan limits - a card per provider, a bar per limit with the provider's label, %, reset time (Europe/Warsaw), the newest source (machine, session or probe) and its age; readings older than 30 minutes are faded; a failed probe shows a small warning next to the last good value; a refresh button per provider forces a probe.
