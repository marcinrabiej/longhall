// Library view (0.19.0, read-only): the armories shown as one library of sections with skills and roles, and the
// binding records (what goes where: project scope, machines, tools) derived from today's node mappings. Nothing here
// writes. `check` expands the bindings back into places and compares them with the desired state the deploy computes,
// so the records can replace the mappings only when they describe exactly what Longhall delivers.
// 0.23.0: bindings.json in the personal armory is the source once written ("Use bindings.json"): the view reports the
// source, the stored records and both check variants; mirrorEdits computes the rollback mirror the service writes.
import { LoadedArmory, DesiredNode, NodeMapping, Binding, BindingTarget as ModelBindingTarget, mappingFor, pick, roleDeliveryErrors, resolveRoleSkills, RoleSkillItem, toolOn, teamPluginExclusions } from '../../../agent/src/armory/model.mjs';
import { TOOL_META, TOOL_IDS, appliesTo } from '../../../agent/src/armory/toolmeta.mjs';
import { validGlob } from '../../../agent/src/armory/teams.mjs';
import { sha256, stableStringify, serializeJson } from '../../../agent/src/armory/util.mjs';
import { ANTIGRAVITY_BUILTIN_AGENTS } from '../../../agent/src/armory/agentfmt.mjs';
import { randomBytes } from 'node:crypto';

/** 0.23.0: the record type lives in the shared model (bindings.json drives the deploy); `project` targets are kept, not delivered yet. */
export type BindingTarget = ModelBindingTarget;
export type LibraryBinding = Binding;
export interface LibraryCopy {
  project: string; projectId: string; node: string; dir: 'claude' | 'agents'; state: 'same' | 'differs' | 'link'; git: string | null;
  /** 0.23.3: git tracks it in that checkout (agents before 0.23.3: from its git state) */
  tracked: boolean;
  /** 0.23.3: the folder is a symbolic link */
  link: boolean;
}
export interface LibraryDifference { node: string; place: string; name: string; kind: 'missing' | 'extra' | 'changed' }

const textOf = (f: { encoding: string; content: string } | undefined) => !f ? null : f.encoding === 'utf8' ? f.content : Buffer.from(f.content, 'base64').toString('utf8');
const roleMeta = (a: LoadedArmory, name: string): any => { try { return JSON.parse(textOf(a.roles[name]?.find(f => f.path === 'longhall.json')) || '{}') || {}; } catch { return {}; } };
/** 0.25.x: sha256 of roles/<name>/longhall.json as stored ('' when there is none): the version the role-skills edit checks. */
export const roleSettingsHash = (a: LoadedArmory, name: string) => sha256(textOf(a.roles[name]?.find(f => f.path === 'longhall.json')) ?? '');
const roleSkills = (a: LoadedArmory, name: string) => [...new Set((a.roles[name] || []).filter(f => f.path.startsWith('skills/') && f.path.split('/').length >= 3).map(f => f.path.split('/')[1]))].sort();

/** The order in which computeDesired applies armories: a later one wins a skill of the same name. */
const applyOrder = (armories: LoadedArmory[]) => [...armories.filter(a => a.kind === 'team'), ...armories.filter(a => a.kind === 'personal')];
const teamDirs = (m: NodeMapping) => [...new Set((m.directories || []).filter(g => validGlob(g)))].sort();

