// Armory > Library (0.23.0): the data shapes of GET /api/armory/library and the visibility routes, and every pure function
// the Library screen renders from (sections, list rows, place summaries, the WHERE IT GOES grid, tool switches, roles,
// the source marker, the bindings.json preview and the visibility snapshots). No React, no fetch: unit tests in
// web/test/library.test.ts. The editing models (ops, pending, previews, editor) live in ./libedit.ts.

export type BindingTarget = { type: 'all' } | { type: 'directories'; globs: string[] } | { type: 'project'; project: string; mode?: 'link' | 'repo' };
/** 0.27.0: agents (custom subagents) are the third library item kind next to skills and roles. */
export type ItemKind = 'skill' | 'role' | 'agent';
export interface Binding { id: string; item: { section: string; kind: ItemKind; name: string }; target: BindingTarget; machines: string[]; tools: string[] }
export interface Copy {
  project: string; projectId: string; node: string; dir: 'claude' | 'agents'; state: 'same' | 'differs' | 'link'; git: string | null;
  /** 0.23.3 (C1): tracked in git in that checkout; the folder is a symbolic link */
  tracked?: boolean; link?: boolean;
}
export interface LibSkill { name: string; description: string | null; hash: string; files: number; bindings: string[]; copies: Copy[]; source?: Record<string, any> | null }
/** 0.27.0: a library agent (agents/<name>/AGENT.md): the fields of a skill entry plus `errors` (non-empty = not deliverable). */
export interface LibAgent extends LibSkill { errors: string[] }
export interface RoleSkillRef {
  ref: string | null; name: string; kind: 'library' | 'repo' | 'copy'; section?: string; project?: string; exists: boolean | null; hash?: string | null; note?: string;
  status: 'missing' | 'in-project' | 'with-role' | 'loaded-once' | 'conflict'; alreadyOn: string[]; conflictOn: string[];
  /** per hub machine (0.23.0, B2); absent from older fixtures */
  machines?: RoleSkillMachine[];
}
export interface LibRole {
  name: string; title: string | null; description: string | null; model: string | null; effort: string | null; permissionMode: string | null; extends: string | null;
  /** copies in roles/<role>/skills (0.23.0: references are in skillList) */
  skills: string[]; errors: string[]; bindings: string[];
  /** 0.23.0 (B2, B5): the role's skill references as written, each skill with where it loads from, the expectHash of role-skills */
  skillList?: string[]; skillRefs?: RoleSkillRef[]; settingsHash?: string;
  /** 0.23.3 (C1): the project the role belongs to (panel grouping only; null = a global role) */
  project?: string | null; projectName?: string | null;
}
export interface Section { id: string; title: string; kind: 'private' | 'team'; node: string | null; path: string; errors: string[]; skills: LibSkill[]; roles: LibRole[];
  /** 0.27.0: absent from an older hub */
  agents?: LibAgent[] }
export interface ProjectSkill { name: string; description: string | null; copies: { node: string; dir: 'claude' | 'agents'; hash: string; git: string | null; link: string | null }[] }
export interface InProject { id: string; name: string; skills: ProjectSkill[] }
export interface Difference { node: string; place: string; name: string; kind: string }
export interface CheckResult { ok: boolean; places: number; count: number; differences: Difference[] }
export interface LibraryCheck extends CheckResult { source?: 'bindings' | 'mappings'; stored?: CheckResult | null; mappings?: CheckResult | null; delivery?: CheckResult | null }
export interface BindingsFile { armory: string | null; path: string; present: boolean; valid: boolean | null; errors: string[]; notes: string[]; records?: Binding[] | null; hash?: string | null }
export interface LibraryData {
  sections: Section[]; bindings: Binding[]; inProjects: InProject[];
  nodes: { name: string; status: string | null }[]; tools: { id: string; label: string }[];
  check: LibraryCheck;
  loadErrors: { name: string; error: string }[]; projectsError: string | null;
  // 0.23.0 (bindings.json); absent from a 0.19.0 - 0.22.x hub
  source?: 'bindings' | 'mappings'; sourceReason?: 'no-personal' | 'no-file' | 'agent-too-old' | null; sourceNote?: string | null;
  bindingsFile?: BindingsFile | null; deployBlocked?: string | null; derivedBindings?: Binding[];
  /** 0.23.0 (B3, B4): one row per project binding and bound machine, with its place state */
  projectPlaces?: ProjectPlace[];
  /** 0.23.3 (C1): when the oldest cached part of this view was read */
  cachedAt?: string | null;
}
export interface ProjectPlace {
  binding: string; project: string; projectName: string | null; mode: 'link' | 'repo'; section: string; kind: ItemKind; name: string; tools: string[]; node: string;
  state: string; reason: string | null;
  /** extra notes of the place (e.g. a hand-made folder of the same name next to a "loaded once" place) */
  notes?: string[]; note?: string | null;
  places?: { key: string; dir: string; worktree: string; path: string; state: string; reason: string | null; notes?: string[] }[];
  repo?: {
    path: string; base: string | null; baseCommit: string | null; checkoutBranch?: string | null; libraryHash?: string | null; defaultHash?: string | null; worktreeHash?: string | null;
    branch?: { branch: string; worktree: string; commit: string; merged: boolean } | null; notes?: string[];
  } | null;
}

export const DEFAULT_TOOL_LABELS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
export const toolLabel = (lib: Pick<LibraryData, 'tools'> | null, id: string) => lib?.tools.find(t => t.id === id)?.label || DEFAULT_TOOL_LABELS[id] || id;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- sections and list ----------

/** The left column: the private section(s) first and set apart, then the shared (team) sections. */
export function splitSections(sections: Section[]): { private: Section[]; shared: Section[] } {
  return { private: sections.filter(s => s.kind === 'private'), shared: sections.filter(s => s.kind !== 'private') };
}

