import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync, lstatSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';

export const quote = s => "'" + String(s).replaceAll("'", "'\\''") + "'";
export const hash = s => createHash('sha256').update(s).digest('hex').slice(0, 12);
export function run(cmd, args = [], options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024, ...options });
  if (r.error || r.status !== 0) throw new Error(`${cmd} failed: ${r.error?.message || r.stderr?.trim() || `exit ${r.status}`}`);
  return r.stdout?.trim() || '';
}
export function readJson(p, fallback) { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback; }
export function write(p, text, mode = 0o600) {
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new Error(`Refusing to replace symlink: ${p}`);
  const tmp = `${p}.${randomUUID()}.tmp`;
  writeFileSync(tmp, text, { mode }); chmodSync(tmp, mode); renameSync(tmp, p);
}
export const json = (p, data) => write(p, JSON.stringify(data, null, 2) + '\n');
export function paths(prefix = join(homedir(), '.local/share/longhall-managed')) {
  prefix = prefix.replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(prefix)) throw new Error('--prefix must be an absolute path');
  const root = resolve(prefix);
  if (/[\r\n\0:]/.test(root)) throw new Error('Prefix cannot contain a newline, NUL or colon');
  // Do not adopt existing legacy data or a broad home/system directory.
  if (root === '/' || root === homedir() || ['.local', '.local/share', '.local/state', '.config', '.claude', '.codex', '.ssh', '.local/share/longhall', '.local/state/longhall', '.config/longhall'].some(p => root === join(homedir(), p))) throw new Error('Use a dedicated installation directory');
  let ancestor = root;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  if (realpathSync(ancestor) !== ancestor) throw new Error('Installation directory must not traverse symlinks');
  return { root, share: join(root, 'share'), config: join(root, 'config'), state: join(root, 'state'), bin: join(root, 'bin'), manifest: join(root, 'install.json'), id: `longhall-${hash(root)}` };
}
export function environment(p) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('LONGHALL_')) delete env[k];
  return { ...env, LONGHALL_PREFIX: p.root, LONGHALL_CONFIG_DIR: p.config, LONGHALL_STATE_DIR: p.state, PATH: `${dirname(process.execPath)}:${homedir()}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || '/usr/bin:/bin'}` };
}
export const nameCheck = n => { if (!/^[a-z0-9][a-z0-9_-]{1,30}$/.test(n || '')) throw new Error('Machine name: 2-31 lowercase letters, numbers, _ or -'); return n; };
export const portCheck = v => { const n = Number(v); if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error('Port must be between 1024 and 65535'); return n; };
export async function api(p, method, path, body) {
  const c = readJson(join(p.config, 'server.json'));
  if (!['127.0.0.1', 'localhost', '::1'].includes(c.host)) throw new Error('Wizard requires a loopback hub');
  const r = await fetch(`http://127.0.0.1:${c.port}${path}`, { method, headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${path}: ${data.error?.message || r.status}`);
  return data;
}
export async function retry(fn, description, tries = 40) {
  let err;
  for (let i = 0; i < tries; i++) { try { return await fn(); } catch (e) { err = e; await new Promise(r => setTimeout(r, 500)); } }
  throw new Error(`${description}: ${err?.message}`);
}