/** One record per item, target and tool set, with the machines that have exactly that. */
export function deriveBindings(armories: LoadedArmory[], nodes: string[]): LibraryBinding[] {
  const groups = new Map<string, LibraryBinding>();
  const add = (item: LibraryBinding['item'], target: BindingTarget, tools: string[], node: string) => {
    const key = stableStringify({ item, target, tools });
    let b = groups.get(key);
    if (!b) { b = { id: `b_${sha256(key).slice(0, 8)}`, item, target, machines: [], tools }; groups.set(key, b); }
    if (!b.machines.includes(node)) b.machines.push(node);
  };
  for (const a of applyOrder(armories)) {
    for (const node of nodes) {
      const m = a.kind === 'team' ? a.nodes[node] : mappingFor(a, node);
      if (!m) continue;
      if (a.kind === 'team' && !m.global) {
        // a team mapped to directories: its whole plugin (Claude Code only) reaches those directories
        const globs = teamDirs(m);
        if (!globs.length) continue;
        const target: BindingTarget = { type: 'directories', globs };
        for (const n of Object.keys(a.skills).sort()) add({ section: a.name, kind: 'skill', name: n }, target, ['claude'], node);
        for (const n of Object.keys(a.roles).sort()) add({ section: a.name, kind: 'role', name: n }, target, ['claude'], node);
        continue;
      }
      for (const n of pick(m.skills, Object.keys(a.skills).sort()).names) {
        const tools = TOOL_META.filter(t => toolOn(m, t.id, 'skills') && appliesTo(a.skills[n].meta, t.id) && !t.builtinSkills.includes(n)).map(t => t.id as string);
        if (tools.length) add({ section: a.name, kind: 'skill', name: n }, { type: 'all' }, tools, node);
      }
      if (a.kind === 'personal') {
        for (const n of pick(m.roles, Object.keys(a.roles).sort()).names) {
          if (!roleDeliveryErrors(a, n, armories).length) add({ section: a.name, kind: 'role', name: n }, { type: 'all' }, [...TOOL_IDS], node);
        }
      }
    }
  }
  return [...groups.values()].map(b => ({ ...b, machines: b.machines.sort() }));
}

/**
 * 0.27.0: the place key of a library agent in one tool on a node (`node|<tool>|agent:<name>`): next to the skill places
 * `node|<tool>|<skill>` without a clash (a skill name has no colon).
 */
export const agentPlaceKey = (node: string, tool: string, name: string) => `${node}|${tool}|agent:${name}`;
/** 0.27.0: does a bound agent reach this tool (no errors, its longhall.json allows the tool, not an Antigravity built-in name)? */
export const agentReaches = (ag: LoadedArmory['agents'][string] | undefined, tool: string, name: string) => !!ag && !ag.errors.length && appliesTo(ag.meta, tool) && !(tool === 'antigravity' && ANTIGRAVITY_BUILTIN_AGENTS.includes(name));

/**
 * Every place the bindings put something: `node|place|name` -> the section and content that land there. 0.27.0:
 * agents with target all as `node|<tool>|agent:<name>` -> `section:hash` (only the tools the deploy renders them for).
 */
export function expandBindings(bindings: LibraryBinding[], armories: LoadedArmory[]): Map<string, string> {
  const out = new Map<string, string>();
  const by = new Map(armories.map(a => [a.name, a]));
  for (const b of bindings) {
    const a = by.get(b.item.section);
    if (!a) continue;
    // project targets are delivered into project checkouts (0.24.0, DesiredNode.libraryProjects), not into these places
    if (b.target?.type === 'project') continue;
    for (const node of b.machines) {
      if (b.item.kind === 'role') {
        if (b.target.type === 'all') out.set(`${node}|role|${b.item.name}`, a.name);
        continue;
      }
      if (b.item.kind === 'agent') {
        const ag = a.agents?.[b.item.name];
        if (b.target.type === 'all') for (const t of b.tools) if (agentReaches(ag, t, b.item.name)) out.set(agentPlaceKey(node, t, b.item.name), `${a.name}:${ag!.hash}`);
        continue;
      }
      if (b.target.type === 'directories') { out.set(`${node}|plugin:${a.name}|${b.item.name}`, a.name); continue; }
      const hash = a.skills[b.item.name]?.hash;
      for (const t of b.tools) out.set(`${node}|${t}|${b.item.name}`, `${a.name}:${hash}`);
    }
  }
  return out;
}

/**
 * 0.23.0: the places a stored bindings.json gives, as the deploy reads it: the records, except that the team plugins'
 * places need the teams' directory mappings too (the globs come from nodes/<node>.json, not from the record), minus
 * what teamPluginExclusions leaves out. 0.23.1: a team skill is in the plugin only when a stored "directories" record
 * of it lists the node, so an unbound team skill has no place at all (and no check counts it as missing).
 */
export function expandStoredBindings(records: LibraryBinding[], armories: LoadedArmory[], nodes: string[]): Map<string, string> {
  const out = expandBindings(records.filter(b => b?.target?.type !== 'directories'), armories);
  for (const t of armories.filter(a => a.kind === 'team')) {
    for (const node of nodes) {
      const m = t.nodes[node];
      if (!m || m.global || !teamDirs(m).length) continue;
      const ex = teamPluginExclusions(t, node, records);
      for (const n of Object.keys(t.skills)) if (!ex.skills.has(n)) out.set(`${node}|plugin:${t.name}|${n}`, t.name);
    }
  }
  return out;
}

