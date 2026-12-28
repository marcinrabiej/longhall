# Longhall - longhall-server

For new installations, start with the [installation wizard](../docs/installation.md): `../install.sh hub`. It installs launchd/systemd services and a separate configuration root. The deployment and tmux instructions below describe the existing manual workflow.

The Longhall server runs on one machine, the hub. It connects to the agents of all machines (`../agent`), keeps the machine registry, the audit log, usage data, the orders board and routines in SQLite, exposes a REST API and one WebSocket with notifications, and serves the web panel (`../web`). It listens on `127.0.0.1:8740` only; from other machines the panel is reached through an ssh tunnel at http://localhost:8740. Contracts and topology: `../docs/architecture.md`.

Version 0.8.0 prepares the open-source release: English everywhere, English API values (order statuses `new`, `in_progress`, `waiting`, `review`, `done`, `cancelled`; `createdBy: user`; `taskUrl`; usage unit LU), a versioned database with an automatic migration, all user configuration in `~/.config/longhall/`, and external routine sources as agent plugins (see "Changes in 0.8.0"; external routines were removed in 0.15.4).

## Opening the panel

1. On a machine other than the hub, the tunnel runs by itself (launchd agent, see "Tunnel"); on the hub itself open http://localhost:8740 directly.
2. One-time login link (valid for 7 days), on the hub: `node ~/.local/share/longhall/server/server.mjs login-link`. Only this command prints the code; the server never writes it to `server.log`, and `deploy.sh` only prints the command (and masks codes written to the log by versions before 0.6.0).
3. Open the link in the browser. You get a cookie valid for a year and from then on just open http://localhost:8740.

Log out: the icon in the sidebar footer.

## Build, test, deploy

```bash
cd server
npm install          # once: typescript, esbuild, @types/node (dev only)
npm run build        # tsc -> build/ (tests), esbuild -> dist/server.mjs (one file, node:* only) + weights.json (product defaults)
npm test             # build + 50 node:test tests (fake agent on a unix socket, fake ssh, fake ntfy)
./deploy.sh          # build collector, server, web and agent, copy to the hub (with the agent bundle agent-bundle/), restart the tmux session "longhall-server"
./deploy.sh --no-build
```

`deploy.sh` reads its target from `${LONGHALL_CONFIG_DIR:-~/.config/longhall}/deploy.env` (template: `deploy.example.env`): `LONGHALL_SERVER_TARGET=user@host` (required), `LONGHALL_SERVER_SSH_OPTS` (optional extra ssh options, e.g. `-i ~/.ssh/key`) and `LONGHALL_SERVER_PORT` (optional, default 8740, used for the health check). Variables exported in the environment win over the file. Without a target the script stops with a message.

On the hub: `~/.local/share/longhall/server/` (`server.mjs`, `weights.json`, `web/`, `agent-bundle/` - the agent bundle for bootstrapping machines from the panel), tmux session `longhall-server` (a loop that restarts the server when it exits, since systemd --user does not survive logout without lingering), log `~/.local/state/longhall/server.log`, database `~/.local/state/longhall/server.db`, pre-migration backups `~/.local/state/longhall/backups/`. Node 22 without flags (`node:sqlite`; its ExperimentalWarning is silenced).

CLI:

```
node server.mjs serve                     daemon (in tmux)
node server.mjs login-link [--hours 168]  new one-time login link
node server.mjs token                     API token (header Authorization: Bearer)
node server.mjs audit [--limit 30]        latest audit log entries
node server.mjs service-token <name> [--scopes dispatcher]   new service token (only the token on stdout; the same name = rotation)
node server.mjs service-token --list | --revoke <name>
node server.mjs host-pairing issue|exchange  JSON on stdin; internal wizard adapter
```

## Configuration

All user files live in the config dir: `$LONGHALL_CONFIG_DIR`, or `<prefix>/config` with `LONGHALL_PREFIX`, otherwise `~/.config/longhall`. The repo ships only product defaults and examples.

| File | Content | Template |
| --- | --- | --- |
| `server.json` | token, machines, `timezone`, notifications and other options (`LONGHALL_SERVER_CONFIG` overrides the path) | `server.example.json` |
| `weights.json` | optional overrides deep-merged over the product defaults in `collector/weights.json` (your calibration: `weekly.resetAnchorUtc`, `weekly.plan`, measured `weekly.luPerPercent`, ...) | - |
| `routines.json` | headless routine registry used to attribute usage to routines (missing = no routines) | `../collector/routines.example.json` |
| `deploy.env` | target of `deploy.sh` | `deploy.example.env` |
| `tunnel.env` | tunnel settings | `tunnel/tunnel.example.env` |

### `server.json`

Created on first start if missing (chmod 600, random token). The default machine list is one local agent named after the host: `[{"name": "<hostname>", "type": "local", "socket": "~/.local/state/longhall/agent.sock"}]`. A fuller example:

```json
{
  "token": "...",
  "port": 8740,
  "host": "127.0.0.1",
  "publicUrl": "http://localhost:8740",
  "timezone": "Europe/Berlin",
  "machines": [
    { "name": "hub", "type": "local", "socket": "~/.local/state/longhall/agent.sock" },
    { "name": "laptop", "type": "local", "socket": "~/.local/state/longhall/machines/laptop.sock" }
  ]
}
```

