# Longhall agent, CLI and hooks

`longhall-agent` is the daemon that runs on every machine (unix socket, JSON-RPC 2.0, one JSON message per line), `longhall` is its CLI, and `longhall-hook` is the Claude Code hook script that forwards session events and permission requests to the agent. Protocol and contracts: [`../docs/architecture.md`](../docs/architecture.md).

Version 0.11.0 (agent protocol 3: adds the Codex tool adapter). Global `~/.claude/settings.json` is never touched: only sessions created by Longhall get the hooks (`--settings ~/.local/share/longhall/hooks.json`).

## Build and test

```bash
cd agent
npm install            # once: typescript, esbuild, @types/node (dev only)
npm run build          # tsc -> build/ (tests), esbuild -> dist/agent.mjs, dist/hook.mjs, dist/hooks*.json
npm test               # build + node:test suite
```

`dist/agent.mjs` and `dist/hook.mjs` are single files without runtime dependencies (`node:*` only). `dist/` also contains `statusline.mjs` (copied from `../hooks/statusline/`) and `collect.mjs` (copied from `../collector/dist/`, needed by `usage.report` - build the collector before the agent).

Sources (`src/`): `agent.mts` (entry: `serve`, `connect`, anything else = CLI), `server.mts` (daemon, all methods), `cli.mts`, `hook.mts`, `transcript.mts` (reading and normalizing jsonl, split only on `\n`), `permissions.mts` (request queue with timeouts), `hookout.mts` (hook output), `recipe.mts` (recipe -> command), `roles.mts` (roles from `rolesDir`, frontmatter, append/agent mode flags), `worktree.mts` (git worktrees), `screen.mts` (TUI screen parser), `proc.mts` (process tree), `tmux.mts`, `state.mts`, `hooksjson.mts`, `paths.mts`, `config.mts`; `armory/` (inventory and managed setup), `codex/` (Codex tool adapter: `bin.mts` binary lookup, `threads.mts` thread inventory, `rollout.mts` rollout normalization and usage, `appserver.mts` app-server JSON-RPC client, `protocol.mts` pinned protocol subset, `adapter.mts`), `antigravity/` (0.14.0, Antigravity CLI sessions: `session.mts` recipes, command, process and conversation detection, `screen.mts` agy TUI screen, `transcript.mts` step log, `summaries.mts` conversation index, `adapter.mts`), `projects.mts` (sub-project markers and directory aliases). `scripts/codex-protocol-check.mjs` (`npm run codex-protocol`) checks the pinned subset against the installed `codex`.

## Install

```bash
./install.sh local                                                    # this machine
./install.sh dev@remote-1 -i ~/.ssh/id_ed25519                        # a remote machine over ssh
./install.sh local --prefix ~/.longhall-x --agent-name x --dirs '["~/longhall-test"]'   # isolated install (testing)
./install.sh uninstall --prefix ~/.longhall-x --agent-name x             # stop and remove the prefix
./install.sh print-label                                              # show the launchd label that would be used
```

The script copies `dist/*` to `~/.local/share/longhall/` (filling in the paths in `hooks*.json`), roles from `../roles` to `~/.local/share/longhall/roles/` (with `COPYFILE_DISABLE=1`, without `._*` files; the directory is swapped as a whole, without a source the current roles stay), the dispatcher MCP from `../mcp/dist/mcp.mjs` to `~/.local/share/longhall/mcp.mjs` (if built), creates the wrapper `~/.local/share/longhall/longhall`, writes `~/.config/longhall/agent.json` if it does not exist, and (re)starts the agent: on Linux in the tmux session `longhall-agent` (a loop that restarts it; `systemd --user` without lingering does not survive logout), on macOS via launchd (`~/Library/LaunchAgents/<label>.plist`, `KeepAlive`). Running it again is safe (idempotent). On macOS tmux is required (`brew install tmux`).

**launchd label.** Default `dev.longhall.agent` (isolated install: `dev.longhall.agent.<name>`). Override it with the environment variable `LONGHALL_LAUNCHD_LABEL` or with a line `LONGHALL_LAUNCHD_LABEL=...` in `${LONGHALL_CONFIG_DIR:-~/.config/longhall}/install.env` (sourced in a subshell if present; the environment wins). An existing install that used another label keeps it by putting that label in `install.env`: the script then boots out and bootstraps the same job instead of adding a second one.