/** The same places as the deploy computes them. */
export function desiredPlaces(desired: Record<string, DesiredNode>, armories: LoadedArmory[]): Map<string, string> {
  const out = new Map<string, string>();
  const by = new Map(armories.map(a => [a.name, a]));
  for (const [node, d] of Object.entries(desired)) {
    for (const t of TOOL_META) for (const s of d.tools?.[t.id]?.skills || []) out.set(`${node}|${t.id}|${s.name}`, `${s.armory}:${s.hash}`);
    for (const t of TOOL_META) for (const g of d.tools?.[t.id]?.agents || []) out.set(agentPlaceKey(node, t.id, g.name), `${g.armory}:${g.hash}`);
    for (const x of d.dirs) {
      if (x.rel.startsWith('roles/')) out.set(`${node}|role|${x.rel.slice(6)}`, x.armory);
      else if (x.rel.startsWith('marketplaces/')) {
        const team = by.get(x.armory);
        const names = new Set(x.files.map(f => f.path.match(new RegExp(`^plugins/${x.armory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/skills/([^/]+)/SKILL\\.md$`))?.[1]).filter(Boolean) as string[]);
        // role skills also sit in the plugin as <role>-<skill>: only the team's own skills are library items
        for (const n of names) if (team?.skills[n]) out.set(`${node}|plugin:${x.armory}|${n}`, x.armory);
      }
    }
  }
  return out;
}

export function compareBindings(expanded: Map<string, string>, wanted: Map<string, string>) {
  const differences: LibraryDifference[] = [];
  const split = (k: string) => { const [node, place, ...r] = k.split('|'); return { node, place, name: r.join('|') }; };
  for (const [k, v] of wanted) {
    if (!expanded.has(k)) differences.push({ ...split(k), kind: 'missing' });
    else if (expanded.get(k) !== v) differences.push({ ...split(k), kind: 'changed' });
  }
  for (const k of expanded.keys()) if (!wanted.has(k)) differences.push({ ...split(k), kind: 'extra' });
  return { ok: differences.length === 0, places: wanted.size, count: differences.length, differences: differences.slice(0, 50) };
}

/**
 * 0.23.0: everything the deploy delivers per node (skills per tool, Longhall-owned directories: roles, guards, team
 * marketplaces) with the content hash: `node|<tool>|<skill>` and `node|dir|<rel>` -> `armory:hash`. Comparing two of
 * these says whether two ways of computing the desired state deliver exactly the same.
 */
export function deliveryPlaces(desired: Record<string, DesiredNode>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [node, d] of Object.entries(desired)) {
    for (const t of TOOL_META) for (const s of d.tools?.[t.id]?.skills || []) out.set(`${node}|${t.id}|${s.name}`, `${s.armory}:${s.hash}`);
    // 0.27.0: agents as rendered for the tool (contentHash: what lands in the file)
    for (const t of TOOL_META) for (const g of d.tools?.[t.id]?.agents || []) out.set(agentPlaceKey(node, t.id, g.name), `${g.armory}:${g.contentHash}`);
    for (const x of d.dirs) out.set(`${node}|dir|${x.rel}`, `${x.armory}:${x.hash}`);
  }
  return out;
}

/** A new random binding id (b_ + 8 hex) not in `taken` - for records created later (editing); init keeps derived ids. */
export function newBindingId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  for (;;) { const id = `b_${randomBytes(4).toString('hex')}`; if (!used.has(id)) return id; }
}

/** bindings.json text as Longhall writes it (2-space JSON, records and unknown fields kept as they are). */
export const bindingsText = (bindings: LibraryBinding[], extra: Record<string, any> = {}) => JSON.stringify({ ...extra, version: 1, bindings }, null, 2) + '\n';

export interface MirrorEdit { path: string; content: string; skills: string[]; roles: string[] }
/**
 * 0.23.0 rollback mirror: the skills and roles lists of the personal armory's nodes/<node>.json rewritten to what its
 * bindings with target "all" imply, so an older hub (which ignores bindings.json) delivers the same personal set.
 * Only nodes the armory covers already (a nodes file or the manifest's node list) - a new nodes file would make the
 * armory cover the node with layers and settings too. A list that already selects the same set is left as it is.
 * Notes name what an older hub would still deliver differently (per-tool choices a node list cannot express).
 */
