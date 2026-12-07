// Prebuilt releases: the download base, latest.json, SHA-256 checks and unpacking.
// The same rules are implemented in get.sh for the first installation.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync, renameSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './core.mjs';

export const DEFAULT_DOWNLOAD_BASE = 'https://longhall.ai/releases';
export const MARKER = 'PREBUILT';
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** Validated download base without a trailing slash. HTTPS only, except plain HTTP to this computer (tests). */
export function downloadBase(env = process.env) {
  const raw = (env.LONGHALL_DOWNLOAD_BASE || DEFAULT_DOWNLOAD_BASE).trim();
  let u;
  try { u = new URL(raw); } catch { throw new Error(`LONGHALL_DOWNLOAD_BASE is not a URL: ${raw}`); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) throw new Error('Downloads must use https:// (plain http only to 127.0.0.1 or localhost for tests)');
  if (u.username || u.password || u.search || u.hash) throw new Error('LONGHALL_DOWNLOAD_BASE must be a plain URL without credentials, query or fragment');
  return u.toString().replace(/\/+$/, '');
}

/** URL of the bootstrap script: LONGHALL_INSTALL_URL, else install.sh next to the releases directory. */
export function installScriptUrl(env = process.env) {
  if (env.LONGHALL_INSTALL_URL) return downloadBase({ LONGHALL_DOWNLOAD_BASE: env.LONGHALL_INSTALL_URL });
  return new URL('../install.sh', downloadBase(env) + '/').toString();
}

/** Checks latest.json; returns { version, file, sha256 }. The file name is fixed by the version, so it cannot point elsewhere. */
export function parseLatest(data) {
  const x = typeof data === 'string' ? JSON.parse(data) : data;
  if (!x || !VERSION_RE.test(x.version || '')) throw new Error('latest.json: invalid version');
  if (x.file !== `longhall-${x.version}.tar.gz`) throw new Error('latest.json: unexpected file name');
  if (!/^[a-f0-9]{64}$/.test(x.sha256 || '')) throw new Error('latest.json: invalid sha256');
  return { version: x.version, file: x.file, sha256: x.sha256, node: x.node };
}

export const sha256 = buf => createHash('sha256').update(buf).digest('hex');
export function verifySha(buf, expected) {
  const actual = sha256(buf);
  if (actual !== expected) throw new Error(`SHA-256 mismatch: expected ${expected}, got ${actual}. The download is damaged or was changed; nothing was installed.`);
  return actual;
}

export function compareVersions(a, b) {
  const pa = a.split(/[-+]/)[0].split('.').map(Number), pb = b.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Version of a source tree: VERSION for a prebuilt bundle, else agent/package.json. */
export function sourceVersion(source) {
  if (existsSync(join(source, 'VERSION'))) return readFileSync(join(source, 'VERSION'), 'utf8').trim();
  try { return JSON.parse(readFileSync(join(source, 'agent/package.json'), 'utf8')).version; } catch { return undefined; }
}
export const isPrebuilt = source => existsSync(join(source, MARKER));

async function get(url, what) {
  let r;
  try { r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(300_000) }); } catch (e) { throw new Error(`Could not download ${what} from ${url}: ${e.cause?.message || e.message}`); }
  if (new URL(r.url).protocol !== new URL(url).protocol) throw new Error(`Refusing a redirect from ${url} to ${r.url}`);
  if (!r.ok) throw new Error(`Could not download ${what} from ${url}: HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function fetchLatest(base) {
  return parseLatest((await get(`${base}/latest.json`, 'the release index')).toString('utf8'));
}

/** Downloads, verifies and unpacks a release into dir/<version>; returns that directory. */
export async function downloadRelease(base, latest, dir, log = () => {}) {
  log(`Downloading Longhall ${latest.version}...`);
  const tarball = await get(`${base}/${latest.file}`, 'the release');
  verifySha(tarball, latest.sha256);
  log('Checksum verified (SHA-256).');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stage = join(dir, `.unpack-${process.pid}`);
  rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { mode: 0o700 });
  try {
    writeFileSync(join(stage, latest.file), tarball, { mode: 0o600 });
    run('tar', ['-xzf', latest.file], { cwd: stage, timeout: 300_000 });
    rmSync(join(stage, latest.file));
    const top = readdirSync(stage);
    const unpacked = join(stage, `longhall-${latest.version}`);
    if (top.length !== 1 || !existsSync(join(unpacked, MARKER)) || sourceVersion(unpacked) !== latest.version) throw new Error('The release archive has an unexpected layout');
    const target = join(dir, latest.version);
    rmSync(target, { recursive: true, force: true });
    renameSync(unpacked, target);
    return target;
  } finally { rmSync(stage, { recursive: true, force: true }); }
}
