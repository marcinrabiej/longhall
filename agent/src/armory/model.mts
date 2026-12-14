// Armory content model (parsed from a file tree read through a node's agent or locally) and the desired state of a
// node computed from all registered armories: assembled CLAUDE.md, global skills, user settings fragments, team
// delivery (plugin marketplace + project-local settings for mapped directories) and Longhall-owned directories.
import { assemble, LayerRange, layerPaths, blankLayer } from './layers.mjs';
import { fragmentItems, combineItems, DesiredItem } from './settings.mjs';
import { sha256, validName, frontmatter, stableStringify, serializeJson } from './util.mjs';
import { TOOL_META, TOOL_IDS, appliesTo } from './toolmeta.mjs';
import { agentErrors, renderAgent, agentFileName, projectAgentDir, AGENT_FILE, AGENT_META_FILE, type ProjectAgentDir } from './agentfmt.mjs';
import { validateCanon, translate, placeholders } from './mcpcanon.mjs';
import { validGlob } from './teams.mjs';
import { roleSettingsErrors, roleFileErrors, parseRoleSkillRef, PRIVATE_SECTION, ROLE_LIBRARY_FILE, RoleLibrary } from '../roles.mjs';

export interface TreeFile { path: string; encoding: 'utf8' | 'base64'; content: string; size: number; mode?: number }
export interface ArmoryTree { root: string; files: TreeFile[]; skipped?: string[] }

export interface ArmoryRef { name: string; node: string | null; path: string; autoCommit: boolean; source?: 'config' | 'panel'; kind?: string }

export interface NodeMapping {
  /** personal: names of skills for this node, "*" = all (default) */
  skills?: string[] | '*';
  /** settings fragments (file names without .json), "*" = all (default) */
  settings?: string[] | '*';
  /** guards from policies/guards, "*" = all (default) */
  guards?: string[] | '*';
  /** false = this armory contributes no CLAUDE.md layers on this node */
  layers?: boolean;
  /** team: directory globs on this node where the team layer applies */
  directories?: string[];
  /** team: apply on the whole node (explicit; default false) */
  global?: boolean;
  /** personal (0.16.29): Longhall roles (roles/<name>/) delivered to this node, "*" = all (default) */
  roles?: string[] | '*';
  /** canon MCP servers (mcp/<name>.json) for this node: explicit list or "*"; default none (0.12.0) */
  mcp?: string[] | '*';
  /** per-tool switches (0.12.0): `false` = this armory gives that tool no layers / skills / MCP servers on this node */
  tools?: Record<string, { layers?: boolean; skills?: boolean; mcp?: boolean }>;
  /**
   * Legacy Codex target options (0.11.0). `codex.layers` still works (same as tools.codex.layers); `codex.skills` is
   * replaced by the one shared `skills` list since 0.12.0 and ignored with a note (Armory > Skills > Migrate removes it).
   */
  codex?: { skills?: string[] | '*'; layers?: boolean };
}

export interface GuardDef { name: string; event: string; matcher?: string; script: string; timeout?: number }
export interface Member { id: string; name: string; email: string; role: string; status: string; addedAt: string; addedBy: string; provider?: string }

export interface LoadedArmory {
  ref: ArmoryRef;
  name: string;
  kind: 'personal' | 'team';
  manifest: any;
  files: Map<string, TreeFile>;
  layers: Record<string, string>;
  /** skills/<name>/ without longhall.json (armory-side metadata: per-tool selection, never distributed) */
  skills: Record<string, { files: TreeFile[]; hash: string; description: string | null; meta?: any; metaError?: string }>;
  /** canon MCP servers mcp/<name>.json with their metadata mcp/<name>.longhall.json (0.12.0) */
  mcp: Record<string, { server: any; meta: any; errors: string[] }>;
  fragments: Record<string, { data: any; error?: string }>;
  nodes: Record<string, NodeMapping>;
  guards: Record<string, GuardDef>;
  roles: Record<string, TreeFile[]>;
  /**
   * 0.27.0: agents/<name>/ (custom subagents): `files` = AGENT.md alone (longhall.json is armory-side metadata), `hash`
   * = filesHash(files) (the library hash), `errors` = why it cannot be delivered (agentErrors; [] = deliverable).
   */
  agents: Record<string, { files: TreeFile[]; hash: string; description: string | null; meta?: any; metaError?: string; errors: string[] }>;
  members: Member[];
  learned: any[];
  errors: string[];
  /** 0.23.0: bindings.json as read (null = no file); `data` null when it is not valid JSON (`error` says why) */
  bindingsFile?: { data: any; text: string; error?: string } | null;
}

export const ARMORY_DIRS = ['rules', 'skills', 'roles', 'agents', 'policies', 'settings', 'mcp', 'nodes'];
/** Routine prompt files (0.15.0): `routines/<name>.md`. */
export const ROUTINES_DIR = 'routines';
/** Codex's own skills in ~/.codex/skills: never written, adopted or removed by Longhall. */
export const RESERVED_CODEX_SKILLS = ['.system', 'imagegen', 'openai-docs', 'review-agent', 'skill-creator', 'skill-installer'];
/** Armory-side metadata file of a skill (skills/<name>/longhall.json) and of an MCP server (mcp/<name>.longhall.json). */
export const META_FILE = 'longhall.json';
/** 0.23.0: bindings.json (personal armory) - which skill and role goes to which machine and tool (see BINDINGS_FILE). */
export const BINDINGS_FILE = 'bindings.json';
export const ARMORY_ROOT_FILES = ['armory.json', 'members.json', 'README.md', BINDINGS_FILE];

/** Paths that may be written through Longhall (never longhall/, notes/, .git or anything else). */
export function writablePath(p: string): boolean {
  if (typeof p !== 'string' || !p || p.startsWith('/') || p.includes('\0') || p.split('/').some(s => s === '..' || s === '.' || s === '' || s === '.git')) return false;
  const top = p.split('/')[0];
  if (p === 'armory.json' || p === 'members.json' || p === BINDINGS_FILE) return true;
  if (top === '.claude-plugin' || top === 'plugins') return true; // generated team marketplace
  // 0.15.0: prompts of Longhall routines (markdown, read and written by the routine editor; not part of the canon, so
  // not in ARMORY_DIRS - the armory tree, desired state and drift never include them)
  if (top === ROUTINES_DIR) return p.split('/').length >= 2 && p.endsWith('.md');
  return ARMORY_DIRS.includes(top) && p.split('/').length >= 2;
}

const text = (f: TreeFile | undefined) => (f ? (f.encoding === 'utf8' ? f.content : Buffer.from(f.content, 'base64').toString('utf8')) : null);

/** Content hash of a set of files (relative paths): independent of order and of the directory location. */
export function filesHash(files: { path: string; content: string; encoding: string }[]): string {
  const parts = files.map(f => `${f.path}\0${sha256(f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8'))}`).sort();
  return sha256(parts.join('\n'));
}

