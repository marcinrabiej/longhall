// Library skills in project repositories, mode "repo" (0.24.1 plan, slice B4). The skill is kept as ordinary files
// committed in the project's repository (.claude/skills/<name>/) next to a marker file .claude/skills/.library.json
// ({version: 1, skills: {<name>: {section, name, hash}}}), so the project works without Longhall. Longhall never writes
// the main checkout: a change in the library becomes a NEW branch in a NEW worktree under <repo>/.longhall-worktrees/,
// started from origin/<default>, with exactly one commit touching only the skill folders and the marker. Never a push,
// never --force, never a checkout, reset, stash or commit in the main checkout or in any existing worktree.
//
// RPCs (feature flag library-repo-copy):
// - armory.libraryRepo.status {project, skills?, fetch?} (read): marker, files and prepared branches per skill;
// - armory.libraryRepo.read {project, name, from} (read): the files of one skill in the working tree or origin/<default>;
// - armory.libraryRepo.prepare {project, skills, branch?, confirm?} (write with confirm; without it a dry run).
// A refusal is a result ({ok: false, refused, detail}), never a half-made worktree or branch.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homeShort, expandHomeWith, nowIso, validName, deepEqual } from './util.mjs';
import { readDirFiles, writeDirFiles, atomicWrite, readText, toTreeFile } from './fsops.mjs';
import { META_FILE, REPO_MARKER, TreeFile, RepoMarker, RepoMarkerEntry, parseRepoMarker, renderRepoMarker, skillFilesHash } from './model.mjs';
import { WORKTREE_DIR, ensureExcluded, worktreeSlug } from '../worktree.mjs';
import type { NodeCtx } from './inventory.mjs';

export const REPO_SKILLS = '.claude/skills';
/** Prepared branches per repository (real path of the main checkout), in the agent's state directory. */
export const REPO_STATE_FILE = 'library-repo.json';
/** Default branch names: longhall/library-<yyyymmdd>-<6 hex>. */
export const BRANCH_PREFIX = 'longhall/library-';
const MAX_SKILLS = 50;
const MAX_FILES = 400;

/** Refusal reasons (exact texts; `detail` carries the specifics). */
export const REFUSALS = {
  notGit: 'not a git repository',
  noBase: 'there is no origin/<default> branch to start from',
  badBranch: 'not a valid branch name',
  branchExists: 'the branch already exists',
  nothing: 'nothing would change: the default branch already has exactly these files and marker',
  worktreeDir: 'the worktree directory cannot be created',
  marker: 'the marker file in the default branch cannot be read',
  folderLink: 'the skills folder is a link in the repository',
  ignored: 'the repository ignores the skill paths',
  failed: 'the branch could not be prepared',
} as const;

type Refusal = { ok: false; refused: string; detail: string };
const refuse = (refused: string, detail: string): Refusal => ({ ok: false, refused, detail });

// ---------- git ----------

function gitEnv() {
  const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  return env;
}
function gitRun(cwd: string, args: string[], timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(res => execFile('git', ['-C', cwd, ...args], { timeout, encoding: 'utf8', env: gitEnv() as any, maxBuffer: 16 << 20 }, (err: any, stdout, stderr) => {
    res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: (stderr || (err ? String(err.message) : '')).trim() });
  }));
}
function gitBuf(cwd: string, args: string[]): Promise<Buffer | null> {
  return new Promise(res => execFile('git', ['-C', cwd, ...args], { timeout: 30000, encoding: 'buffer', env: gitEnv() as any, maxBuffer: 64 << 20 }, (err, stdout) => res(err ? null : stdout)));
}
const firstLine = (s: string) => s.split('\n').map(x => x.trim()).find(Boolean) || '';

/** ~/... for a path under HOME (the real path of HOME too: git reports real paths) */
const hs = (ctx: NodeCtx, p: string) => { let h = ctx.home; try { h = realpathSync(ctx.home); } catch {} return homeShort(h, homeShort(ctx.home, p)); };

const SKIP = (n: string) => n === '.DS_Store' || n.startsWith('._') || n === 'node_modules' || n === '.git';

interface Repo { top: string; common: string; short: string }

