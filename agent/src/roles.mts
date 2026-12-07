// Longhall roles (roles/README.md, docs/architecture.md).
// - Built-in roles: folders in the Claude Code plugin format in rolesDir (default ~/.local/share/longhall/roles).
//   Metadata: agents/<role>.md (frontmatter: name, description, model, effort), .claude-plugin/plugin.json, optionally
//   longhall.json (Longhall settings) and ROLE.md (role text for --append-system-prompt-file).
// - Armory roles (0.16.29): roles/<role>/ of a personal armory, delivered by an armory deploy into the node's
//   Longhall-owned directory <stateDir>/armory/roles/<role>/ (ROLE.md, longhall.json, skills/). No plugin.json - the
//   agent composes a plugin at launch. `extends` in longhall.json inherits the text, skills and settings of another role.
import { readFileSync, readdirSync, existsSync, statSync, mkdirSync, writeFileSync, renameSync, rmSync, chmodSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { configDir, stateDir, claudeDir, HOME } from './paths.mjs';
import { repoRootSync, remoteIdSync } from './repos.mjs';

export type RoleMode = 'append' | 'agent';
export const ROLE_MODES: RoleMode[] = ['append', 'agent'];
/**
 * Permission modes a role may set as its default: the modes the dispatcher may use (hub SERVICE_MODES). A role never
 * raises permissions above that - no dontAsk, no bypassPermissions, no skip-permissions.
 */
export const ROLE_PERMISSION_MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto'];
/** Allow rules a role never grants: unrestricted command execution or every tool. */
export const ROLE_FORBIDDEN_ALLOW = /^(\*|Bash|Bash\(\s*\**\s*\)|Bash\(\s*:?\*\s*\)|Bash\(\*\*\))$/;
/** Keys of a role's longhall.json. */
export const ROLE_SETTINGS_KEYS = ['extends', 'description', 'displayName', 'persona', 'title', 'model', 'effort', 'permissionMode', 'worktree', 'reportMarker', 'permissions', 'autoCompactWindow', 'skills', 'project', 'replacePrompt'];
/**
 * 0.23.3: `project` in an armory role's longhall.json groups the role under a registered project in the panel (an id
 * from the projects registry, e.g. "example.com/acme/app"; null or absent = a global role). Armory-side metadata only:
 * the hub leaves it out of the delivered longhall.json, like `skills`.
 */
export const ROLE_PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*(\/[A-Za-z0-9._~-]+)+$/;
export const roleProjectError = (v: unknown): string | null => v === undefined || v === null || (typeof v === 'string' && v.length <= 300 && ROLE_PROJECT_RE.test(v)) ? null : 'project: a project id from the projects registry (for example example.com/acme/app), or null';
/** 0.18.17: Claude Code's autoCompactWindow (tokens) for the role's sessions - its minimum and a sane top */
export const AUTO_COMPACT_MIN = 100_000;
export const AUTO_COMPACT_MAX = 1_000_000;
const acwOf = (v: any): number | null => (Number.isInteger(v) && v >= AUTO_COMPACT_MIN && v <= AUTO_COMPACT_MAX ? v : null);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NAME_RE = /^[A-Za-z0-9_-]+$/;
/** Persona (character name) of a role: a short name in plain letters - the panel writes names without diacritics (Nott, not Nótt). */
const PERSONA_RE = /^[A-Za-z][A-Za-z0-9' -]{0,39}$/;
/** Longest extends chain (base roles + the role itself). */
export const MAX_ROLE_CHAIN = 5;

export interface RolePermissions { allow: string[]; deny: string[] }

export interface RoleInfo {
  name: string;
  displayName: string | null;
  /** 0.16.30: character name shown with the function ("Sindri" in "Sindri · Builder"); longhall.json "persona" */
  persona?: string | null;
  /** 0.16.30: the role's function shown next to the persona ("Builder", "Chief of Staff"); longhall.json "title" */
  title?: string | null;
  /** 0.16.30: "Persona · Title" for the UI when the role has a persona, otherwise null (the UI shows the role as before) */
  label?: string | null;
  description: string | null;
  model: string | null;
  effort: string | null;
  version: string | null;
  path: string;
  /** ROLE.md - role text appended to the default system prompt (append mode) */
  hasRolePrompt: boolean;
  /** agents/<role>.md - main-thread agent (agent mode) */
  hasAgent: boolean;
  skills: string[];
  hasHooks: boolean;
  /** Longhall settings from longhall.json */
  worktree: boolean;
  reportMarker: string;
  defaultPermissionMode: string | null;
  /** 0.18.17: autoCompactWindow for the role's Claude Code sessions (longhall.json), null = Claude Code's default */
  autoCompactWindow?: number | null;
  /** 0.16.29: where the role comes from: shipped with Longhall or delivered from an armory */
  source: 'builtin' | 'armory';
  /** armory name (from the node's armory manifest) for an armory role */
  armory?: string | null;
  /** the role this one extends (longhall.json "extends") */
  extends?: string | null;
  /** the resolved chain, base first: "builtin:jarl", "armory:jarl" */
  chain?: string[];
  /** permission rules the role adds to its sessions (union along the chain) */
  permissions?: RolePermissions;
  /** a role that cannot be started (invalid settings, missing base, cycle) */
  error?: string;
}

/** Where roles come from on a node: built-in roles and the armory roles delivered by a deploy. */
export interface RoleSources { builtin: string; armory?: string | null }
export const armoryRolesDir = () => join(stateDir(), 'armory', 'roles');
const srcOf = (s: string | RoleSources): RoleSources => (typeof s === 'string' ? { builtin: s, armory: null } : s);

/** Simple YAML frontmatter: `key: value` pairs (one line each), quotes stripped. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    data[kv[1]] = v;
  }
  return { data, body: text.slice(m[0].length) };
}

const readJson = (p: string): any => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const skillsOf = (path: string) => { try { return readdirSync(join(path, 'skills')).filter(s => !s.startsWith('.') && !s.startsWith('._') && existsSync(join(path, 'skills', s, 'SKILL.md'))).sort(); } catch { return []; } };

/**
 * Errors of a role's settings (longhall.json), for armory writes, proposals, the desired state and the agent (defense
 * in depth). The files an armory role may hold: roleFileErrors.
 */
export function roleSettingsErrors(y: any, name?: string): string[] {
  const e: string[] = [];
  if (!y || typeof y !== 'object' || Array.isArray(y)) return ['longhall.json: an object'];
  for (const k of Object.keys(y)) if (!ROLE_SETTINGS_KEYS.includes(k)) e.push(`unknown key ${k} (known: ${ROLE_SETTINGS_KEYS.join(', ')})`);
  if (y.extends !== undefined && y.extends !== null && (typeof y.extends !== 'string' || !NAME_RE.test(y.extends))) e.push('extends: a role name (letters, digits, - and _)');
  for (const k of ['description', 'displayName', 'title', 'model', 'reportMarker']) if (y[k] !== undefined && y[k] !== null && (typeof y[k] !== 'string' || y[k].length > 500 || /[\n\r\0]/.test(y[k]))) e.push(`${k}: one line of text`);
  if (y.persona !== undefined && y.persona !== null && (typeof y.persona !== 'string' || !PERSONA_RE.test(y.persona) || y.persona.trim() !== y.persona)) e.push('persona: a short name (up to 40 plain letters, digits, spaces, - and \', no diacritics - Nott, not Nótt)');
  if (typeof y.title === 'string' && (y.title.length > 60 || !y.title.trim())) e.push('title: the role function, up to 60 characters (e.g. Builder, Chief of Staff)');
  if (y.model !== undefined && y.model !== null && typeof y.model === 'string' && !/^[A-Za-z0-9._\[\]-]+$/.test(y.model)) e.push('model: a model alias or id');
  if (y.effort !== undefined && y.effort !== null && !EFFORTS.includes(y.effort)) e.push(`effort: one of ${EFFORTS.join(', ')}`);
  if (y.permissionMode !== undefined && y.permissionMode !== null && !ROLE_PERMISSION_MODES.includes(y.permissionMode)) e.push(`permissionMode: one of ${ROLE_PERMISSION_MODES.join(', ')} - a role never sets ${y.permissionMode} (it would approve without the user)`);
  if (y.worktree !== undefined && y.worktree !== null && typeof y.worktree !== 'boolean') e.push('worktree: true | false');
  if (y.replacePrompt !== undefined && y.replacePrompt !== null && typeof y.replacePrompt !== 'boolean') e.push('replacePrompt: true | false (true: the role text of the roles this one extends is left out)');
  if (y.autoCompactWindow !== undefined && y.autoCompactWindow !== null && acwOf(y.autoCompactWindow) === null) e.push(`autoCompactWindow: whole tokens from ${AUTO_COMPACT_MIN} to ${AUTO_COMPACT_MAX} (Claude Code compacts the conversation at this size)`);
  if (y.skills !== undefined && y.skills !== null) e.push(...roleSkillRefsErrors(y.skills));
  const pe = roleProjectError(y.project);
  if (pe) e.push(pe);
  if (y.permissions !== undefined && y.permissions !== null) {
    const p = y.permissions;
    if (typeof p !== 'object' || Array.isArray(p)) e.push('permissions: {allow?: [...], deny?: [...]}');
    else {
      for (const k of Object.keys(p)) if (k !== 'allow' && k !== 'deny') e.push(`permissions: unknown key ${k}`);
      for (const k of ['allow', 'deny'] as const) {
        const v = p[k];
        if (v === undefined || v === null) continue;
        if (!Array.isArray(v) || v.length > 200) { e.push(`permissions.${k}: an array of up to 200 rules`); continue; }
        for (const x of v) {
          if (typeof x !== 'string' || !x.trim() || x.length > 300 || /[\n\r\0]/.test(x) || !/^[A-Za-z_][A-Za-z0-9_*.-]*(\(.*\))?$/.test(x.trim())) { e.push(`permissions.${k}: not a permission rule: ${JSON.stringify(String(x).slice(0, 60))}`); continue; }
          if (k === 'allow' && ROLE_FORBIDDEN_ALLOW.test(x.trim())) e.push(`permissions.allow: ${x.trim()} would allow every command - name the commands (e.g. Bash(git status:*))`);
        }
      }
    }
  }
  return e;
}

/** Files an armory role may contain: ROLE.md, longhall.json, skills/<skill>/... (hooks and agents stay built-in only). */
export function roleFileErrors(rel: string): string | null {
  if (rel === 'ROLE.md' || rel === 'longhall.json' || rel === 'README.md') return null;
  const s = rel.split('/');
  if (s[0] === 'skills' && s.length >= 3 && NAME_RE.test(s[1])) return null;
  return `${rel}: an armory role holds ROLE.md, longhall.json and skills/<skill>/ only (hooks and agents are not delivered - hard rules go to policies/guards)`;
}

// ---------- role skill references (0.23.0) ----------

/**
 * A role's longhall.json may list skills by reference instead of carrying copies in skills/:
 *   "<section>/<name>"         a skill of the library section (armory name; "private" = the personal armory)
 *   "repo:<projectId>/<name>"  the skill in .claude/skills/<name> of that project's checkout on the machine
 * The hub copies library skills into the delivered role directory and records them in library.json; repo references
 * are only recorded there. The agent loads such a skill only when the session does not see it already.
 */
export type RoleSkillRef = { kind: 'library'; section: string; name: string; ref: string } | { kind: 'repo'; project: string; name: string; ref: string };
/** Alias of the personal armory (the one holding bindings.json) in role skill references. */
export const PRIVATE_SECTION = 'private';
const SECTION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PROJECT_ID_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._~-]+)+$/;
/** Generated by the hub in a delivered role directory: which of its skills are library copies, and its repo references. */
export const ROLE_LIBRARY_FILE = 'library.json';
export interface RoleLibrary { skills: Record<string, { section: string; hash: string; ref: string }>; repo: { project: string; name: string }[] }