/** The agents of a section ([] from a hub before 0.27.0). */
export const agentsOf = (s: Pick<Section, 'agents'>): LibAgent[] => s.agents || [];
export const sectionCount = (s: Section) => s.skills.length + s.roles.length + agentsOf(s).length;

/** Search over name and description, case-insensitive; an empty needle keeps everything. */
export function matches(x: { name: string; description?: string | null; title?: string | null }, needle: string): boolean {
  const n = needle.trim().toLowerCase();
  if (!n) return true;
  return [x.name, x.description, x.title].some(v => (v || '').toLowerCase().includes(n));
}

export const bindingsOf = (lib: LibraryData, ids: string[]) => lib.bindings.filter(b => ids.includes(b.id));

/** Display name of a project target: the registry name when the library knows it, else the last part of the id. */
export function projectName(lib: LibraryData, id: string): string {
  const known = lib.projectPlaces?.find(p => p.project === id && p.projectName)?.projectName || lib.inProjects.find(p => p.id === id)?.name || lib.sections.flatMap(s => [...s.skills, ...agentsOf(s)].flatMap(k => k.copies)).find(c => c.projectId === id)?.project
    || lib.sections.flatMap(s => s.roles).find(r => r.project === id && r.projectName)?.projectName;
  return known || id.split('/').filter(Boolean).pop() || id;
}

export function targetLabel(lib: LibraryData, t: BindingTarget): string {
  if (t.type === 'all') return 'All projects';
  if (t.type === 'directories') return t.globs.join(', ');
  return projectName(lib, t.project);
}
const targetKey = (t: BindingTarget) => t.type === 'all' ? 'all' : t.type === 'directories' ? `dirs:${t.globs.join('|')}` : `project:${t.project}`;

/** Machines named as a whole: "both machines" / "all machines" when every known machine is covered, else the names. */
export function machinesText(machines: string[], all: string[]): string {
  if (all.length > 1 && all.every(m => machines.includes(m))) return all.length === 2 ? 'both machines' : 'all machines';
  return machines.join(', ');
}

/**
 * The exact strings of a role's skill list (B2 references) that name this library skill: "<section>/<name>", or
 * "private/<name>" when the section is the first private one and no section is called "private" (the B2 alias).
 */
export function refsToSkill(lib: Pick<LibraryData, 'sections'>, role: Pick<LibRole, 'skillList'>, section: string, name: string): string[] {
  const first = lib.sections.find(s => s.kind === 'private');
  const alias = !lib.sections.some(s => s.id === 'private') && first?.id === section;
  return (role.skillList || []).filter(x => x === `${section}/${name}` || (alias && x === `private/${name}`));
}

/**
 * Roles in any section that use this skill: by a reference in their skill list (`refs`, removable through role-skills)
 * or as a copy in the role folder (`copy`: an older role, or the name listed in `skills`).
 */
export function rolesUsingSkill(lib: LibraryData, section: string, name: string): { section: string; role: LibRole; refs: string[]; copy: boolean }[] {
  return lib.sections.flatMap(s => s.roles.map(role => {
    const refs = refsToSkill(lib, role, section, name);
    const copy = role.skills.some(x => x === name || x === `${section}/${name}`) && !refs.length;
    return { section: s.id, role, refs, copy };
  }).filter(x => x.refs.length || x.copy));
}

/** The second line of a skill row: where it goes ("both machines · app · 1 role"), or "not delivered". */
export function skillPlaceSummary(lib: LibraryData, section: string, s: LibSkill): string {
  return placeSummary(lib, s, rolesUsingSkill(lib, section, s.name).length);
}

/** The second line of an agent row: where it goes, like a skill (agents are not part of roles); "cannot be delivered" first when it has errors. */
export function agentPlaceSummary(lib: LibraryData, a: LibAgent): string {
  const out = placeSummary(lib, a, 0);
  return a.errors?.length ? `cannot be delivered · ${out}` : out;
}

function placeSummary(lib: LibraryData, s: LibSkill, roles: number): string {
  const bs = bindingsOf(lib, s.bindings);
  const nodes = lib.nodes.map(n => n.name);
  const parts: string[] = [];
  const global = [...new Set(bs.filter(b => b.target.type === 'all').flatMap(b => b.machines))];
  if (global.length) parts.push(machinesText(sortLike(global, nodes), nodes));
  for (const b of bs) if (b.target.type !== 'all') { const l = targetLabel(lib, b.target); if (!parts.includes(l)) parts.push(l); }
  if (roles) parts.push(plural(roles, 'role'));
  const out = parts.length ? parts.join(' · ') : 'not delivered';
  const copies = new Set(s.copies.map(c => c.project)).size;
  return copies ? `${out} · also in ${plural(copies, 'project')}` : out;
}

/** The second line of a role row: its skills and that it is picked per session, plus where it is offered. */
export function rolePlaceSummary(lib: LibraryData, r: LibRole): string {
  const machines = [...new Set(bindingsOf(lib, r.bindings).flatMap(b => b.machines))];
  const where = machines.length ? `on ${machinesText(sortLike(machines, lib.nodes.map(n => n.name)), lib.nodes.map(n => n.name))}` : 'not offered';
  const n = r.skillRefs ? r.skillRefs.length : new Set([...(r.skillList || []), ...r.skills]).size;
  return `${plural(n, 'skill')} · pick per session · ${where}`;
}

function sortLike(xs: string[], order: string[]) {
  return [...xs].sort((a, b) => (order.indexOf(a) + 1 || 1e6) - (order.indexOf(b) + 1 || 1e6) || a.localeCompare(b));
}

