# Projects

A **project** is a git repository the sessions work in. Its identity is the git remote: `git@github.com:acme/app.git`,
`ssh://git@github.com/acme/app` and `https://github.com/acme/app` are one project, `github.com/acme/app`. Each machine
has its own checkout of a project, at its own path, or none. Longhall keeps one registry of projects on the hub and
shows them as a map: projects in rows, machines in columns. A folder that has no git remote yet, maybe not even git, can
be a **local project** on one machine (0.23.30) until it gets a remote.

Until 0.17 a machine's folders were a list typed into the installer (`agent.json` `directories`), separately on every
machine. Nothing said that `~/dev/app` on the laptop and `/home/me/dev/app` on the server are the same project, that a
project is missing on a machine, or that a checkout is behind. The registry replaces the hand-written list: the agent's
`directories` are now written by the hub from the registry.

## Model

- **Registry** (hub, kv `projects.registry`):
  - `projects[]`: `id` (normalized remote), `name` (label, editable), `url` (the clone URL), `addedAt`, and per node
    `nodes[node]` = `{ path }` (a chosen checkout) or `{ excluded: true }` (not needed on that machine).
  - `nodes[node]`: `roots` (folders the agent scans for repositories, default `~/dev`) and `folders` (session folders
    without git, kept from the old list so nothing disappears from the session tree).
  - `locals[]` (0.23.30): local projects, `id` (`local:<random>`), `name`, `node`, `path` (in `~` form), `addedAt`.
- **Scan** (agent `projects.scan`): every git repository directly under the roots plus the registered paths, with its
  remote, branch, commits ahead / behind its upstream (as of the last fetch), changed files and, for a worktree, the
  main checkout. Cheap: two git commands per repository, cached for 30 s.
- **State of a project on a machine** (computed by the hub):
  - `ok`: a checkout with the project's remote (the chosen path, or the one found by the scan);
  - `missing`: none found - **Clone** is offered;
  - `cloning`: a clone job runs on the machine;
  - `excluded`: marked as not needed there;
  - `moved`: the chosen path is gone or has another remote;
  - `offline` / `old agent`: the machine cannot answer.
- **The agent's folders** = the paths of the projects present on the machine + its local projects whose folder exists +
  its folders without git. The hub writes
  them with `projects.setDirectories` when they change; the agent keeps them in `agent.json` and uses them at once
  (session tree, sub-projects, external CLAUDE.md imports).
- **First start**: an empty registry is filled from the machines' current `directories`: a folder with a remote becomes
  a project, a folder without one stays a folder without git. Nothing is removed.

## Screen: Projects (`#/projects`)

The sidebar has **Projects** under Board. The page follows the Armory pattern (map, then a workbench for the picked
cell):

- **Toolbar**: the count, help, **Add project**, **Add machine**, Refresh.
- **Map**: one row per project (name, remote, sessions now); one column per machine (online dot, the folders it
  scans). A cell shows one mark and the facts: a green check with the path and git chips (branch, ↑ not pushed,
  ↓ behind, ● changed files); **Clone** in a missing cell; a spinner while cloning; a dash for "not needed here"; an
  amber mark for a moved checkout. A machine with missing projects has **Clone N missing** in its header - the first
  thing to do after adding a machine.
- **Workbench** under the map, linked to the picked cell: path, remote, branch and status in words, worktrees, sessions
  on that machine, and the actions: Clone (target path editable, default `<root>/<repo>`), Not needed here / Needed
  here, Use another checkout (when the scan found several), New session here, Rename, Remove from Longhall (files are
  never touched).
- **Found on the machines**: repositories with a remote that is not a project yet, with **Add** (and Add all).
  Repositories without a remote are listed as "add a remote to make it a project".
- **Folders without git**: the remaining session folders per machine, removable. A folder, and a repository without a
  remote, can be made a local project from here (0.23.30).

## Local projects (0.23.30)

A local project is a folder on one machine that is not a git checkout with a remote: notes, a prototype, a project
that gets git later or never. It is a row of the map like a project, marked **local**, with a cell on its machine only
(the folder, and git facts if it is a repository: branch, changed files, "no remote"). Its folder is one of the
machine's session folders, so its sessions are grouped in the sidebar.

