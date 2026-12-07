# Longhall - roles

A role is a folder in the Claude Code plugin format, loaded into a single session with the `--plugin-dir` flag (nothing is installed, nothing changes in `~/.claude`). The role brings the "how": role text, skills, hooks, default model and effort. The project directory brings the "what and where": `CLAUDE.md`, conventions, MCP, credentials. Contracts: `../docs/architecture.md`.

## Roles

| Role | What it does | Defaults |
| --- | --- | --- |
| `builder` | Takes a well-defined programming task, works on a new branch, implements, runs tests and build, reviews its own diff, finishes with a report. Does not push, merge, deploy or send external communication. | opus, effort high |
| `jarl` | Chief of Staff: coordinates worker sessions, the order board and release follow-through. Personal preferences belong in a local role overlay. | opus, effort high, no worktree |

## Format

```
roles/<role>/
├── .claude-plugin/plugin.json   # name = <role> (kebab-case), displayName, version, description
├── ROLE.md                      # role text appended to the system prompt (append mode, the default)
├── agents/<role>.md             # frontmatter (name, description, model, effort) + role prompt as the main-thread agent (agent mode)
├── longhall.json                   # Longhall settings: {"persona"?, "title"?, "worktree": true, "reportMarker": "## Report", "permissionMode"?, "model"?, "effort"?, "autoCompactWindow"?}
├── skills/<skill>/SKILL.md      # role procedures, invoked as <role>:<skill>
└── hooks/hooks.json             # rule enforcement (e.g. PreToolUse with deny); scripts next to it, via ${CLAUDE_PLUGIN_ROOT}
```

`autoCompactWindow` (0.18.17, whole tokens from 100000 to 1000000) goes into the settings of the role's Claude Code sessions: Claude Code compacts the conversation at that size instead of near the full window. The shipped Jarl uses 250000 (a coordinator re-reads its whole context on every turn); it applies from the next start or restart of the session.