export function mirrorEdits(home: LoadedArmory, bindings: LibraryBinding[], machines: string[]): { edits: MirrorEdit[]; notes: string[] } {
  const edits: MirrorEdit[] = [];
  const notes: string[] = [];
  const all = bindings.filter(b => b?.target?.type === 'all' && b.item?.section === home.name);
  // 0.27.0: node lists cannot express agents, and a hub before 0.27.0 refuses a bindings.json that names one
  if (bindings.some(b => b?.item?.kind === 'agent')) notes.push('rollback mirror: agents have no node list - a hub before 0.27.0 refuses this bindings.json (BAD_BINDINGS) until the agent bindings are removed');
  const nodes = [...new Set([...machines, ...Object.keys(home.nodes), ...all.flatMap(b => b.machines || [])])].sort();
  const skillNames = Object.keys(home.skills).sort();
  const roleNames = Object.keys(home.roles).sort();
  for (const node of nodes) {
    const on = all.filter(b => (b.machines || []).includes(node));
    const skills = [...new Set(on.filter(b => b.item.kind === 'skill' && home.skills[b.item.name]).map(b => b.item.name))].sort();
    const roles = [...new Set(on.filter(b => b.item.kind === 'role' && home.roles[b.item.name]).map(b => b.item.name))].sort();
    const m = mappingFor(home, node);
    if (!m) {
      if (skills.length || roles.length) notes.push(`rollback mirror: ${home.name} does not cover ${node} (no nodes/${node}.json), so an older hub would not deliver its bound skills and roles there`);
      continue;
    }
    const same = (sel: string[] | '*' | undefined, all0: string[], want: string[]) => { const have = pick(sel, all0).names.slice().sort(); return have.length === want.length && have.every((x, i) => x === want[i]); };
    for (const n of skills) {
      const tools = new Set(on.filter(b => b.item.kind === 'skill' && b.item.name === n).flatMap(b => b.tools || []));
      const old = TOOL_META.filter(t => toolOn(m, t.id, 'skills') && appliesTo(home.skills[n].meta, t.id) && !t.builtinSkills.includes(n)).map(t => t.id as string);
      const now = TOOL_META.filter(t => tools.has(t.id) && appliesTo(home.skills[n].meta, t.id) && !t.builtinSkills.includes(n)).map(t => t.id as string);
      if (old.join() !== now.join()) notes.push(`rollback mirror: an older hub would deliver ${n} on ${node} to ${old.join(', ') || 'no tool'} (bindings.json: ${now.join(', ') || 'no tool'})`);
    }
    if (same(m.skills, skillNames, skills) && same(m.roles, roleNames, roles)) continue;
    const path = `nodes/${node}.json`;
    const f = home.files.get(path);
    const original = f ? (f.encoding === 'utf8' ? f.content : Buffer.from(f.content, 'base64').toString('utf8')) : null;
    const next = { ...(home.nodes[node] || {}), skills, roles };
    edits.push({ path, content: serializeJson(next, original), skills, roles });
  }
  return { edits, notes };
}

/** Copies of a library skill in project folders on the machines. */
function copiesOf(name: string, hash: string, projects: any[]): LibraryCopy[] {
  const out: LibraryCopy[] = [];
  for (const p of projects) for (const [node, c] of Object.entries<any>(p.cells || {})) {
    if (c?.state !== 'ok') continue;
    for (const [dir, list] of [['claude', c.skills], ['agents', c.agentsFolder === 'claude' ? null : c.agents]] as const) {
      const s = list?.[name];
      if (!s) continue;
      out.push({ project: p.name, projectId: p.id, node, dir, state: s.link ? 'link' : s.hash === hash ? 'same' : 'differs', git: s.git ?? null,
        tracked: typeof s.tracked === 'boolean' ? s.tracked : s.git === 'clean' || s.git === 'modified', link: typeof s.symlink === 'boolean' ? s.symlink : !!s.link });
    }
  }
  return out;
}