/** Parses one entry of a role's "skills" list; a string = what is wrong with it. */
export function parseRoleSkillRef(x: unknown): RoleSkillRef | string {
  const bad = `skills: ${JSON.stringify(typeof x === 'string' ? x.slice(0, 80) : x ?? null)} is not a skill reference ("<section>/<name>" or "repo:<projectId>/<name>")`;
  if (typeof x !== 'string' || x !== x.trim() || x.length > 300) return bad;
  if (x.startsWith('repo:')) {
    const rest = x.slice(5), i = rest.lastIndexOf('/');
    const project = rest.slice(0, i), name = rest.slice(i + 1);
    if (i < 1 || !PROJECT_ID_RE.test(project) || project.split('/').some(p => p === '..' || p === '.') || !SKILL_NAME_RE.test(name) || name.includes('..')) return bad;
    return { kind: 'repo', project, name, ref: x };
  }
  const parts = x.split('/');
  if (parts.length !== 2 || !SECTION_RE.test(parts[0]) || !SKILL_NAME_RE.test(parts[1]) || x.includes('..')) return bad;
  return { kind: 'library', section: parts[0], name: parts[1], ref: x };
}

/** Problems of a role's "skills" list (shape only; whether the skills exist is checked by the hub). */
export function roleSkillRefsErrors(list: unknown): string[] {
  if (!Array.isArray(list) || list.length > 100) return ['skills: a list of up to 100 skill references ("<section>/<name>" or "repo:<projectId>/<name>")'];
  const out: string[] = [];
  const names = new Set<string>();
  for (const x of list) {
    const r = parseRoleSkillRef(x);
    if (typeof r === 'string') { out.push(r); continue; }
    if (names.has(r.name)) out.push(`skills: ${r.name} is listed twice (a session has one skill per name)`);
    names.add(r.name);
  }
  return out;
}