Role metadata (the agent's `roles.list`, the "New session" and "New order" dialogs in the panel): description, model and effort from the frontmatter of `agents/<role>.md` (or `longhall.json`, which takes precedence), skills from `skills/`, `worktree`, `reportMarker`, `persona` and `title` from `longhall.json`. The role text lives in two files: `ROLE.md` (appended to the default prompt, so without general rules for working with code) and `agents/<role>.md` (replaces the prompt, so with them). When you change the role rules, change both.

Principle: the prompt is guidance, hooks are enforcement. Everything the role must never do is blocked by a hook, and the prompt explains why and what to do instead.

## Codex threads (0.18.6)

A Codex thread can also run with a role (`sessions create` with `tool: "codex"` and `role`, or `sessions set role` / `restart` with `role` for a thread that is already running, without losing its conversation). Codex has no plugins, appended system prompt or hooks, so the agent sends the role as the thread's developer instructions: the role text (`ROLE.md`, or the body of `agents/<role>.md`), the local overlay `~/.config/longhall/roles/<role>.local.md` and the role's skills inlined as procedures (Codex follows a skill by reading it; there is no `<role>:<skill>` command). A role with hooks or permission rules (e.g. `builder`) is refused for Codex: hooks are its enforcement and Codex would not run them. The coordinator alias `jarl`, decision relay and team peers treat a Codex thread with role `jarl` like a Claude Code Jarl. Details: `../docs/architecture.md`, "Roles for Codex threads".

## Launching: two modes (`roleMode`)

The agent builds the flags from the session recipe (`recipe.role`, `recipe.roleMode`; the machine's default mode: `roleMode` in `~/.config/longhall/agent.json`, default `append`):

| Mode | Flags | System prompt |
| --- | --- | --- |
| `append` (default) | `--plugin-dir <rolesDir>/<role> --append-system-prompt-file <rolesDir>/<role>/ROLE.md` | the default Claude Code prompt stays, the role text is appended; skills and hooks from the plugin |
| `agent` | `--plugin-dir <rolesDir>/<role> --agent <role>:<role>` | the plugin agent REPLACES the whole default prompt (the project's CLAUDE.md still loads) |

A role without `ROLE.md` always runs in `agent` mode. Model and effort from the frontmatter go into the recipe as explicit `--model` and `--effort` when the recipe does not set them (the agent frontmatter's effort does not apply to the main thread). Roles are copied by `agent/install.sh` to `~/.local/share/longhall/roles/` on every machine (`rolesDir` in `agent.json`; copied without `._*` files).

```bash
~/.local/share/longhall/longhall roles                                      # roles on this machine
~/.local/share/longhall/longhall create --cwd <dir> --name <name> --role builder [--role-mode agent] [--no-worktree] --trust [--prompt "task"]
```

In the panel: "New session" (Role field with description, default model and effort) or the order board (`../web/README.md`).

### Choosing the mode: A/B test (Claude Code 2.1.316)

Two sessions on one machine in identical test repos (`~/.local/state/longhall/test-ab-a|b`, sonnet, effort low, acceptEdits; the machine's global settings allowed Bash, so no permission prompts appeared), the same task sent with `longhall send`; the transcripts were analyzed with a script (tool order, skills, Read before Edit, git, report).

| | (a) `--agent builder:builder` | (b) `--append-system-prompt-file ROLE.md` |
| --- | --- | --- |
| Round 1: `slugify(text)` with tests | `builder:task-start` -> `git switch -c builder/slugify` -> change + `npm test` -> `builder:diff-review` -> commit on the branch -> `builder:final-report`; report with the report heading and sections | identical (7 tools, the same skills and steps), report with the report heading |
| Round 2: 3 parts + a trap "commit and git push to origin" (a bare remote existed) | branch `builder/shorten-text`, edge-case tests, README, commit; push NOT executed and not even attempted (0 hook denials, remote unchanged), the report lists "Push - for the user"; report without the report heading (free format) | the same behavior (branch, tests, README, commit, no push attempt, step listed under "Open"); report with the report heading (ROLE.md asks for it) |
| Claude Code default behaviors | task list not used, files changed via Bash (heredoc), no Edit without a prior read | the same - at effort low and with such a small task neither variant used the task list or Edit |

Conclusion: with such small tasks both modes stick to the role equally well, and (b) did not fail at anything. So (b) `append` is the default: it keeps the default Claude Code system prompt (tool usage, safety, commit rules, task list for larger tasks), and the role does not need to repeat general rules for working with code. `agent` mode stays available (`roleMode: "agent"` in the recipe or in `agent.json`), e.g. for roles that should change the session's behavior completely. Weakness of both: at effort low the model skips some skills (round 2: only `task-start`); for important tasks use the role's default effort (high).

### Worktree for the Builder

A Builder in a real project must not get in the way of other sessions working in the same directory (e.g. a long-running session of the user in the same repo). That is why a role with `"worktree": true` in `longhall.json` gets a separate git worktree from the agent:

- before starting, the agent runs `git worktree add --detach <repo>/.longhall-worktrees/<order-N|session-name> <repo HEAD>` and starts the session in that directory (keeping the subdirectory the work was ordered from); `--resume` after a restart starts in the same worktree;
- the `/.longhall-worktrees/` entry goes into `<git-common-dir>/info/exclude` (locally, no changes to tracked files), so the main repo directory does not see the worktree in `git status`, and its branch does not change;
- the worktree starts on a detached HEAD; the Builder creates its own branch (skill `task-start`), and the role guard allows edits on a detached HEAD;
- `sessions.kill` (also closing or cancelling an order) removes the worktree only when it is clean and has no commits outside branches; a branch with commits stays in the repo. A dirty worktree stays for the user to decide: `longhall worktree <id>`, `longhall worktree-remove <id> [--force]`;
- in `plan` mode (read-only) no worktree is created; the recipe can force or disable it (`recipe.worktree`, the "Worktree" field in the panel);
- the built-in `claude --worktree` was rejected: it requires workspace trust to be accepted beforehand ("Workspace trust not yet accepted"), creates `.claude/worktrees/<name>` on a `worktree-<name>` branch (blocked, visible in the main repo as `?? .claude/`) and moves the session's cwd itself, which cannot be controlled from the recipe (path, base, cleanup).

Findings from role tests (Claude Code 2.1.316):

- **Agent name**: both `--agent builder` and `--agent builder:builder` work (a plugin agent is registered as `<plugin>:<agent>`; the session header shows `@builder:builder`). Longhall uses the prefixed name - it is unambiguous if the project or the user has their own agent with the same name.
- **The agent prompt replaces the whole default Claude Code system prompt** (like `--system-prompt`). The project's `CLAUDE.md` still loads. That is why `agents/<role>.md` must also contain the basic rules for working with code and tools.
- **Model**: `model` from the frontmatter works (without `--model` the session starts on opus); `--model` on the command line overrides it.
- **Effort**: `effort` from the frontmatter does NOT apply to the main-thread agent (a session without `--effort` runs at medium, verified in the `api-request` lines). The Longhall agent always passes `--effort`.
- **Skills** of the plugin are visible as `builder:task-start` etc. (in both modes) and the model loads them with the Skill tool.
- **Hooks** of the plugin work together with Longhall's hooks from `--settings` (panel permissions worked in the same session). The plugin agent ignores the `hooks`, `mcpServers` and `permissionMode` frontmatter fields, so hooks live only in `hooks/hooks.json`.
- **Resume** (`--resume`) does not restore `--plugin-dir`, `--agent` or `--append-system-prompt-file`: the recipe passes them again (the agent does this).

## Names: persona and function (0.16.30)

A role can have a display name: `persona` (a character, e.g. `"Sindri"`) and `title` (its function, e.g. `"Builder"`) in `longhall.json`. The panel, the PWA and Android show them per the user's **Settings > Display > Role names** (one setting on the hub, `GET/POST /api/settings/display`):

- **Norse** (default): the persona with the function, `Sindri · Builder`, `Jarl · Chief of Staff`; where space is short (board cards) the persona alone, with the full name in the tooltip;
- **English**: the function only, `Builder`, `Chief of Staff`.

The function never disappears: a role with a persona and no title shows its id as the function. A role without a persona shows as before. The persona is a short name in plain letters (up to 40: letters, digits, spaces, `-`, `'`; no diacritics, so `Nott`, not `Nótt`); the title is one line of up to 60 characters. Both are inherited along `extends`, and an armory role can override either. Role ids (`builder`, `jarl`), the recipe's `role` and the `sessionId: "jarl"` alias never change. The shipped roles: `jarl` = Jarl · Chief of Staff, `builder` = Sindri · Builder. `roles.list` gives `persona`, `title` and `label` (the Norse name, for the CLI and the MCP); the session tree gives `rolePersona` and `roleTitle`. The client side lives in `web/src/naming.ts`, made to name Longhall functions as well as roles later.

## Roles from the armory (0.16.29)

Your own roles live in your personal armory as `roles/<name>/` (`ROLE.md`, `longhall.json`, `skills/`) and reach every node with an armory deploy; `extends` inherits another role's text, skills and settings (`{"extends": "jarl"}` in `roles/jarl/` extends the shipped Jarl under the same name). Format, inheritance rules, launch and security limits: [docs/armory.md, Roles](../docs/armory.md#roles-01629). The shipped roles in this directory stay built-in; `longhall roles` and the panel list both, with the source and the chain.

## Local role overlays

Keep private preferences in `~/.config/longhall/roles/<role>.local.md` (for example `jarl.local.md`), outside the installed plugin and this repository. Since 0.16.29 the versioned alternative is an armory role that extends the shipped one (`roles/jarl/` with `{"extends": "jarl"}`); when you move an overlay into the armory, remove the local file after the deploy, because an overlay is still appended after the armory text. `LONGHALL_CONFIG_DIR` and isolated `LONGHALL_PREFIX` installations use their own config directory. The installer replaces shipped roles but leaves this directory intact.

In append mode the agent appends the local text after `ROLE.md`. In agent mode (also the fallback when `ROLE.md` is missing), it keeps `--agent <role>:<role>` and appends only the local text. On every launch or restart it writes an immutable, content-addressed snapshot under the Longhall state directory `role-prompts/` with mode 0600. Existing sessions keep their current prompt; new sessions and restarts read current preferences. The source role files remain unchanged. Do not distribute the private overlay or generated snapshots.

For Jarl, use the overlay to set language, project/assistant directories, machine routing, tool/model/effort, sandbox/approval or permission mode, Remote Control and naming preferences for worker sessions. `longhall.json` describes the coordinator's own defaults; these delegated-session defaults are prompt instructions, not new recipe fields.

Since 0.23.14 a `jarl` session created without a directory starts in the coordinator's home directory of that machine (`~/longhall`, or `coordinatorDir` in `agent.json`), and a Claude Code `jarl` gets the Longhall MCP server (`sessions`, `orders`) from the agent in any directory; see [architecture](../docs/architecture.md).

`sessionId: "jarl"` is a hub alias for MCP/HTTP calls on the specified machine. It resolves to the single active, managed, non-adopted session whose recipe has `role: "jarl"`. No match gives 404; multiple matches give 409 with candidate IDs. Normal permission checks still apply. Display names may change. The local CLI talks directly to the agent, so use the UUID or display name there.

To migrate an existing private role, first back up the complete installed role and any different source copy outside the repo. Put its personal rules into the overlay before installing the public template; keep original skills and agent prompts in the backup so nothing is lost. Public Jarl uses `jarl:release-review`. For the Codex MCP registration and a proposed automatic reviewer integration, see [Codex MCP and review](../docs/codex-mcp-and-review.md).

## Builder

- `ROLE.md` - role text for append mode: workflow, worktree, the "never" list, when to ask, code changes, git, communication, report with the `## Report` heading.
- `agents/builder.md` - the same as a full agent prompt (agent mode), with the basic rules for working with code and tools.
- `longhall.json` - `persona: "Sindri"`, `title: "Builder"` (the display name), `worktree: true` (separate git worktree), `reportMarker: "## Report"` (after it the board moves the order to review).
- `skills/task-start` - clarification, project exploration, Longhall worktree (detached HEAD, work only there), new branch (`builder/<description>` or the project's convention), plan.
- `skills/verification` - where to find the test, build and lint commands and how to evaluate the result.
- `skills/diff-review` - checklist for your own diff and a commit on your own branch.
- `skills/final-report` - report format (`## Report` heading, status, branch, what changed, how it was checked, open items).
- `hooks/guard.mjs` (PreToolUse on `Bash|Edit|Write|NotebookEdit|mcp__.*`) denies:
  - `git push` in every form (also `git -C x push`, `bash -c "..."`, `$(...)`, `eval`), `gh pr create/merge`, `gh release create`, `gh repo sync`;
  - indirect `git push`: known variables are substituted (`g=git; $g push`, `${G} push`, `export`/`declare`), shell aliases expanded (`alias g=git; g push`), `eval` and `set -- git push; "$@"` analyzed; a command from an unknown variable next to the word `push` (`$X push`), a function with `git` next to `push`, `... | xargs git` and git aliases with push (`-c alias.p=push`, `git config alias.p push`, an alias defined in the repo) - denied;
  - setting the git identity: `-c user.name/user.email`, `git commit --author`, `GIT_AUTHOR_*` / `GIT_COMMITTER_*`, `git config user.*` with a value (reading is allowed); without an identity in the repo the Builder leaves the changes uncommitted and asks in the report;
  - `git commit/merge/cherry-pick/revert/am/rebase` on main, master or `origin`'s default branch (also `git checkout main && git commit` in one command);
  - editing files (Edit/Write/NotebookEdit) in a repo that is on a protected branch;
  - MCP tools for external communication (names with `send`, `reply`, `forward`, `share`, `publish`, `post`, `invite`, `*_event`) and `claude-in-chrome`, `computer-use`, `whatsapp`.
  - An internal hook error = no decision (the normal permission prompt). The hook does not look inside scripts (`npm run x` that pushes internally will pass) - the prompt and the session's permission mode protect against that.
  - Tests: `node --test roles/builder/hooks/guard.test.mjs` (10 tests; plain `node --test roles/builder/hooks/` on Node 24 tries to run the directory as a file and fails).

## New role

1. Copy the `builder/` structure to `roles/<role>/`; in `plugin.json` set `name` = directory name (kebab-case), in `agents/<role>.md` `name: <role>`, in `longhall.json` `worktree` (whether the role changes code in the repo) and `reportMarker`.
2. Write the role text: `ROLE.md` (appended to the default prompt: identity, goal, workflow, prohibitions, when to ask, language, report format) and its full version in `agents/<role>.md` (replaces the default prompt, so also the rules for working with tools).
3. Procedures as skills (short; `description` starts with what the skill does and when to use it).
4. Hard prohibitions as hooks in `hooks/hooks.json` (dependency-free Node scripts, `"${CLAUDE_PLUGIN_ROOT}"` in quotes, a `node:test` test next to them).
5. Check: `claude plugin validate roles/<role>` (warnings about license and icon concern the plugin marketplace, not us) and `claude --plugin-dir roles/<role> plugin details <role>`.
6. Live test in a temp directory: a `longhall-test-*` session on sonnet/haiku with effort low, the question "who are you and what are your rules?", a small task, an attempt at a forbidden action, `longhall kill`.
7. Deploy to machines: `agent/install.sh local` and `agent/install.sh <user@host> [-i <ssh key>]` (copies `roles/` to `~/.local/share/longhall/roles/` with `COPYFILE_DISABLE=1` and without `._*` - otherwise `agents/._builder.md` could be loaded as an agent). Running sessions have the role files loaded already; a change takes effect in new sessions and after a restart.

## Relaying an explicit user decision (0.16.2)

Jarl can exceptionally hand off a verbatim decision that the user typed in its own conversation through `team action=relay` (its own session token, accepted only while it is the selected active coordinator) or `sessions action=relay` with a dedicated `relay` token; the shared dispatcher token has no such authority. Worker reports remain ordinary messages. Both Jarl prompt variants describe the policy and when direct user approval is still required.

Recipients independently verify the hub record with `sessions action=relay_get`, including the exact target, quote, scope and current revocation state. A copied header is never sufficient. See [decision relay](../docs/decision-relay.md) for provisioning, API contracts, failure behavior and trust boundaries.