export function parseArmory(ref: ArmoryRef, tree: ArmoryTree): LoadedArmory {
  const files = new Map(tree.files.map(f => [f.path, f]));
  const errors: string[] = [];
  const json = (p: string, fallback: any) => {
    const t = text(files.get(p));
    if (t === null) return fallback;
    try { return JSON.parse(t); } catch (e: any) { errors.push(`${p}: invalid JSON (${e.message})`); return fallback; }
  };
  const manifest = json('armory.json', null);
  if (!manifest) errors.push('armory.json is missing - not an armory');
  const kind: 'personal' | 'team' = manifest?.kind === 'team' ? 'team' : 'personal';
  const name = validName(manifest?.name) ? manifest.name : ref.name;
  const layers: Record<string, string> = {};
  const skills: LoadedArmory['skills'] = {};
  const fragments: LoadedArmory['fragments'] = {};
  const nodes: Record<string, NodeMapping> = {};
  const guards: Record<string, GuardDef> = {};
  const roles: Record<string, TreeFile[]> = {};
  const skillFiles: Record<string, TreeFile[]> = {};
  const agentFiles: Record<string, TreeFile[]> = {};
  const mcpFiles: Record<string, { server?: string; meta?: string }> = {};
  for (const f of tree.files) {
    const s = f.path.split('/');
    if (s[0] === 'rules' && f.path.endsWith('.md')) layers[f.path] = text(f) || '';
    else if (s[0] === 'skills' && s.length >= 3 && validName(s[1])) (skillFiles[s[1]] ||= []).push({ ...f, path: s.slice(2).join('/') });
    else if (s[0] === 'agents' && s.length >= 3 && validName(s[1])) (agentFiles[s[1]] ||= []).push({ ...f, path: s.slice(2).join('/') });
    else if (s[0] === 'agents' && s.length === 2) errors.push(`${f.path}: an agent is a folder agents/<name>/ with ${AGENT_FILE}`);
    else if (s[0] === 'settings' && s.length === 2 && f.path.endsWith('.json')) {
      const n = s[1].slice(0, -5);
      try { fragments[n] = { data: JSON.parse(text(f) || '') }; } catch (e: any) { fragments[n] = { data: null, error: `invalid JSON: ${e.message}` }; }
    } else if (s[0] === 'nodes' && s.length === 2 && f.path.endsWith('.json')) {
      const n = s[1].slice(0, -5);
      try { nodes[n] = JSON.parse(text(f) || '{}') || {}; } catch (e: any) { errors.push(`${f.path}: invalid JSON (${e.message})`); }
    } else if (s[0] === 'policies' && s[1] === 'guards' && s.length === 3 && f.path.endsWith('.json')) {
      const n = s[2].slice(0, -5);
      try {
        const g = JSON.parse(text(f) || '{}');
        if (!g.event || !g.script || !validName(g.script)) errors.push(`${f.path}: a guard needs "event" and "script" (a file in policies/guards/)`);
        else guards[n] = { name: n, event: String(g.event), matcher: g.matcher ? String(g.matcher) : undefined, script: g.script, timeout: Number(g.timeout) > 0 ? Number(g.timeout) : undefined };
      } catch (e: any) { errors.push(`${f.path}: invalid JSON (${e.message})`); }
    } else if (s[0] === 'roles' && s.length >= 3 && validName(s[1])) (roles[s[1]] ||= []).push({ ...f, path: s.slice(2).join('/') });
    else if (s[0] === 'mcp' && s.length === 2 && f.path.endsWith('.json')) {
      const meta = s[1].endsWith('.longhall.json');
      const n = s[1].slice(0, meta ? -'.longhall.json'.length : -5);
      if (validName(n)) (mcpFiles[n] ||= {})[meta ? 'meta' : 'server'] = text(f) || '';
    }
  }
  const mcp: LoadedArmory['mcp'] = {};
  for (const [n, x] of Object.entries(mcpFiles)) {
    if (x.server === undefined) { errors.push(`mcp/${n}.longhall.json: no mcp/${n}.json next to it`); continue; }
    const errs: string[] = [];
    let server: any = null, meta: any = null;
    try { server = JSON.parse(x.server); } catch (e: any) { errs.push(`mcp/${n}.json: invalid JSON (${e.message})`); }
    if (x.meta !== undefined) { try { meta = JSON.parse(x.meta); } catch (e: any) { errs.push(`mcp/${n}.longhall.json: invalid JSON (${e.message})`); } }
    if (server) errs.push(...validateCanon(n, server));
    mcp[n] = { server, meta, errors: errs };
  }
  for (const [n, all] of Object.entries(skillFiles)) {
    const md = all.find(f => f.path === 'SKILL.md');
    if (!md) { errors.push(`skills/${n}: no SKILL.md`); continue; }
    const mf = all.find(f => f.path === META_FILE);
    const fs = all.filter(f => f.path !== META_FILE);
    let meta: any, metaError: string | undefined;
    if (mf) { try { meta = JSON.parse(text(mf) || '{}'); } catch (e: any) { metaError = `skills/${n}/${META_FILE}: invalid JSON (${e.message})`; errors.push(metaError); } }
    skills[n] = { files: fs, hash: filesHash(fs), description: frontmatter(text(md) || '').description || null, ...(mf ? { meta, ...(metaError ? { metaError } : {}) } : {}) };
  }
  const agents: LoadedArmory['agents'] = {};
  for (const [n, all] of Object.entries(agentFiles)) {
    const mf = all.find(f => f.path === AGENT_META_FILE);
    let meta: any, metaError: string | undefined;
    if (mf) { try { meta = JSON.parse(text(mf) || '{}'); } catch (e: any) { metaError = `agents/${n}/${AGENT_META_FILE}: invalid JSON (${e.message})`; } }
    const fs = all.filter(f => f.path !== AGENT_META_FILE);
    const errs = agentErrors(n, all.map(f => ({ path: f.path, content: text(f) || '' })), meta);
    if (metaError) errs.unshift(metaError);
    const md = fs.find(f => f.path === AGENT_FILE);
    agents[n] = { files: fs, hash: filesHash(fs), description: md ? frontmatter(text(md) || '').description || null : null, ...(mf ? { meta, ...(metaError ? { metaError } : {}) } : {}), errors: errs };
  }
  for (const [g, def] of Object.entries(guards)) if (!files.has(`policies/guards/${def.script}`)) { errors.push(`policies/guards/${g}.json: script ${def.script} is missing`); delete guards[g]; }
  const members = (json('members.json', { members: [] })?.members || []).filter((m: any) => m && m.id && m.name);
  const learned = json('policies/learned-approvals.json', { approvals: [] })?.approvals || [];
  // bindings.json is checked against every armory and the machines (bindingsErrors), so its problems are not armory errors
  let bindingsFile: LoadedArmory['bindingsFile'] = null;
  const bt = text(files.get(BINDINGS_FILE));
  if (bt !== null) { try { bindingsFile = { data: JSON.parse(bt), text: bt }; } catch (e: any) { bindingsFile = { data: null, text: bt, error: `invalid JSON (${e.message})` }; } }
  return { ref, name, kind, manifest, files, layers, skills, mcp, fragments, nodes, guards, roles, agents, members, learned, errors, bindingsFile };
}

/** Errors of an armory role (files it may hold, longhall.json settings); [] = deliverable. */
export function roleErrors(a: LoadedArmory, name: string): string[] {
  const files = a.roles[name] || [];
  const errs: string[] = [];
  for (const f of files) { const e = roleFileErrors(f.path); if (e) errs.push(e); }
  if (!files.some(f => f.path === 'ROLE.md' || f.path === 'longhall.json')) errs.push('a role needs ROLE.md or longhall.json');
  const lj = files.find(f => f.path === 'longhall.json');
  if (lj) {
    let y: any;
    try { y = JSON.parse(text(lj) || ''); } catch (e: any) { errs.push(`longhall.json: invalid JSON (${e.message})`); return errs; }
    errs.push(...roleSettingsErrors(y).map(e => `longhall.json: ${e}`));
  }
  return errs;
}

/** One skill of a role as the library shows it (0.23.0): a reference to a library or project skill, or a copy in the role. */
export interface RoleSkillItem {
  /** as written in longhall.json "skills"; null for a copy that is not referenced */
  ref: string | null;
  name: string;
  /** library = copied from a section by the hub; repo = loaded from the project's checkout by the agent; copy = roles/<r>/skills/<name> */
  kind: 'library' | 'repo' | 'copy';
  /** library: the armory the reference resolves to ("private" resolved); copy: the role's armory */
  section?: string;
  /** repo: the project id */
  project?: string;
  /** the skill is there (library: in the section; copy: always); null = not known to the hub (repo) */
  exists: boolean | null;
  /** filesHash of the skill (null when unknown) */
  hash: string | null;
  /** e.g. "copy in role" when the role has a copy of a referenced skill */
  note?: string;
}

/** The armory a role skill reference's section names: "private" = an armory named so, else the first personal armory. */
export function resolveSection(section: string, armories: LoadedArmory[]): LoadedArmory | null {
  const named = armories.find(a => a.name === section);
  if (named) return named;
  if (section === PRIVATE_SECTION) return armories.find(a => a.kind === 'personal') || null;
  return null;
}

/**
 * 0.23.0: a role's skills with its "skills" references resolved, and the files the deploy delivers for it. A role
 * without references is delivered exactly as before (its own files). With references: library skills are copied into
 * skills/<name>/, library.json records them (section, filesHash, reference) and the repo references, and the
 * delivered longhall.json has no "skills" key (agents before 0.23.0 refuse unknown keys). A reference to a skill or
 * section that does not exist is an error: the role is not delivered. A copy in the role wins over a reference.
 */
