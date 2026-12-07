// Pure parts of the one-command installation: prompts, release rules and the bundle format.
import '../../testing/tmpclean.mjs'; // removes the temp dirs this file creates, on exit
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, realpathSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { decodeKeys, selectStep, sanitizeName, browserCommand, isWsl, summary, select, Cancelled } from '../prompt.mjs';
import { downloadBase, installScriptUrl, parseLatest, verifySha, sha256, compareVersions, downloadRelease } from '../release.mjs';
import { tar } from '../bundle.mjs';
import { nameCheck } from '../core.mjs';
import { buildLocalBundle } from '../move.mjs';

test('key decoding: arrows, j/k, digits, Enter and Ctrl-C', () => {
  assert.deepEqual(decodeKeys('\x1b[A\x1b[B\x1bOAjk2\r\x03x'), ['up', 'down', 'up', 'j', 'k', '2', 'enter', 'ctrl-c']);
  assert.deepEqual(decodeKeys('\n'), ['enter']);
});

test('select state machine wraps, jumps by digit, finishes and cancels', () => {
  let s = { index: 0 };
  s = selectStep(s, 'up', 3); assert.equal(s.index, 2);
  s = selectStep(s, 'j', 3); assert.equal(s.index, 0);
  s = selectStep(s, 'down', 3); assert.equal(s.index, 1);
  s = selectStep(s, '3', 3); assert.equal(s.index, 2);
  assert.equal(selectStep(s, '9', 3).index, 2);
  assert.deepEqual(selectStep(s, 'enter', 3), { index: 2, done: true });
  assert.equal(selectStep(s, 'ctrl-c', 3).cancelled, true);
});

function fakeTty(isTTY = true) {
  const input = new EventEmitter();
  Object.assign(input, { isTTY, raw: [], setRawMode(v) { this.raw.push(v); }, resume() {}, pause() {} });
  const out = []; const output = { write: s => out.push(s) };
  return { input, output, out };
}

test('select in raw mode returns the chosen index and restores the terminal', async () => {
  const io = fakeTty();
  const choice = select(io, 'Where should your hub live?', [{ label: 'This computer' }, { label: 'I already have a hub' }, { label: 'On a server I own' }]);
  io.input.emit('data', '\x1b[B'); io.input.emit('data', '\x1b[B\r');
  assert.equal(await choice, 2);
  assert.deepEqual(io.input.raw, [true, false]);
  assert.equal(io.input.listenerCount('data'), 0);
  assert.match(io.out.join(''), /On a server I own/);
});

test('Ctrl-C in select cancels and restores raw mode', async () => {
  const io = fakeTty();
  const choice = select(io, 'Q', [{ label: 'a' }, { label: 'b' }]);
  io.input.emit('data', '\x03');
  await assert.rejects(choice, Cancelled);
  assert.deepEqual(io.input.raw, [true, false]);
});

test('select falls back to a numbered question without raw mode', async () => {
  const { PassThrough } = await import('node:stream');
  const input = new PassThrough(), out = [];
  const output = new PassThrough(); output.on('data', d => out.push(String(d)));
  const choice = select({ input, output }, 'Where?', [{ label: 'A' }, { label: 'B' }, { label: 'C' }]);
  input.write('7\n'); setTimeout(() => input.write('2\n'), 20);
  assert.equal(await choice, 1);
  assert.match(out.join(''), /1\) A/); assert.match(out.join(''), /number from 1 to 3/);
});

test('machine names derived from hostnames satisfy the existing rule or are empty', () => {
  assert.equal(sanitizeName('Marcins-MacBook-Pro.local'), 'marcins-macbook-pro');
  assert.equal(sanitizeName('My Laptop'), 'my-laptop');
  assert.equal(sanitizeName('_build01'), 'build01');
  assert.equal(sanitizeName('x'), '');
  assert.equal(sanitizeName('ąę'), '');
  assert.equal(sanitizeName('a'.repeat(40)).length, 31);
  for (const h of ['Marcins-MacBook-Pro.local', 'My Laptop', 'a'.repeat(40), '--srv--1']) { const n = sanitizeName(h); if (n) assert.equal(nameCheck(n), n); }
});

