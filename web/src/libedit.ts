// Armory > Library editing (0.23.0, slice W2): every pure function behind the Library's controls. The ops each control
// posts to POST /api/armory/library/bindings, the hash each write sends, the role reference strings, the place state
// chips of a project cell (B3 link places, B4 repository places), the pending list mapped to rows and to the deploy
// drawer, the import / connect / prepare / accept previews and bodies, and the SKILL.md editor payload. No React, no
// fetch: unit tests in web/test/libedit.test.ts (`node --test` runs it as it is, hence the .ts import).
import { isSourceNote, readableNote, refsToSkill, repoRefsToSkill, type Binding, type Copy, type GridCell, type GridRow, type ItemKind, type LibraryData, type LibRole, type ProjectAgent, type ProjectPlace, type RoleSkillTarget } from './library.ts';

export type Tool = 'claude' | 'codex' | 'antigravity';
export type Mode = 'link' | 'repo';
export interface ItemRef { section: string; kind: ItemKind; name: string }
export type OpTarget = { type: 'all' } | { type: 'project'; project: string; mode?: Mode };
export type BindingOp =
  | { op: 'set'; item: ItemRef; target: OpTarget; machine: string; on: boolean }
  | { op: 'tool'; item: ItemRef; tool: string; on: boolean }
  | { op: 'mode'; item: ItemRef; project: string; mode: Mode }
  | { op: 'remove'; id: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TOOL_LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const toolName = (id: string) => TOOL_LABELS[id] || id;
type Tone = 'ok' | 'wait' | 'info' | 'bad' | '';

// ---------- can the Library edit where things go? ----------

export const USE_BINDINGS_LINE = 'Where skills and roles go is edited in bindings.json: press "Use bindings.json" above to start editing here.';

/**
 * Writes that change bindings.json (the grid, tools, project rows, Connect to library) need it as the source: the hub
 * refuses them with NO_BINDINGS otherwise. Skill files, role skill lists and imports do not depend on it.
 */
export function bindingsEditable(lib: Pick<LibraryData, 'source' | 'sourceReason' | 'bindingsFile'>): { ok: boolean; note: string | null } {
  if (lib.source === 'bindings' && lib.bindingsFile?.hash) return { ok: true, note: null };
  if (lib.source === 'bindings') return { ok: false, note: 'bindings.json cannot be read as a file now: reload the library.' };
  if (lib.sourceReason === 'agent-too-old') return { ok: false, note: 'Where skills and roles go is edited in bindings.json, which needs the agent that holds the private section to be upgraded first.' };
  if (lib.sourceReason === 'no-personal') return { ok: false, note: 'Where skills and roles go is edited in bindings.json, which needs a private section.' };
  if (!lib.source) return { ok: false, note: 'This hub does not edit the library yet: upgrade it first.' };
  return { ok: false, note: USE_BINDINGS_LINE };
}

/** expectHash of POST /api/armory/library/bindings and /connect: bindingsFile.hash (null = cannot write). */
export const bindingsHash = (lib: Pick<LibraryData, 'bindingsFile'>): string | null => lib.bindingsFile?.hash || null;

/** The body of POST /api/armory/library/bindings. */
export const bindingsBody = (lib: Pick<LibraryData, 'bindingsFile'>, ops: BindingOp[]) => ({ expectHash: bindingsHash(lib), ops });

// ---------- WHERE IT GOES ops ----------

export const itemRef = (section: string, kind: ItemKind, name: string): ItemRef => ({ section, kind, name });

/** The target of a grid row as an op target (directories rows come from team mappings and are not edited here). */
export function rowTarget(row: Pick<GridRow, 'type' | 'project'>): OpTarget | null {
  if (row.type === 'all') return { type: 'all' };
  if (row.type === 'project' && row.project) return { type: 'project', project: row.project };
  return null;
}

/** Tick / untick one cell: a single `set` op (no mode: the hub keeps the mode of the project's records). */
export function cellOps(item: ItemRef, row: Pick<GridRow, 'type' | 'project'>, machine: string, on: boolean): BindingOp[] {
  const target = rowTarget(row);
  return target ? [{ op: 'set', item, target, machine, on }] : [];
}

/** "Add project": one `set` per chosen machine, with the chosen mode (the new record takes it). */
export function addProjectOps(item: ItemRef, project: string, mode: Mode, machines: string[]): BindingOp[] {
  return machines.map(machine => ({ op: 'set', item, target: { type: 'project', project, mode }, machine, on: true }));
}

export const modeOps = (item: ItemRef, project: string, mode: Mode): BindingOp[] => [{ op: 'mode', item, project, mode }];
export const toolOps = (item: ItemRef, tool: string, on: boolean): BindingOp[] => [{ op: 'tool', item, tool, on }];
/** Remove a whole row: one `remove` per record of that row. */
export const removeRowOps = (row: Pick<GridRow, 'ids'>): BindingOp[] => row.ids.map(id => ({ op: 'remove', id }));

export const MODE_TEXT: Record<Mode, { label: string; chip: string; line: string }> = {
  link: { label: 'Local link', chip: 'local link', line: 'Longhall links the skill into the checkout on each machine and keeps it out of git. A deploy updates it at once, also in worktrees.' },
  repo: { label: 'Copy in repository', chip: 'in repo', line: 'Real files in .claude/skills, committed to the repository, so people without Longhall get them through git. A library change becomes a branch to merge; Longhall never pushes.' },
};

/** 0.27.0: the same modes for an agent: single files per tool instead of a skill folder. */
export const AGENT_MODE_TEXT: Record<Mode, { label: string; chip: string; line: string }> = {
  link: { label: 'Local link', chip: 'local link', line: 'Longhall writes the agent file for each tool into the checkout on each machine and keeps it out of git. A deploy updates it at once, also in worktrees.' },
  repo: { label: 'Copy in repository', chip: 'in repo', line: 'Real files in .claude/agents, .codex/agents and .agents/agents, committed to the repository, so people without Longhall get them through git. A library change becomes a branch to merge; Longhall never pushes.' },
};
export const modeText = (kind: ItemKind) => kind === 'agent' ? AGENT_MODE_TEXT : MODE_TEXT;

/** Mode of a project row from its records: one mode, or "mixed" when the records differ. */
export function rowMode(lib: Pick<LibraryData, 'bindings'>, ids: string[]): Mode | 'mixed' | null {
  const modes = [...new Set(lib.bindings.filter(b => ids.includes(b.id) && b.target.type === 'project').map(b => ((b.target as { mode?: Mode }).mode) || 'link'))];
  return modes.length === 0 ? null : modes.length === 1 ? modes[0] : 'mixed';
}

/** Registered projects that are not a row of this item yet (the "Add project" choices), by name. */
export function projectChoices(projects: { id: string; name: string }[], rows: Pick<GridRow, 'project'>[]): { id: string; name: string }[] {
  const shown = new Set(rows.map(r => r.project).filter(Boolean));
  return projects.filter(p => !shown.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- the cells of the grid ----------

export interface PlaceChip { state: string; label: string; tone: Tone; reason: string | null; loud: boolean; node: string; project: string; mode: Mode }

const PLACE_TONE: Record<string, Tone> = {
  linked: 'ok', pending: 'wait', conflict: 'bad', drift: 'bad', 'loaded once': 'info', 'old agent': 'wait', 'no checkout': '', 'unknown project': 'bad',
  offline: '', 'not delivered': '', error: 'bad', 'in sync': 'ok', 'library newer': 'wait', 'branch ready': 'info', 'changed in repo': 'bad', 'not in repo': 'wait',
};
/** States whose reason is shown as a line under the grid, not only in a tooltip (the user has to act on them). */
const LOUD = new Set(['conflict', 'drift', 'unknown project', 'error', 'changed in repo']);

export function placeChip(r: Pick<ProjectPlace, 'state' | 'reason' | 'node' | 'project' | 'mode'>): PlaceChip {
  return { state: r.state, label: r.state, tone: PLACE_TONE[r.state] ?? '', reason: r.reason, loud: LOUD.has(r.state), node: r.node, project: r.project, mode: r.mode || 'link' };
}

/**
 * 0.27.0: a place row belongs to an agent or to a skill (or role) of the same name: an agent's places are only the rows
 * of kind "agent", a skill's places never are (a skill and an agent may share a name in one section).
 */
const ofKind = (p: Pick<ProjectPlace, 'kind'>, kind: ItemKind = 'skill') => (p.kind === 'agent') === (kind === 'agent');

/** The place rows of one item for one project (and machine). */
export function placesOf(lib: Pick<LibraryData, 'projectPlaces'>, section: string, name: string, project: string, node?: string, kind: ItemKind = 'skill'): ProjectPlace[] {
  return (lib.projectPlaces || []).filter(p => p.section === section && p.name === name && p.project === project && (!node || p.node === node) && ofKind(p, kind));
}

export interface CellModel {
  checked: boolean; editable: boolean; covered: boolean; chips: PlaceChip[];
  /** data-state of the cell: bound, covered (by All projects, not bound here), none */
  state: 'bound' | 'covered' | 'none';
  /** the accessible name: row, machine and state, e.g. "app on alpha: ticked, linked" */
  label: string;
}

/**
 * One cell of WHERE IT GOES: ticked or not, covered by All projects (shown as covered, not as a second tick), the place
 * chips of a project cell, and the accessible name. `canEdit` = bindings.json is the source; a directories row (team
 * mapping) is never edited here.
 */
export function cellModel(lib: Pick<LibraryData, 'projectPlaces'>, item: ItemRef, row: Pick<GridRow, 'type' | 'project' | 'label'>, machine: string, cell: GridCell, canEdit: boolean): CellModel {
  const chips = row.type === 'project' && row.project ? placesOf(lib, item.section, item.name, row.project, machine, item.kind).map(placeChip) : [];
  const state = cell.bound ? 'bound' : cell.covered ? 'covered' : 'none';
  const words = [cell.bound ? 'ticked' : cell.covered ? 'covered by All projects' : 'not ticked', ...(cell.bound && cell.covered && !chips.length ? ['covered by All projects'] : []), ...chips.map(c => c.label)];
  return { checked: cell.bound, editable: canEdit && row.type !== 'directories', covered: cell.covered, chips, state, label: `${row.label} on ${machine}: ${words.join(', ')}` };
}

/** Place states whose reason must be readable without hovering: one line each, under the grid. */
export function loudPlaces(lib: Pick<LibraryData, 'projectPlaces'>, section: string, name: string, kind: ItemKind = 'skill'): { key: string; text: string; tone: Tone }[] {
  return (lib.projectPlaces || []).filter(p => p.section === section && p.name === name && ofKind(p, kind) && LOUD.has(p.state)).map(p => ({
    key: `${p.binding}|${p.node}`, tone: PLACE_TONE[p.state] ?? '',
    text: `${p.projectName || p.project.split('/').pop()} on ${p.node}: ${p.state}${p.reason ? ` (${p.reason})` : ''}`,
  }));
}

const LOADED_ONCE_TEXT = 'Already delivered through All projects on that machine, so the project gets no second copy.';

/**
 * Every note the hub attaches to a project place, whatever its state (a "loaded once" place included): the row's
 * `notes` (or its one-line `note`), each folder's `notes`, a folder reason or a "loaded once" reason that says more than the usual line, and the
 * repository's `notes`. Loud states already get their reason as a line (loudPlaces), so it is not repeated here.
 */
export function placeNotes(lib: Pick<LibraryData, 'projectPlaces'>, section: string, name: string, kind: ItemKind = 'skill'): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  for (const p of lib.projectPlaces || []) {
    if (p.section !== section || p.name !== name || !ofKind(p, kind)) continue;
    const said = new Set([LOADED_ONCE_TEXT, LOUD.has(p.state) ? p.reason : null].filter(Boolean) as string[]);
    const notes: string[] = [];
    const add = (x: string | null | undefined) => { const t = (x || '').trim(); if (t && !said.has(t) && !notes.includes(t)) notes.push(t); };
    if (p.state === 'loaded once') add(p.reason);
    for (const n of p.notes || []) add(n);
    for (const pl of p.places || []) {
      for (const n of pl.notes || []) add(n);
      if (pl.state === 'skipped' && pl.reason !== p.reason) add(pl.reason);
    }
    // the hub's one-line `note` joins the folders' notes: used only when the folders carry none
    if (p.note && !(p.places || []).some(pl => pl.notes?.length)) add(p.note);
    for (const n of p.repo?.notes || []) add(n);
    const where = `${p.projectName || p.project.split('/').pop()} on ${p.node}`;
    notes.forEach((n, i) => out.push({ key: `${p.binding}|${p.node}|${i}`, text: `${where}: ${n}` }));
  }
  return out;
}

// ---------- TOOLS ----------

/** Tools a skill's longhall.json allows (`tools.only` / `tools.except`); no meta = every tool. */
export function allowedTools(meta: any, all: string[] = Object.keys(TOOL_LABELS)): string[] {
  const t = meta?.tools;
  if (t && Array.isArray(t.only)) return all.filter(x => t.only.includes(x));
  if (t && Array.isArray(t.except)) return all.filter(x => !t.except.includes(x));
  return all;
}

export interface ToolSwitchModel { id: string; label: string; on: boolean; disabled: boolean; why: string }
/**
 * One switch per tool: on when a binding delivers it. Locked: bindings.json is not the source, nothing is bound yet,
 * longhall.json leaves the tool out (only while it is off), or it is the last tool on (the hub refuses that).
 */
export function toolSwitchModels(switches: { id: string; label: string; on: boolean; machines: string[] }[], allowed: string[] | null, hasBindings: boolean, canEdit = true, noun = 'skill'): ToolSwitchModel[] {
  const onCount = switches.filter(t => t.on).length;
  return switches.map(t => {
    const excluded = !!allowed && !allowed.includes(t.id) && !t.on;
    const last = t.on && onCount === 1;
    const why = excluded ? `longhall.json of this ${noun} leaves ${t.label} out` : !hasBindings ? 'Tick a machine in WHERE IT GOES first'
      : last ? `${t.label} is the only tool: untick the machines instead` : t.on ? `Delivered on ${t.machines.join(', ')}` : 'Not delivered';
    return { id: t.id, label: t.label, on: t.on, disabled: !canEdit || excluded || !hasBindings || last, why };
  });
}

// ---------- repository places (B4) ----------

/** Repository places of an item (mode repo), with what can be done on each: prepare a branch, accept the repo copy. */
export function repoPlaces(lib: Pick<LibraryData, 'projectPlaces'>, section: string, name: string, kind: ItemKind = 'skill') {
  return (lib.projectPlaces || []).filter(p => p.section === section && p.name === name && p.mode === 'repo' && ofKind(p, kind)).map(p => ({
    key: `${p.binding}|${p.node}`, row: p, chip: placeChip(p),
    canPrepare: ['library newer', 'not in repo', 'changed in repo'].includes(p.state),
    canAccept: p.state === 'changed in repo' || (p.state === 'not in repo' && /accept it into the library/.test(p.reason || '')),
    acceptFrom: /working tree/.test(p.reason || '') ? 'worktree' as const : 'default' as const,
    branch: p.repo?.branch && !p.repo.branch.merged ? p.repo.branch : null,
  }));
}

/** Body of POST /api/armory/library/repo/prepare; the confirm sends the branch name the preview returned, so the branch
 * created is the one the user saw (the agent picks a new name on every call without it). */
export const prepareBody = (project: string, machine: string, skills: string[], confirm = false, branch?: string | null, kind: ItemKind = 'skill') =>
  ({ project, machine, ...(kind === 'agent' ? { kind: 'agent', agents: skills } : { skills }), ...(confirm && branch ? { branch } : {}), ...(confirm ? { confirm: true } : {}) });
export const acceptBody = (project: string, machine: string, section: string, name: string, from: 'worktree' | 'default', confirm = false, kind: ItemKind = 'skill') =>
  ({ project, machine, name, section, from, ...(kind === 'agent' ? { kind: 'agent' } : {}), ...(confirm ? { confirm: true } : {}) });

export interface PreparePreview {
  project: string; projectName: string | null; machine: string; path: string; dryRun: boolean; refused: string | null; detail: string | null;
  branch: string | null; worktree: string | null; base: string | null; baseCommit: string | null;
  skills: { name: string; section: string; hash: string; files: number; change: string; added: string[]; removed: string[]; changed: string[] }[];
  /** 0.27.0: the same list for an agent prepare (kind "agent") */
  agents?: PreparePreview['skills'];
  written: boolean; commit?: string; pushed?: boolean; files?: string[]; instruction?: string;
}
const CHANGE_WORD: Record<string, string> = { add: 'added to the repository', update: 'updated', marker: 'marker only (the files are the same)', none: 'no change' };
export function prepareModel(p: PreparePreview) {
  const items = p.skills?.length ? p.skills : p.agents || [];
  return {
    where: `${p.projectName || p.project} on ${p.machine} (${p.path})`,
    branch: p.branch, worktree: p.worktree, base: p.base ? `${p.base}${p.baseCommit ? ` (${shortHash(p.baseCommit)})` : ''}` : null,
    // an agent prepare lists files as paths and may carry no added / removed / changed lists
    skills: items.map(s => ({ name: s.name, text: `${s.name} (${s.section}): ${CHANGE_WORD[s.change] || s.change || "to be written"}`, files: s.added || s.removed || s.changed ? diffText({ added: s.added || [], removed: s.removed || [], changed: s.changed || [] }) : '' })),
    refused: p.refused ? `${p.refused}${p.detail ? `: ${p.detail}` : ''}` : null,
    canConfirm: !p.refused && items.some(s => s.change !== 'none'),
    commit: p.commit || null, instruction: p.instruction || null, files: p.files || [],
  };
}

export interface AcceptPreview {
  project: string; projectName: string | null; machine: string; name: string; section: string; from: 'worktree' | 'default'; path: string;
  base: string | null; hash: string; libraryHash: string; same: boolean; added: string[]; removed: string[]; changed: string[]; written: boolean; commit: any; paths?: string[];
}
export function acceptModel(a: AcceptPreview, noun = 'skill') {
  const where = a.from === 'default' ? (a.base || 'the default branch') : 'the working tree';
  return {
    title: `Accept ${a.name} from ${a.projectName || a.project} into ${a.section}`,
    from: `${where} of ${a.path} on ${a.machine}`,
    same: a.same, diff: a.same ? 'The repository copy is the same as the library: nothing to accept.' : `From the library ${noun} to the repository copy: ${diffText(a)}.`,
    canConfirm: !a.same,
  };
}

// ---------- roles ----------

/** The reference a role gets for a library skill ("<section>/<name>") or a project skill ("repo:<projectId>/<name>"). */
export const roleRef = (section: string, name: string) => `${section}/${name}`;
export const repoRef = (project: string, name: string) => `repo:${project}/${name}`;

/** Body of POST /api/armory/library/role-skills (expectHash = the role's settingsHash). */
export function roleSkillsBody(section: string, role: Pick<LibRole, 'name' | 'settingsHash'>, change: { add?: string[]; remove?: string[] }) {
  return { section, role: role.name, ...(change.add?.length ? { add: change.add } : {}), ...(change.remove?.length ? { remove: change.remove } : {}), expectHash: role.settingsHash ?? '' };
}

/** Roles (any section) that do not list the skill yet: the "Add to role" choices (value = "<section>/<role>"). */
export function roleChoices(lib: Pick<LibraryData, 'sections'>, section: string, name: string): { value: string; section: string; role: LibRole; label: string }[] {
  const many = lib.sections.length > 1;
  return lib.sections.flatMap(s => s.roles.filter(r => !refsToSkill(lib, r, section, name).length).map(role => ({ value: `${s.id}/${role.name}`, section: s.id, role, label: many ? `${s.title} / ${role.name}` : role.name })));
}

/**
 * The "Add skill" choices of a role: library skills it does not list yet (value "<section>/<name>"), then skills that
 * live in project repositories (value "repo:<projectId>/<name>", one per project).
 */
export function skillChoices(lib: Pick<LibraryData, 'sections' | 'inProjects'>, role: Pick<LibRole, 'skillList'>): { value: string; label: string; group: 'library' | 'project' }[] {
  const list = new Set(role.skillList || []);
  const lib1 = lib.sections.flatMap(s => s.skills.filter(k => !refsToSkill(lib, role, s.id, k.name).length).map(k => ({ value: roleRef(s.id, k.name), label: `${s.title} / ${k.name}`, group: 'library' as const })));
  const repo = (lib.inProjects || []).flatMap(p => p.skills.map(k => ({ value: repoRef(p.id, k.name), label: `${p.name} (project) / ${k.name}`, group: 'project' as const }))).filter(x => !list.has(x.value));
  return [...lib1, ...repo];
}

// ---------- role rows and the role's project (0.23.3, C1) ----------

/** The reference a role row adds: "<section>/<name>" for a library skill, "repo:<project>/<name>" for a repository skill. */
export const targetRef = (t: RoleSkillTarget) => t.kind === 'library' ? roleRef(t.section, t.name) : repoRef(t.project, t.name);

/**
 * Body of POST /api/armory/library/role-skills for ticking (on) or unticking a role row. Built from the newest library
 * view at send time: the role's current settingsHash and the exact strings of its list that name the skill. Null when
 * the role is gone or there is nothing to change.
 */
export function roleRowBody(lib: Pick<LibraryData, 'sections'>, roleSection: string, roleName: string, target: RoleSkillTarget, on: boolean) {
  const role = lib.sections.find(s => s.id === roleSection)?.roles.find(r => r.name === roleName);
  if (!role) return null;
  const refs = target.kind === 'library' ? refsToSkill(lib, role, target.section, target.name) : repoRefsToSkill(role, target.project, target.name);
  if (on) return refs.length ? null : roleSkillsBody(roleSection, role, { add: [targetRef(target)] });
  return refs.length ? roleSkillsBody(roleSection, role, { remove: refs }) : null;
}

/** Body of POST /api/armory/library/role-project ("" or null = a global role). */
export function roleProjectBody(section: string, role: Pick<LibRole, 'name' | 'settingsHash'>, project: string | null) {
  return { section, role: role.name, project: project || null, expectHash: role.settingsHash ?? '' };
}

export const ROLE_PROJECT_HELP = "A project role is listed under its project in every skill's table. It does not change where the role is delivered.";

/** Choices of the role's Project control: "Global (no project)", the registered projects by name, and an unknown current id. */
export function roleProjectChoices(projects: { id: string; name: string }[] | null, current: string | null | undefined, currentName?: string | null): { value: string; label: string; unknown?: boolean }[] {
  const list = [...(projects || [])].sort((a, b) => a.name.localeCompare(b.name)).map(p => ({ value: p.id, label: p.name }));
  const out: { value: string; label: string; unknown?: boolean }[] = [{ value: '', label: 'Global (no project)' }, ...list];
  if (current && !list.some(p => p.value === current)) out.push({ value: current, label: projects ? `${currentName || current} (not registered)` : currentName || current, unknown: !!projects });
  return out;
}

// ---------- copies of a library skill in project folders (0.23.3, C1) ----------

export const COPY_HELP = 'A folder in the project that Longhall did not write.';
export const TAKE_WARNING = 'Every place that gets this skill will receive this version at the next deploy.';
export const COPY_STATE_TEXT: Record<Copy['state'], string> = { same: 'same as library', differs: 'differs from library', link: 'link' };

/** The data-testid key of a copy: "<projectId>-<machine>-<dir>". */
export const copyKey = (c: Pick<Copy, 'projectId' | 'node' | 'dir'>) => `${c.projectId}-${c.node}-${c.dir}`;

export interface CopyActions { diff: boolean; take: boolean; replace: boolean }
/**
 * The actions a copy offers, only those that apply: a copy that differs can be compared, taken into the library or
 * replaced by the library version; a copy that is the same (or a link) can only be replaced, to stop having a separate
 * copy. Whether the hub allows a replace (tracked in git, a foreign link) is told by its dry run.
 */
export function copyActions(c: Pick<Copy, 'state' | 'link'>): CopyActions {
  if (c.state === 'differs' && !c.link) return { diff: true, take: true, replace: true };
  return { diff: false, take: false, replace: true };
}

/** GET /api/armory/library/copy-diff for one copy. */
export function copyDiffUrl(section: string, name: string, c: Pick<Copy, 'projectId' | 'node' | 'dir'>): string {
  const q = new URLSearchParams({ section, name, project: c.projectId, machine: c.node, dir: c.dir });
  return `/api/armory/library/copy-diff?${q.toString()}`;
}

/** "Take this version into the library": the import route from the project folder, replacing the library skill. */
export function copyTakeBody(section: string, name: string, c: Pick<Copy, 'projectId' | 'node' | 'dir'>, confirm = false, kind: 'skill' | 'agent' = 'skill') {
  if (kind === 'agent') return { kind: 'agent', from: { type: 'project', project: c.projectId, machine: c.node, name }, section, replace: true, ...(confirm ? { confirm: true } : {}) };
  return { from: { type: 'project', project: c.projectId, machine: c.node, dir: c.dir, name }, section, replace: true, ...(confirm ? { confirm: true } : {}) };
}

/** "Replace with the library version": POST /api/armory/library/copy-replace (expectHash = bindingsFile.hash). */
export function copyReplaceBody(lib: Pick<LibraryData, 'bindingsFile'>, section: string, name: string, c: Pick<Copy, 'projectId' | 'node' | 'dir'>, confirm = false) {
  return { section, name, project: c.projectId, machine: c.node, dir: c.dir, ...(confirm ? { confirm: true } : {}), expectHash: bindingsHash(lib) };
}

export interface CopyReplacePreview {
  dryRun?: boolean; refused: string | null; copy?: { path: string; tracked: boolean; hash: string | null } | null; backup?: string | null;
  binding?: { result: string; summary: string } | null; next?: string | null; written?: boolean; hash?: string; library?: LibraryData;
}
/** The dry run of a replace as the copy row shows it, and whether it can be confirmed. */
export function copyReplaceModel(p: CopyReplacePreview) {
  const tracked = !!p.copy?.tracked || /tracked in git/i.test(p.refused || '');
  return {
    refused: p.refused || null, tracked,
    move: p.copy?.path ? `${p.copy.path} is moved to ${p.backup || 'the backup folder'} (never deleted).` : p.backup ? `The copy is moved to ${p.backup} (never deleted).` : null,
    binding: p.binding?.summary || null, next: p.next || null,
    canConfirm: !p.refused,
  };
}

/** The preview of "Take this version into the library": what changes in the library skill, the warning, confirm. */
export function copyTakeModel(p: ImportPreview) {
  const change = !p.exists ? `${p.name} is added to ${p.section}.` : p.same ? `The copy is the same as the library skill: nothing changes in the library.` : `In the library skill: ${diffText(p.diff)}.`;
  const refused = p.refused && !(p.exists && !p.same) ? p.refused : null;
  return { change, warning: TAKE_WARNING, refused, licence: p.licence?.warning || null, canConfirm: !refused && !(p.exists && p.same), summary: `${plural(p.count, 'file')}, ${bytesText(p.bytes)}` };
}

// ---------- the copy diff and a small line diff ----------

export interface CopyDiffFile { path: string; state: 'same' | 'changed' | 'only-library' | 'only-copy'; text: boolean; library?: string; copy?: string }
export interface CopyDiff {
  library: { hash: string; files: number }; copy: { hash: string; files: number; tracked: boolean; path: string };
  same: boolean; files: CopyDiffFile[]; truncated: boolean;
}
export const FILE_STATE_TEXT: Record<CopyDiffFile['state'], string> = { same: 'same', changed: 'changed', 'only-library': 'only in the library', 'only-copy': 'only in the copy' };

export interface DiffLine { t: ' ' | '-' | '+'; text: string; a: number | null; b: number | null }
export type DiffPart = { kind: 'lines'; lines: DiffLine[] } | { kind: 'skip'; count: number };

const splitLines = (s: string) => { const xs = s.split(/\r?\n/); if (xs.length && xs[xs.length - 1] === '') xs.pop(); return xs; };
/** Largest middle part (lines x lines) diffed line by line; anything larger is shown as removed then added. */
const LCS_LIMIT = 4_000_000;

/**
 * A line diff from `a` (the library) to `b` (the copy): unchanged lines ' ', removed '-', added '+', with line numbers
 * on each side. The common start and end are matched first, the middle by a longest common subsequence.
 */
export function lineDiff(a: string, b: string): DiffLine[] {
  const A = splitLines(a), B = splitLines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const out: DiffLine[] = [];
  for (let i = 0; i < pre; i++) out.push({ t: ' ', text: A[i], a: i + 1, b: i + 1 });
  const am = A.slice(pre, A.length - suf), bm = B.slice(pre, B.length - suf);
  const n = am.length, m = bm.length;
  if (n * m > LCS_LIMIT) {
    am.forEach((x, i) => out.push({ t: '-', text: x, a: pre + i + 1, b: null }));
    bm.forEach((x, j) => out.push({ t: '+', text: x, a: null, b: pre + j + 1 }));
  } else {
    // L[i][j] = longest common subsequence of am[i..] and bm[j..]
    const W = m + 1;
    const L = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = am[i] === bm[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && am[i] === bm[j]) { out.push({ t: ' ', text: am[i], a: pre + i + 1, b: pre + j + 1 }); i++; j++; }
      else if (j < m && (i >= n || L[i * W + j + 1] >= L[(i + 1) * W + j])) { out.push({ t: '+', text: bm[j], a: null, b: pre + j + 1 }); j++; }
      else { out.push({ t: '-', text: am[i], a: pre + i + 1, b: null }); i++; }
    }
  }
  for (let k = 0; k < suf; k++) out.push({ t: ' ', text: A[A.length - suf + k], a: A.length - suf + k + 1, b: B.length - suf + k + 1 });
  // within a changed block, removed lines first, then added lines (easier to read)
  for (let k = 0; k < out.length;) {
    if (out[k].t === ' ') { k++; continue; }
    let e = k; while (e < out.length && out[e].t !== ' ') e++;
    const block = out.slice(k, e);
    out.splice(k, e - k, ...block.filter(x => x.t === '-'), ...block.filter(x => x.t === '+'));
    k = e;
  }
  return out;
}

/** The diff with long unchanged stretches folded: `context` unchanged lines kept around each change. */
export function diffParts(lines: DiffLine[], context = 3): DiffPart[] {
  const keep = lines.map(() => false);
  lines.forEach((l, i) => { if (l.t !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true; });
  const parts: DiffPart[] = [];
  for (let i = 0; i < lines.length;) {
    if (keep[i]) { const xs: DiffLine[] = []; while (i < lines.length && keep[i]) xs.push(lines[i++]); parts.push({ kind: 'lines', lines: xs }); }
    else { let c = 0; while (i < lines.length && !keep[i]) { c++; i++; } parts.push({ kind: 'skip', count: c }); }
  }
  return parts;
}

/** The copy-diff answer as the diff view shows it: a summary, each file with its state and, for changed text files, the line diff. */
export function copyDiffModel(d: CopyDiff) {
  const count = (st: CopyDiffFile['state']) => d.files.filter(f => f.state === st).length;
  const bits = [count('changed') ? `${count('changed')} changed` : null, count('only-library') ? `${count('only-library')} only in the library` : null, count('only-copy') ? `${count('only-copy')} only in the copy` : null].filter(Boolean);
  const summary = d.same ? 'The copy is the same as the library skill.' : `${plural(d.files.length, 'file')}: ${bits.join(', ') || 'no file differs'}.`;
  const files = [...d.files].sort((x, y) => (x.state === 'same' ? 1 : 0) - (y.state === 'same' ? 1 : 0) || x.path.localeCompare(y.path)).map(f => {
    const shown = f.state === 'changed' && f.text && typeof f.library === 'string' && typeof f.copy === 'string';
    const lines = shown ? lineDiff(f.library!, f.copy!) : null;
    const note = f.state !== 'changed' ? null : !f.text ? 'binary file: contents not compared line by line' : shown ? null : 'contents not included (too large)';
    return { path: f.path, state: f.state, stateText: FILE_STATE_TEXT[f.state] || f.state, parts: lines ? diffParts(lines) : null, note,
      added: lines ? lines.filter(l => l.t === '+').length : 0, removed: lines ? lines.filter(l => l.t === '-').length : 0 };
  });
  return { summary, files, truncated: d.truncated ? 'Not every file is shown in full: the comparison was cut to keep it small.' : null, path: d.copy?.path || null };
}

// ---------- pending changes and the deploy drawer ----------

export interface PendingItem { key: string; node: string; item: string; kind: string; tool: string; action: string; path: string; libraryKey: string | null; reason?: string | null }
export interface PendingNode { node: string; state: string; count: number; reason: string | null; notes: string[] }
export interface PendingBranch { binding: string; project: string; projectName: string | null; node: string; section: string; name: string; libraryKey: string; state: string; reason: string | null; path: string | null }
export interface Pending {
  at: string; count: number; hash: string; items: PendingItem[];
  keys: { key: string; count: number; nodes: string[]; actions: string[] }[];
  nodes: PendingNode[]; branches: PendingBranch[]; notes: string[]; source: 'bindings' | 'mappings'; blocked: string | null;
}

/** The library row key the pending list uses: "skill:<section>/<name>" / "role:<section>/<name>" / "agent:<section>/<name>" (the hub's libraryKeyOf). */
export const libKey = (section: string, kind: ItemKind, name: string) => `${kind}:${section}/${name}`;
/** The dot list: library rows with changes waiting for deploy (null = no pending data, no dots or chips). */
export const pendingKeys = (p: Pending | null): Set<string> | null => p ? new Set(p.keys.map(k => k.key)) : null;

/** Detail chip: "waiting for deploy" (with where) or "up to date"; null without pending data. */
export function pendingChip(p: Pending | null, key: string): { waiting: boolean; text: string; title: string } | null {
  if (!p) return null;
  const k = p.keys.find(x => x.key === key);
  if (!k) return { waiting: false, text: 'up to date', title: 'Every machine has the library version' };
  return { waiting: true, text: 'waiting for deploy', title: `${plural(k.count, 'change')} on ${k.nodes.join(', ')}` };
}

const ACTION_WORD: Record<string, string> = { create: 'add', update: 'update', delete: 'remove', unmanage: 'stop managing' };
/** One drawer line for a pending change: what, where it lands. */
export function itemLabel(i: Pick<PendingItem, 'item' | 'kind' | 'tool' | 'action'>): string {
  const what = (() => {
    const it = i.item;
    let m: RegExpMatchArray | null;
    if ((m = it.match(/^(codex-|antigravity-)?skill:(.+)$/))) return `skill ${m[2]} (${toolName(m[1] ? m[1].slice(0, -1) : 'claude')})`;
    if ((m = it.match(/^(codex-|antigravity-)?agent:(.+)$/))) return `agent ${m[2]} (${toolName(m[1] ? m[1].slice(0, -1) : 'claude')})`;
    if ((m = it.match(/^dir:roles\/(.+)$/))) return `role ${m[1]}`;
    if ((m = it.match(/^dir:guards\/(.+)$/))) return `guard ${m[1]}`;
    if ((m = it.match(/^dir:marketplaces\/(.+)$/))) return `team plugin ${m[1]}`;
    if ((m = it.match(/^mcp:([^:]+):(.+)$/))) return `MCP server ${m[2]} (${toolName(m[1])})`;
    if ((m = it.match(/^project:([^|]+)\|((?:\.claude|\.codex|\.agents)\/agents)\/([^/|]+)\|(.+)$/))) return `agent ${m[3].replace(/\.(md|toml)$/, '')} in ${m[1].split('/').pop()} (${m[2]}${m[4] !== 'main' ? `, worktree ${m[4]}` : ''})`;
    if ((m = it.match(/^project:([^|]+)\|([^|]+)\/([^/|]+)\|(.+)$/))) return `skill ${m[3]} in ${m[1].split('/').pop()} (${m[2]}${m[4] !== 'main' ? `, worktree ${m[4]}` : ''})`;
    if (it === 'claudeMd') return 'rules file of Claude Code';
    if (it === 'codexMd') return 'rules file of Codex';
    if (it === 'antigravityMd') return 'rules file of Antigravity';
    if (it === 'settings') return 'settings';
    return it;
  })();
  return `${ACTION_WORD[i.action] || i.action} ${what}`;
}

const NODE_STATE: Record<string, string> = { offline: 'offline', unavailable: 'agent too old', error: 'not previewed', 'not-enrolled': 'not enrolled' };
export interface DrawerModel {
  count: number; hash: string; canDeploy: boolean; blocked: string | null;
  machines: { node: string; count: number; items: { key: string; text: string; path: string }[]; notes: string[] }[];
  skipped: { node: string; state: string; text: string }[];
  branches: { key: string; text: string; reason: string | null }[];
  notes: string[];
}
/** "Review before deploy": changes grouped by machine, machines that are not deployed and why, branches to prepare. */
export function drawerModel(p: Pending, lib?: LibraryData | null): DrawerModel {
  // notes that only repeat the source bar (bindings.json) are left out; the rest is made readable (no binding ids)
  const keep = (ns: string[]) => [...new Set(ns.filter(n => !isSourceNote(lib, n)).map(n => lib ? readableNote(lib, n) : n))];
  const machines: DrawerModel['machines'] = [];
  for (const i of p.items) {
    let g = machines.find(m => m.node === i.node);
    if (!g) machines.push(g = { node: i.node, count: 0, items: [], notes: [] });
    g.count++;
    g.items.push({ key: i.key, text: itemLabel(i), path: i.path });
  }
  for (const n of p.nodes) {
    const g = machines.find(m => m.node === n.node);
    if (g) g.notes.push(...keep(n.notes || []));
  }
  const skipped = p.nodes.filter(n => n.state !== 'ok').map(n => ({ node: n.node, state: n.state, text: `${n.node}: ${NODE_STATE[n.state] || n.state}${n.reason ? ` (${n.reason})` : ''}` }));
  const order = p.nodes.map(n => n.node);
  machines.sort((a, b) => (order.indexOf(a.node) + 1 || 1e6) - (order.indexOf(b.node) + 1 || 1e6));
  const branches = p.branches.map(b => ({ key: `${b.binding}|${b.node}`, text: `${b.name} -> ${b.projectName || b.project} on ${b.node}: ${b.state}`, reason: b.reason }));
  // a note that only repeats why a machine is skipped is shown once, with that machine
  const notes = keep(p.notes.filter(n => !p.nodes.some(x => x.state !== 'ok' && x.reason === n)));
  return { count: p.count, hash: p.hash, canDeploy: p.count > 0 && !p.blocked, blocked: p.blocked, machines, skipped, branches, notes };
}

/** The bar: "N changes waiting for deploy", shown only when something waits, a deploy is blocked or a result is shown. */
export function barText(p: Pending | null): string | null {
  if (!p) return null;
  if (p.count) return `${plural(p.count, 'change')} waiting for deploy`;
  return p.blocked ? 'Nothing can be deployed now' : null;
}

export const DRAWER_NOTE = 'Running sessions keep their role and skills until a restart. Antigravity picks up changed skills in a new conversation.';
export const deployBody = (p: Pick<Pending, 'hash'>) => ({ confirm: true, expectHash: p.hash });

export interface DeployResult {
  ok: boolean; hash: string; count: number;
  results: { node: string; ok: boolean; applied: number; error: string | null; backupDir: string | null; changes: any[]; notes: string[] }[];
  skipped: { node: string; state: string; reason: string | null }[]; branches: any[]; notes: string[];
}
/** Per-machine outcome of "Deploy to all linked places", failures included. */
export function deployResultLines(r: DeployResult, lib?: LibraryData | null): { node: string; ok: boolean; text: string; notes: string[] }[] {
  const keep = (ns: string[]) => [...new Set(ns.filter(n => !isSourceNote(lib, n)).map(n => lib ? readableNote(lib, n) : n))];
  const out = r.results.map(x => ({ node: x.node, ok: x.ok, notes: keep(x.notes || []), text: x.ok ? `${x.node}: ${plural(x.applied, 'change')} applied` : `${x.node}: failed${x.applied ? ` after ${plural(x.applied, 'change')}` : ''}: ${x.error || 'unknown error'}` }));
  for (const s of r.skipped || []) out.push({ node: s.node, ok: false, notes: [], text: `${s.node}: not deployed (${NODE_STATE[s.state] || s.state})${s.reason ? `: ${s.reason}` : ''}` });
  return out;
}
export const deploySummary = (r: DeployResult) => !r.results.length ? 'Nothing to deploy.' : r.ok ? `Deployed to ${plural(r.results.length, 'machine')}.` : `Deployed with problems: ${r.results.filter(x => !x.ok).length} of ${plural(r.results.length, 'machine')} failed.`;

// ---------- import, connect ----------

export type ImportSource =
  | { type: 'project'; project: string; machine: string; dir?: 'claude' | 'agents'; name: string }
  | { type: 'node'; machine: string; tool: string; name: string }
  | { type: 'git'; url: string; ref?: string; path?: string };

export interface ImportForm { kind: 'project' | 'node' | 'git'; pick: string; url: string; ref: string; path: string; name: string }
export const IMPORT_SOURCES: { v: ImportForm['kind']; label: string }[] = [{ v: 'project', label: 'Project folder' }, { v: 'node', label: 'Machine' }, { v: 'git', label: 'Git repository' }];
export const emptyImportForm = (kind: ImportForm['kind'] = 'project'): ImportForm => ({ kind, pick: '', url: '', ref: '', path: '', name: '' });

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The body of POST /api/armory/library/import from the popover's form, or the reason it cannot be sent yet. */
export function importBody(f: ImportForm, section: string, opts: { confirm?: boolean; replace?: boolean; kind?: 'skill' | 'agent' } = {}): { body: any } | { error: string } {
  const agent = opts.kind === 'agent', noun = agent ? 'an agent' : 'a skill';
  let from: ImportSource;
  if (f.kind === 'git') {
    const url = f.url.trim();
    if (!url) return { error: 'Enter the repository URL (https or ssh).' };
    from = { type: 'git', url, ...(f.ref.trim() ? { ref: f.ref.trim() } : {}), ...(f.path.trim() ? { path: f.path.trim().replace(/^\/+|\/+$/g, '') } : {}) };
  } else {
    if (!f.pick) return { error: f.kind === 'project' ? `Pick ${noun} in a project folder.` : `Pick ${noun} on a machine.` };
    let p: any;
    try { p = JSON.parse(f.pick); } catch { return { error: `Pick the ${agent ? 'agent' : 'skill'} again.` }; }
    from = f.kind === 'project' ? { type: 'project', project: p.project, machine: p.machine, ...(p.dir ? { dir: p.dir } : {}), name: p.name } : { type: 'node', machine: p.machine, tool: p.tool, name: p.name };
  }
  const name = f.name.trim();
  if (name && !NAME_RE.test(name)) return { error: 'The name in the library: letters, digits, dot, dash and underscore.' };
  return { body: { ...(agent ? { kind: 'agent' } : {}), from, section, ...(name ? { name } : {}), ...(opts.replace ? { replace: true } : {}), ...(opts.confirm ? { confirm: true } : {}) } };
}

/** Skills in project folders that can be imported: one choice per (project, machine, folder), links left out. */
export function projectImportChoices(lib: Pick<LibraryData, 'inProjects'>): { value: string; label: string }[] {
  return lib.inProjects.flatMap(p => p.skills.flatMap(s => s.copies.filter(c => !c.link).map(c => ({
    value: JSON.stringify({ project: p.id, machine: c.node, dir: c.dir, name: s.name }),
    label: `${s.name} · ${p.name} on ${c.node} (${c.dir === 'claude' ? '.claude/skills' : '.agents/skills'})`,
  }))));
}

/** Skills in the global folders of the machines (GET /api/inventory) that Longhall does not deliver: the machine choices. */
export function machineImportChoices(inv: any, tools: string[] = Object.keys(TOOL_LABELS)): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const [node, i] of Object.entries<any>(inv?.nodes || {})) for (const tool of tools) {
    const list = tool === 'claude' ? (i?.skills || []).filter((x: any) => x.scope === 'global') : (i?.tools?.[tool]?.skills || []);
    for (const s of list) if (!s.managed && !s.builtin) out.push({ value: JSON.stringify({ machine: node, tool, name: s.name }), label: `${s.name} · ${toolName(tool)} on ${node}` });
  }
  return out;
}