export function resolveRoleSkills(a: LoadedArmory, name: string, armories: LoadedArmory[]): { items: RoleSkillItem[]; files: TreeFile[]; library: RoleLibrary | null; errors: string[]; notes: string[] } {
  const own = a.roles[name] || [];
  const errors: string[] = [];
  const notes: string[] = [];
  const copies = new Map<string, TreeFile[]>();
  for (const f of own) { const s = f.path.split('/'); if (s[0] === 'skills' && s.length >= 3) (copies.get(s[1]) || copies.set(s[1], []).get(s[1])!).push({ ...f, path: s.slice(2).join('/') }); }
  const lj = own.find(f => f.path === 'longhall.json');
  let y: any = null;
  try { y = lj ? JSON.parse(text(lj) || '') : null; } catch { y = null; }
  const refs = y && typeof y === 'object' && Array.isArray(y.skills) ? y.skills : null;
  const items: RoleSkillItem[] = [];
  const referenced = new Set<string>();
  if (!refs) {
    for (const [n, fs] of [...copies].sort(([x], [z]) => x.localeCompare(z))) items.push({ ref: null, name: n, kind: 'copy', section: a.name, exists: true, hash: filesHash(fs) });
    // 0.23.3: "project" is armory-side metadata (grouping in the panel): never delivered
    if (lj && y && typeof y === 'object' && !Array.isArray(y) && 'project' in y) {
      const { project: _p, ...rest } = y;
      const lt = serializeJson(rest, text(lj) || null);
      return { items, files: own.map(f => f === lj ? { ...lj, encoding: 'utf8' as const, content: lt, size: Buffer.byteLength(lt) } : f), library: null, errors, notes };
    }
    return { items, files: own, library: null, errors, notes };
  }
  const library: RoleLibrary = { skills: {}, repo: [] };
  const extra: TreeFile[] = [];
  for (const x of refs) {
    const r = parseRoleSkillRef(x);
    if (typeof r === 'string') continue; // roleErrors reports the shape
    referenced.add(r.name);
    const copy = copies.get(r.name);
    if (copy) {
      notes.push(`skills: ${r.ref}: copy in role (roles/${name}/skills/${r.name} is used instead)`);
      items.push({ ref: r.ref, name: r.name, kind: 'copy', section: a.name, exists: true, hash: filesHash(copy), note: 'copy in role' });
      continue;
    }
    if (r.kind === 'repo') {
      library.repo.push({ project: r.project, name: r.name });
      items.push({ ref: r.ref, name: r.name, kind: 'repo', project: r.project, exists: null, hash: null });
      continue;
    }
    const sec = resolveSection(r.section, armories);
    const sk = sec?.skills[r.name];
    if (!sec) errors.push(`longhall.json: skills: ${r.ref}: unknown section ${r.section} (armories: ${armories.map(z => z.name).join(', ') || 'none'}${r.section === PRIVATE_SECTION ? '; "private" is the personal armory' : ''})`);
    else if (!sk) errors.push(`longhall.json: skills: ${r.ref}: section ${sec.name} has no skill ${r.name}`);
    items.push({ ref: r.ref, name: r.name, kind: 'library', ...(sec ? { section: sec.name } : { section: r.section }), exists: !!sk, hash: sk?.hash ?? null });
    if (!sk) continue;
    library.skills[r.name] = { section: sec!.name, hash: sk.hash, ref: r.ref };
    for (const f of sk.files) extra.push({ ...f, path: `skills/${r.name}/${f.path}` });
  }
  for (const [n, fs] of [...copies].sort(([x], [z]) => x.localeCompare(z))) if (!referenced.has(n)) items.push({ ref: null, name: n, kind: 'copy', section: a.name, exists: true, hash: filesHash(fs) });
  const { skills: _drop, project: _project, ...settings } = y;
  const lib = JSON.stringify(library, null, 2) + '\n';
  const libFile: TreeFile = { path: ROLE_LIBRARY_FILE, encoding: 'utf8', content: lib, size: Buffer.byteLength(lib) };
  const lt = serializeJson(settings, text(lj) || null);
  const files = [...own.filter(f => f.path !== 'longhall.json'), { ...lj!, encoding: 'utf8' as const, content: lt, size: Buffer.byteLength(lt) }, ...extra, libFile];
  return { items, files, library, errors, notes };
}

/** 0.23.0: everything that keeps a role from being delivered: roleErrors plus references to skills that do not exist. */
export function roleDeliveryErrors(a: LoadedArmory, name: string, armories: LoadedArmory[]): string[] {
  const errs = roleErrors(a, name);
  return errs.length ? errs : resolveRoleSkills(a, name, armories).errors;
}

/** Node mapping of an armory: nodes/<node>.json, or the manifest's node list (all defaults) for a personal armory. */
export function mappingFor(a: LoadedArmory, node: string): NodeMapping | null {
  if (a.nodes[node]) return a.nodes[node];
  if (a.kind === 'personal' && Array.isArray(a.manifest?.nodes) && a.manifest.nodes.includes(node)) return {};
  return null;
}

export const pick = (sel: string[] | '*' | undefined, all: string[]): { names: string[]; missing: string[] } => {
  if (sel === undefined || sel === '*') return { names: all, missing: [] };
  if (!Array.isArray(sel)) return { names: [], missing: [] };
  return { names: sel.filter(n => all.includes(n)), missing: sel.filter(n => !all.includes(n)) };
};

export interface DesiredSkill { name: string; armory: string; hash: string; files: TreeFile[] }
export interface DesiredDir { rel: string; armory: string; hash: string; files: TreeFile[] }
export interface DesiredProject { glob: string; team: string; items: DesiredItem[] }
export interface DesiredFile { content: string; hash: string; layers: LayerRange[] }
/** One canon MCP server translated for one tool; placeholders (${secret:...}, ${env:...}, ~/) are resolved on the node. */
export interface DesiredMcp { name: string; armory: string; native: any; hash: string; secrets: string[]; env: string[] }
/** What one tool gets on the node (0.12.0): rules file, skills, MCP servers. */
/**
 * 0.27.0: one armory agent rendered for one tool (agentfmt.renderAgent): `file` in the tool's agents folder (claude
 * ~/.claude/agents, codex ~/.codex/agents, antigravity Longhall's plugin agents/), `hash` = the library hash of the
 * agent (AGENT.md), `contentHash` = sha256 of `content` (what the agent writes and compares for drift).
 */
export interface DesiredAgent { name: string; armory: string; hash: string; file: string; content: string; contentHash: string }
/** What one tool gets on the node (0.12.0): rules file, skills, MCP servers; 0.27.0 agents (absent from older hubs). */
export interface DesiredTool { rules: DesiredFile | null; skills: DesiredSkill[]; mcp: DesiredMcp[]; agents?: DesiredAgent[] }
/** 0.24.0 (slice B3): one library skill a project checkout gets (mode link); `armory` = `section`. */
export interface DesiredLibrarySkill extends DesiredSkill { section: string; tools: string[] }
/** The two skill folders of a checkout: .claude/skills (Claude Code: a link) and .agents/skills (Codex, Antigravity: a copy). */
export type ProjectSkillDir = '.claude/skills' | '.agents/skills';
/** A place the hub decided not to deliver: loaded once (skipped) or a name clash (conflict). The agent leaves a conflict untouched. */
export interface DesiredLibraryHeld { name: string; section: string; dir: ProjectSkillDir; tools: string[]; state: 'skipped' | 'conflict'; reason: string }
/**
 * 0.24.0: library skills for one project's checkout on the node. `path` = the checkout from the projects registry
 * (~/... on that machine); null = the checkout is not known now (no checkout, unknown project): the agent leaves what
 * it owns there as it is.
 */
export interface DesiredLibraryProject {
  project: string; path: string | null; tools: string[]; skills: DesiredLibrarySkill[]; held: DesiredLibraryHeld[];
  /** 0.27.0: library agents for this checkout, one entry per tool (a real file in that tool's project agents folder) */
  agents?: DesiredLibraryAgent[];
  /** 0.27.0: agent places the hub decided not to deliver (loaded once, name clash, kept in the repository) */
  heldAgents?: DesiredLibraryHeldAgent[];
}
/** 0.27.0: one library agent for one tool in a checkout: `dir`/`file` relative to the checkout (and each worktree). */
export interface DesiredLibraryAgent { name: string; section: string; hash: string; tool: string; dir: ProjectAgentDir; file: string; content: string; contentHash: string }
export interface DesiredLibraryHeldAgent { name: string; section: string; tool: string; dir: ProjectAgentDir; state: 'skipped' | 'conflict'; reason: string }
/** The registry's view of one project on the node (ProjectsService cell): `path` only with state ok. */
export interface ProjectCheckout { path: string | null; state: string }

export interface DesiredNode {
  node: string;
  armories: string[];
  /** per tool target (0.12.0); the fields below mirror claude / codex for 0.10 / 0.11 agents */
  tools?: Record<string, DesiredTool>;
  claudeMd: DesiredFile | null;
  skills: DesiredSkill[];
  /** Codex target (0.11.0): ~/.codex/AGENTS.md from the codex layers and skills for ~/.codex/skills */
  codexMd?: DesiredFile | null;
  codexSkills?: DesiredSkill[];
  settings: DesiredItem[];
  projects: DesiredProject[];
  dirs: DesiredDir[];
  notes: string[];
  errors: string[];
  /**
   * 0.24.0: library skills in project checkouts (bindings with target project, mode link). Absent = the agent does not
   * touch project checkouts at all (older hub, no bindings.json, registry unreadable); [] = remove what it owns there.
   */
  libraryProjects?: DesiredLibraryProject[];
  /**
   * 0.23.0: Longhall-owned directories (roles/<name>) the deploy should deliver but cannot because of errors in the
   * armory (a role reference that does not resolve, an invalid longhall.json): the agent leaves what is on the machine
   * as it is (never deletes it) until the role is fixed, unbound or removed from the armory. Older agents ignore it.
   */
  keepDirs?: string[];
}

/** Placeholder for the node's Longhall armory state directory (<stateDir>/armory), substituted by the agent. */
export const ARMORY_DIR_VAR = '${LONGHALL_ARMORY_DIR}';
export const marketplaceName = (team: string) => `longhall-${team}`.replace(/[^A-Za-z0-9._-]/g, '-');

function guardHook(def: GuardDef, commandPath: string) {
  return { ...(def.matcher ? { matcher: def.matcher } : {}), hooks: [{ type: 'command', command: `node "${commandPath}"`, ...(def.timeout ? { timeout: def.timeout } : {}) }] };
}

