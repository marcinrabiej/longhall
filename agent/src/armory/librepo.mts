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
// 0.27.0: each RPC takes kind "agent" (absent = skill): the agent's canon .claude/agents/<name>.md, the files derived
// for Codex (.codex/agents/<name>.toml) and Antigravity (.agents/agents/<name>.md), rendered by the hub, and the agent
// marker .claude/agents/.library.json ({version: 1, agents: {...}}), with every rule above unchanged.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { homeShort, expandHomeWith, nowIso, validName, deepEqual, sha256 } from './util.mjs';
import { readDirFiles, writeDirFiles, atomicWrite, readText, toTreeFile, MAX_FILE } from './fsops.mjs';
import { META_FILE, REPO_MARKER, TreeFile, RepoMarker, RepoMarkerEntry, parseRepoMarker, renderRepoMarker, skillFilesHash, filesHash } from './model.mjs';
import { REPO_AGENT_MARKER, agentCanonFiles, agentFileName, projectAgentDir } from './agentfmt.mjs';
import { WORKTREE_DIR, ensureExcluded, worktreeSlug } from '../worktree.mjs';
import type { NodeCtx } from './inventory.mjs';

export const REPO_SKILLS = '.claude/skills';
/** 0.27.0: the Claude Code agents folder of a repository (the canon AGENT.md is <name>.md there). */
export const REPO_AGENTS = '.claude/agents';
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

/** 0.27.0: the item kind of a repo-mode RPC (absent = skill, the behaviour before 0.27.0). */
function repoKind(k: unknown): 'skill' | 'agent' {
  if (k === undefined || k === null || k === '' || k === 'skill') return 'skill';
  if (k === 'agent') return 'agent';
  throw new Error('kind: skill | agent');
}

// ---------- prepared branches (state file) ----------

export interface PreparedBranch { branch: string; worktree: string; base: string; baseCommit: string; commit: string; skills: Record<string, string>; agents?: Record<string, string>; at: string }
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

export interface BranchInfo { branch: string; worktree: string | null; worktreeExists: boolean; commit: string; merged: boolean; skills: Record<string, string>; agents: Record<string, string> }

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
    const am = parseAgentMarker(await treeText(repo.top, commit, REPO_AGENT_MARKER)).marker;
    const merged = !!baseCommit && (await gitRun(repo.top, ['merge-base', '--is-ancestor', commit, baseCommit])).code === 0;
    const wt = wts.get(branch) || null;
    out.push({ branch, worktree: wt ? hs(ctx, wt) : null, worktreeExists: !!wt && existsSync(wt), commit, merged, skills: Object.fromEntries(Object.entries(mk?.skills || {}).map(([k, v]) => [k, v.hash])), agents: Object.fromEntries(Object.entries(am?.agents || {}).map(([k, v]) => [k, v.hash])) });
  }
  return out;
}

// ---------- 0.27.0: agents (.claude/agents/<name>.md + the derived Codex and Antigravity files) ----------