`~/.config/longhall/agent.json` (see [`agent.example.json`](agent.example.json)):

```json
{
  "name": "laptop",
  "directories": ["~/dev/acme-app", "~/dev/webshop"],
  "permissionWaitSec": 86400,
  "preToolUseQueue": []
}
```

Optional: `claudePath`, `tmuxPath`, `hooksSettings`, `rolesDir` (default `~/.local/share/longhall/roles`), `roleMode` (`append` - default, or `agent`; see `../roles/README.md`). `externalRoutines` is no longer supported (external routines were removed in 0.15.4): a leftover key is accepted and ignored with one log line (`config: externalRoutines is no longer supported and is ignored (removed in 0.15.4)`). `limits.agyPath` (0.13.0): the Antigravity CLI for limit probes (default `~/.local/bin/agy`, Homebrew, PATH). Config dir: `$LONGHALL_CONFIG_DIR`, or `<prefix>/config` with `LONGHALL_PREFIX`, else `~/.config/longhall`; `LONGHALL_CONFIG` points at the file directly. State: `~/.local/state/longhall/` (`agent.sock` chmod 600, `recipes/<sessionId>.json`, `sessions-state.json`, `hook-events.jsonl` - full hook payloads, `rate-limits.jsonl`, `agent.log`).

`longhall` is not on the PATH (the install touches nothing outside the Longhall directories). Convenient: `alias longhall=~/.local/share/longhall/longhall`.

## CLI

```
longhall sessions [--all]                      list sessions ("?" after the state = from the Claude Code registry, not from hooks)
longhall show <id> | history <id> [--limit N] [--after L] [--before L]
longhall tail <id> [-n N] [--no-follow]        latest entries and live follow (+ state changes and requests)
longhall capture <id>                          tmux pane capture (read-only)
longhall send <id> "text" [--force] [--no-enter] [--confirm]
longhall interrupt <id> [--confirm]
longhall create --cwd DIR --name NAME [--model haiku] [--effort low] [--mode default] [--role builder] [--role-mode append|agent]
             [--worktree|--no-worktree] [--prompt "first message"] [--rc] [--trust] [--hooks FILE]
longhall roles                                 roles of this machine (model, effort, ROLE.md, worktree, skills)
longhall worktree <id> | worktree-remove <id> [--force]
longhall set <id> [--effort low] [--mode acceptEdits] [--model sonnet] [--confirm]
longhall restart <id> [--model sonnet] [--mode acceptEdits] [--effort low] [--confirm] [--restore-draft]
longhall kill <id> [--keep-worktree]           only sessions created by Longhall; a clean worktree is removed
longhall perms | allow <permId> [--always] [--rule 'Bash(npm test:*)'] [--mode default|acceptEdits|auto] | deny <permId> "reason" | answer <permId> 2
longhall dialog <id>                           TUI dialog (question, options, fingerprint) and the input draft
longhall pick <id> <n> [--confirm]             pick a TUI dialog option (send refuses while a dialog is open: DIALOG_OPEN)
longhall events                                notification stream
longhall mcp list <dir> | mcp add <dir> <name> '<json>' --scope project | mcp remove <dir> <name> --scope project
longhall usage [--days N] | info | dirs
longhall inventory [--json]                    read-only inventory of this machine (CLAUDE.md with imports, skills, MCP, settings, rules)
longhall inventory --all | --node NODE         the same for the hub's nodes (through longhall-server)
longhall armory status | preview NODE [--diff] | deploy NODE... --confirm [--take-over] | drift [NODE]
```

The `armory` commands and `inventory --all/--node` talk to longhall-server: `LONGHALL_URL` (default `http://127.0.0.1:8740`; on a laptop through the tunnel) and a token from `LONGHALL_TOKEN`, `LONGHALL_TOKEN_FILE`, `~/.config/longhall/cli-token` or `~/.config/longhall/mcp-token` (reads need the `read` scope; `deploy` needs `armory`: `server.mjs service-token cli --scopes read,armory`).

`<id>` = sessionId, its prefix (>= 6 chars), tmux session name (`longhall-test-1`) or session name (`test-1`). Every write to an unmanaged session (send, interrupt, set, restart) needs `--confirm`. `bypassPermissions` is always rejected.