/**
 * Files of the plugin marketplace that delivers a team's layer (rules as SessionStart context, skills, roles, guards).
 * 0.23.0: `exclude` = skills and roles of the team that bindings.json delivers on this node already (no second copy).
 */
export function teamMarketplace(team: LoadedArmory, node: string | null, exclude?: { skills?: Set<string>; roles?: Set<string> }): TreeFile[] {
  const out: TreeFile[] = [];
  const put = (path: string, content: string, mode?: number) => out.push({ path, encoding: 'utf8', content, size: Buffer.byteLength(content), ...(mode ? { mode } : {}) });
  const putFile = (path: string, f: TreeFile) => out.push({ ...f, path });
  const plugin = team.name;
  const root = `plugins/${plugin}`;
  const layerText = layerPaths(node || '-', 'claude').map(p => team.layers[p]).filter(t => !blankLayer(t)).map(t => t!.trim()).join('\n\n');
  const hooks: Record<string, any[]> = {};
  if (layerText) {
    put(`${root}/rules.md`, `# Team ${team.name} (team armory, delivered by Longhall to mapped directories only)\n\n${layerText}\n`);
    hooks.SessionStart = [{ hooks: [{ type: 'command', command: 'cat "${CLAUDE_PLUGIN_ROOT}/rules.md"' }] }];
  }
  for (const [n, s] of Object.entries(team.skills)) { if (exclude?.skills?.has(n)) continue; for (const f of s.files) putFile(`${root}/skills/${n}/${f.path}`, f); }
  for (const [r, fs] of Object.entries(team.roles)) {
    if (exclude?.roles?.has(r)) continue;
    for (const f of fs) {
      if (f.path.startsWith('agents/') && f.path.endsWith('.md')) putFile(`${root}/${f.path}`, f);
      else if (f.path.startsWith('skills/')) putFile(`${root}/skills/${r}-${f.path.slice(7)}`, f);
    }
  }
  for (const def of Object.values(team.guards)) {
    const f = team.files.get(`policies/guards/${def.script}`);
    if (!f) continue;
    putFile(`${root}/guards/${def.script}`, f);
    (hooks[def.event] ||= []).push(guardHook(def, '${CLAUDE_PLUGIN_ROOT}/guards/' + def.script));
  }
  if (Object.keys(hooks).length) put(`${root}/hooks/hooks.json`, JSON.stringify({ hooks }, null, 2) + '\n');
  const body = out.map(f => ({ ...f }));
  const version = filesHash(body).slice(0, 12);
  put(`${root}/.claude-plugin/plugin.json`, JSON.stringify({ name: plugin, version, description: `Team ${team.name}: rules, skills, roles and guards from the team armory (Longhall)` }, null, 2) + '\n');
  put('.claude-plugin/marketplace.json', JSON.stringify({
    name: marketplaceName(team.name),
    owner: { name: `${team.name} team armory` },
    description: `Longhall team marketplace of ${team.name}`,
    plugins: [{ name: plugin, source: `./plugins/${plugin}`, description: `Team ${team.name} layer` }],
  }, null, 2) + '\n');
  return out;
}

/**
 * 0.23.0: with bindings.json, the team skills and roles its team plugin leaves out on a node: a skill with a binding
 * of target "all" or "project" (any mode) for that node is delivered by its bindings (globally, linked into the
 * project, or kept in the repository) and never also through the plugin; a role with a binding "all" for that node.
 * 0.23.1: the plugin carries a skill or role only when a "directories" record of it lists the node (the init writes
 * those records from the mappings of that time); every other one is left out too. `unbound` = the items left out that
 * no record of any target covers on the node (not delivered there at all), for the preview note.
 */
export function teamPluginExclusions(team: LoadedArmory, node: string, bindings: Binding[]): { skills: Set<string>; roles: Set<string>; unbound: { skills: string[]; roles: string[] } } {
  const on = bindings.filter(b => b?.item?.section === team.name && Array.isArray(b.machines) && b.machines.includes(node));
  const elsewhere = (kind: 'skill' | 'role') => new Set(on.filter(b => b.item.kind === kind && (b.target?.type === 'all' || (kind === 'skill' && b.target?.type === 'project'))).map(b => b.item.name));
  const inPlugin = (kind: 'skill' | 'role') => new Set(on.filter(b => b.item.kind === kind && b.target?.type === 'directories').map(b => b.item.name));
  const skills = new Set<string>(), roles = new Set<string>();
  const unbound = { skills: [] as string[], roles: [] as string[] };
  for (const [kind, names, out, un] of [['skill', Object.keys(team.skills), skills, unbound.skills], ['role', Object.keys(team.roles), roles, unbound.roles]] as const) {
    const ex = elsewhere(kind), inc = inPlugin(kind);
    const any = new Set(on.filter(b => b.item.kind === kind).map(b => b.item.name));
    for (const n of names.sort()) {
      if (ex.has(n) || !inc.has(n)) out.add(n);
      if (!any.has(n)) un.push(n);
    }
  }
  return { skills, roles, unbound };
}

/** 0.23.1: the preview note of the team items the team plugin holds back on a node because no binding covers them. */
export function unboundTeamNote(team: string, unbound: { skills: string[]; roles: string[] }): string | null {
  const items = [...unbound.skills.map(n => `skill ${n}`), ...unbound.roles.map(n => `role ${n}`)];
  if (!items.length) return null;
  if (items.length === 1) return `team ${items[0].replace(' ', ` ${team}/`)} is not bound to this machine: not delivered (bind it in Armory > Library)`;
  const shown = items.slice(0, 5).join(', ') + (items.length > 5 ? ` and ${items.length - 5} more` : '');
  return `${items.length} team skills and roles of ${team} are not bound to this machine: not delivered (${shown}; bind them in Armory > Library)`;
}

/** Is a tool target switched on for this armory on this node (per-tool switches and the legacy codex.layers). */
export function toolOn(m: NodeMapping, tool: string, what: 'layers' | 'skills' | 'mcp'): boolean {
  if (what === 'layers' && m.layers === false) return false;
  if (what === 'layers' && tool === 'codex' && m.codex?.layers === false) return false;
  return m.tools?.[tool]?.[what] !== false;
}

// ---------- bindings.json (0.23.0) ----------

export type BindingTarget = { type: 'all' } | { type: 'directories'; globs: string[] } | { type: 'project'; project: string; mode: 'link' | 'repo' };
export interface Binding {
  id: string;
  item: { section: string; kind: BindingKind; name: string };
  target: BindingTarget;
  machines: string[];
  tools: string[];
}
export interface BindingsFile { version: 1; bindings: Binding[] }
/** 0.27.0: agent (custom subagent, agents/<name>/AGENT.md) next to skill and role. */
export type BindingKind = 'skill' | 'role' | 'agent';
export const BINDING_KINDS: BindingKind[] = ['skill', 'role', 'agent'];
export const BINDING_TARGETS = ['all', 'directories', 'project'];
export const PROJECT_MODES = ['link', 'repo'];
export const BINDING_ID = /^b_[0-9a-f]{8}$/;
/**
 * Shown for every binding with a project target in mode "repo": a deploy never writes it (0.24.1: the skill is kept as
 * files committed in the project's repository; Longhall prepares a branch on request, Armory > Library).
 */
