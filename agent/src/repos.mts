// Projects (0.17.0): git repositories on this machine. The hub keeps the registry (a project = its normalized remote);
// the agent scans folders for repositories, clones a project as a background job and keeps the folders the hub derives
// from the registry in agent.json `directories`.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { join, dirname, basename, resolve as resolvePath } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HOME, configPath, expandHome } from './paths.mjs';

/**
 * Normalized identity of a git remote: host/path, lowercase host, no user, port, scheme or ".git".
 *   git@github.com:Acme/App.git, ssh://git@github.com:22/Acme/App, https://github.com/Acme/App/ -> github.com/Acme/App
 * null when the URL is not a remote Longhall can name (a local path, file://, ext::).
 */
export function normalizeRemote(url: string | null | undefined): string | null {
  if (!url) return null;
  let u = url.trim();
  if (!u || u.startsWith('-')) return null;
  let host = '', path = '';
  const std = /^(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(.+)$/i.exec(u);
  // scp-like user@host:path (no scheme; a one-letter "host" would be a Windows drive, a path starting with ":" a helper)
  const scp = /^(?:[^@/\s]+@)?([^:/\s]{2,}):([^:].*)$/.exec(u);
  if (std) { host = std[1]; path = std[2]; }
  else if (scp && !u.includes('://')) { host = scp[1]; path = scp[2]; }
  else return null;
  path = path.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^\/+/, '').replace(/^~/, '');
  if (!host || !path || path.includes('..')) return null;
  return `${host.toLowerCase()}/${path}`;
}

/** A URL Longhall may pass to `git clone`: https://, ssh://, git:// or user@host:path, never an option or a local path. */
export function cloneableUrl(url: string): boolean {
  return typeof url === 'string' && url.length <= 500 && !/[\s'"`$;&|<>\\]/.test(url) && normalizeRemote(url) !== null && !/^ext::|^file:/i.test(url);
}

export interface RepoInfo {
  path: string;
  /** the remote's URL as configured (origin, else the first remote); null = no remote */
  url: string | null;
  /** normalized remote = project id; null = no remote */
  remote: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** changed + untracked files */
  changed: number;
  /** a linked worktree: the main checkout's path */
  worktreeOf: string | null;
  error?: string;
}

const run = (args: string[], cwd: string, timeoutMs = 10e3) => new Promise<string>((res, rej) => {
  execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 4 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
    (e, out, err) => e ? rej(new Error(String(err || e.message).trim().split('\n').pop())) : res(out));
});

/** True for a folder with its own `.git` (directory = main checkout, file = linked worktree or submodule). */
export function isRepo(dir: string): boolean { try { return existsSync(join(dir, '.git')); } catch { return false; } }

/** Reads one repository: remote, branch and status (porcelain v2 header). Never fetches. */
export async function readRepo(path: string): Promise<RepoInfo> {
  const r: RepoInfo = { path, url: null, remote: null, branch: null, upstream: null, ahead: 0, behind: 0, changed: 0, worktreeOf: null };
  try {
    const [remotes, status, common] = await Promise.all([
      // the configured URLs as written (`git remote -v` shows them after url.insteadOf rewriting)
      run(['config', '--get-regexp', '^remote\\..*\\.url$'], path).catch(() => ''),
      run(['status', '--porcelain=v2', '--branch', '--untracked-files=normal'], path),
      run(['rev-parse', '--path-format=absolute', '--git-common-dir'], path).catch(() => ''),
    ]);
    const fetchUrls = remotes.split('\n').map(l => /^remote\.(.+)\.url\s+(\S+)$/.exec(l.trim())).filter(Boolean) as RegExpExecArray[];
    const pick = fetchUrls.find(m => m[1] === 'origin') || fetchUrls[0];
    if (pick) { r.url = pick[2]; r.remote = normalizeRemote(pick[2]); }
    for (const l of status.split('\n')) {
      if (l.startsWith('# branch.head ')) { const h = l.slice(14); r.branch = h === '(detached)' ? null : h; }
      else if (l.startsWith('# branch.upstream ')) r.upstream = l.slice(18);
      else if (l.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(l); if (m) { r.ahead = Number(m[1]); r.behind = Number(m[2]); } }
      else if (l && !l.startsWith('#')) r.changed++;
    }
    // a linked worktree has a .git FILE; its main checkout is the folder of the common git dir (a real path - the scan
    // maps it back to the scanned path, which may go through a symlink such as /var -> /private/var)
    const c = common.trim();
    let gitFile = false;
    try { gitFile = statSync(join(path, '.git')).isFile(); } catch {}
    if (gitFile && c && basename(c) === '.git') r.worktreeOf = dirname(c);
  } catch (e: any) { r.error = e.message; }
  return r;
}

