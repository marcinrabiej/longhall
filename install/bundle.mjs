#!/usr/bin/env node
// Builds the prebuilt release bundle published at https://longhall.ai/releases/:
//   node install/bundle.mjs --out DIR [--no-build] [--version X.Y.Z]
// Writes longhall-<version>.tar.gz, its .sha256 and latest.json. The archive holds
// exactly what the installer's copyRuntime() reads from a source tree, at the same
// paths, under longhall-<version>/, plus install.sh, LICENSE, NOTICE, VERSION and
// the PREBUILT marker (the installer then skips npm entirely). The tar is written
// here (ustar, sorted, fixed owner and time), so it is deterministic and carries no
// macOS metadata. --version is for tests (a fake newer release).
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync, lstatSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { sha256, MARKER } from './release.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skip = name => name.startsWith('._') || name === '.DS_Store' || name.endsWith('.map');

/** Development-only files kept out of the archive: the roles' README (it documents the repository) and role tests. */
const EXCLUDE_ROLES = /^roles\/README\.md$|\.test\.(?:mjs|mts|js)$/;
/** The installer's tests and this bundler itself (an installation never runs it). */
const EXCLUDE_INSTALL = /^install\/test(?:\/|$)|^install\/(?:bundle|publish)\.mjs$/;

/** [archive path, absolute source] pairs in copyRuntime() layout. */
export function bundleFiles(root = ROOT) {
  const out = [];
  const add = (rel, filter = () => true) => {
    const abs = join(root, rel);
    if (!existsSync(abs)) throw new Error(`Missing ${rel}; build first (or drop --no-build)`);
    const walk = (a, r) => {
      const st = lstatSync(a);
      if (st.isSymbolicLink()) throw new Error(`Symlink in bundle input: ${r}`);
      if (st.isDirectory()) { for (const n of readdirSync(a)) if (!skip(n) && filter(r + '/' + n)) walk(join(a, n), r + '/' + n); }
      else out.push([r, a]);
    };
    walk(abs, rel);
  };
  add('agent/dist'); add('agent/build/armory/toml.mjs'); add('roles', r => !EXCLUDE_ROLES.test(r)); add('mcp/dist/mcp.mjs');
  add('install', r => !EXCLUDE_INSTALL.test(r)); add('server/dist'); add('web/dist');
  for (const f of ['install.sh', 'LICENSE', 'NOTICE']) add(f);
  // 0.25.0: the signed Android app of this release (mobile/scripts/release.mjs); optional so unsigned builds still bundle
  if (existsSync(join(root, 'mobile/dist/longhall.apk'))) { add('mobile/dist/longhall.apk'); add('mobile/dist/longhall-apk.json'); }
  else console.error('Note: mobile/dist/longhall.apk is missing; this bundle has no Android app (npm --prefix mobile run build:release).');
  return out.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

function header(name, size, mode, type) {
  const h = Buffer.alloc(512);
  let prefix = '', base = name;
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf('/', 155);
    if (cut < 0 || Buffer.byteLength(name.slice(cut + 1)) > 100) throw new Error(`Path too long for ustar: ${name}`);
    prefix = name.slice(0, cut); base = name.slice(cut + 1);
  }
  const put = (s, off, len) => h.write(s, off, len, 'utf8');
  const oct = (n, len) => n.toString(8).padStart(len - 1, '0') + '\0';
  put(base, 0, 100); put(oct(mode, 8), 100, 8); put(oct(0, 8), 108, 8); put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12); put(oct(0, 12), 136, 12); h.fill(0x20, 148, 156); put(type, 156, 1);
  put('ustar\0', 257, 6); put('00', 263, 2); put('root', 265, 32); put('root', 297, 32); put(prefix, 345, 155);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

/** Deterministic ustar archive of the given entries (directories are added for every parent). */
export function tar(top, entries) {
  const dirs = new Set([top]);
  for (const [rel] of entries) { const parts = rel.split('/'); for (let i = 1; i < parts.length; i++) dirs.add(top + '/' + parts.slice(0, i).join('/')); }
  const items = [...[...dirs].map(d => [d + '/', null]), ...entries.map(([rel, abs]) => [top + '/' + rel, abs])].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const chunks = [];
  for (const [name, abs] of items) {
    if (!abs) { chunks.push(header(name, 0, 0o755, '5')); continue; }
    const data = readFileSync(abs);
    const exec = statSync(abs).mode & 0o111 || /\.(sh)$/.test(name);
    chunks.push(header(name, data.length, exec ? 0o755 : 0o644, '0'), data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  const gz = gzipSync(Buffer.concat(chunks), { level: 9 });
  gz[9] = 3; // OS byte: always "Unix", so macOS and Linux builds are byte-identical
  return gz;
}

function npm(pkg, args) {
  const r = spawnSync('npm', args, { cwd: join(ROOT, pkg), stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`npm ${args.join(' ')} failed in ${pkg}`);
}

export function buildBundle({ out, build = true, version } = {}) {
  if (build) for (const pkg of ['collector', 'agent', 'server', 'web', 'mcp']) {
    console.error(`Building ${pkg}...`);
    if (!existsSync(join(ROOT, pkg, 'node_modules'))) npm(pkg, ['ci', '--no-audit', '--no-fund']);
    npm(pkg, ['run', 'build']);
  }
  version ||= JSON.parse(readFileSync(join(ROOT, 'agent/package.json'), 'utf8')).version;
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Invalid version ${version}`);
  const top = `longhall-${version}`, file = `${top}.tar.gz`;
  mkdirSync(out, { recursive: true });
  const meta = [['VERSION', version + '\n'], [MARKER, 'Prebuilt Longhall release: the installer copies these files and runs no npm.\n']];
  const metaDir = join(out, `.meta-${process.pid}`);
  mkdirSync(metaDir, { recursive: true });
  const entries = bundleFiles();
  for (const [n, text] of meta) { writeFileSync(join(metaDir, n), text); entries.push([n, join(metaDir, n)]); }
  entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const gz = tar(top, entries);
  rmSync(metaDir, { recursive: true, force: true });
  const sum = sha256(gz);
  writeFileSync(join(out, file), gz);
  writeFileSync(join(out, file + '.sha256'), `${sum}  ${file}\n`);
  const latest = { version, file, sha256: sum, node: '>=24', builtAt: new Date().toISOString() };
  writeFileSync(join(out, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');
  console.error(`Wrote ${join(out, file)} (${(gz.length / 1048576).toFixed(1)} MB, ${entries.length} files, sha256 ${sum})`);
  return { ...latest, path: join(out, file) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, 'no-build': { type: 'boolean' }, version: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help || !values.out) { console.error('usage: node install/bundle.mjs --out DIR [--no-build] [--version X.Y.Z]'); process.exit(values.help ? 0 : 2); }
  try { buildBundle({ out: resolve(values.out), build: !values['no-build'], version: values.version }); }
  catch (e) { console.error(`bundle: ${e.message}`); process.exit(1); }
}
