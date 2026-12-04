// 0.20.0: GET /api/machines/:m/engines - the exact contract for the setup page, the state mapping, install and
// sign-in commands per platform, an agent with `engines` (engines.status, fresh), the fallback for older agents
// (machine.info tools + the hub's Claude Code login check) and an offline machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { engineState, enginesFromInfo, enginesResponse, installFor, signInFor, ENGINE_IDS } from '../src/engines.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return; await sleep(25); }
  throw new Error(`${what}: not met in time`);
}
const KEYS = ['id', 'label', 'installed', 'enabled', 'version', 'binary', 'signedIn', 'account', 'detail', 'state', 'install', 'signIn'].sort();

// ---------- pure ----------

test('state: missing, disabled, sign-in, ready, unknown', () => {
  assert.equal(engineState({ installed: false, enabled: true, signedIn: true }), 'missing');
  assert.equal(engineState({ installed: false, enabled: false, signedIn: null }), 'missing');
  assert.equal(engineState({ installed: true, enabled: false, signedIn: true }), 'disabled');
  assert.equal(engineState({ installed: true, enabled: true, signedIn: false }), 'sign-in');
  assert.equal(engineState({ installed: true, enabled: true, signedIn: true }), 'ready');
  assert.equal(engineState({ installed: true, enabled: true, signedIn: null }), 'unknown');
});

test('install and sign-in commands per platform', () => {
  assert.deepEqual(installFor('claude', 'darwin'), { commands: ['curl -fsSL https://claude.ai/install.sh | bash'], url: 'https://code.claude.com/docs/en/setup' });
  assert.deepEqual(installFor('codex', 'linux').commands, ['npm install -g @openai/codex']);
  assert.deepEqual(installFor('antigravity', 'darwin').commands, ['curl -fsSL https://antigravity.google/cli/install.sh | bash']);
  for (const id of ENGINE_IDS) for (const p of ['darwin', 'linux', 'freebsd']) {
    const i = installFor(id, p);
    assert.match(i.url, /^https:\/\//);
    assert.ok(i.commands.length >= 1);
  }
  assert.deepEqual(signInFor('claude').commands, ['claude']);
  assert.match(signInFor('claude').note!, /\/login/);
  assert.deepEqual(signInFor('codex').commands, ['codex login']);
  assert.deepEqual(signInFor('antigravity').commands, ['agy']);
});

test('response: always the three engines in order, missing ones from the agent count as not installed', () => {
  const r = enginesResponse('m', 'linux', '2026-11-23T00:00:00.000Z', [{ id: 'codex', installed: true, enabled: true, version: '0.1', binary: '/b/codex', signedIn: false, account: null, detail: 'Codex is not signed in' }]);
  assert.deepEqual(r.engines.map(e => [e.id, e.label, e.state]), [['claude', 'Claude Code', 'missing'], ['codex', 'Codex', 'sign-in'], ['antigravity', 'Antigravity', 'missing']]);
  for (const e of r.engines) assert.deepEqual(Object.keys(e).sort(), KEYS);
});

test('old agent: tools from machine.info, Claude from the hub check, Codex and Antigravity cannot tell', () => {
  const info = { agentVersion: '0.19.2', claudeVersion: '2.1.400', tools: { claude: { installed: true, version: '2.1.400' }, codex: { enabled: true, installed: true, version: '0.130.0' }, antigravity: { installed: true, cli: { enabled: true, installed: false, version: null } } } };
  const view: any = { state: 'expired', loggedIn: false, expiresAt: null, daysLeft: null, email: null, checkedAt: 'x', error: 'Login reached its time limit' };
  const [c, x, a] = enginesFromInfo(info, view);
  assert.deepEqual([c.installed, c.signedIn, c.detail], [true, false, 'Login reached its time limit']);
  assert.deepEqual([x.installed, x.signedIn, x.version], [true, null, '0.130.0']);
  assert.match(x.detail!, /0\.19\.2.*update the agent/);
  assert.deepEqual([a.installed, a.signedIn, a.detail], [false, null, null]);
  const [c2] = enginesFromInfo({ claudeVersion: '2.1.1' }, null);
  assert.deepEqual([c2.installed, c2.version, c2.signedIn], [true, '2.1.1', null]);
  // a login past its end date is "sign in again" even if the CLI still says logged in
  assert.equal(enginesFromInfo(info, { ...view, loggedIn: true, error: null })[0].signedIn, false);
  assert.equal(enginesFromInfo(info, { ...view, state: 'ok', loggedIn: true, email: 'me@example.test', error: null })[0].account, 'me@example.test');
});

// ---------- through the server ----------

let neu: FakeAgent, old: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const get = (path: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) => fetch(base + path, { headers });
const PROBE = { checkedAt: '2026-11-23T10:00:00.000Z', engines: [
  { id: 'claude', installed: true, enabled: true, version: '2.1.400', binary: '/home/u/.local/bin/claude', signedIn: true, account: 'me@example.test', detail: null },
  { id: 'codex', installed: true, enabled: true, version: '0.130.0', binary: '/usr/bin/codex', signedIn: false, account: null, detail: 'Codex is not signed in' },
  { id: 'antigravity', installed: true, enabled: false, version: '1.5.14', binary: '/home/u/.local/bin/agy', signedIn: null, account: null, detail: 'disabled' },
] };
const engineCalls: any[] = [];
const authCalls: any[] = [];

before(async () => {
  neu = new FakeAgent('neu');
  neu.info = { name: 'neu', host: 'h1', platform: 'darwin', claudeVersion: '2.1.400', agentVersion: '0.20.0', protocol: 7, features: ['tools', 'claude-auth', 'engines'], tools: {} };
  neu.handlers['engines.status'] = async p => { engineCalls.push(p); return PROBE; };
  old = new FakeAgent('old');
  old.info = { name: 'old', host: 'h2', platform: 'linux', claudeVersion: '2.1.300', agentVersion: '0.19.2', protocol: 7, features: ['tools', 'claude-auth'], tools: { claude: { installed: true, version: '2.1.300' }, codex: { enabled: true, installed: true, version: '0.120.0' }, antigravity: { installed: false, cli: { enabled: true, installed: false, version: null } } } };
  old.handlers['claude.auth'] = async p => { authCalls.push(p); return { loggedIn: true, expiresAt: null, email: 'old@example.test', method: 'claude.ai', subscription: 'max', checkedAt: new Date().toISOString(), error: null }; };
  await neu.start(); await old.start();
  db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: 'Europe/Warsaw',
    machines: [{ name: 'neu', type: 'local', socket: neu.sock }, { name: 'old', type: 'local', socket: old.sock }, { name: 'gone', type: 'local', socket: join(mkdtempSync(join(tmpdir(), 'longhall-gone-')), 'none.sock') }] } as any;
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 8000 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => hub.get('neu').conn.status === 'online' && hub.get('old').conn.status === 'online', 5000, 'online');
});
after(async () => { hub.stop(); srv.close(); await neu.stop(); await old.stop(); neu.cleanup(); old.cleanup(); db.close(); });

