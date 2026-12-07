// File operations for armories and node-side managed files. Used by the agent (armory.* RPC methods, apply) and by
// the server for an armory on the hub's own disk. Every armory write is confined to the armory root and to the
// writable armory paths (rules/, skills/, settings/, policies/, nodes/, roles/, mcp/, armory.json, members.json and
// the generated team marketplace) - never longhall/, notes/ or .git.
import { readFileSync, writeFileSync, existsSync, statSync, lstatSync, readdirSync, mkdirSync, renameSync, rmSync, realpathSync, chmodSync, copyFileSync } from 'node:fs';
import { join, dirname, relative, isAbsolute, sep } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { ArmoryTree, TreeFile, ARMORY_DIRS, ARMORY_ROOT_FILES, writablePath, filesHash } from './model.mjs';
import { sha256 } from './util.mjs';

export class ArmoryFsError extends Error { constructor(public code: 'PARAMS' | 'NOT_FOUND' | 'FORBIDDEN', message: string) { super(message); } }

const SKIP = (n: string) => n === '.DS_Store' || n.startsWith('._') || n === 'node_modules' || n === '.git';
/** Largest file read from a skill or armory folder (bigger ones are skipped), and the most read in one tree. */
export const MAX_FILE = 1 << 20;
export const MAX_TOTAL = 48 << 20;

function isText(b: Buffer): boolean {
  if (b.includes(0)) return false;
  return Buffer.from(b.toString('utf8'), 'utf8').equals(b);
}

export function toTreeFile(path: string, buf: Buffer, mode?: number): TreeFile {
  const t = isText(buf);
  return { path, encoding: t ? 'utf8' : 'base64', content: t ? buf.toString('utf8') : buf.toString('base64'), size: buf.length, ...(mode && (mode & 0o111) ? { mode: 0o755 } : {}) };
}

export function fileBuffer(f: { content: string; encoding: string }): Buffer {
  return f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8');
}

/** One file a walk found: its path relative to the walk's base, the absolute path and its stat data. */
interface WalkEntry { rel: string; abs: string; size: number; mode: number; sig: string }
/** A stat signature: any change of the content, a replacement or a mode change gives another one. */
const sigOf = (st: { size: number; mtimeMs: number; ctimeMs: number; ino: number; mode: number }) => `${st.size}:${st.mtimeMs}:${st.ctimeMs}:${st.ino}:${st.mode & 0o111 ? 'x' : '-'}`;

/** The files under `dir` as readDirFiles reads them (same skips, symlink rule and budget), without reading any content. */
function walkDirFiles(dir: string, limitRoot: string, out: WalkEntry[], base: string, skipped: string[], budget: { total: number }) {
  let names: string[] = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  let realLimit = limitRoot;
  try { realLimit = realpathSync(limitRoot); } catch {}
  for (const n of names) {
    if (SKIP(n)) continue;
    const p = join(dir, n);
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isSymbolicLink()) {
      let real: string;
      try { real = realpathSync(p); st = statSync(p); } catch { skipped.push(relative(base, p)); continue; }
      if (real !== realLimit && !real.startsWith(realLimit + sep)) { skipped.push(`${relative(base, p)} (symlink outside)`); continue; }
    }
    if (st.isDirectory()) { walkDirFiles(p, limitRoot, out, base, skipped, budget); continue; }
    if (!st.isFile()) continue;
    if (st.size > MAX_FILE || budget.total + st.size > MAX_TOTAL) { skipped.push(`${relative(base, p)} (too large)`); continue; }
    budget.total += st.size;
    out.push({ rel: relative(base, p).split(sep).join('/'), abs: p, size: st.size, mode: st.mode, sig: sigOf(st) });
  }
  return out;
}

