<p align="center"><img src="docs/assets/mark.svg" width="72" height="72" alt="Longhall logo"></p>

<h1 align="center">Longhall</h1>

<p align="center"><b>All your agents. One panel.</b><br>Your agents work in Longhall. Jarl runs the hall. You make the calls.</p>

<p align="center"><a href="https://longhall.ai">longhall.ai</a> · <a href="https://longhall.ai/guide.html">Field guide</a> · <a href="#quick-start">Quick start</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="SECURITY.md">Security</a></p>

<p align="center"><a href="https://github.com/marcinrabiej/longhall/actions/workflows/ci.yml"><img src="https://github.com/marcinrabiej/longhall/actions/workflows/ci.yml/badge.svg" alt="CI"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-d9ae74" alt="License: Apache 2.0"></a></p>

![The Longhall panel: eleven sessions on three computers in one view. Screens show demo data.](docs/assets/overview.webp)

Longhall is a free, self-hosted control panel for AI coding agents. It shows every Claude Code, Codex and Antigravity session on all your computers in one browser tab and on your phone.

```bash
curl -fsSL https://longhall.ai/install.sh | bash
```

## One hall. Six reasons to stay.

Inspired by the great halls of Norse stories: one roof, one fire, and a seat at the table for every tool.

- **The armory: teach it once, every tool knows.** Your skills, rules and MCP servers live in one shared armory, and Longhall delivers them to Claude Code, Codex and Antigravity on every computer. *The dwarf smiths forged Mjolnir once. Thor carried it into every fight.*
- **The high seat: every question in one list.** When an agent asks you something or needs a permission, the request waits in one place and you answer it with a click. *In a Norse hall, the high seat belonged to the one who decides.*
- **The ravens: keep going from your phone.** The Android app shows your sessions and lets you answer and send messages while the work keeps running on your computers. *Odin’s ravens, Huginn and Muninn, fly out every day and come back with the news.*
- **The mead: see your limits before you hit them.** The plan limits of every account you use, for Claude, ChatGPT and Google, sit side by side with the time each one resets. *In Valhalla the mead never runs out. Your plan is not Valhalla.*
- **The night watch: work that starts on its own.** Put a nightly test run or a Monday review on a schedule, and Longhall starts the session on time and skips the run when your plan is nearly used up. *Heimdall, the watchman of the gods, needs less sleep than a bird.*
- **The Jarl: you are the king, Jarl runs the work.** Tell Jarl, the coordinator session, what you want done, and it starts the sessions, hands out the work and brings every decision back to you.

Longhall is an independent project, not affiliated with Anthropic, OpenAI or Google. It is under active development before 1.0; interfaces and configuration can change between minor versions. See the [changelog](CHANGELOG.md) for changes.

## What it does

- **Agent daemon + CLI** on every machine: inventory of Claude Code sessions (state, model, effort, permission mode, open TUI dialogs, drafts), conversation history and live tail, sending messages safely (never into an open dialog), live changes of model / effort / mode, restarts from a stored recipe, permission requests through hooks.
- **Hub server**: one place that connects to all agents (local socket, ssh, or a reverse tunnel for a laptop behind NAT), keeps an audit log of every write action, and adds:
  - an **order board** (`new` -> `in_progress` -> `waiting` / `review` -> `done`) where each order runs as its own managed session, optionally in a git worktree;
  - **routines**: cron-scheduled orders with policies (skip if running, max concurrency, usage-limit rules with skip and stop thresholds, max runtime) and session routines; Longhall manages only its own routines - crontab and other schedulers of the machines are left to the system;
  - **notifications** (in the browser and optionally through ntfy);
  - **usage**: tokens, limit units (LU), USD equivalent and estimated % of the weekly limit and 5-hour window, per session, order, routine, directory and machine, with calibration against the limit readings of the Claude Code status line.