/** The project checkout: a directory inside HOME that is the top of a git work tree. */
async function openRepo(ctx: NodeCtx, p: unknown): Promise<Repo | Refusal> {
  if (typeof p !== 'string' || !p) throw new Error('project: the path of the project checkout on this machine');
  const abs = expandHomeWith(ctx.home, p);
  let real: string;
  try { real = realpathSync(abs); } catch { return refuse(REFUSALS.notGit, `no directory ${p}`); }
  const home = existsSync(ctx.home) ? realpathSync(ctx.home) : ctx.home;
  if (!real.startsWith(home + '/')) throw new Error(`project: ${p} is not inside the home directory`);
  const short = homeShort(home, real);
  if (!statSync(real).isDirectory()) return refuse(REFUSALS.notGit, `${short} is not a directory`);
  const r = await gitRun(real, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir']);
  if (r.code !== 0) return refuse(REFUSALS.notGit, `${short} is not a git checkout`);
  const [top0, common0] = r.stdout.split('\n').map(x => x.trim());
  let top = '', common = '';
  try { top = realpathSync(top0); common = realpathSync(common0); } catch { return refuse(REFUSALS.notGit, `${short}: git did not name its work tree`); }
  if (top !== real) return refuse(REFUSALS.notGit, `${short} is not the top of a git checkout (${homeShort(home, top)} is)`);
  return { top, common, short };
}

/** origin/<default>: origin/HEAD when it is set, else origin/main, origin/master (as known locally). */
async function defaultBase(top: string): Promise<{ branch: string; label: string; commit: string } | null> {
  const cands: string[] = [];
  const h = await gitRun(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  if (h.code === 0 && h.stdout.trim().startsWith('refs/remotes/origin/')) cands.push(h.stdout.trim().slice('refs/remotes/origin/'.length));
  cands.push('main', 'master');
  for (const b of cands) {
    const c = await gitRun(top, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}^{commit}`]);
    if (c.code === 0 && c.stdout.trim()) return { branch: b, label: `origin/${b}`, commit: c.stdout.trim() };
  }
  return null;
}

/** The files of one skill in a commit (null = no such folder). Symbolic links and submodules are left out. */
async function treeSkill(top: string, commit: string, name: string): Promise<TreeFile[] | null> {
  const prefix = `${REPO_SKILLS}/${name}/`;
  const ls = await gitRun(top, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', prefix]);
  if (ls.code !== 0) return null;
  const out: TreeFile[] = [];
  let any = false;
  for (const e of ls.stdout.split('\0').filter(Boolean)) {
    const tab = e.indexOf('\t');
    const [mode, type, sha] = e.slice(0, tab).split(' ');
    const path = e.slice(tab + 1);
    if (!path.startsWith(prefix)) continue;
    any = true;
    const rel = path.slice(prefix.length);
    if (type !== 'blob' || mode === '120000' || rel.split('/').some(SKIP) || rel === META_FILE) continue;
    const buf = await gitBuf(top, ['cat-file', 'blob', sha]);
    if (!buf) continue;
    out.push(toTreeFile(rel, buf, mode === '100755' ? 0o755 : undefined));
  }
  return any ? out.sort((a, b) => a.path.localeCompare(b.path)) : null;
}

async function treeText(top: string, commit: string, path: string): Promise<string | null> {
  const b = await gitBuf(top, ['cat-file', 'blob', `${commit}:${path}`]);
  return b ? b.toString('utf8') : null;
}

/** The files of one skill in the working tree (null = no such folder), without the armory metadata file. */
function worktreeSkill(top: string, name: string): TreeFile[] | null {
  const d = join(top, REPO_SKILLS, name);
  if (!existsSync(d)) return null;
  return readDirFiles(d).filter(f => f.path !== META_FILE);
}

const skillName = (n: unknown): string => {
  if (!validName(n)) throw new Error('name: a skill name (letters, digits, . _ -)');
  return n;
};

// ---------- prepared branches (state file) ----------

export interface PreparedBranch { branch: string; worktree: string; base: string; baseCommit: string; commit: string; skills: Record<string, string>; at: string }
const statePath = (ctx: NodeCtx) => join(ctx.stateDir, 'armory', REPO_STATE_FILE);
function readState(ctx: NodeCtx): Record<string, PreparedBranch[]> {
  const t = readText(statePath(ctx));
  if (t === null) return {};
  try { const j = JSON.parse(t); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
function recordBranch(ctx: NodeCtx, top: string, b: PreparedBranch) {
  const s = readState(ctx);
  s[top] = [...(Array.isArray(s[top]) ? s[top] : []).filter(x => x?.branch !== b.branch), b];
  mkdirSync(dirname(statePath(ctx)), { recursive: true, mode: 0o700 });
  atomicWrite(statePath(ctx), JSON.stringify(s, null, 2) + '\n', 0o600);
}

/** Work trees of the repository by branch (refs/heads/<b> -> path). */
async function worktreesByBranch(top: string): Promise<Map<string, string>> {
  const r = await gitRun(top, ['worktree', 'list', '--porcelain']);
  const out = new Map<string, string>();
  for (const block of r.stdout.split('\n\n')) {
    const lines = block.split('\n');
    const w = lines.find(l => l.startsWith('worktree '));
    const b = lines.find(l => l.startsWith('branch refs/heads/'));
    if (w && b) out.set(b.slice('branch refs/heads/'.length).trim(), w.slice(9).trim());
  }
  return out;
}

export interface BranchInfo { branch: string; worktree: string | null; worktreeExists: boolean; commit: string; merged: boolean; skills: Record<string, string> }

/** Branches Longhall prepared in this repository (recorded, plus any refs/heads/longhall/library-*) that still exist. */
async function preparedBranches(ctx: NodeCtx, repo: Repo, baseCommit: string | null): Promise<BranchInfo[]> {
  const names = new Set<string>((readState(ctx)[repo.top] || []).map(x => x?.branch).filter((x): x is string => typeof x === 'string'));
  const fe = await gitRun(repo.top, ['for-each-ref', '--format=%(refname)', `refs/heads/${BRANCH_PREFIX.slice(0, BRANCH_PREFIX.indexOf('/') + 1)}`]);
  for (const l of fe.stdout.split('\n').map(x => x.trim()).filter(Boolean)) if (l.startsWith(`refs/heads/${BRANCH_PREFIX}`)) names.add(l.slice('refs/heads/'.length));
  const wts = await worktreesByBranch(repo.top);
  const out: BranchInfo[] = [];
  for (const branch of [...names].sort()) {
    const c = await gitRun(repo.top, ['rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`]);
    if (c.code !== 0) continue;
    const commit = c.stdout.trim();
    const mk = parseRepoMarker(await treeText(repo.top, commit, REPO_MARKER)).marker;
    const merged = !!baseCommit && (await gitRun(repo.top, ['merge-base', '--is-ancestor', commit, baseCommit])).code === 0;
    const wt = wts.get(branch) || null;
    out.push({ branch, worktree: wt ? hs(ctx, wt) : null, worktreeExists: !!wt && existsSync(wt), commit, merged, skills: Object.fromEntries(Object.entries(mk?.skills || {}).map(([k, v]) => [k, v.hash])) });
  }
  return out;
}