/** All files under `dir` (relative paths), following symlinks only when they stay inside `limitRoot`. */
export function readDirFiles(dir: string, limitRoot = dir, out: TreeFile[] = [], base = dir, skipped: string[] = [], budget = { total: 0 }): TreeFile[] {
  for (const e of walkDirFiles(dir, limitRoot, [], base, skipped, budget)) {
    let buf: Buffer;
    try { buf = readFileSync(e.abs); } catch { continue; }
    out.push(toTreeFile(e.rel, buf, e.mode));
  }
  return out;
}

export function hashDir(dir: string): string | null {
  if (!existsSync(dir)) return null;
  return filesHash(readDirFiles(dir));
}

/** Validates an armory root: an absolute existing directory with armory.json. Returns the real path. */
export function armoryRoot(root0: unknown): string {
  const root = typeof root0 === 'string' && root0.startsWith('~/') ? join(homedir(), root0.slice(2)) : root0;
  if (typeof root !== 'string' || !isAbsolute(root)) throw new ArmoryFsError('PARAMS', 'root: an absolute path to an armory checkout');
  let real: string;
  try { real = realpathSync(root); } catch { throw new ArmoryFsError('NOT_FOUND', `no directory ${root}`); }
  if (!existsSync(join(real, 'armory.json'))) throw new ArmoryFsError('FORBIDDEN', `${root} is not an armory (no armory.json)`);
  return real;
}

/** The armory content Longhall uses (rules, skills, roles, policies, settings, mcp, nodes, armory.json, members.json). */
export function readTree(rootIn: string, opts: { all?: boolean } = {}): ArmoryTree {
  const t = readTreeStamped(rootIn, opts);
  return { root: t.root, files: t.files!, skipped: t.skipped };
}

/** The walk of an armory tree: every file readTree returns, with its stat signature (no content read). */
function walkTree(root: string, all: boolean): { entries: { path: string; abs: string; mode: number; sig: string }[]; skipped: string[] } {
  const entries: { path: string; abs: string; mode: number; sig: string }[] = [];
  const skipped: string[] = [];
  const budget = { total: 0 };
  for (const f of ARMORY_ROOT_FILES) {
    const p = join(root, f);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isFile()) entries.push({ path: f, abs: p, mode: 0, sig: sigOf(st) });
  }
  const dirs = all ? [...ARMORY_DIRS, '.claude-plugin', 'plugins'] : ARMORY_DIRS;
  for (const d of dirs) {
    const p = join(root, d);
    if (!existsSync(p)) continue;
    for (const e of walkDirFiles(p, root, [], p, skipped, budget)) entries.push({ path: `${d}/${e.rel}`, abs: e.abs, mode: e.mode, sig: e.sig });
  }
  return { entries, skipped };
}

/** 0.23.3: what the agent last returned per armory root (path -> stat signature and file), for unchanged and delta answers. */
const treeMemo = new Map<string, { stamp: string; files: Map<string, { sig: string; file: TreeFile }> }>();

/**
 * 0.23.3: armory.fs.tree with a fingerprint. `stamp` = a hash over the root and every file's path and stat signature
 * (size, mtime, ctime, inode, executable bit) plus the skipped entries: any change in the tree changes it, and only
 * the stat data is read to compute it. With `since` (the stamp the caller holds):
 * - the same stamp: `{ root, stamp, unchanged: true }` (no file content is read or sent);
 * - the stamp this agent returned last for that root: `{ root, stamp, delta: true, files, removed, skipped }` with only
 *   the new or changed files, the removed paths and every path in the order of a full answer;
 * - anything else (an agent restarted meanwhile, another caller): the full tree with its stamp.
 * Contents of unchanged files are reused from the last answer, so a full answer reads only what changed on disk.
 */
