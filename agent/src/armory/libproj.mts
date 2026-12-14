// Library skills in project checkouts, mode "link" (0.24.0 plan, slice B3). The hub sends DesiredNode.libraryProjects:
// per project its checkout on this machine and the library skills bound to it. In the checkout and in every git
// worktree of it, Claude Code gets `.claude/skills/<name>` as an absolute symbolic link to Longhall's own copy
// (<stateDir>/armory/library/<section>/<name>/), Codex and Antigravity share one real copy in `.agents/skills/<name>`.
// None of it may show in `git status`: the paths go into one managed block of the repository's shared
// `.git/info/exclude` before anything is written.
//
// Refusal by default: nothing is written where the path is tracked by git, where something exists that the ownership
// file (<stateDir>/armory/projects-library.json, separate from manifest.json so an older agent never drops it) does not
// list, through a skills folder (or its parent) that is a symbolic link, outside a git checkout, or when the exclude
// block cannot be written. Each refusal is a per-place item of the plan, never an exception. A place Longhall owns that
// changed on disk is drift: left as it is unless the deploy says overwriteDrift. Removal takes only owned, unchanged
// entries, with a backup of every real directory and of the exclude file in the deploy's backups/<time>/projects/.
// 0.27.0: library agents (DesiredLibraryProject.agents) are real files <dir>/<file> per tool (.claude/agents/<n>.md,
// .codex/agents/<n>.toml, .agents/agents/<n>.md), rendered by the hub; recorded with kind "agent" and the sha256 of
// what was written (contentHash), with the same guards, exclude lines, drift and removal rules as the skill copies.
import { accessSync, constants, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homeShort, nowIso, expandHomeWith, sha256 } from './util.mjs';
import { readDirFiles, writeDirFiles, atomicWrite, readText } from './fsops.mjs';
import { filesHash, DesiredLibraryProject, DesiredLibrarySkill, DesiredLibraryAgent, ProjectSkillDir, PROJECT_DIR_CLAUDE, PROJECT_DIR_AGENTS, TreeFile, LOADED_ONCE_NOTE, AGENT_LOADED_ONCE_NOTE } from './model.mjs';
import { agentFileName, projectAgentDir, type ProjectAgentDir } from './agentfmt.mjs';
import { isToolId } from './toolmeta.mjs';
import { remoteIdSync } from '../repos.mjs';
import type { NodeCtx } from './inventory.mjs';
import type { Change, Tool } from './node.mjs';

export const OWNERSHIP_FILE = 'projects-library.json';
export const LIBRARY_DIR = 'library';
export const EXCLUDE_BEGIN = '# longhall library begin';
export const EXCLUDE_END = '# longhall library end';
export const PLACE_KIND = 'library-project';

/** The short reasons of a place's state (the preview's `reason`); details go to `notes`. */
export const REASONS = {
  tracked: 'tracked in git',
  foreign: 'exists and is not managed by Longhall',
  folderLink: 'the skills folder is a link',
  notFolder: 'the skills folder is not a folder',
  notGit: 'not a git repository',
  exclude: 'the exclude block cannot be written',
  ownership: 'the ownership file cannot be read',
  driftLink: 'the link points elsewhere',
  driftCopy: 'changed in the checkout after Longhall wrote it',
  driftGone: 'removed from the checkout after Longhall wrote it',
  notEnrolled: 'the machine is not enrolled for this tool',
  unchanged: 'linked and up to date',
  write: 'written by Longhall',
  refresh: 'the library skill changed',
  refreshAgent: 'the library agent changed',
  unbound: 'no binding delivers it here any more',
  alreadyGone: 'already gone from the checkout',
  rootGone: 'the checkout or worktree is gone',
  keep: 'the checkout of this project is not known to the hub now - left as it is',
} as const;

/** A place held back as loaded once where the checkout has an entry Longhall does not own (a folder, link or file). */
export const heldForeignNote = (what: 'folder' | 'link' | 'file') => `a ${what} with this name already exists in the checkout and is not managed by Longhall: sessions there see this skill twice`;
/** 0.27.0: the same for an agent file. */
export const heldForeignAgentNote = (what: 'folder' | 'link' | 'file') => `a ${what} with this name already exists in the checkout and is not managed by Longhall: sessions there see this agent twice`;

export type PlaceState = 'create' | 'update' | 'remove' | 'none' | 'conflict' | 'drift' | 'skipped';
/**
 * One entry Longhall wrote into a checkout. Skills: kind link (.claude/skills/<n>) or copy (.agents/skills/<n>), keyed
 * by `<dir>/<name>`. 0.27.0 agents: kind "agent", keyed by `<dir>/<file>` (.claude/agents/<n>.md, .codex/agents/<n>.toml,
 * .agents/agents/<n>.md), `hash` = the library hash, `contentHash` = sha256 of the file Longhall wrote, `tool`.
 */
export interface OwnedEntry { hash: string; section: string; kind: 'link' | 'copy' | 'agent'; at: string; contentHash?: string; tool?: string }
export type Ownership = Record<string, Record<string, OwnedEntry>>;

export const ownershipPath = (ctx: NodeCtx) => join(ctx.stateDir, 'armory', OWNERSHIP_FILE);
export const libraryCopyDir = (ctx: NodeCtx, section: string, name: string) => join(ctx.stateDir, 'armory', LIBRARY_DIR, section, name);

/** The ownership file: null when it exists and cannot be parsed (then nothing in any checkout is touched). */
export function readOwnership(ctx: NodeCtx): Ownership | null {
  const t = readText(ownershipPath(ctx));
  if (t === null) return {};
  try {
    const j = JSON.parse(t);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    const out: Ownership = {};
    for (const [root, es] of Object.entries<any>(j)) {
      if (!es || typeof es !== 'object') continue;
      out[root] = {};
      for (const [rel, e] of Object.entries<any>(es)) {
        if (e && (e.kind === 'link' || e.kind === 'copy') && typeof e.hash === 'string') out[root][rel] = { hash: e.hash, section: String(e.section || ''), kind: e.kind, at: String(e.at || '') };
        else if (e && e.kind === 'agent' && typeof e.hash === 'string' && typeof e.contentHash === 'string' && isToolId(e.tool) && agentRel(rel, e.tool)) out[root][rel] = { hash: e.hash, section: String(e.section || ''), kind: 'agent', at: String(e.at || ''), contentHash: e.contentHash, tool: e.tool };
      }
    }
    return out;
  } catch { return null; }
}

/** 0.27.0: an agent entry's key `<dir>/<file>` for its tool: the agent name, null when it is not one. */
export function agentRel(rel: string, tool: string): string | null {
  if (!isToolId(tool)) return null;
  const dir = projectAgentDir(tool);
  if (!rel.startsWith(dir + '/')) return null;
  const file = rel.slice(dir.length + 1);
  const ext = agentFileName(tool, '');
  if (!file.endsWith(ext)) return null;
  const name = file.slice(0, -ext.length);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && agentFileName(tool, name) === file ? name : null;
}

function writeOwnership(ctx: NodeCtx, o: Ownership) {
  const clean: Ownership = {};
  for (const root of Object.keys(o).sort()) if (Object.keys(o[root]).length) clean[root] = Object.fromEntries(Object.keys(o[root]).sort().map(k => [k, o[root][k]]));
  mkdirSync(dirname(ownershipPath(ctx)), { recursive: true, mode: 0o700 });
  atomicWrite(ownershipPath(ctx), JSON.stringify(clean, null, 2) + '\n', 0o600);
}

// ---------- git (synchronous: plan is synchronous) ----------

function gitSync(cwd: string, args: string[]): { code: number; stdout: string } {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  delete (env as any).GIT_DIR; delete (env as any).GIT_WORK_TREE; delete (env as any).GIT_INDEX_FILE;
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 20000, env, maxBuffer: 16 << 20 });
  return { code: r.status ?? 1, stdout: r.stdout || '' };
}