test('download base: HTTPS only, plain HTTP only to this computer', () => {
  assert.equal(downloadBase({}), 'https://longhall.ai/releases');
  assert.equal(downloadBase({ LONGHALL_DOWNLOAD_BASE: 'https://example.com/r/' }), 'https://example.com/r');
  assert.equal(downloadBase({ LONGHALL_DOWNLOAD_BASE: 'http://127.0.0.1:8799' }), 'http://127.0.0.1:8799');
  assert.equal(downloadBase({ LONGHALL_DOWNLOAD_BASE: 'http://localhost:1/x' }), 'http://localhost:1/x');
  for (const bad of ['http://example.com', 'http://127.0.0.1.evil.com', 'ftp://127.0.0.1', 'file:///tmp', 'https://u:p@example.com', 'https://e.com/?a=1', 'nope'])
    assert.throws(() => downloadBase({ LONGHALL_DOWNLOAD_BASE: bad }), bad);
  assert.equal(installScriptUrl({}), 'https://longhall.ai/install.sh');
  assert.equal(installScriptUrl({ LONGHALL_DOWNLOAD_BASE: 'http://127.0.0.1:9/dl/releases' }), 'http://127.0.0.1:9/dl/install.sh');
  assert.equal(installScriptUrl({ LONGHALL_INSTALL_URL: 'https://mirror.example/get.sh' }), 'https://mirror.example/get.sh');
  assert.throws(() => installScriptUrl({ LONGHALL_INSTALL_URL: 'http://mirror.example/get.sh' }));
});

test('latest.json is strict; checksums are compared exactly', () => {
  const sum = sha256('x');
  assert.deepEqual(parseLatest({ version: '1.2.3', file: 'longhall-1.2.3.tar.gz', sha256: sum, node: '>=24' }), { version: '1.2.3', file: 'longhall-1.2.3.tar.gz', sha256: sum, node: '>=24' });
  for (const bad of [{ version: '1.2', file: 'longhall-1.2.tar.gz', sha256: sum }, { version: '1.2.3', file: '../evil.tar.gz', sha256: sum }, { version: '1.2.3', file: 'longhall-1.2.3.tar.gz', sha256: 'abc' }, { version: '1.2.3; rm', file: 'x', sha256: sum }])
    assert.throws(() => parseLatest(bad));
  assert.equal(verifySha(Buffer.from('x'), sum), sum);
  assert.throws(() => verifySha(Buffer.from('y'), sum), /SHA-256 mismatch/);
  assert.equal(compareVersions('0.20.0', '0.19.9'), 1);
  assert.equal(compareVersions('0.20.0', '0.20.0'), 0);
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
});

test('browser opener: open on macOS, xdg-open with a display, wslview or cmd.exe on WSL, nothing headless', () => {
  const url = 'http://localhost:8740/login?code=abc&x=1';
  const has = names => n => names.includes(n);
  assert.deepEqual(browserCommand(url, { platform: 'darwin' }), ['open', url]);
  assert.deepEqual(browserCommand(url, { platform: 'linux', env: { DISPLAY: ':0' }, has: has(['xdg-open']) }), ['xdg-open', url]);
  assert.equal(browserCommand(url, { platform: 'linux', env: {}, has: has(['xdg-open']) }), null);
  const wsl = 'Linux version 5.15.153.1-microsoft-standard-WSL2';
  assert.ok(isWsl(wsl)); assert.ok(!isWsl('Linux version 6.8.0-generic'));
  assert.deepEqual(browserCommand(url, { platform: 'linux', env: {}, procVersion: wsl, has: has(['wslview', 'cmd.exe']) }), ['wslview', url]);
  assert.deepEqual(browserCommand(url, { platform: 'linux', env: {}, procVersion: wsl, has: has(['cmd.exe']) }), ['cmd.exe', '/c', 'start', 'http://localhost:8740/login?code=abc^&x=1']);
  assert.equal(browserCommand(url, { platform: 'win32' }), null);
});

test('summary names the hub, machine, files and services in four lines', () => {
  const hub = summary({ choice: 'hub', name: 'laptop', root: '/Users/me/.local/share/longhall-managed', port: 8740, service: 'auto' });
  assert.equal(hub.split('\n').length, 4);
  assert.match(hub, /on this computer \(panel at http:\/\/localhost:8740\)/); assert.match(hub, /~\/\.local\/share\/longhall-managed/); assert.match(hub, /automatically/);
  assert.match(summary({ choice: 'join', name: 'laptop', hub: 'me@hub', root: '/x', port: 8740 }), /me@hub; this computer joins it over SSH/);
  assert.match(summary({ choice: 'server', name: 'laptop', hub: 'me@vps', root: '/x', port: 8740, service: 'none' }), /installed on me@vps over SSH[\s\S]*start them yourself/);
});