export interface ImportPreview {
  dryRun: boolean; written: boolean; section: string; name: string; from: any; description: string | null;
  files: { path: string; size: number; encoding: string }[]; count: number; bytes: number; hash: string;
  exists: boolean; same: boolean; diff: { added: string[]; removed: string[]; changed: string[] } | null;
  licence: { files: string[]; kinds: string[]; kind: string; warning: string | null } | null;
  source: any; refused: string | null; notes: string[]; paths?: string[]; commit?: any; library?: LibraryData;
}

export const bytesText = (n: number) => n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
export const shortHash = (h: string | null | undefined) => h ? h.slice(0, 12) : '';

export function diffText(d: { added: string[]; removed: string[]; changed: string[] } | null): string {
  if (!d) return '';
  const parts = [d.changed.length ? `changed ${d.changed.join(', ')}` : null, d.added.length ? `added ${d.added.join(', ')}` : null, d.removed.length ? `removed ${d.removed.join(', ')}` : null].filter(Boolean);
  return parts.length ? parts.join('; ') : 'no file differs';
}

/** The import preview as the popover shows it, and whether (and how) it can be confirmed. */
export function importPreviewModel(p: ImportPreview, replace: boolean, noun = 'skill') {
  const files = (p.files || []).map(f => ({ path: f.path, size: bytesText(f.size), binary: f.encoding === 'base64' }));
  const existing = !p.exists ? null : p.same ? `${p.section} has the same ${p.name} already: importing changes nothing but the record of where it came from.` : `${p.section} has a different ${p.name}: ${diffText(p.diff)} (from the library ${noun} to this one).`;
  const needsReplace = p.exists && !p.same;
  const blocked = (!!p.refused && !(needsReplace && replace)) || (needsReplace && !replace);
  return {
    title: `${p.name} into ${p.section}`, summary: `${plural(p.count, 'file')}, ${bytesText(p.bytes)}, hash ${shortHash(p.hash)}`,
    files, existing, needsReplace, licence: p.licence?.warning || null, licenceKind: p.licence?.kind || null,
    refused: p.refused, notes: p.notes || [], canConfirm: !blocked, confirmLabel: needsReplace && replace ? `Replace ${p.name} in ${p.section}` : `Import into ${p.section}`,
  };
}