/** Status chip of an item: known only when the panel has the pending list; null = no chip. Keys as `pending.keys[].key`. */
export function itemStatus(pending: Set<string> | null, section: string, kind: ItemKind, name: string): 'waiting' | 'up-to-date' | null {
  if (!pending) return null;
  return pending.has(itemKey(section, kind, name)) ? 'waiting' : 'up-to-date';
}
/** The library row key of GET /api/armory/library/pending (`libraryKey`): "skill:<section>/<name>", "role:<section>/<name>", "agent:<section>/<name>". */
export const itemKey = (section: string, kind: ItemKind, name: string) => `${kind}:${section}/${name}`;

// ---------- WHERE IT GOES ----------

export interface GridCell { bound: boolean; covered: boolean; tools: string[]; bindings: string[] }
export interface GridRow { key: string; label: string; type: BindingTarget['type']; cells: Record<string, GridCell>; project?: string; ids: string[] }
export interface GridColumn { name: string; status: string | null; offline: boolean }
export interface WhereGrid { columns: GridColumn[]; rows: GridRow[]; secondCopy: boolean; empty: boolean }

/**
 * Rows = targets (All projects first, then directories and projects the item is bound to), columns = machines (the hub's
 * machines, then any other machine a binding names). A cell is bound when a record for that target names the machine;
 * a project or directories cell is "covered" when All projects already delivers the item on that machine, which is
 * also why such a project gets no second copy (`secondCopy` = a cell both bound and covered).
 */
export function whereGrid(lib: LibraryData, ids: string[]): WhereGrid {
  const bs = bindingsOf(lib, ids);
  const names = lib.nodes.map(n => n.name);
  for (const b of bs) for (const m of b.machines) if (!names.includes(m)) names.push(m);
  const columns = names.map(name => { const st = lib.nodes.find(n => n.name === name)?.status ?? null; return { name, status: st, offline: !!st && st !== 'online' }; });
  const blank = (): Record<string, GridCell> => Object.fromEntries(names.map(n => [n, { bound: false, covered: false, tools: [], bindings: [] }]));
  const rows = new Map<string, GridRow>([['all', { key: 'all', label: 'All projects', type: 'all', cells: blank(), ids: [] }]]);
  for (const b of bs) {
    const k = targetKey(b.target);
    if (!rows.has(k)) rows.set(k, { key: k, label: targetLabel(lib, b.target), type: b.target.type, cells: blank(), ids: [], ...(b.target.type === 'project' ? { project: b.target.project } : {}) });
    const row = rows.get(k)!;
    if (!row.ids.includes(b.id)) row.ids.push(b.id);
    for (const m of b.machines) {
      const c = row.cells[m];
      c.bound = true;
      c.bindings.push(b.id);
      for (const t of b.tools) if (!c.tools.includes(t)) c.tools.push(t);
    }
  }
  const all = rows.get('all')!;
  let secondCopy = false;
  for (const row of rows.values()) {
    if (row.type === 'all') continue;
    for (const m of names) {
      row.cells[m].covered = all.cells[m].bound;
      if (row.cells[m].bound && row.cells[m].covered) secondCopy = true;
    }
  }
  return { columns, rows: [...rows.values()], secondCopy, empty: !bs.length };
}

/** TOOLS: one switch per tool of the hub; on = some binding of the item delivers to it; `machines` = where. */
export function toolSwitches(lib: LibraryData, ids: string[]): { id: string; label: string; on: boolean; machines: string[] }[] {
  const bs = bindingsOf(lib, ids);
  const ids2 = lib.tools.length ? lib.tools.map(t => t.id) : Object.keys(DEFAULT_TOOL_LABELS);
  for (const b of bs) for (const t of b.tools) if (!ids2.includes(t)) ids2.push(t);
  return ids2.map(id => {
    const machines = [...new Set(bs.filter(b => b.tools.includes(id)).flatMap(b => b.machines))];
    return { id, label: toolLabel(lib, id), on: machines.length > 0, machines: sortLike(machines, lib.nodes.map(n => n.name)) };
  });
}

// ---------- roles ----------

/** Per machine, from the hub (B2): the role goes there, and a global skill of that name with the same / other content. */
export interface RoleSkillMachine { node: string; role: boolean; global: 'same' | 'differs' | null; tools?: Record<string, 'same' | 'differs' | null>; project?: 'present' | 'absent' | 'no-checkout' | 'unknown' }
export type RoleSkillState = 'on-machine' | 'with-role' | 'differs' | 'unavailable' | 'missing';
export const ROLE_SKILL_STATE_TEXT: Record<RoleSkillState, string> = { 'on-machine': 'global', 'with-role': 'role', differs: 'differs', unavailable: 'not available', missing: 'missing' };
export const ROLE_SKILLS_LEGEND = 'Global: every session on that machine already has this skill, the role adds nothing. Role: only sessions with this role get it there.';
export const ROLE_UNBOUND_NOTE = 'This role is not delivered to any machine yet.';
export interface RoleSkillCell { state: RoleSkillState; text: string; title: string }
export interface RoleSkillTableRow {
  /** "<section>/<name>", "repo:<project>/<name>" or the copy's "<section>/<name>": the row's test id and React key */
  key: string; ref: string | null; name: string; kind: RoleSkillRef['kind'];
  /** library skill: its section (chip); repo: "in repository <project name>"; copy: true */
  section: { kind: Section['kind']; title: string } | null; repo: string | null; copy: boolean;
  /** a reference that does not resolve: the hub's error text */
  error: string | null;
  cells: Record<string, RoleSkillCell>;
}
export interface RoleSkillTable { columns: GridColumn[]; bound: boolean; rows: RoleSkillTableRow[] }