test('bundle tar is deterministic, readable by system tar, and download verifies and unpacks it', async t => {
  const dir = realpathSync(mkdtempSync('/tmp/lh-bundle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'src/install'), { recursive: true });
  writeFileSync(join(dir, 'src/install/wizard.mjs'), 'ok'); writeFileSync(join(dir, 'src/PREBUILT'), ''); writeFileSync(join(dir, 'src/VERSION'), '9.9.9\n');
  writeFileSync(join(dir, 'src/run.sh'), '#!/bin/sh\n'); chmodSync(join(dir, 'src/run.sh'), 0o755);
  const long = 'deep/'.repeat(25) + 'file.js'; mkdirSync(join(dir, 'src', long, '..'), { recursive: true }); writeFileSync(join(dir, 'src', long), 'x'.repeat(1000));
  const entries = ['install/wizard.mjs', 'PREBUILT', 'VERSION', 'run.sh', long].sort().map(r => [r, join(dir, 'src', r)]);
  const a = tar('longhall-9.9.9', entries), b = tar('longhall-9.9.9', entries);
  assert.ok(a.equals(b));
  const file = join(dir, 'longhall-9.9.9.tar.gz'); writeFileSync(file, a);
  const list = spawnSync('tar', ['-tzvf', file], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /rwxr-xr-x.*run\.sh/); assert.match(list.stdout, /deep\/deep.*file\.js/);
  assert.doesNotMatch(list.stdout, /\._/);
  // Serve it like longhall.ai/releases and download through the installer's code path.
  const latest = { version: '9.9.9', file: 'longhall-9.9.9.tar.gz', sha256: sha256(a) };
  const srv = createServer((req, res) => req.url === '/r/longhall-9.9.9.tar.gz' ? res.end(a) : res.writeHead(404).end()).listen(0, '127.0.0.1');
  await new Promise(r => srv.on('listening', r)); t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}/r`;
  const target = await downloadRelease(base, latest, join(dir, 'releases'));
  assert.equal(readFileSync(join(target, long), 'utf8'), 'x'.repeat(1000));
  assert.ok(existsSync(join(target, 'PREBUILT')));
  await assert.rejects(downloadRelease(base, { ...latest, sha256: sha256('other') }, join(dir, 'bad')), /SHA-256 mismatch/);
  assert.ok(!existsSync(join(dir, 'bad', '9.9.9')));
});

test('get.sh installs a release sent along (LONGHALL_BUNDLE) without latest.json and refuses a checksum mismatch', t => {
  const dir = realpathSync(mkdtempSync('/tmp/lh-getsh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const src = join(dir, 'release');
  mkdirSync(join(src, 'install'), { recursive: true });
  writeFileSync(join(src, 'PREBUILT'), ''); writeFileSync(join(src, 'VERSION'), '9.9.9\n');
  // The "wizard" records its arguments: get.sh must hand them over unchanged.
  writeFileSync(join(src, 'install/wizard.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.LH_ARGS_OUT, JSON.stringify(process.argv.slice(2)));\n");
  const b = buildLocalBundle(src, '9.9.9', join(dir, 'send'));
  // tmux and ssh stubs, so the test needs neither; node is this test's own.
  const bin = join(dir, 'bin'); mkdirSync(bin);
  for (const x of ['tmux', 'ssh']) { writeFileSync(join(bin, x), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, x), 0o755); }
  const getSh = new URL('../get.sh', import.meta.url).pathname;
  const runGet = (env, args = ['hub', '--yes', '--name', 'server', '--import', '/home/dev/x.tar.gz']) => spawnSync('bash', [getSh, ...args], {
    encoding: 'utf8', detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: `${bin}:${join(process.execPath, '..')}:/usr/bin:/bin`, HOME: join(dir, 'home'), TMPDIR: dir, LH_ARGS_OUT: join(dir, 'args.json'),
      LONGHALL_DOWNLOAD_BASE: 'http://127.0.0.1:9/nothing-here', LONGHALL_RUNTIME_DIR: join(dir, 'runtime'), LONGHALL_DIST_DIR: join(dir, 'dist'), ...env } });
  const bad = runGet({ LONGHALL_BUNDLE: b.path, LONGHALL_BUNDLE_SHA256: 'f'.repeat(64) });
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /checksum mismatch for longhall-9\.9\.9\.tar\.gz.*Nothing was installed/);
  assert.ok(!existsSync(join(dir, 'dist/9.9.9')) && !existsSync(join(dir, 'args.json')));
  assert.match(runGet({ LONGHALL_BUNDLE: b.path }).stderr, /LONGHALL_BUNDLE_SHA256.*required/);
  assert.match(runGet({ LONGHALL_BUNDLE: 'send/longhall-9.9.9.tar.gz', LONGHALL_BUNDLE_SHA256: b.sha256 }).stderr, /absolute path/);
  writeFileSync(join(dir, 'send/release.tar.gz'), readFileSync(b.path));
  assert.match(runGet({ LONGHALL_BUNDLE: join(dir, 'send/release.tar.gz'), LONGHALL_BUNDLE_SHA256: b.sha256 }).stderr, /named longhall-<version>\.tar\.gz/);
  const ok = runGet({ LONGHALL_BUNDLE: b.path, LONGHALL_BUNDLE_SHA256: b.sha256 });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stderr, /Longhall 9\.9\.9 sent with this installation; checksum verified/);
  assert.doesNotMatch(ok.stderr, /latest release|Downloading Longhall/);
  assert.ok(existsSync(join(dir, 'dist/9.9.9/PREBUILT')));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'args.json'), 'utf8')), ['hub', '--yes', '--name', 'server', '--import', '/home/dev/x.tar.gz']);
});