export interface ScanResult { roots: { path: string; exists: boolean }[]; repos: RepoInfo[]; at: string }

/** Repositories directly under each root plus the given paths (registered checkouts anywhere). */
export async function scanRepos(roots: string[], paths: string[] = []): Promise<ScanResult> {
  const want = new Set<string>();
  const rootInfo = roots.map(r => expandHome(r)).map(path => {
    let exists = false;
    try { exists = statSync(path).isDirectory(); } catch {}
    if (exists) {
      if (isRepo(path)) want.add(path);
      try {
        for (const d of readdirSync(path, { withFileTypes: true })) {
          if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
          const p = join(path, d.name);
          if (isRepo(p)) want.add(p);
        }
      } catch {}
    }
    return { path, exists };
  });
  for (const p of paths.map(x => expandHome(x))) if (isRepo(p)) want.add(p);
  const list = [...want].sort();
  const repos: RepoInfo[] = [];
  // a few at a time: two git processes per repository
  for (let i = 0; i < list.length; i += 8) repos.push(...await Promise.all(list.slice(i, i + 8).map(readRepo)));
  const byReal = new Map<string, string>();
  for (const x of repos) { try { byReal.set(realpathSync(x.path), x.path); } catch {} }
  for (const x of repos) if (x.worktreeOf) { let real = x.worktreeOf; try { real = realpathSync(real); } catch {} x.worktreeOf = byReal.get(real) || x.worktreeOf; }
  return { roots: rootInfo, repos, at: new Date().toISOString() };
}

/** A clone target: absolute, inside the home directory (after resolving its existing parent), not existing yet. */
export function cloneTarget(path: string): string {
  if (typeof path !== 'string' || !path.trim()) throw new Error('path: where to clone (e.g. ~/dev/app)');
  const abs = resolvePath(expandHome(path.trim()));
  if (abs.split('/').includes('..') || /[\n\0]/.test(abs)) throw new Error('path: no ".." or control characters');
  const home = realpathSync(HOME);
  let parent = dirname(abs);
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  const realParent = realpathSync(parent);
  if (realParent !== home && !realParent.startsWith(home + '/')) throw new Error(`path: must be inside ${HOME}`);
  if (abs === HOME || abs === home) throw new Error('path: not the home directory itself');
  if (existsSync(abs)) throw new Error(`path: ${abs} already exists`);
  return abs;
}

export interface CloneJob { id: string; url: string; path: string; status: 'running' | 'ok' | 'failed'; startedAt: string; endedAt: string | null; error: string | null; progress: string | null }

/** Clone jobs of this agent (kept for 30 minutes after they end). */
export class CloneJobs {
  private jobs = new Map<string, CloneJob>();
  constructor(private log: (s: string) => void = () => {}, private git = 'git') {}

  list(): CloneJob[] {
    const cut = Date.now() - 30 * 60e3;
    for (const [id, j] of this.jobs) if (j.endedAt && Date.parse(j.endedAt) < cut) this.jobs.delete(id);
    return [...this.jobs.values()];
  }

  start(p: { url: string; path: string }): CloneJob {
    if (!cloneableUrl(p?.url)) throw new Error('url: a git remote (https://, ssh:// or user@host:path)');
    const path = cloneTarget(p.path);
    if (this.list().some(j => j.status === 'running' && j.path === path)) throw new Error(`a clone into ${path} is already running`);
    mkdirSync(dirname(path), { recursive: true });
    const job: CloneJob = { id: randomUUID(), url: p.url, path, status: 'running', startedAt: new Date().toISOString(), endedAt: null, error: null, progress: null };
    this.jobs.set(job.id, job);
    this.log(`projects: clone ${p.url} -> ${path}`);
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20', LC_ALL: 'C' };
    const child = spawn(this.git, ['clone', '--progress', '--', p.url, path], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString();
      err = (err + s).slice(-4000);
      const last = s.split(/[\r\n]/).map(x => x.trim()).filter(Boolean).pop();
      if (last) job.progress = last.slice(0, 160);
    });
    const end = (ok: boolean, msg: string | null) => {
      if (job.status !== 'running') return;
      job.status = ok ? 'ok' : 'failed'; job.endedAt = new Date().toISOString(); job.error = msg; if (ok) job.progress = null;
      this.log(`projects: clone ${path} ${ok ? 'done' : `failed: ${msg}`}`);
    };
    const timer = setTimeout(() => { child.kill('SIGTERM'); end(false, 'timed out after 30 minutes'); }, 30 * 60e3);
    child.on('error', e => { clearTimeout(timer); end(false, e.message); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) end(true, null);
      else end(false, err.split('\n').map(x => x.trim()).filter(l => l && !/^(Cloning into|remote: (Enumerating|Counting|Compressing|Total)|Receiving|Resolving)/.test(l)).slice(-2).join(' ') || `git clone exited with ${code}`);
    });
    return job;
  }
}