Machine connectors: `local` (unix socket of the agent; a machine connected through the reverse tunnel is `local` too) and `ssh` (`{"type": "ssh", "ssh": ["-i", "~/.ssh/key", "user@host"], "agentPath": "~/.local/share/longhall/agent.mjs", "node": "/usr/bin/node", "env": {"LONGHALL_PREFIX": "..."}}` - the server runs `ssh ... [env] node agent.mjs connect` with the Longhall known_hosts file). Machines added in the panel are not written to `server.json`, only to the database (`machines.source = 'panel'`). Optional fields:

- `timezone` - IANA time zone for routine schedules, period and window labels and dates in notifications (default: the time zone of the server process),
- `allowedHosts` - extra allowed Host headers (e.g. a Tailscale name); `localhost` / `127.0.0.1` with the port are always allowed,
- `pollMs` (default 3000), `webDir`, `dbPath`, `dataDir` (where the bundled default `weights.json` is; default the server dir, or `collector/` in a repo checkout),
- `weightsOverride` / `routinesFile` - paths of the user `weights.json` / `routines.json` (default in the config dir; `null` disables),
- `notify` - external notifications, see "Enabling ntfy notifications" (default none = disabled),
- `fableCountsTowardWeekly` - `true` / `false`, whether Fable 5.1 counts toward the weekly limit (overrides `weekly.separatePoolCounts` from the weights; missing = the weights value, i.e. yes),
- `routineTickMs` - how often (ms) the routine scheduler checks schedules (default 10000),
- `cacheClearSuggestPct` (since 0.7.0) - threshold in % of the week: after idle compaction the panel suggests /clear only when the full context rewrite is at least this large (default 0.3; 0.14.0: the expired-cache banner always offers Clear, highlighted above the threshold),
- `dirAliases` (since 0.14.0) - display aliases per directory path or basename, e.g. `{"exampleapp": ["EA", "ExampleApp"]}`: the tree strips one leading alias from session names (merged with the agents' `dirAliases`; the basename always counts),
- `agentBundleDir` (default `<server dir>/agent-bundle`), `knownHostsFile` (default `~/.local/state/longhall/known_hosts`),
- `serviceExtraArgsAllowlist` - claude flags a service token may pass in `extraArgs` despite the deny list (default empty).

## Tunnel

`tunnel/longhall-tunnel.sh` + `tunnel/install.sh` connect a macOS machine (e.g. a laptop) to the hub. Settings: `~/.config/longhall/tunnel.env` (template `tunnel/tunnel.example.env`): `LONGHALL_REMOTE` (ssh target, required), `LONGHALL_KEY` (optional), `LONGHALL_REMOTE_SOCK_DIR` (absolute directory on the hub, required), `LONGHALL_TUNNEL_MACHINE` (socket name = machine name on the hub, default the short host name), `LONGHALL_LOCAL_PORT` / `LONGHALL_REMOTE_PORT` (default 8740) and `LONGHALL_TUNNEL_LABEL` (launchd label, default `dev.longhall.tunnel`). `install.sh` installs the script to `~/.local/share/longhall/` and a launchd agent `~/Library/LaunchAgents/<label>.plist` (log `~/.local/state/longhall/tunnel.log`); re-running it with the same label replaces the agent in place, so an existing install keeps its label when `tunnel.env` sets it. One ssh connection:

- `-R <LONGHALL_REMOTE_SOCK_DIR>/<machine>.sock:~/.local/state/longhall/agent.sock` - the local agent appears on the hub as a socket; add `{"name": "<machine>", "type": "local", "socket": "<that path>"}` to the hub's `server.json`,
- `-L 127.0.0.1:18740:127.0.0.1:8740` - the panel; since 0.18.5 the panel port 8740 on this machine is served by `longhall-panel-proxy.mjs` (node, started by the script), which passes every connection through to the forward and, while the tunnel is down, answers by itself: `503` + `X-Longhall-Tunnel: down` with the tunnel state (JSON, or a self-reloading HTML page for a navigation), or `502` + `X-Longhall-Tunnel: up` when the forward is up but the hub's panel port refuses (server restarting). `POST /__longhall/tunnel/retry` (answered only while down) = retry now. Without node or with `LONGHALL_PANEL_PROXY=0` ssh -L binds 8740 itself as before.

sshd may lack `StreamLocalBindUnlink`, so the script removes the old socket with a separate ssh before setting up the tunnel. `ExitOnForwardFailure`, launchd `KeepAlive`.

Since 0.18.5 the script loops by itself: `ServerAliveInterval 5` x `ServerAliveCountMax 2` (a dead link noticed in about 10 s), `ConnectTimeout 8`, a network watch every 2 s (default route, its interface and IPv4 addresses; a change cuts the connection and connects again at once), no ssh attempts without a default route, and backoffs by the cause: a refused login (`Permission denied` - e.g. the hub asks for a second factor outside its allowed addresses) waits 150 s so the hub's fail2ban (5 failures in 10 min) does not ban the address, `Connection refused` 30 s, timeouts 2 s. The state goes to `~/.local/state/longhall/tunnel.state.json` (contract v1, also read by Longhall.app): `state` (connecting, up, offline, network, auth, refused, unreachable, dns, lost, hostkey, forward, error, stopped), `since` (down/up since, ISO UTC), `stateSince`, `detail`, `error` (last ssh error), `attempt`, `next` (epoch seconds of the next try or null), `machine`, `hub`, `updated`, `pid`. For a supervisor: `--once` (one connection; exit 0 signal, 1 error, 2 settings, 10 offline/network, 11 auth, 12 refused, 13 unreachable, 14 dns, 15 lost, 16 hostkey, 17 forward, 18 network change), `SIGTERM` stop, `SIGUSR1` retry now while down, `SIGUSR2` the network changed (cut and reconnect even when up), `LONGHALL_TUNNEL_NETWATCH=0` (no own watch; the supervisor sends `SIGUSR2`). `~/.config/longhall/mac-app.managed` makes `install.sh` update the files without touching launchd (the app restarts the tunnel). On the hub, a machine on a local socket has its socket directory watched: a replaced socket (the tunnel reconnected) drops the old connection at once and a new socket is tried at once. Measured (0.18.5, isolated test tunnel to the real hub): ssh killed - panel live again in about 3 s; network change - about 2.5 s; a stalled link - noticed in about 14 s, live in about 19 s.

## How it works

- `src/agentconn.mts` - connection to an agent: line-delimited JSON-RPC, ping every 15 s (two missed answers within 10 s = offline), a timeout for every call, reconnect after 1 s growing to 15 s; a local socket's directory is watched (0.18.5: a replaced or new socket switches at once). Long lines (usage reports of tens of MB) are collected by `src/lines.mts` without repeated concatenation.
- `src/hub.mts` - state of all machines: session list and permission requests refreshed every 3 s and right after a notification, directories every minute, last seen sessions in SQLite (the tree of an offline machine shows them as stale). Transcript subscriptions with a browser reference count, resumed from the last line after reconnecting to the agent. `Hub.call` is the only place where agent methods run: guard and audit log.
- Guard: writing to an unmanaged session (`send`, `interrupt`, `set`, `restart`) without `confirm: true` ends with `409 NEEDS_CONFIRM` before anything reaches the agent (the panel then shows a confirmation dialog). `bypassPermissions` and `dangerously*` flags are rejected regardless of the agent. Hook methods (`hook.*`) are not reachable from outside. The server never answers permission requests by itself - `permissions.respond` comes only from an explicit request.
- Audit log: every write action (also one rejected by the guard) goes to the `audit` table with the actor (`web:<id>`, `token` or `service:<name>`), machine, method, session, parameters, result and duration.
- Usage: per session from the agent method `sessions.usage` (tokens by model from the transcript and subagents, counted incrementally), converted with the collector weights (`collector/src/lib`) into LU (limit units), USD and % of the week. Weekly report: `usage.report {raw}` from every machine, aggregation and calibration from the collector; computed in the background right after start and every 10 min, also stored in the database. The calibration in use (a measurement from the limit message or a statusline reading >= 5%, otherwise the priors from the weights) is stored in the database and used for the % in the session panel.
- Authorization: one-time login codes (only sha256 hashes are stored) -> cookie `longhall_sid` (HttpOnly, SameSite=Strict, one year) or `Authorization: Bearer <token>`. The Host header must be localhost/127.0.0.1 with the port (DNS rebinding protection), the WebSocket also checks Origin, requests with a body must be JSON.

## API

Everything is under `/api` and needs the cookie or a token (except `/api/health` and `/login`). Errors: `{"error": {"code", "message", "data"}}` with codes `UNAUTHORIZED`, `NEEDS_CONFIRM`, `STATE` (e.g. sending while the session works), `DIALOG_OPEN` (409: a TUI dialog is open in the session terminal, `data.dialog` holds its text and options - the message was not sent), `INPUT` (409: the input box is not visible or the draft could not be cleared), `OFFLINE`, `NOT_FOUND`, `TIMEOUT`, `FORBIDDEN`, `PARAMS`.

| Method | Path | What |
| --- | --- | --- |
| GET | `/login?code=` | consumes a one-time code, sets the cookie, redirects to `/` |
| GET | `/api/health`, `/api/me` | server state / login state |
| POST | `/api/logout` | deletes the browser session |
| GET | `/api/tree` | tree: machines (state, error, info) > directories (`dirs.list` + session cwd) > sessions, permission requests |
| GET | `/api/machines` | machines and connection state; `POST /api/machines/:m/reconnect` - immediate attempt |
| GET | `/api/machines/:m/info`, `/dirs`, `/sessions?all=1` | proxy of `machine.info`, `dirs.list`, `sessions.list` |
| POST | `/api/machines/:m/sessions` | `sessions.create {recipe, trust}` |
| GET | `/api/machines/:m/sessions/:sid` | `sessions.get` |
| GET | `.../history?beforeLine&afterLine&limit&noise=1\|tech` | `sessions.history` (`noise=tech` = with technical entries, `1` = everything) |
| GET | `.../capture?lines=` | `sessions.capture` (tmux pane capture, read only) |
| GET | `.../usage` | session usage: tokens by type and model, subagents, LU, USD, % of the weekly limit in total, plus `week` (this session in the current limit week, `weekEnd`) and `fiveHour` (this session in the current 5-hour window; `fiveHourPending` while the window is being computed), calibration |
| GET | `.../cache` | prompt cache state: `status` warm/expired/none, `ttl`, `expiresAt`, `contextTokens`, `compactedIdle`, `rewrite {tokens, lu, pct}`, `suggestClear` |
| GET | `.../dialog` | `sessions.dialog`: TUI dialog open in the terminal, draft in the input box, expired request |
| POST | `.../dialog {dialogId, key, confirm?}` (admin) | `sessions.answerDialog`: picks a TUI dialog option by key; an unmanaged session needs `confirm`, a service token never (403) |
| GET | `.../image?line&n` | image from the transcript (`sessions.image`) |
| POST | `.../send`, `/interrupt`, `/set`, `/restart`, `/kill` | `sessions.*` methods; an unmanaged session needs `confirm: true` (service token: 403 even with `confirm`); `send` returns `draft` (the input box draft saved and cleared before pasting) |
| POST | `.../clear`, `.../rename {name?, dismiss?}` | 0.14.0: `/clear` from the panel (returns `newSessionId`) and naming a session (Claude Code `/rename`); same guards as `send`; 501 `UNSUPPORTED` for agents older than 0.14.0 |
| GET, POST | `.../worktree`, `.../worktree/remove {force?}` | session worktree: state / removal (without `force` only a clean one) |
| GET | `/api/permissions` | pending requests from all machines |
| POST | `/api/machines/:m/permissions/:id/respond` | `permissions.respond {decision, message?, answers?, rules?, destination?, updatedInput?, mode?}` (`mode` for ExitPlanMode: `default` / `acceptEdits` / `auto`) |
| GET/POST | `/api/machines/:m/mcp?dir=`, `/mcp`, `/mcp/remove` | `mcp.list`, `mcp.add`, `mcp.remove` |
| POST | `/api/machines/:m/rpc` | any agent method `{method, params}` through the same guard and audit log |
| GET | `/api/usage?days=7&refresh=1&wait=1`, `/api/usage/calibration` | collector report (the latest result right away with `cached`, `cachedAt`, `refreshing`; `refresh` = recompute in the background, `wait` = wait; `currentWeek` = current limit week since the reset: statusline reading + LU estimate; `periods` = current and previous limit weeks with top lists and %, `fiveHour` = 5-hour windows from 7 days, `suspects` with sessions; `total` = rolling N-day window) / calibration in use |
| GET | `/api/usage/history?refresh=1\|wait=1` | limit week history: a 90-day report from all machines into the database (`refresh` = in the background, `wait` = wait; also computed once a day) |
| GET | `/api/codex/limits?refresh=1` | Codex weekly limit meters (0.11.0): one per account from live agent reads (`source: live`) or, without any live read, the newest rollout reading (`source: rollout`, `stale`); every meter has `asOf`, `ageSec`, `stale`, `machines`; plus per-machine readings and machines whose agent is older than 0.11.0 (`unsupported`). Codex tokens are never in LU |
| GET | `/api/codex/usage?days=7&refresh=1` | per-thread Codex tokens of all machines (top 50), cached 5 min |
| GET | `/api/machines/:m/codex/status`, `/api/machines/:m/codex/models` | Codex install, version, home, app-server state / models with their reasoning efforts (501 `UNSUPPORTED` for agents older than 0.11.0) |
| GET | `/api/machines/:m/antigravity/models` | models from `agy models` on that machine (0.14.0; 501 `UNSUPPORTED` for older agents) |
| GET | `/api/audit?limit&machine` | audit log |
| GET | `/api/roles`, `/api/machines/:m/roles` | roles from all machines / one (`roles.list`) |
| GET | `/api/orders?status&all=1` | orders: active + closed in the last 7 days (or all / one status) |
| POST | `/api/orders` | new order `{title, brief, machine, cwd, role?, model?, effort?, permissionMode?, worktree?, links?, taskUrl?, test?, start?}`; `createdBy` from the identity (panel = `user`, service token = `dispatcher` or `routine`) |
| GET | `/api/orders/:id`, `/api/orders/:id/usage` | order with events and session node / usage (snapshot of LU, USD, % of the week) |
| POST | `/api/orders/:id/start`, `/restart`, `/update`, `/move {status, note?}`, `/cancel {killSession?, note?}`, `/close {killSession?, note?}` | order actions |
| GET | `/api/routines` | Longhall routines (view: schedule description, next and last run, policies, runs and usage from 7 days) + the current limit reading + `tz` |
| GET | `/api/routines/awaiting` | 0.29.8: `{awaiting}` - the number of routines with changes awaiting the user's approval (the panel's count, without the list) |
| GET | `/api/routines/:id` | routine (id or name) with recent runs (`runs`) and orders |
| POST | `/api/routines`, `/api/routines/:id/update`, `/api/routines/:id/delete` (admin; 0.16.26 also scope `orders` when the user turned on "Dispatcher: manage routines") | `{name, cron, template: {title, brief, machine, cwd, role?, model?, effort?, permissionMode?, worktree?}, enabled?, maxConcurrent?, skipIfRunning?, limitThresholdPct?, maxRuntimeMin?, closeSession?, test?}` (or `session: {...}`); 0.16.26 also `promptContent` (written to the prompt file in the armory), `dryRun` (a preview: `{preview, routine, diff, schedule, approvalNeeded, needsConfirm}`, nothing saved) and `confirm` (a service token changing a routine the user created, and every delete by a service token). A service token's update is partial (merged over the current session / template; `[hidden]` keeps an environment value or a step) |
| POST | `/api/routines/:id/approve` (the user in the web panel only) | 0.16.26: `{changedAt?}` - approves the dispatcher's pending changes (steps, allow rules, environment); a newer change than `changedAt` = 409 `CHANGED` |
| POST | `/api/routines/:id/run`, `/enable`, `/disable` (scope `orders`) | run now (the same policies) / enable / disable |
| GET | `/api/limits?refresh=1&limit=<limitId>` | current % of one plan limit for the policies (default `anthropic:week:all`; reconciled from all machines and probes, or the test override) |
| GET | `/api/limits/all?refresh=1&probe=auto` | plan limits of every provider (0.13.0): reconciled limits grouped by provider with each provider's probe status; `probe=auto` starts probes for limits older than 5 minutes ([`../docs/limits.md`](../docs/limits.md)) |
| POST | `/api/limits/probe {provider}` (admin) | probe a provider now (awaited; refused inside the 2-minute minimum interval) |
| POST | `/api/limits/override {pct \| null, minutes}` (admin) | test override of the % of the week (expires, max 240 min) |
| GET | `/api/notifications?limit` | latest notifications and active external sinks (`sinks`) |
| POST | `/api/machines` (admin) | add a machine: bootstrap job `{name, host, user, keyPath?, port?, jump?, directories[], prefix?}` -> `{job}` |
| GET | `/api/bootstrap/:id` | bootstrap job state (steps, missing requirements with hints, error) |
| POST | `/api/machines/:m/remove {uninstall?, confirm?}` (admin) | removes a machine added in the panel (optionally with uninstall) |
| POST | `/api/machines/attach {name, socket}` (admin) | attaches an agent already listening on a unix socket on this machine (second instance, reverse tunnel) as a panel machine |
| GET | `/api/inventory?node&refresh=1` | read-only inventory of all nodes or one (`inventory.get`; cached 2 min, `refresh` re-reads); a 0.9.x agent: `{error, code: UNSUPPORTED}` |
| GET | `/api/inventory/diff?refresh=1` | differences between nodes: rows `{category, name, values: {node: hash \| null}, status: same \| different \| missing}` |
| GET | `/api/armory` | registered armories (kind, where, counts, problems) and nodes (agent version, protocol, available, enrolled) |
| POST | `/api/armory/armories {name, node?, path, autoCommit?}` (admin), `/api/armory/armories/:name/update {autoCommit}` (admin), `/remove` (admin) | register / change / unregister an armory (`node` null = the server's disk); armories from `server.json` cannot be changed here |
| GET | `/api/armory/armories/:name` | armory content: layers with text, skills, fragments, node mappings, guards, roles, members, learned-approval provenance, git status |
| GET, POST | `/api/armory/armories/:name/file?path=`, `POST .../file {path, content, encoding?}` (scope `armory`), `POST .../file/remove {path}` (scope `armory`) | read / write / remove an armory file (writable armory paths only; JSON and fragments validated; auto-commit when on) |
| GET | `/api/armory/nodes`, `/api/armory/nodes/:node/desired` | nodes for the armory / the computed desired state (file lists, no contents) |
| GET | `/api/armory/nodes/:node/preview?only&takeOver&overwriteDrift` | what a deploy would change (read-only, also for nodes that are not enrolled): changes with diffs, notes, errors, semantic check of CLAUDE.md |
| GET | `/api/armory/nodes/:node/status`, `/api/armory/drift` | managed items and drift of one node / all enrolled nodes |
| POST | `/api/armory/nodes/:node/enroll {confirm: true, tool?}` (admin), `/unenroll {tool?}` (admin) | explicit opt-in into management of one tool target (`claude` default, `codex`, `antigravity`) / stop managing it (files stay) |
| POST | `/api/armory/deploy {nodes, confirm: true, takeOver?, overwriteDrift?, only?}` (scope `armory`) | write the managed files on enrolled nodes (backup first); per node result |
| POST | `/api/armory/nodes/:node/drift/accept {item}`, `/drift/overwrite {item, confirm: true}` (scope `armory`) | accept a node's change into the armory / overwrite it with the armory |
| POST | `/api/armory/skills/adopt {node, skill, armory, replace?, tool?}` (scope `armory`) | copy an unmanaged skill of a node's tool (`claude`, `codex`, `antigravity`) into the armory and the node's shared skill list |
| GET | `/api/armory/mcp?refresh=1` | canon MCP servers, their state per node and tool (preview changes, redacted), servers a tool has that the canon does not, project-scoped configs (read-only), the node's secret store (names only) |
| POST | `/api/armory/mcp/adopt {node, tool, name, armory, confirm?, replace?, secretEnv?, allEnv?}` (admin) | turn a server from a tool's config into canon; without `confirm` a dry run; with `confirm` the node stores the secret values locally and the armory gets `mcp/<name>.json` (+ overrides) and the node mapping |
| POST | `/api/armory/mcp/takeover {node, tool, name, confirm: true}` (scope `armory`) | replace a hand-made server of one tool with the canon one (a deploy of that item with take-over) |
| POST | `/api/armory/armories/:name/migrate {confirm?}` (scope `armory`) | 0.11 -> 0.12 migration of `nodes/*.json` (`codex.skills` removed, `codex.layers: false` -> `tools.codex.layers: false`); dry run without `confirm` |
| GET, POST | `/api/armory/approvals?refresh=1`, `POST /api/armory/approvals/promote {rule, kind, armory, fragment?}` (scope `armory`) | learned approvals grouped by rule / promote a rule into an armory fragment |
| GET | `/api/teams` | team armories: members, mappings, invitations (without the text), origin remote, providers |
| POST | `/api/teams/:team/members {name, email, role, provider: manual}` (admin), `/api/teams/:team/members/:id/remove` (admin) | member record + invitation instructions (nothing is sent, no permissions changed) / remove the record |
| POST | `/api/teams/:team/mappings {node, directories, global?}` (scope `armory`) | directory globs of the team on a node |
| GET, POST | `/api/teams/:team/marketplace` (GET: preview, POST: scope `armory`) | build the team plugin marketplace into the team armory |
| GET | `/api/armory/history?limit&node&armory` | armory history: who, when, what |

Input aliases accepted in 0.8.x only: the order status values from before 0.8.0 in `move` and the `status` filter. Outputs use only the current values.

WebSocket `/api/ws` (cookie or Bearer): the server sends `hello {tree}`, `machine {machine}` (the full machine node after every change), `machine.removed {name}`, `session.state`, `permission.request`, `permission.resolved`, `order`, `routine`, `routine.removed`, `bootstrap {job}`, `notify {notice}` (to everyone) and `transcript.entry {machine, sessionId, line, entry}` (to subscribers only). The client sends `{type: "subscribe" | "unsubscribe", machine, sessionId}` and `{type: "ping"}`.

## Database (SQLite)

Tables: `machines`, `audit`, `sessions_cache`, `session_usage`, `login_codes`, `web_sessions`, `kv` (machine directories, calibration, limit override, `usage-periods` - limit week history, `five-hour-current` - current 5-hour window, `usage-report:<days>` - cached reports), `orders`, `order_events`, `service_tokens`, `routines`, `routine_runs`, `notifications`, and since schema 2 (0.10.0) `armories`, `armory_enrollments`, `armory_history`, `team_invitations`, since schema 3 (0.11.0) `armory_tool_enrollments` (Codex target enrollment).

The schema is versioned with `pragma user_version` (`src/db.mts`). A new database starts at the current schema version. Opening an older database first writes a backup with `VACUUM INTO` to `~/.local/state/longhall/backups/server-<UTC timestamp>-pre-v<current-version>.db`. A version 0 database (before 0.8.0) then migrates in one transaction: the legacy task-link column -> `orders.task_url`; order status values to English in `orders.status`, `order_events.from_status` / `to_status` (and `status` / `from` / `to` keys in `order_events.data`) and `routine_runs.outcome`; the old personal `created_by` value -> `user`; usage JSON keys `jl*` -> `lu*` in `orders.usage`, `session_usage.data` and `kv` (computed caches `usage-report:*` and `five-hour-current` are dropped and recomputed). `audit` and `notifications` are history and stay as they are. The migration is idempotent. When `task_url` is absent, the v1 migration discovers a single legacy column ending in `_task_url` and renames it without changing stored links. Multiple candidates cause a rollback and require manual review; an existing `task_url` is left intact. This does not add a new schema version or modify databases that already completed v1. Columns added to existing tables later are still added by a simple `pragma table_info` + `alter table` step.

## Orders board

An order is work for a session: brief, role, machine, directory, optional overrides of model, effort, permission mode and worktree, and an optional link to an external task (`taskUrl`). Orders live only in Longhall.

- `src/orders.mts` (pure functions): statuses `new`, `in_progress`, `waiting` (waiting for you), `review` (to review), `done`, `cancelled`; `normalizeStatus` (input aliases); `autoTransition` (session state + pending requests + report from the last turn -> new status), `checkMove`, `orderPrompt` (first message of the session), `findReport` (text from the role marker, default `## Report`, in the last turn of the main thread), `orderSessionName` (`Order <id> - <title>`; the agent derives the tmux session `longhall-order-<id>-...` and the worktree `<repo>/.longhall-worktrees/order-<id>`).
- `src/ordersvc.mts`: storage, start (`sessions.create` from a recipe, `trust`, the brief as `prompt`), restart (running session -> `sessions.restart`, otherwise a new session), close and cancel (by default `sessions.kill` of a managed session; the agent removes a clean worktree), observation of machine snapshots from the hub (a queue per order, session history read only at the end of a turn), usage snapshot on the move to review and on close. Every change: an `order_events` row, an audit log entry, a WebSocket event `{type: "order", order}`.
- Transitions: permission request or question -> waiting; work -> in_progress; turn end with a report -> review (result = the report); turn end without a report or an ended session without a report -> waiting (the last message goes into the event). Right after the start (before the session begins working) an idle state changes nothing; a report, or a Stop hook after the start, counts as proof of work even for turns too fast to be seen as "working".

## Service tokens (dispatcher MCP)

- `service-token <name> [--scopes ...]` - a `lhs_...` token printed once on stdout (for redirecting to a file); only its sha256 is stored; the same name revokes the previous token. Scope presets: `dispatcher` = `read,sessions,orders`, `readonly` = `read`, `routine` = `read,orders,routine` (orders with `createdBy: routine`).
- Route scopes: GET -> `read`, session control (`sessions`, `send`, `set`, `restart`, `kill`, `interrupt`, worktree) -> `sessions`, board -> `orders`. `admin` routes are never available to services regardless of scopes: `permissions/:id/respond` (the dispatcher never answers permission requests), directory MCP, `rpc`, `reconnect`, `logout`, routine create / update / delete, limit override; the WebSocket is also only for the browser and the main token.
- Guard in the server (`Hub.guardService`, since 0.6.0): writing to an unmanaged or adopted session (`send`, `set`, `restart`, `interrupt`, `kill`, worktree) -> 403 even with `confirm: true`; `sessions.create`, `set`, `restart` and orders only in modes `default`, `acceptEdits`, `plan` (`auto`, `dontAsk` -> 403, a recipe without a mode gets `default`); `extraArgs` without flags that change permissions, tools or configuration (`--allowedTools`, `--dangerously-*`, `--permission-mode`, `--settings`, `--mcp-config`, `--add-dir`, `--plugin-dir` and similar) unless the flag is in `serviceExtraArgsAllowlist`; `permissions.respond`, `sessions.answerDialog`, `mcp.*` never.
- Audit log: every service token call (also reads and 403 denials) is an `api` row with the actor `service:<name>`, HTTP method, path and status; write actions also have their own row (e.g. `orders.create`, `sessions.create`) with the same actor.
- The MCP server reads its token from a file (see `../mcp/README.md`).

## Routines, machines, notifications

Files: `src/routines.mts` (pure: validation, cron ticks in the server time zone, policies, maximum runtime), `src/routinesvc.mts` (scheduler, runs, interrupt after the maximum runtime, session end after the report), `src/limits.mts` (plan limits: polling every machine, reconciliation, probe scheduler, current % of a limit, test override), `src/notify.mts` (notifications, ntfy sink), `src/bootstrap.mts` + `src/machinesvc.mts` (adding and removing machines).

- Longhall routines: a cron expression in `timezone` (from `server.json`; stored per routine), an order template and policies. On every tick the scheduler creates an order (`createdBy: routine`) and starts it. A tick is skipped when the previous routine order is still running (`skipIfRunning`) or `maxConcurrent` is reached, or when the weekly limit is at or above `limitThresholdPct` (default 85%). An order running longer than `maxRuntimeMin` is interrupted (Escape) and moved to waiting; with `closeSession` the session is ended after the report. Missed ticks (server down) are not caught up. Every run is recorded in `routine_runs` with its result (`started`, `skipped_running`, `skipped_limit`, `failed`) and outcome (`review`, `done`, `cancelled`, `timeout`, `start_failed`).
- Longhall manages only its own routines. The read-only view of external routines (crontab and scheduler plugins, `ext.routines` / `ext.log`, `/api/routines/external`) was removed in 0.15.4: crontab and other schedulers are the system's business. Older agents still connect and work; the hub never calls `ext.*` and refuses raw `ext.*` calls as unknown methods.
- Moving a crontab or other scheduler task to a Longhall routine: read the task's runner (what it does before and after Claude, which prompt it sends), create a routine with the same cron and a brief that contains the prompt, run it with "Run now" and compare, then disable the task in the old scheduler and enable the routine. Unattended routines need permission rules in the project (`.claude/settings.json`), because Longhall never approves anything by itself; without them requests end up in "Waiting for you".

### Enabling ntfy notifications (disabled by default)

1. Pick a hard-to-guess topic (topics on ntfy.sh are public to anyone who knows the name) and subscribe to it in the ntfy app on your phone, or use your own ntfy server with a token.
2. On the hub, add to `~/.config/longhall/server.json`:

   ```json
   "notify": { "ntfy": { "topic": "longhall-<random 12 characters>", "server": "https://ntfy.sh", "clickBase": "http://localhost:8740" } }
   ```

   Optional: `"token": "tk_..."` (protected topic), `"kinds": ["permission", "failure", "limit"]` (without "review").
3. Restart the server (`server/deploy.sh --no-build`). The log shows `external notifications: ntfy`; `GET /api/notifications` shows `sinks: ["ntfy"]`, and the `sent` field of a notification holds the send result.

Notification content: a title and one sentence (session / order name, machine), never transcript content or commands. Events: permission request waiting > 30 s, order ready for review, order or routine failure, weekly limit >= 80%.

## Usage in limit periods (since 0.7.0)

- `src/periods.mts` (pure): `buildPeriods` (limit weeks from collector records; aggregation per period with the collector's `aggregate`, `untilMs = end - 1 ms`), `buildFiveHour` (5-hour windows), `mergePeriodStore` / `periodsView` (history in the database, % added on output), `suspectsOf` (suspects with top sessions). Labels use English short weekdays and a 24 h clock, e.g. the invented 2024 period `Sat 02 Nov 11:00 - Sat 09 Nov 11:00`. `src/cachestate.mts` (pure): prompt cache state of a session.
- `src/usagesvc.mts`: every report (14 days of data) adds closed, complete periods to the history and stores the current 5-hour window; once a day (and on request) a 90-day report (agents return up to 120 days; data starts at the shortest range the machines returned); session usage in the current 5-hour window; `cacheStateOf`.

## Changes in 0.8.0

- English UI texts, error messages, notifications, log lines, the order brief template (report marker `## Report`) and schedule descriptions.
- API: order statuses `new` / `in_progress` / `waiting` / `review` / `done` / `cancelled`, `createdBy` `user` / `dispatcher` / `routine`, `taskUrl` (renamed task-link field), usage fields `lu`, `pctLu`, `pctWeekLu`, `luPerPercent`, `luPerRun`, ... instead of `jl*`. Old status values are accepted as input for one version.
- Database: schema version 1 with a backup and an automatic migration (see "Database").
- Configuration: no host names or paths in defaults; `timezone`; weights = product defaults + optional `~/.config/longhall/weights.json`; routines from `~/.config/longhall/routines.json` (the server no longer bundles `routines.json`); `deploy.env` and `tunnel.env`.
- External routines: plugin sources (`sources[]`) plus the crontab with `owned` lines; vendor-specific parsers moved out of the core (the whole feature was removed in 0.15.4).

## Tests (61, `npm test`)

- `server.test.mts`: `LineBuffer`, directory tree, `local` connector (online, calls, offline when the agent disappears, reconnect, a hung agent detected by ping), `ssh` connector (fake `ssh` in PATH), auth (401, Bearer, one-time link, cookie, logout, bad Host, JSON only), RPC proxy and tree, guard (409 without confirm, the agent gets nothing, confirm is not forwarded, `bypassPermissions` 400), audit log (successful and rejected actions, reads are not logged), session usage (LU and USD computed by hand), WebSocket (hello, subscription, entry filtering, permission request in the machine node, unsubscribe on disconnect), offline machine (tree with last seen sessions, 503 on write).
- `orders.test.mts`: status automaton (permissions, work, report, turn end without a report, session end, untracked statuses, fast turns, TUI dialog), manual moves and input aliases, first message template, report detection, worktree sessions grouped under the repo, service tokens (scopes, denials for permissions / RPC / MCP / WebSocket, audit log with the token name, revocation and rotation), full order run on the fake agent (created by the dispatcher, start with role and brief, worktree, waiting on a permission request, review with result and usage, idle prompt does not move it back, close ends the session, legacy aliases), cancel, restart, unknown role, dispatcher guard (unmanaged sessions with confirm, modes, `extraArgs` flags, allowlist, permissions and dialogs via route and hub), fast turn end to end (review without "working", fresh usage on close, no review on cancel).
- `routines4.test.mts` (0.16.26): routines managed by the dispatcher - the switch (off by default, web panel only, audited), never skip-permissions / dontAsk / bypassPermissions, a routine that skips permissions off limits, confirm for the user's routines and for delete, partial updates with `[hidden]`, surface widening and narrowing, pending approval (runs skipped, notification, web-only approve, stale version refused), the audit diff without environment values, the service view (own steps visible, the user's hidden).
- `phase5.test.mts`: cron ticks (window, wall clock key, no catch-up, spring and autumn DST changes, time zones), policies (running order, concurrency, inclusive threshold, no reading), maximum runtime and definition validation, current limit (tie -> earliest, reset in the past), notifications (ntfy disabled without a topic, JSON publishing to a fake ntfy, deduplication, kind filter), bootstrap (validation, ssh arguments, missing requirements with hints, prefix paths), routines API on the fake agent (tick -> routine order, skips, interrupt after the maximum runtime, limit override, run now, disable, report -> session end, service token scopes, time zone), fast routine turn (no false timeout, the next run is not skipped), external routines removed (no `/api/routines/external`, raw `ext.*` refused, a 0.15.3 agent's feature list still accepted), notification for a request waiting > 30 s, full bootstrap through a fake ssh in a prefix (missing requirements, steps, `connect` command with `LONGHALL_PREFIX`, connector online, removal with uninstall).
- `usage.test.mts`: session usage summary, calibration, weekly report, current limit week, limit periods (reset boundary, DST change, limit hit inside a period, top lists, suspects, incomplete periods), history store, 5-hour windows (window end opens a new one, status line anchor, labels).
- `limits.test.mts`: plan-limit reconciliation (cross-host max within a window with exact and hour-precision resets, window rollover, expired window, readings without a reset, accounts, display order, invalid readings), probe scheduler guards (no parallel probes, minimum interval, due rules, backoff after "unavailable", failing run), API on fake agents (protocol 5 readings and probes on the hub, a 0.12 agent through `limits.latest`, `probe=auto`, admin-only force, 501 for old agents), routine threshold on a named limit.
- `cache.test.mts`: prompt cache state (no data, warm, expired 1 h, 5-minute TTL, idle compaction with threshold).
- `db.test.mts`: generic JL -> LU key rename, migration of a v0 database with the old schema and old values (backup, column rename, statuses, `createdBy`, usage keys, dropped caches, untouched history, row counts, idempotency), fresh database at the current version, migration v1 -> v2 (backup, armory tables, data kept).
- `armory.test.mts` (needs `npm run build` in `agent/`): invitations without any outbound action; integration through the API with two real agents (`agent/dist/agent.mjs`) on throwaway HOMEs and a 0.9-style fake agent - redacted read-only inventory, differences, an old agent shown as unavailable, registering an armory through a node agent, auto-commit on and off, writes confined to armory paths, read-only preview, deploy refused for an un-enrolled node, enroll, deploy, per-node skills, idempotency, drift -> accept into canon (layer, settings) and overwrite with canon (skill), fragment removal, skill adoption, learned approvals and promotion, team mapping without leaks, members and invitations, unmapping, unenroll, scopes for service tokens, audit without contents, attaching a machine by socket; one canon (0.12.0): Antigravity target and 501 for old agents, inline Claude-only blocks, shared skills with per-skill exclusion, MCP adopt (dry run, secret into the node store), deploy to Codex and Antigravity with the secret resolved on the node, conflict and take over, MCP drift accepted into canon, migration of `codex.skills`, no secret value in the audit log or the armory history.

## Codex (0.11.0)

Codex threads come from each agent's `sessions.list {tools: ["claude", "codex"]}` and appear in the tree with `tool: "codex"`. Creating a Codex thread: `POST /api/machines/:m/sessions {recipe: {tool: "codex", cwd, name?, model?, effort?, sandbox, approvalPolicy}, prompt?}` (501 for agents older than 0.11.0; 0.16.1: approval policy `never` with sandbox `danger-full-access` is allowed, also for a service token - the owner's decision, as in Codex Desktop; defaults `on-request` and `workspace-write`). Writing to a Codex thread Longhall did not start returns 409 `READ_ONLY`. Codex approvals are answered with the usual `POST /api/machines/:m/permissions/:id/respond {decision: allow|allow_always|deny}` (= accept / accept for the session / decline). The session usage of a Codex thread (`GET .../usage`) is tokens only.

## Phone access

The hub supports revocable device pairing and a private-access PWA for sessions, questions, messages and notifications. See [Phone access: stages 1 and 2](../docs/mobile.md) for the API, scopes, installation, isolated tests and the later Capacitor stage.