- **Web panel** (React): session tree, conversation view with permission cards, board, routines, usage, adding machines over ssh.
- **Dispatcher MCP**: an MCP server that lets a Claude Code session act as a dispatcher (create orders and sessions, read usage, see the armory inventory and previews) within hard limits enforced by the server.
- **User decision relay**: the selected Jarl session can relay an explicit user decision with a durable audit record. Recipients verify it independently; the user can revoke it in the panel. [Setup and trust boundaries](docs/decision-relay.md).
- **Roles**: Claude Code plugins that define a session's role; ships with **Builder** (works only in its own worktree, never pushes, ends with a report) and **Jarl**, a configurable Chief of Staff that coordinates sessions and orders.
- **Usage collector**: reads Claude Code transcripts on each machine and produces usage reports; its library is shared by the server.
- **Codex adapter**: Codex threads next to Claude Code sessions in the same tree (tool badge and filter), Codex conversations with live tail, new Codex threads with model, reasoning effort, sandbox and approval policy, Codex approvals as permission cards, per-thread Codex tokens and a separate Codex weekly limit meter. Threads started by Codex Desktop or another client are read-only.
- **Antigravity sessions**: the Antigravity CLI (`agy`) in Longhall's own tmux sessions with model, effort, mode and Remote Control; agy sessions in the tree (tool badge and filter), their conversations from agy's step log with live tail, messages, interrupt, restart with `--conversation`, ending; guarded text input in the terminal popup and confirmed one-time tool permission decisions in the panel; folder trust, setup and persistent permissions stay in the agy terminal. Machines with only the Antigravity desktop app cannot start them.
- **Tree that follows projects**: sessions grouped by the directory they were started in, sub-projects (a subdirectory with its own `CLAUDE.md`, `.claude/` or `.mcp.json`) as nested nodes with their own "+", names shown without the directory prefix (`dirAliases`, e.g. `"exampleapp": ["EA", "ExampleApp"]`), untitled sessions marked; a title asked when a session is created, and after `/clear` (from the expired-cache banner or typed in the terminal) the panel asks what the session will work on now and names it with Claude Code's `/rename`.
- **Plan limits**: every limit of every provider (Claude 5-hour, weekly and weekly Fable; Codex limits by id; Antigravity groups), reconciled from all machines and sessions (Claude Code status line, Codex rollouts and account reads) and from probes of the Claude Code and agy `/usage` screens on one machine per provider. See [docs/limits.md](docs/limits.md).
- **Armory**: one canon of rules, skills and MCP servers, written once in Claude Code formats, delivered to every enrolled tool of a machine (Claude Code `~/.claude`, Codex `~/.codex`, Antigravity `~/.gemini`) through one adapter per tool; inline `longhall:only` blocks for tool-specific paragraphs; MCP secrets stay in a node-local store as `${secret:NAME}`. Plus a read-only inventory of every machine and tool (rules files with `@imports`, skills, MCP servers, settings, permission rules, differences), drift with "accept into canon", settings fragments, guards, learned approvals and teams delivered only to mapped directories. The library (Armory > Library) decides where each skill and role goes through `bindings.json`, for all projects or one project (a local link or files kept in the repository through a branch you merge), with editing, deploy to all machines and import with a recorded origin.

## Architecture

```
browser --http--> longhall-server (hub) --unix socket / ssh / reverse tunnel--> longhall-agent (each machine)
                       |                                                        |
                  SQLite state                                tmux + Claude Code sessions, hooks,
               (board, routines, audit,                       transcripts, status line log
                notifications, usage)
dispatcher session --MCP (stdio)--> longhall-server REST
```

The agent speaks JSON-RPC 2.0 over a unix socket. The server talks to agents through that socket (locally, over `ssh ... agent.mjs connect`, or through a reverse ssh tunnel), serves a REST + WebSocket API and the web panel, and stores state in SQLite (`node:sqlite`). Agents, hooks and the server build to single `.mjs` files without runtime dependencies.

Full contracts (RPC methods, hooks, guards, board, routines, usage periods): [docs/architecture.md](docs/architecture.md).

## Components

| Package | What | Docs |
| --- | --- | --- |
| `agent/` | `longhall-agent` daemon, `longhall` CLI, `longhall-hook` (permission and state hooks, status line) | [agent/README.md](agent/README.md) |
| `server/` | `longhall-server` hub: REST + WebSocket API, board, routines, notifications, usage, machine bootstrap, laptop tunnel | [server/README.md](server/README.md) |
| `web/` | web panel (React + Vite) | [web/README.md](web/README.md) |
| `mcp/` | dispatcher MCP server (stdio) | [mcp/README.md](mcp/README.md) |
| `roles/` | roles in Claude Code plugin format (Builder) | [roles/README.md](roles/README.md) |
| `collector/` | usage collector and report CLI, shared usage library | [collector/README.md](collector/README.md) |
| `hooks/statusline/` | status line that logs rate-limit readings | - |
| `e2e/` | end-to-end tests of the panel (Playwright) | see "Development" |

## Requirements

- Node.js 24 (the one-command installer downloads it when it is missing). npm is needed only for development and for installing from a checkout. The server uses `node:sqlite`; web tests require native TypeScript support.
- tmux on every machine that runs sessions.
- An installed, authenticated coding CLI on each machine that runs sessions: Claude Code (`claude`), Codex or Antigravity CLI. The hub itself can run without a coding CLI.
- Optional: OpenAI Codex (`codex`, the CLI or the one bundled with the ChatGPT / Codex desktop app) logged in, for Codex threads; machines without it report "codex not installed".
- Optional: the Antigravity CLI (`agy`, e.g. `~/.local/bin/agy`) logged in, for Antigravity sessions; machines with only the desktop app report "agy CLI not installed".
- ssh access from the hub to the other machines (or a reverse tunnel from a laptop).
- macOS or Linux. The wizard uses launchd on macOS and systemd on Linux; legacy scripts use tmux on Linux.