const real = (p: string): string | null => { try { return realpathSync(p); } catch { return null; } };

/** Top of the checkout and the shared git dir (absolute, real paths); null when `dir` is not in a git work tree. */
function gitInfo(dir: string): { top: string; common: string } | null {
  const r = gitSync(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (r.code !== 0) return null;
  const [top, common] = r.stdout.split('\n').map(x => x.trim());
  if (!top || !common) return null;
  const t = real(top), c = real(common);
  return t && c ? { top: t, common: c } : null;
}

/** Every existing work tree of a repository (the main checkout first), as real paths. */
function worktreesOf(main: string): string[] {
  const r = gitSync(main, ['worktree', 'list', '--porcelain']);
  if (r.code !== 0) return [main];
  const out: string[] = [];
  for (const block of r.stdout.split('\n\n')) {
    const lines = block.split('\n');
    const w = lines.find(l => l.startsWith('worktree '));
    if (!w || lines.includes('bare')) continue;
    const p = real(w.slice(9).trim());
    if (p && statSync(p).isDirectory() && !out.includes(p)) out.push(p);
  }
  if (!out.includes(main)) out.unshift(main);
  return out;
}

/** Paths git tracks under one skills folder of a work tree (null = git could not answer). */
function trackedUnder(root: string, dir: ProjectSkillDir | ProjectAgentDir): string[] | null {
  const r = gitSync(root, ['ls-files', '-z', '--cached', '--', dir]);
  if (r.code !== 0) return null;
  return r.stdout.split('\0').filter(Boolean);
}
const isTracked = (list: string[], rel: string) => list.some(p => p === rel || p.startsWith(rel + '/'));

/** A skills folder Longhall may write into: neither it nor its parent is a link or a file. null = fine. */
function folderProblem(root: string, dir: ProjectSkillDir | ProjectAgentDir, hs: (p: string) => string): { reason: string; note: string } | null {
  for (const part of [dir.split('/')[0], dir]) {
    const p = join(root, part);
    let st;
    try { st = lstatSync(p); } catch { return null; }
    if (st.isSymbolicLink()) {
      let to = '';
      try { to = readlinkSync(p); } catch {}
      return { reason: REASONS.folderLink, note: `${hs(p)} is a symbolic link${to ? ` to ${to}` : ''}: Longhall never writes through it - make it a real folder, or leave the skill to the folder it points to` };
    }
    if (!st.isDirectory()) return { reason: REASONS.notFolder, note: `${hs(p)} is not a folder` };
  }
  return null;
}

// ---------- the managed block in .git/info/exclude ----------

/** The block's lines in an exclude file text; `error` when the block is not well formed (then it is never rewritten). */
export function excludeBlock(text: string | null): { lines: string[]; error: string | null } {
  if (!text) return { lines: [], error: null };
  const all = text.split('\n');
  const b = all.indexOf(EXCLUDE_BEGIN);
  const e = all.indexOf(EXCLUDE_END);
  if (b < 0 && e < 0) return { lines: [], error: null };
  if (b < 0 || e < b || all.lastIndexOf(EXCLUDE_BEGIN) !== b || all.lastIndexOf(EXCLUDE_END) !== e) return { lines: [], error: `the "${EXCLUDE_BEGIN}" / "${EXCLUDE_END}" lines are not one well-formed block` };
  return { lines: all.slice(b + 1, e).filter(Boolean), error: null };
}

/**
 * The exclude file with the managed block set to `lines` (sorted, unique; none = the block is removed). Lines outside
 * the block are never touched. A block added to a file without a final newline starts on a new line and the file
 * then ends at the block's end line without a newline, so removing the block gives back exactly the original text.
 */
export function renderExclude(text: string | null, lines: string[]): string {
  const want = [...new Set(lines)].sort();
  const cur = text ?? '';
  const block = [EXCLUDE_BEGIN, ...want, EXCLUDE_END].join('\n');
  const all = cur.split('\n');
  const b = all.indexOf(EXCLUDE_BEGIN);
  const e = all.indexOf(EXCLUDE_END);
  if (b >= 0 && e > b) {
    const before = all.slice(0, b).join('\n');
    const after = all.slice(e + 1).join('\n');
    const atEnd = e === all.length - 1; // no newline after the end line: the original had no final newline
    if (!want.length) {
      if (atEnd) return b === 0 ? '' : before; // drops the newline the block was added after
      return (b === 0 ? '' : before + '\n') + after;
    }
    return (b === 0 ? '' : before + '\n') + block + (atEnd ? '' : '\n' + after);
  }
  if (!want.length) return cur;
  if (cur === '') return block + '\n';
  return cur.endsWith('\n') ? cur + block + '\n' : cur + '\n' + block;
}

const excludeLine = (rel: string) => `/${rel}`;

function excludeWritable(common: string): { ok: boolean; why: string | null } {
  const info = join(common, 'info');
  const f = join(info, 'exclude');
  try {
    const st = lstatSync(f);
    if (st.isSymbolicLink()) return { ok: false, why: `${f} is a symbolic link` };
    if (!st.isFile()) return { ok: false, why: `${f} is not a file` };
    accessSync(f, constants.R_OK | constants.W_OK);
  } catch (e: any) { if (e?.code !== 'ENOENT') return { ok: false, why: `${f}: ${e?.code || e?.message || e}` }; }
  try { accessSync(existsSync(info) ? info : common, constants.W_OK); } catch (e: any) { return { ok: false, why: `${existsSync(info) ? info : common} is not writable` }; }
  const blk = excludeBlock(readText(f));
  if (blk.error) return { ok: false, why: `${f}: ${blk.error}` };
  return { ok: true, why: null };
}

// ---------- plan ----------

interface Place {
  key: string;
  project: string;
  root: string;
  /** "main" or the worktree path as shown */
  label: string;
  dir: ProjectSkillDir | ProjectAgentDir;
  name: string;
  rel: string;
  abs: string;
  kind: 'link' | 'copy' | 'agent';
  /** 0.27.0: an agent place: the file in `dir` and what Longhall writes there (held places: content '') */
  agent: { file: string; content: string; contentHash: string } | null;
  tool: Tool;
  section: string;
  hash: string;
  files: TreeFile[] | null;
  state: PlaceState;
  reason: string | null;
  notes: string[];
  /** what the run does */
  act: 'none' | 'write' | 'refresh' | 'record' | 'remove' | 'forget';
  /** remove the current path first (drift overwritten) */
  replace: boolean;
  /** the record before (null = not owned) */
  rec: OwnedEntry | null;
  common: string | null;
  change: Change;
}

export interface LibPlanInput {
  ctx: NodeCtx;
  want: DesiredLibraryProject[];
  only: (item: string) => boolean;
  overwriteDrift: boolean;
  enrolled: (tool: Tool) => boolean;
  /** a deploy without `only`: Longhall's library copies nothing needs any more are removed too */
  full: boolean;
}

export interface LibPlan {
  changes: Change[];
  notes: string[];
  /** backups before the run: the deploy's backups/<time>/<rel> */
  backup: { src: string; rel: string }[];
  /** null when there is nothing to run */
  run: (() => void) | null;
}

export const placeKey = (project: string, rel: string, label: string) => `project:${project}|${rel}|${label}`;
/** The ownership record of a place as Longhall writes it now (agents: with contentHash and tool). */
const entryOf = (pl: { hash: string; section: string; tool: string; agent: { contentHash: string } | null }, kind: OwnedEntry['kind']): OwnedEntry =>
  kind === 'agent' ? { hash: pl.hash, section: pl.section, kind, at: nowIso(), contentHash: pl.agent!.contentHash, tool: pl.tool } : { hash: pl.hash, section: pl.section, kind, at: nowIso() };
const safeRel = (s: string) => s.replace(/^~\//, '').replace(/^\//, '').replace(/[^A-Za-z0-9._-]+/g, '__');

/** The plan of the project step: one change per place, the backups and the writes (in order: exclude, files, records). */
export function planLibraryProjects(p: LibPlanInput): LibPlan {
  const { ctx } = p;
  const homeReal = real(ctx.home) || ctx.home;
  const hs = (x: string) => homeShort(homeReal, homeShort(ctx.home, x));
  const changes: Change[] = [];
  const notes: string[] = [];
  const own0 = readOwnership(ctx);
  if (own0 === null) {
    notes.push(`library skills in projects: ${hs(ownershipPath(ctx))} cannot be read - nothing in any project checkout is changed until it is fixed or removed`);
    for (const e of p.want) for (const s of e.skills) {
      const key = placeKey(e.project, `${s.tools.includes('claude') ? PROJECT_DIR_CLAUDE : PROJECT_DIR_AGENTS}/${s.name}`, 'main');
      if (!p.only(key)) continue;
      changes.push({ item: key, kind: PLACE_KIND, path: e.path || '', action: 'skip', state: 'conflict', reason: REASONS.ownership, conflicts: [REASONS.ownership], notes: [] });
    }
    for (const e of p.want) for (const a of e.agents || []) {
      const key = placeKey(e.project, `${a.dir}/${a.file}`, 'main');
      if (!p.only(key)) continue;
      changes.push({ item: key, kind: PLACE_KIND, tool: a.tool as Tool, path: e.path || '', action: 'skip', state: 'conflict', reason: REASONS.ownership, conflicts: [REASONS.ownership], notes: [] });
    }
    return { changes, notes, backup: [], run: null };
  }
  const own: Ownership = JSON.parse(JSON.stringify(own0));
  const places: Place[] = [];
  const mk = (x: Omit<Place, 'key' | 'rel' | 'abs' | 'change' | 'notes' | 'replace' | 'reason' | 'act' | 'agent'> & { reason?: string | null; notes?: string[]; act?: Place['act']; replace?: boolean; agent?: Place['agent'] }): Place => {
    const rel = `${x.dir}/${x.agent ? x.agent.file : x.name}`;
    const key = placeKey(x.project, rel, x.label);
    const abs = join(x.root, rel);
    const pl: Place = { ...x, agent: x.agent || null, key, rel, abs, reason: x.reason ?? null, notes: x.notes || [], act: x.act || 'none', replace: !!x.replace, change: null as any };
    return pl;
  };
  const toolFor = (dir: ProjectSkillDir, tools: string[]): Tool => dir === PROJECT_DIR_CLAUDE ? 'claude' : ((tools.filter(t => t !== 'claude').find(t => p.enrolled(t as Tool)) || tools.find(t => t !== 'claude') || 'codex') as Tool);
  const libTarget = (section: string, name: string) => libraryCopyDir(ctx, section, name);
  const libHashes = new Map<string, string | null>();
  const libHash = (section: string, name: string) => { const d = libTarget(section, name); if (!libHashes.has(d)) libHashes.set(d, existsSync(d) ? filesHash(readDirFiles(d)) : null); return libHashes.get(d)!; };

  // repositories of interest: every wanted checkout and every root Longhall owns something in
  const info = new Map<string, { top: string; common: string } | null>();
  const infoOf = (root: string) => { if (!info.has(root)) info.set(root, gitInfo(root)); return info.get(root)!; };
  const trackCache = new Map<string, string[] | null>();
  const tracked = (root: string, dir: ProjectSkillDir | ProjectAgentDir) => { const k = `${root}\0${dir}`; if (!trackCache.has(k)) trackCache.set(k, trackedUnder(root, dir)); return trackCache.get(k)!; };
  const handled = new Set<string>(); // root\0rel decided by a wanted or held place
  const keepProjects = new Set(p.want.filter(e => e.path === null).map(e => e.project));

  // 1. wanted and held places in every work tree of each checkout
  for (const e of p.want) {
    if (e.path === null) continue;
    const all = [...e.skills.map(s => ({ s, held: null as null | { state: 'skipped' | 'conflict'; reason: string; dir: ProjectSkillDir; tools: string[] } })), ...(e.held || []).map(h => ({ s: { name: h.name, section: h.section, armory: h.section, hash: '', files: [], tools: h.tools } as DesiredLibrarySkill, held: h }))];
    // 0.27.0: agents (one file per tool) and the agent places the hub holds back
    const allAgents: { a: DesiredLibraryAgent; held: null | { state: 'skipped' | 'conflict'; reason: string } }[] = [];
    for (const a of e.agents || []) {
      if (!isToolId(a?.tool) || a.dir !== projectAgentDir(a.tool) || agentRel(`${a.dir}/${a.file}`, a.tool) !== a.name || typeof a.content !== 'string') { notes.push(`project ${e.project}: agent ${JSON.stringify(a?.name)} for ${JSON.stringify(a?.tool)} is not a valid agent place - skipped`); continue; }
      allAgents.push({ a: { ...a, contentHash: sha256(a.content) }, held: null });
    }
    for (const h of e.heldAgents || []) {
      if (!isToolId(h?.tool) || h.dir !== projectAgentDir(h.tool) || !agentRel(`${h.dir}/${agentFileName(h.tool, h.name)}`, h.tool)) continue;
      allAgents.push({ a: { name: h.name, section: h.section, hash: '', tool: h.tool, dir: h.dir, file: agentFileName(h.tool, h.name), content: '', contentHash: '' }, held: { state: h.state, reason: h.reason } });
    }
    const agentPlace = (a: DesiredLibraryAgent, root: string, label: string, rec: OwnedEntry | null, common: string | null, x: Partial<Place> = {}) =>
      mk({ project: e.project, root, label, dir: a.dir, name: a.name, kind: 'agent', tool: a.tool as Tool, section: a.section, hash: a.hash, files: null, state: 'none', rec, common, agent: { file: a.file, content: a.content, contentHash: a.contentHash }, ...x });
    // the checkout: a git work tree top inside the home directory
    let main: string | null = null, why: string | null = null;
    const abs = expandHomeWith(ctx.home, e.path);
    const r0 = real(abs);
    if (!r0 || !statSync(r0).isDirectory()) why = `no directory ${e.path} on this machine`;
    else if (!(r0 + '/').startsWith(homeReal + '/') || r0 === homeReal) why = `${e.path} is not inside the home directory`;
    else {
      const gi = infoOf(r0);
      if (!gi) why = `${hs(r0)} is not a git checkout`;
      else if (gi.top !== r0) why = `${hs(r0)} is not the top of a git checkout (${hs(gi.top)} is)`;
      else main = r0;
    }
    if (!main) {
      // nothing Longhall wrote under this path is touched while the checkout cannot be used
      keepProjects.add(e.project);
      if (r0) for (const rel of Object.keys(own[r0] || {})) handled.add(`${r0}\0${rel}`);
      for (const { s, held } of all) for (const dir of held ? [held.dir] : dirsOf(s.tools)) {
        const pl = mk({ project: e.project, root: abs, label: 'main', dir, name: s.name, kind: dir === PROJECT_DIR_CLAUDE ? 'link' : 'copy', tool: toolFor(dir, s.tools), section: s.section, hash: s.hash, files: null, state: 'conflict', reason: REASONS.notGit, notes: [why!], rec: null, common: null });
        if (p.only(pl.key)) places.push(pl);
      }
      for (const { a } of allAgents) {
        const pl = agentPlace(a, abs, 'main', null, null, { state: 'conflict', reason: REASONS.notGit, notes: [why!] });
        if (p.only(pl.key)) places.push(pl);
      }
      continue;
    }
    const roots = worktreesOf(main);
    for (const root of roots) {
      const label = root === main ? 'main' : hs(root);
      const gi = infoOf(root);
      for (const { s, held } of all) {
        for (const dir of held ? [held.dir] : dirsOf(s.tools)) {
          const kind = dir === PROJECT_DIR_CLAUDE ? 'link' : 'copy';
          const rec = own[root]?.[`${dir}/${s.name}`] || null;
          const pl = mk({ project: e.project, root, label, dir, name: s.name, kind, tool: toolFor(dir, s.tools), section: s.section, hash: s.hash, files: s.files, state: 'none', rec, common: gi?.common || null });
          handled.add(`${root}\0${pl.rel}`);
          if (!p.only(pl.key)) continue;
          places.push(pl);
          if (held?.state === 'conflict') { pl.state = 'conflict'; pl.reason = held.reason; pl.notes.push(rec ? 'Longhall wrote it before: it stays as it is' : 'nothing is written'); continue; }
          if (held?.state === 'skipped') {
            if (!rec) {
              pl.state = 'skipped'; pl.reason = held.reason;
              // the hub holds the place before anyone looks at the disk: an entry Longhall does not own means two skills of one name
              if (held.reason === LOADED_ONCE_NOTE) { const cur = current(pl); if (cur.type !== 'missing') pl.notes.push(heldForeignNote(cur.type === 'dir' ? 'folder' : cur.type === 'link' ? 'link' : 'file')); }
              continue;
            }
            removalOf(pl, held.reason);
            continue;
          }
          wantedPlace(pl);
        }
      }
      for (const { a, held } of allAgents) {
        const rel = `${a.dir}/${a.file}`;
        const rec = own[root]?.[rel]?.kind === 'agent' ? own[root][rel] : null;
        const pl = agentPlace(a, root, label, rec, gi?.common || null);
        handled.add(`${root}\0${pl.rel}`);
        if (!p.only(pl.key)) continue;
        places.push(pl);
        if (held?.state === 'conflict') { pl.state = 'conflict'; pl.reason = held.reason; pl.notes.push(rec ? 'Longhall wrote it before: it stays as it is' : 'nothing is written'); continue; }
        if (held?.state === 'skipped') {
          if (!rec) {
            pl.state = 'skipped'; pl.reason = held.reason;
            if (held.reason === AGENT_LOADED_ONCE_NOTE) { const cur = currentAgent(pl); if (cur.type !== 'missing') pl.notes.push(heldForeignAgentNote(cur.type === 'dir' ? 'folder' : cur.type === 'link' ? 'link' : 'file')); }
            continue;
          }
          removalOf(pl, held.reason);
          continue;
        }
        wantedAgent(pl);
      }
    }
  }

  // 2. owned entries nothing wants any more (or the checkout is gone)
  const kept = new Set<string>();
  for (const [root, entries] of Object.entries(own)) {
    for (const [rel, rec] of Object.entries(entries)) {
      if (handled.has(`${root}\0${rel}`)) continue;
      const isAgent = rec.kind === 'agent';
      const dir = (isAgent ? dirname(rel) : rel.startsWith(PROJECT_DIR_CLAUDE + '/') ? PROJECT_DIR_CLAUDE : PROJECT_DIR_AGENTS) as ProjectSkillDir | ProjectAgentDir;
      const name = isAgent ? agentRel(rel, rec.tool!)! : rel.slice(dir.length + 1);
      const exists = real(root) === root && statSync(root).isDirectory();
      const pid = exists ? remoteIdSync(root) || 'unknown' : 'unknown';
      if (exists && keepProjects.has(pid)) { if (!kept.has(pid)) { kept.add(pid); notes.push(`project ${pid}: ${REASONS.keep}`); } continue; }
      const isMain = exists && (() => { try { return lstatSync(join(root, '.git')).isDirectory(); } catch { return false; } })();
      const pl = mk({ project: pid, root, label: isMain ? 'main' : hs(root), dir, name, kind: rec.kind, tool: isAgent ? rec.tool as Tool : toolFor(dir as ProjectSkillDir, ['codex', 'antigravity']), section: rec.section, hash: rec.hash, files: null, state: 'none', rec, common: exists ? infoOf(root)?.common || null : null, ...(isAgent ? { agent: { file: basename(rel), content: '', contentHash: '' } } : {}) });
      if (!p.only(pl.key)) continue;
      places.push(pl);
      if (!exists) { pl.state = 'remove'; pl.reason = REASONS.rootGone; pl.act = 'forget'; pl.notes.push(`${hs(root)} is gone: Longhall forgets what it wrote there`); continue; }
      removalOf(pl, REASONS.unbound);
    }
  }

  function dirsOf(tools: string[]): ProjectSkillDir[] {
    const out: ProjectSkillDir[] = [];
    if (tools.includes('claude')) out.push(PROJECT_DIR_CLAUDE);
    if (tools.some(t => t !== 'claude')) out.push(PROJECT_DIR_AGENTS);
    return out;
  }

  /** guards shared by every write and removal; true = refused (state set) */
  function refused(pl: Place): boolean {
    if (!infoOf(pl.root)) { pl.state = 'conflict'; pl.reason = REASONS.notGit; pl.notes.push(`${hs(pl.root)} is not a git checkout`); return true; }
    const fp = folderProblem(pl.root, pl.dir, hs);
    if (fp) { pl.state = 'conflict'; pl.reason = fp.reason; pl.notes.push(fp.note); return true; }
    const t = tracked(pl.root, pl.dir);
    if (t === null) { pl.state = 'conflict'; pl.reason = REASONS.notGit; pl.notes.push(`git ls-files failed in ${hs(pl.root)}`); return true; }
    if (isTracked(t, pl.rel)) { pl.state = 'conflict'; pl.reason = REASONS.tracked; pl.notes.push(`${pl.rel} is tracked in git in ${hs(pl.root)}: Longhall never writes or removes tracked files`); return true; }
    return false;
  }

  /** what is at the place now: missing, a link (with its target), or a real folder (with its content hash) */
  function current(pl: Place): { type: 'missing' } | { type: 'link'; to: string } | { type: 'dir'; hash: string } | { type: 'other' } {
    let st;
    try { st = lstatSync(pl.abs); } catch { return { type: 'missing' }; }
    if (st.isSymbolicLink()) { try { return { type: 'link', to: readlinkSync(pl.abs) }; } catch { return { type: 'other' }; } }
    if (st.isDirectory()) return { type: 'dir', hash: filesHash(readDirFiles(pl.abs)) };
    return { type: 'other' };
  }

  function wantedPlace(pl: Place) {
    if (!p.enrolled(pl.tool)) pl.notes.push(`${REASONS.notEnrolled} - deploy skips it until it is enrolled`);
    if (refused(pl)) return;
    const cur = current(pl);
    const target = libTarget(pl.section, pl.name);
    if (!pl.rec) {
      if (cur.type !== 'missing') { pl.state = 'conflict'; pl.reason = REASONS.foreign; pl.notes.push(`${hs(pl.abs)} exists and Longhall did not write it: adopt it into the library or remove it first`); return; }
      pl.state = 'create'; pl.reason = REASONS.write; pl.act = 'write'; return;
    }
    if (cur.type === 'missing') { pl.state = 'create'; pl.reason = REASONS.write; pl.act = 'write'; pl.notes.push(`${REASONS.driftGone}: Longhall writes it again`); return; }
    if (pl.kind === 'link') {
      if (cur.type === 'link' && cur.to === target) {
        if (pl.rec.hash !== pl.hash || pl.rec.section !== pl.section || libHash(pl.section, pl.name) !== pl.hash) { pl.state = 'update'; pl.reason = REASONS.refresh; pl.act = 'refresh'; }
        else { pl.state = 'none'; pl.reason = REASONS.unchanged; }
        return;
      }
      drift(pl, REASONS.driftLink, cur.type === 'link' ? `${hs(pl.abs)} now points to ${cur.to}` : `${hs(pl.abs)} is no longer a link`);
      return;
    }
    if (cur.type === 'dir') {
      if (cur.hash === pl.hash) { pl.state = 'none'; pl.reason = REASONS.unchanged; if (pl.rec.hash !== pl.hash || pl.rec.section !== pl.section) pl.act = 'record'; return; }
      if (cur.hash === pl.rec.hash) { pl.state = 'update'; pl.reason = REASONS.refresh; pl.act = 'write'; return; }
    }
    drift(pl, REASONS.driftCopy, cur.type === 'link' ? `${hs(pl.abs)} is now a link` : `${hs(pl.abs)} was edited after Longhall wrote it`);
  }

  /** 0.27.0: what is at an agent place now: missing, a file (with its sha256), a link or a folder */
  function currentAgent(pl: Place): { type: 'missing' } | { type: 'file'; hash: string } | { type: 'link' } | { type: 'dir' } {
    let st;
    try { st = lstatSync(pl.abs); } catch { return { type: 'missing' }; }
    if (st.isSymbolicLink()) return { type: 'link' };
    if (st.isDirectory()) return { type: 'dir' };
    const t = readText(pl.abs);
    return t === null ? { type: 'dir' } : { type: 'file', hash: sha256(t) };
  }

  /** 0.27.0: an agent file the hub wants at this place: create, update an unchanged owned file, or report drift */
  function wantedAgent(pl: Place) {
    if (!p.enrolled(pl.tool)) pl.notes.push(`${REASONS.notEnrolled} - deploy skips it until it is enrolled`);
    if (refused(pl)) return;
    const cur = currentAgent(pl);
    const want = pl.agent!.contentHash;
    if (!pl.rec) {
      if (cur.type !== 'missing') { pl.state = 'conflict'; pl.reason = REASONS.foreign; pl.notes.push(`${hs(pl.abs)} exists and Longhall did not write it: adopt it into the library or remove it first`); return; }
      pl.state = 'create'; pl.reason = REASONS.write; pl.act = 'write'; return;
    }
    if (cur.type === 'missing') { pl.state = 'create'; pl.reason = REASONS.write; pl.act = 'write'; pl.notes.push(`${REASONS.driftGone}: Longhall writes it again`); return; }
    if (cur.type === 'file') {
      if (cur.hash === want) { pl.state = 'none'; pl.reason = REASONS.unchanged; if (pl.rec.hash !== pl.hash || pl.rec.section !== pl.section || pl.rec.contentHash !== want) pl.act = 'record'; return; }
      if (cur.hash === pl.rec.contentHash) { pl.state = 'update'; pl.reason = REASONS.refreshAgent; pl.act = 'write'; return; }
    }
    drift(pl, REASONS.driftCopy, cur.type === 'file' ? `${hs(pl.abs)} was edited after Longhall wrote it` : `${hs(pl.abs)} is no longer a file`);
  }

  function drift(pl: Place, reason: string, note: string) {
    if (p.overwriteDrift) { pl.state = 'update'; pl.reason = reason; pl.act = 'write'; pl.replace = true; pl.notes.push(`${note} - overwritten with the library (a backup copy is kept)`); return; }
    pl.state = 'drift'; pl.reason = reason; pl.notes.push(`${note}: it stays as it is - overwrite it with the library, or remove it by hand`);
  }

  function removalOf(pl: Place, why: string) {
    const rec = pl.rec!;
    pl.kind = rec.kind;
    if (refused(pl)) return;
    let same: boolean;
    if (rec.kind === 'agent') {
      const ca = currentAgent(pl);
      if (ca.type === 'missing') { pl.state = 'remove'; pl.reason = REASONS.alreadyGone; pl.act = 'forget'; return; }
      same = ca.type === 'file' && ca.hash === rec.contentHash;
    } else {
      const cur = current(pl);
      if (cur.type === 'missing') { pl.state = 'remove'; pl.reason = REASONS.alreadyGone; pl.act = 'forget'; return; }
      same = rec.kind === 'link' ? cur.type === 'link' && cur.to === libTarget(rec.section, pl.name) : cur.type === 'dir' && cur.hash === rec.hash;
    }
    if (!same && !p.overwriteDrift) { pl.state = 'drift'; pl.reason = rec.kind === 'link' ? REASONS.driftLink : REASONS.driftCopy; pl.notes.push(`${why}, but it changed in the checkout after Longhall wrote it: it stays as it is (Longhall keeps it excluded from git) - remove it by hand, or overwrite to remove it`); return; }
    if (!p.enrolled(pl.tool)) pl.notes.push(`${REASONS.notEnrolled} - deploy skips it until it is enrolled`);
    pl.state = 'remove'; pl.reason = why; pl.act = 'remove';
    if (!same) pl.notes.push('changed in the checkout: removed anyway (overwrite), a backup copy is kept');
  }

  // 3. groups by shared git dir: the exclude block before any write, rewritten from the records after
  const groups = new Map<string, { common: string; ok: boolean; why: string | null }>();
  for (const pl of places) {
    if (!pl.common || groups.has(pl.common)) continue;
    const w = excludeWritable(pl.common);
    groups.set(pl.common, { common: pl.common, ok: w.ok, why: w.why });
  }
  for (const pl of places) {
    if (pl.act !== 'write' && pl.act !== 'refresh' && pl.act !== 'record') continue;
    const g = pl.common ? groups.get(pl.common) : null;
    if (!g?.ok) { pl.state = 'conflict'; pl.reason = REASONS.exclude; pl.act = 'none'; pl.replace = false; pl.notes.push(g?.why || 'no git directory'); }
  }

  // changes for the preview
  for (const pl of places) {
    const action: Change['action'] = pl.state === 'create' ? 'create' : pl.state === 'update' ? 'update' : pl.state === 'remove' ? (pl.act === 'forget' ? 'unmanage' : 'delete') : pl.state === 'none' ? 'none' : 'skip';
    const c: Change = { item: pl.key, kind: PLACE_KIND, tool: pl.tool, path: hs(pl.abs), action, state: pl.state, reason: pl.reason, notes: pl.notes, place: { project: pl.project, dir: pl.dir, name: pl.name, worktree: pl.label, section: pl.section, kind: pl.kind, ...(pl.agent ? { tool: pl.tool, file: pl.agent.file } : {}) } };
    if (pl.state === 'conflict') c.conflicts = [pl.reason || 'conflict'];
    if (pl.state === 'drift') c.drift = [pl.reason || 'drift'];
    if (pl.state === 'skipped') c.notes = [pl.reason || '', ...pl.notes].filter(Boolean);
    pl.change = c;
    changes.push(c);
  }

  // backups: real folders that are replaced or removed, and every exclude file that changes
  const backup: { src: string; rel: string }[] = [];
  for (const pl of places) {
    if (!(pl.act === 'remove' || (pl.act === 'write' && (pl.state === 'update' || pl.replace)))) continue;
    // only a real folder holds content; a link (Longhall's own, or a drifted one) points to content that stays
    let realDir = false, realFile = false;
    try { const st = lstatSync(pl.abs); realDir = st.isDirectory() && !st.isSymbolicLink(); realFile = st.isFile(); } catch {}
    // 0.27.0: an agent place holds one real file
    if (pl.kind === 'agent') { if (realFile) backup.push({ src: pl.abs, rel: `projects/${safeRel(hs(pl.root))}/${safeRel(pl.dir)}/${pl.agent!.file}` }); continue; }
    if (!realDir) continue;
    backup.push({ src: pl.abs, rel: `projects/${safeRel(hs(pl.root))}/${pl.dir === PROJECT_DIR_CLAUDE ? 'claude' : 'agents'}/${pl.name}` });
  }
  const active = places.filter(pl => pl.act !== 'none');
  const commons = [...groups.values()].filter(g => g.ok);
  for (const g of commons) backup.push({ src: join(g.common, 'info', 'exclude'), rel: `projects/git-exclude/${safeRel(hs(g.common))}` });

  // library copies Longhall keeps under <stateDir>/armory/library (only a full deploy removes unused ones)
  const full = p.full;
  const run = () => {
    // forgetting a gone checkout touches no file: never held back by enrollment
    const allowed = (pl: Place) => pl.act === 'forget' || p.enrolled(pl.tool);
    const after: Ownership = JSON.parse(JSON.stringify(own));
    const set = (pl: Place, kind: 'link' | 'copy' | 'agent') => { (after[pl.root] ||= {})[pl.rel] = entryOf(pl, kind); };
    const unset = (pl: Place) => { if (after[pl.root]) { delete after[pl.root][pl.rel]; if (!Object.keys(after[pl.root]).length) delete after[pl.root]; } };
    const fail = (pl: Place, reason: string, note: string) => { pl.state = 'conflict'; pl.reason = reason; pl.act = 'none'; Object.assign(pl.change, { action: 'skip', state: 'conflict', reason, conflicts: [reason], notes: [...pl.notes, note] }); };
    const doing = active.filter(allowed);
    /** 0.27.0: the write or removal of one agent file (after the guards were checked again) */
    function agentStep(pl: Place) {
      const cur = currentAgent(pl);
      // what changed since the plan is drift, never overwritten without overwriteDrift
      if (pl.rec && !p.overwriteDrift) {
        const owned = cur.type === 'file' && cur.hash === pl.rec.contentHash;
        const done = pl.act === 'write' && cur.type === 'file' && cur.hash === pl.agent!.contentHash;
        if (!owned && !done && cur.type !== 'missing') { fail(pl, REASONS.driftCopy, 'changed while Longhall was writing - left as it is'); Object.assign(pl.change, { state: 'drift', drift: [pl.change.reason], conflicts: undefined }); return; }
      }
      if (pl.act === 'remove') {
        if (cur.type === 'dir') rmSync(pl.abs, { recursive: true, force: true }); else if (cur.type !== 'missing') unlinkSync(pl.abs);
        unset(pl);
        return;
      }
      if (!pl.rec && cur.type !== 'missing') { fail(pl, REASONS.foreign, `${hs(pl.abs)} appeared while Longhall was writing`); unset(pl); return; }
      if (cur.type === 'dir') rmSync(pl.abs, { recursive: true, force: true }); else if (cur.type === 'link') unlinkSync(pl.abs);
      mkdirSync(dirname(pl.abs), { recursive: true });
      atomicWrite(pl.abs, pl.agent!.content);
      set(pl, 'agent');
    }
    // a) Longhall's copies of the library skills the links point to (and the copies are written from)
    const copies = new Map<string, DesiredLibrarySkill>();
    for (const e of p.want) for (const s of e.skills) copies.set(`${s.section}/${s.name}`, s);
    const badCopy = new Map<string, string>();
    for (const [k, s] of copies) {
      const d = libTarget(s.section, s.name);
      try {
        const now = existsSync(d) ? filesHash(readDirFiles(d)) : null;
        if (now !== s.hash) writeDirFiles(d, s.files);
      } catch (e: any) { badCopy.set(k, `Longhall's copy ${hs(d)} cannot be written: ${e?.message || e}`); }
    }
    for (const pl of doing) {
      const why = pl.kind === 'link' && (pl.act === 'write' || pl.act === 'refresh') ? badCopy.get(`${pl.section}/${pl.name}`) : undefined;
      if (why) fail(pl, 'error', why);
    }
    // b) per shared git dir: the block with every line before and after, written before any file
    const linesFor = (o: Ownership, common: string, extra: Place[] = []) => {
      const out = new Set<string>();
      for (const [root, es] of Object.entries(o)) { if (infoOfCached(root)?.common !== common) continue; for (const rel of Object.keys(es)) out.add(excludeLine(rel)); }
      for (const pl of extra) if (pl.common === common) out.add(excludeLine(pl.rel));
      return [...out];
    };
    const writeBlock = (common: string, lines: string[]) => {
      const f = join(common, 'info', 'exclude');
      const t = readText(f);
      const next = renderExclude(t, lines);
      if (next === (t ?? '')) return;
      mkdirSync(dirname(f), { recursive: true });
      atomicWrite(f, next);
    };
    const preOk = new Map<string, boolean>();
    for (const g of commons) {
      const adds = doing.filter(pl => pl.common === g.common && (pl.act === 'write' || pl.act === 'refresh' || pl.act === 'record'));
      try { writeBlock(g.common, linesFor(own, g.common, adds)); preOk.set(g.common, true); }
      catch (e: any) { preOk.set(g.common, false); for (const pl of adds) fail(pl, REASONS.exclude, String(e?.message || e)); }
    }
    // c) records of new places first (a crash leaves a record of a missing path: the next deploy writes it again)
    const pre: Ownership = JSON.parse(JSON.stringify(own));
    for (const pl of doing) if (pl.act === 'write' && !pl.rec && pl.state === 'create') (pre[pl.root] ||= {})[pl.rel] = entryOf(pl, pl.kind);
    writeOwnership(ctx, pre);
    // d) the files
    for (const pl of doing) {
      if (pl.act === 'none') continue;
      try {
        if (pl.act === 'forget') { unset(pl); continue; }
        if (pl.act === 'record') { set(pl, pl.kind); continue; }
        if (pl.act === 'refresh') { set(pl, 'link'); continue; }
        // re-check right before touching the checkout
        if (refusedNow(pl)) { if (!pl.rec) unset(pl); continue; }
        if (pl.kind === 'agent') { agentStep(pl); continue; }
        const cur = current(pl);
        // content re-checked too: what changed since the plan is drift, never overwritten without overwriteDrift
        if (pl.rec && !p.overwriteDrift) {
          const owned = pl.rec.kind === 'link' ? cur.type === 'link' && cur.to === libTarget(pl.rec.section, pl.name) : cur.type === 'dir' && cur.hash === pl.rec.hash;
          const done = pl.act === 'write' && pl.kind === 'copy' && cur.type === 'dir' && cur.hash === pl.hash;
          if (!owned && !done && cur.type !== 'missing') { fail(pl, pl.rec.kind === 'link' ? REASONS.driftLink : REASONS.driftCopy, 'changed while Longhall was writing - left as it is'); Object.assign(pl.change, { state: 'drift', drift: [pl.change.reason], conflicts: undefined }); continue; }
        }
        if (pl.act === 'remove') {
          if (pl.rec!.kind === 'link') { if (cur.type === 'link' || cur.type === 'other') unlinkSync(pl.abs); else if (cur.type === 'dir') rmSync(pl.abs, { recursive: true, force: true }); }
          else if (cur.type === 'link' || cur.type === 'other') unlinkSync(pl.abs);
          else if (cur.type === 'dir') rmSync(pl.abs, { recursive: true, force: true });
          unset(pl);
          continue;
        }
        // write
        if (!pl.rec && cur.type !== 'missing') { fail(pl, REASONS.foreign, `${hs(pl.abs)} appeared while Longhall was writing`); unset(pl); continue; }
        if (pl.replace || (pl.kind === 'link' && cur.type !== 'missing' && !(cur.type === 'link' && cur.to === libTarget(pl.section, pl.name)))) {
          if (cur.type === 'link' || cur.type === 'other') unlinkSync(pl.abs);
          else if (cur.type === 'dir' && pl.kind === 'link') rmSync(pl.abs, { recursive: true, force: true });
        }
        mkdirSync(dirname(pl.abs), { recursive: true });
        if (pl.kind === 'link') {
          let st = null; try { st = lstatSync(pl.abs); } catch {}
          if (!st) symlinkSync(libTarget(pl.section, pl.name), pl.abs, 'dir');
        } else {
          let st = null; try { st = lstatSync(pl.abs); } catch {}
          if (st?.isSymbolicLink()) unlinkSync(pl.abs);
          writeDirFiles(pl.abs, pl.files || []);
        }
        set(pl, pl.kind);
      } catch (e: any) {
        if (!pl.rec) unset(pl);
        fail(pl, 'error', `not done: ${e?.message || e}`);
      }
    }
    // e) records, then the blocks from what is owned now (an empty block goes away)
    for (const root of Object.keys(after)) if (!existsSync(root)) delete after[root];
    writeOwnership(ctx, after);
    for (const g of commons) {
      if (preOk.get(g.common) === false) continue;
      try { writeBlock(g.common, linesFor(after, g.common)); } catch (e: any) { notes.push(`${hs(join(g.common, 'info', 'exclude'))}: the block was not rewritten (${e?.message || e})`); }
    }
    // f) Longhall's copies nobody needs any more (a full deploy only)
    if (full) {
      const keep = new Set([...copies.keys()]);
      for (const es of Object.values(after)) for (const [rel, r] of Object.entries(es)) if (r.kind === 'link') keep.add(`${r.section}/${rel.split('/').pop()}`);
      const lib = join(ctx.stateDir, 'armory', LIBRARY_DIR);
      for (const sec of listDirs(lib)) {
        for (const n of listDirs(join(lib, sec))) if (!keep.has(`${sec}/${n}`)) rmSync(join(lib, sec, n), { recursive: true, force: true });
        if (!listDirs(join(lib, sec)).length) rmSync(join(lib, sec), { recursive: true, force: true });
      }
    }
  };
  function infoOfCached(root: string) { return info.has(root) ? info.get(root)! : existsSync(root) ? infoOf(root) : null; }
  /** the guards again right before the checkout is touched (it may have changed since the plan) */
  function refusedNow(pl: Place): boolean {
    trackCache.delete(`${pl.root}\0${pl.dir}`);
    if (!refused(pl)) return false;
    Object.assign(pl.change, { action: 'skip', state: 'conflict', reason: pl.reason, conflicts: [pl.reason], notes: [...pl.notes] });
    pl.act = 'none';
    return true;
  }
  const restore = commons.filter(g => excludeBlockDiffers(g.common, own, infoOfCached));
  for (const g of restore) notes.push(`${hs(join(g.common, 'info', 'exclude'))}: the Longhall block differs from what Longhall wrote - the deploy rewrites it`);
  const needsRun = active.length > 0 || restore.length > 0 || libraryStale(ctx, p.want, own, full);
  return { changes, notes, backup: needsRun ? backup : [], run: needsRun ? run : null };
}

function listDirs(p: string): string[] {
  try { return readdirSync(p).filter(n => { try { return lstatSync(join(p, n)).isDirectory(); } catch { return false; } }); } catch { return []; }
}

/** The block of a git dir is not what the records say (edited by hand): the run restores it. */
function excludeBlockDiffers(common: string, own: Ownership, infoOf: (root: string) => { common: string } | null): boolean {
  const want = new Set<string>();
  for (const [root, es] of Object.entries(own)) { if (infoOf(root)?.common !== common) continue; for (const rel of Object.keys(es)) want.add(excludeLine(rel)); }
  const have = excludeBlock(readText(join(common, 'info', 'exclude')));
  if (have.error) return false;
  return [...want].sort().join('\n') !== [...new Set(have.lines)].sort().join('\n');
}

/** Longhall's library copies are not what the desired skills say, or (full deploy) some are not needed any more. */
function libraryStale(ctx: NodeCtx, want: DesiredLibraryProject[], own: Ownership, full: boolean): boolean {
  const lib = join(ctx.stateDir, 'armory', LIBRARY_DIR);
  const keep = new Set<string>();
  for (const e of want) for (const s of e.skills) {
    keep.add(`${s.section}/${s.name}`);
    const d = join(lib, s.section, s.name);
    if (!existsSync(d) || filesHash(readDirFiles(d)) !== s.hash) return true;
  }
  if (!full) return false;
  for (const es of Object.values(own)) for (const [rel, r] of Object.entries(es)) if (r.kind === 'link') keep.add(`${r.section}/${rel.split('/').pop()}`);
  for (const sec of listDirs(lib)) for (const n of listDirs(join(lib, sec))) if (!keep.has(`${sec}/${n}`)) return true;
  return false;
}

// ---------- drift (read-only, armory.status) ----------

/** Owned places that changed on disk (for the drift list): link target or copy content, or gone. */
export function libraryDrift(ctx: NodeCtx): { item: string; kind: string; path: string; state: 'modified' | 'deleted'; detail: any }[] {
  const own = readOwnership(ctx);
  if (!own) return [];
  const homeReal = real(ctx.home) || ctx.home;
  const hs = (x: string) => homeShort(homeReal, homeShort(ctx.home, x));
  const out: { item: string; kind: string; path: string; state: 'modified' | 'deleted'; detail: any }[] = [];
  for (const [root, es] of Object.entries(own)) {
    if (!existsSync(root)) continue;
    const pid = remoteIdSync(root) || 'unknown';
    let isMain = false;
    try { isMain = lstatSync(join(root, '.git')).isDirectory(); } catch {}
    for (const [rel, r] of Object.entries(es)) {
      const abs = join(root, rel);
      const isAgent = r.kind === 'agent';
      const name = isAgent ? agentRel(rel, r.tool!)! : rel.split('/').pop()!;
      let st;
      try { st = lstatSync(abs); } catch { st = null; }
      const detail = { project: pid, section: r.section, name, kind: r.kind, worktree: isMain ? 'main' : hs(root), ...(isAgent ? { tool: r.tool, dir: dirname(rel), file: basename(rel) } : {}) };
      const item = placeKey(pid, rel, isMain ? 'main' : hs(root));
      if (!st) { out.push({ item, kind: PLACE_KIND, path: hs(abs), state: 'deleted', detail }); continue; }
      const ok = isAgent ? st.isFile() && (() => { const t = readText(abs); return t !== null && sha256(t) === r.contentHash; })() : r.kind === 'link' ? st.isSymbolicLink() && (() => { try { return readlinkSync(abs) === libraryCopyDir(ctx, r.section, name); } catch { return false; } })() : st.isDirectory() && !st.isSymbolicLink() && filesHash(readDirFiles(abs)) === r.hash;
      if (!ok) out.push({ item, kind: PLACE_KIND, path: hs(abs), state: 'modified', detail });
    }
  }
  return out;
}

// ---------- a new worktree Longhall creates ----------

/**
 * 0.24.0: a worktree Longhall creates (worktree.mts, sessions with a worktree) gets the library entries of its
 * checkout: the same links and copies, with the same guards (tracked, existing, folder links); the exclude lines are
 * shared with the checkout already. Returns notes (empty when the checkout has none). Never throws.
 */
export function libraryWorktree(ctx: NodeCtx, repo: string, worktree: string): string[] {
  const notes: string[] = [];
  try {
    const own = readOwnership(ctx);
    const main = real(repo), wt = real(worktree);
    if (!own || !main || !wt) return notes;
    const entries = own[main];
    if (!entries || !Object.keys(entries).length) return notes;
    const gi = gitInfo(wt);
    if (!gi || gi.top !== wt) return notes;
    const homeReal = real(ctx.home) || ctx.home;
    const hs = (x: string) => homeShort(homeReal, homeShort(ctx.home, x));
    const ex = excludeWritable(gi.common);
    if (!ex.ok) { notes.push(`library skills not added to the worktree: ${REASONS.exclude} (${ex.why})`); return notes; }
    const todo: { rel: string; r: OwnedEntry; content?: string }[] = [];
    for (const [rel, r] of Object.entries(entries)) {
      if (r.kind === 'agent') {
        // 0.27.0: an agent file is copied from the checkout while it is what Longhall wrote there
        const what = `library agent ${rel} not added to the worktree`;
        const fp = folderProblem(wt, dirname(rel) as ProjectAgentDir, hs);
        if (fp) { notes.push(`${what}: ${fp.reason}`); continue; }
        const t = trackedUnder(wt, dirname(rel) as ProjectAgentDir);
        if (t === null || isTracked(t, rel)) { notes.push(`${what}: ${t === null ? REASONS.notGit : REASONS.tracked}`); continue; }
        let exists = false;
        try { lstatSync(join(wt, rel)); exists = true; } catch {}
        if (exists) { notes.push(`${what}: ${REASONS.foreign}`); continue; }
        const content = readText(join(main, rel));
        if (content === null || sha256(content) !== r.contentHash) { notes.push(`${what}: the checkout's file is not the one Longhall wrote - the next deploy adds it`); continue; }
        todo.push({ rel, r, content });
        continue;
      }
      const dir = (rel.startsWith(PROJECT_DIR_CLAUDE + '/') ? PROJECT_DIR_CLAUDE : PROJECT_DIR_AGENTS) as ProjectSkillDir;
      const name = rel.slice(dir.length + 1);
      const abs = join(wt, rel);
      const fp = folderProblem(wt, dir, hs);
      if (fp) { notes.push(`library skill ${rel} not added to the worktree: ${fp.reason}`); continue; }
      const t = trackedUnder(wt, dir);
      if (t === null || isTracked(t, rel)) { notes.push(`library skill ${rel} not added to the worktree: ${t === null ? REASONS.notGit : REASONS.tracked}`); continue; }
      let exists = false;
      try { lstatSync(abs); exists = true; } catch {}
      if (exists) { notes.push(`library skill ${rel} not added to the worktree: ${REASONS.foreign}`); continue; }
      const src = libraryCopyDir(ctx, r.section, name);
      if (!existsSync(src) || filesHash(readDirFiles(src)) !== r.hash) { notes.push(`library skill ${rel} not added to the worktree: Longhall's copy of ${r.section}/${name} is not the one the checkout has - the next deploy adds it`); continue; }
      todo.push({ rel, r });
    }
    if (!todo.length) return notes;
    // the block first (the checkout's lines are there already; this restores them when someone removed them)
    const f = join(gi.common, 'info', 'exclude');
    const cur = readText(f);
    const lines = new Set(excludeBlock(cur).lines);
    for (const x of todo) lines.add(excludeLine(x.rel));
    const next = renderExclude(cur, [...lines]);
    if (next !== (cur ?? '')) atomicWrite(f, next);
    const after: Ownership = JSON.parse(JSON.stringify(own));
    after[wt] ||= {};
    for (const x of todo) after[wt][x.rel] = { ...x.r, at: nowIso() };
    writeOwnership(ctx, after);
    for (const { rel, r, content } of todo) {
      const abs = join(wt, rel);
      const name = rel.split('/').pop()!;
      try {
        mkdirSync(dirname(abs), { recursive: true });
        if (r.kind === 'agent') atomicWrite(abs, content!);
        else if (r.kind === 'link') symlinkSync(libraryCopyDir(ctx, r.section, name), abs, 'dir');
        else writeDirFiles(abs, readDirFiles(libraryCopyDir(ctx, r.section, name)));
      } catch (e: any) { delete after[wt][rel]; notes.push(`library ${r.kind === 'agent' ? 'agent' : 'skill'} ${rel} not added to the worktree: ${e?.message || e}`); }
    }
    writeOwnership(ctx, after);
    const n = Object.keys(after[wt] || {}).length;
    if (n) notes.push(`library ${Object.values(after[wt]).every(x => x.kind === 'agent') ? 'agents' : 'skills'}: ${n} added to the worktree (as in the checkout)`);
  } catch (e: any) { notes.push(`library skills not added to the worktree: ${e?.message || e}`); }
  return notes;
}

// ---------- 0.23.3: replace a hand-made copy of a library skill (contract C1, copy-replace) ----------

/** Why a copy cannot be replaced (the panel shows the text as it is). */
export const COPY_REFUSALS = {
  tracked: 'tracked in git: Longhall never removes tracked files; keep this skill in the repository with the mode Copy in repository instead',
  foreignLink: 'a link Longhall does not own that points outside the library: Longhall never removes it',
  folderLink: 'the skills folder is a link: Longhall never writes through it',
  owned: 'already managed by Longhall: the deploy keeps it up to date',
  missing: 'no such skill folder in the checkout',
  noGit: 'git could not say whether the folder is tracked',
} as const;

/**
 * armory.libraryCopy.replace {project, name, dir, confirm}: a skill folder in a checkout that Longhall did not write
 * (`<checkout>/.claude/skills/<name>` or `.agents/skills/<name>`) is moved out of the way, so that a link-mode binding
 * can put the library version there at the next deploy. Never deletes: the folder (or a link, as a link) is moved
 * into the agent's backups (<stateDir>/armory/backups/<time>/projects/<checkout>/<claude|agents>/<name>). Refused,
 * with nothing changed, when git tracks it, when it is a link Longhall does not own pointing outside Longhall's
 * library copies, when the skills folder (or its parent) is a link, or when Longhall owns the entry already. Without
 * confirm: what would happen (the same checks).
 */
export function replaceLibraryCopy(ctx: NodeCtx, p: { project?: unknown; name?: unknown; dir?: unknown; confirm?: unknown }) {
  const homeReal = real(ctx.home) || ctx.home;
  const hs = (x: string) => homeShort(homeReal, x);
  if (typeof p.project !== 'string' || !p.project) throw new Error('project: the path of a project checkout');
  const name = typeof p.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(p.name) ? p.name : (() => { throw new Error('name: a skill folder name'); })();
  const dirKey = p.dir === 'agents' ? 'agents' : p.dir === undefined || p.dir === null || p.dir === 'claude' ? 'claude' : (() => { throw new Error('dir: claude or agents'); })();
  const dir: ProjectSkillDir = dirKey === 'agents' ? PROJECT_DIR_AGENTS : PROJECT_DIR_CLAUDE;
  const root = real(expandHomeWith(ctx.home, p.project));
  if (!root || !root.startsWith(homeReal + '/') || !existsSync(join(root, '.git'))) throw new Error(`project: ${p.project} is not a git checkout inside the home directory`);
  const abs = join(root, dir, name);
  const ts = nowIso().replace(/[:.]/g, '-');
  const backup = join(real(ctx.stateDir) || ctx.stateDir, 'armory', 'backups', ts, 'projects', safeRel(hs(root)), dirKey, name);
  const base = { node: ctx.name, project: hs(root), dir: dirKey, name, path: hs(abs), backup: hs(backup) };
  const refuse = (refused: string, more: Record<string, unknown> = {}) => ({ ok: true, ...base, refused, tracked: false, link: false, hash: null as string | null, written: false, ...more });
  if (folderProblem(root, dir, hs)) return refuse(COPY_REFUSALS.folderLink);
  let st;
  try { st = lstatSync(abs); } catch { return refuse(COPY_REFUSALS.missing); }
  const tracked = trackedUnder(root, dir);
  if (tracked === null) return refuse(COPY_REFUSALS.noGit);
  const link = st.isSymbolicLink();
  const hash = existsSync(join(abs, 'SKILL.md')) ? filesHash(readDirFiles(abs)) : null;
  if (isTracked(tracked, `${dir}/${name}`)) return refuse(COPY_REFUSALS.tracked, { tracked: true, link, hash });
  const own = readOwnership(ctx);
  if (own?.[root]?.[`${dir}/${name}`]) return refuse(COPY_REFUSALS.owned, { link, hash });
  if (link) {
    const to = real(abs);
    const lib = real(join(ctx.stateDir, 'armory', LIBRARY_DIR));
    if (!to || !lib || !(to === lib || to.startsWith(lib + '/'))) return refuse(COPY_REFUSALS.foreignLink, { link, hash });
  }
  const out = { ok: true, ...base, refused: null, tracked: false, link, hash };
  if (p.confirm !== true) return { ...out, written: false };
  mkdirSync(dirname(backup), { recursive: true });
  try { renameSync(abs, backup); }
  catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    // another file system: copy, check, then remove the original
    if (link) { symlinkSync(readlinkSync(abs), backup); unlinkSync(abs); }
    else { cpSync(abs, backup, { recursive: true, preserveTimestamps: true }); if (filesHash(readDirFiles(backup)) !== hash) throw new Error(`the copy in ${hs(backup)} differs from ${hs(abs)}: nothing was removed`); rmSync(abs, { recursive: true, force: true }); }
  }
  return { ...out, written: true };
}