export const PROJECT_TARGET_NOTE = 'mode "repo" keeps the skill as files in the project repository: a deploy never writes it, Longhall prepares a branch to merge on request';
/** 0.24.1 (slice B4): the agent flag for mode "repo" (armory.libraryRepo.status / .read / .prepare). */
export const LIBRARY_REPO_FEATURE = 'library-repo-copy';
/** 0.24.1: the marker file of mode "repo" in the project repository: {version: 1, skills: {<name>: {section, name, hash}}}. */
export const REPO_MARKER = '.claude/skills/.library.json';
/** 0.24.1: a link binding of a skill that a repo binding keeps in that project's repository (same skill): not linked. */
export const REPO_KEPT_REASON = 'kept as files in the repository (mode "repo")';
/** 0.24.1: a link binding of another skill with the name of one a repo binding keeps in that project. */
export const REPO_CLASH_REASON = 'a different skill with this name is kept in the repository (mode "repo")';
/** The marker entry of a skill as Longhall writes it (hash = filesHash of the library skill without longhall.json). */
export interface RepoMarkerEntry { section: string; name: string; hash: string }
export interface RepoMarker { version: 1; skills: Record<string, RepoMarkerEntry>; [k: string]: any }
/** filesHash of a skill's files as the library computes it: the armory-side metadata file is never part of it. */
export const skillFilesHash = (files: { path: string; content: string; encoding: string }[]) => filesHash(files.filter(f => f.path !== META_FILE));
/** The marker text: keys of `skills` sorted, unknown top-level keys kept, two-space JSON with a final newline. */
export function renderRepoMarker(m: { skills: Record<string, RepoMarkerEntry>; [k: string]: any }): string {
  const skills = Object.fromEntries(Object.keys(m.skills).sort().map(k => [k, { section: m.skills[k].section, name: m.skills[k].name, hash: m.skills[k].hash }]));
  return JSON.stringify({ ...m, version: 1, skills }, null, 2) + '\n';
}
/** Parses a marker text: null text = no marker; `error` when it is not a marker Longhall can read. */
export function parseRepoMarker(text: string | null): { marker: RepoMarker | null; error: string | null } {
  if (text === null) return { marker: null, error: null };
  let j: any;
  try { j = JSON.parse(text); } catch (e: any) { return { marker: null, error: `invalid JSON (${e.message})` }; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.version !== 1 || !j.skills || typeof j.skills !== 'object' || Array.isArray(j.skills)) return { marker: null, error: 'not {"version": 1, "skills": {...}}' };
  const skills: Record<string, RepoMarkerEntry> = {};
  for (const [k, v] of Object.entries<any>(j.skills)) if (v && typeof v === 'object' && typeof v.hash === 'string') skills[k] = { section: String(v.section ?? ''), name: String(v.name ?? k), hash: v.hash };
  return { marker: { ...j, version: 1, skills }, error: null };
}
/** 0.24.0: a role bound to a project is never written into the checkout (a role is picked per session). */
export const PROJECT_ROLE_NOTE = 'a role is picked per session and never written into a project - nothing is delivered';
/** 0.24.0: the agent flag for library skills in project checkouts (DesiredNode.libraryProjects). */
export const LIBRARY_PROJECTS_FEATURE = 'library-projects';
/** 0.24.0: a project place whose skill the node already gets globally with the same content (loaded once). */
export const LOADED_ONCE_NOTE = 'Already delivered through All projects on that machine, so the project gets no second copy.';
export const GLOBAL_CLASH_REASON = 'a different skill with this name is delivered through All projects on that machine';
export const NAME_CLASH_REASON = 'two bindings put different skills with this name into the project';
/** 0.27.0: the same reasons for agents. */
export const AGENT_LOADED_ONCE_NOTE = 'Already delivered through All projects on that machine, so the project gets no second copy.';
export const AGENT_GLOBAL_CLASH_REASON = 'a different agent with this name is delivered through All projects on that machine';
export const AGENT_NAME_CLASH_REASON = 'two bindings put different agents with this name into the project';
export const PROJECT_DIR_CLAUDE: ProjectSkillDir = '.claude/skills';
export const PROJECT_DIR_AGENTS: ProjectSkillDir = '.agents/skills';
const AGENT_TOOLS = ['codex', 'antigravity'];
const bindingLabel = (b: Binding) => `bindings.json: ${b.id} (${b.item?.kind} ${b.item?.section}/${b.item?.name} -> project ${(b.target as any)?.project})`;

/**
 * 0.24.0: the library skills each project checkout of the node gets (bindings with target project, mode link, for this
 * node). Per skill and folder: a skill the node already gets globally for every tool of that folder with the same
 * content is held back (loaded once); other content is a conflict (held, the place is left untouched). A project
 * outside the registry or without a checkout on the node gets an entry with path null (nothing is changed there).
 */