export interface ConnectPreview {
  dryRun: boolean; written: boolean; import: ImportPreview;
  binding: { op: any; result: { result: string; summary: string } | null; record: Binding | null };
  bindingsHash?: string; hash?: string; refused: string | null; next: string | null; library?: LibraryData;
}
export function connectPreviewModel(c: ConnectPreview, replace: boolean, noun = 'skill') {
  const imp = importPreviewModel(c.import, replace, noun);
  const rec = c.binding?.record;
  const binding = rec ? `${rec.item.section}/${rec.item.name} -> ${(rec.target as any).project} (${MODE_TEXT[((rec.target as any).mode as Mode) || 'repo'].chip}) on ${rec.machines.join(', ')}, ${rec.tools.map(toolName).join(', ')}` : c.binding?.result?.summary || null;
  const refused = c.refused || imp.refused;
  return { ...imp, binding, next: c.next, refused, canConfirm: imp.canConfirm && !(c.refused && !(imp.needsReplace && replace)) };
}

/** Body of POST /api/armory/library/connect. */
export function connectBody(lib: Pick<LibraryData, 'bindingsFile'>, f: { project: string; machine: string; name: string; section: string; as?: string }, opts: { confirm?: boolean; replace?: boolean; kind?: 'skill' | 'agent' } = {}) {
  const as = (f.as || '').trim();
  return { ...(opts.kind === 'agent' ? { kind: 'agent' } : {}), project: f.project, machine: f.machine, name: f.name, section: f.section, ...(as && as !== f.name ? { as } : {}), expectHash: bindingsHash(lib), ...(opts.replace ? { replace: true } : {}), ...(opts.confirm ? { confirm: true } : {}) };
}