## Quick start

On a Mac or a Linux host (Ubuntu under WSL2 on Windows):

```sh
curl -fsSL https://longhall.ai/install.sh | bash
```

It asks one question, **where your hub should live**: on this computer, on a hub you
already have (joined over SSH), or on a server you own (installed there over SSH, then
joined). Everything else has a default; folders, coding tools, MCP and armory are set up
in the panel, which opens in your browser when the installation is done. The script
installs Node.js 24 and tmux if they are missing, downloads a prebuilt release and checks
its SHA-256; nothing is compiled on your machine. The download URLs go live when a release
is published; until then use a checkout. See [installation](docs/installation.md) for
details, flags, update and uninstall. Install and sign in to Claude Code, Codex or
Antigravity separately to run coding sessions.

From a checkout (builds the packages locally, then runs the same wizard):

```sh
./install.sh
```

For a fresh Debian/Ubuntu host (or macOS with Homebrew), unattended:

```sh
./install.sh hub --yes --install-deps --name hub --access ssh
~/.local/share/longhall-managed/bin/longhall doctor
~/.local/share/longhall-managed/bin/longhall login
```

The hub stays on loopback. For a browser on another computer, first run
`ssh -N -L 8740:127.0.0.1:8740 user@hub.example`, then open the one-time login link.
On Linux, non-root installs require `sudo loginctl enable-linger "$USER"` for
services that survive logout and start at boot.

Join another host using existing, verified SSH access to the hub:

```sh
./install.sh join --yes --name laptop --hub user@hub.example \
  --key ~/.ssh/hub_ed25519 --dirs '["~/projects"]' \
  --mcp detected --enroll detected
```

The wizard pairs over SSH, transfers a separate MCP token automatically, creates
a persistent tunnel and registers the agent. It does not require manually copying
service tokens. MCP and enrollment are opt-in; enrollment does not deploy rules.

The default installation lives in `~/.local/share/longhall-managed`, separate from
legacy installations. Add its `bin` to PATH or use the full command path:

```sh
longhall update                    # download and verify the latest release
longhall update --source /path/to/longhall-checkout
longhall doctor
longhall uninstall                 # retain configuration and data
longhall uninstall --purge         # also remove this installation's data
```

See the [installation guide](docs/installation.md) for custom prefixes, supported
dependencies, SSH trust, recovery, manual supervision and access-mode limitations.
The existing [agent installer](agent/README.md) and [server deployment scripts](server/README.md)
remain available for legacy installations. Read the [security model](SECURITY.md)
before connecting machines or granting dispatcher access.

## Configuration

Legacy commands use `~/.config/longhall/` (or `$LONGHALL_CONFIG_DIR`). The wizard sets its own config directory to `<installation root>/config`; nothing user-specific is stored in the repo. The repo ships examples next to the code that reads them:

| File | Used by | Example |
| --- | --- | --- |
| `agent.json` | agent | `agent/agent.example.json` |
| `server.json` | server (hub) | `server/server.example.json` |
| `routines.json` | server, collector (usage attribution of headless routines) | `collector/routines.example.json` |
| `machines.json` | collector report CLI | `collector/machines.example.json` |
| `weights.json` | server, collector (optional overrides of `collector/weights.json`) | - |
| `deploy.env` | `server/deploy.sh` | `server/deploy.example.env` |
| `tunnel.env` | `server/tunnel/*.sh` | `server/tunnel/tunnel.example.env` |
| `install.env` | `agent/install.sh` (launchd label) | see `agent/README.md` |
| `e2e.env` | `e2e/` | `e2e/e2e.example.env` |
| `mcp-token` | dispatcher MCP | created with `server.mjs service-token` |

