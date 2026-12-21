# Longhall MCP (dispatcher)

An MCP server (stdio) through which a dispatcher session - a Claude Code session that coordinates work for the user - drives Longhall: it creates orders on the board and Claude Code sessions on the machines, and tracks their state, history and usage. It talks only to the `longhall-server` HTTP API (on the hub, `127.0.0.1:8740`) with a `lhs_...` service token with the `read`, `sessions` and `orders` scopes. Operations in the `admin` scope (permission decisions, project MCP config, raw RPC, reconnecting machines) are rejected by the server for service tokens with 403 - they stay with the user in the panel.

The package builds into a single file `dist/mcp.mjs` (MCP SDK and zod inside) that runs with plain `node` (22+) without `node_modules`. On the machines it lives at `~/.local/share/longhall/mcp.mjs`.

## Tools

Every tool has an `action` parameter (enum) and optional parameters; missing required fields for an action give a readable error. Result: a short summary in English and compact JSON (up to about 20k chars). Error: `isError` with the server's code and message (`Longhall error [CODE] (HTTP n): ...`) or a local refusal (`Refused [CODE]: ...`).

| Tool | Actions | API |
| --- | --- | --- |
| `sessions` | `list {machine?, all?}` | `GET /api/tree` (flattened: machine, directory, session, state, managed, model, effort, mode, pending permission requests, role, order, last activity; ended sessions only with `all`) |
| | `get {machine, sessionId}` | `GET /api/machines/:m/sessions/:sid` |
| | `history {machine, sessionId, limit? (20, max 100), beforeLine?}` | `GET .../history` - compact text `#line type: content`, tools as `[tool Name: input]`, results truncated to about 300 chars, no thinking |
| | `create {machine, cwd, name, role?, model?, effort?, permissionMode?, worktree?, prompt?, remoteControl?}` | `POST /api/machines/:m/sessions` (`trust: true`) |
| | `send {machine, sessionId, text, force?}` | `GET` the session (managed and not adopted only), then `POST .../send`; `DIALOG_OPEN` = a TUI dialog is waiting in the terminal (the user answers it); the result has `draft` (draft from the input box saved and cleared) |
| | `set {machine, sessionId, effort?, permissionMode? (default / acceptEdits / plan), model?}` | `GET` the session (managed only), then `POST .../set` |
| | `restart {machine, sessionId, model?, effort?, permissionMode?, confirm}` | `GET` the session (managed only), then `POST .../restart {changes, confirm: true}` |
| | `kill {machine, sessionId}` | `GET` the session, then `POST .../kill` |
| `orders` | `list {status?, all?}`, `get {id}` | `GET /api/orders`, `GET /api/orders/:id` (brief, status, events, result, usage, links `#/o/<id>` and `#/s/<machine>/<session>`) |
| | `create {title, brief, machine, cwd, role?, model?, effort?, permissionMode?, worktree?, taskUrl?, links?, test?, start?}` | `POST /api/orders` |
| | `start {id}`, `restart {id}` | `POST /api/orders/:id/start`, `.../restart` |
| | `update {id, title?, brief?, role?, machine?, cwd?, model?, effort?, permissionMode?, worktree?, taskUrl?, links?, result?}` | `POST /api/orders/:id/update` |
| | `move {id, status, note?}` | `POST /api/orders/:id/move` |
| | `cancel {id, killSession?, note?}`, `close {id, killSession?, note?}` | `POST /api/orders/:id/cancel`, `.../close` |
| `roles` | `list {machine?}` | `GET /api/roles` (name, description, model, effort, worktree, role prompt, skills) |
| `usage` | `week {days? 1-30, default 7}` | `GET /api/usage` - summary: first the **current limit week** (since the reset: % from the Claude Code status line and the LU estimate), then the **rolling N-day window** (can exceed 100% because it includes the previous week), machines, top 10 sessions, routines, calibration |
| | `session {machine, sessionId}`, `order {id}` | `GET .../sessions/:sid/usage` (% of week = this session in the current limit week, separately lifetime since the session started), `GET /api/orders/:id/usage` (lifetime) |
| `permissions` | `list` (the only action) | `GET /api/permissions` |
| `routines` | `list` | `GET /api/routines`: Longhall routines (schedule, next / last run, result, policies, 7-day usage); the `external` option was removed in 0.15.4 together with external routines |
| | `get {id}` (number or name) | `GET /api/routines/:id` - template, policies, recent runs, orders |
| | `run_now {id}`, `enable {id}`, `disable {id}` | `POST /api/routines/:id/run` (the same policies as cron), `/enable`, `/disable` (`orders` scope) |
| | `create {name, cron, machine, cwd, promptArmory, promptContent? \| promptPath?, ...}`, `update {id, ...only changed fields, confirm?}`, `delete {id, confirm}`, `preview {id?, ...}` (0.16.26) | `POST /api/routines`, `/api/routines/:id/update`, `/api/routines/:id/delete` (`orders` scope, only after the user turned on "Dispatcher: manage routines" in the panel); `preview` = the same call with `dryRun`. Fields: `kind` (session default / order), `tz`, `model`, `effort`, `permissionMode` (default / acceptEdits / plan / auto), `allowedTools`, `disallowedTools`, `env`, `pre`, `post`, `postAlways`, `stepTimeoutMin`, `deliver` (0.29.0: `{machine, sessionId, file?, kind?}` - the post step's message file to a session; waits for approval), `maxRuntimeMin`, `maxConcurrent`, `skipIfRunning`, `limitThresholdPct`, `limitId`, `maxAgeHours`, `closeSession`, `enabled`; order routines `title`, `brief`, `role`, `worktree`. No skip-permissions in the schema |
| `armory` | `inventory {node?, section?, refresh?}`, `differences {refresh?}` | `GET /api/inventory`, `GET /api/inventory/diff` - read-only node inventory (CLAUDE.md with imports, skills by scope, MCP, settings, permission rules; secrets redacted) and differences between nodes |
| | `status`, `drift {node?}` | `GET /api/armory` + `GET /api/armory/drift` - armories, nodes (armory support, enrolled), drift |
| | `layer_read {armory, path}`, `layer_write {armory, path, content}` | `GET` / `POST /api/armory/armories/:name/file` (write needs the `armory` scope; changes the armory only) |
| | `preview {node}` | `GET /api/armory/nodes/:node/preview` - what a deploy would change (read-only) |
| | `deploy {nodes, confirm: true}` | `POST /api/armory/deploy` (`armory` scope; `confirm` required - refused locally without it; only enrolled nodes are written) |
| | `mcp {node?}` | `GET /api/armory/mcp` - read-only (0.12.0): canon MCP servers, per node and tool what a deploy would add, change or take over, servers not in the canon; adopting and taking over stay in the panel |

Order statuses: `new`, `in_progress`, `waiting`, `review`, `done`, `cancelled`. LU = weighted limit units (see the collector).

## Safety rules

- **Armory deploys only with consent.** `armory deploy` refuses locally without `confirm: true`, needs the `armory` scope (the default dispatcher token has none) and writes only to enrolled nodes; enrolling a node and accepting drift stay with the user in the panel.
- **Permissions are read-only.** `permissions` has only `list`; there is no answer action in the schema. The user answers permission requests in the panel at http://localhost:8740 ("Waiting for you").
- **The user's sessions are out of reach.** The server enforces the boundary, not just the description: a service token does not write to an unmanaged or adopted session (`send`, `set`, `restart`, `interrupt`, `kill`) - 403 even with `confirm: true`. The MCP checks this first and refuses locally (`NOT_MANAGED`) without sending anything; the dispatcher should tell the user what needs to be done.
- **Modes and flags.** Sessions and orders only in `default` (manual), `acceptEdits` and `plan` modes - the schema has no `auto`, `dontAsk` or `bypassPermissions`, and the server rejects them for service tokens (403). A recipe without a mode gets `default`. A service token cannot pass flags that change permissions and tools (`--allowedTools`, `--permission-mode`, `--settings`, `--mcp-config`, `--dangerously-*` etc.) (403).
- **TUI dialogs.** When a TUI dialog is waiting in the session (a permission after the request expired, a plan, a question), `send` gets `DIALOG_OPEN` - only the user answers dialogs (`sessions.answerDialog` is forbidden for service tokens). `list`/`get` show the dialog (`dialog`) and the draft in the input box (`draft`).
- **restart always with confirm.** Without `confirm: true` the MCP refuses locally and sends nothing; restart applies only to managed sessions.
- **kill only Longhall sessions.** The MCP first fetches the session and refuses locally when `managed` is false or the recipe has `adopted: true` (a session adopted by a restart from the user's terminal).
- **Closing an order is the user's decision.** `orders close` (and `move` to `done`) only when the user explicitly asks.
- `bypassPermissions` does not exist in the schema (the server rejects it anyway).
- **Routines**: the dispatcher can list, run now, enable and disable Longhall routines. Creating, editing and deleting (0.16.26) only after the user turned on "Dispatcher: manage routines" in Settings (off by default, only the user changes it, audited); the server enforces the rest: never skip-permissions, and a routine that skips permissions is the user's (no update or delete by the dispatcher); modes default / acceptEdits / plan / auto only; a routine the user created changes only with `confirm=true`, and delete always needs it; pre / post steps, new allow rules and new or changed environment values wait for the user's approval in the panel (every run is skipped as "awaiting your approval" until then, the user is notified); environment values are write-only and secrets never go through the MCP; every change is audited with a diff (environment names only). The test limit override stays an admin route. Crontab and other schedulers of the machines are not part of Longhall.
- The board lives in Longhall; an order can link the external task it came from (`taskUrl`).

## Configuration (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `LONGHALL_URL` | `http://127.0.0.1:8740` | longhall-server address; the server accepts only Host `localhost:8740` / `127.0.0.1:8740`; on other machines via the SSH tunnel: `http://localhost:8740` |
| `LONGHALL_TOKEN` | - | service token directly (takes precedence over the file) |
| `LONGHALL_TOKEN_FILE` | `~/.config/longhall/mcp-token` | file with the `lhs_...` token (trimmed); read on every request, so it can be created without restarting the MCP |
| `LONGHALL_TIMEOUT_MS` | `600000` | request timeout (session create up to 3 min, restart up to 7 min, usage report up to 5.5 min) |

No token: every tool returns a `NO_TOKEN` error with instructions on how to create one.

## Build and tests

```
cd mcp
npm install
npm run build   # tsc -> build/ (tests) + esbuild -> dist/mcp.mjs (single file, chmod 755)
npm test        # build + node --test (30 tests): fake longhall-server (test/fake-server.mts), tool tests and end to end over stdio
```

## Install and register

1. **Token** (on the hub, where longhall-server runs):

   ```
   node ~/.local/share/longhall/server/server.mjs service-token dispatcher > ~/.config/longhall/mcp-token && chmod 600 ~/.config/longhall/mcp-token
   ```

   On other machines copy the same file to `~/.config/longhall/mcp-token` (chmod 600). They reach the server through the tunnel at http://localhost:8740, so set `LONGHALL_URL=http://localhost:8740` there.

2. **MCP file**: `agent/install.sh` copies `mcp/dist/mcp.mjs` to `~/.local/share/longhall/mcp.mjs` (when it is built - run `npm run build` in `mcp/` first).

3. **Register for the dispatcher's project directory**, locally on the machine (stored in `~/.claude.json`, nothing goes into the project repo). Order per `claude mcp add --help`: options and the server name, then `-e KEY=value` (a multi-value option, which is why the name must come before it), then `--` and the command:

   ```
   # on the hub
   cd <dispatcher project dir> && claude mcp add --scope local longhall -e LONGHALL_URL=http://127.0.0.1:8740 -e LONGHALL_TOKEN_FILE=$HOME/.config/longhall/mcp-token -- node $HOME/.local/share/longhall/mcp.mjs

   # on another machine (through the tunnel)
   cd <dispatcher project dir> && claude mcp add --scope local longhall -e LONGHALL_URL=http://localhost:8740 -e LONGHALL_TOKEN_FILE=$HOME/.config/longhall/mcp-token -- node $HOME/.local/share/longhall/mcp.mjs
   ```

   Check: `claude mcp get longhall` in that directory. It works only in NEW sessions - running sessions are not restarted.

4. **Alternative for a test session**: `claude --mcp-config <file.json>` with the file:

   ```json
   {"mcpServers":{"longhall":{"command":"node","args":["/home/dev/.local/share/longhall/mcp.mjs"],"env":{"LONGHALL_URL":"http://127.0.0.1:8740","LONGHALL_TOKEN_FILE":"/home/dev/.config/longhall/mcp-token"}}}}
   ```

   (on another machine use its home path and `LONGHALL_URL` `http://localhost:8740`).

## Files

- `src/client.mts` - HTTP client (`request(method, path, body?)`, errors `LonghallApiError {status, code, message}`), config from env, token.
- `src/tools.mts` - tool definitions (descriptions, zod schemas, server instructions) and `handleTool(name, args, client)`.
- `src/mcp.mts` - entry point: `McpServer` (`longhall` 0.11.0) on stdio.
- `test/fake-server.mts` - fake longhall-server; `test/tools.test.mts`, `test/e2e.test.mts`.

## Codex (0.11.0)

- `sessions`: `list` shows Codex threads (`tool: "codex"`, `writable`, owner, sandbox, approval policy; `tool` filters), `create` with `tool: "codex"` starts a Codex thread (`cwd`, optional `name`, `model`, `effort`, `sandbox` read-only / workspace-write, `approvalPolicy` untrusted / on-request, `prompt`). Threads not started by Longhall are read-only; their approvals are answered by the user in the panel.
- `sessions` (0.14.0): `tool: "antigravity"` lists agy sessions (`conversationId`, `writable`) and `create` starts one (`cwd`, optional `name`, `model` from `agy models`, `effort`, `agyMode` default / accept-edits / plan, `prompt`); agy asks before tool calls in its terminal and the user answers there. `usage session` of an agy session reports its tokens.
- `usage`: `codex` - the Codex weekly limit meter (separate ChatGPT plan limit: % used, reset, plan, `source` live / rollout with `asOf` and `stale`) and the top Codex threads by tokens; `session` of a Codex thread reports tokens only.
- `armory`: `inventory` with `section: "codex"` (AGENTS.md, Codex skills, redacted `config.toml`), `preview` includes the Codex target (`tool` per change), layer paths `rules/tools/codex.md` and `rules/nodes/<node>/<tool>.md`.
