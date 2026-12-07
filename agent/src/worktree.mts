// Git worktrees for Longhall sessions (e.g. Builder): `git worktree add --detach` in <repo>/.longhall-worktrees/<name>, so the
// session does not disturb other sessions working in the same repo directory. The `.longhall-worktrees/` entry goes to
// <git-common-dir>/info/exclude (local, no change to tracked files), so the directory does not show up in `git status`.
// The built-in `claude --worktree` was rejected (2.1.316): it needs previously accepted folder trust, creates
// `.claude/worktrees/<name>` on a `worktree-<name>` branch (locked, visible as `?? .claude/`) and moves the session cwd,
// none of which can be controlled from a recipe (path, base, cleanup, --resume).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, isAbsolute, resolve, dirname } from 'node:path';

export const WORKTREE_DIR = '.longhall-worktrees';

export function git(cwd: string, args: string[], timeout = 30000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(res => {
    execFile('git', args, { cwd, timeout, encoding: 'utf8', maxBuffer: 16 << 20 }, (err: any, stdout, stderr) => {
      res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: (stdout || '').trim(), stderr: (stderr || (err && !stdout ? String(err.message) : '')).trim() });
    });
  });
}

export function worktreeSlug(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0142/g, 'l')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'session';
}

export interface WorktreeInfo {
  /** session working directory (in the worktree, keeping the subdirectory the session started from) */
  cwd: string;
  /** worktree root */
  root: string;
  /** main repo root */
  repo: string;
  /** base commit (full sha) and base ref name */
  base: string;
  baseRef: string;
  createdAt: string;
}

/** Creates a worktree on a detached HEAD (the role creates its own branch). Throws when cwd is not in a git repo. */
export async function createWorktree(cwd: string, name: string, baseRef = 'HEAD'): Promise<WorktreeInfo> {
  const top = await git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0 || !top.stdout) throw new Error(`${cwd} is not in a git repository`);
  const repo = top.stdout;
  if (repo.split('/').includes(WORKTREE_DIR)) throw new Error(`${cwd} is already inside a Longhall worktree`);
  const base = await git(repo, ['rev-parse', '--verify', `${baseRef}^{commit}`]);
  if (base.code !== 0) throw new Error(`no base commit ${baseRef} (empty repo?)`);
  const common = await git(repo, ['rev-parse', '--git-common-dir']);
  const commonDir = isAbsolute(common.stdout) ? common.stdout : resolve(repo, common.stdout);
  ensureExcluded(commonDir);
  const slug = worktreeSlug(name);
  let root = join(repo, WORKTREE_DIR, slug);
  for (let i = 2; existsSync(root); i++) root = join(repo, WORKTREE_DIR, `${slug}-${i}`);
  mkdirSync(dirname(root), { recursive: true });
  const add = await git(repo, ['worktree', 'add', '--detach', root, base.stdout], 120000);
  if (add.code !== 0) throw new Error(`git worktree add: ${add.stderr || add.stdout}`);
  // repo subdirectory the session started from (git reports it relative to the root, avoiding /var -> /private/var symlink issues)
  const rel = (await git(cwd, ['rev-parse', '--show-prefix'])).stdout.replace(/\/+$/, '');
  return { cwd: rel ? join(root, rel) : root, root, repo, base: base.stdout, baseRef, createdAt: new Date().toISOString() };
}

/** Adds /.longhall-worktrees/ to <git-common-dir>/info/exclude once (local, never a tracked file). */
export function ensureExcluded(commonDir: string) {
  const f = join(commonDir, 'info', 'exclude');
  let cur = '';
  try { cur = readFileSync(f, 'utf8'); } catch {}
  if (cur.split('\n').some(l => l.trim() === `${WORKTREE_DIR}/` || l.trim() === `/${WORKTREE_DIR}/`)) return;
  mkdirSync(join(commonDir, 'info'), { recursive: true });
  appendFileSync(f, `${cur && !cur.endsWith('\n') ? '\n' : ''}# Longhall: session worktrees\n/${WORKTREE_DIR}/\n`);
}

export interface WorktreeStatus { exists: boolean; dirty: string[]; branch: string | null; head: string | null; unreachable: boolean }

/** Worktree state: uncommitted changes, branch, whether the (detached) HEAD has commits outside branches and the base. */
export async function worktreeStatus(w: Pick<WorktreeInfo, 'root' | 'base'>): Promise<WorktreeStatus> {
  if (!existsSync(w.root)) return { exists: false, dirty: [], branch: null, head: null, unreachable: false };
  const st = await git(w.root, ['status', '--porcelain']);
  const dirty = st.stdout ? st.stdout.split('\n').filter(Boolean) : [];
  const br = await git(w.root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const head = (await git(w.root, ['rev-parse', 'HEAD'])).stdout || null;
  let unreachable = false;
  if (br.code !== 0 && head && head !== w.base) {
    const contains = await git(w.root, ['for-each-ref', '--contains', head, '--format=%(refname:short)', 'refs/heads']);
    unreachable = !contains.stdout.trim();
  }
  return { exists: true, dirty, branch: br.code === 0 ? br.stdout : null, head, unreachable };
}

/**
 * Removes a worktree. Without `force` only a clean one (no uncommitted changes and no commits outside branches);
 * a branch created in the worktree stays in the repo. Returns { removed, reason?, status }.
 */
export async function removeWorktree(w: Pick<WorktreeInfo, 'root' | 'repo' | 'base'>, force = false) {
  const status = await worktreeStatus(w);
  if (!status.exists) { await git(w.repo, ['worktree', 'prune']); return { removed: true, already: true, status }; }
  if (!force && status.dirty.length) return { removed: false, reason: `uncommitted changes (${status.dirty.length})`, status };
  if (!force && status.unreachable) return { removed: false, reason: 'commits on a detached HEAD, outside branches', status };
  if (!w.root.includes(`/${WORKTREE_DIR}/`)) return { removed: false, reason: `path outside ${WORKTREE_DIR}`, status };
  const r = await git(w.repo, ['worktree', 'remove', ...(force ? ['--force'] : []), w.root], 120000);
  if (r.code !== 0) return { removed: false, reason: `git worktree remove: ${r.stderr || r.stdout}`, status };
  await git(w.repo, ['worktree', 'prune']);
  return { removed: true, status };
}