test('agent with engines: engines.status with fresh, exact contract, macOS commands', async () => {
  const r = await get('/api/machines/neu/engines?fresh=1');
  assert.equal(r.status, 200);
  const j: any = await r.json();
  assert.deepEqual(Object.keys(j).sort(), ['checkedAt', 'engines', 'machine', 'platform']);
  assert.deepEqual([j.machine, j.platform, j.checkedAt], ['neu', 'darwin', PROBE.checkedAt]);
  assert.deepEqual(j.engines.map((e: any) => [e.id, e.state]), [['claude', 'ready'], ['codex', 'sign-in'], ['antigravity', 'disabled']]);
  for (const e of j.engines) assert.deepEqual(Object.keys(e).sort(), KEYS);
  assert.deepEqual(j.engines[0], { ...PROBE.engines[0], label: 'Claude Code', state: 'ready', install: installFor('claude', 'darwin'), signIn: signInFor('claude') });
  assert.deepEqual(engineCalls.pop(), { fresh: true });
  await get('/api/machines/neu/engines');
  assert.deepEqual(engineCalls.pop(), { fresh: false });
});

test('older agent: built from machine.info and the Claude Code login check', async () => {
  const j: any = await (await get('/api/machines/old/engines?fresh=1')).json();
  assert.deepEqual([j.machine, j.platform], ['old', 'linux']);
  assert.deepEqual(j.engines.map((e: any) => [e.id, e.installed, e.signedIn, e.state]), [['claude', true, true, 'ready'], ['codex', true, null, 'unknown'], ['antigravity', false, null, 'missing']]);
  assert.equal(j.engines[0].account, 'old@example.test');
  assert.deepEqual(authCalls.pop(), { fresh: true });
  assert.ok(!old.calls.some(c => c.method === 'engines.status'), 'never asked an agent without the feature');
  assert.deepEqual(j.engines[2].install.commands, ['curl -fsSL https://antigravity.google/cli/install.sh | bash']);
});

test('offline machine: 503 OFFLINE; unknown machine 404; a read-scoped service token may read', async () => {
  const off = await get('/api/machines/gone/engines');
  assert.equal(off.status, 503);
  assert.equal(((await off.json()) as any).error.code, 'OFFLINE');
  assert.equal((await get('/api/machines/nope/engines')).status, 404);
  const tok = db.createServiceToken('ro', ['read']);
  assert.equal((await get('/api/machines/neu/engines', { authorization: `Bearer ${tok}` })).status, 200);
  const none = db.createServiceToken('orders-only', ['orders']);
  assert.equal((await get('/api/machines/neu/engines', { authorization: `Bearer ${none}` })).status, 403);
});