/** Machines a project-only skill can be connected from: copies in .claude/skills that are real folders. */
export const connectMachines = (copies: { node: string; dir: string; link: string | null }[]) => [...new Set(copies.filter(c => c.dir === 'claude' && !c.link).map(c => c.node))];

// ---------- Edit SKILL.md ----------

export interface SkillFile { path: string; encoding: 'utf8' | 'base64'; content: string; size: number; mode?: number }
export interface SkillRead { section: string; kind: string; name: string; description: string | null; hash: string; libraryHash: string; files: SkillFile[]; meta: any; metaError: string | null; source: any }

export const EDIT_LIMIT = 256 * 1024;
export const META_FILE = 'longhall.json';
/** Files of the editor: SKILL.md first, text files editable, binary or large ones listed as not editable. */
export function editorFiles(files: SkillFile[]): { path: string; editable: boolean; why: string | null; size: string }[] {
  return files.filter(f => f.path !== META_FILE)
    .sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : a.path.localeCompare(b.path)))
    .map(f => ({ path: f.path, size: bytesText(f.size), editable: f.encoding === 'utf8' && f.size <= EDIT_LIMIT, why: f.encoding !== 'utf8' ? 'binary file, not editable here' : f.size > EDIT_LIMIT ? `larger than ${bytesText(EDIT_LIMIT)}, not editable here` : null }));
}