- **Add project** asks first: **From a git remote** (as before) or **Local folder**. Local folder: the machine (online
  machines whose agent has `local-projects`), then
  - **Choose an existing folder**: a folder picker that lists the folders of the machine's home directory one level at
    a time (the agent's `projects.dirs`), or a typed path; the folder that is open is the one added;
  - **Create a new folder**: a parent folder (the picker, default the first scanned folder, `~/dev`) and a name; the
    agent creates it like `mkdir -p`. An existing empty folder is accepted, a folder with something in it is refused
    (choose it as an existing folder). **Run git init** (optional) makes it a repository without a remote.
  - **Name**: shown in Longhall, the folder's name by default.
- **Folders without git** and **repositories without a remote** can be made local projects in one click; a folder
  that becomes a local project leaves the folders without git.
- **Workbench** of a local project: the folder, git in words, sessions; **New session here**, **Rename**, **Remove from
  Longhall** (the folder stays on disk as it is) and **Add git remote**: a remote URL, validated like a project's (the
  same `normalizeRemote`). On the machine the agent runs `git init` if the folder is not a repository yet and
  `git remote add origin <url>`; nothing is committed, fetched or pushed. An origin that is already the same remote is
  kept, another origin is refused. The local project then becomes a regular project keyed by the remote, with this
  folder as its checkout on that machine (when the remote is already a project, the folder becomes that project's
  checkout there). The other machines show it as missing and can clone it once it has been pushed.
- A local project whose repository already has a remote (added by hand) shows it and offers **Make it a project**,
  which takes that remote.
- Every folder Longhall lists, creates or gives a remote must be inside the machine's home directory (symbolic links
  resolved). A folder that disappeared shows "Folder gone" and is no longer a session folder; an offline machine or an
  older agent shows the row without actions.

Agent methods (feature `local-projects`): `projects.dirs {path, hidden}` (read), `projects.mkdir {path, gitInit}` and
`projects.addRemote {path, url}` (writes); `projects.scan` takes `local` (paths) and reports whether each folder exists.
Hub routes: `GET /api/projects/dirs?node=&path=`, `POST /api/projects/local/add {node, path, name?, create?, gitInit?}`,
`/api/projects/local/update {id, name}`, `/api/projects/local/remove {id}`, `/api/projects/local/remote {id, url?}`.

## Adding a machine

**Add machine** opens the existing bootstrap dialog (ssh, agent install). When the agent connects, the new column
appears with every project missing and **Clone N missing** in its header; the dialog's last step links to it. The
folders scanned on the new machine default to `~/dev` and can be changed in its column header.

## Cloning

`projects.clone {url, path}` starts `git clone -- <url> <path>` on the machine as a job (`projects.jobs` reports it):
non-interactive (`GIT_TERMINAL_PROMPT=0`, ssh `BatchMode`, a host key seen for the first time is accepted), with the
machine's own git credentials and ssh keys. The URL must be `https://`, `ssh://` or `user@host:path`; the target must be
inside the home directory and must not exist. A failed clone shows git's message in the cell and in the workbench.

## Project skills

The skills in `.claude/skills` of each project are shown, edited and copied across the machines in Armory > Skills
(0.18.0, see [Armory: project skills](armory.md#project-skills-0180)).

### Library skills in a project (0.23.0)

A skill from the armory library can be bound to a project in Armory > Library (a binding with a `project` target, which
names the project by its registry id). It reaches the machines through each machine's checkout of the project, so a
project must be in the registry and checked out on a machine before anything happens there.

- **Local link** (mode `link`): the deploy puts the skill into every checkout and worktree of the project on the bound
  machines, without git: a symbolic link in `.claude/skills/<name>` for Claude Code and a copy in `.agents/skills/<name>`
  for Codex and Antigravity. The entries are listed in the repository's `.git/info/exclude`, so they do not show in
  `git status`, and Longhall changes only the entries it wrote. See
  [Armory: project targets, mode link](armory.md#project-targets-mode-link).
- **In the repository** (mode `repo`): the skill is kept as ordinary files in `.claude/skills/<name>` of the repository,
  with `.claude/skills/.library.json` recording the library version. A deploy never writes it; on request Longhall
  prepares a branch with one commit in a separate worktree, and you push and merge it. Longhall never pushes, merges or
  touches the main checkout. See [Armory: project targets, mode repo](armory.md#project-targets-mode-repo).

A cell in the state `missing`, `cloning` or `moved` has no usable checkout, so library skills are not placed there (and
what Longhall placed earlier stays as it is).

## Permissions

Reading the registry is open to the dispatcher (MCP) and the panel. Changing it, cloning and writing a machine's folders
are panel-only (admin) and go to the audit log. The same holds for local projects (0.23.30): the folder picker, creating
a folder and adding a git remote are panel-only routes; `projects.mkdir` and `projects.addRemote` are audited writes
that a service token cannot call even through the hub (`SERVICE_FORBIDDEN`), and a password in a remote URL is masked
in the audit log.