/**
 * SKILLS IN THIS ROLE as one table: a row per skill of the role (skillRefs, B2), a column per machine the role is bound
 * to (every machine of the view when it is bound nowhere), and per cell what a session on that machine gets:
 * on-machine (a global skill with the same content is delivered there already, the role adds nothing), with-role (only
 * sessions with the role get it), differs (a global skill of that name with other content: the session keeps that one),
 * unavailable (a repository skill without a checkout or without the skill there, or a checkout that was not read) and
 * missing (the reference does not resolve). Without skillRefs (a hub before 0.23.0) the role's skills are resolved
 * against the library by name, and the "All projects" bindings stand in for the global skills.
 */
export function roleSkillTable(lib: LibraryData, roleSection: string, r: LibRole): RoleSkillTable {
  const nodes = lib.nodes.map(n => n.name);
  const boundTo = sortLike([...new Set(bindingsOf(lib, r.bindings).flatMap(b => b.machines))], nodes);
  const names = boundTo.length ? boundTo : nodes;
  const columns = names.map(name => { const st = lib.nodes.find(n => n.name === name)?.status ?? null; return { name, status: st, offline: !!st && st !== 'online' }; });
  const refs = r.skillRefs ?? legacyRefs(lib, roleSection, r);
  const rows = refs.map(x => {
    const key = x.ref || `${x.section || roleSection}/${x.name}`;
    const home = x.kind === 'library' ? lib.sections.find(s => s.id === x.section) : null;
    const projectLabel = x.kind === 'repo' && x.project ? (lib.inProjects.find(p => p.id === x.project)?.name || projectName(lib, x.project)) : null;
    const missing = x.status === 'missing' || (x.kind === 'library' && x.exists === false);
    const error = missing ? (r.errors.find(e => !!x.ref && e.includes(x.ref)) || (x.section && !home ? `${key}: there is no section ${x.section} in the library` : `${key}: ${x.section || 'the library'} has no skill ${x.name}`)) : null;
    const cells = Object.fromEntries(names.map(m => [m, roleSkillCell(x, m, missing, projectLabel)]));
    return { key, ref: x.ref, name: x.name, kind: x.kind, section: home ? { kind: home.kind, title: home.title } : null, repo: projectLabel ? `in repository ${projectLabel}` : null, copy: x.kind === 'copy', error, cells };
  });
  return { columns, bound: boundTo.length > 0, rows };
}

function roleSkillCell(x: RoleSkillRef, m: string, missing: boolean, project: string | null): RoleSkillCell {
  const cell = (state: RoleSkillState, title: string): RoleSkillCell => ({ state, text: ROLE_SKILL_STATE_TEXT[state], title });
  if (missing) return cell('missing', `${x.ref || x.name} is not in the library, so no session gets it.`);
  const mm = x.machines?.find(y => y.node === m);
  if (x.kind === 'copy') return cell('with-role', `The role carries its own copy of ${x.name}: on ${m} every session with this role gets it.`);
  if (x.kind === 'repo') {
    const p = mm?.project;
    if (p === 'no-checkout') return cell('unavailable', `${project} has no checkout on ${m}, so the skill cannot be loaded there.`);
    if (p === 'absent') return cell('unavailable', `The checkout of ${project} on ${m} has no skill ${x.name}.`);
    if (p !== 'present') return cell('unavailable', `The checkout of ${project} on ${m} was not read (the machine may be offline), so it is not known whether the skill can be loaded there.`);
  }
  const g = mm ? mm.global : x.alreadyOn.includes(m) ? 'same' : x.conflictOn.includes(m) ? 'differs' : null;
  if (g === 'same') return cell('on-machine', `${x.name} is already delivered to every project on ${m} with the same content: a session there has it anyway and the role adds nothing.`);
  if (g === 'differs') return cell('differs', `A ${x.name} with different content is already on ${m}: the session keeps that version and this one is not added.`);
  return cell('with-role', x.kind === 'repo'
    ? `${x.name} is not delivered to ${m} otherwise: there only sessions with this role get it (sessions inside ${project} have it from the project).`
    : `${x.name} is not delivered to ${m} otherwise: there only sessions with this role get it.`);
}

/** A hub before 0.23.0 lists the role's skills by name only: resolve them against the library (own section first). */
function legacyRefs(lib: LibraryData, roleSection: string, r: LibRole): RoleSkillRef[] {
  const order = [...lib.sections.filter(s => s.id === roleSection), ...lib.sections.filter(s => s.id !== roleSection)];
  return r.skills.map(ref => {
    const [sec, name] = ref.includes('/') ? [ref.slice(0, ref.indexOf('/')), ref.slice(ref.indexOf('/') + 1)] : [null, ref];
    const home = order.find(s => (!sec || s.id === sec) && s.skills.some(k => k.name === name));
    if (!home) return { ref, name, kind: 'library', section: sec ?? undefined, exists: false, status: 'missing', alreadyOn: [], conflictOn: [] };
    const skill = home.skills.find(k => k.name === name)!;
    const global = [...new Set(bindingsOf(lib, skill.bindings).filter(b => b.target.type === 'all').flatMap(b => b.machines))];
    return { ref, name, kind: 'library', section: home.id, exists: true, status: 'with-role', alreadyOn: global, conflictOn: [] };
  });
}

// ---------- roles in the WHERE IT GOES table (0.23.3, C1) ----------

/** What a role row adds to or removes from a role's list: a library skill ("<section>/<name>") or a repository skill. */
export type RoleSkillTarget = { kind: 'library'; section: string; name: string } | { kind: 'repo'; project: string; name: string };