/** Folders in agent.json form: under the home directory as ~/..., else absolute; trimmed, unique, at most 200. */
export function normalizeDirectories(list: unknown): string[] {
  if (!Array.isArray(list)) throw new Error('directories: a list of folders');
  const out: string[] = [];
  for (const x of list) {
    if (typeof x !== 'string' || !/^[~/]/.test(x.trim()) || /[\n\0]/.test(x) || x.split('/').includes('..')) throw new Error(`directories: not an absolute folder: ${JSON.stringify(x)}`);
    const abs = expandHome(x.trim()).replace(/\/+$/, '') || '/';
    const short = abs === HOME ? '~' : abs.startsWith(HOME + '/') ? '~' + abs.slice(HOME.length) : abs;
    if (!out.includes(short)) out.push(short);
  }
  if (out.length > 200) throw new Error('directories: at most 200');
  return out;
}

/** Writes `directories` into agent.json (other keys kept, atomic). Returns the expanded list for the running config. */
export function writeDirectories(list: string[], file = configPath()): string[] {
  const dirs = normalizeDirectories(list);
  let raw: any = {};
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e: any) { if (existsSync(file)) throw new Error(`cannot parse ${file}: ${e.message}`); }
  raw.directories = dirs;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
  return dirs.map(d => expandHome(d));
}

