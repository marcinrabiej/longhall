# Armory

An **armory** is a git repo that holds a user's or a team's AI coding-tool setup managed by Longhall: **one canon** of rules, skills and connections (MCP servers), written once in Claude Code formats (CLAUDE.md-style markdown, `SKILL.md`, `.mcp.json` server objects) and delivered to every enrolled tool of a node - Claude Code, Codex, Antigravity, and any tool that gets an adapter later - plus roles, guard policies, `settings.json` fragments and, for a personal armory, the Longhall user configuration with private plugins. Keeping it in git gives you history, review and the same setup on every machine.

**Status in 0.12.0:** implemented - the read-only inventory of every node and tool, one canon for all tools: rules from `rules/common.md` + `rules/nodes/<node>.md` with inline `longhall:only` / `longhall:except` blocks (per-tool layers remain as optional exceptions), one skill list per node fanned out to every enrolled tool (per-skill exclusions in `skills/<name>/longhall.json`), canon MCP servers (`mcp/<name>.json`, `${secret:NAME}` resolved only on the node) written into each tool's own config, adoption from any tool with secret extraction, take-over of hand-made servers, `settings.json` fragments, guards and learned approvals, drift with "accept into canon" / "overwrite with canon" for every target, teams (team armories delivered only to mapped directories, members, invitations with a manual access provider), history and an optional hidden git layer. Still planned: automatic access providers for invitations (GitHub, CodeCommit), team MCP sharing, team routines and shared sessions.

Longhall stays **detachable**: the inventory never writes anything, a node is managed only after an explicit opt-in ("enroll"), every write keeps a backup, and unenrolling leaves all files as they are.

## Kinds