export function readTreeStamped(rootIn: string, opts: { all?: boolean; since?: string | null } = {}): ArmoryTree & { stamp: string; unchanged?: boolean; delta?: boolean; removed?: string[]; paths?: string[] } {
  const root = armoryRoot(rootIn);
  const key = `${root}\0${opts.all ? 'all' : ''}`;
  const { entries, skipped } = walkTree(root, !!opts.all);
  const stamp = sha256(`${root}\n${entries.map(e => `${e.path}\0${e.sig}`).join('\n')}\n${skipped.join('\n')}`);
  const since = typeof opts.since === 'string' && opts.since ? opts.since : null;
  if (since === stamp) return { root, stamp, unchanged: true, files: [], skipped };
  const prev = treeMemo.get(key);
  const next = new Map<string, { sig: string; file: TreeFile }>();
  const files: TreeFile[] = [];
  const changed: TreeFile[] = [];
  for (const e of entries) {
    const old = prev?.files.get(e.path);
    let file: TreeFile;
    if (old && old.sig === e.sig) file = old.file;
    else {
      let buf: Buffer;
      try { buf = readFileSync(e.abs); } catch { continue; }
      file = toTreeFile(e.path, buf, e.mode);
      changed.push(file);
    }
    next.set(e.path, { sig: e.sig, file });
    files.push(file);
  }
  treeMemo.set(key, { stamp, files: next });
  if (since && prev && prev.stamp === since) {
    const removed = [...prev.files.keys()].filter(p => !next.has(p));
    return { root, stamp, delta: true, files: changed, removed, paths: files.map(f => f.path), skipped };
  }
  return { root, files, skipped, stamp };
}

/** Resolves a writable path inside the armory; refuses anything that escapes the root (including through symlinks). */
export function safeArmoryPath(rootIn: string, rel: string): { root: string; abs: string } {
  const root = armoryRoot(rootIn);
  if (!writablePath(rel)) throw new ArmoryFsError('FORBIDDEN', `path ${JSON.stringify(rel)} is not a writable armory path`);
  const abs = join(root, rel);
  // nearest existing ancestor must resolve inside the root
  let probe = dirname(abs);
  while (!existsSync(probe)) probe = dirname(probe);
  const real = realpathSync(probe);
  if (real !== root && !real.startsWith(root + sep)) throw new ArmoryFsError('FORBIDDEN', `path ${rel} escapes the armory`);
  if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) throw new ArmoryFsError('FORBIDDEN', `path ${rel} is a symlink`);
  return { root, abs };
}

