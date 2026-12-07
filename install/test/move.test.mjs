import '../../testing/tmpclean.mjs'; // removes the temp dirs this file creates, on exit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { paths, json, write, run, hash, readJson } from '../core.mjs';
import { hubOperation } from '../pairing.mjs';
import { rebase, pairedSocket, isLocalUrl, classify, rewriteServerConfig, rewritePair, exportFiles, versionGate, resumePlan,
  targetTouched, undoNeedsTargetStop, phaseAtLeast, readHubRows, rewriteMachineRows, importHub, discardCheck, rehomeCommand, moveDoctor, PHASES,
  localRelease, buildLocalBundle, sshFailure, parseFingerprints, fingerprintsOf, trustHost, planJson, checkMove, logLines, appendLog, moveLogFile } from '../move.mjs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const ID_A = 'aaaaaaaa-1111-2222-3333-444444444444', ID_C = 'cccccccc-1111-2222-3333-444444444444';
const OLD = '/Users/ann/.local/share/longhall-managed', NEW = '/home/ann/.local/share/longhall-managed';
function tmp(t) {
  const dir = mkdtempSync(join(realpathSync('/tmp'), 'lh-move-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function sqliteDb(file, rows, armories = []) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`create table machines (name text primary key, type text not null, config text not null, enabled integer not null default 1, created_at text not null, last_seen text, last_info text, source text not null default 'config');
    create table armories (name text primary key, node text, path text not null);
    create table kv (k text primary key, v text)`);
  for (const r of rows) db.prepare('insert into machines(name,type,config,created_at,source,enabled) values (?,?,?,?,?,?)').run(r.name, r.type, JSON.stringify(r.config), 'now', r.source || 'config', r.enabled ?? 1);
  for (const a of armories) db.prepare('insert into armories(name,node,path) values (?,?,?)').run(a.name, a.node, a.path);
  db.prepare('insert into kv(k,v) values (?,?)').run('dirs:laptop', '["~/dev"]');
  db.close();
}

test('rebase moves only paths inside the old prefix; paired sockets follow the pairing rule', () => {
  assert.equal(rebase(`${OLD}/state/agent.sock`, OLD, NEW), `${NEW}/state/agent.sock`);
  assert.equal(rebase(OLD, OLD, NEW), NEW);
  assert.equal(rebase(`${OLD}-other/x`, OLD, NEW), null);
  assert.equal(rebase('/etc/x', OLD, NEW), null);
  assert.equal(rebase('relative/x', OLD, NEW), null);
  assert.equal(rebase(pairedSocket(OLD, ID_C), OLD, NEW), pairedSocket(NEW, ID_C));
  assert.equal(pairedSocket(NEW, ID_C), `${NEW}/state/paired/${hash(ID_C)}.sock`);
  assert.ok(isLocalUrl('http://localhost:8740') && isLocalUrl('http://127.0.0.1:1') && isLocalUrl('http://[::1]:8740'));
  assert.ok(!isLocalUrl('https://hub.example.com') && !isLocalUrl('not a url'));
});

test('server.json for the new hub keeps token, port, hosts and settings; paths and machines are rewritten', () => {
  const cfg = { token: 't0k', host: '127.0.0.1', port: 8740, publicUrl: 'http://localhost:8740', allowedHosts: ['127.0.0.1:8741'], notify: { ntfy: { topic: 'x' } }, limits: { probes: false },
    dbPath: `${OLD}/state/server.db`, webDir: `${OLD}/share/server/web`, dataDir: `${OLD}/share/server`, knownHostsFile: `${OLD}/state/known_hosts`,
    weightsOverride: `${OLD}/config/weights.json`, routinesFile: '/srv/routines.json', dirAliases: { shop: ['S'] },
    machines: [{ name: 'laptop', type: 'local', socket: `${OLD}/state/agent.sock` }, { name: 'second', type: 'local', socket: `${OLD}/state/second.sock` }, { name: 'box', type: 'ssh', ssh: ['box'] }] };
  const out = rewriteServerConfig(cfg, { from: OLD, to: NEW, sourceName: 'laptop', targetName: 'server' });
  for (const k of ['token', 'port', 'host', 'publicUrl', 'allowedHosts', 'notify', 'limits', 'dirAliases']) assert.deepEqual(out[k], cfg[k], k);
  assert.equal(out.dbPath, `${NEW}/state/server.db`); assert.equal(out.webDir, `${NEW}/share/server/web`); assert.equal(out.dataDir, `${NEW}/share/server`);
  assert.equal(out.knownHostsFile, `${NEW}/state/known_hosts`); assert.equal(out.weightsOverride, `${NEW}/config/weights.json`);
  assert.equal(out.routinesFile, '/srv/routines.json', 'a file outside the prefix stays (reported by the preflight)');
  assert.deepEqual(out.machines, [{ name: 'server', type: 'local', socket: `${NEW}/state/agent.sock` }, { name: 'second', type: 'local', socket: `${NEW}/state/second.sock` }, { name: 'box', type: 'ssh', ssh: ['box'] }]);
  assert.ok(!out.machines.some(x => x.name === 'laptop'), 'the old hub machine comes back as a paired host');
  const pair = { name: 'desk', installId: ID_C, socket: pairedSocket(OLD, ID_C), port: 8740, tokenName: 'wizard-x', token: 'secret', mcp: true };
  assert.deepEqual(rewritePair(pair, NEW), { ...pair, socket: pairedSocket(NEW, ID_C) });
});

test('preflight classification: hub-local armories and SSH machines block, a public URL and outside paths warn', () => {
  const base = { publicUrl: 'http://localhost:8740', machines: [{ name: 'laptop', type: 'local', socket: `${OLD}/state/agent.sock` }] };
  assert.deepEqual(classify({ config: base, root: OLD, sourceName: 'laptop' }), { blockers: [], warnings: [] });
  const r = classify({
    config: { ...base, publicUrl: 'https://longhall.example.com', armories: [{ name: 'rules', path: '/srv/armory' }, { name: 'onlaptop', node: 'laptop', path: '~/armory' }], routinesFile: '/srv/r.json',
      machines: [...base.machines, { name: 'cfgssh', type: 'ssh', ssh: ['-p', '22', 'me@box'] }, { name: 'sock', type: 'local', socket: '/var/run/other.sock' }] },
    rows: [{ name: 'panelssh', type: 'ssh', source: 'panel', config: JSON.stringify({ bootstrap: { user: 'me', host: 'nas' } }) },
      { name: 'old', type: 'ssh', source: 'panel', enabled: 0, config: '{}' },
      { name: 'desk', type: 'local', source: 'panel', config: JSON.stringify({ socket: pairedSocket(OLD, ID_C) }) }],
    armories: [{ name: 'dbrules', node: null, path: '/home/x/arm' }, { name: 'remote', node: 'desk', path: '~/arm' }],
    root: OLD, sourceName: 'laptop', pairedNames: ['desk'],
  });
  assert.deepEqual(r.blockers.filter(b => b.kind === 'armory').map(b => b.name), ['rules', 'dbrules']);
  assert.match(r.blockers[0].text, /\/srv\/armory/);
  assert.deepEqual(r.blockers.filter(b => b.kind === 'ssh').map(b => b.name), ['cfgssh', 'panelssh']);
  assert.match(r.blockers.find(b => b.name === 'panelssh').text, /me@nas/);
  assert.equal(r.warnings.length, 3);
  assert.match(r.warnings.join('\n'), /longhall\.example\.com.*paired again/);
  assert.match(r.warnings.join('\n'), /\/var\/run\/other\.sock/);
  assert.match(r.warnings.join('\n'), /routinesFile.*\/srv\/r\.json/);
});

test('the version gate refuses an older published release; files to carry are inside the prefix only', () => {
  assert.ok(versionGate('0.21.0', '0.21.0')); assert.ok(versionGate('0.22.1', '0.21.0'));
  assert.throws(() => versionGate('0.20.0', '0.21.0'), /older than this hub \(0\.21\.0\)/);
  assert.throws(() => versionGate(undefined, '0.21.0'));
  const present = new Set([`${OLD}/state/known_hosts`, `${OLD}/config/weights.json`, `${OLD}/extra/apk.apk`, `${OLD}/share/server/x.apk`]);
  assert.deepEqual(exportFiles(OLD, { mobileApkPath: `${OLD}/extra/apk.apk`, routinesFile: '/elsewhere.json' }, f => present.has(f)), ['config/weights.json', 'extra/apk.apk', 'state/known_hosts']);
  assert.deepEqual(exportFiles(OLD, { mobileApkPath: `${OLD}/share/server/x.apk` }, f => present.has(f)), ['config/weights.json', 'state/known_hosts']);
});

test('resume logic: a rerun continues, another target is refused, the source restarts on its own only before the import', () => {
  const st = phase => ({ phase, target: { hub: 'me@srv' } });
  assert.deepEqual(resumePlan(null, 'me@srv'), { action: 'fresh' });
  assert.deepEqual(resumePlan(st('exported'), 'me@srv'), { action: 'resume', phase: 'exported' });
  assert.deepEqual(resumePlan(st('converting'), undefined), { action: 'resume', phase: 'converting' });
  assert.deepEqual(resumePlan(st('importing'), 'me@other'), { action: 'other-target', phase: 'importing' });
  assert.deepEqual(resumePlan(st('done'), 'me@srv'), { action: 'done', phase: 'done' });
  assert.deepEqual(resumePlan(st('done'), 'me@other'), { action: 'done', phase: 'done' }, 'a finished move is reported, not mistaken for one in progress');
  assert.throws(() => resumePlan(st('bogus'), 'me@srv'), /Unknown move state/);
  assert.deepEqual(PHASES.map(x => targetTouched(st(x))), [false, false, true, true, true, true]);
  assert.deepEqual(PHASES.map(x => undoNeedsTargetStop(st(x))), [false, false, true, true, true, true]);
  assert.ok(phaseAtLeast(st('done'), 'converting') && !phaseAtLeast(st('imported'), 'converting') && !phaseAtLeast(null, 'stopped'));
  assert.equal(rehomeCommand({ hub: 'me@srv', sshPort: 22 }), '"$HOME/.local/share/longhall-managed/bin/longhall" rehome me@srv');
  assert.match(rehomeCommand({ hub: 'me@srv', sshPort: 2222 }), /rehome me@srv --ssh-port 2222$/);
  assert.throws(() => discardCheck({ mode: 'hub' }, 'x'), /not the hub created by that move/);
  assert.throws(() => discardCheck({ mode: 'hub', importedFrom: { exportId: 'a' } }, 'b'));
  discardCheck({ mode: 'hub', importedFrom: { exportId: 'a' } }, 'a');
  discardCheck({ mode: 'hub', importing: 'a' }, 'a');
});

test('doctor reports an unfinished move as a failure and a finished one with its rollback copy', t => {
  const p = paths(join(tmp(t), 'lh'));
  assert.equal(moveDoctor(p), null);
  json(join(p.root, 'hub-move/state.json'), { phase: 'importing', target: { hub: 'me@srv' } });
  assert.deepEqual(moveDoctor(p).ok, false); assert.match(moveDoctor(p).text, /unfinished.*hub move me@srv.*--undo/);
  json(join(p.root, 'hub-move/state.json'), { phase: 'done', doneAt: '2026-11-23T10:00:00Z', rollback: join(p.root, 'hub-move/rollback'), target: { hub: 'me@srv' } });
  assert.equal(moveDoctor(p).ok, true); assert.match(moveDoctor(p).text, /moved to me@srv on 2026-11-23; rollback copy/);
});

test('DB rows: panel sockets are rewritten, config rows and history keyed by name stay', async t => {
  const dir = tmp(t), db = join(dir, 'server.db');
  await sqliteDb(db, [
    { name: 'laptop', type: 'local', config: { name: 'laptop', socket: `${OLD}/state/agent.sock` } },
    { name: 'desk', type: 'local', source: 'panel', config: { name: 'desk', socket: pairedSocket(OLD, ID_C), bootstrap: { host: 'local-socket' } } },
    { name: 'byhand', type: 'local', source: 'panel', config: { name: 'byhand', socket: '/var/run/x.sock' } },
    { name: 'nas', type: 'ssh', source: 'panel', config: { name: 'nas', ssh: ['nas'] } },
  ], [{ name: 'arm', node: null, path: '/srv/a' }]);
  const before = await readHubRows(db);
  assert.equal(before.rows.length, 4); assert.deepEqual(before.armories, [{ name: 'arm', node: null, path: '/srv/a' }]);
  assert.equal(await rewriteMachineRows(db, OLD, NEW), 1);
  assert.equal(await rewriteMachineRows(db, OLD, NEW), 0, 'idempotent');
  const rows = Object.fromEntries((await readHubRows(db)).rows.map(r => [r.name, { ...r, config: JSON.parse(r.config) }]));
  assert.equal(rows.desk.config.socket, pairedSocket(NEW, ID_C)); assert.equal(rows.desk.config.bootstrap.host, 'local-socket');
  assert.equal(rows.laptop.config.socket, `${OLD}/state/agent.sock`, 'config rows are not loaded at start; the name is attached again as a panel row');
  assert.equal(rows.byhand.config.socket, '/var/run/x.sock');
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(db); assert.equal(d.prepare("select v from kv where k = 'dirs:laptop'").get().v, '["~/dev"]'); d.close();
  assert.deepEqual(await readHubRows(join(dir, 'missing.db')), { rows: [], armories: [] });
});

test('import places the exported hub before the first start and is repeatable; another import is refused', async t => {
  const dir = tmp(t), stage = join(dir, 'stage');
  mkdirSync(join(stage, 'paired-hosts'), { recursive: true }); mkdirSync(join(stage, 'files/state'), { recursive: true }); mkdirSync(join(stage, 'files/config'), { recursive: true });
  await sqliteDb(join(stage, 'server.db'), [
    { name: 'laptop', type: 'local', config: { socket: `${OLD}/state/agent.sock` } },
    { name: 'desk', type: 'local', source: 'panel', config: { name: 'desk', socket: pairedSocket(OLD, ID_C) } }]);
  json(join(stage, 'server.json'), { token: 'admin-tok', host: '127.0.0.1', port: 8790, publicUrl: 'http://localhost:8790', allowedHosts: [], dbPath: `${OLD}/state/server.db`, webDir: `${OLD}/share/server/web`, dataDir: `${OLD}/share/server`,
    knownHostsFile: `${OLD}/state/known_hosts`, machines: [{ name: 'laptop', type: 'local', socket: `${OLD}/state/agent.sock` }] });
  json(join(stage, 'paired-hosts/desk.json'), { name: 'desk', installId: ID_C, socket: pairedSocket(OLD, ID_C), port: 8790, tokenName: 'wizard-c', token: 'desk-token', mcp: false });
  writeFileSync(join(stage, 'files/state/known_hosts'), 'nas ssh-ed25519 AAAA\n'); writeFileSync(join(stage, 'files/config/weights.json'), '{"w":1}');
  const exportId = '99999999-8888-7777-6666-555555555555';
  json(join(stage, 'manifest.json'), { format: 1, kind: 'longhall-hub-export', exportId, version: '0.21.0', exportedAt: 'then', root: OLD, port: 8790,
    source: { name: 'laptop', installId: ID_A, tokenName: 'wizard-aaaaaaaa-111' }, files: ['config/weights.json', 'state/known_hosts'] });
  const archive = join(dir, 'export.tar.gz');
  run('tar', ['-czf', archive, '-C', stage, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const p = paths(join(dir, 'new'));
  mkdirSync(p.state, { recursive: true }); mkdirSync(p.config, { recursive: true });
  const calls = [];
  let m = { mode: 'hub', name: 'server', version: '0.21.0' };
  const ctx = () => ({ p, m, archive, log: () => {}, save: x => { m = x; }, serverCli: a => calls.push(a) });
  await importHub(ctx());
  const cfg = readJson(join(p.config, 'server.json'));
  assert.equal(cfg.token, 'admin-tok'); assert.equal(cfg.port, 8790);
  assert.equal(cfg.dbPath, join(p.state, 'server.db'));
  assert.deepEqual(cfg.machines, [{ name: 'server', type: 'local', socket: join(p.state, 'agent.sock') }]);
  assert.equal(statSync(join(p.config, 'server.json')).mode & 0o777, 0o600);
  const desk = readJson(join(p.config, 'paired-hosts/desk.json'));
  assert.equal(desk.socket, pairedSocket(p.root, ID_C)); assert.equal(desk.token, 'desk-token');
  assert.equal(readFileSync(join(p.state, 'known_hosts'), 'utf8'), 'nas ssh-ed25519 AAAA\n');
  assert.equal(readFileSync(join(p.config, 'weights.json'), 'utf8'), '{"w":1}');
  const rows = Object.fromEntries((await readHubRows(join(p.state, 'server.db'))).rows.map(r => [r.name, JSON.parse(r.config)]));
  assert.equal(rows.desk.socket, pairedSocket(p.root, ID_C));
  assert.deepEqual(calls, [['service-token', '--revoke', 'wizard-aaaaaaaa-111']]);
  assert.equal(m.importedFrom.exportId, exportId); assert.equal(m.importedFrom.name, 'laptop'); assert.equal(m.importing, undefined);
  assert.ok(!existsSync(join(p.root, 'import.stage')));
  await importHub(ctx()); // the installer reruns with the same archive: nothing changes
  assert.equal(calls.length, 1);
  m = { ...m, importedFrom: { exportId: 'other' } };
  await assert.rejects(importHub(ctx()), /another imported hub/);
  m = { mode: 'hub', name: 'server', version: '0.21.0' };
  await assert.rejects(importHub(ctx()), /already has its own data/);
  rmSync(join(p.config, 'server.json'));
  await assert.rejects(importHub({ ...ctx(), m: { ...m, version: '0.20.0' } }), /newer than this installation/);
  await assert.rejects(importHub({ ...ctx(), m: { ...m, name: 'laptop' } }), /old hub's/);
  m = { ...m, importing: exportId }; json(join(p.config, 'server.json'), { half: true }); // interrupted after server.json, before the marker
  await importHub(ctx());
  assert.equal(readJson(join(p.config, 'server.json')).token, 'admin-tok');
});

test('rehome provisioning returns the imported pairing and never creates a new one; describe reports the import', async t => {
  const dir = tmp(t), p = paths(join(dir, 'hub'));
  mkdirSync(p.config, { recursive: true });
  const api = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ machines: [{ name: 'desk', status: 'offline' }] })); });
  await new Promise(r => api.listen(0, '127.0.0.1', r)); t.after(() => api.close());
  const port = api.address().port;
  json(join(p.config, 'server.json'), { host: '127.0.0.1', port, token: 'admin' });
  const pair = { name: 'desk', installId: ID_C, socket: pairedSocket(p.root, ID_C), port, tokenName: 'wizard-c', token: 'desk-token', mcp: false };
  json(join(p.config, 'paired-hosts/desk.json'), pair);
  const m = { mode: 'hub', service: 'none', version: '0.21.0', name: 'server', complete: true, importedFrom: { exportId: 'e1' } };
  assert.deepEqual(await hubOperation(p, m, 'provision', { name: 'desk', installId: ID_C, localPort: port, rehome: true }), pair);
  await assert.rejects(hubOperation(p, m, 'provision', { name: 'desk', installId: ID_A, localPort: port, rehome: true }), /identity differs/);
  await assert.rejects(hubOperation(p, m, 'provision', { name: 'other', installId: ID_A, localPort: port, rehome: true }), /no pairing for other/);
  assert.deepEqual(await hubOperation(p, m, 'describe', {}), { port, root: p.root, version: '0.21.0', name: 'server', complete: true, importedFrom: 'e1' });
});

/** A prebuilt release directory as get.sh or longhall update leaves it, plus this installation's get.sh. */
function fakeRelease(dir, version = '9.9.9') {
  const src = join(dir, 'releases', version);
  mkdirSync(join(src, 'install'), { recursive: true });
  writeFileSync(join(src, 'PREBUILT'), ''); writeFileSync(join(src, 'VERSION'), version + '\n');
  writeFileSync(join(src, 'install/wizard.mjs'), 'ok'); writeFileSync(join(src, '._junk'), 'mac metadata'); writeFileSync(join(src, '.DS_Store'), 'x');
  const getSh = join(dir, 'share/installer/get.sh');
  mkdirSync(join(dir, 'share/installer'), { recursive: true });
  writeFileSync(getSh, '# LONGHALL_BUNDLE LONGHALL_BUNDLE_SHA256\n');
  return { src, getSh };
}

test('a hub installed from a release sends that release: private archive with one longhall-<version>/ top directory and its sha256', t => {
  const dir = tmp(t), { src, getSh } = fakeRelease(dir);
  const m = { source: src, version: '9.9.9' };
  assert.deepEqual(localRelease(m, getSh), { version: '9.9.9', dir: src, getSh });
  assert.equal(localRelease({ ...m, version: '9.9.8' }, getSh), null, 'the installed version must be the release directory\'s');
  assert.equal(localRelease({ source: join(dir, 'checkout'), version: '9.9.9' }, getSh), null, 'a source checkout uses the published release');
  assert.equal(localRelease(m, join(dir, 'missing.sh')), null);
  writeFileSync(join(dir, 'old-get.sh'), '# no bundle support\n');
  assert.equal(localRelease(m, join(dir, 'old-get.sh')), null, 'an older get.sh cannot install a sent release');
  const out = join(dir, 'hub-move');
  const b = buildLocalBundle(src, '9.9.9', out);
  assert.equal(b.name, 'longhall-9.9.9.tar.gz'); assert.equal(b.path, join(out, b.name)); assert.equal(b.version, '9.9.9');
  assert.equal(b.sha256, createHash('sha256').update(readFileSync(b.path)).digest('hex'));
  assert.equal(statSync(b.path).mode & 0o777, 0o600);
  assert.equal(statSync(out).mode & 0o777, 0o700);
  const list = run('tar', ['-tzf', b.path]).split('\n').map(l => l.replace(/\/$/, '')).filter(Boolean).sort();
  assert.deepEqual(list, ['longhall-9.9.9', 'longhall-9.9.9/PREBUILT', 'longhall-9.9.9/VERSION', 'longhall-9.9.9/install', 'longhall-9.9.9/install/wizard.mjs']);
  assert.ok(!existsSync(join(out, 'bundle.stage')));
  const unpack = join(dir, 'unpack'); mkdirSync(unpack);
  run('tar', ['-xzf', b.path, '-C', unpack]);
  assert.equal(readFileSync(join(unpack, 'longhall-9.9.9/VERSION'), 'utf8'), '9.9.9\n');
  assert.throws(() => buildLocalBundle(src, '9.9.8', out), /not the prebuilt Longhall 9\.9\.8/);
  assert.throws(() => buildLocalBundle(src, '9.9.9; rm -rf /', out), /Invalid version/);
});

test('SSH probe results and key fingerprints are classified for the panel', () => {
  assert.equal(sshFailure({ status: 0 }), 'ok');
  assert.equal(sshFailure({ status: 255, stderr: 'No ED25519 host key is known for server.example and you have requested strict checking.\r\nHost key verification failed.\r\n' }), 'host-key');
  assert.equal(sshFailure({ status: 255, stderr: '@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@' }), 'changed');
  assert.equal(sshFailure({ status: 255, stderr: 'user@server.example: Permission denied (publickey).' }), 'auth');
  assert.equal(sshFailure({ status: 255, stderr: 'ssh: connect to host server.example port 22: Connection refused' }), 'other');
  assert.equal(sshFailure({ status: null, error: new Error('spawnSync ssh ETIMEDOUT') }), 'other');
  assert.deepEqual(parseFingerprints('256 SHA256:abc+/def |1|x|y (ED25519)\n3072 SHA256:zzz [server.example]:2222 (RSA)\n256 SHA256:abc+/def other (ED25519)\n'), ['SHA256:abc+/def', 'SHA256:zzz']);
  assert.deepEqual(parseFingerprints(''), []);
});

test('--trust-host adds the scanned keys only when the fingerprint matches; a mismatch writes nothing', t => {
  const dir = tmp(t), key = join(dir, 'k');
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'host', '-f', key]);
  const pub = readFileSync(key + '.pub', 'utf8').trim().split(' ').slice(0, 2).join(' ');
  const lines = [`[server.example]:2222 ${pub}`];
  const [fp] = fingerprintsOf(lines);
  assert.match(fp, /^SHA256:[A-Za-z0-9+/]{43}$/);
  const knownHosts = join(dir, 'home/.ssh/known_hosts'), t0 = { hub: 'user@server.example', sshPort: 2222 };
  const other = 'SHA256:' + 'A'.repeat(43);
  assert.throws(() => trustHost(t0, other, { scan: () => lines, knownHosts }), /does not match.*Nothing was added/);
  assert.ok(!existsSync(knownHosts));
  assert.throws(() => trustHost(t0, 'abc', { scan: () => lines, knownHosts }), /fingerprint/);
  assert.throws(() => trustHost(t0, fp, { scan: () => [], knownHosts }), /found none/);
  assert.equal(trustHost(t0, fp, { scan: () => lines, knownHosts }), 1);
  assert.equal(readFileSync(knownHosts, 'utf8'), lines[0] + '\n');
  assert.equal(statSync(knownHosts).mode & 0o777, 0o600); assert.equal(statSync(join(dir, 'home/.ssh')).mode & 0o777, 0o700);
  assert.equal(trustHost(t0, fp, { scan: () => lines, knownHosts }), 0, 'a known key is not added twice');
  assert.equal(readFileSync(knownHosts, 'utf8'), lines[0] + '\n');
});

test('--check answers: plan JSON shape, an unfinished move with its phase, refusals as errors', async t => {
  const plan = planJson({ t: { hub: 'user@server.example', sshPort: 2222, key: '/home/dev/.local/share/longhall-managed/config/ssh/hub_ed25519' }, os: 'Linux', targetName: 'server',
    version: '0.26.0', versionSource: 'local', source: 'laptop', others: ['desk'], warnings: ['w'], blockers: [{ kind: 'armory', name: 'rules', path: '/srv/a', text: 'move it' }] });
  assert.deepEqual(plan, { ok: true, plan: { target: 'user@server.example', sshPort: 2222, targetOs: 'Linux', targetName: 'server', version: '0.26.0', versionSource: 'local',
    source: 'laptop', others: ['desk'], warnings: ['w'], blockers: [{ kind: 'armory', name: 'rules', text: 'move it' }], key: '/home/dev/.local/share/longhall-managed/config/ssh/hub_ed25519' } });
  assert.equal(planJson({ t: { hub: 'h' }, os: 'Darwin', targetName: 'x', version: '1.0.0', versionSource: 'published', source: 's' }).plan.key, null);
  const p = paths(join(tmp(t), 'lh'));
  const hub = { mode: 'hub', complete: true, service: 'auto', name: 'laptop', version: '0.26.0' };
  const ctx = (m, target, o = {}) => ({ p, m, o, target, keyPath: k => k, log: () => {} });
  assert.deepEqual(await checkMove(ctx({ ...hub, mode: 'join' }, 'user@server.example')), { ok: false, error: 'This computer is not a hub. Run longhall hub move on the computer where the hub runs.' });
  assert.match((await checkMove(ctx({ ...hub, service: 'none' }, 'user@server.example'))).error, /--service none/);
  assert.match((await checkMove(ctx(hub, undefined))).error, /^Usage: .*--check/);
  assert.match((await checkMove(ctx(hub, '-oProxyCommand=x'))).error, /Invalid SSH target/);
  assert.match((await checkMove(ctx(hub, 'user@server.example', { 'ssh-port': 'abc' }))).error, /Invalid SSH port/);
  assert.match((await checkMove(ctx(hub, 'user@server.example', { 'trust-host': 'nope' }))).error, /fingerprint/);
  json(join(p.root, 'hub-move/state.json'), { phase: 'exported', target: { hub: 'user@server.example' } });
  const r = await checkMove(ctx(hub, 'user@server.example'));
  assert.equal(r.ok, false); assert.equal(r.phase, 'exported'); assert.match(r.error, /unfinished \(step: exported\).*--undo/);
});

test('the move log is appended with a timestamp per line, mode 600, outside the move directory', t => {
  const p = paths(join(tmp(t), 'lh'));
  const now = new Date('2026-12-03T10:00:00.000Z');
  assert.equal(logLines('a\nb', now), '2026-12-03T10:00:00.000Z a\n2026-12-03T10:00:00.000Z b\n');
  const file = moveLogFile(p);
  assert.equal(file, join(p.state, 'hub-move.log'));
  assert.ok(!file.startsWith(join(p.root, 'hub-move') + '/'), 'the move directory is deleted on an early failure; the log must stay');
  appendLog(file, 'first'); appendLog(file, 'second\nthird');
  const lines = readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3); assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z first$/); assert.match(lines[2], /Z third$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});
