# Longhall collector

The usage counter of Longhall. The collector reads Claude Code transcripts on one or more machines, and the report answers "where do the tokens of my plan go": per day, machine, directory, session, model and kind of work (interactive, headless `claude -p`, subagent). Usage is shown in raw tokens, in limit units (LU), as an API-equivalent cost in USD and as an estimated % of the weekly plan limit.

The server (`server/`) reuses the same library (`src/lib/`) for its usage page.

## Running

Requires Node 22+. The collector has no runtime dependencies; TypeScript is a dev dependency only.

```bash
cd collector
npm install          # once: typescript + @types/node
npm run build        # tsc -> dist/
npm test             # build + node:test suite on the fixtures
node dist/report.mjs --days 7
```

The report is written to `~/.local/share/longhall/reports/usage-YYYY-MM-DD.md` (override the directory with `LONGHALL_REPORTS_DIR`, or the file with `--out`), next to the raw records `usage-YYYY-MM-DD.ndjson` (useful for calibration). The console gets a summary: totals, top 5 sessions, routines.

Report options (`node dist/report.mjs --help`):

- `--days N` - report window (default 7). The collector reads 7 more days back so calibration has the full previous limit week.
- `--machines a,b` - only these machines from `machines.json`. An unknown name is an error (not a silently empty report).
- `--input file.ndjson` - build the report from saved records instead of collecting.
- `--top N` - number of sessions in the top table (default 25), `--out path`, `--no-save`.
- `--fable-separate` / `--fable-counts` - whether models in `weekly.separatePoolModels` (Fable 5.1) count toward the weekly limit (default: `weekly.separatePoolCounts`, i.e. yes). The calibration section always shows both variants.

The collector alone (NDJSON on stdout):

```bash
node dist/collect.mjs --emit --since 7d --machine laptop
# remote, without installing anything there (the script goes over stdin):
ssh dev@devbox.example 'node --input-type=module - --emit --since 7d --machine devbox' < dist/collect.mjs
```

`--since` accepts `7d`, `48h`, `90m` or an ISO date. Remote access is read only: the collector reads `~/.claude/projects`, the report additionally reads `~/.local/state/longhall/rate-limits.jsonl` (`cat`). Each ssh connection has a hard 180 s limit (30 s for the statusline log); an unreachable machine produces a warning at the top of the report and marks calibration sums as incomplete.

## Configuration

Per-user files live in `~/.config/longhall/` (or `$LONGHALL_CONFIG_DIR`, or `$LONGHALL_PREFIX/config`). All are optional.

| file | content | example in the repo |
| --- | --- | --- |
| `machines.json` | machines to collect from: `type: "local"` (in process) or `type: "ssh"` with ssh arguments, `tz` for cron matching and the daily split. Without the file: a single local machine named after the host, in the system time zone. | `machines.example.json` |
| `routines.json` | headless routines for usage attribution: name, machine, cwd (with `*`), cron, `toleranceMin`, first-prompt regex. Missing = no routines. | `routines.example.json` |
| `weights.json` | overrides deep-merged over the defaults in `collector/weights.json` (objects merge, arrays and scalars replace). Put only the keys that differ, e.g. your measured `weekly.luPerPercent`, `weekly.resetAnchorUtc`, `weekly.plan`. | - |

Library entry points for other packages: `src/lib/userconfig.mts` (`configDir`, `deepMerge`, `loadWeightsFile`, `loadRoutinesFile`, `loadMachinesFile`).

## Files

- `src/collect.mts` - the collector; deliberately one file with only `node:*` imports, so `dist/collect.mjs` can be piped over ssh stdin.
- `src/report.mts` - collects from machines (locally in process, remotely over ssh), merges, calibrates, writes the report.
- `src/lib/` - `weights.mts` (LU and USD), `cron.mts` (cron parser, time zones, `describeCron`), `routines.mts` (headless session to routine matching), `aggregate.mts`, `calibration.mts`, `periods.mts` (limit weeks and 5-hour windows), `render.mts` (markdown report), `userconfig.mts`.
- `weights.json` - product defaults: LU weights, model factors, % of the week, API prices, fallback weekly reset anchor. Every entry has `status` and `source`.
- `test/fixtures/projects/` - a small synthetic transcript directory for tests.

## What the collector counts

Source: `~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl` (main thread) and `<sessionId>/subagents/agent-<id>.jsonl` with `agent-<id>.meta.json` (subagents). Files are streamed line by line; files with an mtime older than `--since` are skipped without opening. Only `assistant` lines, `user` lines (up to the first prompt) and title lines are parsed; other lines are only scanned for a timestamp.

Output records:

- `msg` - one unique API message: tokens `in` (uncached input), `cw5`/`cw1h` (cache write with 5 min / 1 h TTL), `cr` (cache read), `out` (output including thinking), `think`, model, entrypoint, speed, `gapSec` (seconds since the previous API message in the same file).
- `session` - file metadata: cwd, entrypoint, title, first prompt, start and end, subagent type and description.
- `limit` - a "You've hit your ... limit" message (synthetic Claude Code message).
- `stats` - scan counters (deduplication, entrypoint and speed values).

Session label: `customTitle` from a `custom-title` line or `<sessionId>/custom-title.json`, then `agentName`, then the first ~100 characters of the first user prompt (without `<system-reminder>` and `<local-command-caveat>`; slash commands as `/name args`).

Kind of work: **subagent** = a file under `subagents/` (always `isSidechain: true`); **headless** = entrypoint starting with `sdk` (`claude -p` gives `sdk-cli`); the rest is **interactive**. Subagent usage is added to the parent session in the top sessions table (column "Subag." shows its share) and to the routine whose session it serves.