/** Per machine: is the role delivered there, and is the skill a global skill there already (as the deploy delivers it). */
export interface RoleSkillMachine {
  node: string;
  /** the deploy delivers this role to the machine */
  role: boolean;
  /** Claude Code: the deploy delivers a global skill of this name - same content, other content, or none (null) */
  global: 'same' | 'differs' | null;
  /** the same per tool (claude, codex, antigravity) */
  tools: Record<string, 'same' | 'differs' | null>;
  /** repo references: the project's checkout there has the skill (present), lacks it (absent), there is no checkout (no-checkout), or unknown */
  project?: 'present' | 'absent' | 'no-checkout' | 'unknown';
}
export interface RoleSkillView extends RoleSkillItem {
  /**
   * For the panel's chips: loaded-once (a global copy with the same content on every machine with the role: the agent
   * does not load the role's copy), conflict (a global skill of that name with other content on some machine: the
   * session keeps its own), with-role (comes only with the role; also every copy in the role), in-project (repo
   * reference), missing (a library reference to a skill that does not exist).
   */
  status: 'loaded-once' | 'conflict' | 'with-role' | 'in-project' | 'missing';
  /** machines where the same content is a global Claude Code skill already */
  alreadyOn: string[];
  /** machines where a global Claude Code skill of that name has other content */
  conflictOn: string[];
  machines: RoleSkillMachine[];
}

/** 0.23.0: the skills of one role for the library view (GET /api/armory/library, roles[].skillRefs). */
export function roleSkillView(a: LoadedArmory, role: string, armories: LoadedArmory[], desired: Record<string, DesiredNode>, nodes: string[], projects: any[]): RoleSkillView[] {
  const { items } = resolveRoleSkills(a, role, armories);
  return items.map(it => {
    const machines: RoleSkillMachine[] = nodes.map(node => {
      const d = desired[node];
      const tools: Record<string, 'same' | 'differs' | null> = {};
      for (const t of TOOL_META) { const g = d?.tools?.[t.id]?.skills.find(x => x.name === it.name); tools[t.id] = !g ? null : it.hash && g.hash === it.hash ? 'same' : 'differs'; }
      const m: RoleSkillMachine = { node, role: !!d?.dirs.some(x => x.rel === `roles/${role}` && x.armory === a.name), global: tools.claude ?? null, tools };
      if (it.kind === 'repo') {
        const p = projects.find(x => x.id === it.project);
        const c = p?.cells?.[node];
        m.project = !p || !c ? 'unknown' : c.state === 'ok' ? (c.skills?.[it.name] ? 'present' : 'absent') : c.state === 'missing' ? 'no-checkout' : 'unknown';
      }
      return m;
    });
    const scope = machines.some(m => m.role) ? machines.filter(m => m.role) : machines;
    const alreadyOn = machines.filter(m => m.global === 'same').map(m => m.node);
    const conflictOn = machines.filter(m => m.global === 'differs').map(m => m.node);
    let exists = it.exists;
    if (it.kind === 'repo' && machines.some(m => m.project === 'present')) exists = true;
    else if (it.kind === 'repo' && machines.length && machines.every(m => m.project === 'absent' || m.project === 'no-checkout') && machines.some(m => m.project === 'absent')) exists = false;
    const status: RoleSkillView['status'] = it.kind === 'repo' ? 'in-project'
      : it.kind === 'copy' ? 'with-role'
      : !it.exists ? 'missing'
      : scope.some(m => m.global === 'differs') ? 'conflict'
      : scope.length && scope.every(m => m.global === 'same') ? 'loaded-once'
      : 'with-role';
    return { ...it, exists, status, alreadyOn, conflictOn, machines };
  });
}

/** 0.23.0: where the deploy takes skills and roles from (ArmoryService.bindingsState). */
export interface BindingsSource {
  source: 'bindings' | 'mappings';
  /** why the mappings decide: no-personal (no personal armory), no-file, agent-too-old; null with source bindings */
  reason: 'no-personal' | 'no-file' | 'agent-too-old' | null;
  /** the personal armory that holds bindings.json (the first registered personal armory) */
  armory: string | null;
  /** the file is there (false also when an older agent of the armory's machine cannot return it) */
  present: boolean;
  /** records as read (null = no file, or not a JSON object with a bindings list) */
  records: LibraryBinding[] | null;
  /** validation problems (bindingsErrors); with source bindings any problem blocks the deploy of every node */
  errors: string[];
  notes: string[];
  /** 0.25.x: sha256 of the stored file text (null = no file read): the expectHash of library edits */
  hash?: string | null;
}

