// Importing a skill into the library from a git repository (0.25.x plan, slice B5, feature flag library-import).
// armory.import.fetch {url, ref?, path?} runs on the machine that holds the target armory: a shallow clone WITHOUT a
// checkout into a temporary directory, then exactly one skill folder (the repository root or `path`) read from the git
// objects (ls-tree + cat-file), so nothing from the repository is ever written as a working tree or executed: no
// checkout (no filters, no checkout hooks), hooks off (core.hooksPath=/dev/null, an empty template), protocols limited
// to https and ssh (file only through an internal option that no RPC parameter can set), no HTTP redirects, a timeout,
// and the temporary directory is always removed. The limits are those of project skills: at most MAX_FILES files, each
// at most MAX_FILE bytes, MAX_TOTAL in all. A symbolic link pointing outside the repository refuses the import; one
// pointing at a file inside it is read as that file. URLs with credentials are refused.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { toTreeFile, MAX_FILE, MAX_TOTAL } from './fsops.mjs';
import { MAX_FILES } from './projskills.mjs';
import { META_FILE, TreeFile, skillFilesHash, filesHash } from './model.mjs';
import { AGENT_FILE } from './agentfmt.mjs';
import { frontmatter, validName } from './util.mjs';

/** Agent feature flag of armory.import.fetch. */
export const LIBRARY_IMPORT_FEATURE = 'library-import';
export const IMPORT_LIMITS = { files: MAX_FILES, fileBytes: MAX_FILE, totalBytes: MAX_TOTAL, timeoutMs: 120_000 } as const;

/** Refusal reasons (exact texts; `detail` names the specifics). */
export const IMPORT_REFUSALS = {
  credentials: 'URLs with credentials are refused',
  protocol: 'only https and ssh repository URLs are allowed',
  badRef: 'not a valid branch or tag name',
  badPath: 'not a folder inside the repository',
  clone: 'the repository could not be cloned',
  timeout: 'the repository took too long to fetch',
  noSkill: 'no SKILL.md in the folder',
  limits: 'the skill is larger than the limits',
  outsideLink: 'a symbolic link points outside the repository',
  noAgent: 'no agent file (a .md file, or a folder with AGENT.md)',
} as const;

export type ImportRefusal = { ok: false; refused: string; detail: string };
const refuse = (refused: string, detail: string): ImportRefusal => ({ ok: false, refused, detail });

/** Internal options (never taken from RPC parameters). */
export interface ImportOpts {
  /** allow file:// URLs and local paths (tests; set by the agent only from LONGHALL_IMPORT_ALLOW_FILE=1) */
  allowFile?: boolean;
  timeoutMs?: number;
  /** where the temporary clone directory is made (default: the system temporary directory) */
  tmpRoot?: string;
}

/**
 * Checks a repository URL: https://host/... without user or password, ssh://[user@]host/... without a password,
 * user@host:path (scp-like ssh); file:// and local paths only with allowFile. Returns the protocol or a refusal.
 */
export function checkImportUrl(url: unknown, allowFile = false): { ok: true; protocol: 'https' | 'ssh' | 'file' } | ImportRefusal {
  if (typeof url !== 'string' || !url.trim()) return refuse(IMPORT_REFUSALS.protocol, 'url: a git repository URL (https://... or ssh)');
  const u = url.trim();
  if (u.length > 2000 || /[\s\0-\x1f\x7f]/.test(u) || u.startsWith('-')) return refuse(IMPORT_REFUSALS.protocol, `${JSON.stringify(u.slice(0, 80))} is not a repository URL`);
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//.exec(u)?.[1]?.toLowerCase();
  if (scheme) {
    let p: URL;
    try { p = new URL(u); } catch { return refuse(IMPORT_REFUSALS.protocol, `${u} is not a valid URL`); }
    if (scheme === 'https') {
      if (p.username || p.password) return refuse(IMPORT_REFUSALS.credentials, 'the URL carries a user name or password: use a URL without them (a credential helper or an ssh key gives access)');
      if (!p.hostname) return refuse(IMPORT_REFUSALS.protocol, `${u} has no host`);
      return { ok: true, protocol: 'https' };
    }
    if (scheme === 'ssh') {
      if (p.password) return refuse(IMPORT_REFUSALS.credentials, 'the URL carries a password: use an ssh key');
      if (!p.hostname) return refuse(IMPORT_REFUSALS.protocol, `${u} has no host`);
      return { ok: true, protocol: 'ssh' };
    }
    if (scheme === 'file' && allowFile) return { ok: true, protocol: 'file' };
    return refuse(IMPORT_REFUSALS.protocol, `${scheme}:// is not allowed`);
  }
  if (u.startsWith('/') || u.startsWith('./') || u.startsWith('../') || u.startsWith('~')) {
    if (allowFile && u.startsWith('/')) return { ok: true, protocol: 'file' };
    return refuse(IMPORT_REFUSALS.protocol, 'a local path is not allowed');
  }
  // scp-like ssh: [user@]host:path (a "::" transport such as ext:: is refused)
  const scp = /^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9.-]+):(.+)$/.exec(u);
  if (scp && !u.includes('::') && !scp[3].startsWith('-')) return { ok: true, protocol: 'ssh' };
  return refuse(IMPORT_REFUSALS.protocol, `${u} is not an https or ssh URL`);
}