/** POST /api/armory/library/skill body: every file from the read except longhall.json (kept by the hub), drafts applied. */
export function skillSaveBody(read: SkillRead, drafts: Record<string, string>) {
  return {
    section: read.section, name: read.name, expectHash: read.hash,
    files: read.files.filter(f => f.path !== META_FILE).map(f => ({ path: f.path, content: f.encoding === 'utf8' && f.path in drafts ? drafts[f.path] : f.content, ...(f.encoding === 'base64' ? { encoding: 'base64' } : {}), ...(f.mode === 493 ? { mode: 493 } : {}) })),
  };
}
/** Paths whose draft differs from the read version. */
export const changedPaths = (read: SkillRead | null, drafts: Record<string, string>) => !read ? [] : Object.keys(drafts).filter(p => { const f = read.files.find(x => x.path === p); return f && f.encoding === 'utf8' && f.content !== drafts[p]; });

// ---------- errors ----------

/** A write refused because the stored version moved on (409 STALE): reload and say so. */
export const isStale = (e: any) => e?.status === 409 && e?.code === 'STALE';
export const STALE_TEXT = 'Changed elsewhere, reloaded. Make the change again if it is still needed.';

/** Codes of the old screens' refusals once bindings.json is the source. */
export const OLD_SCREEN_REFUSALS = new Set(['USE_BINDINGS', 'BOUND']);
export const ASSIGNED_IN_LIBRARY = 'Assigned in Library: bindings.json decides which machine gets which skill and role.';