Server bridge: `ssh host 'node ~/.local/share/longhall/agent.mjs connect'` - stdin/stdout <-> socket.

## RPC methods (summary)

Full protocol: `../docs/architecture.md`. Errors use JSON-RPC codes plus `STATE` (-32001), `NOT_FOUND` (-32004), `TIMEOUT` (-32008), `NEEDS_CONFIRM` (-32010), `DIALOG_OPEN` (-32011), `INPUT` (-32012).

- Inventory and conversation: `machine.info`, `dirs.list`, `sessions.list|get|history|subscribe|unsubscribe|capture|image|usage`.
- Control: `sessions.send|interrupt|dialog|answerDialog|create|set|restart|kill`, `permissions.list|respond`, `mcp.list|add|remove`.
- Roles and worktrees: `roles.list`, `worktree.status`, `worktree.remove`.
- Usage: `usage.report {days, raw}` (up to 120 days), `limits.latest {n}` (tail of `rate-limits.jsonl`).
- Plan limits (0.13.0, [`../docs/limits.md`](../docs/limits.md)): `limits.readings {days?}` (statusline windows, Codex app-server and rollout readings, last good probe results), `limits.probe {provider}` (`anthropic` = Claude Code `/usage`, `google` = agy `/usage`, `openai` = live Codex account read; hidden `lh-probe-*` tmux sessions, guards: one at a time per provider, 2 minutes apart, 45 s timeout).
- Armory (protocol 2; tool targets 3; one canon for all tools 4, `src/armory/`): `inventory.get` (read-only), `armory.status`, `armory.preview`, `armory.apply` (enrolled tool targets only), `armory.enroll`, `armory.unenroll`, `armory.nodeFiles`, `armory.fs.tree|read|write|remove`, `armory.git`, `armory.mcp.extract` (read-only), `armory.mcp.adopt` (writes the node-local secret store) - see `../docs/armory.md`. Tool adapters: `src/armory/tools/` (Claude Code, Codex, Antigravity). State: `~/.local/state/longhall/armory/` (manifest, backups, team marketplaces, guard scripts). Secrets for `${secret:NAME}`: `~/.config/longhall/secrets.env` (mode 0600; `LONGHALL_SECRETS_FILE` overrides).
- Hooks: `hook.event`, `hook.statusline`. Notifications: `session.state`, `permission.request`, `permission.resolved`, `transcript.entry`.

## Behaviour notes