export interface AgentMarker { version: 1; agents: Record<string, RepoMarkerEntry>; [k: string]: any }
/** The agent marker (.claude/agents/.library.json): null text = none; `error` when Longhall cannot read it. */
export function parseAgentMarker(text: string | null): { marker: AgentMarker | null; error: string | null } {
  if (text === null) return { marker: null, error: null };
  let j: any;
  try { j = JSON.parse(text); } catch (e: any) { return { marker: null, error: `invalid JSON (${e.message})` }; }
  if (!j || typeof j !== 'object' || Array.isArray(j) || j.version !== 1 || !j.agents || typeof j.agents !== 'object' || Array.isArray(j.agents)) return { marker: null, error: 'not {"version": 1, "agents": {...}}' };
  const agents: Record<string, RepoMarkerEntry> = {};
  for (const [k, v] of Object.entries<any>(j.agents)) if (v && typeof v === 'object' && typeof v.hash === 'string') agents[k] = { section: String(v.section ?? ''), name: String(v.name ?? k), hash: v.hash };
  return { marker: { ...j, version: 1, agents }, error: null };
}
/** The agent marker text: keys of `agents` sorted, unknown top-level keys kept, two-space JSON with a final newline. */
export function renderAgentMarker(m: { agents: Record<string, RepoMarkerEntry>; [k: string]: any }): string {
  const agents = Object.fromEntries(Object.keys(m.agents).sort().map(k => [k, { section: m.agents[k].section, name: m.agents[k].name, hash: m.agents[k].hash }]));
  return JSON.stringify({ ...m, version: 1, agents }, null, 2) + '\n';
}
/** The repository paths of one agent: the canon (Claude Code) and the files derived for Codex and Antigravity. */
export const agentPaths = (name: string) => ({
  claude: `${projectAgentDir('claude')}/${agentFileName('claude', name)}`,
  codex: `${projectAgentDir('codex')}/${agentFileName('codex', name)}`,
  antigravity: `${projectAgentDir('antigravity')}/${agentFileName('antigravity', name)}`,
});
/** The library hash of an agent from its Claude Code file text (null = no file). */
const agentHash = (text: string | null) => (text === null ? null : filesHash(agentCanonFiles(text)));
const textHash = (text: string | null) => (text === null ? null : sha256(text));
/** A file of the working tree as text (null = none, a folder, or a link) - never followed outside the checkout. */
function worktreeText(top: string, rel: string): string | null {
  try { const st = lstatSync(join(top, rel)); if (!st.isFile()) return null; } catch { return null; }
  return readText(join(top, rel));
}
const agentName = (n: unknown): string => {
  if (!validName(n)) throw new Error('name: an agent name (letters, digits, . _ -)');
  return n;
};

export interface AgentRepoStatus {
  name: string;
  marker: RepoMarkerEntry | null;
  worktreeMarker: RepoMarkerEntry | null;
  /** library hash of .claude/agents/<name>.md in origin/<default> and in the working tree (null = no file) */
  defaultHash: string | null;
  worktreeHash: string | null;
  /** the files derived for Codex and Antigravity: sha256 of the text (null = no file) */
  derived: Record<'codex' | 'antigravity', { path: string; defaultHash: string | null; worktreeHash: string | null }>;
  branches: { branch: string; worktree: string | null; worktreeExists: boolean; commit: string; merged: boolean; hash: string }[];
}