export interface RoleRow {
  /** React key and the role's id: "<section>/<role>" */
  key: string;
  /** the name in data-testids: the role name, or "<section>/<role>" when two sections have a role of that name */
  testKey: string;
  section: string; sectionTitle: string; sectionKind: Section['kind'];
  /** the role lives in another section than the skill: its section is shown */
  otherSection: boolean;
  role: LibRole;
  /** the role lists the skill (a reference, or its own copy) */
  inRole: boolean;
  /** the role carries its own copy of the skill (roles/<role>/skills): shown ticked and not editable */
  copy: boolean;
  /** the exact strings of the role's list that name the skill (what unticking removes) */
  refs: string[];
  editable: boolean; why: string | null;
}

/** The exact strings of a role's list that name a repository skill ("repo:<project>/<name>"). */
export const repoRefsToSkill = (role: Pick<LibRole, 'skillList'>, project: string, name: string) => (role.skillList || []).filter(x => x === `repo:${project}/${name}`);

/** One role as a row of a skill's table: whether it lists the skill, by a reference or as its own copy. */
export function roleRow(lib: Pick<LibraryData, 'sections'>, roleSection: string, role: LibRole, target: RoleSkillTarget, dupNames: Set<string> = new Set()): RoleRow {
  const sec = lib.sections.find(s => s.id === roleSection);
  const refs = target.kind === 'library' ? refsToSkill(lib, role, target.section, target.name) : repoRefsToSkill(role, target.project, target.name);
  const copyNamed = target.kind === 'library' && (role.skills.some(x => x === target.name || x === `${target.section}/${target.name}`)
    || (role.skillRefs || []).some(r => r.kind === 'copy' && r.name === target.name && (!r.section || r.section === target.section)));
  const copy = copyNamed && !refs.length;
  const editable = !copy && !!role.settingsHash;
  const why = copy ? 'The role carries its own copy of this skill (roles/<role>/skills): change it in the role folder.' : !role.settingsHash ? 'This hub does not edit role skill lists yet.' : null;
  return {
    key: `${roleSection}/${role.name}`, testKey: dupNames.has(role.name) ? `${roleSection}/${role.name}` : role.name,
    section: roleSection, sectionTitle: sec?.title || roleSection, sectionKind: sec?.kind || 'team',
    otherSection: target.kind === 'library' ? roleSection !== target.section : true,
    role, inRole: refs.length > 0 || copy, copy, refs, editable, why,
  };
}

/** Role names used by more than one section (their rows are told apart by section in data-testids). */
function duplicateRoleNames(lib: Pick<LibraryData, 'sections'>): Set<string> {
  const seen = new Set<string>(), dup = new Set<string>();
  for (const s of lib.sections) for (const r of s.roles) (seen.has(r.name) ? dup : seen).add(r.name);
  return dup;
}

/** Every role with its section: global roles (no project) and roles by project id. */
export function rolesByProject(lib: Pick<LibraryData, 'sections'>): { global: { section: string; role: LibRole }[]; projects: Map<string, { section: string; role: LibRole }[]> } {
  const global: { section: string; role: LibRole }[] = [];
  const projects = new Map<string, { section: string; role: LibRole }[]>();
  for (const s of lib.sections) for (const role of s.roles) {
    if (!role.project) { global.push({ section: s.id, role }); continue; }
    if (!projects.has(role.project)) projects.set(role.project, []);
    projects.get(role.project)!.push({ section: s.id, role });
  }
  const byName = (a: { role: LibRole }, b: { role: LibRole }) => a.role.name.localeCompare(b.role.name);
  global.sort(byName);
  for (const xs of projects.values()) xs.sort(byName);
  return { global, projects };
}

export interface SkillGridRow extends GridRow {
  /** the roles listed under this row: global roles under All projects, a project's roles under its row */
  roles: RoleRow[];
  /** a project row shown only so its roles are reachable: no binding of this skill yet */
  placeholder?: boolean;
}
export interface SkillGrid extends Omit<WhereGrid, 'rows'> { rows: SkillGridRow[]; roleCount: number }

/**
 * WHERE IT GOES of a library skill with its roles (C1): the machine grid of whereGrid, every global role (from all
 * sections) under All projects, and under each project row the roles whose `project` is that project. A project that
 * has roles but no binding of this skill is added as a row with empty cells (after the bound rows, by name), so its
 * roles are reachable; projects with neither stay behind "Add project".
 */
export function skillGrid(lib: LibraryData, section: string, name: string, ids: string[]): SkillGrid {
  const g = whereGrid(lib, ids);
  const dup = duplicateRoleNames(lib);
  const target: RoleSkillTarget = { kind: 'library', section, name };
  const { global, projects } = rolesByProject(lib);
  const row = (x: { section: string; role: LibRole }) => roleRow(lib, x.section, x.role, target, dup);
  const rows: SkillGridRow[] = g.rows.map(r => ({ ...r, roles: r.type === 'all' ? global.map(row) : r.type === 'project' && r.project ? (projects.get(r.project) || []).map(row) : [] }));
  const all = g.rows.find(r => r.type === 'all')!;
  const extra: SkillGridRow[] = [];
  for (const [project, roles] of projects) {
    if (rows.some(r => r.type === 'project' && r.project === project)) continue;
    const cells = Object.fromEntries(g.columns.map(c => [c.name, { bound: false, covered: all.cells[c.name].bound, tools: [], bindings: [] }]));
    extra.push({ key: `project:${project}`, label: projectName(lib, project), type: 'project', project, cells, ids: [], roles: roles.map(row), placeholder: true });
  }
  extra.sort((a, b) => a.label.localeCompare(b.label));
  const out = [...rows, ...extra];
  return { ...g, rows: out, roleCount: out.reduce((n, r) => n + r.roles.length, 0) };
}

/**
 * The roles of a skill that lives only in a project repository: global roles and the roles of that project, each
 * with whether it lists "repo:<project>/<name>".
 */