// ---------- agents (0.27.0) ----------

/** Project agents that can be imported (GET /api/armory/library/project-agents): one choice per project, machine and agent. */
export function projectAgentImportChoices(agents: ProjectAgent[], projectLabel: (id: string) => string = id => id.split('/').filter(Boolean).pop() || id): { value: string; label: string }[] {
  return agents.flatMap(a => [...new Set(a.copies.map(c => c.machine))].map(machine => ({
    value: JSON.stringify({ project: a.project, machine, name: a.name }),
    label: `${a.name} · ${projectLabel(a.project)} on ${machine} (.claude/agents)`,
  })));
}

/** Machines a project agent can be connected from (the machines whose checkout holds .claude/agents/<name>.md). */
export const agentConnectMachines = (a: Pick<ProjectAgent, 'copies'>) => [...new Set(a.copies.map(c => c.machine))];

export const AGENT_FILE = 'AGENT.md';
export type RenderedAgent = { file: string; content: string; dir?: string; projectDir?: string; contentHash?: string } | { error: string };
/** GET /api/armory/library/agent?section&name */
export interface AgentRead {
  section: string; name: string; files: SkillFile[]; hash: string; meta: any; errors: string[];
  rendered: Partial<Record<string, RenderedAgent>>;
  description?: string | null; metaError?: string | null;
}