export function libraryProjectsFor(node: string, armories: LoadedArmory[], bindings: Binding[], tools: Record<string, DesiredTool>, projects: Record<string, ProjectCheckout>, notes: string[], opts: { codexReadsClaude?: boolean } = {}): DesiredLibraryProject[] {
  const by = new Map(armories.map(a => [a.name, a]));
  // 0.24.1: skills a repo binding keeps as files in the project's repository on this node (never linked there)
  const repoKept = new Map<string, Map<string, { section: string; hash: string }>>();
  for (const b of bindings) {
    if (b?.target?.type !== 'project' || (b.target as any).mode !== 'repo' || b.item?.kind !== 'skill' || !Array.isArray(b.machines) || !b.machines.includes(node)) continue;
    const s = by.get(b.item.section)?.skills[b.item.name];
    if (!s) continue;
    const pid = (b.target as any).project as string;
    (repoKept.get(pid) || repoKept.set(pid, new Map()).get(pid)!).set(b.item.name, { section: b.item.section, hash: s.hash });
  }
  const out = new Map<string, DesiredLibraryProject>();
  const want = new Map<string, Map<string, { section: string; skill: LoadedArmory['skills'][string]; tools: Set<string>; clash: boolean }>>();
  // 0.27.0: agents, per project and name
  const wantAgents = new Map<string, Map<string, { section: string; agent: LoadedArmory['agents'][string]; tools: Set<string>; clash: boolean }>>();
  const entry = (pid: string, path: string | null) => { let e = out.get(pid); if (!e) { e = { project: pid, path, tools: [], skills: [], held: [], agents: [], heldAgents: [] }; out.set(pid, e); } return e; };
  for (const b of bindings) {
    if (b?.target?.type !== 'project' || !Array.isArray(b.machines) || !b.machines.includes(node)) continue;
    const t = b.target;
    if (t.mode !== 'link') continue; // repo: PROJECT_TARGET_NOTE (computeDesired)
    if (b.item?.kind === 'role') { notes.push(`${bindingLabel(b)}: ${PROJECT_ROLE_NOTE}`); continue; }
    if (b.item?.kind === 'agent') {
      const cell = projects[t.project];
      if (!cell) { notes.push(`${bindingLabel(b)}: unknown project ${t.project} (not in the projects registry) - nothing is delivered`); entry(t.project, null); continue; }
      if (cell.state !== 'ok' || !cell.path) { notes.push(`${bindingLabel(b)}: project ${t.project} has no checkout on ${node} (${cell.state}) - nothing is delivered there`); entry(t.project, null); continue; }
      const a = by.get(b.item.section);
      const ag = a?.agents?.[b.item.name];
      if (!a || !ag) { notes.push(`${bindingLabel(b)}: section ${b.item.section} has no agent "${b.item.name}"`); continue; }
      entry(t.project, cell.path);
      if (ag.errors.length) { notes.push(`${bindingLabel(b)}: the agent has errors - not delivered (${ag.errors.join('; ')})`); continue; }
      const names = wantAgents.get(t.project) || wantAgents.set(t.project, new Map()).get(t.project)!;
      const cur = names.get(b.item.name);
      const bt = (b.tools || []).filter(x => { if (appliesTo(ag.meta, x)) return true; notes.push(`${bindingLabel(b)}: agents/${b.item.name}/longhall.json excludes ${x} - not delivered to it`); return false; });
      if (!cur) names.set(b.item.name, { section: a.name, agent: ag, tools: new Set(bt), clash: false });
      else if (cur.agent.hash !== ag.hash) cur.clash = true;
      else for (const x of bt) cur.tools.add(x);
      continue;
    }
    if (b.item?.kind !== 'skill') continue;
    const cell = projects[t.project];
    if (!cell) { notes.push(`${bindingLabel(b)}: unknown project ${t.project} (not in the projects registry) - nothing is delivered`); entry(t.project, null); continue; }
    if (cell.state !== 'ok' || !cell.path) { notes.push(`${bindingLabel(b)}: project ${t.project} has no checkout on ${node} (${cell.state}) - nothing is delivered there`); entry(t.project, null); continue; }
    const a = by.get(b.item.section);
    const s = a?.skills[b.item.name];
    if (!a || !s) { notes.push(`${bindingLabel(b)}: section ${b.item.section} has no skill "${b.item.name}"`); continue; }
    entry(t.project, cell.path);
    const names = want.get(t.project) || want.set(t.project, new Map()).get(t.project)!;
    const cur = names.get(b.item.name);
    const bt = (b.tools || []).filter(x => { if (appliesTo(s.meta, x)) return true; notes.push(`${bindingLabel(b)}: skills/${b.item.name}/longhall.json excludes ${x} - not delivered to it`); return false; });
    if (!cur) names.set(b.item.name, { section: a.name, skill: s, tools: new Set(bt), clash: false });
    else if (cur.skill.hash !== s.hash) cur.clash = true;
    else for (const x of bt) cur.tools.add(x);
  }
  for (const [pid, names] of want) {
    const e = out.get(pid)!;
    if (e.path === null) continue;
    for (const [name, w] of [...names].sort(([x], [y]) => x.localeCompare(y))) {
      const held = (dir: ProjectSkillDir, ts: string[], state: 'skipped' | 'conflict', reason: string) => e.held.push({ name, section: w.section, dir, tools: ts, state, reason });
      const glob1 = (tool: string) => { const g = tools[tool]?.skills.find(x => x.name === name); return !g ? null : g.hash === w.skill.hash ? 'same' : 'differs'; };
      // 0.24.1: Codex reading ~/.claude/skills through the shared ~/.agents/skills link sees Claude Code's global skills too
      const glob = (tool: string) => {
        const own = glob1(tool);
        if (tool !== 'codex' || !opts.codexReadsClaude) return own;
        const viaClaude = glob1('claude');
        return own === 'differs' || viaClaude === 'differs' ? 'differs' : own === 'same' || viaClaude === 'same' ? 'same' : null;
      };
      const deliver: string[] = [];
      const rk = repoKept.get(pid)?.get(name);
      if (rk) {
        const same = rk.hash === w.skill.hash;
        const dirs = [...(w.tools.has('claude') ? [PROJECT_DIR_CLAUDE] : []), ...(AGENT_TOOLS.some(x => w.tools.has(x)) ? [PROJECT_DIR_AGENTS] : [])];
        for (const dir of dirs) held(dir, [...w.tools], same ? 'skipped' : 'conflict', same ? REPO_KEPT_REASON : REPO_CLASH_REASON);
        notes.push(`project ${pid}: ${name}: ${same ? REPO_KEPT_REASON : REPO_CLASH_REASON} - nothing is linked for it`);
        continue;
      }
      if (w.clash) {
        for (const dir of [PROJECT_DIR_CLAUDE, PROJECT_DIR_AGENTS]) held(dir, [...w.tools], 'conflict', NAME_CLASH_REASON);
        notes.push(`project ${pid}: ${name}: ${NAME_CLASH_REASON} - nothing is written for it`);
        continue;
      }
      if (w.tools.has('claude')) {
        const g = glob('claude');
        if (g === 'same') { held(PROJECT_DIR_CLAUDE, ['claude'], 'skipped', LOADED_ONCE_NOTE); notes.push(`project ${pid}: ${name} (Claude Code): ${LOADED_ONCE_NOTE}`); }
        else if (g === 'differs') { held(PROJECT_DIR_CLAUDE, ['claude'], 'conflict', GLOBAL_CLASH_REASON); notes.push(`project ${pid}: ${name} (Claude Code): ${GLOBAL_CLASH_REASON} - the project place is skipped`); }
        else deliver.push('claude');
      }
      const ag = AGENT_TOOLS.filter(x => w.tools.has(x));
      if (ag.length) {
        const gs = ag.map(glob);
        if (gs.includes('differs')) { held(PROJECT_DIR_AGENTS, ag, 'conflict', GLOBAL_CLASH_REASON); notes.push(`project ${pid}: ${name} (${ag.join(', ')}): ${GLOBAL_CLASH_REASON} - the project place is skipped`); }
        else if (gs.every(x => x === 'same')) { held(PROJECT_DIR_AGENTS, ag, 'skipped', LOADED_ONCE_NOTE); notes.push(`project ${pid}: ${name} (${ag.join(', ')}): ${LOADED_ONCE_NOTE}`); }
        else {
          const need = ag.filter((x, i) => gs[i] !== 'same');
          deliver.push(...need);
          const once = ag.filter((x, i) => gs[i] === 'same');
          if (once.length) notes.push(`project ${pid}: ${name}: ${once.join(', ')} already get it through All projects, the copy in .agents/skills is for ${need.join(', ')} (${once.join(', ')} may list it twice)`);
        }
      }
      if (deliver.length) e.skills.push({ name, armory: w.section, section: w.section, hash: w.skill.hash, files: w.skill.files, tools: deliver });
    }
    e.tools = TOOL_IDS.filter(x => e.skills.some(s => s.tools.includes(x)));
  }
  // 0.27.0: agents a repo binding keeps in the project's repository on this node (never written by a deploy)
  const repoKeptAgents = new Map<string, Map<string, { section: string; hash: string }>>();
  for (const b of bindings) {
    if (b?.target?.type !== 'project' || (b.target as any).mode !== 'repo' || b.item?.kind !== 'agent' || !Array.isArray(b.machines) || !b.machines.includes(node)) continue;
    const ag = by.get(b.item.section)?.agents?.[b.item.name];
    if (!ag) continue;
    const pid = (b.target as any).project as string;
    (repoKeptAgents.get(pid) || repoKeptAgents.set(pid, new Map()).get(pid)!).set(b.item.name, { section: b.item.section, hash: ag.hash });
  }
  for (const [pid, names] of wantAgents) {
    const e = out.get(pid)!;
    if (e.path === null) continue;
    for (const [name, w] of [...names].sort(([x], [y]) => x.localeCompare(y))) {
      const ts = TOOL_IDS.filter(x => w.tools.has(x));
      const held = (tool: string, state: 'skipped' | 'conflict', reason: string) => e.heldAgents!.push({ name, section: w.section, tool, dir: projectAgentDir(tool as any), state, reason });
      const rk = repoKeptAgents.get(pid)?.get(name);
      if (rk) {
        const same = rk.hash === w.agent.hash;
        for (const t of ts) held(t, same ? 'skipped' : 'conflict', same ? REPO_KEPT_REASON : REPO_CLASH_REASON);
        notes.push(`project ${pid}: agent ${name}: ${same ? REPO_KEPT_REASON : REPO_CLASH_REASON} - nothing is written for it`);
        continue;
      }
      if (w.clash) {
        for (const t of ts) held(t, 'conflict', AGENT_NAME_CLASH_REASON);
        notes.push(`project ${pid}: agent ${name}: ${AGENT_NAME_CLASH_REASON} - nothing is written for it`);
        continue;
      }
      const md = text(w.agent.files.find(f => f.path === AGENT_FILE)) || '';
      for (const t of ts) {
        const r = renderAgent(t, name, md, w.agent.meta, `${w.section}/${name}`);
        if ('error' in r) { notes.push(`project ${pid}: agent ${name} is not delivered to ${t}: ${r.error}`); continue; }
        const g = tools[t]?.agents?.find(x => x.name === name);
        if (g && g.contentHash === r.contentHash) { held(t, 'skipped', AGENT_LOADED_ONCE_NOTE); notes.push(`project ${pid}: agent ${name} (${t}): ${AGENT_LOADED_ONCE_NOTE}`); continue; }
        if (g) { held(t, 'conflict', AGENT_GLOBAL_CLASH_REASON); notes.push(`project ${pid}: agent ${name} (${t}): ${AGENT_GLOBAL_CLASH_REASON} - the project place is skipped`); continue; }
        e.agents!.push({ name, section: w.section, hash: w.agent.hash, tool: t, dir: projectAgentDir(t), file: r.file, content: r.content, contentHash: r.contentHash });
      }
    }
  }
  for (const e of out.values()) e.tools = TOOL_IDS.filter(x => e.skills.some(s => s.tools.includes(x)) || (e.agents || []).some(a => a.tool === x));
  return [...out.values()].sort((x, y) => x.project.localeCompare(y.project));
}

/**
 * Problems of a bindings.json content ([] = valid): shape, unique ids, known sections (armory names) and item names,
 * known tools, known machines (null = not checked), known target types and modes. `loadErrors` explain sections that
 * could not be loaded. Every message starts with "bindings.json".
 */
export function bindingsErrors(data: any, armories: LoadedArmory[], machines: string[] | null, loadErrors: { name: string; error: string }[] = []): string[] {
  const out: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['bindings.json: must be a JSON object {"version": 1, "bindings": [...]}'];
  if (data.version !== 1) out.push('bindings.json: "version" must be 1');
  if (!Array.isArray(data.bindings)) { out.push('bindings.json: "bindings" must be a list'); return out; }
  const by = new Map(armories.map(a => [a.name, a]));
  const ids = new Set<string>();
  data.bindings.forEach((b: any, i: number) => {
    const at = `bindings.json: bindings[${i}]${b && typeof b.id === 'string' ? ` (${b.id})` : ''}`;
    if (!b || typeof b !== 'object' || Array.isArray(b)) { out.push(`${at}: must be an object`); return; }
    if (typeof b.id !== 'string' || !BINDING_ID.test(b.id)) out.push(`${at}: "id" must be b_ and 8 hex digits`);
    else if (ids.has(b.id)) out.push(`${at}: id ${b.id} is used twice`);
    else ids.add(b.id);
    const it = b.item;
    if (!it || typeof it !== 'object') out.push(`${at}: "item" must be {"section", "kind", "name"}`);
    else {
      if (!BINDING_KINDS.includes(it.kind)) out.push(`${at}: item.kind must be "skill", "role" or "agent"`);
      const a = typeof it.section === 'string' ? by.get(it.section) : undefined;
      if (!a) {
        const le = loadErrors.find(x => x.name === it.section);
        out.push(`${at}: unknown section ${JSON.stringify(it.section ?? null)}${le ? ` (the armory could not be loaded: ${le.error})` : ` (armories: ${[...by.keys()].join(', ') || 'none'})`}`);
      } else if (BINDING_KINDS.includes(it.kind)) {
        const have: Record<string, unknown> = it.kind === 'skill' ? a.skills : it.kind === 'role' ? a.roles : (a.agents || {});
        if (typeof it.name !== 'string' || !have[it.name]) out.push(`${at}: section ${a.name} has no ${it.kind} ${JSON.stringify(it.name ?? null)}`);
      }
    }
    const t = b.target;
    if (!t || typeof t !== 'object' || !BINDING_TARGETS.includes(t.type)) out.push(`${at}: target.type must be one of ${BINDING_TARGETS.join(', ')}`);
    else if (t.type === 'directories' && (!Array.isArray(t.globs) || !t.globs.length || t.globs.some((g: any) => !validGlob(g)))) out.push(`${at}: target.globs must be a list of directory globs`);
    else if (t.type === 'project') {
      if (typeof t.project !== 'string' || !t.project) out.push(`${at}: target.project must be a project id`);
      if (!PROJECT_MODES.includes(t.mode)) out.push(`${at}: target.mode must be one of ${PROJECT_MODES.join(', ')}`);
    }
    if (!Array.isArray(b.machines) || b.machines.some((m: any) => typeof m !== 'string')) out.push(`${at}: "machines" must be a list of machine names`);
    else if (machines) for (const m of b.machines) if (!machines.includes(m)) out.push(`${at}: unknown machine ${JSON.stringify(m)}`);
    if (!Array.isArray(b.tools) || b.tools.some((x: any) => !(TOOL_IDS as string[]).includes(x))) out.push(`${at}: "tools" must be a list of ${TOOL_IDS.join(', ')}`);
  });
  return out;
}