// ---------- status ----------

export interface SkillRepoStatus {
  name: string;
  /** the marker entry in origin/<default> and in the working tree (null = none) */
  marker: RepoMarkerEntry | null;
  worktreeMarker: RepoMarkerEntry | null;
  /** skill file hashes (null = no such folder) and file counts */
  defaultHash: string | null;
  defaultFiles: number;
  worktreeHash: string | null;
  worktreeFiles: number;
  /** prepared branches whose marker lists this skill: the hash recorded there */
  branches: { branch: string; worktree: string | null; worktreeExists: boolean; commit: string; merged: boolean; hash: string }[];
}

/** armory.libraryRepo.status {project, skills?, fetch?}: read-only. */
export async function repoStatus(ctx: NodeCtx, p: { project?: unknown; skills?: unknown; fetch?: unknown }) {
  const repo = await openRepo(ctx, p.project);
  if ('refused' in repo) return { node: ctx.name, project: String(p.project), ...repo };
  const notes: string[] = [];
  let fetched: boolean | null = null;
  if (p.fetch === true) {
    const f = await gitRun(repo.top, ['fetch', '--quiet', '--no-tags', 'origin'], 60000);
    fetched = f.code === 0;
    if (!fetched) notes.push(`git fetch origin failed: ${firstLine(f.stderr) || `exit ${f.code}`} - the status uses what is known locally`);
  }
  const base = await defaultBase(repo.top);
  if (!base) notes.push(`${repo.short}: ${REFUSALS.noBase} (fetch the repository or set origin/HEAD)`);
  const wtText = readText(join(repo.top, REPO_MARKER));
  const wtMarker = parseRepoMarker(wtText);
  const dfMarker = base ? parseRepoMarker(await treeText(repo.top, base.commit, REPO_MARKER)) : { marker: null, error: null };
  if (wtMarker.error) notes.push(`${REPO_MARKER} in the working tree cannot be read: ${wtMarker.error}`);
  if (dfMarker.error) notes.push(`${REPO_MARKER} in ${base!.label} cannot be read: ${dfMarker.error}`);
  const requested = Array.isArray(p.skills) ? p.skills.filter(validName).slice(0, 200) as string[] : [];
  const names = [...new Set([...requested, ...Object.keys(dfMarker.marker?.skills || {}), ...Object.keys(wtMarker.marker?.skills || {})])].filter(validName).sort();
  const branches = await preparedBranches(ctx, repo, base?.commit ?? null);
  const head = await gitRun(repo.top, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const skills: SkillRepoStatus[] = [];
  for (const name of names) {
    const df = base ? await treeSkill(repo.top, base.commit, name) : null;
    const wt = worktreeSkill(repo.top, name);
    skills.push({
      name,
      marker: dfMarker.marker?.skills[name] ?? null,
      worktreeMarker: wtMarker.marker?.skills[name] ?? null,
      defaultHash: df ? skillFilesHash(df) : null, defaultFiles: df?.length ?? 0,
      worktreeHash: wt ? skillFilesHash(wt) : null, worktreeFiles: wt?.length ?? 0,
      branches: branches.filter(b => b.skills[name]).map(b => ({ branch: b.branch, worktree: b.worktree, worktreeExists: b.worktreeExists, commit: b.commit, merged: b.merged, hash: b.skills[name] })),
    });
  }
  return {
    ok: true, node: ctx.name, project: repo.short, checkoutBranch: head.code === 0 ? head.stdout.trim() : null,
    defaultBranch: base?.branch ?? null, base: base?.label ?? null, baseCommit: base?.commit ?? null, fetched,
    markerError: dfMarker.error, worktreeMarkerError: wtMarker.error, skills, notes,
  };
}

/** armory.libraryRepo.read {project, name, from: "worktree" | "default"}: the files of one skill (read-only). */
export async function repoRead(ctx: NodeCtx, p: { project?: unknown; name?: unknown; from?: unknown }) {
  const name = skillName(p.name);
  const from = p.from === undefined || p.from === 'worktree' ? 'worktree' : p.from === 'default' ? 'default' : null;
  if (!from) throw new Error('from: worktree | default');
  const repo = await openRepo(ctx, p.project);
  if ('refused' in repo) return { node: ctx.name, project: String(p.project), name, from, ...repo };
  let files: TreeFile[] | null, base: string | null = null, baseCommit: string | null = null;
  if (from === 'worktree') files = worktreeSkill(repo.top, name);
  else {
    const b = await defaultBase(repo.top);
    if (!b) return { node: ctx.name, project: repo.short, name, from, ...refuse(REFUSALS.noBase, `${repo.short} has no origin/<default> branch known locally`) };
    base = b.label; baseCommit = b.commit;
    files = await treeSkill(repo.top, b.commit, name);
  }
  if (!files || !files.length) return { node: ctx.name, project: repo.short, name, from, base, baseCommit, ...refuse('no such skill', `no ${REPO_SKILLS}/${name} in ${from === 'worktree' ? `the working tree of ${repo.short}` : base}`) };
  return { ok: true, node: ctx.name, project: repo.short, name, from, base, baseCommit, hash: skillFilesHash(files), files };
}

// ---------- prepare ----------

interface WantSkill { name: string; section: string; hash: string; files: TreeFile[] }

function wantSkills(v: unknown): WantSkill[] {
  if (!Array.isArray(v) || !v.length) throw new Error('skills: [{name, section, hash, files}] (at least one)');
  if (v.length > MAX_SKILLS) throw new Error(`skills: at most ${MAX_SKILLS}`);
  const seen = new Set<string>();
  return v.map((s: any, i: number) => {
    const name = skillName(s?.name);
    if (seen.has(name)) throw new Error(`skills[${i}]: ${name} is listed twice`);
    seen.add(name);
    if (!validName(s?.section)) throw new Error(`skills[${i}]: section: a section name`);
    if (!Array.isArray(s.files) || !s.files.length || s.files.length > MAX_FILES) throw new Error(`skills[${i}]: files: 1 to ${MAX_FILES} files`);
    const files: TreeFile[] = s.files.map((f: any) => {
      const path = String(f?.path || '');
      if (!path || isAbsolute(path) || path.split('/').some((x: string) => x === '' || x === '.' || x === '..' || SKIP(x))) throw new Error(`skills[${i}]: bad file path ${JSON.stringify(path)}`);
      const content = String(f?.content ?? '');
      const encoding = f?.encoding === 'base64' ? 'base64' : 'utf8';
      return { path, content, encoding, size: encoding === 'base64' ? Buffer.from(content, 'base64').length : Buffer.byteLength(content), ...(f?.mode === 0o755 ? { mode: 0o755 } : {}) } as TreeFile;
    }).filter((f: TreeFile) => f.path !== META_FILE);
    if (!files.some(f => f.path === 'SKILL.md')) throw new Error(`skills[${i}]: a skill needs SKILL.md`);
    const hash = skillFilesHash(files);
    if (s.hash !== undefined && s.hash !== hash) throw new Error(`skills[${i}]: hash does not match the files (${String(s.hash).slice(0, 12)} given, ${hash.slice(0, 12)} computed)`);
    return { name, section: s.section, hash, files };
  });
}

/** What a prepared commit changes in one skill folder, against origin/<default>. */
function diffFiles(before: TreeFile[] | null, after: TreeFile[]) {
  const key = (f: TreeFile) => `${f.encoding === 'base64' ? Buffer.from(f.content, 'base64').toString('base64') : Buffer.from(f.content, 'utf8').toString('base64')}:${f.mode === 0o755 ? 'x' : ''}`;
  const b = new Map((before || []).map(f => [f.path, key(f)]));
  const a = new Map(after.map(f => [f.path, key(f)]));
  return {
    added: [...a.keys()].filter(p => !b.has(p)).sort(),
    removed: [...b.keys()].filter(p => !a.has(p)).sort(),
    changed: [...a.keys()].filter(p => b.has(p) && b.get(p) !== a.get(p)).sort(),
  };
}

const today = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');

/** Test seam: a failure injected after the worktree exists (`worktree`), after the files are written (`write`) or after the commit (`commit`). */
export interface PrepareHooks { failAt?: 'worktree' | 'write' | 'commit' }

/**
 * armory.libraryRepo.prepare {project, skills: [{name, section, hash, files}], branch?, confirm?}. Without confirm a
 * dry run (the same checks, nothing written). With confirm: a new worktree under <repo>/.longhall-worktrees/ on a new
 * branch from origin/<default> (no upstream), the skill folders replaced exactly, the marker updated, those paths
 * staged and committed once. Never pushes. Any failure after the worktree exists removes that worktree and the branch
 * this call created, and only those.
 */
export async function repoPrepare(ctx: NodeCtx, p: { project?: unknown; skills?: unknown; branch?: unknown; confirm?: unknown }, hooks: PrepareHooks = {}) {
  const want = wantSkills(p.skills);
  const dry = p.confirm !== true;
  const head = { node: ctx.name, project: String(p.project), dryRun: dry };
  const repo = await openRepo(ctx, p.project);
  if ('refused' in repo) return { ...head, ...repo };
  head.project = repo.short;
  const base = await defaultBase(repo.top);
  if (!base) return { ...head, ...refuse(REFUSALS.noBase, `${repo.short} has no origin/<default> branch known locally (fetch the repository or set origin/HEAD)`) };
  const branch = p.branch === undefined || p.branch === null || p.branch === '' ? `${BRANCH_PREFIX}${today()}-${randomBytes(3).toString('hex')}` : String(p.branch);
  const fmt = await gitRun(repo.top, ['check-ref-format', '--branch', branch]);
  if (branch.startsWith('-') || branch.length > 120 || fmt.code !== 0) return { ...head, branch, ...refuse(REFUSALS.badBranch, `${JSON.stringify(branch)} is not a valid branch name`) };
  if ((await gitRun(repo.top, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0) return { ...head, branch, ...refuse(REFUSALS.branchExists, `the branch ${branch} already exists in ${repo.short}`) };
  const parent = join(repo.top, WORKTREE_DIR);
  const wt = join(parent, worktreeSlug(branch.split('/').pop() || branch));
  const wtShort = hs(ctx, wt);
  try { const st = lstatSync(parent); if (!st.isDirectory()) return { ...head, branch, worktree: wtShort, ...refuse(REFUSALS.worktreeDir, `${hs(ctx, parent)} is ${st.isSymbolicLink() ? 'a symbolic link' : 'not a folder'}`) }; } catch {}
  if (existsSync(wt) || (() => { try { lstatSync(wt); return true; } catch { return false; } })()) return { ...head, branch, worktree: wtShort, ...refuse(REFUSALS.worktreeDir, `${wtShort} exists already`) };
  // the base: marker and files as they are in origin/<default>
  const baseMarkerText = await treeText(repo.top, base.commit, REPO_MARKER);
  const bm = parseRepoMarker(baseMarkerText);
  if (bm.error) return { ...head, branch, ...refuse(REFUSALS.marker, `${REPO_MARKER} in ${base.label}: ${bm.error}`) };
  const marker: RepoMarker = bm.marker ? JSON.parse(JSON.stringify(bm.marker)) : { version: 1, skills: {} };
  const plan: { name: string; section: string; hash: string; files: number; change: 'add' | 'update' | 'marker' | 'none'; added: string[]; removed: string[]; changed: string[] }[] = [];
  for (const s of want) {
    const before = await treeSkill(repo.top, base.commit, s.name);
    const d = diffFiles(before, s.files);
    const entry: RepoMarkerEntry = { section: s.section, name: s.name, hash: s.hash };
    const sameFiles = !!before && !d.added.length && !d.removed.length && !d.changed.length;
    const sameEntry = deepEqual(bm.marker?.skills[s.name] ?? null, entry);
    plan.push({ name: s.name, section: s.section, hash: s.hash, files: s.files.length, change: !before ? 'add' : !sameFiles ? 'update' : !sameEntry ? 'marker' : 'none', ...d });
    marker.skills[s.name] = entry;
  }
  const info = { ...head, branch, worktree: wtShort, base: base.label, baseCommit: base.commit, skills: plan };
  if (plan.every(x => x.change === 'none')) return { ...info, ...refuse(REFUSALS.nothing, `${base.label} already has ${plan.map(x => x.name).join(', ')} as in the library, with the same marker`) };
  if (dry) return { ok: true, ...info, refused: null };

  // ---- write: everything below happens in the new worktree only ----
  ensureExcluded(repo.common);
  try { mkdirSync(parent, { recursive: true }); } catch (e: any) { return { ...info, ...refuse(REFUSALS.worktreeDir, `${hs(ctx, parent)}: ${e?.message || e}`) }; }
  const add = await gitRun(repo.top, ['worktree', 'add', '--no-track', '-b', branch, wt, base.commit], 120000);
  let commit: string | null = null;
  const cleanup = async (): Promise<string[]> => {
    const left: string[] = [];
    // the worktree's admin folder (<common>/worktrees/<id>), read from its .git file before the folder goes
    let admin: string | null = null;
    try { const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(wt, '.git'), 'utf8')); if (m) admin = realpathSync(resolve(wt, m[1].trim())); } catch {}
    if (wt.startsWith(parent + '/') && existsSync(wt)) { try { rmSync(wt, { recursive: true, force: true }); } catch (e: any) { left.push(`${wtShort}: ${e?.message || e}`); } }
    if (admin && admin.startsWith(join(repo.common, 'worktrees') + '/')) { try { rmSync(admin, { recursive: true, force: true }); } catch (e: any) { left.push(`${admin}: ${e?.message || e}`); } }
    // the branch only while it still points where this call left it
    const cur = await gitRun(repo.top, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
    const sha = cur.stdout.trim();
    if (cur.code === 0 && (sha === base.commit || sha === commit)) {
      const d = await gitRun(repo.top, ['update-ref', '-d', `refs/heads/${branch}`, sha]);
      if (d.code !== 0) left.push(`branch ${branch}: ${firstLine(d.stderr)}`);
    } else if (cur.code === 0) left.push(`branch ${branch} moved to ${sha.slice(0, 12)}: left as it is`);
    return left;
  };
  const fail = async (refused: string, detail: string) => {
    const left = await cleanup();
    return { ...info, ...refuse(refused, detail), cleanup: left.length ? { complete: false, left } : { complete: true, left: [] } };
  };
  if (add.code !== 0) return fail(REFUSALS.worktreeDir, `git worktree add: ${firstLine(add.stderr) || `exit ${add.code}`}`);
  try {
    if (hooks.failAt === 'worktree') throw new Error('injected failure after the worktree was created');
    for (const part of ['.claude', REPO_SKILLS]) {
      try { if (lstatSync(join(wt, part)).isSymbolicLink() || !lstatSync(join(wt, part)).isDirectory()) return await fail(REFUSALS.folderLink, `${part} in ${base.label} is a symbolic link or a file: Longhall never writes through it`); } catch {}
    }
    const paths: string[] = [];
    for (const s of want) {
      const d = join(wt, REPO_SKILLS, s.name);
      rmSync(d, { recursive: true, force: true });
      writeDirFiles(d, s.files);
      paths.push(`${REPO_SKILLS}/${s.name}`);
    }
    atomicWrite(join(wt, REPO_MARKER), renderRepoMarker(marker));
    paths.push(REPO_MARKER);
    if (hooks.failAt === 'write') throw new Error('injected failure after the files were written');
    const written = [REPO_MARKER, ...want.flatMap(s => s.files.map(f => `${REPO_SKILLS}/${s.name}/${f.path}`))];
    const ign = await gitRun(wt, ['check-ignore', '--', ...written]);
    if (ign.code === 0 && ign.stdout.trim()) return await fail(REFUSALS.ignored, `ignored by the repository's ignore rules: ${ign.stdout.trim().split('\n').slice(0, 5).join(', ')}`);
    const ga = await gitRun(wt, ['add', '-A', '--', ...paths]);
    if (ga.code !== 0) return await fail(REFUSALS.failed, `git add: ${firstLine(ga.stderr)}`);
    const staged = (await gitRun(wt, ['diff', '--cached', '--name-only', '-z'])).stdout.split('\0').filter(Boolean);
    const outside = staged.filter(f => f !== REPO_MARKER && !want.some(s => f.startsWith(`${REPO_SKILLS}/${s.name}/`)));
    if (outside.length) return await fail(REFUSALS.failed, `unexpected staged paths: ${outside.slice(0, 5).join(', ')}`);
    if (!staged.length) return await fail(REFUSALS.nothing, `nothing to commit against ${base.label}`);
    const ident = (await gitRun(wt, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Longhall', '-c', 'user.email=longhall@localhost'];
    const names = want.map(s => s.name);
    const msg = `Update library skills: ${names.join(', ')}\n\nFrom the library: ${want.map(s => `${s.name} (${s.section}, ${s.hash.slice(0, 12)})`).join(', ')}.\n`;
    const c = await gitRun(wt, [...ident, 'commit', '-q', '-m', msg], 120000);
    if (c.code !== 0) return await fail(REFUSALS.failed, `git commit: ${firstLine(c.stderr) || firstLine(c.stdout) || `exit ${c.code}`}`);
    commit = (await gitRun(wt, ['rev-parse', 'HEAD'])).stdout.trim();
    if (hooks.failAt === 'commit') throw new Error('injected failure after the commit');
    const count = (await gitRun(wt, ['rev-list', '--count', `${base.commit}..${commit}`])).stdout.trim();
    if (count !== '1') return await fail(REFUSALS.failed, `expected one commit on top of ${base.label}, found ${count}`);
    const files = (await gitRun(wt, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commit])).stdout.split('\0').filter(Boolean).sort();
    recordBranch(ctx, repo.top, { branch, worktree: wt, base: base.label, baseCommit: base.commit, commit, skills: Object.fromEntries(want.map(s => [s.name, s.hash])), at: nowIso() });
    return { ok: true, ...info, refused: null, dryRun: false, commit, files, message: msg.split('\n')[0], pushed: false };
  } catch (e: any) {
    return fail(REFUSALS.failed, String(e?.message || e));
  }
}