/** The two files of the agent editor: AGENT.md and longhall.json (an empty longhall.json when the agent has none). */
export function agentEditorFiles(read: Pick<AgentRead, 'files'>): { path: string; text: string; exists: boolean; why: string }[] {
  const f = (p: string) => read.files.find(x => x.path === p);
  const text = (x: SkillFile | undefined) => !x ? '' : x.encoding === 'utf8' ? x.content : '';
  return [
    { path: AGENT_FILE, text: text(f(AGENT_FILE)), exists: !!f(AGENT_FILE), why: 'The Claude Code subagent file: frontmatter name, description, tools, model; the body is the prompt.' },
    { path: META_FILE, text: text(f(META_FILE)), exists: !!f(META_FILE), why: 'Armory-side settings, never delivered: tools.only / tools.except, codex.model, codex.model_reasoning_effort, antigravity.model, antigravity.tools.' },
  ];
}

/** Paths of the agent editor whose draft differs from the read version (a new longhall.json counts once it has text). */
export function agentChangedPaths(read: Pick<AgentRead, 'files'> | null, drafts: Record<string, string>): string[] {
  if (!read) return [];
  return agentEditorFiles(read).filter(f => f.path in drafts && drafts[f.path] !== f.text && (f.exists || drafts[f.path].trim() !== '')).map(f => f.path);
}