export function atomicWrite(path: string, data: Buffer | string, mode?: number) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.longhall-tmp-${process.pid}`;
  writeFileSync(tmp, data);
  if (mode) chmodSync(tmp, mode);
  else if (existsSync(path)) { try { chmodSync(tmp, statSync(path).mode & 0o777); } catch {} }
  renameSync(tmp, path);
}

export function writeArmoryFile(root: string, rel: string, content: string, encoding: 'utf8' | 'base64' = 'utf8', mode?: number): { path: string; bytes: number } {
  const { abs } = safeArmoryPath(root, rel);
  const buf = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');
  atomicWrite(abs, buf, mode);
  return { path: rel, bytes: buf.length };
}

export function removeArmoryPath(root: string, rel: string): { path: string; removed: boolean } {
  const { abs } = safeArmoryPath(root, rel);
  if (!existsSync(abs)) return { path: rel, removed: false };
  const top = rel.split('/');
  // whole directories only for one skill / role / generated marketplace entry, never a top-level directory
  if (statSync(abs).isDirectory() && top.length < 2) throw new ArmoryFsError('FORBIDDEN', `refusing to remove the directory ${rel}`);
  rmSync(abs, { recursive: true, force: true });
  return { path: rel, removed: true };
}

/** Replaces the content of a directory with `files` (files not in the list are removed). */
export function writeDirFiles(dir: string, files: TreeFile[]) {
  mkdirSync(dir, { recursive: true });
  const want = new Set(files.map(f => f.path));
  for (const f of readDirFiles(dir)) if (!want.has(f.path)) rmSync(join(dir, f.path), { force: true });
  for (const f of files) {
    if (f.path.split('/').some(s => s === '..' || s === '') || isAbsolute(f.path)) throw new ArmoryFsError('PARAMS', `bad file path ${f.path}`);
    atomicWrite(join(dir, f.path), fileBuffer(f), f.mode);
  }
  pruneEmptyDirs(dir, dir);
}

function pruneEmptyDirs(dir: string, top: string) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    try { if (lstatSync(p).isDirectory()) pruneEmptyDirs(p, top); } catch {}
  }
  if (dir !== top && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
}

export function copyIntoBackup(src: string, backupDir: string, rel: string) {
  if (!existsSync(src)) return;
  const dst = join(backupDir, rel);
  mkdirSync(dirname(dst), { recursive: true });
  if (statSync(src).isDirectory()) { for (const f of readDirFiles(src)) { mkdirSync(dirname(join(dst, f.path)), { recursive: true }); writeFileSync(join(dst, f.path), fileBuffer(f)); } }
  else copyFileSync(src, dst);
}

export function readText(p: string): string | null { try { return readFileSync(p, 'utf8'); } catch { return null; } }

// ---------- git (hidden layer) ----------

export function git(root: string, args: string[], timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    delete (env as any).CLAUDE_CODE_OAUTH_TOKEN;
    execFile('git', ['-C', root, ...args], { timeout, encoding: 'utf8', env, maxBuffer: 16 << 20 }, (err: any, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || (err ? String(err.message) : '') });
    });
  });
}

/** git status / remote / commit of an armory. commit stages only the given armory paths (writable paths). */
export async function armoryGit(rootIn: string, action: string, p: { message?: string; paths?: string[]; author?: string } = {}) {
  const root = armoryRoot(rootIn);
  const isRepo = existsSync(join(root, '.git'));
  if (!isRepo) return { repo: false, action };
  if (action === 'status') {
    const s = await git(root, ['status', '--porcelain=v1', '--branch']);
    const head = await git(root, ['rev-parse', '--short', 'HEAD']);
    return { repo: true, action, branch: s.stdout.split('\n')[0]?.replace(/^## /, '') || null, head: head.code === 0 ? head.stdout.trim() : null, changes: s.stdout.split('\n').slice(1).filter(Boolean) };
  }
  if (action === 'remote') {
    const r = await git(root, ['remote', 'get-url', 'origin']);
    return { repo: true, action, origin: r.code === 0 ? r.stdout.trim() : null };
  }
  if (action === 'commit') {
    const paths = (p.paths || []).filter(x => writablePath(x));
    if (!paths.length) throw new ArmoryFsError('PARAMS', 'commit: no armory paths');
    const msg = String(p.message || 'Longhall armory change').slice(0, 2000);
    const add = await git(root, ['add', '-A', '--', ...paths]);
    if (add.code !== 0) throw new ArmoryFsError('PARAMS', `git add: ${add.stderr.trim()}`);
    const staged = await git(root, ['diff', '--cached', '--name-only']);
    if (!staged.stdout.trim()) return { repo: true, action, committed: false, reason: 'nothing to commit' };
    // the repo's own identity when it has one, otherwise a neutral Longhall identity
    const ident = (await git(root, ['config', 'user.email'])).code === 0 ? [] : ['-c', 'user.name=Longhall', '-c', 'user.email=longhall@localhost'];
    const args = [...ident, 'commit', '-m', msg, ...(p.author ? ['--author', p.author] : [])];
    const c = await git(root, args);
    if (c.code !== 0) throw new ArmoryFsError('PARAMS', `git commit: ${(c.stderr || c.stdout).trim()}`);
    const head = await git(root, ['rev-parse', '--short', 'HEAD']);
    return { repo: true, action, committed: true, head: head.stdout.trim(), files: staged.stdout.trim().split('\n') };
  }
  throw new ArmoryFsError('PARAMS', 'action: status | remote | commit');
}