export function repoSkillRoleRows(lib: LibraryData, project: string, name: string): { global: RoleRow[]; project: RoleRow[] } {
  const dup = duplicateRoleNames(lib);
  const target: RoleSkillTarget = { kind: 'repo', project, name };
  const { global, projects } = rolesByProject(lib);
  return { global: global.map(x => roleRow(lib, x.section, x.role, target, dup)), project: (projects.get(project) || []).map(x => roleRow(lib, x.section, x.role, target, dup)) };
}

/** The group of a role in the Roles list: "Global", or the name of its project. */
export function roleGroup(lib: LibraryData, r: Pick<LibRole, 'project'>): string {
  return r.project ? projectName(lib, r.project) : 'Global';
}

/** Roles of a section in list order: global roles first, then by project name, by name within a group; each with its group label. */
export function groupedRoles<T extends Pick<LibRole, 'name' | 'project'>>(lib: LibraryData, roles: T[]): { role: T; group: string }[] {
  return roles.map(role => ({ role, group: roleGroup(lib, role) }))
    .sort((a, b) => (a.role.project ? 1 : 0) - (b.role.project ? 1 : 0) || a.group.localeCompare(b.group) || a.role.name.localeCompare(b.role.name));
}

// ---------- the age of the view (C1 cachedAt) ----------