/** longhall.json as typed: null = fine (or empty), else the reason it cannot be saved. */
export function agentMetaError(text: string): string | null {
  if (!text.trim()) return null;
  try { const v = JSON.parse(text); return v && typeof v === 'object' && !Array.isArray(v) ? null : 'longhall.json must be a JSON object'; }
  catch (e: any) { return `longhall.json is not valid JSON: ${e.message}`; }
}

/**
 * POST /api/armory/library/agent body: AGENT.md (draft or as read) and longhall.json only when it was changed or added
 * (left out, the hub keeps the one it has, as for skills), with the hash of the read.
 */
export function agentSaveBody(read: AgentRead, drafts: Record<string, string>) {
  const ed = agentEditorFiles(read);
  const md = ed[0], meta = ed[1];
  const files: { path: string; content: string }[] = [{ path: AGENT_FILE, content: AGENT_FILE in drafts ? drafts[AGENT_FILE] : md.text }];
  if (agentChangedPaths(read, drafts).includes(META_FILE)) files.push({ path: META_FILE, content: drafts[META_FILE] });
  return { section: read.section, name: read.name, expectHash: read.hash, files };
}

/** "How each tool sees it": one row per tool with the file it gets, or why it gets none. */
export function renderedRows(read: Pick<AgentRead, 'rendered'> | null, tools: { id: string; label: string }[]): { tool: string; label: string; file: string | null; where: string | null; content: string | null; error: string | null }[] {
  const list = tools.length ? tools : Object.entries(TOOL_LABELS).map(([id, label]) => ({ id, label }));
  return list.map(t => {
    const r = read?.rendered?.[t.id];
    if (!r) return { tool: t.id, label: t.label, file: null, where: null, content: null, error: read ? 'The hub did not render it for this tool.' : null };
    if ('error' in r) return { tool: t.id, label: t.label, file: null, where: null, content: null, error: r.error };
    // where the file goes: ~/<user folder> for All projects, <checkout>/<project folder> for a project
    const where = [r.dir ? `~/${r.dir}/${r.file}` : null, r.projectDir ? `${r.projectDir}/${r.file}` : null].filter(Boolean).join(', ') || null;
    return { tool: t.id, label: t.label, file: r.file, where, content: r.content, error: null };
  });
}