- **`personal`** - one user's setup across their machines (nodes). May contain `longhall/` with the Longhall user configuration and private plugins (Longhall never writes `longhall/`).
- **`team`** - a setup shared by a team: rules, skills, roles, policies, settings fragments and learned approvals, plus `members.json`. Never contains `longhall/` or anything user-specific. A team layer reaches only sessions in the directories mapped to the team (see [Teams](#teams)).

A node can use any number of armories: usually one personal armory and any number of team armories.

## Where an armory lives

An armory is configured as `{node, path}`: Longhall reads and writes it through the agent of that node (agent RPC `armory.fs.*`), so the checkout can live on a laptop and never needs to be pushed anywhere for Longhall to use it. `node` omitted or `null` means the server's own disk. Register armories in the panel (Armory > Armories) or in `server.json`:

```json
"armories": [
  { "name": "alice", "node": "laptop", "path": "~/dev/alice-armory", "autoCommit": false },
  { "name": "acme", "node": "laptop", "path": "~/dev/acme-armory" }
]
```

Writes through Longhall are confined to the armory root and to the content paths below (`rules/`, `skills/`, `roles/`, `policies/`, `settings/`, `mcp/`, `nodes/`, `armory.json`, `members.json` and the generated team marketplace `.claude-plugin/`, `plugins/`); `longhall/`, `.git` and anything else are never written, and symlinks that leave the root are refused.

### Hidden git layer (auto-commit)

Every armory change made from the panel, the MCP or the CLI is written to the armory working tree. With `autoCommit: true` Longhall also commits the changed paths (`git add -- <paths>` and `git commit`, the repo's own identity when it has one, the message names the actor). Auto-commit is **off by default** and Longhall **never pushes**. Toggle it per armory (panel: Armory > Armories; `server.json`: `autoCommit`).

## Layout

```
armory.json              layout version, name, kind (personal|team), member nodes
rules/common.md          every node, every tool (<!-- longhall:only <tool> --> blocks for one tool)
rules/nodes/<node>.md    this node, every tool
rules/tools/<tool>.md    optional exception: one tool on every node
rules/nodes/<node>/<tool>.md  optional exception: this node and this tool
skills/<name>/SKILL.md   standard skill format, scripts and resources alongside
skills/<name>/longhall.json   armory-side metadata: which tools get the skill (never copied to the nodes)
roles/<name>/            personal: a Longhall role (ROLE.md, longhall.json, skills/) delivered to the nodes; teams: agents/ and skills/ in the team plugin
policies/guards/<g>.json guard hook definitions (+ the script next to it)
policies/learned-approvals.json  where promoted rules came from
settings/*.json          settings.json fragments owned by Longhall
mcp/<name>.json          one MCP server (a Claude .mcp.json server object), secrets as ${secret:NAME}
mcp/<name>.longhall.json metadata: which tools get it, per-tool overrides
nodes/<node>.json        what goes to which node (personal) / directory mappings (team)
bindings.json            (personal armory, 0.23.0) where each library skill and role goes
members.json             team members (team armory)
longhall/                (personal armory only) Longhall user config + private plugins - never written by Longhall
```

| Entry | Status | Purpose |
| --- | --- | --- |
| `armory.json` | used since 0.10.0 | Manifest: `layout` (currently `1`), `name`, `kind` (`personal` or `team`), `nodes` (machine names this personal armory covers with default mappings). |
| `rules/common.md` | used since 0.10.0 | The canon for every node and every tool (0.12.0). Paragraphs for one tool go into inline `longhall:only` / `longhall:except` blocks (see [Layering](#layering)). |
| `rules/nodes/<node>.md` | used since 0.10.0 | Per-node layer for every tool: what differs on one machine (paths, what exists there). |
| `rules/tools/<tool>.md` | used since 0.10.0 (claude), 0.11.0 (codex) | Optional exception: one tool on every node. Since 0.12.0 prefer inline blocks in the shared layers. |
| `rules/nodes/<node>/<tool>.md` | used since 0.11.0 | Optional exception: this node and this tool. |
| `skills/<name>/` | used since 0.10.0 | Skills in the standard format (`SKILL.md` with frontmatter, scripts and resources alongside), distributed to every enrolled tool's skills directory on the nodes chosen in `nodes/<node>.json`. |
| `skills/<name>/longhall.json` | used since 0.12.0 | Armory-side metadata of a skill: `{"tools": {"only": [...]}}` or `{"tools": {"except": [...]}}`. Never copied to a node and not part of the skill's hash. |
| `roles/<name>/` | used since 0.10.0 (teams), 0.16.29 (personal) | Personal armory: Longhall session roles (`ROLE.md`, `longhall.json` with `extends`, model, effort, permission mode and rules, `skills/`), delivered by a deploy and offered in `roles list` / `sessions create role=...` (see [Roles](#roles-01629)). Team armory: `agents/*.md` and `skills/` go into the team plugin. |
| `policies/` | used since 0.10.0 | Guards (`policies/guards/<name>.json` + script) and the provenance of learned approvals. Deny and allow rules are distributed as settings fragments. |
| `settings/*.json` | used since 0.10.0 | Fragments of `settings.json`: `statusLine`, `hooks`, `env`, `permissions.allow`, `permissions.deny`. |
| `mcp/<name>.json` | used since 0.12.0 | One MCP server: a Claude Code `.mcp.json` server object (`type`, `command`, `args`, `env`, `url`, `headers`); secrets as `${secret:NAME}`, node environment as `${env:NAME}`, `~/` for the node's home. Literal credentials are refused on write. |
| `mcp/<name>.longhall.json` | used since 0.12.0 | Metadata of a server: tool selection (`tools.only` / `tools.except`) and `overrides.<tool>` merged into that tool's translated object. |
| `nodes/<node>.json` | used since 0.10.0 | Personal: which skills, MCP servers, settings fragments and guards go to the node and per-tool switches. Team: directory globs where the team applies on that node. |
| `bindings.json` | used since 0.23.0 (personal) | Where each skill and role goes (machines, tools, all projects or one project); when present it replaces the `skills` and `roles` lists of `nodes/<node>.json` (see [`bindings.json`](#bindingsjson)). |
| `members.json` | used since 0.10.0 (teams) | Team members (name, email, role, status, who added them). |
| `longhall/` | used since 0.8.0 (through `~/.config/longhall/`) | Personal armory only: the Longhall user configuration and private plugins (see below). |

### Example `armory.json`

```json
{
  "layout": 1,
  "name": "alice-setup",
  "kind": "personal",
  "nodes": ["laptop", "hub"]
}
```

### `nodes/<node>.json`

Personal armory (every key optional; a node listed in `armory.json` without a file gets all defaults):

```json
{
  "skills": ["browser-helper", "release-notes"],
  "mcp": ["tracker", "docs"],
  "settings": "*",
  "guards": "*",
  "layers": true,
  "tools": { "antigravity": { "mcp": false } }
}
```

- `skills`, `settings` (fragment file names without `.json`), `guards` - a list, or `"*"` for all (the default). Since 0.12.0 the one `skills` list goes to every enrolled tool (minus the tools a skill's `longhall.json` excludes).
- `mcp` - canon MCP servers for this node (names of `mcp/<name>.json`), or `"*"`; **default none** (servers usually name machine-specific paths).
- `roles` (0.16.29) - Longhall roles of this personal armory delivered to the node, a list or `"*"` (the default: all).
- With [`bindings.json`](#bindingsjson) in use (0.23.0), `skills` and `roles` are not read: Longhall rewrites them as a rollback copy of the bindings, and other writes to these two lists are refused (`USE_BINDINGS`).
- `layers: false` - this armory contributes no layers on the node (to no tool).
- `tools.<tool>.layers | skills | mcp: false` - this armory gives that tool no rules / skills / MCP servers on the node.
- Legacy (0.11.0): `codex.layers: false` still works like `tools.codex.layers: false`; `codex.skills` is ignored with a note since 0.12.0. **Migration**: Armory > Skills > "Migrate codex.skills…" (`POST /api/armory/armories/:name/migrate`, dry run without `confirm`) removes `codex.skills` and moves `codex.layers: false` to `tools.codex.layers: false`. Codex then gets the shared list; exclude a skill from Codex with `skills/<name>/longhall.json`.

Team armory:

```json
{ "directories": ["~/dev/acme/**", "~/work/acme-*/**"] }
```

`<base>/**` matches the base directory and everything below it, a glob without `**` matches that directory only, `*` and `?` match inside one path segment, `**` is allowed only at the end, and a glob must name a project path (not `~` or `/`). `"global": true` applies the team on the whole node - an explicit choice for a company-wide team; by default a team is never global.

## Inventory (read-only)

Always on, also without any armory, and it never writes anything (agent RPC `inventory.get`, panel Armory > Inventory, CLI `longhall inventory`, MCP `armory` action `inventory`). Per node:

- user-level `~/.claude/CLAUDE.md` with its `@imports` resolved recursively (relative, `~/` and absolute paths, not inside code spans or fenced blocks, up to 5 levels; symlinks shown) and the effective text Claude Code loads; `~/.codex/AGENTS.md` if present (managed or not);
- **every tool through its adapter** (`tools.<id>`, 0.12.0): detection, the rules file (managed or not, drift), the global skills (managed, built-in or adoptable), the user-scope MCP servers (redacted, each with `sameAs` = whether the same name has the same definition in the other tools, compared on the node), project-scoped MCP configs (read-only: Claude `.mcp.json` and local scope, Codex `<project>/.codex/config.toml`, Antigravity `<project>/.agents/mcp_config.json`) and adapter extras (Antigravity: the legacy IDE MCP path and skills, built-in skills); `secrets`: the node-local secret store's path, state and secret **names** (never values);
- the **Codex home** (`~/.codex` or `$CODEX_HOME`): skills in `~/.codex/skills` (managed by Longhall, Codex built-in - `.system/*`, `imagegen`, `openai-docs`, `review-agent`, `skill-creator`, `skill-installer` - or unmanaged and adoptable), `config.toml` as a redacted text (section headers and key names kept; values only when they are booleans, numbers or short plain strings of non-secret keys; `env`/headers tables, secret-named keys, multi-line strings and token-looking values replaced), rules files, whether the thread store exists; `auth.json` is never read (only its presence is shown);
- skills by scope: global (`~/.claude/skills`), per known project (`<project>/.claude/skills`), from installed plugins (`~/.claude/plugins/installed_plugins.json`), from Longhall roles, and **claude.ai skills**: Claude Code syncs the skills enabled on the claude.ai account into `~/.claude/skills/synced/<org>_<user>/` with a `manifest.json`; Longhall lists them from that manifest, read-only (they are managed on claude.ai; Longhall never adopts or writes them). When the directory is missing (sync off, or never synced on that machine) the inventory says so;
- MCP servers in user, project (`.mcp.json`) and local (`~/.claude.json` per project) scope - names, type, command and arguments (token-looking arguments redacted), URL without credentials and query values, and only the **names** of env variables and headers;
- settings files: user `~/.claude/settings.json` and each known project's `.claude/settings.json` / `.claude/settings.local.json`, with every `env` value and every secret-looking value redacted;
- permission rules (`permissions.allow`, `deny`, `ask`) from user, project and local settings.

Known projects = the agent's configured directories plus the projects Claude Code remembers in `~/.claude.json` that still exist. The panel also shows **differences between nodes** (a skill missing on one node, the same skill with different content, different effective `CLAUDE.md`, user MCP servers, user settings keys, user permission rules).

## Enrollment, preview and deploy

A node is managed only after an explicit opt-in, **per tool target**: Armory > Layers or Skills > "Enroll node" enrolls the Claude Code target (`CLAUDE.md`, skills, MCP servers in `~/.claude.json`, settings, team delivery); Armory > Layers > (tool) > "Enroll Codex" / "Enroll Antigravity" enrolls that tool's target (its rules file, skills, MCP servers) separately (admin only, never a service token; agent 0.11.0 or newer for Codex, 0.12.0 for Antigravity and MCP servers). Enrollment is recorded on the server (`armory_enrollments` for Claude Code, `armory_tool_enrollments` for the others) and on the node (`~/.local/state/longhall/armory/manifest.json`, `tools.<id>.enrolled`); the agent refuses to apply anything on a node enrolled for no tool, and a deploy writes only the targets the node is enrolled for (the preview marks the others "not enrolled for <tool> - deploy skips it"). Unenrolling one target leaves the others managed and all files in place.

- **Preview** (read-only, also for nodes that are not enrolled) shows per node: the assembled `CLAUDE.md` as a diff against the file on the node, plus a semantic check against what the node effectively loads today (with its `@imports`); skills to add, change, leave or remove; the `settings.json` diff (env values redacted); team project files; Longhall-owned directories.
- **Deploy** (`confirm` required) writes only the enrolled targets. Before writing, every file it changes is copied to `~/.local/state/longhall/armory/backups/<timestamp>/` on the node (the last 30 kept; `~/.claude.json`, `~/.codex/config.toml` and `mcp_config.json` included when an MCP server changes). The node's manifest (version 2) records per tool what Longhall wrote: the rules file text and its layer line ranges (plus source and line map for layers with inline blocks), managed skills with content hashes, MCP servers with the hash of what was written; and for Claude Code the settings items and project-local settings it owns and its own directories. Deploying twice changes nothing.

## Layering

Every tool's user-level instructions file is assembled from the same layers, from the most general to the most specific; later layers add to (and where they conflict, take precedence over) earlier ones:

1. `rules/common.md` - every node, every tool,
2. `rules/nodes/<node>.md` - this node, every tool,
3. `rules/tools/<tool>.md` - optional exception: this tool, every node,
4. `rules/nodes/<node>/<tool>.md` - optional exception: this node and this tool.

| Tool | Rules file on the node | Skills | MCP servers |
| --- | --- | --- | --- |
| `claude` (Claude Code) | `~/.claude/CLAUDE.md` | `~/.claude/skills/<name>/` | `~/.claude.json` `mcpServers` (user scope) |
| `codex` (Codex) | `~/.codex/AGENTS.md` | `~/.codex/skills/<name>/` (built-ins `.system`, `imagegen`, `openai-docs`, `review-agent`, `skill-creator`, `skill-installer` never touched) | `~/.codex/config.toml` `[mcp_servers.<name>]` |
| `antigravity` (Antigravity) | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills/<name>/` (built-ins in `~/.gemini/antigravity/builtin/skills` never touched) | `~/.gemini/config/mcp_config.json` |

### Inline blocks for one tool (0.12.0)

Write the canon once and mark the paragraphs that only make sense for some tools (a Claude-only model or MCP tool, a harness feature) inside the shared layers:

```markdown
## Shared rule
Wait in chunks of at most 270 s.

<!-- longhall:only claude -->
## Claude Code only
Delegate well-bounded tasks to subagents.
<!-- longhall:end -->

<!-- longhall:except codex,antigravity -->
Not for Codex or Antigravity.
<!-- longhall:end -->
```

- Each marker stands on a line of its own (a marker inside other text is reported and left as written); tool names are the tool ids (`claude`, `codex`, `antigravity`); blocks may nest (a line is shown when every enclosing block includes the tool).
- The marker lines never reach the generated files. A block that is left out takes one blank line after it with it, so the paragraphs around it keep a single blank line; a layer that is nothing but a block for another tool is empty for this tool and skipped.
- Without markers a layer renders exactly as before; splitting or merging layers at a section boundary keeps the assembled text the same (only the header line, which names the source layers, changes). 0.12.0 moved `rules/tools/claude.md` back into `rules/common.md` and `rules/nodes/<node>/claude.md` into `rules/nodes/<node>.md` this way, with the Claude-only sections in `longhall:only claude` blocks.
- **Accept into canon** maps an edit of a generated file back to its layer: a layer with blocks records its normalized source and, for each generated line, the source line it came from. Lines hidden from that tool (markers, other tools' blocks) stay where they are, deleted lines are removed, and an inserted line goes right after the generated line before it - a line added at the end of a Claude-only paragraph stays inside that block, a new paragraph after the blank line stays shared. When the armory layer changed since the deploy, the panel asks for a manual merge instead of overwriting it.

Team armories mapped globally contribute their layers before the personal armory's layers; teams mapped to directories never put anything into the user-level files (their plugin gets the Claude Code layers). The result is written with a one-line header comment naming the source layers and the tool and saying not to edit the file by hand (an HTML comment in every tool's file). Empty layers (only whitespace and HTML comments) are skipped; layers are separated by one blank line.

## Drift

Drift = a managed item changed on the node after Longhall wrote it: a tool's rules file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`), a managed skill's content hash (any tool), a managed MCP server in a tool's config (changed or removed; keys the tool writes on its own, such as Codex "always allow" approvals under `tools.<tool>` or Antigravity's tool toggles, do not count unless the canon sets them), or a settings key / entry Longhall owns (modified or removed). A normal deploy skips drifted items. Two actions per item (Armory > Drift):

- **Accept into canon** pulls the node's change back into the armory: for a rules file, the change between the written file and the current one is mapped onto the recorded layer ranges and written into the layer(s) it belongs to, around inline blocks (a change to the header or a separator, or a layer changed in the armory since the deploy, needs a manual merge - the panel shows the diff and the node's file); for a skill, the node's files replace `skills/<name>/` (a deleted skill is removed from the armory); for an MCP server, the node extracts the current server again (credentials into its secret store, placeholders kept) and `mcp/<name>.json` plus that tool's overrides are rewritten; for settings, the fragment that provided the key gets the node's value (a removed key or entry is removed from the fragment). Then the node's manifest is re-synced without writing anything.
- **Overwrite with canon** deploys only that item, replacing the node's change (with a backup).

## Skills

Skills from `skills/<name>/` go to the skills directory of **every enrolled tool** on the nodes chosen by `nodes/<node>.json` (`skills`), or, with `bindings.json` in use, to the machines and tools its bindings name (see [Library](#library-0190-editable-since-0230)): `~/.claude/skills/<name>/`, `~/.codex/skills/<name>/`, `~/.gemini/config/skills/<name>/` (all three read the same `SKILL.md` format). A skill that only makes sense for some tools says so in armory-side metadata, never in `SKILL.md` (which stays tool-agnostic):

```json
// skills/browser-helper/longhall.json - the skill drives claude-in-chrome, so only Claude Code gets it
{ "tools": { "only": ["claude"] } }
```

`{"tools": {"except": ["codex", "antigravity"]}}` works the other way round. `longhall.json` is not copied to the nodes and is not part of the skill's content hash. Built-in skills of a tool (Codex: `.system`, `imagegen`, `openai-docs`, `review-agent`, `skill-creator`, `skill-installer`; Claude Code: `synced`; Antigravity: whatever is in `~/.gemini/antigravity/builtin/skills`) are never written, adopted or removed; an armory skill with such a name is skipped with a note. Longhall records every skill it manages per tool in the node's manifest and:

- never deletes or overwrites a skill it does not manage: an armory skill whose name is taken by an unmanaged skill on the node is a conflict and is skipped - adopt it first;
- an identical skill already on the node is tracked as pre-existing and never deleted by Longhall;
- removes a skill it created when the armory drops it (unless it was changed on the node - then it only stops tracking it).

Unmanaged skills of any tool show up in the inventory and in Armory > Skills with **Adopt into armory**: their files are copied into `skills/<name>/` (and added to the node's explicit skill list, so every enrolled tool gets them); nothing changes on the node.

### One copy for Codex (0.19.1)

Codex does not merge skills of the same name from different roots: it lists both. On a node where `~/.agents/skills` is a link to `~/.claude/skills`, Codex already reads every Claude Code skill, so a deploy keeps no second copy in `~/.codex/skills` for a skill whose Claude Code copy has the same content (or is written by the same deploy). Existing managed copies are removed with a backup. Codex keeps its own copy when the link is absent, when the node is not enrolled for Claude Code, or when the Claude Code copy differs or is skipped. The link also shows skills excluded from Codex; the preview notes them.

### Project skills (0.18.0)

Skills a repository carries in `<project>/.claude/skills/<name>/` are not armory skills: the checkout of the project on each machine holds them, and Longhall keeps no copy in an armory. Armory > Skills shows them under the armory maps for every project in [Projects](projects.md), in the same shape - one map per project, a row per skill, a column per machine with a checkout:

- **same** (check): the version most machines have; **differs**: another version on that machine; blank: not in that checkout; a dot: not committed in git there (modified or untracked).
- A skill opens in a dialog: its `SKILL.md` on a chosen machine is editable; **Save on <machine>** writes it there and, by default, copies the saved skill to every other machine with a checkout. **Copy from <machine>** writes the whole skill directory into another checkout; **Remove** moves it into that machine's backups; **New skill** creates one (on one machine, copied to the others).
- Copies go straight into the working trees, **without git**: the change shows in `git status` on each machine. To carry a skill through git instead, **Commit** on one machine commits only `.claude/skills/<name>` (`git add -A -- <dir>` + `git commit --only -- <dir>`, anything else staged stays as it is); push and pull stay with you. Longhall never pushes or pulls.
- Every write keeps the previous directory in `~/.local/state/longhall/armory/backups/<timestamp>/projects/` on that machine and is recorded in History. A save carries the hash the panel read and is refused when the skill changed on the machine since then.
- Agent methods `armory.projectSkills.list | read | write | remove | commit` (feature `project-skills`); hub routes `GET /api/armory/project-skills`, `GET /api/armory/project-skills/skill`, `POST /api/armory/project-skills/save | copy | remove | commit` (writes are admin: the user in the panel). A project folder must be a git checkout inside the home directory.

Skills of folders that are not projects (worktrees, other checkouts) and of installed plugins stay read-only under "Other skills the sessions see".

Since 0.23.0 a library skill can also be bound to a project ([mode `link`](#project-targets-mode-link) or [mode `repo`](#project-targets-mode-repo)). Link-mode entries are written and removed by the deploy, not by these project skill actions.

## Library (0.19.0, editable since 0.23.0)

Armory > Library shows the registered armories as one library of skills and roles and, since 0.23.0, is where you decide what goes where. 0.19.0 introduced it as a read-only view derived from the node mappings; 0.23.0 adds a stored source of truth (`bindings.json`), skill references in roles, library skills in project checkouts (linked locally or kept in the repository), editing, a deploy bar for all machines, import with a recorded origin and visibility snapshots.

### Model

- **Sections** are the registered armories: the personal armory is the private section (panel title "Private"), team armories are shared sections. A section's id is the armory's `name` from `armory.json`.
- **Items** are the skills (`skills/<name>/`) and roles (`roles/<name>/`) of a section.
- A **binding** says where one item goes:

| Field | Meaning |
| --- | --- |
| `id` | `b_` and 8 hex digits, unique in the file. Records created by "Use bindings.json" get stable ids (derived from the item, target and tools); records created later get random ones. |
| `item` | `{section, kind, name}`: `kind` is `skill` or `role`. |
| `target` | `{type: "all"}`, `{type: "directories", globs: [...]}` or `{type: "project", project: "<project id>", mode: "link" \| "repo"}`. |
| `machines` | Machine names known to the hub. |
| `tools` | Any of `claude`, `codex`, `antigravity`. |

- **Targets**:
  - `all` ("All projects" in the panel): a skill goes into the global skills folder of each listed tool on each listed machine; a role goes into the machine's Longhall roles directory (`<stateDir>/armory/roles/<name>/`, see [Roles](#roles-01629)). Skills and roles of team sections can be bound this way too; a team item with an `all` binding on a machine is then left out of that machine's team plugin, so a session does not get it twice.
  - `directories`: the team plugin. "Use bindings.json" writes these records from the team mappings of that moment (one per item, globs and machines); they cannot be created or edited in the library, and later edits keep them. The directories the plugin reaches still come from the team armory's `nodes/<node>.json` `directories` ([Teams](#teams)), not from the record's globs. Since 0.23.1, with `bindings.json` as the source, the team plugin on a machine carries a team skill or role only when a `directories` record of that item lists the machine, so whatever the plugin delivered before the switch keeps being delivered. A team skill or role with no binding at all for a machine (for example one added to the team section after the switch) is not delivered there; the node preview says so in one note per team and machine, for example `team skill acme/release-notes is not bound to this machine: not delivered (bind it in Armory > Library)`, or with a count and up to five names when there are several. Such an item has no places in the library and no check counts it as missing. A team skill that has an `all` or `project` binding for a machine is delivered by that binding and is left out of the team plugin on that machine (a team role with an `all` binding likewise). Rules, guards and settings fragments of the team are not affected. Without `bindings.json` the team mappings decide as before: every team skill and role is in the plugin.
  - `project`: a skill in one project's checkouts (project id = registry id, see [Projects](projects.md)). Mode `link` puts it into the checkout locally without git ([Projects: local link](#project-targets-mode-link)); mode `repo` keeps it as files in the project repository, written only through a branch you merge ([Projects: in the repository](#project-targets-mode-repo)). A role with a project target is never delivered: a role is picked per session.

### `bindings.json`

The file lives in the root of the personal armory that holds the bindings: the first registered personal armory that loads (armories from `server.json` first, then the ones registered in the panel). A `bindings.json` in any other armory is ignored with a note, and writing one there is refused.

```json
{
  "version": 1,
  "bindings": [
    { "id": "b_1a2b3c4d",
      "item": { "section": "alice", "kind": "skill", "name": "release-notes" },
      "target": { "type": "all" },
      "machines": ["alpha", "beta"],
      "tools": ["claude", "codex"] },
    { "id": "b_5e6f7a8b",
      "item": { "section": "acme", "kind": "skill", "name": "app-guide" },
      "target": { "type": "project", "project": "github.com/acme/app", "mode": "link" },
      "machines": ["beta"],
      "tools": ["claude"] }
  ]
}
```

- Order of records is free; unknown keys in a record or at the top level are kept. Longhall writes the file as 2-space JSON with a final newline and never re-serializes a file someone else wrote.
- **Validation** runs on every write, proposal and read: `version` must be 1, `bindings` a list, every id `b_` + 8 hex digits and unique, `item` must name an existing skill or role of a known section, `target.type` one of `all`, `directories`, `project` (`globs` a list of directory globs, `project` a project id, `mode` `link` or `repo`), `machines` known hub machines, `tools` known tool ids. Every message starts with `bindings.json:` and names the record. The project id is not checked against the registry here; an unregistered project only produces a note ("unknown project ... - nothing is delivered").
- **When it is the source.** The file decides skills and roles only when it exists and the agent of the machine holding the armory announces `armory-bindings` (an armory on the hub's own disk always qualifies). Then the `skills` and `roles` lists of every `nodes/<node>.json` are not read; layers, settings, guards, MCP servers, tool switches and team mappings still come from the node files as before. Without the file, the node mappings decide exactly as before 0.23.0. The library shows the source ("Source: bindings.json" or "Source: node mappings" with the reason: no personal armory, no file yet, or the holding agent is too old).
- **An invalid file blocks skill and role delivery.** While the file is the source and invalid, node previews, deploys, drift overwrite, pending changes and the per-node part of the MCP view answer 409 `BAD_BINDINGS` (`<armory>: bindings.json is invalid, so skills and roles cannot be previewed or deployed until it is fixed ...`, at most 5 problems listed). A node deploy is refused as a whole and writes nothing. The library view, inventory, file edits, proposals, history and teams keep working. A write of an invalid file through the hub is refused with 400 `BAD_BINDINGS`.
- **Switching from the node mappings: "Use bindings.json".** Armory > Library > Use bindings.json (`POST /api/armory/library/bindings/init`, admin) derives the records from the current node mappings and shows a preview without writing: the file content, the records, two checks and the node files the mirror would change. The checks are `mappings` (the derived records against what a deploy from the mappings computes) and `delivery` (what a deploy from the new file would deliver against what the mappings deliver); `refused` says why a confirm would be refused (an armory failed to load, a check found differences, or validation errors). Confirm writes the file with exactly the same delivery as before. It is refused when the file exists already (409 `EXISTS`), when there is no personal armory (409 `NO_PERSONAL`) or when the holding agent is older than 0.23.0 (501 `UNSUPPORTED`).
- **Rollback mirror.** Every time the hub writes `bindings.json` (init, a library edit, a direct file write, an accepted proposal) it also rewrites the `skills` and `roles` lists in the holding armory's `nodes/<node>.json` to the sorted names of that armory's own `all` records for the node, in the same auto-commit. It only touches nodes the armory already covers (an existing nodes file or the node listed in `armory.json`; it never creates a nodes file, since that would add layers and settings), leaves a list alone when it already selects the same set (including `"*"` or a missing key), and keeps other keys and the file's indentation. The mirror is never read while `bindings.json` is in use; it exists so that a hub rolled back to an earlier version delivers the same global skills and roles. Notes name per-tool differences an older hub would make (`rollback mirror: an older hub would deliver <skill> on <node> to <tools> (bindings.json: <tools>)`), because node lists have no per-binding tool selection.
- **Writes refused while bindings are in use.** A file write, proposal or accepted proposal that changes the `skills` or `roles` list of a personal armory's `nodes/<node>.json` is refused with 409 `USE_BINDINGS` (other keys stay writable): change it in the library instead, or propose `bindings.json`. Removing a skill or role that a binding names (`skills/<n>`, its `SKILL.md`, `roles/<r>`, its `ROLE.md`, or "Accept into canon" of a skill deleted on a machine) is refused with 409 `BOUND`: remove its bindings first, because a binding to a missing item would make the file invalid and stop every deploy. Removing a library skill that a role lists in its `skills` (in any section, also through the `private` alias) is refused with 409 `IN_ROLES`, naming the roles: take it out of those roles first. This guard also applies with node mappings as the source and to accepted proposals. If a role's reference cannot be resolved anyway (or its `longhall.json` is invalid), the role is shown with an error and what is already delivered on the machines is kept; a role is removed from a machine only when it is unbound or no longer exists in the armory (agents before 0.23.0 do not know this rule and remove it). Adopting a skill from a machine writes an `all` binding for that machine and the adopted tool (team armories get no binding, with a note); promoting a project skill writes an `all` binding on the source machine (tools `claude` for `.claude/skills`, `codex` and `antigravity` for `.agents/skills`).
- Removing `bindings.json` (`POST /api/armory/armories/:name/file/remove`) returns delivery to the node mappings; the mirror stays as it was last written.
- A proposed `bindings.json` is checked against its armory with the proposal's own file changes applied (files added, changed and removed by that proposal), both when it is proposed and when it is accepted (0.23.1). So a proposal may add a skill and a binding to it in one go, or remove a skill together with its bindings; a binding to a skill that neither exists nor is added by the proposal is still refused with 400 `BAD_BINDINGS`.

### Roles with library skills

A role's `roles/<role>/longhall.json` may list skills by reference instead of copying them into `roles/<role>/skills/`:

```json
{ "skills": ["alice/release-notes", "private/drafts", "repo:github.com/acme/app/app-guide"] }
```

- `"<section>/<name>"`: skill `<name>` of that library section. `"private/<name>"`: the personal armory (an armory really named `private` wins). `"repo:<project id>/<name>"`: the skill `.claude/skills/<name>` in that project's checkout on the machine where the session starts.
- At most 100 entries, one per skill name. A reference to a missing skill or an unknown section is a role error: that role is not delivered (everything else is), and the library shows the error on the role.
- Copies in `roles/<role>/skills/` keep working. When a copy and a reference share a name, the copy wins (preview note "copy in role").
- **Delivery.** The hub delivers the role's own files with `longhall.json` rewritten without the `skills` key (agents before 0.23.0 refuse unknown keys), a copy of every referenced library skill under `skills/<name>/` (never the skill's own `longhall.json`), and a generated `library.json` that records each library skill's section, hash and reference and each `repo:` reference. `repo:` references are only recorded; the hub copies nothing from a project. A changed referenced skill changes the role's hash, so the next deploy updates the role. This works with node mappings and with `bindings.json`; roles inside a team plugin (team directory mappings) do not resolve references.
- **Loaded once.** When a session starts (Claude Code create and restart, Codex thread start and resume, Antigravity role injection), the agent compares each library skill of the role with what the session already sees: Claude Code `~/.claude/skills` and `.claude/skills` of the session directory and its parents up to the checkout root; Codex `<CODEX_HOME>/skills`, `~/.agents/skills` and `.agents/skills` up the tree; Antigravity `~/.gemini/config/skills`, `~/.agents/skills` and `.agents/skills` up the tree. A skill the session sees with the same hash is left out of the role (it is loaded once). A skill the session sees with other content is also left out, and the session keeps its own version, with a note (`role <role>: skill differs (library <section>/<name>) not added - the session already has a different <name> in <dir>, which it keeps`). A `repo:` reference is left out inside that project (also in a linked worktree), loaded from the machine's checkout of the project when the session runs elsewhere, and skipped with a note when the machine has no checkout or the checkout has no such skill. Copies in the role folder are always added, as before. Claude Code returns the notes from `sessions.create` and restart, Codex from its create; Antigravity writes them to the agent log.
- In a shared project `CLAUDE.md`, name a skill by its plain name in backticks (`review`), the way every tool already knows it. Do not put library IDs into shared repositories: outside Longhall they name nothing. At start and resume, Longhall lists the session's library skills as name, ID and the selected copy (a Claude skill invocation, or the file for Codex and Antigravity), so a plain name reaches the same copy in all three tools; when two copies share a name, the list marks it and the ID picks one. Library IDs such as `example/review` or `repo:<project id>/review` still resolve, for private instructions. The explicit `skill:example/review` spelling also reports an unavailable ID when its section is absent from the machine. References resolve relative to that copy of `SKILL.md`.
- Open **Session skills** in a managed session's details for its recorded role, global and project skills. The SHA-256 covers the selected tree, including references. Expanding a skill shows the path, delivery method, duplicate or version-conflict notes and any observed invocation or file read. Evidence requires a matching tool result in the latest 400 transcript entries since the recorded launch. Older sessions acquire a snapshot on their next Longhall resume.
- The library shows each role's references (`skillRefs`) with a status: `loaded-once` (delivered globally with the same content wherever the role goes), `with-role` (comes with the role), `in-project` (a `repo:` reference), `conflict` (a global skill of that name with other content on a machine the role goes to) and `missing`, plus per machine whether the deploy delivers the role and the same-named global skill.

### Project targets, mode `link`

A binding `{type: "project", mode: "link"}` of a skill puts the library skill into every checkout of that project on the bound machines, without git:

- Longhall keeps one copy per skill on the machine in `<stateDir>/armory/library/<section>/<name>/` (rewritten when the library version changes, removed by a full deploy when nothing needs it).
- For tool `claude`, `.claude/skills/<name>` in the checkout is an absolute symbolic link to that copy. For `codex` and `antigravity`, `.agents/skills/<name>` is one real copy shared by both tools (a real folder, not a link, by design).
- The same entries go into every worktree of the checkout (`git worktree list`); a worktree Longhall creates for a session gets them at once, one made by hand at the next deploy.
- **Exclude block.** The entries are listed in the repository's `<git common dir>/info/exclude` (shared by all worktrees), so they never show in `git status` and cannot be committed by accident:

  ```
  # longhall library begin
  /.agents/skills/release-notes
  /.claude/skills/release-notes
  # longhall library end
  ```

  Lines outside the block are never touched; the block is replaced in place and removed when empty, restoring the original file byte for byte. A block edited by hand is rewritten by the next deploy, with a note.
- **Ownership file.** `<stateDir>/armory/projects-library.json` (mode 0600) records every entry Longhall wrote per checkout or worktree (real path): its hash, section, kind (`link` or `copy`) and time. Longhall changes or removes only entries recorded there and unchanged since. It is separate from the node's `manifest.json`, which older agents rewrite. If the file cannot be parsed, every place is a conflict and the file is never rewritten: fix or remove it by hand.
- **Loaded once.** When a tool already gets the same skill (same content) globally on that machine through an `all` binding, the project gets no second copy for it (`skipped`: "Already delivered through All projects on that machine, so the project gets no second copy."). For `.agents/skills` this applies only when every bound Codex and Antigravity tool has it globally; otherwise the copy is written with a note that the other tool may list it twice. When Codex reads `~/.claude/skills` through a `~/.agents/skills` link, Codex's global comparison includes the Claude Code skill.
- **Deploy items.** Each place is a preview and deploy change of kind `library-project` with key `project:<project id>|<dir>/<name>|<worktree>` (`main` or the worktree path), so `only: ["project:<project id>|*"]` previews or deploys one project. States: `create` (written by Longhall, also when an owned entry was deleted in the checkout), `update` (the library skill changed), `remove` (no binding delivers it any more, or it is now loaded once; an entry already gone or a checkout that no longer exists only drops the record), `none` (linked and up to date), `skipped` (loaded once, or the machine is not enrolled for the tool), `conflict` and `drift`. Every real folder Longhall changes or removes is backed up in the deploy's backup directory under `projects/`, and each touched `info/exclude` under `projects/git-exclude/`.
- **Refusals** (state `conflict`, nothing is written for that place) and what to do:

| Reason | What to do |
| --- | --- |
| `tracked in git` | The repository has its own file at that path. Use mode `repo`, or remove the file from the repository. |
| `exists and is not managed by Longhall` | A skill of that name is already in the checkout. Remove or rename it, or connect it to the library (Connect to library). |
| `the skills folder is a link` | `.claude`, `.agents` or the skills folder is a symbolic link (for example `.agents/skills` -> `../.claude/skills`). Longhall never writes through it: make it a real folder, or leave the skill to the folder it points to. |
| `the skills folder is not a folder` | A file sits at `.claude/skills` or `.agents/skills`. Move it away. |
| `not a git repository` | The registered path is not the top of a git checkout. Fix the checkout in Projects. |
| `the exclude block cannot be written` | `info/exclude` is a symbolic link, not writable, or has a broken Longhall block (a begin without an end, two blocks, an end first). Fix the file by hand. |
| `the ownership file cannot be read` | `projects-library.json` is not valid JSON. Fix or remove it. |
| `a different skill with this name is delivered through All projects on that machine` | Two different skills would share a name in one session. Rename one, or bind the same skill. |
| `two bindings put different skills with this name into the project` | Two sections' skills of the same name are bound to one project. Remove one binding. |
| `a different skill with this name is kept in the repository (mode "repo")` | The project keeps another skill of that name in the repository. Remove one binding. |
| `error` | A write failed at run time (note `not done: <message>`); the other places continue. |

- Places with no checkout are not touched: an unknown project, a machine without a checkout, or a project the hub cannot resolve right now keeps whatever Longhall wrote there before. A machine whose registry cannot be read leaves all project skills as they are.
- **Drift.** An owned entry changed in the checkout (`the link points elsewhere`, `changed in the checkout after Longhall wrote it`) is listed in Armory > Drift. "Overwrite with canon" restores it (a real folder is backed up first). "Accept into canon" is not offered for these entries: copy the change into the library skill by hand, or overwrite. A drifted entry that is no longer bound stays, with its exclude line, until you overwrite it (which removes it with a backup) or remove it by hand.
- A deploy without `bindings.json` as the valid source sends no project information, and entries written earlier stay as they are until `bindings.json` is back.

### Project targets, mode `repo`

A binding `{type: "project", mode: "repo"}` keeps the skill as ordinary files in the project repository (`.claude/skills/<name>/`), where everyone who clones the project gets it. **A deploy never writes it.** Instead, Longhall prepares a branch you review, push and merge yourself.

- **Marker file.** `.claude/skills/.library.json` in the repository records which skills came from the library:

  ```json
  { "version": 1, "skills": { "release-notes": { "section": "alice", "name": "release-notes", "hash": "<library hash>" } } }
  ```

  The hash is the skill's library hash (files without `longhall.json`), computed the same way for the repository's files. Other entries and unknown top-level keys are kept when one skill is updated.
- **Prepare a branch** (Armory > Library, `POST /api/armory/library/repo/prepare`, admin; a dry run without `confirm`): on the chosen machine the agent creates a new worktree under `<checkout>/.longhall-worktrees/<slug>` on a new branch (default `longhall/library-<date>-<id>`) from `origin/<default branch>` (`origin/HEAD`, else `origin/main`, else `origin/master`, as known locally), replaces each skill's folder with the library files, writes the marker and makes exactly one commit (`Update library skills: <names>`; the repository's hooks run). The response includes an instruction with the branch, worktree, commit and base. `/.longhall-worktrees/` is added to `info/exclude` once.
- **What Longhall never does** in a repo-mode repository: push, merge, fetch (unless you ask for a status with fetch), check out, reset, stash or clean an existing tree, use `--force` or `--no-verify`, or `git add -f` an ignored path. The main checkout's index and working tree are only read. After a failure the new worktree and branch are cleaned up. Prepared branches and worktrees are left for you to remove after merging.
- **Refusals** (409 `REFUSED` with a detail; a dry run returns them as `refused`): `not a git repository`; `there is no origin/<default> branch to start from` (fetch the repository or set `origin/HEAD`); `not a valid branch name`; `the branch already exists`; `the worktree directory cannot be created`; `the marker file in the default branch cannot be read`; `nothing would change: the default branch already has exactly these files and marker`; `the skills folder is a link in the repository`; `the repository ignores the skill paths`; `the branch could not be prepared` (for example a commit hook refused).
- **Place states** (per binding and machine; `GET /api/armory/library/repo/status`, `fetch=1` fetches `origin` first):

| State | Meaning |
| --- | --- |
| `in sync` | The default branch has the library version and the marker records it. |
| `library newer` | The library changed (or only the marker is out of date): prepare a branch. |
| `not in repo` | The default branch has no marker entry yet: prepare a branch. If the repository already has a skill of that name, accept it into the library or prepare a branch to replace it. |
| `branch ready` | A prepared, unmerged branch has the library version: review, push and merge it. |
| `changed in repo` | The skill in the default branch or in the working tree differs from what the marker records and from the library: accept it into the library, or prepare a branch to overwrite it (a working tree change must be committed and merged first). |

  Generic states come first: `unknown project`, `offline`, `old agent`, `no checkout`, `error`. A squash- or rebase-merged branch shows as not merged, but the state becomes `in sync` once the default branch has the content and marker.
- **Accept into library** (`POST /api/armory/library/repo/accept`, admin; a preview without `confirm`) reads the skill from the working tree (default) or from `origin/<default>` and replaces the library skill's files with it (the library skill's `longhall.json` stays). The preview lists added, removed and changed files. Then prepare a branch to update the marker.
- A link binding of the same skill to the same project is held while the skill is kept in the repository (`kept as files in the repository (mode "repo")`); a link Longhall owned there before is removed by the next deploy. Repo-mode places are listed in node previews for information and in the deploy bar as "needs a branch", but are never counted as pending changes.

### Editing in the panel

With `bindings.json` as the source, the library is edited in Armory > Library; with the node mappings every editing control is disabled and "Use bindings.json" is offered.

- **Where it goes** (`POST /api/armory/library/bindings`, admin): a grid per item with a row for "All projects" and one per bound project, a column per machine. Ticking a cell adds the machine to the matching record (or creates one with the tools of the item's other bindings, else every tool the skill's `longhall.json` allows), unticking removes it (a record with no machine left is removed). The **tools** switches of a skill add or remove a tool in all its bindings (refused for a tool the skill's `longhall.json` excludes, for the last tool of a binding, and for roles). The chip of a project row switches its mode between local link and in repo. Ops: `set`, `tool`, `mode`, `remove`, `add`, 1 to 100 per request, applied in order and validated as a whole: any error writes nothing. A project must be in the registry. `directories` records cannot be edited here.
- **Skill files** (`GET` / `POST /api/armory/library/skill`): edit `SKILL.md` and the other files of an existing skill. Files not sent are removed; the skill's `longhall.json` is kept unless it is sent (then it is validated). Limits: 1 to 400 files, 1 MiB per file, 48 MiB in all, `SKILL.md` required. There is no create or delete route: import creates a skill.
- **Role skills** (`POST /api/armory/library/role-skills`): add or remove references in a role's `skills` list; references are checked against the library and the project registry. Other keys of `longhall.json` and its indentation are kept, and an empty list removes the key.
- Every write takes `expectHash` (the version the panel last read: `bindingsFile.hash`, the skill's `hash`, the role's `settingsHash`); if the stored version differs the answer is 409 `STALE` with the current state, and nothing is written. Library writes run one at a time on the hub. Each write is one auto-commit when the armory has auto-commit on; nothing is pushed. History actions: `bindings.write`, `library.skill.edit`, `edit`, `library.import`, `library.deploy`.

### Deploy bar

An edit only changes the armory. The deploy bar shows "N changes waiting for deploy"; a dot marks each library row with pending changes.

- `GET /api/armory/library/pending` previews every enrolled machine that is online, fresh, and lists every change a deploy would make (`items`), grouped per library row (`keys`, `libraryKey` = `skill:<section>/<name>` or `role:<section>/<name>`; rules files, settings, MCP servers, guards and team plugins have none), each machine's state (`ok`, `offline`, `unavailable`, `error`, `not-enrolled`, with a reason; a machine is never dropped silently), the repo-mode places that need a branch (`branches`, not part of the deploy) and a `hash` over all of it.
- **Review and deploy**, then **Deploy to all linked places** (`POST /api/armory/library/deploy {confirm: true, expectHash}`) recomputes the list and refuses with 409 `STALE` (and the fresh list) when it differs from what you reviewed. Then it deploys every machine with state `ok` and changes, one after another, through the normal per-node deploy (backups, history per node). A failing machine is reported and the others continue. Offline machines are skipped and listed; deploy them later.
- Pending and deploy also work with the node mappings as the source.

### Import and "Connect to library"

**Import** (`POST /api/armory/library/import`, admin; a preview without `confirm`) creates a library skill from one of three sources:

- a project checkout: `{type: "project", project, machine, dir?: "claude" | "agents", name}`;
- a machine's global skills folder: `{type: "node", machine, tool, name}`;
- a git repository: `{type: "git", url, ref?, path?}`, fetched by the agent of the machine that holds the target armory (feature `library-import`).

The preview lists the files, sizes, the library hash, whether a skill of that name exists (with a file diff) and a **licence check**: top-level `LICENSE`, `LICENCE`, `COPYING` or `UNLICENSE` files are recognized as MIT, Apache-2.0 or BSD only when the text clearly is one; anything else (or no licence file) gives a warning to read the terms before importing and sharing. Confirm writes the files and records the origin in `skills/<name>/longhall.json`:

```json
{ "source": { "type": "git", "url": "https://github.com/acme/skills", "path": "skills/release-notes", "commit": "<sha>", "hash": "<library hash at import>", "at": "<time>", "by": "<actor>" } }
```

(`type` `project` records `project`, `node` and `path`; `node` records `node`, `tool` and `path`.) `longhall.json` is armory-side only: never part of the skill's hash and never delivered. An existing skill with other files is replaced only with `replace: true` (409 `EXISTS` otherwise). An import does not bind the skill anywhere: tick cells afterwards.

Safety limits of a git import: only `https` and `ssh` URLs (no `http`, `git://`, `file://`, `ext::` or local paths) and no credentials in the URL (a credential helper or ssh key on that machine gives access); a shallow clone without checkout into `<stateDir>/armory/import-tmp/`, files read from git objects, so no hooks, filters or working tree; no HTTP redirects, no prompts; 120 s in all; the temporary directory is always removed. Symbolic links that leave the repository, submodules and the source's own `longhall.json` are not imported. At most 400 files, 1 MiB per file, 48 MiB in all, and `SKILL.md` is required.

Not implemented: import from a plain URL of one `SKILL.md` (`type: "url"` is refused; the provenance type `url` is accepted in metadata but never written by Longhall).

**Connect to library** (`POST /api/armory/library/connect`, admin) is for a skill that so far lives only in a project repository: in one step it imports `<checkout>/.claude/skills/<name>` from the chosen machine (origin `project`) into a section and adds a `repo` binding for that project and machine. The place then shows `not in repo` until a prepared branch that adds the marker entry is merged. If the import succeeds but the binding write fails (for example the file changed meanwhile), the answer is 409 `PARTIAL`: tick the machine in Where it goes.

### Agents (0.27.0)

Custom subagents ("agents") are the third library item next to skills and roles, with the same bindings (target `all`, project mode `link`, project mode `repo`), tool switches, pending list, automatic deploy, import and "Connect to library".

**Layout.** `agents/<name>/AGENT.md` is a Claude Code subagent file: frontmatter `name` (equal to the folder name), `description`, optional `tools`, `model`, `color`; the body is the prompt. The optional `agents/<name>/longhall.json` stays in the armory and is never delivered: `{"tools": {"only" | "except": [...]}, "codex": {"model", "model_reasoning_effort"}, "antigravity": {"model": "inherit" | "flash" | "pro", "tools": [...]}, "source": {...}}`. No other file is allowed in the folder. The library hash of an agent is the hash of `AGENT.md` alone. An agent that cannot be delivered (no frontmatter, a missing name or description, an empty prompt, a name that differs from the folder, invalid `longhall.json`) is listed with `errors` and is not deployed.

**Rendering per tool.** The hub renders; agents only write what they are given and compare the content hash for drift.

| Tool | User folder | Project folder | File |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/agents` (the Claude config directory) | `.claude/agents` | `<name>.md`: `AGENT.md` unchanged |
| Codex | `~/.codex/agents` (the Codex home) | `.codex/agents` | `<name>.toml`: `name`, `description`, `model` and `model_reasoning_effort` from `longhall.json`, the prompt as `developer_instructions` |
| Antigravity | `~/.gemini/config/plugins/longhall/agents` (Longhall's own plugin) | `.agents/agents` | `<name>.md` with `subagent: true`, `mainAgent: false`, the tools mapped from Claude Code names (`Read`, `Glob`, `Grep`, `LS` to `read_file`; `Edit`, `MultiEdit`, `NotebookEdit` to `edit_file`; `Write` to `write_file`; `Bash` to `run_command`, `manage_task`; `WebSearch`, `WebFetch` to `search_web`), or `antigravity.tools` from `longhall.json` |

The Codex and Antigravity files start with a line saying they are generated from the armory agent: edit the agent in the library, not there.

**Checked with the installed tools (8.12.2026).** Codex 0.171 reads user-level agents from `~/.codex/agents` (the agent appears as an `agent_type` of `spawn_agent`, a name with hyphens works). In the same tests it did not load project agents from `.codex/agents` (with the project trusted, `multi_agent_v2` on or off), so a Codex project place is written for newer Codex versions but may not be seen yet; bind the agent to Codex through All projects if Codex must have it now. Whether Antigravity loads agents from Longhall's plugin folder is not confirmed yet; its project folder `.agents/agents` follows Antigravity's documented layout.

**What does not map.** Codex has no per-agent tool list: an agent restricted to read-only tools in Claude Code can still write in Codex, so do not rely on `tools` for safety there. Model names are not translated: `model` in `AGENT.md` reaches Claude Code only, Codex and Antigravity get a model only from `longhall.json`. Unknown Claude Code tools are dropped for Antigravity; an agent without `tools` gets every mapped Antigravity tool. The names `self`, `browser`, `research`, `deepagent` and `review-agent` are Antigravity's own agents: such an agent is not delivered to Antigravity (the other tools get it). That Antigravity loads agents from Longhall's plugin folder at user level is not confirmed yet.

**Places.** A binding with target `all` gives the places `node|<tool>|agent:<name>` in the check (only for the tools the agent is rendered for); deploy item ids are `agent:<name>`, `codex-agent:<name>` and `antigravity-agent:<name>` (kinds `agent`, `codexAgent`, `antigravityAgent`), and the pending list groups them under `agent:<section>/<name>`. Mode `link` writes the rendered file into each bound tool's project folder in the checkout and its worktrees (git exclude block and ownership file as for skills; a changed file is drift, never overwritten silently). Mode `repo` keeps the files in the repository: "Prepare branch" writes the canon `.claude/agents/<name>.md` always (the marker `.claude/agents/.library.json` and the states follow it) plus `.codex/agents/<name>.toml` and `.agents/agents/<name>.md` for the bound tools, in one commit on a new branch; the place is `in sync` only when those rendered files in the default branch are the current renderings too. "Accept" takes `.claude/agents/<name>.md` back into `AGENT.md`; the rendered files are never read back. Accepting drift works the same way: a changed Claude Code agent file goes back into `AGENT.md`, a changed Codex or Antigravity file has to be copied by hand or overwritten.

**Editing, import, connect.** `POST /api/armory/library/agent` replaces `AGENT.md` (and `longhall.json` when it is sent; otherwise it is kept) with the hash read from `GET /api/armory/library/agent`, or creates an agent with `create: true`; an undeliverable result is refused (`BAD_AGENT`). Removing an agent goes through the armory file routes and is refused while a binding names it (`BOUND`). Imports and "Connect to library" take `kind: "agent"`: from a project checkout (`.claude/agents/<name>.md`, listed by `GET /api/armory/library/project-agents`) or from git (a `.md` file or a folder with `AGENT.md`); a machine's own agents folder is not an import source. The name defaults to the frontmatter name; an import under another name is refused until the frontmatter matches.

### Visibility snapshots

Library changes are meant to keep what sessions see the same, or change it on purpose. Visibility shows, per machine x tool (`claude`, `codex`, `antigravity`) x place (outside every project, and every registry project), the skills a session there sees, by name and content hash: the tool's global folder (for Codex also `~/.claude/skills` when `~/.agents/skills` links to it), plus `.claude/skills` (Claude Code) or `.agents/skills` (Codex, Antigravity) of the project's checkout. Names seen in two folders are listed as duplicates. Plugin, role and claude.ai skills are not counted. A place that cannot be read has a state (`offline`, `old-agent`, `error`, or the project's cell state such as `missing`) instead of a list.

To check a change: **Save snapshot** before it (`POST /api/armory/library/visibility/snapshot {note?}`, admin), make and deploy the change, then **Compare** (`GET /api/armory/library/visibility?compare=<id>`). The comparison lists skills `added`, `removed`, `changed`, `duplicate-added` and `duplicate-removed` per place, and places that cannot be compared (offline or unavailable on one side); an offline machine never counts as "sees nothing". `ok: true` means nothing differs and nothing was incomparable. Snapshots are kept in the hub's kv store (`library.visibility.<id>`, id = UTC `YYYYMMDDTHHMMSSZ`); there is no delete route.

### Version compatibility

The hub checks agent feature flags per machine:

| Flag | Needed for | With an older agent |
| --- | --- | --- |
| `armory-bindings` | the agent of the machine holding the personal armory reads and writes `bindings.json` | The node mappings stay the source (note: upgrade it to 0.23.0); "Use bindings.json" answers 501 and library edits 409 `NO_BINDINGS`. |
| `role-skill-refs` | each machine: reads `library.json` and loads library skills once | The role works with full copies of its referenced skills, so a session may see a skill twice; `repo:` references are not loaded. The preview says so. |
| `library-projects` | each machine: link-mode project targets | Nothing is written in that machine's checkouts; its rows show `old agent`. |
| `library-repo-copy` | the machine with the checkout: repo-mode status, prepare and accept | Rows show `old agent`; prepare and accept answer 501 `UNSUPPORTED`. |
| `library-import` | the machine holding the target armory: git imports | Git import answers 501 `UNSUPPORTED`; project and machine imports work. |
| `library-agents` | each machine: agents in the tools' folders, project agent places, repo-mode agents, project agent lists, agent imports | The hub leaves the agent fields out of that machine's desired state (the agent ignores agents and changes nothing it holds) and the preview says so; agent places show `old agent`; agent prepare, accept, import and connect answer 501 `UNSUPPORTED`; the machine is listed as `old agent` in project agents. |

Rolling the hub back to the previous version:

- **`bindings.json`** is ignored by an older hub, which reads the node lists again: the rollback mirror makes it deliver the same global skills and roles of the personal armory, except per-tool selections (it delivers each skill to every tool the skill's `longhall.json` allows; the mirror's notes list where that differs). Team items bound with `all` go back to the team mappings.
- **Roles with a `skills` list** in `longhall.json` are refused by an older hub (unknown key), so such a role is not delivered. Before a rollback, move the referenced skills into `roles/<role>/skills/` and remove the list, or accept that the role is missing until the hub is upgraded again.
- **Link-mode project entries**: an older hub sends no project information, so the agent leaves the links, copies, exclude block and ownership file as they are; they are neither updated nor removed until the hub is upgraded again (or you remove them by hand).
- **Repo-mode skills** are plain files in the repositories and stay; prepared branches and worktrees stay. An older hub has no prepare or accept.
- **Import origins** (`source` in a skill's `longhall.json`) are accepted by an older hub, which ignores the key.
- **Visibility snapshots** stay in the kv store unused.
- **Agents** (0.27.0): a hub before 0.27.0 refuses a `bindings.json` with `"kind": "agent"` (`BAD_BINDINGS`), which stops every deploy. Before rolling the hub back below 0.27.0, remove the agent bindings (the `agents/` folders can stay: an older hub ignores them). Agent files already on the machines stay where they are until the hub is upgraded again or they are removed by hand.

### Speed and freshness (0.23.3)

The library view and the pending list are served from caches on the hub: the armory trees are re-read only when the stat data of a file changed (checked at most once a second, and at once after a write through the hub), node previews are kept for 20 seconds, repository status and project skill folders for 30 seconds, the inventory for 120 seconds. A stale part is refreshed in the background and the older value is served meanwhile; `cachedAt` in the answers gives the age of the oldest part and the panel shows it ("as of 3 min ago"). `?fresh=1` (the Refresh button) reads everything again. A deploy, "Prepare branch" and "Replace with the library version" always read fresh. A change made by hand on a machine therefore shows after up to 30 seconds, or at once with Refresh.

### Roles of a project (0.23.3)

A role's `longhall.json` may carry `"project": "<project id>"`. It only groups the role under that project in the panel (a role without it is global and listed under "All projects"); it does not change where the role is delivered and is not part of the delivered file. Set it in the role's details (`POST /api/armory/library/role-project`, admin, with the role's `settingsHash`). In a skill's "WHERE IT GOES" grid every role is a row with one tick that adds the skill to the role's `skills` list or removes it.

### Copies in project folders (0.23.3)

A copy is a folder `<checkout>/.claude/skills/<name>` or `.agents/skills/<name>` that carries the name of a library skill and that Longhall did not write. The panel offers three actions on it: show the differences from the library (`GET /api/armory/library/copy-diff`, text content for files up to 64 KB and 400 KB in total), take the copy into the library (the import with `replace`), and replace it with the library version (`POST /api/armory/library/copy-replace`, admin): the folder is moved into the agent's backup location, never deleted, the machine is added to a link-mode project binding of the skill, and the link appears at the next deploy. The replace is refused, with nothing changed, for a folder tracked in git (keep such a skill in the repository with the mode "Copy in repository"), for a link that points outside the library, and when the skills folder itself is a link. It needs an agent with the feature `library-copy-replace`.

### Built-in roles and layers (0.23.4)

The roles that ship with Longhall are listed in the library's "Built-in" group (`builtin.roles` of `GET /api/armory/library`), read from the machines: prompt, settings, skills, and whether every machine holds the same version. Their files are replaced by every update, so they are never edited in place. "Customize" (`POST /api/armory/library/builtin-customize`) creates a role of the same name in the personal armory with `{"extends": "<role>"}` and binds it to the machines that have the built-in. That layer is an ordinary library role:

- its `ROLE.md` is added after the built-in prompt; with `"replacePrompt": true` in its `longhall.json` the built-in prompt text is left out and only the layer's text is used (skills, agents, hooks and settings of the built-in still apply; agents before 0.23.4 append instead, and the preview says so);
- a skill of the same name in the layer replaces the built-in skill whole (`builtin-skill-copy` copies one into the layer to start from);
- settings in its `longhall.json` (model, effort, title, description) override the built-in ones.

Role files are read and written through `GET` and `POST /api/armory/library/role`, the settings through `POST /api/armory/library/role-settings` (admin, with the hash of what was read). A machine's local addition `~/.config/longhall/roles/<role>.local.md` is appended last on that machine only; it is read and written through `/api/armory/library/role-overlay`, with a backup of the previous file.

### Removing a copy from a project (0.23.4)

`POST /api/armory/project-skills/remove` without `confirm` is a dry run (path, tracked or not, the backup location, the checkout's branch, whether it has other uncommitted changes). With `confirm` the folder is copied to the backup location and removed; for a folder tracked in git the removal is left in the working tree, or committed locally with `"commit": true` (only that path, never pushed). A link or copy that Longhall delivered is refused (`MANAGED`): untick the project in "Where it goes" instead.

### Limits

- The library lives where the personal armory lives and is read and written through that machine's agent: with that machine offline the armory cannot be loaded, and the library cannot be edited or deployed from (an armory on the hub's own disk has no such dependency).
- Not implemented: import from a plain `SKILL.md` URL; editing `directories` records; creating or deleting a skill through the library API (import creates one; remove a skill through the armory file routes after removing its bindings); writing bindings through the dispatcher MCP (sessions propose `bindings.json` instead).
- Team mapping changes do not update `directories` records in `bindings.json`; the check shows the difference.
- The exclude block is shared by all worktrees of a repository. When Longhall has an entry `.claude/skills/<name>` in one worktree and another worktree of the same repository holds a folder of that name that Longhall does not manage, git stops listing that folder in `git status` there. Longhall does not touch it and shows the place as a conflict.
- A project place held back as "loaded once" is decided from the bindings. When the checkout already holds a folder of that name that Longhall does not manage, sessions there see the skill twice; the place carries a note and Visibility shows the duplicate.
- The old Armory > Skills machine switches write node lists, which are refused with `USE_BINDINGS` while bindings are in use: use Where it goes.
- Not verified against live tool sessions: real Claude Code, Codex and Antigravity sessions loading the composed role plugins, the project links and copies. Git import was tested with local repositories only, not with hosted https or ssh remotes.

### API

| Route | Scope | Purpose |
| --- | --- | --- |
| `GET /api/armory/library[?refresh=1]` | `read` | Sections (skills with origin, roles with references, `skillList`, `settingsHash`, agents with `errors`), bindings, source and `sourceNote`, `bindingsFile` (records, errors, notes, `hash`), `deployBlocked`, `derivedBindings`, `projectPlaces` (link and repo rows), `inProjects`, `check` (`stored`, `mappings`, `delivery`), nodes, tools. |
| `POST /api/armory/library/bindings/init` | admin | Use bindings.json: preview, `confirm: true` writes. |
| `POST /api/armory/library/bindings` | admin | Binding ops (`set`, `tool`, `mode`, `remove`, `add`) with `expectHash`. |
| `GET /api/armory/library/skill?section&name` | `read` | A library skill's files, `hash`, `libraryHash`, metadata, origin. |
| `POST /api/armory/library/skill` | admin | Replace a skill's files. |
| `POST /api/armory/library/role-skills` | admin | Add or remove role skill references. |
| `GET /api/armory/library/agent?section&name` | `read` | A library agent: files (`AGENT.md`, `longhall.json`), `hash`, `libraryHash`, metadata, `errors`, origin, and `rendered` per tool (`{file, dir, projectDir, content, contentHash}` or `{error}`). |
| `POST /api/armory/library/agent` | admin | Replace an agent's `AGENT.md` / `longhall.json` (`expectHash`), or create one (`create: true`). |
| `GET /api/armory/library/project-agents[?project]` | `read` | The agents in `.claude/agents` of the registered projects' checkouts on every machine with `library-agents`, with the library section when one is connected. |
| `GET /api/armory/library/pending` | `read` | What a deploy would change on every machine. |
| `POST /api/armory/library/deploy` | admin | Deploy all machines with pending changes. |
| `POST /api/armory/library/import` | admin | Import a skill (project, machine, git) or, with `kind: "agent"`, an agent (project, git). |
| `POST /api/armory/library/connect` | admin | Import a repository skill (or agent, `kind: "agent"`) and bind it in mode `repo`. |
| `GET /api/armory/library/repo/status?project&machine&fetch` | `read` | Repo-mode states of a project. |
| `POST /api/armory/library/repo/prepare` | admin | Prepare a branch (dry run without `confirm`); `kind: "agent"` with `agents` instead of `skills`. |
| `POST /api/armory/library/repo/accept` | admin | Accept a repository version into the library (`kind: "agent"`: `.claude/agents/<name>.md`). |
| `GET /api/armory/library/visibility[?refresh=1&compare=<id>]` | `read` | What sessions see; comparison with a snapshot. |
| `POST /api/armory/library/visibility/snapshot` | admin | Save a snapshot. |
| `GET /api/armory/library/visibility/snapshots` | `read` | List snapshots, newest first. |

`admin` = the user in the panel; every service token (also one with `armory` or `propose`) gets 403. Errors are `{error: {code, message, data?}}`. `bindings.json` is also readable and writable through the existing armory file routes (scope `armory`) and proposable (scope `propose`), with the same validation and mirror.

### MCP

The dispatcher MCP tool `armory` has a read-only action `library`: sections with counts (skills, roles and, from 0.27.0, agents with their bindings and errors), the source (`bindings.json in <armory>` or the node mappings, marked when invalid), bindings, the check, role skill references with their status, project places (link rows and repo rows with their state and a ready branch), and the pending changes (`Waiting for deploy: N change(s) ...`, repository places that need a branch). It has no write action: sessions propose changes (`armory propose`, including `bindings.json`), and the user edits and deploys in the panel.

## MCP servers (0.12.0)

The canon holds each MCP server once, in the Claude Code format, and every enrolled tool gets it in its own format:

```json
// mcp/tracker.json
{ "type": "stdio", "command": "npx", "args": ["-y", "tracker-mcp"], "env": { "TRACKER_TOKEN": "${secret:TRACKER_TOKEN}", "TRACKER_HOME": "~/.tracker" } }
```

```json
// mcp/tracker.longhall.json (optional)
{ "tools": { "except": ["antigravity"] }, "overrides": { "codex": { "startup_timeout_sec": 30, "tools": { "search": { "approval_mode": "approve" } } } } }
```

- A node gets a server when its `nodes/<node>.json` lists it in `mcp` (default none) and the server applies to the tool.
- **Translation** per adapter: Claude Code gets the canon object as it is (`~/.claude.json` `mcpServers`, user scope); Codex gets `command` / `args` / `env` or `url` / `http_headers` in a `[mcp_servers.<name>]` table; Antigravity gets `command` / `args` / `env` or `serverUrl` / `headers`. SSE servers are skipped (with a note) for Codex and Antigravity, which run stdio and streamable HTTP only. `overrides.<tool>` is merged last.
- **Placeholders** are resolved only on the node, at preview and deploy time: `${secret:NAME}` from the node-local secret store, `${env:NAME}` from the agent's environment, a leading `~/` with the node's home. A server whose secret or variable is missing on the node is skipped with the names to add.
- **Writing** is surgical and owned: Longhall changes only the `mcpServers.<name>` entries / `[mcp_servers.<name>]` tables it manages. `~/.claude.json` (large, written live by Claude Code) keeps every other key, its key order and indentation, and is re-read right before the atomic write (the edit is redone if the file changed meanwhile). `config.toml` is never re-serialized: only the line ranges of that server's tables are replaced, so comments, ordering, other servers (`node_repl`, `computer-use`, ...) and Codex's own `[mcp_servers.<name>.tools.<tool>]` approval tables stay byte for byte; a server defined inline (dotted keys, inline table) is refused for that server. A symlinked config file stays a symlink (the real file is written).
- **Ownership**: an identical server already configured is tracked as pre-existing (never removed by Longhall); a different hand-made server with the same name is a **conflict** - the preview shows a per-tool diff, and **Take over** (Armory > MCP, `POST /api/armory/mcp/takeover`) replaces it with the canon (backup first; removing it from the canon later leaves it in place). Removing a server from the canon removes it only where Longhall created it and it is unchanged.
- **Previews** show each server's current and desired object as the file would have it, with every resolved secret shown as its `${secret:NAME}` placeholder and anything else that looks like a credential `[redacted]`.

### Secret store

`${secret:NAME}` values live only on the node, in `~/.config/longhall/secrets.env` (or `$LONGHALL_SECRETS_FILE`): one `NAME=value` per line (a value with spaces, quotes or `#` as a JSON string), `#` comments kept, mode 0600. A file readable by group or others is refused (like ssh keys). Chosen over the macOS keychain because it works the same on a headless Linux hub, needs no unlock prompts for a background agent, and can be backed up or copied like any dotfile; the agent reads it only at preview / deploy / adoption time. The inventory reports its path, state and the secret names - never values.

### Adoption (Claude Code is the master)

Armory > MCP lists, per node and tool, the servers a tool has that the canon does not ("in Claude, not in canon: adopt?"), with whether the same name has the same definition in the other tools. **Adopt into canon** (admin; `POST /api/armory/mcp/adopt {node, tool, name, armory}`, a dry run without `confirm`) asks the node to turn that server into canon:

- credentials move into the node's secret store and become `${secret:<SERVER>_<KEY>}`: env values whose name or value looks like a credential (`*TOKEN*`, `*SECRET*`, `*_KEY`, `*PASSWORD*`, token prefixes, long random strings; a file path is not a credential), every header value (`Bearer <x>` keeps its scheme), token-like arguments and values after secret-named flags, credentials and secret query values in the URL. `secretEnv: [...]` / `allEnv: true` force more env values into the store. A value already stored under a name is reused; a name holding a different value gets `_2`, `_3`, ...;
- paths under the home become `~/...` (the same canon works on a Mac and a Linux hub);
- the tool's own keys become `overrides.<tool>`; the same server in the other tools keeps its own keys as overrides too when its definition is the same (e.g. Codex `startup_timeout_sec`), and is shown as a conflict when it differs;
- the armory gets `mcp/<name>.json` (and `mcp/<name>.longhall.json`), the node selects it in `nodes/<node>.json`. Secret values never reach the armory, the server, its database, the audit log, previews or reports - RPC results carry secret names and states only.

Project-scoped MCP configs (`.mcp.json` in repos, Claude local scope in `~/.claude.json` projects, Codex `<project>/.codex/config.toml`, Antigravity `<project>/.agents/mcp_config.json`) are out of scope for management: the inventory lists them read-only.

## Tool adapters (0.12.0)

Each tool is one module in `agent/src/armory/tools/` implementing `NodeToolAdapter` (`tools/adapter.mts`) plus its entry in `TOOL_META` (`agent/src/armory/toolmeta.mts`: label, rules file, item ids, skills directory, MCP config, built-in skills, agent protocol):

- `home`, `rulesPath`, `skillsDir`, `builtinSkills(ctx)` (static names plus names found on the node), `detect(ctx)`;
- `mcp.path`, `mcp.read(text)` (servers by name), `mcp.write(text, edits)` (surgical, everything else kept), `mcp.show` (display form); translation from and to the canon is in `mcpcanon.mts` (`translate`, `toCanon`, `USER_KEYS`);
- `projectMcp` (read-only project configs) and `inventoryExtra`.

Adding a tool = a new adapter module, its `TOOL_META` entry and its translation in `mcpcanon.mts`; desired state, plan / apply, drift, inventory, the REST API and the panel tabs iterate over the tools generically.

### Antigravity paths (researched for 0.12.0)

From the official docs and the files on a Mac with Antigravity.app installed:

- **Global rules**: `~/.gemini/GEMINI.md` - always-on, no frontmatter; the app and CLI also read `~/.gemini/AGENTS.md`, `~/.gemini/config/AGENTS.md`, `~/.gemini/config/GEMINI.md` and modular `~/.gemini/config/rules/*.md`; the IDE lists `~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md` and `~/.gemini/config/rules/*.md` ([antigravity.google/docs/rules](https://antigravity.google/docs/rules)). Longhall writes `~/.gemini/GEMINI.md`, the one file every surface reads (note: the Gemini CLI reads it too).
- **Global skills**: `~/.gemini/config/skills/<skill-folder>/` - the same in the app, CLI and IDE; the IDE also reads the legacy `~/.gemini/antigravity/skills/` ([antigravity.google/docs/skills](https://antigravity.google/docs/skills), [Authoring Google Antigravity Skills codelab](https://codelabs.developers.google.com/getting-started-with-antigravity-skills)). Built-in skills ship in `~/.gemini/antigravity/builtin/skills` (never touched).
- **MCP**: global `~/.gemini/config/mcp_config.json` (`{"mcpServers": {...}}`; stdio `command` / `args` / `env`, remote `serverUrl` (or `url`) + `headers`, streamable HTTP only - no SSE; optional `disabled`, `enabledTools`, `disabledTools`, `timeoutSeconds`, ...), workspace `<workspace>/.agents/mcp_config.json`, plugin `<plugin-root>/mcp_config.json`; OAuth tokens in `~/.gemini/antigravity/mcp_oauth_tokens.json` ([antigravity.google/docs/mcp](https://antigravity.google/docs/mcp)). On disk the IDE's old `~/.gemini/antigravity/mcp_config.json` is a symlink to the config file after Antigravity's own migration (`~/.gemini/config/.migrated`); the inventory reports it when it is a separate file. Longhall never reads OAuth token files or `~/.gemini/config/config.json`.

## Settings fragments

`settings/*.json` fragments are merged idempotently into `~/.claude/settings.json`. Supported fragment types: `statusLine` (whole key), `env` (per variable), `hooks` (per matcher group of an event), `permissions.allow` and `permissions.deny` (per rule); anything else is rejected.

- Longhall owns only the keys and array entries it added, recorded in the node's ownership manifest; everything else stays untouched, key order included (new keys go to the end of their object; the file's indentation is kept).
- A value the user already had is never owned as "added" and survives the removal of the fragment. A different user value in the way is a conflict and stays, unless the deploy takes it over - then the previous value is remembered and restored when the fragment goes away.
- Removing a fragment removes only what Longhall added (containers it created, such as an empty `deny` array, go too); a file Longhall created is removed when it becomes empty.
- Deploy shows the diff first and backs up the file before writing. Never put secrets in fragments: `env` values in an armory are in git.

## Proposals (0.16.0)

Sessions do not write the armory. A session (dispatcher MCP, tool `armory`, action `propose`) proposes the whole new content of one or more armory files (a rule layer, all files of a skill, a fragment) with a title, a reason and its own name (`source`). The proposal waits in Armory > Proposals; the sidebar shows the number of open proposals next to "Armory" and a notification goes out. Nothing is written until the user accepts it in the panel.

- Token scope `propose` (part of the `dispatcher` preset since 0.16.0; an existing token gets it with `server.mjs service-token <name> --add-scopes propose`, the token itself stays the same). It allows proposing and reading proposals only: accepting and rejecting are admin-only (the panel), and the `armory` scope (direct writes, deploy) is not needed and not given to sessions.
- Each proposed file is validated like a direct write (writable path, JSON, settings fragments, canon MCP, metadata) and remembers the hash of the file at proposal time. A file that changed in the armory since then is a conflict: the panel marks it and shows the diff against the current file, and accepting needs an explicit "Accept and overwrite" (`force`).
- A proposed `bindings.json` is validated against the armory with the proposal's other file changes applied, at proposal and at accept (0.23.1), so a skill and its binding can be proposed together (see [Library](#library-0190-editable-since-0230)).
- Accept writes all files of the proposal at once (one auto-commit when it is on) and records `proposal.accept` in the history; reject records the note. Deploying to the nodes stays a separate step (Layers / Skills > Preview > Deploy).
- REST: `POST /api/armory/proposals {armory, title, reason?, source?, files: [{path, content} | {path, remove: true}]}` (scope `propose`), `GET /api/armory/proposals[?status=open]`, `GET /api/armory/proposals/:id` (diff per file, `conflict`), `POST /api/armory/proposals/:id/accept {note?, force?}` and `.../reject {note?}` (admin). Table `armory_proposals` (schema v4). Events `{type: 'proposal', id, status}`.

## Roles (0.16.29)

A personal armory defines Longhall session roles next to the built-in ones (`builder`, `jarl`):

```
roles/<name>/ROLE.md          role text appended to the Claude Code system prompt (append mode)
roles/<name>/longhall.json    {"extends"?, "skills"? (0.23.0, library references), "description"?, "displayName"?, "persona"?, "title"?, "model"?, "effort"?, "permissionMode"?, "worktree"?, "reportMarker"?, "permissions"?: {"allow"?: [...], "deny"?: [...]}}
roles/<name>/skills/<skill>/  the role's skills (invoked as <name>:<skill>)
```

- **Delivery.** A deploy writes every role of the personal armory (or the ones `nodes/<node>.json` `roles` lists; with `bindings.json` in use, the roles bound to the node, see [Roles with library skills](#roles-with-library-skills)) into the node's Longhall-owned directory `~/.local/state/longhall/armory/roles/<name>/` (item `dir:roles/<name>` in the preview; removed when the armory drops it). The agent lists built-in and armory roles together (`roles.list`, MCP `roles list`, the panel's role pickers, with `source`, `extends`, `chain`, the role's permission rules and an `error` for a role that cannot start). An armory role with the name of a built-in role shadows it.
- **Inheritance (`extends`).** A role inherits the text, skills and settings of its base: the role text is the base's `ROLE.md` followed by its own, skills are the union (a skill of the same name replaces the base's skill as a whole), `allow` and `deny` rules are the union along the chain (a role cannot drop a base's deny rule), and for `model`, `effort`, `permissionMode`, `worktree`, `reportMarker`, `description` the role's own value wins. `extends` with the role's own name means the built-in role of that name (e.g. `roles/jarl/` with `{"extends": "jarl"}` extends the shipped Jarl and keeps the name, so `sessionId: "jarl"` still resolves). A base is looked up among the armory roles first, then the built-in ones; chains are at most 5 roles, a cycle or a missing base makes the role unstartable. A built-in base keeps its hooks and agent: extending `builder` keeps its guard.
- **Names (0.16.30).** `persona` (a character name without diacritics, e.g. `Sindri`) and `title` (the function, e.g. `Builder`) name the role in the panel, the PWA and Android per Settings > Display: `Sindri · Builder` (Norse, default) or `Builder` (English). Inherited along `extends`; see [roles/README.md](../roles/README.md#names-persona-and-function-01630).
- **Launch.** The agent composes one plugin per role at session start or restart under `~/.local/state/longhall/role-plugins/<name>-<hash>/` (content-addressed, private, never changed after it is written): the built-in base's files, the skills of every layer, a generated `plugin.json` and the composed `ROLE.md` (followed by a local overlay `~/.config/longhall/roles/<name>.local.md` when one exists). In agent mode the base agent runs as `<name>:<name>` and the texts after it go into `ROLE.append.md`; a role without a built-in agent always runs in append mode. Running sessions keep their plugin; new sessions and restarts get the current one.
- **Security.** A role never raises permissions above what the dispatcher may do: `permissionMode` is one of `default`, `manual`, `acceptEdits`, `plan`, `auto` (never `dontAsk` or `bypassPermissions`; skip-permissions is not a role setting), an allow rule that would allow every command (`Bash`, `Bash(*)`, `*`) is refused, and an armory role holds only `ROLE.md`, `longhall.json`, `README.md` and `skills/` (no hooks or agents - enforcement belongs in `policies/guards`). These checks run on every armory write and proposal, in the desired state (an invalid role is an error and is not delivered) and again in the agent before a launch. The role's rules join the per-session settings file the agent writes (like a routine's rules); the dispatcher still only names the role. Roles change only through the armory: a session proposes `roles/<name>/...` (`armory propose`), the user accepts it in Armory > Proposals (audited in the history) and deploys it.

## Policies

- **Guards**: `policies/guards/<name>.json` = `{ "event": "PreToolUse", "matcher": "Bash", "script": "<name>.mjs", "timeout": 10 }` with the script next to it. A personal armory installs the script under `~/.local/state/longhall/armory/guards/<armory>/` and owns a `hooks` entry running it; a team armory puts it into the team plugin.
- **Deny rules** and allow rules are settings fragments (`permissions.deny` / `permissions.allow`).
- **Learned approvals**: the `permissions.allow` rules users accumulated through "allow always", collected from every node's user, project and local settings and shown grouped by rule with node, scope and project (Armory > Learned approvals). **Promote** writes the rule into `settings/learned-approvals.json` (deny rules: `settings/deny-rules.json`) of the chosen armory and appends its origin to `policies/learned-approvals.json`; from there it is distributed like any fragment (personal: user settings of its nodes; team: only the team's mapped projects).

## Teams

A team is a team armory plus its members plus directory mappings per node. The team layer (rules, skills, roles, guards, settings fragments and learned approvals) reaches **only sessions in mapped directories, never globally**: a team mapped to `~/dev/acme/**` does not leak into a session in `~/dev/webshop`.

### Delivery mechanism (decision)

Longhall delivers a team as a **Claude Code plugin marketplace with a `directory` source, enabled per project through project-local settings**. Verified against the official docs (code.claude.com/docs: `settings`, `settings-reference`, `plugins/org`, `plugins/marketplace-reference`, `plugins/components`):

- `extraKnownMarketplaces` and `enabledPlugins` are valid in **any** settings file, including `.claude/settings.local.json`; a marketplace source of type `directory` takes `{ "source": "directory", "path": "<marketplace root>" }`, and a plugin listed by a relative path loads straight from that directory.
- `.claude/settings.local.json` is personal to the user and project (kept out of git by Claude Code) and applies to every session in that project (in a git repository it is read at the repository root), so enabling the plugin there scopes it to the mapped project.
- Plugins cannot ship a `CLAUDE.md` ("Claude Code doesn't load a CLAUDE.md at the plugin root") and a plugin's own `settings.json` supports only `agent` and `subagentStatusLine`. So the team **rules** are delivered as plugin context by a `SessionStart` hook that prints `rules.md` (plain stdout of a SessionStart hook is added to the context; it runs on startup, resume, clear and compact), and the team **permission rules and other settings fragments** go into the mapped project's `.claude/settings.local.json` directly, owned by Longhall like user-level fragments.

What Longhall does on a node where the team is mapped:

1. materializes the team marketplace under `~/.local/state/longhall/armory/marketplaces/<team>/` (`.claude-plugin/marketplace.json` named `longhall-<team>`, plugin `plugins/<team>/` with `skills/`, `agents/` from team roles (with `bindings.json` as the source: only the skills and roles bound to the node, see [Library](#library-0190-editable-since-0230)), `guards/`, `hooks/hooks.json` and `rules.md`);
2. for every mapped base directory merges into `<project>/.claude/settings.local.json`: `extraKnownMarketplaces.longhall-<team>` (directory source pointing at step 1), `enabledPlugins["<team>@longhall-<team>"]: true` and the team's settings fragments. Unmapping removes exactly these entries again (a file Longhall created is removed).

Why not the alternatives: `--plugin-dir` reaches only sessions Longhall itself starts (not the user's own terminals) and is not restored by `--resume`; putting team content into the user-level files would make it global; committing `.claude/settings.json` into the team's project repos changes those repos for everyone and needs folder trust for `extraKnownMarketplaces`. Note: `extraKnownMarketplaces` from a project file applies only in a folder the user trusted (interactive trust dialog), so a fresh, untrusted project shows the plugin after the folder is trusted.

Team members **without Longhall** use the same plugin natively: "Build marketplace" (Armory > Teams) writes the marketplace into the team armory (`.claude-plugin/marketplace.json`, `plugins/<team>/`, common layer only); members run `claude plugin marketplace add <team armory clone URL>` once and add `{"enabledPlugins": {"<team>@longhall-<team>": true}}` to `.claude/settings.local.json` of each team project.

Team sharing covers skills, roles, rules, guards / policies and learned approvals. **Future work** (not built): MCP sharing (with `${secret:NAME}`), team routines and shared sessions.

### Members and invitations

Armory > Teams > Invite a member creates a member record (name, email, role `member` / `maintainer` / `owner`) in the team armory's `members.json` and returns generated instructions: what the inviter must grant on the team armory repository (detected from its `origin` remote - CodeCommit IAM policy, GitHub collaborator, GitLab role or a generic step), how the member clones it, how to install Longhall, and how to use only the team plugin without Longhall. Invitations use the **manual access provider**: Longhall changes no permissions anywhere and sends **nothing** (no email, no message, no network call); the invitation event is recorded in `team_invitations`. Providers are adapters (`AccessProvider` with `instructions()` and optional `grant` / `revoke` in `server/src/armory/invite.mts`); a GitHub or CodeCommit provider can be added later. Removing a member removes the record; repository access is revoked by the inviter.

## Interfaces

- Panel: Armory (Library, Inventory, Differences, Layers, Drift, Skills, MCP, Settings, Learned approvals, Teams, Armories, History).
- REST: `/api/inventory`, `/api/inventory/diff`, `/api/armory/...`, `/api/teams/...` ([server/README.md](../server/README.md#api)).
- MCP: tool `armory` (inventory, differences, status, layer_read, layer_write, propose, proposals, preview, deploy with `confirm`, drift, mcp - read-only, library - read-only since 0.23.0).
- CLI: `longhall inventory`, `longhall armory status | preview NODE | deploy NODE... --confirm | drift`.
- REST (0.11.0): `POST /api/armory/nodes/:node/enroll {confirm: true, tool: "codex"}`, `POST /api/armory/nodes/:node/unenroll {tool: "codex"}`, `POST /api/armory/skills/adopt {..., tool: "codex"}`; previews carry `enrolledTools`, `codexMd` and `semanticCodex`, changes carry `tool`.
- REST (0.12.0): `enroll` / `unenroll` / `skills/adopt` take any tool id (`claude`, `codex`, `antigravity`); `GET /api/armory/mcp[?refresh=1]` (canon, per node and tool state, adoptable servers), `POST /api/armory/mcp/adopt {node, tool, name, armory, confirm?, replace?, secretEnv?, allEnv?}` (admin), `POST /api/armory/mcp/takeover {node, tool, name, confirm: true}` (scope `armory`), `POST /api/armory/armories/:name/migrate {confirm?}` (scope `armory`); previews carry `enrolledTools` for every tool, `toolFiles` and `semanticTools`; `/api/armory` carries `tools` (the tool list for the panel).
- Agent RPC (protocol 2, Codex target protocol 3, one canon protocol 4): `inventory.get`, `armory.status`, `armory.preview`, `armory.apply`, `armory.enroll`, `armory.unenroll`, `armory.nodeFiles`, `armory.fs.tree|read|write|remove`, `armory.git`, `armory.mcp.extract` (read-only), `armory.mcp.adopt` (writes the node's secret store) ([architecture.md](architecture.md)).

History of every change and deploy (who, when, what): Armory > History (`armory_history`).

## `longhall/` and `~/.config/longhall/`

The `longhall/` directory of a personal armory mirrors the Longhall user configuration directory `~/.config/longhall/` (or `$LONGHALL_CONFIG_DIR`):

```
longhall/
  agent.json            per machine; use one file per node via copy or nodes/<node>.json (planned)
  server.json           hub configuration without the token
  routines.json         headless routine registry for usage attribution
  machines.json         collector report machines
  weights.json          your calibration overrides
  deploy.env            deploy target
  tunnel.env            laptop tunnel settings
  e2e.env               E2E targets
```

You connect them yourself, either by copying the files or by symlinking:

```bash
ln -s ~/dev/my-armory/longhall/server.json ~/.config/longhall/server.json
ln -s ~/dev/my-armory/longhall/weights.json ~/.config/longhall/weights.json
```

Longhall reads whatever is in `~/.config/longhall/`; it does not care whether a file is a copy or a symlink.

**Secrets are never stored in the armory.** In particular the server token (`token` in `server.json`), the dispatcher's `mcp-token`, service tokens, ssh keys and ntfy credentials stay only in `~/.config/longhall/` (and the server DB) on the machine. Keep a token-free `server.json` in the armory and add the token locally, or keep the token in a separate local file.

## Secrets: `${secret:NAME}`

Armory files reference secrets by name, never by value:

```json
{
  "mcpServers": {
    "tracker": {
      "command": "npx",
      "args": ["-y", "tracker-mcp"],
      "env": { "TRACKER_API_KEY": "${secret:TRACKER_API_KEY}" }
    }
  }
}
```

Placeholders are resolved at install time on the node, from the node-local secret store (`~/.config/longhall/secrets.env`, see [MCP servers](#mcp-servers-0120)), and the resolved values are written only to the node's local files. Resolved values are never committed back to the armory (0.12.0: canon MCP servers in `mcp/<name>.json`, one server object per file).

## Related

- [architecture.md](architecture.md) - user configuration table and contracts.