Routines: a headless session is attributed to a routine when the machine and cwd match and the session start falls within `[cron tick, tick + toleranceMin]` in the machine time zone. The first-prompt regex breaks ties and catches off-schedule runs (match `prompt`, e.g. a manual or catch-up run). Sessions from the same tick count as one run (a job may have several stages). Runs blocked by the limit (a headless session with only the synthetic limit message) produce no `msg` records and are counted separately (`blocked`, `blockedSessions`, column "Blocked by limit"). Model names with a context window suffix (`claude-opus-5[1m]`) are reduced to the base model. Unmatched headless sessions are grouped by the start of their first prompt.

## Transcript format findings

- **Duplicate lines are the rule.** One API message has a separate line per content block (thinking, text, tool_use) with the same `message.id` and the same usage. Naive line summing roughly doubles input and cache counts. Only `output_tokens` differs between duplicates: earlier lines carry an incomplete streaming count, so the line with the largest `output_tokens` is used.
- **Cross-file duplicates** are rare: a main-thread message copied into a subagent transcript (fork), often with a truncated `output_tokens`. The collector deduplicates globally and reads main-thread files before subagent directories, so the full copy wins (APFS lists directory `sid` before file `sid.jsonl`, so without sorting the truncated copy could win).
- **`usage.iterations`**: usually one entry. On a model fallback there are several, and the top-level usage describes only the last one; the collector then counts each iteration with its own model.
- **Entrypoint**: `cli` for interactive sessions (also remote ones in tmux), `sdk-cli` for `claude -p`. Subagents inherit the parent entrypoint.
- **Speed and tier**: lines without `speed` are synthetic messages (`model: "<synthetic>"`, zero usage, e.g. network errors and limit messages).
- **Cache TTL**: main threads write cache almost only with a 1 h TTL, subagents only with 5 min.
- **`cost-state` entries** at the end of some files are a snapshot of the Claude Code process cost (`modelUsage` per model). They include calls that are not in transcripts (e.g. Haiku for web search). The collector does not count them (a snapshot cannot be assigned to a time window).
- **Literal U+2028/U+2029 in content**: transcripts contain these characters unescaped (e.g. in code). `node:readline` treats them as line ends and breaks the JSON line, so the collector splits the stream on `\n` only.

## LU weights and sources

All weights are in `weights.json` and are **priors for calibration**.

- **LU (limit unit)** = weighted tokens; reference: 1 input token of a "standard" Opus/Fable model. Token type weights (Wokey measurement, October 2026, 21 Max 20x accounts): cache read 0.02, cache write 1.0 (5 min and 1 h), output 5 (range 4-7), input 1.
- **Model factors**: Opus 5.5 = 0.6 (Wokey: about 0.6x of the limit per token compared with other Opus/Fable models), Opus 5 / Opus 4.8 / Fable 5 / Fable 5.1 = 1.0 (prior). Sonnet and Haiku are unknown, entered as `guess` from the API price ratio to Opus 5.
- **% of the week, two independent estimates** shown side by side: 1% of the Max 20x week ~ 1.4M LU (from Wokey: about 1.8M uncached tokens per 1%) and 1% ~ $16 of API-equivalent cost. For other plans, override `weekly.luPerPercent` / `weekly.usdPerPercent`.
- **USD prices** (per 1M tokens, first-party API): the `claude-api` skill bundled with Claude Code (model table, cache read prices, cache write multipliers 1.25x for 5 min and 2x for 1 h). A model without a price shows USD as unknown rather than guessed.

## Calibration

The report has a "Calibration" section with two sources:

1. A "You've hit your weekly limit" message in transcripts = 100% of the week. LU and USD summed from the week start to that moment give LU per 1%.
2. The log `~/.local/state/longhall/rate-limits.jsonl` written by the Longhall statusline (weekly % from `rate_limits`). The highest reading of the current week is used; with several readings of the same % the EARLIEST one (the moment the % reached that value). Readings below 5% are shown but not used (rounding error too large).

Priors are not overwritten by a single measurement; the report shows a "by measurement" estimate next to them. Once measurements are stable, write `weekly.luPerPercent` and `weekly.usdPerPercent` into `~/.config/longhall/weights.json`; with more points the token type weights can be fitted too (regression of % increments on per-type token increments).

The limit week anchor comes from `seven_day_resets_at` in the statusline log, or without the log from `weekly.resetAnchorUtc`. Weeks are exact 7 x 24 h steps in UTC.

## Known gaps

- **claude.ai chat and the mobile app** use the same limit but leave no files on the machines, so the collector cannot see them. Calibration therefore underestimates LU per 1%.
- **Internal Claude Code calls** (e.g. Haiku for web search, titles, classifiers) are not in transcripts; they show up only in `cost-state` snapshots. USD from transcripts is typically a few percent lower than Claude Code's own `session_cost_usd` for the same session.
- Only machines in `machines.json` are counted.
- Routines are matched heuristically (cwd + cron + prompt); a new scheduled job must be added to `routines.json`, otherwise it lands in the "headless sessions without a matched routine" table.
- The daily split uses the machine time zone; the markdown report window is rolling (now minus N days). The server shows usage in limit weeks and 5-hour windows (`src/lib/periods.mts`).
- A line Claude Code is writing at scan time may be truncated - it is counted in `parseErrors` and skipped. A message still being generated may have no line yet or only a partial output count.
- Whether Fable 5.1 counts toward the weekly limit is unresolved ("You're out of usage credits" messages suggest a separate credit pool). The switch `weekly.separatePoolCounts` selects the variant in use; the report shows both calibrations.
- The statusline % is an integer and its rounding mode is unknown; the range in the report assumes rounding to nearest. Idle sessions log a stale % with a fresh time, which is why the earliest reading of the highest % is used.