/** A branch or tag name for `git clone --branch` (never an option, never a range). */
export function validRef(ref: string): boolean {
  return ref.length > 0 && ref.length <= 200 && !ref.startsWith('-') && !ref.startsWith('/') && !ref.endsWith('/') && !ref.endsWith('.lock')
    && !/[\s\0-\x1f\x7f~^:?*[\\]/.test(ref) && !ref.includes('..') && !ref.includes('@{') && !ref.includes('//');
}

/** A folder inside the repository: relative, no `.`/`..`/empty segments; '' = the repository root. */
export function normPath(p: unknown): string | null {
  if (p === undefined || p === null || p === '' || p === '/' || p === '.') return '';
  if (typeof p !== 'string' || p.includes('\0') || p.includes('\\') || p.startsWith('/') || p.length > 500) return null;
  const parts = p.replace(/\/+$/, '').split('/');
  if (parts.some(s => s === '' || s === '.' || s === '..' || s === '.git')) return null;
  return parts.join('/');
}

interface Run { code: number; stdout: Buffer; stderr: string; timedOut: boolean }
function gitEnv() {
  const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ? process.env.GIT_SSH_COMMAND : 'ssh -o BatchMode=yes' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_TEMPLATE_DIR', 'GIT_EXEC_PATH', 'CLAUDE_CODE_OAUTH_TOKEN']) delete env[k];
  return env;
}
function run(args: string[], timeoutMs: number, cwd?: string): Promise<Run> {
  return new Promise(res => {
    const child = execFile('git', args, { cwd, timeout: Math.max(1, timeoutMs), killSignal: 'SIGKILL', encoding: 'buffer', env: gitEnv() as any, maxBuffer: 96 << 20 }, (err: any, stdout, stderr) => {
      const timedOut = !!err && (err.killed === true || err.signal === 'SIGKILL') ;
      res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: (stdout as any as Buffer) || Buffer.alloc(0), stderr: String(stderr || (err ? err.message : '')).trim(), timedOut });
    });
    child.stdin?.end();
  });
}
const firstLine = (s: string) => s.split('\n').map(x => x.trim()).find(Boolean) || '';

/** Safety settings for every git call on the clone (hooks off, protocols limited, no redirects, no filters needed). */
function safety(allowFile: boolean): string[] {
  return ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=always', '-c', 'protocol.ssh.allow=always',
    '-c', `protocol.file.allow=${allowFile ? 'always' : 'never'}`, '-c', 'http.followRedirects=false', '-c', 'submodule.recurse=false', '-c', 'credential.interactive=false', '-c', 'core.askPass='];
}

export interface ImportFetched {
  ok: true;
  url: string;
  ref: string | null;
  path: string;
  /** the commit the files were read from */
  commit: string;
  /** a suggested skill name: SKILL.md frontmatter name, else the folder or repository name */
  name: string | null;
  description: string | null;
  hash: string;
  files: TreeFile[];
  notes: string[];
}

/**
 * armory.import.fetch {url, ref?, path?, kind?}: one skill folder of a repository, read from a temporary shallow clone.
 * 0.27.0, kind "agent": `path` names one agent file (<name>.md, e.g. .claude/agents/reviewer.md) or a folder holding
 * AGENT.md; the result has exactly one file, AGENT.md (a symbolic link is refused), hash = the library hash.
 */