export function buildLibrary(input: { armories: LoadedArmory[]; desired: Record<string, DesiredNode>; nodes: { name: string; status?: string; tools?: Record<string, any> }[]; projects?: any; projectsError?: string | null; loadErrors?: { name: string; error: string }[];
  /** 0.23.0: the source of skills and roles and the desired state the node mappings give (= `desired` when they decide) */
  bindings?: BindingsSource; desiredMappings?: Record<string, DesiredNode> }) {
  const { armories, desired, nodes } = input;
  const projects: any[] = input.projects?.projects || [];
  const derived = deriveBindings(armories, nodes.map(n => n.name));
  const src: BindingsSource = input.bindings || { source: 'mappings', reason: 'no-file', armory: null, present: false, records: null, errors: [], notes: [] };
  const valid = src.source === 'bindings' && !src.errors.length && !!src.records;
  // the records shown: the file when it is the (valid) source, else the derivation from the mappings
  const bindings = valid ? src.records! : derived;
  const desiredMappings = input.desiredMappings || desired;
  const mappingsCheck = compareBindings(expandBindings(derived, armories), desiredPlaces(desiredMappings, armories));
  const storedCheck = valid ? compareBindings(expandStoredBindings(src.records!, armories, Object.keys(desired)), desiredPlaces(desired, armories)) : null;
  // what changes on the machines between the two sources (missing = the mappings deliver it, the file does not)
  const delivery = valid ? compareBindings(deliveryPlaces(desired), deliveryPlaces(desiredMappings)) : null;
  const personal = armories.filter(a => a.kind === 'personal');
  const inLibrary = new Set(armories.flatMap(a => Object.keys(a.skills)));
  const sections = [...personal, ...armories.filter(a => a.kind === 'team')].map(a => ({
    id: a.name,
    title: a.manifest?.title || (a.kind === 'personal' && personal.length === 1 ? 'Private' : a.name),
    kind: a.kind === 'personal' ? 'private' as const : 'team' as const,
    node: a.ref.node, path: a.ref.path,
    errors: a.errors,
    skills: Object.entries(a.skills).sort(([x], [y]) => x.localeCompare(y)).map(([name, s]) => ({
      name, description: s.description, hash: s.hash, files: s.files.length,
      // 0.25.x: where the skill was imported from (skills/<name>/longhall.json "source"), null when unknown
      source: s.meta && typeof s.meta === 'object' && s.meta.source && typeof s.meta.source === 'object' ? s.meta.source : null,
      bindings: bindings.filter(b => b.item.section === a.name && b.item.kind === 'skill' && b.item.name === name).map(b => b.id),
      copies: copiesOf(name, s.hash, projects),
    })),
    // 0.27.0: agents (agents/<name>/AGENT.md), the same fields as a skill plus why it cannot be delivered (errors)
    agents: Object.entries(a.agents || {}).sort(([x], [y]) => x.localeCompare(y)).map(([name, g]) => ({
      name, description: g.description, hash: g.hash, files: g.files.length,
      source: g.meta && typeof g.meta === 'object' && g.meta.source && typeof g.meta.source === 'object' ? g.meta.source : null,
      bindings: bindings.filter(b => b.item.section === a.name && b.item.kind === 'agent' && b.item.name === name).map(b => b.id),
      // hand-made copies in project folders are not scanned for agents (GET /api/armory/library/project-agents lists them)
      copies: [] as LibraryCopy[],
      errors: g.errors,
    })),
    roles: Object.keys(a.roles).sort().map(name => {
      const y = roleMeta(a, name);
      // 0.23.3: the project the role belongs to (grouping in the panel; an unknown id is a note, not an error)
      const project = typeof y.project === 'string' && y.project ? y.project : null;
      const reg = project && input.projects ? projects.find(p => p.id === project) : null;
      return {
        project, projectName: reg?.name ?? null,
        projectNote: project && input.projects && !reg ? `project ${project} is not in the projects registry` : null,
        name, title: y.title || y.displayName || null, description: y.description || null, model: y.model || null, effort: y.effort || null,
        permissionMode: y.permissionMode || null, extends: y.extends || null, skills: roleSkills(a, name),
        // 0.25.x: the role's skill reference list as written, and the hash of its longhall.json (expectHash of role-skills)
        skillList: Array.isArray(y.skills) ? y.skills : [], settingsHash: roleSettingsHash(a, name),
        // a team role is a session role only when a binding delivers it (0.23.0); then it is checked like a personal one
        errors: a.kind === 'personal' || bindings.some(b => b.item.section === a.name && b.item.kind === 'role' && b.item.name === name && b.target?.type === 'all') ? roleDeliveryErrors(a, name, armories) : [],
        bindings: bindings.filter(b => b.item.section === a.name && b.item.kind === 'role' && b.item.name === name).map(b => b.id),
        // 0.23.0: every skill of the role (references and copies) with where it is loaded from on each machine
        skillRefs: roleSkillView(a, name, armories, desired, nodes.map(n => n.name), projects),
      };
    }),
  }));
  // skills that live only in project folders: not library items yet
  const inProjects = projects.map(p => {
    const names = new Map<string, { node: string; dir: 'claude' | 'agents'; hash: string; git: string | null; link: string | null; description: string | null }[]>();
    for (const [node, c] of Object.entries<any>(p.cells || {})) {
      if (c?.state !== 'ok') continue;
      for (const [dir, list] of [['claude', c.skills], ['agents', c.agentsFolder === 'claude' ? null : c.agents]] as const) {
        for (const [n, s] of Object.entries<any>(list || {})) {
          if (inLibrary.has(n)) continue;
          if (!names.has(n)) names.set(n, []);
          names.get(n)!.push({ node, dir, hash: s.hash, git: s.git ?? null, link: s.link ?? null, description: s.description ?? null });
        }
      }
    }
    return { id: p.id, name: p.name, skills: [...names].sort(([x], [y]) => x.localeCompare(y)).map(([name, copies]) => ({ name, description: copies.find(c => c.description)?.description ?? null, copies })) };
  }).filter(p => p.skills.length);
  const sourceNote = src.source === 'bindings'
    ? (valid ? null : `bindings.json in ${src.armory} is invalid: skills and roles are not deployed until it is fixed`)
    : src.reason === 'agent-too-old' ? `the agent of the machine that holds ${src.armory} does not read bindings.json (upgrade it to 0.23.0): the node mappings decide`
    : src.reason === 'no-personal' ? 'no personal armory: the node mappings decide'
    : 'no bindings.json yet: the node mappings decide (Use bindings.json writes one with exactly the same result)';
  return {
    sections, bindings, inProjects,
    source: src.source,
    sourceReason: src.reason,
    sourceNote,
    // valid: null when the file is not read (absent, or an agent that does not return it)
    bindingsFile: { armory: src.armory, path: 'bindings.json', present: src.present, valid: src.present && src.source === 'bindings' ? valid : null, errors: src.errors, notes: src.notes, records: src.records, hash: src.hash ?? null },
    deployBlocked: src.source === 'bindings' && !valid ? sourceNote : null,
    derivedBindings: derived,
    nodes: nodes.map(n => ({ name: n.name, status: n.status ?? null })),
    tools: TOOL_META.map(t => ({ id: t.id, label: t.label })),
    check: { ...(storedCheck || compareBindings(expandBindings(bindings, armories), desiredPlaces(desired, armories))), source: src.source, stored: storedCheck, mappings: mappingsCheck, delivery },
    loadErrors: input.loadErrors || [],
    projectsError: input.projectsError || null,
  };
}