- **Sessions and state.** The Claude Code session registry `~/.claude/sessions/<pid>.json` is the best inventory source: the current sessionId (also after `/clear`), cwd, `tmux` (`session:@window.%pane`), `status` idle|busy|waiting with `statusUpdatedAt`, name, version. The agent joins it with tmux panes (process tree) and the hook state; the fresher source wins. A pending permission request always means `permission`.
- **`/clear` in a managed session** (0.7.0): Claude Code starts a new conversation with a new sessionId in the same process. The agent moves the recipe to the new sessionId when the same pid changes sessionId between registry reads (`clearedFrom` / `supersededBy`; a tmux pane id is not enough - it is reused after a tmux server restart), so the session stays managed.
- **Roles** (`roles.list`, `sessions.create {recipe.role}`): name, description, model and effort from the `agents/<role>.md` frontmatter (or `longhall.json`), `hasRolePrompt` (ROLE.md), skills, hooks, `worktree` and `reportMarker` (default `## Report`) from `longhall.json`. Directories without `.claude-plugin/plugin.json` and `._*` files are skipped. Missing `model`/`effort`/`permissionMode` in the recipe = the role values (stored in the recipe, so restarts keep them; effort is always passed explicitly because agent frontmatter does not set it for the main thread). `roleMode` from the recipe or `agent.json` (default `append`: `--plugin-dir` + `--append-system-prompt-file ROLE.md`; `agent`: `--plugin-dir` + `--agent <role>:<role>`); a role without ROLE.md -> `agent`.
- **Worktrees** (`worktree.mts`): for a role with `worktree: true` outside plan mode (or `recipe.worktree: true`) the agent runs `git worktree add --detach <repo>/.longhall-worktrees/<order-N|name>` from the repo HEAD, adds `/.longhall-worktrees/` to `<git-common-dir>/info/exclude` and points the recipe `cwd` into the worktree (keeping the subdirectory; `requestedCwd` = the requested directory, `worktreeInfo` = paths and base). A directory outside a git repo: no worktree (a note in `notes`), unless `worktree: true` - then an error. A new directory triggers the trust prompt, so order sessions always use `trust`. `sessions.kill` removes the worktree when it is clean and has no commits outside branches (a branch with commits stays); otherwise it keeps it and returns the reason. `worktree.remove {sessionId, force?}` for ended sessions.
- **First message** (`sessions.create {prompt}`): after a confirmed start (SessionStart) the agent waits 1.5 s, pastes the text (bracketed paste) and presses Enter; confirmation comes from the UserPromptSubmit hook (`promptSent`), after 8 s without it one more Enter (the text is still in the box).
- **TUI dialogs block pasting.** `sessions.send` (and the order brief, and the draft after a restart) captures the pane with `capture-pane -e` before pasting and refuses with `DIALOG_OPEN` (`data.dialog` with question and options) when a dialog is visible - always, also with `force`; a second capture right before Enter. No input box on screen = `INPUT`. Parser (`src/screen.mts`, fixtures from real 2.1.316 captures in `test-fixtures/screens/`): input box = `❯` + NBSP between `────` lines (a dim SGR 2 placeholder such as `Try "..."` or `commit this` is an empty draft), dialog = options `❯ 1. …` / `  2. …` without an input box, or a footer "Esc to cancel" / "Enter to select"; the right edge of the side panel (`│`) is cut off. Kinds: permission, plan, question, trust, menu, settings (0.16.23: Claude Code's `/permissions` - tabs, rows, a text field; answered with navigation keys and typed text, never a digit); the fingerprint (`id`) = hash of the question and option labels.
- **`sessions.dialog` / `sessions.answerDialog`.** The dialog is also in `sessions.list` (`dialog`, `draft`, `expiredRequest` - the last expired Longhall request, kept until Stop, a new prompt, a new request or a decision). An answer = the option number key, only when the fingerprint matches and the option needs no text; then the agent checks that the dialog disappeared.
- **Draft after an interrupt.** Escape restores the interrupted prompt into the input box. The draft is saved (`draft` in the `send` result) and cleared with repeated Ctrl+K / Ctrl+U, capturing after each step (clears a multi-line draft at any cursor position); not Ctrl+C (on an empty box it asks to exit). A failed clear = `INPUT`, nothing is pasted. `sessions.interrupt` sets the hook state to `idle` (Escape gives no Stop hook).
- **Plan approval.** A plain `allow` for ExitPlanMode leaves the TUI plan dialog open. The hook output is `allow` + `updatedInput` (echo of `plan`, `planFilePath`) + `updatedPermissions: [{type: setMode, mode, destination: session}]`; `permissions.respond {mode}` (`default` = manual, `acceptEdits`, `auto`; CLI `allow --mode`).
- **Permission requests.** The dialog appears immediately, in parallel with the PermissionRequest hook; a hook decision closes it. Answering in the terminal does not kill the waiting hook - the agent drops the request at Stop, at a new request of the session or at a new prompt. `allow_always` sends `permission_suggestions` unchanged; when none of them is `addRules` with allow, the agent adds a rule for exactly this call (`destination: "session"`). `--destination` overrides where it is saved, `--rule` adds an explicit rule. AskUserQuestion and ExitPlanMode go through PermissionRequest; answers: allow + `updatedInput.answers` (`{"<question>": "<label>"}`, several choices comma-separated).
- **Live changes without saving defaults.** `/effort <level>` typed in a session saves the model's default effort (`modelSettings.<model>.effortLevel` in `~/.claude/settings.json`), and `/model x` saves the default model. So the agent uses the `/effort` slider (all the way left, then right to the level, checks the ▲ marker, presses `s` = "this session only") and the `/model` menu (navigates to the label, presses `s`); confirmation comes from the transcript (`Set effort level to X (this session only)`, `Set model to ... for this session only`). Models outside the menu: restart with `--model`.
- **Permission modes.** Without `--permission-mode` a session starts in the account default mode (can be `auto`). The classic "default" is called `manual` in the CLI (hooks report `permission_mode: "default"`), so a recipe with `permissionMode: "default"` gives `--permission-mode manual`. Footer texts: "⏸ manual mode on", "⏵⏵ accept edits on", "⏸ plan mode on", "⏵⏵ auto mode on".
- **Transcripts** contain `api-request` lines with `params.model` and `params.output_config.effort` for every request (`querySource: repl_main_thread` = main thread) - a reliable source of model and effort. `model` in the list = model of the last API request, `configuredModel` = from the recipe / flags. `sessions.history` skips technical entries (`custom-title`, `agent-name`, `mode`, `last-prompt`, `permission-mode`, `frame-link`, `artifact-*`, `cost-state` ...) by default, `includeNoise: 'tech'` includes them; `system/compact_boundary` carries `compact: {trigger, preTokens, postTokens}`. `sessions.usage {sinceMs}` adds `window` (usage since e.g. the limit week reset, from message times).
- **Trust prompt.** "No, exit" is highlighted by default - Enter closes Claude. `create --trust` moves the cursor to "Yes" and checks before Enter.
- **Locale on macOS.** An agent started by launchd has no `LANG`, and tmux without UTF-8 turns tabs and non-ASCII chars into `_`. The agent forces `LANG=en_US.UTF-8` for tmux, the plist sets it too.
- **Isolated install** (`LONGHALL_PREFIX`, `paths.mts`): files in `<prefix>/share`, config `<prefix>/config/agent.json`, state and socket in `<prefix>/state`. `install.sh local --prefix <dir>` (guard: a separate directory inside `$HOME`, never `$HOME`, `~/.local/share/longhall`, `~/.config/longhall`, `~/.claude`, `~/.ssh` or a path outside `$HOME`) starts the agent in tmux `longhall-agent-<name>` (macOS: launchd `<label>.<name>`) and writes `LONGHALL_PREFIX=...` into the `hooks.json` commands (placeholder `__LONGHALL_ENV__`) and the `longhall` wrapper. `--agent-name` and `--dirs` set the name and directories in an existing `agent.json` too (bootstrap from the panel). `dist/install.sh` is part of the agent package (the server uses it for bootstrap).

## Manual Remote Control test

Needs a phone: does a hook answer close the request in the Claude app?

1. On a machine with the agent: `~/.local/share/longhall/longhall create --cwd ~/longhall-test --name test-rc --model haiku --effort low --rc`
2. In the Claude app open the "test-rc" session and write: "Run `curl -sI https://example.com/rc` with the Bash tool".
3. The request appears in the app. Do not touch it. On the machine: `longhall perms`, then `longhall allow <id>`.
4. Check that the request disappears from the app and the command ran (result in the app and in `longhall tail test-rc`).
5. Repeat with `longhall deny <id> "test"` (the app should show the denial).
6. Repeat without answering on the machine and answer in the app: the request should work normally, and `longhall perms` clears at the latest at the end of the turn.
7. Cleanup: `longhall kill test-rc`.

## Known limitations

- Unmanaged sessions (started outside Longhall, e.g. in Terminal.app) have no Longhall hooks: state only from the Claude Code registry, Longhall does not see their permission requests. Sessions outside tmux are read-only.
- Detecting the mode (TUI footer), the `/model` menu, dialogs and the input draft relies on screen text (English UI, layout of 2.1.310/2.1.316) - a new Claude Code layout needs parser updates (`detectModeFromScreen`, `parseModelMenu` in `server.mts`, `parseInput` / `parseDialog` in `screen.mts`; fixtures in `test-fixtures/screens/`). When the parser finds no input box, `send` refuses (`INPUT`) instead of typing into an unknown screen. Between the capture and the paste there is a window of about 100 ms (the second capture before Enter narrows it).
- Expired requests (`expiredRequest`) live in agent memory - an agent restart loses them (the TUI dialog is still visible as `dialog`).
- A request answered in the terminal stays in `longhall perms` until the end of the turn, a new request or the timeout. Answering such a stale request is ignored by Claude Code.
- An agent restart loses pending requests (hooks exit without a decision = the normal dialog). The hook state is persistent.
- Elicitation (MCP) is implemented per the documentation (`accept` + `content` / `decline`) but untested.
- Restarting an unmanaged session (`--confirm`) is implemented (new window with a shell, then stopping the old process) but deliberately not exercised on long-running sessions.
- Ended sessions with a recipe stay visible in `longhall sessions` for 24 h (`--all` - all of them).
- A Bash redirect write (`>`, `>>`) in manual mode always asks; allow_always does not change that.

## Codex (0.11.0)

The agent lists Codex threads next to Claude Code sessions when the server asks for them (`sessions.list {tools: ["claude", "codex"]}`), serves their conversations from the rollouts in `~/.codex/sessions`, and controls the threads it starts through its own `codex app-server` (see "Codex adapter" in [`../docs/architecture.md`](../docs/architecture.md)). Optional `agent.json` key:

```json
"codex": { "enabled": true, "path": null, "home": null, "appServer": "dedicated", "listHours": 24, "idleStopMin": 10 }
```

- `path` - the codex binary when it is not on `PATH` or in a known location (desktop app bundles, `~/.local/bin`, Homebrew); `home` - the Codex home (default `$CODEX_HOME` or `~/.codex`).
- `appServer` - `dedicated` (default: the agent starts and owns its app-server, idle stop after `idleStopMin`), `proxy` (`codex app-server proxy` to a shared app-server daemon), or `persistent` (Longhall's independent runtime, described below).
- `listHours` - threads modified within this window are listed (30 days with `all`).
- `enabled: false` - switch the adapter off.

Threads not started by Longhall (Codex Desktop, the TUI, `codex exec`) are read-only. Codex approvals arrive in the permission queue (`permissions.list`, event `CodexApproval`) and are answered only through `permissions.respond`.

### Independent Codex runtime

Opt in with `codex.appServer: "persistent"`. A detached Longhall runtime owns the Codex stdio process and its loaded threads. The agent connects over a private `state/codex/runtime.sock` (0600). Closing or restarting the agent or Longhall.app disconnects that client; active turns and pending Codex approvals stay in the runtime. The agent reconnects automatically at startup and after a lost connection (backoff from 250 ms to 30 s), and restores the latest thread state, the threads loaded in the runtime and unanswered approvals with the same card IDs. A card that is still open stays in place across a reconnect; snapshot frames are not written to the thread logs again. It does not resume, resend a message or manufacture an answer. `idleStopMin` does not apply in this mode. `codex.status.appServer` reports the runtime PID, provider PID and generation; `machine.info` advertises `codex-independent-runtime` for the Mac restart check.

This is an agent-lifetime guarantee, not survival of an OS reboot, runtime/provider crash or logout that terminates the user processes. Only one agent connection is accepted; a new agent retries until the previous one has let go. The runtime writes `runtime.sock.pid` and logs to `runtime.sock.log`. When the socket is missing or refuses connections, the agent checks that PID: a live process running `codex-runtime` is never replaced (the agent reports it and leaves it running); a socket left by a runtime that is gone (crash, kill, reboot) is removed and a new runtime is started under an exclusive spawn lock. Stop the runtime only explicitly: `kill -TERM $(jq .pid ~/.local/state/longhall/codex/runtime.sock.pid)` (this interrupts its turns). A provider crash invalidates its old approvals and loaded state. A lost command response remains uncertain and is never automatically replayed.

Changing from `dedicated` to `persistent` requires a planned first switch: existing dedicated turns cannot be transferred while running. Threads already owned by Codex Desktop remain with that writer until Desktop releases them; this mode does not seize them or disable Codex's exclusive-write protection. Once Longhall has loaded a thread in its runtime, restarting the agent does not release that ownership. Updating the runtime itself is a separate interruption-sensitive operation; an ordinary agent restart keeps the existing runtime running.

### Antigravity sessions (0.14.0)

The agent lists agy TUI processes in tmux panes, Longhall's own agy sessions and recent conversations of the agy index (`sessions.list {tools: ["antigravity"]}`), serves conversations from `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`, and starts and drives agy sessions in `longhall-*` tmux sessions (see "Antigravity adapter" in [`../docs/architecture.md`](../docs/architecture.md)). The binary comes from `limits.agyPath` (default `~/.local/bin/agy`, Homebrew, PATH). Optional `agent.json` key:

```json
"antigravity": { "enabled": true, "home": null, "listHours": 24 }
```

Display aliases per directory (stripped from the start of session names in the panel tree; the basename always counts):

```json
"dirAliases": { "exampleapp": ["EA", "ExampleApp"] }
```