The full table with all keys and defaults is in [docs/architecture.md](docs/architecture.md#user-configuration-configlonghall).

## Plan limits

Limits are account-wide and computed by each provider, so a reading on any machine already includes usage from all machines; readings only differ in age. Longhall reads them generically (provider, account, a stable `limitId` derived from the provider's labels, window, % used, reset, source) from:

- the Claude Code status line on every machine (every `rate_limits` window),
- Codex rollouts and the Codex app-server account read on every machine (every limit id, each window),
- probes on one machine per provider (default the hub, `server.json` `limits.probeMachine` / `limits.probeMachines`): a hidden `lh-probe-*` tmux session opens Claude Code (haiku) or agy, types only `/usage`, captures and parses the screen and exits - never a prompt. They run every 15 minutes when a limit has no fresh reading, when the usage page is opened and a limit is older than 5 minutes, and before routine decisions; never two at once per provider, at least 2 minutes apart, 45 s timeout.

The server reconciles all readings: per limit and window the highest reading counts (usage only grows within a window), the newest one gives the freshness, a window whose reset passed with no newer reading is unknown. Usage > Plan limits shows a card per provider; routines can put their threshold on any limit. Probes scrape TUIs and may break when the tools change their screens: parsers refuse rather than guess, the last good value is kept and shown with the error. Details: [docs/limits.md](docs/limits.md).

## Armory

An armory is a git repo that holds your (or your team's) AI coding-tool setup managed by Longhall: one canon of shared and per-machine rules, skills and MCP servers for every tool (Claude Code, Codex, Antigravity), plus roles, guard policies, settings fragments and, in a personal armory, your Longhall configuration and private plugins.

- **One canon, every tool**: rules in `rules/common.md` + `rules/nodes/<node>.md` (with `<!-- longhall:only claude -->` blocks for one tool), one skill list per machine (per-skill exclusions in `skills/<name>/longhall.json`), MCP servers in `mcp/<name>.json` with secrets as `${secret:NAME}` from the machine's `~/.config/longhall/secrets.env`. Each tool target is enrolled separately per machine; adding a tool is one adapter module.

- **Inventory** (always on, read-only, no armory needed): panel Armory > Inventory, `longhall inventory`, MCP `armory`.
- **Managed setup**: register an armory (`{node, path}` - read and written through that machine's agent), enroll a machine (explicit opt-in), preview and deploy. Longhall owns only what it wrote (a manifest per machine), backs up every file before writing and never touches unmanaged skills or settings keys.
- **Teams**: a team armory reaches only sessions in mapped directories, through a Claude Code plugin enabled in the project's local settings; invitations produce instructions only (nothing is sent, no permissions are changed).
- **Hidden git layer**: optional auto-commit per armory (off by default, never pushes).

See [docs/armory.md](docs/armory.md).

## Development

Each package has its own npm scripts. Build the collector before testing the agent; the agent bundles its output. From the repository root:

```bash
npm --prefix collector ci
npm --prefix collector run build
(cd agent && npm ci && npm test)  # repeat for server, mcp, collector and web
node --test roles/builder/hooks/guard.test.mjs
```

Test runs remove the temporary directories they create when they exit (`testing/tmpclean.mjs`); set `LONGHALL_KEEP_TMP=1` to keep them for debugging.

End-to-end tests run the real panel in headless Chromium (Playwright). They need a running hub and test machines, configured through env vars (`LONGHALL_URL`, `LONGHALL_E2E_HUB_SSH`, `LONGHALL_E2E_MACHINE`, `LONGHALL_E2E_PROTECTED_SESSIONS`, ...) in `~/.config/longhall/e2e.env` or a file named by `$LONGHALL_E2E_ENV` (template: `e2e/e2e.example.env`, full list in [docs/architecture.md](docs/architecture.md#e2e-tests)):

```bash
cd e2e && npm ci && npm test
```

E2E tests create only their own `longhall-test-*` sessions and never touch sessions listed in `LONGHALL_E2E_PROTECTED_SESSIONS`. Use a cheap model for test sessions.

## Safety model

- Sessions not created by Longhall are read-only by default; every write to them needs an explicit confirmation (`--confirm` in the CLI, a dialog in the panel) and is never allowed for service tokens.
- Longhall never approves a permission request on its own; the hook fails open to the normal Claude Code dialog. Codex approvals wait for an answer in the panel.
- Codex threads not started by Longhall (Codex Desktop, the Codex TUI, `codex exec`) are read-only: one thread is never driven by two processes. Longhall runs its own Codex app-server and never touches Codex Desktop's.
- Nothing is pasted into an open TUI dialog: the agent checks the screen before pasting and right before Enter.
- A dispatcher cannot answer permission requests or dialogs, or write to unmanaged sessions. It can start Claude Code sessions in `auto` mode and Codex threads with `danger-full-access` and approval policy `never`; treat a dispatcher token as privileged. See [SECURITY.md](SECURITY.md).
- Every write action goes to the audit log.
- The armory inventory never writes; armory deploys write only to enrolled machines, only what an armory defines, with a backup first; enrolling is the user's decision in the panel.

## Contributing

Bug reports, reproducible examples and focused pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and follow our [Code of Conduct](CODE_OF_CONDUCT.md). Report suspected vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

Longhall is licensed under the Apache License, Version 2.0 - see [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Phone access

The hub supports revocable device pairing and a private-access PWA for sessions, questions, messages and notifications. See [Phone access: stages 1 and 2](docs/mobile.md) for the API, scopes, installation, isolated tests and the later Capacitor stage.