// ---------- built-in roles (0.23.4, contract C2 section 1) ----------

/** What one machine said about its bundled roles (roles.list {builtin: true}). */
export interface BuiltinMachineFacts {
  node: string;
  /** ok: answered with `builtin`; old: an agent before 0.23.4 (only roles.list's roles); offline; error */
  status: 'ok' | 'old' | 'offline' | 'error';
  error?: string | null;
  /** status ok: the bundled roles with their content */
  builtin?: { name: string; title: string | null; description: string | null; settings: Record<string, any>; hash: string; files: { path: string; size: number }[]; skills: { name: string; description: string | null; files: number; hash: string }[]; overlay: { bytes: number; hash: string } | null }[];
  /** status old: roles.list's roles (resolved; a built-in shows in its chain) */
  roles?: { name: string; title?: string | null; displayName?: string | null; description?: string | null; source?: string; chain?: string[] }[];
}

export interface BuiltinRoleView {
  name: string; title: string | null; description: string | null; settings: Record<string, any>;
  machines: { node: string; present: boolean; hash: string | null }[];
  same: boolean;
  files: { path: string; size: number }[];
  skills: { name: string; description: string | null; files: number; hash: string }[];
  layer: { section: string; role: string; replacePrompt: boolean; settingsHash: string; skills: string[] } | null;
  overlays: { node: string; bytes: number; hash: string }[];
}