/** library.json of a delivered role directory; null = none or unreadable (the role behaves as before 0.23.0). */
export function readRoleLibrary(dir: string): RoleLibrary | null {
  const y = readJson(join(dir, ROLE_LIBRARY_FILE));
  if (!y || typeof y !== 'object' || Array.isArray(y)) return null;
  const skills: RoleLibrary['skills'] = {};
  for (const [n, v] of Object.entries<any>(y.skills && typeof y.skills === 'object' ? y.skills : {})) if (SKILL_NAME_RE.test(n) && v && typeof v.hash === 'string') skills[n] = { section: String(v.section ?? ''), hash: v.hash, ref: String(v.ref ?? `${v.section}/${n}`) };
  const repo = (Array.isArray(y.repo) ? y.repo : []).filter((r: any) => r && typeof r.project === 'string' && PROJECT_ID_RE.test(r.project) && typeof r.name === 'string' && SKILL_NAME_RE.test(r.name) && !r.name.includes('..')).map((r: any) => ({ project: r.project, name: r.name }));
  return { skills, repo };
}

/** Content hash of a skill folder, the same as the armory's filesHash / the deploy's hashDir; null when it is not a skill. */
export function skillDirHash(dir: string): string | null {
  if (!existsSync(join(dir, 'SKILL.md'))) return null;
  const parts = filesUnder(dir).map(f => `${f.path}\0${createHash('sha256').update(f.data).digest('hex')}`).sort();
  return createHash('sha256').update(parts.join('\n')).digest('hex');
}

export type RoleSkillTool = 'claude' | 'codex' | 'antigravity';
/**
 * What a session sees besides the role (0.23.0, agent feature role-skill-refs): the folders whose skills it loads
 * anyway, and the project checkouts on this machine (agent.json directories) for repo references.
 */
export interface RoleSkillContext {
  /** the session directory (the worktree when it runs in one); null = unknown (only the global folders count) */
  cwd: string | null;
  /** the global skills folders of the tool (Claude Code: ~/.claude/skills) */
  globalDirs: string[];
  /** the folder name of project skills under the session directory: .claude/skills (Claude Code) or .agents/skills */
  projectDir: string;
  /** project checkouts on this machine */
  directories: string[];
  onDelivery?: (mode: 'inline' | 'file') => void;
  /** start-up notes of the session: why a role skill was left out */
  notes?: string[];
}

/** The default context of a tool on this machine. */
export function roleSkillContext(tool: RoleSkillTool, cwd: string | null, directories: string[], opts: { codexHome?: string | null; agyHome?: string | null; notes?: string[] } = {}): RoleSkillContext {
  const codexHome = opts.codexHome || process.env.CODEX_HOME || join(HOME, '.codex');
  const globalDirs = tool === 'claude' ? [join(claudeDir(), 'skills')]
    : tool === 'codex' ? [join(codexHome, 'skills'), join(HOME, '.agents', 'skills')]
    : [join(opts.agyHome ? dirname(opts.agyHome) : join(HOME, '.gemini'), 'config', 'skills'), join(HOME, '.agents', 'skills')];
  return { cwd, globalDirs, projectDir: tool === 'claude' ? join('.claude', 'skills') : join('.agents', 'skills'), directories, notes: opts.notes };
}

/** Project skill folders a session in `cwd` sees: <dir>/<projectDir> from cwd up to its checkout root. */
export function sessionProjectDirs(ctx: RoleSkillContext): string[] {
  if (!ctx.cwd) return [];
  const root = repoRootSync(ctx.cwd);
  const out: string[] = [];
  let cur = ctx.cwd;
  for (;;) {
    out.push(join(cur, ctx.projectDir));
    if (!root || cur === root) break;
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return out;
}

/** Is a skill of this name visible to the session already? {hash} of the first copy found (global first), or null. */
function visibleSkill(name: string, ctx: RoleSkillContext): { dir: string; hash: string | null } | null {
  for (const d of [...ctx.globalDirs, ...sessionProjectDirs(ctx)]) {
    const p = join(d, name);
    if (existsSync(join(p, 'SKILL.md'))) return { dir: p, hash: skillDirHash(p) };
  }
  return null;
}

/** The checkout of a project on this machine (agent.json directories whose git remote is the project id). */
function projectCheckout(project: string, directories: string[]): string | null {
  for (const d of directories) { const root = repoRootSync(d); if (root === d && remoteIdSync(d) === project) return d; }
  return null;
}

/**
 * The skills of a role for one session: name -> folder. A later layer's skill replaces an earlier one of the same name.
 * Without a context (agent feature off) or without library.json in a layer: every folder in skills/ as before. With
 * both (0.23.0): a library copy is left out when the session sees a skill of that name already (same content: loaded
 * once; other content: the session keeps its own and a note says so); a repo reference adds the skill from the
 * project's checkout unless the session runs inside that project (then it is a project skill already).
 */
export function roleSkillSet(chain: { kind: 'builtin' | 'armory'; name: string; path: string }[], ctx: RoleSkillContext | null): { skills: Map<string, string>; notes: string[]; skipped: { name: string; reason: 'same' | 'differs' | 'inside' | 'no-checkout' | 'missing'; ref: string }[] } {
  const skills = new Map<string, string>();
  const notes: string[] = [];
  const skipped: { name: string; reason: 'same' | 'differs' | 'inside' | 'no-checkout' | 'missing'; ref: string }[] = [];
  const role = chain[chain.length - 1]?.name || '';
  const shown = (name: string, ref: string, kind: 'library' | 'repo', hash: string | null) => {
    const v = visibleSkill(name, ctx!);
    if (!v) return true;
    skills.delete(name);
    if (v.hash !== null && v.hash === hash) { skipped.push({ name, reason: 'same', ref }); return false; }
    skipped.push({ name, reason: 'differs', ref });
    notes.push(`role ${role}: skill ${name} (${kind === 'repo' ? ref : `library ${ref}`}) not added - the session already has a different ${name} in ${v.dir}, which it keeps`);
    return false;
  };
  let projectOfCwd: string | null | undefined;
  for (const l of chain) {
    const lib = ctx && l.kind === 'armory' ? readRoleLibrary(l.path) : null;
    for (const sk of skillsOf(l.path)) {
      const e = lib?.skills[sk];
      if (e && !shown(sk, e.ref, 'library', e.hash)) continue;
      skills.set(sk, join(l.path, 'skills', sk));
    }
    for (const r of lib?.repo || []) {
      const ref = `repo:${r.project}/${r.name}`;
      if (projectOfCwd === undefined) { const root = repoRootSync(ctx!.cwd); projectOfCwd = root ? remoteIdSync(root) : null; }
      if (projectOfCwd === r.project) { skills.delete(r.name); skipped.push({ name: r.name, reason: 'inside', ref }); continue; }
      const co = projectCheckout(r.project, ctx!.directories);
      if (!co) { skipped.push({ name: r.name, reason: 'no-checkout', ref }); notes.push(`role ${role}: skill ${ref} not added - project ${r.project} has no checkout on this machine`); continue; }
      const dir = join(co, '.claude', 'skills', r.name);
      const hash = skillDirHash(dir);
      if (hash === null) { skipped.push({ name: r.name, reason: 'missing', ref }); notes.push(`role ${role}: skill ${ref} not added - ${dir} has no SKILL.md`); continue; }
      if (!shown(r.name, ref, 'repo', hash)) continue;
      skills.set(r.name, dir);
    }
  }
  if (ctx?.notes) ctx.notes.push(...notes);
  return { skills, notes, skipped };
}

export function readRole(rolesDir: string, name: string): RoleInfo | null {
  if (!NAME_RE.test(name)) return null;
  const path = join(rolesDir, name);
  const pj = readJson(join(path, '.claude-plugin', 'plugin.json'));
  if (!pj) return null;
  let fm: Record<string, string> = {};
  const agentFile = join(path, 'agents', `${name}.md`);
  const hasAgent = existsSync(agentFile);
  if (hasAgent) { try { fm = parseFrontmatter(readFileSync(agentFile, 'utf8')).data; } catch {} }
  const y = readJson(join(path, 'longhall.json')) || {};
  const perms = permsOf(y);
  const persona = personaOf(y), title = titleOf(y);
  return {
    name,
    displayName: pj.displayName ?? null,
    persona, title, label: roleLabel({ name, persona, title }),
    description: fm.description || pj.description || null,
    model: y.model || fm.model || null,
    effort: y.effort || fm.effort || null,
    version: pj.version ?? null,
    path,
    hasRolePrompt: existsSync(join(path, 'ROLE.md')),
    hasAgent,
    skills: skillsOf(path),
    hasHooks: existsSync(join(path, 'hooks', 'hooks.json')),
    worktree: y.worktree === true,
    reportMarker: typeof y.reportMarker === 'string' && y.reportMarker ? y.reportMarker : '## Report',
    defaultPermissionMode: y.permissionMode ?? null,
    autoCompactWindow: acwOf(y.autoCompactWindow),
    source: 'builtin',
    ...(perms.allow.length || perms.deny.length ? { permissions: perms } : {}),
  };
}

const personaOf = (y: any): string | null => (typeof y?.persona === 'string' && PERSONA_RE.test(y.persona) ? y.persona : null);
const titleOf = (y: any): string | null => (typeof y?.title === 'string' && y.title.trim() && y.title.length <= 60 && !/[\n\r\0]/.test(y.title) ? y.title.trim() : null);

/**
 * The UI label of a role with a persona: "Sindri · Builder" (the function never disappears; without a title it is the
 * role id). null for a role without a persona - the UI shows it as before.
 */
export function roleLabel(r: { name: string; persona?: string | null; title?: string | null }): string | null {
  return r.persona ? `${r.persona} · ${r.title || r.name}` : null;
}

function permsOf(y: any): RolePermissions {
  const l = (v: any) => (Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x.trim()).map((x: string) => x.trim()) : []);
  return { allow: l(y?.permissions?.allow), deny: l(y?.permissions?.deny) };
}