/** 0.23.0: the git checkout a directory belongs to (the nearest folder up with .git), null when none (synchronous). */
export function repoRootSync(dir: string | null | undefined): string | null {
  if (!dir) return null;
  let cur = resolvePath(dir);
  for (;;) {
    if (existsSync(join(cur, '.git'))) return cur;
    const up = dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

/**
 * 0.23.0: the project id (normalized remote: origin, else the first remote) of a checkout, read from its git config
 * without running git (a linked worktree's .git file points to the common git dir). null without a usable remote.
 */
export function remoteIdSync(root: string): string | null {
  try {
    let gitDir = join(root, '.git');
    if (statSync(gitDir).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = resolvePath(root, m[1].trim());
      const common = join(gitDir, 'commondir');
      if (existsSync(common)) gitDir = resolvePath(gitDir, readFileSync(common, 'utf8').trim());
    }
    const cfg = readFileSync(join(gitDir, 'config'), 'utf8');
    const urls: [string, string][] = [];
    let remote: string | null = null;
    for (const line of cfg.split(/\r?\n/)) {
      const sec = /^\s*\[\s*remote\s+"([^"]+)"\s*\]/.exec(line);
      if (sec) { remote = sec[1]; continue; }
      if (/^\s*\[/.test(line)) { remote = null; continue; }
      const kv = remote ? /^\s*url\s*=\s*(\S+)\s*$/.exec(line) : null;
      if (kv) urls.push([remote!, kv[1]]);
    }
    const pick = urls.find(u => u[0] === 'origin') || urls[0];
    return pick ? normalizeRemote(pick[1]) : null;
  } catch { return null; }
}

// ---------- local projects (0.23.30): folders without a remote, chosen or created from the panel ----------

const tilde = (abs: string) => abs === HOME ? '~' : abs.startsWith(HOME + '/') ? '~' + abs.slice(HOME.length) : abs;

/** An existing folder inside the home directory (symbolic links resolved for the check); else an error naming why. */
function homeFolder(path: unknown, what = 'path'): string {
  if (typeof path !== 'string' || !path.trim()) throw new Error(`${what}: a folder like ~/dev/app`);
  const abs = resolvePath(expandHome(path.trim()));
  if (/[\n\0]/.test(abs) || path.split('/').includes('..')) throw new Error(`${what}: no ".." or control characters`);
  let real: string;
  try { real = realpathSync(abs); } catch { throw new Error(`${what}: ${tilde(abs)} does not exist`); }
  const home = realpathSync(HOME);
  if (real !== home && !real.startsWith(home + '/')) throw new Error(`${what}: must be inside ${HOME}`);
  if (!statSync(real).isDirectory()) throw new Error(`${what}: ${tilde(abs)} is not a folder`);
  return abs;
}

export interface DirEntry { name: string; path: string; git: boolean }
export interface DirListing { home: string; path: string; parent: string | null; dirs: DirEntry[]; truncated: boolean }
const DIRS_MAX = 500;

/**
 * The folders directly inside a folder of the home directory (default ~), for the panel's folder picker. Hidden folders
 * only on request; paths in ~ form. Read only.
 */
export function listDirs(path: unknown = '~', o: { hidden?: boolean } = {}): DirListing {
  const abs = homeFolder(path === undefined || path === null || path === '' ? '~' : path);
  const dirs: DirEntry[] = [];
  let truncated = false;
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    if (!o.hidden && d.name.startsWith('.')) continue;
    const p = join(abs, d.name);
    let dir = d.isDirectory();
    if (!dir && d.isSymbolicLink()) { try { dir = statSync(p).isDirectory(); } catch {} }
    if (!dir) continue;
    if (dirs.length >= DIRS_MAX) { truncated = true; break; }
    dirs.push({ name: d.name, path: tilde(p), git: isRepo(p) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { home: HOME, path: tilde(abs), parent: abs === HOME ? null : tilde(dirname(abs)), dirs, truncated };
}

/**
 * A new folder for a local project: inside the home directory, parents created as needed (mkdir -p). An existing empty
 * folder is accepted; an existing file or a folder with something in it is refused (choose it as an existing folder).
 * `gitInit` runs `git init` in it (no remote, nothing committed).
 */
export async function makeLocalDir(path: unknown, o: { gitInit?: boolean } = {}): Promise<{ path: string; created: boolean; gitInit: boolean }> {
  if (typeof path !== 'string' || !path.trim()) throw new Error('path: the new folder (e.g. ~/dev/notes)');
  const abs = resolvePath(expandHome(path.trim()));
  if (/[\n\0]/.test(abs) || path.split('/').includes('..')) throw new Error('path: no ".." or control characters');
  if (abs.length > 400) throw new Error('path: too long');
  const home = realpathSync(HOME);
  if (abs === HOME || abs === home) throw new Error('path: not the home directory itself');
  let parent = dirname(abs);
  while (!existsSync(parent) && parent !== dirname(parent)) parent = dirname(parent);
  const realParent = realpathSync(parent);
  if (realParent !== home && !realParent.startsWith(home + '/')) throw new Error(`path: must be inside ${HOME}`);
  let created = false;
  if (existsSync(abs)) {
    if (!statSync(abs).isDirectory()) throw new Error(`path: ${tilde(abs)} exists and is not a folder`);
    if (readdirSync(abs).length) throw new Error(`path: ${tilde(abs)} already exists and is not empty - choose it as an existing folder`);
  } else { mkdirSync(abs, { recursive: true }); created = true; }
  if (o.gitInit && !isRepo(abs)) await run(['init', '-q'], abs);
  return { path: abs, created, gitInit: !!o.gitInit };
}

/**
 * Gives a local project its git remote: `git init` when the folder is not a repository yet, then
 * `git remote add origin <url>`. Nothing is fetched, committed or pushed. An origin that is already the same remote is
 * left as it is; another origin is refused.
 */
export async function addRemote(path: unknown, url: unknown): Promise<{ path: string; url: string; remote: string; initialized: boolean; already: boolean }> {
  if (typeof url !== 'string' || !cloneableUrl(url.trim())) throw new Error('url: a git remote (https://, ssh:// or user@host:path)');
  const u = url.trim();
  const abs = homeFolder(path);
  const remote = normalizeRemote(u)!;
  let initialized = false;
  if (!isRepo(abs)) { await run(['init', '-q'], abs); initialized = true; }
  const cur = (await run(['config', '--get', 'remote.origin.url'], abs).catch(() => '')).trim();
  if (cur) {
    if (normalizeRemote(cur) !== remote) throw new Error(`origin of ${tilde(abs)} is already ${cur}`);
    return { path: abs, url: cur, remote, initialized, already: true };
  }
  await run(['remote', 'add', 'origin', u], abs);
  return { path: abs, url: u, remote, initialized, already: false };
}

/** Whether each folder exists (the hub's local projects). */
export function folderFacts(paths: unknown): { path: string; exists: boolean }[] {
  if (!Array.isArray(paths)) return [];
  return paths.slice(0, 500).map(x => String(x)).map(p => {
    const abs = expandHome(p);
    let exists = false;
    try { exists = statSync(abs).isDirectory(); } catch {}
    return { path: abs, exists };
  });
}