export const roleSkillNames = (a: LoadedArmory, name: string) => roleSkills(a, name);

/**
 * The built-in roles across the machines: per role where it is and with which content (`same` = one content on every
 * machine that has it, compared by hash), its files and skills, the layer of the same name in the personal armory
 * (`home`) and the machines' local additions. Read-only.
 */
export function buildBuiltin(facts: BuiltinMachineFacts[], home: LoadedArmory | null): { roles: BuiltinRoleView[]; notes: string[] } {
  const notes: string[] = [];
  const names = new Set<string>();
  for (const f of facts) {
    if (f.status === 'ok') for (const r of f.builtin || []) names.add(r.name);
    else if (f.status === 'old') for (const r of f.roles || []) if (r.source === 'builtin' || r.chain?.[0] === `builtin:${r.name}`) names.add(r.name);
  }
  for (const f of facts) {
    if (f.status === 'offline') notes.push(`${f.node} is offline: its built-in roles are not known now`);
    else if (f.status === 'error') notes.push(`${f.node}: the built-in roles could not be read (${f.error || 'error'})`);
    else if (f.status === 'old') notes.push(`${f.node}: the agent is older than 0.23.4: its built-in roles are listed without their content (not compared)`);
  }
  const roles: BuiltinRoleView[] = [];
  for (const name of [...names].sort()) {
    const machines: BuiltinRoleView['machines'] = [];
    const overlays: BuiltinRoleView['overlays'] = [];
    const byHash = new Map<string, NonNullable<BuiltinMachineFacts['builtin']>[number]>();
    const count = new Map<string, number>();
    let oldInfo: NonNullable<BuiltinMachineFacts['roles']>[number] | null = null;
    for (const f of facts) {
      if (f.status === 'ok') {
        const r = (f.builtin || []).find(x => x.name === name);
        machines.push({ node: f.node, present: !!r, hash: r?.hash ?? null });
        if (r) { if (!byHash.has(r.hash)) byHash.set(r.hash, r); count.set(r.hash, (count.get(r.hash) || 0) + 1); if (r.overlay) overlays.push({ node: f.node, ...r.overlay }); }
      } else if (f.status === 'old') {
        const r = (f.roles || []).find(x => x.name === name && (x.source === 'builtin' || x.chain?.[0] === `builtin:${name}`));
        machines.push({ node: f.node, present: !!r, hash: null });
        if (r && !oldInfo) oldInfo = r;
      } else machines.push({ node: f.node, present: false, hash: null });
    }
    const hashes = [...count.keys()];
    const same = hashes.length <= 1;
    if (!same) notes.push(`built-in role ${name} differs between machines (${machines.filter(m => m.hash).map(m => `${m.node} ${m.hash!.slice(0, 10)}`).join(', ')}): update Longhall where it is older`);
    // the content shown: the one most machines have
    const best = hashes.sort((x, y) => (count.get(y)! - count.get(x)!) || x.localeCompare(y))[0];
    const r = best ? byHash.get(best)! : null;
    let layer: BuiltinRoleView['layer'] = null;
    if (home?.roles[name]) {
      const y = roleMeta(home, name);
      layer = { section: home.name, role: name, replacePrompt: y.replacePrompt === true, settingsHash: roleSettingsHash(home, name), skills: roleSkills(home, name) };
      if (y.extends !== name) notes.push(`${home.name}: roles/${name} does not extend the built-in role (longhall.json "extends": "${name}"): it replaces it`);
    }
    roles.push({
      name,
      title: r?.title ?? oldInfo?.title ?? oldInfo?.displayName ?? null,
      description: r?.description ?? oldInfo?.description ?? null,
      settings: r?.settings ?? {},
      machines, same, files: r?.files ?? [], skills: r?.skills ?? [], layer, overlays,
    });
  }
  return { roles, notes };
}