async function repoStatusAgents(ctx: NodeCtx, p: { project?: unknown; agents?: unknown; fetch?: unknown }) {
  const repo = await openRepo(ctx, p.project);
  if ('refused' in repo) return { node: ctx.name, project: String(p.project), kind: 'agent', ...repo };
  const notes: string[] = [];
  let fetched: boolean | null = null;
  if (p.fetch === true) {
    const f = await gitRun(repo.top, ['fetch', '--quiet', '--no-tags', 'origin'], 60000);
    fetched = f.code === 0;
    if (!fetched) notes.push(`git fetch origin failed: ${firstLine(f.stderr) || `exit ${f.code}`} - the status uses what is known locally`);
  }
  const base = await defaultBase(repo.top);
  if (!base) notes.push(`${repo.short}: ${REFUSALS.noBase} (fetch the repository or set origin/HEAD)`);
  const wtMarker = parseAgentMarker(worktreeText(repo.top, REPO_AGENT_MARKER));
  const dfMarker = base ? parseAgentMarker(await treeText(repo.top, base.commit, REPO_AGENT_MARKER)) : { marker: null, error: null };
  if (wtMarker.error) notes.push(`${REPO_AGENT_MARKER} in the working tree cannot be read: ${wtMarker.error}`);
  if (dfMarker.error) notes.push(`${REPO_AGENT_MARKER} in ${base!.label} cannot be read: ${dfMarker.error}`);
  const requested = Array.isArray(p.agents) ? p.agents.filter(validName).slice(0, 200) as string[] : [];
  const names = [...new Set([...requested, ...Object.keys(dfMarker.marker?.agents || {}), ...Object.keys(wtMarker.marker?.agents || {})])].filter(validName).sort();
  const branches = await preparedBranches(ctx, repo, base?.commit ?? null);
  const head = await gitRun(repo.top, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const agents: AgentRepoStatus[] = [];
  for (const name of names) {
    const ps = agentPaths(name);
    const df = async (rel: string) => (base ? treeText(repo.top, base.commit, rel) : null);
    const derived = {} as AgentRepoStatus['derived'];
    for (const t of ['codex', 'antigravity'] as const) derived[t] = { path: ps[t], defaultHash: textHash(await df(ps[t])), worktreeHash: textHash(worktreeText(repo.top, ps[t])) };
    agents.push({
      name,
      marker: dfMarker.marker?.agents[name] ?? null,
      worktreeMarker: wtMarker.marker?.agents[name] ?? null,
      defaultHash: agentHash(await df(ps.claude)),
      worktreeHash: agentHash(worktreeText(repo.top, ps.claude)),
      derived,
      branches: branches.filter(b => b.agents[name]).map(b => ({ branch: b.branch, worktree: b.worktree, worktreeExists: b.worktreeExists, commit: b.commit, merged: b.merged, hash: b.agents[name] })),
    });
  }
  return {
    ok: true, node: ctx.name, project: repo.short, kind: 'agent', checkoutBranch: head.code === 0 ? head.stdout.trim() : null,
    defaultBranch: base?.branch ?? null, base: base?.label ?? null, baseCommit: base?.commit ?? null, fetched,
    markerError: dfMarker.error, worktreeMarkerError: wtMarker.error, agents, notes,
  };
}

async function repoReadAgent(ctx: NodeCtx, p: { project?: unknown; name?: unknown; from?: unknown }) {
  const name = agentName(p.name);
  const from = p.from === undefined || p.from === 'worktree' ? 'worktree' : p.from === 'default' ? 'default' : null;
  if (!from) throw new Error('from: worktree | default');
  const repo = await openRepo(ctx, p.project);
  if ('refused' in repo) return { node: ctx.name, project: String(p.project), kind: 'agent', name, from, ...repo };
  const rel = agentPaths(name).claude;
  let text: string | null, base: string | null = null, baseCommit: string | null = null;
  if (from === 'worktree') text = worktreeText(repo.top, rel);
  else {
    const b = await defaultBase(repo.top);
    if (!b) return { node: ctx.name, project: repo.short, kind: 'agent', name, from, ...refuse(REFUSALS.noBase, `${repo.short} has no origin/<default> branch known locally`) };
    base = b.label; baseCommit = b.commit;
    text = await treeText(repo.top, b.commit, rel);
  }
  if (text === null) return { node: ctx.name, project: repo.short, kind: 'agent', name, from, base, baseCommit, ...refuse('no such agent', `no ${rel} in ${from === 'worktree' ? `the working tree of ${repo.short}` : base}`) };
  const files = agentCanonFiles(text).map(f => ({ ...f, size: Buffer.byteLength(f.content) }));
  return { ok: true, node: ctx.name, project: repo.short, kind: 'agent', name, from, base, baseCommit, hash: filesHash(files), files };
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
export async function repoStatus(ctx: NodeCtx, p: { project?: unknown; skills?: unknown; agents?: unknown; fetch?: unknown; kind?: unknown }) {
  if (repoKind(p.kind) === 'agent') return repoStatusAgents(ctx, p);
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
export async function repoRead(ctx: NodeCtx, p: { project?: unknown; name?: unknown; from?: unknown; kind?: unknown }) {
  if (repoKind(p.kind) === 'agent') return repoReadAgent(ctx, p);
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

/** 0.27.0: one agent for a repo-mode prepare: its paths (canon + derived) and their text. */
interface WantAgent { name: string; section: string; hash: string; files: { path: string; content: string }[] }

function wantAgents(v: unknown): WantAgent[] {
  if (!Array.isArray(v) || !v.length) throw new Error('agents: [{name, section, hash, files}] (at least one)');
  if (v.length > MAX_SKILLS) throw new Error(`agents: at most ${MAX_SKILLS}`);
  const seen = new Set<string>();
  return v.map((a: any, i: number) => {
    const name = agentName(a?.name);
    if (seen.has(name)) throw new Error(`agents[${i}]: ${name} is listed twice`);
    seen.add(name);
    if (!validName(a?.section)) throw new Error(`agents[${i}]: section: a section name`);
    const allowed = Object.values(agentPaths(name));
    if (!Array.isArray(a.files) || !a.files.length || a.files.length > allowed.length) throw new Error(`agents[${i}]: files: 1 to ${allowed.length} files`);
    const paths = new Set<string>();
    const files = a.files.map((f: any) => {
      const path = String(f?.path || '');
      if (!allowed.includes(path)) throw new Error(`agents[${i}]: bad file path ${JSON.stringify(path)} (one of ${allowed.join(', ')})`);
      if (paths.has(path)) throw new Error(`agents[${i}]: ${path} is listed twice`);
      paths.add(path);
      if (typeof f?.content !== 'string' || (f.encoding !== undefined && f.encoding !== 'utf8')) throw new Error(`agents[${i}]: ${path}: content must be utf8 text`);
      if (Buffer.byteLength(f.content) > MAX_FILE) throw new Error(`agents[${i}]: ${path}: larger than ${MAX_FILE} bytes`);
      return { path, content: f.content as string };
    });
    const canon = files.find((f: { path: string }) => f.path === agentPaths(name).claude);
    let hash: string;
    if (canon) {
      hash = agentHash(canon.content)!;
      if (a.hash !== undefined && a.hash !== hash) throw new Error(`agents[${i}]: hash does not match the files (${String(a.hash).slice(0, 12)} given, ${hash.slice(0, 12)} computed)`);
    } else {
      if (typeof a.hash !== 'string' || !/^[0-9a-f]{64}$/.test(a.hash)) throw new Error(`agents[${i}]: hash: the library hash of the agent (no ${agentPaths(name).claude} to compute it from)`);
      hash = a.hash;
    }
    return { name, section: a.section, hash, files };
  });
}

/** What one prepare writes, per kind: the plan entries, the files, the marker and what may be staged. */
interface PrepareKind {
  label: 'skills' | 'agents';
  markerPath: string;
  /** parsed base marker; error = refused */
  parse(text: string | null): { marker: { [k: string]: any } | null; error: string | null };
  emptyMarker(): any;
  render(m: any): string;
  entries(m: any): Record<string, RepoMarkerEntry>;
  items: { name: string; section: string; hash: string; files: number }[];
  /** per item: what changes against the base */
  diff(top: string, commit: string, i: number): Promise<{ exists: boolean; added: string[]; removed: string[]; changed: string[] }>;
  /** folders (and their parents) that must not be links in the new worktree */
  folders: string[];
  /** writes the files of every item into the worktree; returns the paths to stage and the written files */
  write(wt: string): { stage: string[]; written: string[] };
  /** a staged path that belongs to this prepare */
  allowed(path: string): boolean;
}

function skillKind(want: WantSkill[]): PrepareKind {
  return {
    label: 'skills', markerPath: REPO_MARKER, parse: parseRepoMarker, emptyMarker: () => ({ version: 1, skills: {} }), render: renderRepoMarker, entries: m => m.skills,
    items: want.map(s => ({ name: s.name, section: s.section, hash: s.hash, files: s.files.length })),
    async diff(top, commit, i) { const before = await treeSkill(top, commit, want[i].name); return { exists: !!before, ...diffFiles(before, want[i].files) }; },
    folders: ['.claude', REPO_SKILLS],
    write(wt) {
      const stage: string[] = [];
      for (const s of want) { const d = join(wt, REPO_SKILLS, s.name); rmSync(d, { recursive: true, force: true }); writeDirFiles(d, s.files); stage.push(`${REPO_SKILLS}/${s.name}`); }
      return { stage, written: want.flatMap(s => s.files.map(f => `${REPO_SKILLS}/${s.name}/${f.path}`)) };
    },
    allowed: f => want.some(s => f.startsWith(`${REPO_SKILLS}/${s.name}/`)),
  };
}

function agentKind(want: WantAgent[]): PrepareKind {
  const all = new Set(want.flatMap(a => a.files.map(f => f.path)));
  return {
    label: 'agents', markerPath: REPO_AGENT_MARKER, parse: parseAgentMarker, emptyMarker: () => ({ version: 1, agents: {} }), render: renderAgentMarker, entries: m => m.agents,
    items: want.map(a => ({ name: a.name, section: a.section, hash: a.hash, files: a.files.length })),
    async diff(top, commit, i) {
      const out = { exists: false, added: [] as string[], removed: [] as string[], changed: [] as string[] };
      for (const f of want[i].files) {
        const before = await treeText(top, commit, f.path);
        if (before === null) out.added.push(f.path);
        else { out.exists = true; if (before !== f.content) out.changed.push(f.path); }
      }
      return out;
    },
    folders: [...new Set(want.flatMap(a => a.files.flatMap(f => { const d = dirname(f.path); return [d.split('/')[0], d]; })))],
    write(wt) {
      for (const a of want) for (const f of a.files) { mkdirSync(dirname(join(wt, f.path)), { recursive: true }); atomicWrite(join(wt, f.path), f.content); }
      return { stage: [...all], written: [...all] };
    },
    allowed: f => all.has(f),
  };
}

/**
 * armory.libraryRepo.prepare {project, skills: [{name, section, hash, files}], branch?, confirm?}. Without confirm a
 * dry run (the same checks, nothing written). With confirm: a new worktree under <repo>/.longhall-worktrees/ on a new
 * branch from origin/<default> (no upstream), the skill folders replaced exactly, the marker updated, those paths
 * staged and committed once. Never pushes. Any failure after the worktree exists removes that worktree and the branch
 * this call created, and only those.
 */
export async function repoPrepare(ctx: NodeCtx, p: { project?: unknown; skills?: unknown; agents?: unknown; kind?: unknown; branch?: unknown; confirm?: unknown }, hooks: PrepareHooks = {}) {
  // 0.27.0: kind agent - the same rules, the agent files (.claude/agents/<n>.md and the derived Codex and Antigravity files) and the agent marker
  const K = repoKind(p.kind) === 'agent' ? agentKind(wantAgents(p.agents)) : skillKind(wantSkills(p.skills));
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
  const baseMarkerText = await treeText(repo.top, base.commit, K.markerPath);
  const bm = K.parse(baseMarkerText);
  if (bm.error) return { ...head, branch, ...refuse(REFUSALS.marker, `${K.markerPath} in ${base.label}: ${bm.error}`) };
  const marker: any = bm.marker ? JSON.parse(JSON.stringify(bm.marker)) : K.emptyMarker();
  const plan: { name: string; section: string; hash: string; files: number; change: 'add' | 'update' | 'marker' | 'none'; added: string[]; removed: string[]; changed: string[] }[] = [];
  for (let i = 0; i < K.items.length; i++) {
    const s = K.items[i];
    const { exists, ...d } = await K.diff(repo.top, base.commit, i);
    const entry: RepoMarkerEntry = { section: s.section, name: s.name, hash: s.hash };
    const sameFiles = exists && !d.added.length && !d.removed.length && !d.changed.length;
    const sameEntry = deepEqual((bm.marker ? K.entries(bm.marker)[s.name] : null) ?? null, entry);
    plan.push({ name: s.name, section: s.section, hash: s.hash, files: s.files, change: !exists ? 'add' : !sameFiles ? 'update' : !sameEntry ? 'marker' : 'none', ...d });
    K.entries(marker)[s.name] = entry;
  }
  const info = { ...head, ...(K.label === 'agents' ? { kind: 'agent' } : {}), branch, worktree: wtShort, base: base.label, baseCommit: base.commit, [K.label]: plan };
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
    for (const part of K.folders) {
      try { if (lstatSync(join(wt, part)).isSymbolicLink() || !lstatSync(join(wt, part)).isDirectory()) return await fail(REFUSALS.folderLink, `${part} in ${base.label} is a symbolic link or a file: Longhall never writes through it`); } catch {}
    }
    // a file Longhall writes that is a link (or a folder) in the base: never written through
    for (const rel of K.label === 'agents' ? [...new Set(plan.flatMap(x => [...x.added, ...x.changed]))] : []) {
      try { const st = lstatSync(join(wt, rel)); if (st.isSymbolicLink() || !st.isFile()) return await fail(REFUSALS.folderLink, `${rel} in ${base.label} is a symbolic link or a folder: Longhall never writes through it`); } catch {}
    }
    const w = K.write(wt);
    const paths: string[] = [...w.stage];
    atomicWrite(join(wt, K.markerPath), K.render(marker));
    paths.push(K.markerPath);
    if (hooks.failAt === 'write') throw new Error('injected failure after the files were written');
    const written = [K.markerPath, ...w.written];
    const ign = await gitRun(wt, ['check-ignore', '--', ...written]);
    if (ign.code === 0 && ign.stdout.trim()) return await fail(REFUSALS.ignored, `ignored by the repository's ignore rules: ${ign.stdout.trim().split('\n').slice(0, 5).join(', ')}`);
    const ga = await gitRun(wt, ['add', '-A', '--', ...paths]);
    if (ga.code !== 0) return await fail(REFUSALS.failed, `git add: ${firstLine(ga.stderr)}`);
    const staged = (await gitRun(wt, ['diff', '--cached', '--name-only', '-z'])).stdout.split('\0').filter(Boolean);
    const outside = staged.filter(f => f !== K.markerPath && !K.allowed(f));
    if (outside.length) return await fail(REFUSALS.failed, `unexpected staged paths: ${outside.slice(0, 5).join(', ')}`);
    if (!staged.length) return await fail(REFUSALS.nothing, `nothing to commit against ${base.label}`);
    const ident = (await gitRun(wt, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Longhall', '-c', 'user.email=longhall@localhost'];
    const names = K.items.map(s => s.name);
    const msg = `Update library ${K.label}: ${names.join(', ')}\n\nFrom the library: ${K.items.map(s => `${s.name} (${s.section}, ${s.hash.slice(0, 12)})`).join(', ')}.\n`;
    const c = await gitRun(wt, [...ident, 'commit', '-q', '-m', msg], 120000);
    if (c.code !== 0) return await fail(REFUSALS.failed, `git commit: ${firstLine(c.stderr) || firstLine(c.stdout) || `exit ${c.code}`}`);
    commit = (await gitRun(wt, ['rev-parse', 'HEAD'])).stdout.trim();
    if (hooks.failAt === 'commit') throw new Error('injected failure after the commit');
    const count = (await gitRun(wt, ['rev-list', '--count', `${base.commit}..${commit}`])).stdout.trim();
    if (count !== '1') return await fail(REFUSALS.failed, `expected one commit on top of ${base.label}, found ${count}`);
    const files = (await gitRun(wt, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', commit])).stdout.split('\0').filter(Boolean).sort();
    const hashes = Object.fromEntries(K.items.map(s => [s.name, s.hash]));
    recordBranch(ctx, repo.top, { branch, worktree: wt, base: base.label, baseCommit: base.commit, commit, skills: K.label === 'skills' ? hashes : {}, ...(K.label === 'agents' ? { agents: hashes } : {}), at: nowIso() });
    return { ok: true, ...info, refused: null, dryRun: false, commit, files, message: msg.split('\n')[0], pushed: false };
  } catch (e: any) {
    return fail(REFUSALS.failed, String(e?.message || e));
  }
}