/** Armory name of a delivered role (the node's armory manifest records the owner of every Longhall-owned directory). */
function armoryOwner(armoryDir: string, name: string): string | null {
  const m = readJson(join(dirname(armoryDir), 'manifest.json'));
  return m?.dirs?.[`roles/${name}`]?.armory ?? null;
}

/** One layer of a resolved role: a built-in plugin folder or a delivered armory role folder. */
interface Layer { kind: 'builtin' | 'armory'; name: string; path: string; settings: any; builtin?: RoleInfo }

/** The extends chain of a role, base first. Throws on a missing base, a cycle, invalid settings or a too long chain. */
export function chainOf(src: RoleSources, name: string): Layer[] {
  const out: Layer[] = [];
  const seen = new Set<string>();
  let cur: { name: string; armoryFirst: boolean } | null = { name, armoryFirst: true };
  while (cur) {
    const n: string = cur.name, armoryFirst: boolean = cur.armoryFirst;
    const adir = src.armory ? join(src.armory, n) : null;
    const isArmory = armoryFirst && adir && isDir(adir) && (existsSync(join(adir, 'ROLE.md')) || existsSync(join(adir, 'longhall.json')));
    const key = `${isArmory ? 'armory' : 'builtin'}:${n}`;
    if (seen.has(key)) throw new Error(`role ${name}: extends cycle (${[...seen, key].join(' -> ')})`);
    seen.add(key);
    if (isArmory) {
      let y: any = {};
      if (existsSync(join(adir!, 'longhall.json'))) {
        try { y = JSON.parse(readFileSync(join(adir!, 'longhall.json'), 'utf8')); } catch (e: any) { throw new Error(`role ${n}: longhall.json: invalid JSON (${e.message})`); }
        const errs = roleSettingsErrors(y, n);
        if (errs.length) throw new Error(`role ${n}: ${errs.join('; ')}`);
      }
      out.unshift({ kind: 'armory', name: n, path: adir!, settings: y });
      // extends: the same name = the built-in role of that name (an armory role extending the shipped one)
      cur = y.extends ? { name: y.extends, armoryFirst: y.extends !== n } : null;
    } else {
      const b = readRole(src.builtin, n);
      if (!b) throw new Error(out.length ? `role ${out[0].name}: base role ${n} not found (built-in roles: ${src.builtin}${src.armory ? `, armory roles: ${src.armory}` : ''})` : `unknown role ${n}`);
      const y = readJson(join(b.path, 'longhall.json')) || {};
      const errs = roleSettingsErrors(y, n).filter(x => !x.startsWith('unknown key'));
      if (errs.length) throw new Error(`role ${n}: ${errs.join('; ')}`);
      out.unshift({ kind: 'builtin', name: n, path: b.path, settings: y, builtin: b });
      cur = null; // a built-in role never extends
    }
    if (out.length > MAX_ROLE_CHAIN) throw new Error(`role ${name}: extends chain longer than ${MAX_ROLE_CHAIN}`);
  }
  return out;
}

const textOf = (p: string) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

/** 0.23.4: longhall.json "replacePrompt" (agent feature role-replace-prompt). */
export const ROLE_REPLACE_PROMPT_FEATURE = 'role-replace-prompt';
/**
 * 0.23.4: the first layer whose ROLE.md text goes into the session's role text: the last armory layer with
 * "replacePrompt": true (the texts of the layers before it, the built-in base included, are left out), else 0. Skills,
 * agents, hooks and settings of every layer still apply; the local overlay is still appended last.
 */
export function promptStart(chain: { kind: 'builtin' | 'armory'; settings: any }[]): number {
  let start = 0;
  chain.forEach((l, i) => { if (l.kind === 'armory' && l.settings?.replacePrompt === true) start = i; });
  return start;
}