export async function importFetch(p: { url?: unknown; ref?: unknown; path?: unknown; kind?: unknown }, o: ImportOpts = {}): Promise<ImportFetched | ImportRefusal> {
  const kind = p.kind === undefined || p.kind === null || p.kind === '' || p.kind === 'skill' ? 'skill' : p.kind === 'agent' ? 'agent' : null;
  if (!kind) throw new Error('kind: skill | agent');
  const allowFile = o.allowFile === true;
  const chk = checkImportUrl(p.url, allowFile);
  if (!chk.ok) return chk;
  const url = String(p.url).trim();
  const ref = p.ref === undefined || p.ref === null || p.ref === '' ? null : String(p.ref);
  if (ref !== null && !validRef(ref)) return refuse(IMPORT_REFUSALS.badRef, `${JSON.stringify(ref)} is not a valid branch or tag name`);
  const path = normPath(p.path);
  if (path === null) return refuse(IMPORT_REFUSALS.badPath, `${JSON.stringify(p.path)}: a relative folder without . or .. segments`);
  const deadline = Date.now() + (o.timeoutMs ?? IMPORT_LIMITS.timeoutMs);
  const left = () => deadline - Date.now();
  const tooLong = () => refuse(IMPORT_REFUSALS.timeout, `no answer within ${Math.round((o.timeoutMs ?? IMPORT_LIMITS.timeoutMs) / 1000)} s - nothing was imported`);
  const root = o.tmpRoot || tmpdir();
  mkdirSync(root, { recursive: true });
  const tmp = mkdtempSync(join(root, 'longhall-import-'));
  try {
    const dest = join(tmp, 'repo');
    const clone = await run([...safety(allowFile), 'clone', '--quiet', '--no-checkout', '--depth', '1', '--single-branch', '--no-tags', '--template=', ...(ref ? ['--branch', ref] : []), '--', url, dest], left());
    if (clone.timedOut || left() <= 0) return tooLong();
    if (clone.code !== 0) return refuse(IMPORT_REFUSALS.clone, `git clone: ${firstLine(clone.stderr) || `exit ${clone.code}`}`);
    const g = (args: string[]) => run([...safety(allowFile), '-C', dest, ...args], left());
    const head = await g(['rev-parse', '--verify', 'HEAD^{commit}']);
    if (head.timedOut) return tooLong();
    if (head.code !== 0) return refuse(IMPORT_REFUSALS.clone, 'the repository has no commit to read');
    const commit = head.stdout.toString('utf8').trim();
    const ls = await g(['ls-tree', '-r', '-l', '-z', '--full-tree', commit]);
    if (ls.timedOut) return tooLong();
    if (ls.code !== 0) return refuse(IMPORT_REFUSALS.clone, `git ls-tree: ${firstLine(ls.stderr)}`);
    const entries = new Map<string, { mode: string; type: string; sha: string; size: number }>();
    for (const e of ls.stdout.toString('utf8').split('\0').filter(Boolean)) {
      const tab = e.indexOf('\t');
      const [mode, type, sha, size] = e.slice(0, tab).trim().split(/\s+/);
      entries.set(e.slice(tab + 1), { mode, type, sha, size: Number(size) || 0 });
    }
    if (kind === 'agent') {
      // one file: <path> itself when it is a .md file, else <path>/AGENT.md
      const whole = path && entries.get(path)?.type === 'blob' ? path : null;
      if (whole && !whole.endsWith('.md')) return refuse(IMPORT_REFUSALS.noAgent, `${whole} is not a .md file`);
      const at = whole || (path ? `${path}/${AGENT_FILE}` : AGENT_FILE);
      const e = entries.get(at);
      if (!e || e.type !== 'blob') return refuse(IMPORT_REFUSALS.noAgent, `no ${at} in ${ref || 'the default branch'}`);
      if (e.mode === '120000') return refuse(IMPORT_REFUSALS.noAgent, `${at} is a symbolic link`);
      if (e.size > IMPORT_LIMITS.fileBytes) return refuse(IMPORT_REFUSALS.limits, `${at} has ${e.size} bytes (at most ${IMPORT_LIMITS.fileBytes} per file)`);
      const b = await g(['cat-file', 'blob', e.sha]);
      if (b.timedOut) return tooLong();
      if (b.code !== 0) return refuse(IMPORT_REFUSALS.clone, `git cat-file: ${firstLine(b.stderr)}`);
      const f = toTreeFile(AGENT_FILE, b.stdout);
      if (f.encoding !== 'utf8') return refuse(IMPORT_REFUSALS.noAgent, `${at} is not a text file`);
      const fm = frontmatter(f.content);
      const base = whole ? whole.split('/').pop()!.replace(/\.md$/, '') : path ? path.split('/').pop()! : (url.replace(/\/+$/, '').split(/[/:]/).pop() || '').replace(/\.git$/, '');
      const name = validName(fm.name) ? fm.name : validName(base) ? base : null;
      const files = [f];
      return { ok: true, url, ref, path, commit, name, description: fm.description ? fm.description.slice(0, 400) : null, hash: filesHash(files), files, notes: [] };
    }
    const prefix = path ? `${path}/` : '';
    if (path && entries.get(path)?.mode === '120000') return refuse(IMPORT_REFUSALS.badPath, `${path} is a symbolic link, not a folder`);
    const mine = [...entries.keys()].filter(k => k.startsWith(prefix)).sort();
    if (!mine.length) return refuse(IMPORT_REFUSALS.badPath, path ? `no folder ${path} in ${ref || 'the default branch'}` : 'the repository is empty');
    const isDir = (q: string) => [...entries.keys()].some(k => k.startsWith(q + '/'));
    const notes: string[] = [];
    const picked: { rel: string; sha: string; mode: string; size: number }[] = [];
    for (const k of mine) {
      const rel = k.slice(prefix.length);
      if (rel.split('/').some(s => s === '.git' || s === 'node_modules' || s === '.DS_Store' || s.startsWith('._'))) continue;
      const e = entries.get(k)!;
      if (e.type === 'commit') { notes.push(`${rel}: a submodule - not imported`); continue; }
      if (e.type !== 'blob') continue;
      if (rel === META_FILE) { notes.push(`${rel}: Longhall's own metadata file - not imported`); continue; }
      if (e.mode !== '120000') { picked.push({ rel, sha: e.sha, mode: e.mode, size: e.size }); continue; }
      // a symbolic link: its target, resolved inside the repository
      let at = k, target: { sha: string; mode: string; size: number } | null = null;
      for (let hop = 0; hop < 8; hop++) {
        const t = await g(['cat-file', 'blob', entries.get(at)!.sha]);
        if (t.timedOut) return tooLong();
        const dest0 = t.stdout.toString('utf8');
        if (dest0.startsWith('/') || dest0.includes('\0')) return refuse(IMPORT_REFUSALS.outsideLink, `${rel} -> ${dest0}`);
        const r = posix.normalize(posix.join(posix.dirname(at), dest0));
        if (r === '..' || r.startsWith('../') || r === '.') return refuse(IMPORT_REFUSALS.outsideLink, `${rel} -> ${dest0}`);
        const te = entries.get(r);
        if (!te) { if (isDir(r)) notes.push(`${rel}: a symbolic link to the folder ${r} - not imported`); else notes.push(`${rel}: a symbolic link to ${r}, which is not in the repository - not imported`); break; }
        if (te.mode === '120000') { at = r; continue; }
        if (te.type === 'blob') target = { sha: te.sha, mode: te.mode, size: te.size };
        break;
      }
      if (target) picked.push({ rel, ...target });
    }
    if (picked.length > IMPORT_LIMITS.files) return refuse(IMPORT_REFUSALS.limits, `${picked.length} files (at most ${IMPORT_LIMITS.files})`);
    const big = picked.find(f => f.size > IMPORT_LIMITS.fileBytes);
    if (big) return refuse(IMPORT_REFUSALS.limits, `${big.rel} has ${big.size} bytes (at most ${IMPORT_LIMITS.fileBytes} per file)`);
    const total = picked.reduce((a, f) => a + f.size, 0);
    if (total > IMPORT_LIMITS.totalBytes) return refuse(IMPORT_REFUSALS.limits, `${total} bytes in all (at most ${IMPORT_LIMITS.totalBytes})`);
    if (!picked.some(f => f.rel === 'SKILL.md')) return refuse(IMPORT_REFUSALS.noSkill, `${path || 'the repository root'} has no SKILL.md`);
    const files: TreeFile[] = [];
    for (const f of picked) {
      const b = await g(['cat-file', 'blob', f.sha]);
      if (b.timedOut) return tooLong();
      if (b.code !== 0) return refuse(IMPORT_REFUSALS.clone, `git cat-file: ${firstLine(b.stderr)}`);
      files.push(toTreeFile(f.rel, b.stdout, f.mode === '100755' ? 0o755 : undefined));
    }
    files.sort((a, b) => a.path.localeCompare(b.path));
    const md = files.find(f => f.path === 'SKILL.md');
    const fm = frontmatter(md && md.encoding === 'utf8' ? md.content : '');
    const base = path ? path.split('/').pop()! : (url.replace(/\/+$/, '').split(/[/:]/).pop() || '').replace(/\.git$/, '');
    const name = validName(fm.name) ? fm.name : validName(base) ? base : null;
    return { ok: true, url, ref, path, commit, name, description: fm.description ? fm.description.slice(0, 400) : null, hash: skillFilesHash(files), files, notes };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    if (existsSync(tmp)) { try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch {} }
  }
}