export interface DesiredOptions {
  /**
   * 0.23.0: the records of a valid bindings.json. Given = the skills and roles lists of nodes/<node>.json are not read;
   * skills and roles come from the bindings with target "all" (any section, team armories too). null / absent = the
   * node mappings decide, exactly as before.
   */
  bindings?: Binding[] | null;
  /**
   * 0.24.0: the projects registry for this node (project id -> checkout). Given (with bindings) = `libraryProjects` is
   * computed (an empty list when no project binding covers the node); absent = no `libraryProjects` field.
   */
  projects?: Record<string, ProjectCheckout> | null;
  /**
   * 0.24.1: Codex on this node reads the user's Claude Code skills folder through the shared ~/.agents/skills link
   * (inventory tools.codex.extra.readsClaudeSkills): a skill delivered globally to Claude Code counts for Codex too.
   */
  codexReadsClaude?: boolean;
}

/** Desired state of one node from all armories (personal armories covering the node, team armories mapped on it). */
export function computeDesired(node: string, armories: LoadedArmory[], opts: DesiredOptions = {}): DesiredNode {
  const notes: string[] = [];
  const errors: string[] = [];
  const used: string[] = [];
  const toolLayers: Record<string, { armory: string; path: string; content: string }[]> = {};
  const toolSkills: Record<string, DesiredSkill[]> = {};
  const toolMcp: Record<string, DesiredMcp[]> = {};
  const toolAgents: Record<string, DesiredAgent[]> = {};
  for (const t of TOOL_META) { toolLayers[t.id] = []; toolSkills[t.id] = []; toolMcp[t.id] = []; toolAgents[t.id] = []; }
  const itemLists: DesiredItem[][] = [];
  const projects: DesiredProject[] = [];
  const dirs: DesiredDir[] = [];
  const teams = armories.filter(a => a.kind === 'team');
  const personal = armories.filter(a => a.kind === 'personal');
  // 0.23.0: bindings with target "all" for this node (null = node mappings decide)
  const bound = opts.bindings ? opts.bindings.filter(b => b?.target?.type === 'all' && Array.isArray(b.machines) && b.machines.includes(node)) : null;
  const boundNames = (a: LoadedArmory, kind: BindingKind) => new Set((bound || []).filter(b => b.item?.section === a.name && b.item?.kind === kind).map(b => b.item.name));
  if (opts.bindings) for (const b of opts.bindings) {
    if (b?.target?.type === 'project' && (b.target as any).mode !== 'link' && Array.isArray(b.machines) && b.machines.includes(node)) notes.push(`bindings.json: ${b.id} (${b.item?.kind} ${b.item?.section}/${b.item?.name} -> project ${(b.target as any).project}): ${PROJECT_TARGET_NOTE}`);
  }
  const rolesDone = new Set<string>();
  const keepDirs = new Set<string>();
  const deliverRoles = (a: LoadedArmory, names: string[]) => {
    for (const n of names) {
      // a role that exists and is bound but has errors is not delivered, and what the machine has of it stays (keepDirs)
      const errs = roleErrors(a, n);
      if (errs.length) { errors.push(...errs.map(e => `${a.name}: roles/${n}: ${e}`)); if (!dirs.some(d => d.rel === `roles/${n}`)) keepDirs.add(`roles/${n}`); continue; }
      // 0.23.0: skills the role references (copied from the library, recorded in library.json); a missing one = not delivered
      const rs = resolveRoleSkills(a, n, armories);
      if (rs.errors.length) { errors.push(...rs.errors.map(e => `${a.name}: roles/${n}: ${e} - the role is not delivered`)); if (!dirs.some(d => d.rel === `roles/${n}`)) keepDirs.add(`roles/${n}`); continue; }
      keepDirs.delete(`roles/${n}`);
      notes.push(...rs.notes.map(x => `${a.name}: roles/${n}: ${x}`));
      const files = rs.files;
      if (dirs.some(d => d.rel === `roles/${n}`)) notes.push(`role ${n}: ${a.name} overrides an earlier armory`);
      dirs.splice(0, dirs.length, ...dirs.filter(d => d.rel !== `roles/${n}`));
      dirs.push({ rel: `roles/${n}`, armory: a.name, hash: filesHash(files), files });
    }
  };
  const boundRoles = (a: LoadedArmory) => {
    rolesDone.add(a.name);
    const names = [...boundNames(a, 'role')].sort();
    for (const n of names.filter(x => !a.roles[x])) notes.push(`bindings.json: section ${a.name} has no role "${n}"`);
    deliverRoles(a, names.filter(x => a.roles[x]));
  };
  if (personal.filter(a => mappingFor(a, node)).length > 1) notes.push(`more than one personal armory covers node ${node}; their layers are applied in registration order`);

  const contribute = (a: LoadedArmory, m: NodeMapping, scope: 'global') => {
    used.push(a.name);
    errors.push(...a.errors.map(e => `${a.name}: ${e}`));
    // rules: every layer goes to every tool (inline blocks pick the tool-specific paragraphs)
    for (const t of TOOL_META) if (toolOn(m, t.id, 'layers')) for (const p of layerPaths(node, t.id)) if (!blankLayer(a.layers[p])) toolLayers[t.id].push({ armory: a.name, path: p, content: a.layers[p] });
    // skills: one shared list for every tool; per-skill exclusions in skills/<name>/longhall.json
    if (m.codex?.skills !== undefined) notes.push(`${a.name}: nodes/${node}.json: codex.skills (0.11) is replaced by the shared "skills" list since 0.12.0 and ignored - per-tool exclusions go to skills/<name>/longhall.json (Armory > Skills > Migrate removes the key)`);
    // 0.23.0: with bindings.json the skills and roles lists of the mapping are not read (skills: below, after every armory)
    const sk = bound ? { names: [] as string[], missing: [] as string[] } : pick(m.skills, Object.keys(a.skills).sort());
    for (const n of sk.missing) notes.push(`${a.name}: nodes/${node}.json lists skill "${n}" which is not in the armory`);
    for (const n of sk.names) {
      const s = a.skills[n];
      for (const t of TOOL_META) {
        if (!toolOn(m, t.id, 'skills') || !appliesTo(s.meta, t.id)) continue;
        if (t.builtinSkills.includes(n)) { notes.push(`${a.name}: "${n}" is a built-in skill name of ${t.label} - not distributed to ${t.skillsDir}`); continue; }
        toolSkills[t.id].push({ name: n, armory: a.name, hash: s.hash, files: s.files });
      }
    }
    // MCP servers: explicit per-node list (default none), translated for every tool the server applies to
    const ms = m.mcp === undefined ? { names: [] as string[], missing: [] as string[] } : pick(m.mcp, Object.keys(a.mcp).sort());
    for (const n of ms.missing) notes.push(`${a.name}: nodes/${node}.json lists MCP server "${n}" which is not in the armory (mcp/${n}.json)`);
    for (const n of ms.names) {
      const c = a.mcp[n];
      if (c.errors.length || !c.server) { errors.push(...c.errors.map(e => `${a.name}: ${e}`)); continue; }
      for (const t of TOOL_META) {
        if (!toolOn(m, t.id, 'mcp') || !appliesTo(c.meta, t.id)) continue;
        const tr = translate(t.id, c.server, c.meta);
        for (const x of tr.notes) notes.push(`${a.name}: mcp/${n}.json: ${x}`);
        if (!tr.native) continue;
        const ph = placeholders(tr.native);
        if (toolMcp[t.id].some(x => x.name === n)) notes.push(`MCP server ${n} for ${t.label}: ${a.name} overrides an earlier armory`);
        toolMcp[t.id] = [...toolMcp[t.id].filter(x => x.name !== n), { name: n, armory: a.name, native: tr.native, hash: sha256(stableStringify(tr.native)), secrets: ph.secrets, env: ph.env }];
      }
    }
    const fr = pick(m.settings, Object.keys(a.fragments).sort());
    for (const n of fr.missing) notes.push(`${a.name}: nodes/${node}.json lists settings fragment "${n}" which is not in the armory`);
    for (const n of fr.names) {
      const f = a.fragments[n];
      if (f.error) { errors.push(`${a.name}: settings/${n}.json: ${f.error}`); continue; }
      const r = fragmentItems(f.data, `${a.name}:settings/${n}.json`);
      errors.push(...r.errors);
      itemLists.push(r.items);
    }
    // 0.16.29: Longhall roles of a personal armory -> <stateDir>/armory/roles/<role>/ (the agent composes them at launch)
    // 0.23.0: with bindings.json the bound roles of any section (team armories too)
    if (bound) boundRoles(a);
    else if (a.kind === 'personal') {
      const rs = pick(m.roles, Object.keys(a.roles).sort());
      for (const n of rs.missing) notes.push(`${a.name}: nodes/${node}.json lists role "${n}" which is not in the armory`);
      deliverRoles(a, rs.names);
    }
    const gs = pick(m.guards, Object.keys(a.guards).sort());
    if (gs.names.length) {
      const gfiles: TreeFile[] = [];
      for (const g of gs.names) {
        const def = a.guards[g];
        const f = a.files.get(`policies/guards/${def.script}`)!;
        gfiles.push({ ...f, path: def.script });
        itemLists.push([{ kind: 'elem', path: ['hooks', def.event], value: guardHook(def, `${ARMORY_DIR_VAR}/guards/${a.name}/${def.script}`), from: `${a.name}:policies/guards/${g}.json` }]);
      }
      dirs.push({ rel: `guards/${a.name}`, armory: a.name, hash: filesHash(gfiles), files: gfiles });
    }
  };

  // team armories mapped globally first (explicit), then personal armories
  for (const t of teams) { const m = t.nodes[node]; if (m?.global) contribute(t, m, 'global'); }
  for (const p of personal) { const m = mappingFor(p, node); if (m) contribute(p, m, 'global'); }

  // 0.23.0: skills (and roles of sections that did not contribute above) from bindings.json, in the same armory order
  // as the mappings (teams first, a later armory wins a skill of the same name)
  if (bound) {
    for (const a of [...teams, ...personal]) {
      const names = boundNames(a, 'skill');
      const agentNames = boundNames(a, 'agent');
      if (!names.size && !boundNames(a, 'role').size && !agentNames.size) continue;
      if (!used.includes(a.name)) { used.push(a.name); errors.push(...a.errors.map(e => `${a.name}: ${e}`)); }
      for (const n of [...names].sort()) {
        const s = a.skills[n];
        if (!s) { notes.push(`bindings.json: section ${a.name} has no skill "${n}"`); continue; }
        const tools = new Set(bound.filter(b => b.item.section === a.name && b.item.kind === 'skill' && b.item.name === n).flatMap(b => b.tools || []));
        for (const t of TOOL_META) {
          if (!tools.has(t.id)) continue;
          if (!appliesTo(s.meta, t.id)) { notes.push(`${a.name}: bindings.json binds "${n}" to ${t.label}, which skills/${n}/longhall.json excludes - not delivered to ${t.skillsDir}`); continue; }
          if (t.builtinSkills.includes(n)) { notes.push(`${a.name}: "${n}" is a built-in skill name of ${t.label} - not distributed to ${t.skillsDir}`); continue; }
          toolSkills[t.id].push({ name: n, armory: a.name, hash: s.hash, files: s.files });
        }
      }
      // 0.27.0: agents, rendered for each bound tool
      for (const n of [...agentNames].sort()) {
        const ag = (a.agents || {})[n];
        if (!ag) { notes.push(`bindings.json: section ${a.name} has no agent "${n}"`); continue; }
        if (ag.errors.length) { errors.push(...ag.errors.map(e => `${a.name}: ${e} - the agent is not delivered`)); continue; }
        const tools = new Set(bound.filter(b => b.item.section === a.name && b.item.kind === 'agent' && b.item.name === n).flatMap(b => b.tools || []));
        for (const t of TOOL_META) {
          if (!tools.has(t.id)) continue;
          if (!appliesTo(ag.meta, t.id)) { notes.push(`${a.name}: bindings.json binds agent "${n}" to ${t.label}, which agents/${n}/longhall.json excludes - not delivered`); continue; }
          const r = renderAgent(t.id, n, text(ag.files.find(f => f.path === AGENT_FILE)) || '', ag.meta, `${a.name}/${n}`);
          if ('error' in r) { notes.push(`${a.name}: agent "${n}" is not delivered to ${t.label}: ${r.error}`); continue; }
          toolAgents[t.id].push({ name: n, armory: a.name, hash: ag.hash, file: r.file, content: r.content, contentHash: r.contentHash });
        }
      }
      if (!rolesDone.has(a.name)) boundRoles(a);
    }
  }

  // team armories mapped to directories: plugin marketplace on the node + project-local settings per mapped directory
  for (const t of teams) {
    const m = t.nodes[node];
    if (!m || m.global) continue;
    const globs = (m.directories || []).filter(g => { const ok = validGlob(g); if (!ok) errors.push(`${t.name}: nodes/${node}.json: invalid directory glob ${JSON.stringify(g)}`); return ok; });
    if (!globs.length) continue;
    if (!used.includes(t.name)) errors.push(...t.errors.map(e => `${t.name}: ${e}`));
    used.push(t.name);
    // 0.23.0: what bindings.json delivers on this node already is not in the plugin again; 0.23.1: nor what no
    // "directories" record of bindings.json gives this node
    const ex = opts.bindings ? teamPluginExclusions(t, node, opts.bindings) : undefined;
    const held = ex ? unboundTeamNote(t.name, ex.unbound) : null;
    if (held) notes.push(held);
    const files = teamMarketplace(t, node, ex);
    const lists: DesiredItem[][] = [];
    // a plugin only when the team has something for it (rules, skills, roles, guards) - never an empty plugin
    if (files.some(f => f.path.startsWith(`plugins/${t.name}/`) && !f.path.endsWith('/.claude-plugin/plugin.json'))) {
      dirs.push({ rel: `marketplaces/${t.name}`, armory: t.name, hash: filesHash(files), files });
      const mk = marketplaceName(t.name);
      lists.push([
        { kind: 'key', path: ['extraKnownMarketplaces', mk], value: { source: { source: 'directory', path: `${ARMORY_DIR_VAR}/marketplaces/${t.name}` } }, from: `${t.name}:team` },
        { kind: 'key', path: ['enabledPlugins', `${t.name}@${mk}`], value: true, from: `${t.name}:team` },
      ]);
    } else notes.push(held ? `${t.name}: nothing of the team is left for its plugin on ${node} (no rules or guards, no skill or role bound here) - no plugin is delivered to its directories`
      : `${t.name}: the team has no rules, skills, roles or guards yet - no plugin is delivered to its directories on ${node}`);
    const fr = pick(m.settings, Object.keys(t.fragments).sort());
    for (const n of fr.names) {
      const f = t.fragments[n];
      if (f.error) { errors.push(`${t.name}: settings/${n}.json: ${f.error}`); continue; }
      const r = fragmentItems(f.data, `${t.name}:settings/${n}.json`);
      errors.push(...r.errors);
      lists.push(r.items);
    }
    const all = combineItems(lists).items;
    if (all.length) for (const g of globs) projects.push({ glob: g, team: t.name, items: all });
  }

  const combined = combineItems(itemLists);
  for (const o of combined.overlaps) notes.push(`settings: ${o}`);
  const tools: Record<string, DesiredTool> = {};
  for (const t of TOOL_META) {
    const asm = toolLayers[t.id].length ? assemble(toolLayers[t.id], t.id) : null;
    for (const e of asm?.errors || []) if (!notes.includes(`layers: ${e}`)) notes.push(`layers: ${e}`);
    // a skill listed by two armories: the later one wins
    const skills = [...new Map(toolSkills[t.id].map(s => [s.name, s])).values()];
    const agents = [...new Map(toolAgents[t.id].map(x => [x.name, x])).values()];
    tools[t.id] = { rules: asm ? { content: asm.text, hash: asm.hash, layers: asm.layers } : null, skills, mcp: toolMcp[t.id], ...(opts.bindings ? { agents } : {}) };
  }
  // 0.24.0: library skills in project checkouts (only with bindings.json and the registry's view of this node)
  const libraryProjects = opts.bindings && opts.projects ? libraryProjectsFor(node, armories, opts.bindings, tools, opts.projects, notes, { codexReadsClaude: opts.codexReadsClaude === true }) : undefined;
  return {
    node, armories: [...new Set(used)],
    tools,
    claudeMd: tools.claude.rules,
    skills: toolSkills.claude,
    settings: combined.items, projects, dirs, notes, errors,
    codexMd: tools.codex.rules,
    codexSkills: tools.codex.skills,
    ...(libraryProjects ? { libraryProjects } : {}),
    ...(keepDirs.size ? { keepDirs: [...keepDirs].filter(r => !dirs.some(d => d.rel === r)).sort() } : {}),
  };
}

/** Replaces ${LONGHALL_ARMORY_DIR} in every string of a JSON value. */
export function substitute(v: any, dir: string): any {
  if (typeof v === 'string') return v.split(ARMORY_DIR_VAR).join(dir);
  if (Array.isArray(v)) return v.map(x => substitute(x, dir));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, dir)]));
  return v;
}