/** Resolved metadata of a role (built-in or armory, extends applied). Throws when the role cannot be started. */
export function resolveRole(s: string | RoleSources, name: string): RoleInfo {
  if (!NAME_RE.test(name)) throw new Error('invalid role name');
  const src = srcOf(s);
  const chain = chainOf(src, name);
  const top = chain[chain.length - 1];
  if (chain.length === 1 && top.kind === 'builtin') return top.builtin!;
  const base = chain.find(l => l.kind === 'builtin')?.builtin ?? null;
  // a later layer's setting wins; a built-in layer contributes its resolved metadata (frontmatter, plugin.json)
  const valueOf = (l: Layer, k: string) => (l.kind === 'builtin' && ['description', 'displayName', 'persona', 'title', 'model', 'effort'].includes(k) ? (l.builtin as any)[k] : l.settings[k]);
  const pick = (k: string) => { let v: any = null; for (const l of chain) { const x = valueOf(l, k); if (x !== undefined && x !== null && x !== '') v = x; } return v; };
  const skills = new Set<string>();
  for (const l of chain) for (const sk of skillsOf(l.path)) skills.add(sk);
  const allow = new Set<string>(), deny = new Set<string>();
  for (const l of chain) { const p = permsOf(l.settings); p.allow.forEach(x => allow.add(x)); p.deny.forEach(x => deny.add(x)); }
  const start = promptStart(chain);
  const prompt = chain.some((l, i) => i >= start && (l.kind === 'builtin' ? l.builtin!.hasRolePrompt : !!(textOf(join(l.path, 'ROLE.md')) || '').trim()));
  const persona = pick('persona'), title = pick('title');
  return {
    name,
    displayName: pick('displayName'),
    persona, title, label: roleLabel({ name, persona, title }),
    description: pick('description'),
    model: pick('model'),
    effort: pick('effort'),
    version: null,
    path: top.path,
    hasRolePrompt: prompt,
    hasAgent: !!base?.hasAgent,
    skills: [...skills].sort(),
    hasHooks: !!base?.hasHooks,
    worktree: pick('worktree') === true,
    reportMarker: pick('reportMarker') || '## Report',
    defaultPermissionMode: pick('permissionMode'),
    autoCompactWindow: acwOf(pick('autoCompactWindow')),
    source: top.kind,
    armory: top.kind === 'armory' && src.armory ? armoryOwner(src.armory, name) : null,
    extends: top.settings.extends ?? null,
    chain: chain.map(l => `${l.kind}:${l.name}`),
    ...(allow.size || deny.size ? { permissions: { allow: [...allow], deny: [...deny] } } : {}),
  };
}

/** Back-compat name: a built-in role, or a resolved one when sources are given; null when it cannot be started. */
export function findRole(s: string | RoleSources, name: string): RoleInfo | null {
  try { return resolveRole(s, name); } catch { return null; }
}

/** All roles of the node: built-in ones and armory ones (an armory role shadows the built-in role of the same name). */
export function listRoles(s: string | RoleSources): RoleInfo[] {
  const src = srcOf(s);
  const names = new Set<string>();
  const dirs = (d: string | null | undefined) => { if (!d) return []; try { return readdirSync(d).filter(n => !n.startsWith('.') && !n.startsWith('._') && NAME_RE.test(n) && isDir(join(d, n))); } catch { return []; } };
  for (const n of dirs(src.builtin)) if (readRole(src.builtin, n)) names.add(n);
  for (const n of dirs(src.armory)) names.add(n);
  const out: RoleInfo[] = [];
  for (const n of [...names].sort()) {
    try { out.push(resolveRole(src, n)); }
    catch (e: any) {
      const p = src.armory ? join(src.armory, n) : join(src.builtin, n);
      out.push({ name: n, displayName: null, persona: null, title: null, label: null, description: null, model: null, effort: null, version: null, path: p, hasRolePrompt: false, hasAgent: false, skills: [], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: null, source: src.armory && isDir(join(src.armory, n)) ? 'armory' : 'builtin', error: String(e?.message || e) });
    }
  }
  return out;
}

// ---------- launch ----------

interface PFile { path: string; data: Buffer; mode?: number }
function filesUnder(dir: string, base = dir, out: PFile[] = []): PFile[] {
  let names: string[] = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const n of names) {
    if (n === '.DS_Store' || n.startsWith('._') || n === 'node_modules' || n === '.git') continue;
    const p = join(dir, n);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) filesUnder(p, base, out);
    else if (st.isFile()) out.push({ path: p.slice(base.length + 1), data: readFileSync(p), mode: st.mode & 0o777 });
  }
  return out;
}