/** "as of 3 min ago" when the view is older than a minute, else null (and null without cachedAt or a bad date). */
export function ageText(cachedAt: string | null | undefined, now: number = Date.now()): string | null {
  if (!cachedAt) return null;
  const t = Date.parse(cachedAt);
  if (!Number.isFinite(t)) return null;
  const s = Math.floor((now - t) / 1000);
  if (s < 60) return null;
  const m = Math.floor(s / 60);
  if (m < 60) return `as of ${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `as of ${h} h ago`;
  return `as of ${plural(Math.floor(h / 24), 'day')} ago`;
}

// ---------- binding ids in the hub's texts ----------

/** A binding id as the hub writes it in notes and refusals ("b_1a2b3c4d"). */
export const BINDING_ID_RE = /\bb_\w+\b/g;
const NOTE_HEAD_RE = /^bindings\.json: (b_\w+) \((skill|role|agent) ([^/\s]+)\/(\S+) -> (.+?)\): ([\s\S]*)$/;

/** A binding in words: "skill release-notes -> all projects on alpha" (null when the library does not know the id). */
export function bindingText(lib: Pick<LibraryData, 'bindings' | 'projectPlaces' | 'inProjects' | 'sections'>, id: string): string | null {
  const b = lib.bindings.find(x => x.id === id);
  if (!b) return null;
  const t = b.target.type === 'all' ? 'all projects' : b.target.type === 'directories' ? b.target.globs.join(', ') : projectName(lib as LibraryData, b.target.project);
  return `${b.item.kind} ${b.item.name} -> ${t}${b.machines.length ? ` on ${b.machines.join(', ')}` : ''}`;
}

/**
 * A hub text without raw binding ids. A note "bindings.json: <id> (<kind> <section>/<name> -> <target>): <text>" becomes
 * "<kind> <name> -> <project name or all projects> on <machines>: <text>"; any other id is replaced by the binding in
 * words, or by "a binding" when the library does not know it.
 */
export function readableNote(lib: Pick<LibraryData, 'bindings' | 'projectPlaces' | 'inProjects' | 'sections'>, text: string): string {
  const m = text.match(NOTE_HEAD_RE);
  if (m) {
    const [, id, kind, , name, target, rest] = m;
    const b = lib.bindings.find(x => x.id === id);
    const where = /^project /.test(target) ? projectName(lib as LibraryData, target.slice(8)) : /^all( projects)?$/i.test(target) ? 'all projects' : target;
    const on = b?.machines.length ? ` on ${b.machines.join(', ')}` : '';
    return `${kind} ${name} -> ${where}${on}: ${readableNote(lib, rest)}`;
  }
  return text.replace(BINDING_ID_RE, id => bindingText(lib, id) || 'a binding');
}

/** The binding a note is about ("bindings.json: <id> (...)"), null for any other note. */
export const noteBinding = (text: string): string | null => text.match(NOTE_HEAD_RE)?.[1] ?? null;

/**
 * Notes of a deploy preview or result that only repeat what the source bar says about bindings.json: the same text, or
 * a note about a binding the source notes already name. They are left out of the drawer and the deploy result.
 */
export function isSourceNote(lib: Pick<LibraryData, 'bindingsFile'> | null | undefined, text: string): boolean {
  const notes = lib?.bindingsFile?.notes || [];
  if (notes.includes(text)) return true;
  const id = noteBinding(text);
  return !!id && notes.some(n => noteBinding(n) === id);
}

/** The source bar's notes: one summary line ("2 notes") over the list, each note readable. */
export function sourceNotesModel(lib: LibraryData): { summary: string | null; items: string[] } {
  const items = [...new Set((lib.bindingsFile?.notes || []).map(n => readableNote(lib, n)))];
  return { summary: items.length ? plural(items.length, 'note') : null, items };
}

// ---------- source of skills and roles ----------

export interface SourceModel {
  source: 'bindings' | 'mappings' | null;
  label: string;
  tone: 'ok' | 'info' | 'bad';
  note: string | null;
  blocked: string | null;
  errors: string[];
  notes: string[];
  canInit: boolean;
  initHidden: string | null;
}

/** The source marker: "Source: bindings.json" or "Source: node mappings", with the hub's note, errors and notes. */
export function sourceModel(lib: LibraryData): SourceModel {
  const f = lib.bindingsFile || null;
  const errors = (f?.errors || []).map(e => readableNote(lib, e));
  const notes = (f?.notes || []).map(n => readableNote(lib, n));
  if (!lib.source) return { source: null, label: 'Source: node mappings', tone: 'info', note: 'this hub does not read bindings.json yet', blocked: null, errors, notes, canInit: false, initHidden: null };
  if (lib.source === 'bindings') {
    const where = f?.armory ? ` in ${f.armory}` : '';
    const blocked = lib.deployBlocked || null;
    return { source: 'bindings', label: `Source: bindings.json${where}`, tone: blocked || f?.valid === false ? 'bad' : 'ok', note: blocked ? null : lib.sourceNote || null, blocked, errors, notes, canInit: false, initHidden: null };
  }
  const reason = lib.sourceReason ?? null;
  return {
    source: 'mappings', label: 'Source: node mappings', tone: 'info', note: lib.sourceNote || null, blocked: lib.deployBlocked || null, errors, notes,
    canInit: reason === 'no-file',
    initHidden: reason === 'no-file' ? null : reason === 'agent-too-old' ? 'Use bindings.json needs the agent that holds the private section to be upgraded first.' : reason === 'no-personal' ? 'Use bindings.json needs a private section.' : null,
  };
}

export const diffLine = (d: Difference, lib?: Pick<LibraryData, 'tools'> | null) => `${d.kind}: ${d.name} on ${d.node} (${d.place === 'dir' ? 'folder' : toolLabel(lib || null, d.place)})`;

/** One line for a check: "Matches ...: N places" or "N differences ...". */
export function checkText(c: CheckResult, what: string): string {
  return c.ok ? `${what}: ${plural(c.places, 'place')}, no differences` : `${what}: ${plural(c.count, 'difference')}`;
}

/**
 * 0.23.2: the comparison of the bindings with the old node mappings. Once bindings.json is the source, differences
 * from the mappings are what the user changed in the library, not a problem: plain information, never a warning.
 */
export function mappingsCompareText(c: CheckResult): string {
  return c.ok ? checkText(c, 'Compared with the node mappings')
    : `Differs from the old node mappings in ${plural(c.count, 'place')}. Expected after changes made in the library: the mappings are no longer the source.`;
}

export interface InitPreview {
  armory: string; path: string; content: string; bindings: Binding[];
  check: { mappings: CheckResult | null; delivery: CheckResult | null };
  errors: string[]; mirror: { path: string; skills: string[]; roles: string[] }[]; notes: string[];
  refused: string | null; written: boolean; commit: any;
}

/** The bindings.json preview: what would be written and whether confirming is allowed. */
export function initPreviewModel(p: InitPreview) {
  const checks = [['Same as the node mappings', p.check?.mappings], ['Same delivery as today', p.check?.delivery]] as const;
  const lines = checks.filter(([, c]) => c).map(([what, c]) => ({ what, ok: c!.ok, text: checkText(c!, what), differences: c!.differences }));
  const count = lines.reduce((n, l) => n + l.differences.length, 0);
  return {
    file: `${p.armory}/${p.path}`, records: p.bindings?.length ?? 0, lines, differenceCount: count,
    mirror: (p.mirror || []).map(m => `${m.path}: skills ${m.skills.join(', ') || 'none'}; roles ${m.roles.join(', ') || 'none'}`),
    notes: p.notes || [], errors: p.errors || [], refused: p.refused || null,
    canConfirm: !p.refused && !(p.errors || []).length,
  };
}

export function commitText(commit: any): string {
  if (!commit) return 'Not committed: auto-commit is off for this armory.';
  if (commit.committed) return `Committed${commit.head ? ` as ${commit.head}` : ''}.`;
  return commit.error ? `Not committed: ${commit.error}` : 'Not committed.';
}

// ---------- visibility ----------

export interface VisMachine { node: string; state: string; reason: string | null }
export interface VisPlace { node: string; tool: string; project: string | null; projectName: string | null; state: string; reason: string | null; skills: Record<string, string> | null; duplicates: string[] }
export interface VisDiff { node: string; tool: string; project: string | null; name: string; kind: string; before: string | null; after: string | null }
export interface VisIncomparable { node: string; tool: string; project: string | null; before: string; now: string; reason: string | null }
export interface Visibility {
  at: string; machines: VisMachine[]; projects: { id: string; name: string }[]; projectsError: string | null; places: VisPlace[];
  compare?: { id: string; at: string; note: string | null; ok: boolean; count: number; differences: VisDiff[]; incomparable: VisIncomparable[] };
}
export interface Snapshot { id: string; at: string; actor?: string; note: string | null; places: number; readable: number; unavailable: { node: string; state: string; reason: string | null }[] }

export const MACHINE_STATE: Record<string, string> = { ok: 'online', offline: 'offline', 'old-agent': 'agent too old', error: 'error' };
export const machineStateText = (state: string) => MACHINE_STATE[state] || state;

export interface VisCell { state: string; text: string; count: number; duplicates: string[]; reason: string | null }
export interface VisMachineModel { node: string; state: string; stateText: string; reason: string | null; tools: string[]; rows: { project: string | null; label: string; cells: Record<string, VisCell | null> }[] }

/** Current visibility per machine: rows = outside projects + each project, columns = tools, cell = skills a session sees. */
export function visibilityModel(v: Visibility, toolOrder: string[] = Object.keys(DEFAULT_TOOL_LABELS)): VisMachineModel[] {
  return v.machines.map(m => {
    const places = v.places.filter(p => p.node === m.node);
    const tools = sortLike([...new Set(places.map(p => p.tool))], toolOrder);
    const keys: (string | null)[] = [];
    for (const p of places) if (!keys.includes(p.project)) keys.push(p.project);
    keys.sort((a, b) => (a === null ? -1 : b === null ? 1 : 0));
    const rows = m.state === 'ok' ? keys.map(project => ({
      project,
      label: placeName(v, project, places.find(p => p.project === project)?.projectName ?? null),
      cells: Object.fromEntries(tools.map(t => {
        const p = places.find(x => x.tool === t && x.project === project);
        if (!p) return [t, null];
        const count = p.skills ? Object.keys(p.skills).length : 0;
        const text = p.state === 'ok' ? plural(count, 'skill') : p.state;
        return [t, { state: p.state, text, count, duplicates: p.duplicates || [], reason: p.reason }];
      })),
    })) : [];
    return { node: m.node, state: m.state, stateText: machineStateText(m.state), reason: m.reason, tools, rows };
  });
}

function placeName(v: Visibility, project: string | null, name: string | null) {
  if (project === null) return 'Outside projects';
  if (project === '*') return 'Projects (not read)';
  return name || v.projects.find(p => p.id === project)?.name || project.split('/').pop() || project;
}

const DIFF_KIND: Record<string, string> = { added: 'added', removed: 'removed', changed: 'changed', 'duplicate-added': 'now seen twice', 'duplicate-removed': 'no longer seen twice' };

/** "Compare with snapshot": differences grouped by place, and places that could not be compared (never "sees nothing"). */
export function compareModel(v: Visibility, lib?: Pick<LibraryData, 'tools'> | null) {
  const c = v.compare;
  if (!c) return null;
  const where = (x: { node: string; tool: string; project: string | null }) => `${x.node} · ${toolLabel(lib || null, x.tool)} · ${placeName(v, x.project, null)}`;
  const groups: { place: string; items: { name: string; kind: string; text: string }[] }[] = [];
  for (const d of c.differences) {
    const place = where(d);
    let g = groups.find(x => x.place === place);
    if (!g) groups.push(g = { place, items: [] });
    g.items.push({ name: d.name, kind: d.kind, text: `${d.name}: ${DIFF_KIND[d.kind] || d.kind}` });
  }
  const incomparable = c.incomparable.map(i => ({ place: where(i), text: `${where(i)}: ${stateWord(i.before)} then, ${stateWord(i.now)} now${i.reason ? ` (${i.reason})` : ''}` }));
  const summary = c.ok ? 'Same skills everywhere as in the snapshot.' : [c.count ? plural(c.count, 'difference') : null, incomparable.length ? `${incomparable.length} not comparable` : null].filter(Boolean).join(', ');
  return { id: c.id, at: c.at, note: c.note, ok: c.ok, summary, groups, incomparable };
}
const stateWord = (s: string) => s === 'absent' ? 'not there' : machineStateText(s);

export function snapshotText(s: Snapshot): string {
  const un = s.unavailable.length ? `, unavailable: ${s.unavailable.map(u => `${u.node} (${machineStateText(u.state)})`).join(', ')}` : '';
  return `${s.readable} of ${plural(s.places, 'place')} read${un}`;
}

// ---------- agents (0.27.0) ----------

/** One agent file in a project checkout (GET /api/armory/library/project-agents): `section` = the library section it is connected to. */
export interface ProjectAgentEntry { machine: string; project: string; projectName?: string | null; checkout: string; name: string; description: string | null; path: string; hash: string; section?: string | null }
/** A project agent as the Library shows it: one row per project and name, with the machines that hold it. */
export interface ProjectAgent { project: string; name: string; description: string | null; copies: { machine: string; checkout: string; path: string; hash: string }[]; section: string | null }
export interface AgentProject { id: string; name: string; agents: ProjectAgent[] }

/** The project agents grouped by project (sorted by project name) and by name; `section` = the first connected section any copy reports. */
export function projectAgentGroups(lib: Pick<LibraryData, 'projectPlaces' | 'inProjects' | 'sections'>, entries: ProjectAgentEntry[]): AgentProject[] {
  const byProject = new Map<string, Map<string, ProjectAgent>>();
  const names = new Map<string, string>();
  for (const e of entries || []) {
    if (!e?.project || !e.name) continue;
    if (e.projectName && !names.has(e.project)) names.set(e.project, e.projectName);
    if (!byProject.has(e.project)) byProject.set(e.project, new Map());
    const m = byProject.get(e.project)!;
    let a = m.get(e.name);
    if (!a) m.set(e.name, a = { project: e.project, name: e.name, description: e.description ?? null, copies: [], section: null });
    if (!a.description && e.description) a.description = e.description;
    if (!a.section && e.section) a.section = e.section;
    a.copies.push({ machine: e.machine, checkout: e.checkout, path: e.path, hash: e.hash });
  }
  return [...byProject.entries()].map(([id, m]) => ({ id, name: names.get(id) || projectName(lib as LibraryData, id), agents: [...m.values()].sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The second line of a project agent row: "in repo · <machines>", or the section it is connected to. */
export function projectAgentSummary(a: ProjectAgent): string {
  const machines = [...new Set(a.copies.map(c => c.machine))].join(', ');
  return a.section ? `in library (${a.section}) · ${machines}` : `in repo · ${machines}`;
}

/** "In project folders" of the left column: projects with skills (in their order), then projects with agents only; count = skills + agents. */
export function navProjects(inProjects: Pick<InProject, 'id' | 'name' | 'skills'>[], agentProjects: AgentProject[] | null): { id: string; name: string; count: number }[] {
  const agents = new Map((agentProjects || []).map(p => [p.id, p]));
  const out = inProjects.map(p => ({ id: p.id, name: p.name, count: p.skills.length + (agents.get(p.id)?.agents.length || 0) }));
  for (const p of agentProjects || []) if (!out.some(x => x.id === p.id) && p.agents.length) out.push({ id: p.id, name: p.name, count: p.agents.length });
  return out;
}
