// 0.17.1: Claude Code login of the machines - a routine on a logged-out machine ends as "auth_expired" (reason,
// notification) without a session; a login ending within 7 days is a warning (machine tree + one notification); an
// unknown answer, a failed check or an agent without `claude-auth` never block a run.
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
import { authView, gateReason, WARN_DAYS } from '../src/claudeauth.mjs';
import { RESULT_LABEL } from '../src/routines.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); }
  throw new Error(`${what}: not met in time`);
}
const DAY = 86400e3;
const st = (x: Record<string, unknown>) => ({ loggedIn: true, expiresAt: null, email: 'me@example.test', method: 'claude.ai', subscription: 'max', checkedAt: new Date().toISOString(), error: null, ...x }) as any;

// ---------- pure ----------

test('authView: ok, ending within 7 days, logged out or past the end, unknown', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(WARN_DAYS, 7);
  assert.equal(authView(st({ expiresAt: '2026-12-30T12:00:00Z' }), now).state, 'ok');
  assert.equal(authView(st({}), now).state, 'ok', 'logged in without an end date');
  const soon = authView(st({ expiresAt: '2026-12-14T21:18:34.979Z' }), now);
  assert.deepEqual([soon.state, soon.daysLeft], ['expiring', 4.4]);
  assert.equal(authView(st({ expiresAt: '2026-12-10T11:00:00Z' }), now).state, 'expired', 'past the end even if the CLI still says logged in');
  assert.equal(authView(st({ loggedIn: false, error: 'Login reached its time limit' }), now).state, 'expired');
  assert.equal(authView(st({ loggedIn: null, error: 'timeout' }), now).state, 'unknown');
  assert.equal(gateReason('remote', authView(st({ expiresAt: '2026-12-14T21:18:34Z' }), now)), null, 'ending soon still runs');
  assert.equal(gateReason('remote', authView(st({ loggedIn: null }), now)), null, 'unknown never blocks');
  assert.match(gateReason('remote', authView(st({ loggedIn: false, error: 'Login reached its time limit' }), now))!, /^Claude Code on remote is not logged in \(Login reached its time limit\) - log in again on remote \(claude, then \/login\)/);
  assert.match(gateReason('remote', authView(st({ expiresAt: '2026-12-10T11:00:00Z' }), now))!, /login on remote ended 2026-12-10 11:00 UTC/);
  assert.equal(RESULT_LABEL.auth_expired, 'Claude login expired');
});

// ---------- through the server ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const J = async (path: string, body?: any) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const INFO = (features: string[]) => ({ name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.330', agentVersion: '0.17.1', protocol: 7, features });
const FEATURES = ['routine-sessions', 'routine-steps', 'claude-auth'];
let auth: () => any = () => st({ expiresAt: new Date(Date.now() + 25 * DAY).toISOString() });
const authCalls: any[] = [];
const notified = (pre: string) => db.notifications(200).filter(n => n.key.startsWith(pre));

before(async () => {
  fa = new FakeAgent();
  fa.handlers['claude.auth'] = async p => { authCalls.push(p); return auth(); };
  await fa.start();
  db = new Db(':memory:');
  const armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-auth-'));
  writeFileSync(join(armoryDir, 'armory.json'), JSON.stringify({ name: 'rt', kind: 'personal' }));
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: 'Europe/Warsaw', armories: [{ name: 'rt', node: null, path: armoryDir }] } as any;
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 8000 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  srv.orders.watch();
  srv.startServices();
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
  hub.get('fake').conn.info = INFO(FEATURES);
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

async function mkRoutine(name: string) {
  const { routine } = await J('/api/routines', { name, cron: '0 3 1 1 *', session: { machine: 'fake', cwd: '/home/dev/x', model: 'haiku', permissionMode: 'default', prompt: { armory: 'rt' } }, maxRuntimeMin: 5 });
  await J(`/api/routines/${routine.id}/prompt`, { content: '# Report\n\nWrite it and stop.' });
  return routine;
}
const machineAuth = async () => hub.machineNode(hub.get('fake')).claudeAuth;

test('logged out: the run ends as auth_expired with the reason and a notification, no session is started', async () => {
  const r = await mkRoutine('auth-out');
  auth = () => st({ loggedIn: false, expiresAt: null, error: 'Login reached its time limit · Please run /login' });
  const n0 = fa.created.length, c0 = authCalls.length;
  const x = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(x.run.result, 'auth_expired');
  assert.match(x.run.reason, /Claude Code on fake is not logged in \(Login reached its time limit · Please run \/login\).*claude, then \/login/);
  assert.equal(fa.created.length, n0, 'no session');
  assert.deepEqual(authCalls.slice(c0).map(p => p.fresh), [true], 'asked fresh, right before the session');
  const d = (await J(`/api/routines/${r.id}`)).routine;
  const run = d.runs.find((y: any) => y.id === x.run.runId);
  assert.deepEqual([run.result, run.resultLabel, run.sessionId], ['auth_expired', 'Claude login expired', null]);
  assert.equal(d.lastResult, 'auth_expired');
  await until(() => notified(`routine-run:${x.run.runId}:auth_expired`).length === 1, 3000, 'run notification');
  assert.equal(notified('claude-auth:fake:expired:').length, 1, 'the machine itself: logged out');
  assert.equal((await machineAuth()).state, 'expired', 'the panel sees it on the machine');
  // a second run: its own run notification, the machine one is not repeated the same day
  const y = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(y.run.result, 'auth_expired');
  await sleep(50);
  assert.equal(notified('claude-auth:fake:expired:').length, 1);
});

test('logged in again: the run starts; a login ending within 7 days warns once and still runs', async () => {
  const r = await mkRoutine('auth-soon');
  const end = new Date(Date.now() + 3 * DAY + 3600e3).toISOString();
  auth = () => st({ expiresAt: end });
  const n0 = fa.created.length;
  const x = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(x.run.result, 'running');
  assert.equal(fa.created.length, n0 + 1);
  const a = await machineAuth();
  assert.deepEqual([a.state, a.expiresAt], ['expiring', end]);
  const warn = notified('claude-auth:fake:expiring:');
  assert.equal(warn.length, 1);
  assert.match(warn[0].title, /Claude Code login on fake ends in 3 days/);
  await srv.claudeAuth.checkAll();
  assert.equal(notified('claude-auth:fake:expiring:').length, 1, 'once per login end');
});

test('an unknown answer, a failing check and an agent without claude-auth never block a run', async () => {
  auth = () => st({ loggedIn: null, error: "error: unknown command 'auth'" });
  assert.equal((await J(`/api/routines/${(await mkRoutine('auth-unknown')).id}/run`, {})).run.result, 'running');
  assert.equal((await machineAuth()).state, 'unknown');
  auth = () => { throw new Error('agent busy'); };
  assert.equal((await J(`/api/routines/${(await mkRoutine('auth-failing')).id}/run`, {})).run.result, 'running');
  auth = () => st({ loggedIn: false });
  hub.get('fake').conn.info = INFO(['routine-sessions', 'routine-steps']);
  const c0 = authCalls.length;
  assert.equal((await J(`/api/routines/${(await mkRoutine('auth-old-agent')).id}/run`, {})).run.result, 'running', 'an older agent is not asked');
  assert.equal(authCalls.length, c0);
  hub.get('fake').conn.info = INFO(FEATURES);
});