/** Writes a content-addressed directory once (temp dir + rename): concurrent launches never see a half-written plugin. */
function writeSnapshotDir(dir: string, files: PFile[]) {
  if (existsSync(dir)) return;
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  const tmp = `${dir}.tmp-${randomUUID()}`;
  try {
    for (const f of files) {
      const p = join(tmp, f.path);
      mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
      writeFileSync(p, f.data, { mode: 0o600 });
      // keep only the owner's bits (e.g. an executable hook script stays executable, nothing becomes group-readable)
      if (f.mode !== undefined) chmodSync(p, (f.mode & 0o700) | 0o600);
    }
    try { renameSync(tmp, dir); } catch (e: any) { if (!existsSync(dir)) throw e; }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

function prune(dir: string, keep: string) {
  try { const now = Date.now(); for (const n of readdirSync(dir)) { const p = join(dir, n); if (p !== keep && now - statSync(p).mtimeMs > 30 * 864e5) rmSync(p, { recursive: true, force: true }); } } catch {}
}

/**
 * Composes the plugin of a role with an armory layer (0.16.29): the built-in base's files (agents, hooks, skills,
 * other files), the skills of every layer (a skill of a later layer replaces the base's skill of the same name), a
 * generated plugin.json named after the role, ROLE.md = the texts of the chain (base first) + the local overlay, and
 * for agent mode the base agent as agents/<role>.md plus ROLE.append.md (texts after the base's own prompt).
 */
function composePlugin(name: string, chain: Layer[], privateText: string, pluginsDir: string, ctx: RoleSkillContext | null = null): { dir: string; hasAgent: boolean; appendText: boolean } {
  const files = new Map<string, PFile>();
  const base = chain.find(l => l.kind === 'builtin');
  if (base) for (const f of filesUnder(base.path)) {
    if (f.path === '.claude-plugin/plugin.json' || f.path === 'ROLE.md' || f.path === 'longhall.json') continue;
    if (f.path.startsWith('agents/')) {
      if (f.path !== `agents/${base.name}.md`) files.set(f.path, f); // other agents of the base keep their names
      continue;
    }
    files.set(f.path, f);
  }
  let hasAgent = false;
  if (base && existsSync(join(base.path, 'agents', `${base.name}.md`))) {
    // the base's main-thread agent under the role's name (registered as <role>:<role>)
    const t = readFileSync(join(base.path, 'agents', `${base.name}.md`), 'utf8').replace(/^(---\r?\n[\s\S]*?^name:\s*)[^\r\n]*/m, `$1${name}`);
    files.set(`agents/${name}.md`, { path: `agents/${name}.md`, data: Buffer.from(t) });
    hasAgent = true;
  }
  const texts: string[] = [];
  const armoryTexts: string[] = [];
  const start = promptStart(chain);
  for (const [i, l] of chain.entries()) {
    if (l.kind === 'armory') {
      // a later layer's skill replaces the earlier skill of the same name as a whole (no mixing of files)
      const own = filesUnder(join(l.path, 'skills'));
      const names = new Set(own.map(f => f.path.split('/')[0]));
      for (const k of [...files.keys()]) if (k.startsWith('skills/') && names.has(k.split('/')[1])) files.delete(k);
      for (const f of own) files.set(`skills/${f.path}`, { ...f, path: `skills/${f.path}` });
    }
    if (i < start) continue; // 0.23.4: replacePrompt in a later layer leaves this text out
    const t = (textOf(join(l.path, 'ROLE.md')) || '').trim();
    if (!t) continue;
    texts.push(t);
    if (l.kind === 'armory') armoryTexts.push(t);
  }
  if (ctx) {
    // 0.23.0: the role's skills for this session (library copies the session sees already are left out, repo references added)
    const set = roleSkillSet(chain, ctx);
    for (const k of [...files.keys()]) if (k.startsWith('skills/')) files.delete(k);
    for (const [sk, dir] of set.skills) for (const f of filesUnder(dir)) files.set(`skills/${sk}/${f.path}`, { ...f, path: `skills/${sk}/${f.path}` });
  }
  const priv = privateText.trim() ? `# Local role preferences (${name})\n\n${privateText}` : '';
  const rolePrompt = [...texts, ...(priv ? [priv] : [])].join('\n\n') + '\n';
  const appendPrompt = [...armoryTexts, ...(priv ? [priv] : [])].join('\n\n');
  files.set('ROLE.md', { path: 'ROLE.md', data: Buffer.from(rolePrompt) });
  if (appendPrompt.trim()) files.set('ROLE.append.md', { path: 'ROLE.append.md', data: Buffer.from(appendPrompt + '\n') });
  const list = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  const hash = createHash('sha256');
  for (const f of list) hash.update(f.path).update('\0').update(createHash('sha256').update(f.data).digest('hex')).update('\n');
  const h = hash.digest('hex');
  const desc = chain.map(l => `${l.kind}:${l.name}`).join(' + ');
  list.push({ path: '.claude-plugin/plugin.json', data: Buffer.from(JSON.stringify({ name, version: h.slice(0, 12), description: `Longhall role ${name} (${desc})` }, null, 2) + '\n') });
  const dir = join(pluginsDir, `${name}-${h.slice(0, 16)}`);
  writeSnapshotDir(dir, list);
  prune(pluginsDir, dir);
  return { dir, hasAgent, appendText: !!appendPrompt.trim() };
}

export interface LocalRoleDirs { overlays: string; prompts: string; plugins?: string }
const defaultLocal = (): LocalRoleDirs => ({ overlays: join(configDir(), 'roles'), prompts: join(stateDir(), 'role-prompts'), plugins: join(stateDir(), 'role-plugins') });

/**
 * claude flags for a role. Modes (chosen in an A/B test - roles/README.md):
 * - append (default): --plugin-dir <role> (skills, hooks) + --append-system-prompt-file <role>/ROLE.md;
 *   the default Claude Code system prompt stays, the role text is appended.
 * - agent: --plugin-dir <role> --agent <role>:<role> (the plugin agent REPLACES the whole default system prompt).
 * No ROLE.md in append mode -> agent mode. A role with an armory layer (0.16.29) is composed into a content-addressed
 * plugin under <stateDir>/role-plugins/; a role with no agent to run falls back to append mode.
 */
export function roleArgs(role: string, s: string | RoleSources, mode: RoleMode, hasRolePrompt = true, local: LocalRoleDirs = defaultLocal(), skillCtx: RoleSkillContext | null = null): string[] {
  if (!NAME_RE.test(role)) throw new Error('invalid role name');
  const src = srcOf(s);
  const overlay = join(local.overlays, `${role}.local.md`);
  let privateText: string;
  try { privateText = readFileSync(overlay, 'utf8'); }
  catch (e: any) { if (e.code !== 'ENOENT') throw e; privateText = ''; }
  const chain = src.armory ? chainOf(src, role) : null;
  if (chain && (chain.length > 1 || chain[0].kind === 'armory')) {
    const c = composePlugin(role, chain, privateText, local.plugins || join(dirname(local.prompts), 'role-plugins'), skillCtx);
    const hasText = !!readFileSync(join(c.dir, 'ROLE.md'), 'utf8').trim();
    if (mode === 'agent' && c.hasAgent) return ['--plugin-dir', c.dir, '--agent', `${role}:${role}`, ...(c.appendText ? ['--append-system-prompt-file', join(c.dir, 'ROLE.append.md')] : [])];
    if (!hasText && c.hasAgent) return ['--plugin-dir', c.dir, '--agent', `${role}:${role}`];
    return ['--plugin-dir', c.dir, '--append-system-prompt-file', join(c.dir, 'ROLE.md')];
  }
  const dir = join(src.builtin, role);
  const append = mode === 'append' && hasRolePrompt;
  if (!privateText.trim()) return append
    ? ['--plugin-dir', dir, '--append-system-prompt-file', join(dir, 'ROLE.md')]
    : ['--plugin-dir', dir, '--agent', `${role}:${role}`];
  // Immutable content-addressed prompt: concurrent launches cannot replace each other's snapshot.
  // Private overlays never enter the role plugin or the installer archive.
  const text = (append ? readFileSync(join(dir, 'ROLE.md'), 'utf8') + '\n\n' : '')
    + `# Local role preferences (${role})\n\n` + privateText;
  const hash = createHash('sha256').update(text).digest('hex');
  mkdirSync(local.prompts, { recursive: true, mode: 0o700 });
  const prompt = join(local.prompts, `${role}-${hash}.md`);
  try { writeFileSync(prompt, text, { flag: 'wx', mode: 0o600 }); }
  catch (e: any) { if (e.code !== 'EEXIST') throw e; }
  return ['--plugin-dir', dir, ...(append ? [] : ['--agent', `${role}:${role}`]), '--append-system-prompt-file', prompt];
}

/** Permission rules of a role for its sessions (union along the extends chain); null for none or an unknown role. */
export function rolePermissions(s: string | RoleSources, role: string): RolePermissions | null {
  const r = findRole(s, role);
  return r?.permissions && (r.permissions.allow.length || r.permissions.deny.length) ? r.permissions : null;
}

/** 0.18.17: the role's autoCompactWindow for Claude Code, null when it has none or cannot be resolved. */
export function roleAutoCompactWindow(s: string | RoleSources, role: string): number | null {
  try { return findRole(s, role)?.autoCompactWindow ?? null; } catch { return null; }
}

/** Skill text inlined into Codex role instructions up to this size (all skills together); longer ones are listed by path. */
export const CODEX_ROLE_SKILLS_INLINE = 24 * 1024;

/**
 * 0.18.29: a role's PreToolUse hooks (hooks/hooks.json of each layer) for tools without Claude Code's plugin system.
 * A role with any other hook event is refused: its enforcement could not be applied, and it is never silently weakened.
 */
export function rolePreToolHooks(s: string | RoleSources, role: string): { matcher: string; command: string; root: string; timeoutSec: number }[] {
  const out: { matcher: string; command: string; root: string; timeoutSec: number }[] = [];
  for (const l of chainOf(srcOf(s), role)) {
    const f = join(l.path, 'hooks', 'hooks.json');
    if (!existsSync(f)) continue;
    let hooks: any;
    try { hooks = JSON.parse(readFileSync(f, 'utf8'))?.hooks || {}; } catch (e: any) { throw new Error(`role ${role}: hooks.json: ${e.message}`); }
    const other = Object.keys(hooks).filter(k => k !== 'PreToolUse');
    if (other.length) throw new Error(`role ${role} uses hook events Antigravity sessions cannot run (${other.join(', ')}) - start it as a Claude Code session`);
    for (const g of Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : []) for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
      if (typeof h?.command === 'string') out.push({ matcher: typeof g.matcher === 'string' ? g.matcher : '.*', command: h.command, root: l.path, timeoutSec: Number(h.timeout) > 0 ? Math.min(Number(h.timeout), 60) : 15 });
    }
  }
  return out;
}

/**
 * 0.18.6: the role as Codex thread instructions (Codex has no plugins, appended system prompt or role hooks): the role
 * text of the chain (base first; a role without ROLE.md uses the body of its agents/<role>.md), the local overlay
 * (<configDir>/roles/<role>.local.md) and the role's skills as procedures (SKILL.md inlined, or listed by path when
 * they are long). Sent as `developerInstructions` of thread/start and thread/resume, or as a message to a thread that
 * got the role after it started. Throws when the role cannot run as Codex instructions: unknown or broken role, or a
 * role that relies on enforcement Codex cannot apply (hooks, permission rules) - such a role is refused, never
 * silently weakened.
 */
export function codexRoleInstructions(s: string | RoleSources, role: string, local: Pick<LocalRoleDirs, 'overlays'> = defaultLocal(), tool: 'Codex' | 'Antigravity' = 'Codex', skillCtx: RoleSkillContext | null = null): string {
  if (!NAME_RE.test(role)) throw new Error('invalid role name');
  const src = srcOf(s);
  const info = resolveRole(src, role);
  const agy = tool === 'Antigravity';
  // 0.18.29: Antigravity runs a role's PreToolUse hooks through Longhall's plugin; other hook events are refused there
  if (agy) rolePreToolHooks(src, role);
  else if (info.hasHooks) throw new Error(`role ${role} enforces its rules with hooks, which Codex threads do not run - start it as a Claude Code session`);
  if (info.permissions) throw new Error(`role ${role} sets permission rules, which ${tool} ${agy ? 'sessions' : 'threads'} do not apply - start it as a Claude Code session`);
  const chain = chainOf(src, role);
  const texts: string[] = [];
  const start = promptStart(chain);
  for (const [i, l] of chain.entries()) { if (i < start) continue; const t = (textOf(join(l.path, 'ROLE.md')) || '').trim(); if (t) texts.push(t); }
  if (!texts.length && start === 0) {
    const base = chain.find(l => l.kind === 'builtin');
    const agent = base ? textOf(join(base.path, 'agents', `${base.name}.md`)) : null;
    const body = agent ? parseFrontmatter(agent).body.trim() : '';
    if (body) texts.push(body);
  }
  if (!texts.length && start === 0) throw new Error(`role ${role} has no role text (ROLE.md or agents/${role}.md)`);
  let privateText = '';
  try { privateText = readFileSync(join(local.overlays, `${role}.local.md`), 'utf8'); }
  catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  // skills: a later layer's skill replaces the earlier one of the same name (as in composePlugin)
  // 0.23.0: with a context, the same "only once" filtering as the Claude Code plugin (roleSkillSet)
  const skills = skillCtx ? roleSkillSet(chain, skillCtx).skills : new Map<string, string>();
  if (!skillCtx) for (const l of chain) for (const sk of skillsOf(l.path)) skills.set(sk, join(l.path, 'skills', sk));
  const label = info.persona ? `${info.persona} (${info.title || role})` : role;
  const parts = [
    agy ? `# Longhall role: ${role}\n\nLonghall started this Antigravity session with the role \`${role}\` (${label}). The role text below was written for Claude Code sessions; follow it here too. Where it asks for an AskUserQuestion form, use your ask_question tool: Longhall shows it as a form in its panel, so put the recommended option first and make each option say what it does. The team tool is on the MCP server longhall_team. Follow a role skill such as \`${role}:<skill>\` by its procedure in the "Role skills" section. The role's rules apply in full; nothing here widens what the role or the project allows.`
    : `# Longhall role: ${role}\n\nLonghall started this Codex thread with the role \`${role}\` (${label}). The role text below was written for Claude Code sessions; follow it here too. Where it names a Claude Code tool you do not have (an AskUserQuestion form, the Skill tool, plugin skills such as \`${role}:<skill>\`), use the closest equivalent: use the request_user_input tool for an interactive question form (the options with their effect, your recommendation first) and follow a role skill by its procedure in the "Role skills" section. The role's rules apply in full; nothing here widens what the role or the project allows.`,
    ...texts,
    ...(privateText.trim() ? [`# Local role preferences (${role})\n\n${privateText.trim()}`] : []),
  ];
  if (skills.size) {
    const bodies = [...skills].map(([name, dir]) => {
      const t = textOf(join(dir, 'SKILL.md')) || '';
      const fm = parseFrontmatter(t);
      return { name, dir, description: fm.data.description || '', body: fm.body.trim() };
    });
    const inline = bodies.reduce((n, b) => n + b.body.length, 0) <= CODEX_ROLE_SKILLS_INLINE;
    skillCtx?.onDelivery?.(inline ? 'inline' : 'file');
    parts.push(`# Role skills\n\nProcedures of the role (in Claude Code: \`${role}:<skill>\`). ${inline ? 'Follow the matching one when its description applies.' : 'Read the SKILL.md of the matching one before you follow it.'}\n\n` +
      bodies.map(b => inline
        ? `## Skill ${role}:${b.name}\n\n${b.description ? `When: ${b.description}\n\n` : ''}${b.body}${existsSync(join(b.dir, 'SKILL.md')) && readdirSync(b.dir).some(f => f !== 'SKILL.md' && !f.startsWith('.')) ? `\n\n(Further files of this skill: ${b.dir})` : ''}`
        : `- ${role}:${b.name} - ${b.description || '(no description)'} - ${join(b.dir, 'SKILL.md')}`).join(inline ? '\n\n' : '\n'));
  }
  return parts.join('\n\n') + '\n';
}

// ---------- built-in roles for the library, role overlays (0.23.4, contract C2 sections 1 and 3) ----------

/** Feature: roles.list {builtin: true}, roles.readFile, roles.skillFiles. */
export const ROLES_READ_FEATURE = 'roles-read';
/** Feature: roles.overlay.read / roles.overlay.write. */
export const ROLE_OVERLAY_FEATURE = 'role-overlay-rw';
/** Text of a file is returned up to this size (larger or binary: text null). */
export const ROLE_TEXT_MAX = 256 * 1024;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const isText = (b: Buffer) => !b.includes(0) && Buffer.from(b.toString('utf8'), 'utf8').equals(b);
const dirHashOf = (files: PFile[]) => sha(files.map(f => `${f.path}\0${sha(f.data)}`).sort().join('\n'));

export interface BundledRoleFacts {
  name: string; title: string | null; description: string | null; settings: Record<string, any>;
  /** content hash of the whole bundled role folder (same rule as skill hashes: path + sha256 of every file) */
  hash: string;
  files: { path: string; size: number }[];
  skills: { name: string; description: string | null; files: number; hash: string }[];
  /** the machine's local addition <role>.local.md, null when there is none */
  overlay: { bytes: number; hash: string } | null;
}

/** The roles bundled with Longhall on this machine, with their content (roles.list {builtin: true}). */
export function bundledRoleFacts(rolesDir: string, overlaysDir: string): BundledRoleFacts[] {
  let names: string[] = [];
  try { names = readdirSync(rolesDir).filter(n => NAME_RE.test(n) && isDir(join(rolesDir, n))).sort(); } catch { return []; }
  const out: BundledRoleFacts[] = [];
  for (const n of names) {
    const r = readRole(rolesDir, n);
    if (!r) continue;
    const files = filesUnder(r.path);
    const settings = readJson(join(r.path, 'longhall.json'));
    const skills = skillsOf(r.path).map(sk => {
      const fs = files.filter(f => f.path.startsWith(`skills/${sk}/`)).map(f => ({ ...f, path: f.path.slice(`skills/${sk}/`.length) }));
      const fm = parseFrontmatter((fs.find(f => f.path === 'SKILL.md')?.data || Buffer.from('')).toString('utf8')).data;
      return { name: sk, description: fm.description || null, files: fs.length, hash: dirHashOf(fs) };
    });
    const ov = readRoleOverlay(overlaysDir, n);
    out.push({
      name: n, title: r.title ?? r.displayName ?? null, description: r.description,
      settings: settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {},
      hash: dirHashOf(files), files: files.map(f => ({ path: f.path, size: f.data.length })), skills,
      overlay: ov.exists ? { bytes: ov.bytes, hash: ov.hash! } : null,
    });
  }
  return out;
}

/** A path inside a bundled role that may be read: ROLE.md, longhall.json, agents/<file>, skills/<skill>/<file...>. */
export function bundledRolePathError(path: unknown): string | null {
  const bad = 'path: ROLE.md, longhall.json, agents/<file> or a file under skills/<skill>/';
  if (typeof path !== 'string' || !path || path.length > 500 || path.includes('\\') || path.includes('\0') || path.startsWith('/')) return bad;
  const s = path.split('/');
  if (s.some(x => !x || x === '.' || x === '..' || x.startsWith('._'))) return bad;
  if (path === 'ROLE.md' || path === 'longhall.json') return null;
  if (s[0] === 'agents' && s.length === 2) return null;
  if (s[0] === 'skills' && s.length >= 3 && NAME_RE.test(s[1])) return null;
  return bad;
}

/** roles.readFile {role, path}: one file of a bundled role (text null for a binary file or one over 256 KB). */
export function readBundledRoleFile(rolesDir: string, role: unknown, path: unknown) {
  if (typeof role !== 'string' || !NAME_RE.test(role)) throw new Error('role: a role name (letters, digits, - and _)');
  const pe = bundledRolePathError(path);
  if (pe) throw new Error(pe);
  const r = readRole(rolesDir, role);
  if (!r) throw Object.assign(new Error(`no built-in role ${role} on this machine`), { notFound: true });
  const abs = join(r.path, path as string);
  let real: string, root: string;
  try { real = realpathSync(abs); root = realpathSync(r.path); } catch { throw Object.assign(new Error(`role ${role} has no file ${path}`), { notFound: true }); }
  if (!real.startsWith(root + '/') || !statSync(real).isFile()) throw Object.assign(new Error(`role ${role} has no file ${path}`), { notFound: true });
  const data = readFileSync(real);
  return { role, path: path as string, text: data.length <= ROLE_TEXT_MAX && isText(data) ? data.toString('utf8') : null, size: data.length, hash: sha(data) };
}

/** roles.skillFiles {role, skill}: every file of one skill of a bundled role (for a copy into an armory layer). */
export function bundledSkillFiles(rolesDir: string, role: unknown, skill: unknown) {
  if (typeof role !== 'string' || !NAME_RE.test(role)) throw new Error('role: a role name (letters, digits, - and _)');
  if (typeof skill !== 'string' || !SKILL_NAME_RE.test(skill) || skill.includes('..')) throw new Error('skill: a skill name');
  const r = readRole(rolesDir, role);
  if (!r) throw Object.assign(new Error(`no built-in role ${role} on this machine`), { notFound: true });
  const dir = join(r.path, 'skills', skill);
  if (!existsSync(join(dir, 'SKILL.md'))) throw Object.assign(new Error(`built-in role ${role} has no skill ${skill}`), { notFound: true });
  const files = filesUnder(dir).map(f => isText(f.data)
    ? { path: f.path, encoding: 'utf8' as const, content: f.data.toString('utf8'), size: f.data.length, ...((f.mode ?? 0) & 0o100 ? { mode: 0o755 } : {}) }
    : { path: f.path, encoding: 'base64' as const, content: f.data.toString('base64'), size: f.data.length, ...((f.mode ?? 0) & 0o100 ? { mode: 0o755 } : {}) });
  return { role, skill, files, hash: dirHashOf(filesUnder(dir)) };
}

const overlayPath = (overlaysDir: string, role: unknown) => {
  if (typeof role !== 'string' || !NAME_RE.test(role)) throw new Error('role: a role name (letters, digits, - and _)');
  return join(overlaysDir, `${role}.local.md`);
};

/** roles.overlay.read {role}: the machine's local addition to a role (<configDir>/roles/<role>.local.md). */
export function readRoleOverlay(overlaysDir: string, role: unknown): { role: string; exists: boolean; text: string | null; hash: string | null; bytes: number } {
  const p = overlayPath(overlaysDir, role);
  let data: Buffer;
  try { data = readFileSync(p); } catch { return { role: role as string, exists: false, text: null, hash: null, bytes: 0 }; }
  return { role: role as string, exists: true, text: data.toString('utf8'), hash: sha(data), bytes: data.length };
}

/**
 * roles.overlay.write {role, content, expectHash}: writes the local addition (empty content removes the file). The
 * previous file is copied into <backupsDir>/<time>/roles/ first. expectHash: the hash read (null = no file expected);
 * another value answers {stale: true, current} and nothing is written.
 */
export function writeRoleOverlay(overlaysDir: string, backupsDir: string, role: unknown, content: unknown, expectHash: unknown) {
  const p = overlayPath(overlaysDir, role);
  if (typeof content !== 'string') throw new Error('content: the text (an empty text removes the file)');
  if (Buffer.byteLength(content) > ROLE_TEXT_MAX) throw new Error(`content: at most ${ROLE_TEXT_MAX} bytes`);
  if (content.includes('\0')) throw new Error('content: text without NUL characters');
  if (expectHash !== null && expectHash !== undefined && typeof expectHash !== 'string') throw new Error('expectHash: the hash read, or null when there was no file');
  const cur = readRoleOverlay(overlaysDir, role);
  if ((expectHash ?? null) !== cur.hash) return { ok: false, stale: true, current: cur };
  let backup: string | null = null;
  if (cur.exists) {
    const dir = join(backupsDir, new Date().toISOString().replace(/[:.]/g, '-'), 'roles');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    backup = join(dir, `${role}.local.md`);
    writeFileSync(backup, readFileSync(p), { mode: 0o600 });
  }
  if (!content.length) {
    if (cur.exists) rmSync(p, { force: true });
    return { ok: true, role: role as string, exists: false, hash: null, bytes: 0, backup };
  }
  mkdirSync(overlaysDir, { recursive: true, mode: 0o700 });
  const tmp = `${p}.tmp-${randomUUID()}`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, p);
  return { ok: true, role: role as string, exists: true, hash: sha(Buffer.from(content)), bytes: Buffer.byteLength(content), backup };
}
