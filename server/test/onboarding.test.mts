// 0.20.0: onboarding (the setup page) - an untouched hub is never pending; the installer starts it once with the admin
// token (idempotent, never reopens a finished one); steps, finish and reopen only by the user in the web panel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir, hostname, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, VERSION } from '../src/http.mjs';
import { applyOnboarding, onboardingOf, startOnboarding, hubMachine, joinCommand, ONBOARDING_KEY, DEFAULT_INSTALL_URL } from '../src/onboarding.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const NOW = '2026-11-23T10:00:00.000Z';

// ---------- pure ----------

test('no row: not pending, no step done; unknown fields dropped', () => {
  assert.deepEqual(onboardingOf(null), { pending: false, startedAt: null, finishedAt: null, steps: { engines: false, folders: false, phone: false, machines: false, session: false } });
  assert.deepEqual(onboardingOf({ pending: 'yes', steps: { phone: true, extra: true }, startedAt: 'bad' }).steps.phone, true);
  assert.equal(onboardingOf({ pending: 'yes' }).pending, false);
  assert.equal(onboardingOf({ startedAt: 'bad' }).startedAt, null);
});

test('changes: step, finish, reopen; anything else is 400', () => {
  const r0 = onboardingOf(null);
  const r1 = applyOnboarding(r0, { step: 'folders', done: true }, NOW);
  assert.equal(r1.steps.folders, true);
  assert.equal(applyOnboarding(r1, { step: 'folders', done: false }, NOW).steps.folders, false);
  const f = applyOnboarding({ ...r1, pending: true, startedAt: NOW }, { finish: true }, '2026-11-23T11:00:00.000Z');
  assert.deepEqual([f.pending, f.startedAt, f.finishedAt], [false, NOW, '2026-11-23T11:00:00.000Z']);
  const o = applyOnboarding(f, { reopen: true }, '2026-11-24T00:00:00.000Z');
  assert.deepEqual([o.pending, o.startedAt, o.finishedAt, o.steps.folders], [true, NOW, null, true]);
  assert.equal(applyOnboarding(r0, { reopen: true }, NOW).startedAt, NOW, 'reopen sets startedAt when missing');
  for (const bad of [{ step: 'nope', done: true }, { step: 'phone' }, { step: 'phone', done: 'yes' }, {}, { finish: false }, null]) {
    assert.throws(() => applyOnboarding(r0, bad, NOW), (e: any) => e.status === 400);
  }
});

test('start: only a hub that never started (or finished) onboarding', () => {
  const s = startOnboarding(onboardingOf(null), NOW)!;
  assert.deepEqual([s.pending, s.startedAt, s.finishedAt], [true, NOW, null]);
  assert.equal(startOnboarding(s, NOW), null);
  assert.equal(startOnboarding({ ...s, pending: false, finishedAt: NOW }, NOW), null);
});

test('hub machine: first local machine from the config; join command', () => {
  assert.equal(hubMachine({ machines: [{ name: 'r', type: 'ssh' }, { name: 'mac', type: 'local' }, { name: 'tun', type: 'local' }] } as any), 'mac');
  assert.equal(hubMachine({ machines: [{ name: 'r', type: 'ssh' }] } as any), null);
  assert.equal(joinCommand('https://longhall.ai/install.sh', 'marcin', 'box'), 'curl -fsSL https://longhall.ai/install.sh | bash -s -- join --hub marcin@box');
});

// ---------- through the server ----------

let db: Db, hub: Hub, srv: LonghallServer, base: string, cfg: ServerConfig;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (method: 'GET' | 'POST', path: string, auth: Record<string, string>, body?: any) =>
  fetch(base + path, { method, headers: { ...auth, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const admin = { authorization: `Bearer ${TOKEN}` };
let web: Record<string, string>;

before(async () => {
  db = new Db(':memory:');
  const dead = join(mkdtempSync(join(tmpdir(), 'longhall-onb-')), 'none.sock');
  cfg = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost:8740', allowedHosts: [], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 1e9, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: 'Europe/Warsaw',
    machines: [{ name: 'remote', type: 'ssh', ssh: ['x'] }, { name: 'hubmac', type: 'local', socket: dead }] } as any;
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 60e3 });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 100 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  web = { cookie: `longhall_sid=${db.createWebSession('synthetic onboarding panel')}` };
});
after(async () => { hub.stop(); srv.close(); db.close(); });

test('untouched hub: pending false, exact shape, hub and join info', async () => {
  const r = await req('GET', '/api/onboarding', web);
  assert.equal(r.status, 200);
  const j: any = await r.json();
  assert.deepEqual(Object.keys(j).sort(), ['finishedAt', 'hub', 'join', 'pending', 'startedAt', 'steps']);
  assert.deepEqual([j.pending, j.startedAt, j.finishedAt], [false, null, null]);
  assert.deepEqual(j.steps, { engines: false, folders: false, phone: false, machines: false, session: false });
  assert.deepEqual(j.hub, { version: VERSION, machine: 'hubmac', user: userInfo().username, host: hostname(), port: cfg.port, publicUrl: 'http://localhost:8740' });
  assert.deepEqual(j.join, { installUrl: DEFAULT_INSTALL_URL, command: `curl -fsSL ${DEFAULT_INSTALL_URL} | bash -s -- join --hub ${userInfo().username}@${hostname()}` });
  assert.equal(db.kvGet(ONBOARDING_KEY), null, 'reading never creates the row');
});

test('start: admin token only, idempotent, never reopens a finished onboarding', async () => {
  const svc = db.createServiceToken('disp', ['read', 'sessions', 'orders']);
  assert.equal((await req('POST', '/api/onboarding/start', { authorization: `Bearer ${svc}` }, {})).status, 403);
  assert.equal((await req('POST', '/api/onboarding/start', web, {})).status, 403);
  assert.equal(db.kvGet(ONBOARDING_KEY), null);
  const a: any = await (await req('POST', '/api/onboarding/start', admin, {})).json();
  assert.equal(a.pending, true);
  assert.ok(a.startedAt);
  assert.equal(a.hub.machine, 'hubmac');
  const b: any = await (await req('POST', '/api/onboarding/start', admin, {})).json();
  assert.equal(b.startedAt, a.startedAt, 'second start changes nothing');
  // finish in the panel, then the installer runs again: stays finished
  const f: any = await (await req('POST', '/api/onboarding', web, { finish: true })).json();
  assert.deepEqual([f.pending, f.startedAt], [false, a.startedAt]);
  assert.ok(f.finishedAt);
  const c: any = await (await req('POST', '/api/onboarding/start', admin, {})).json();
  assert.deepEqual([c.pending, c.finishedAt], [false, f.finishedAt]);
});

test('changes: only the web panel; steps, reopen, 400 on unknown steps', async () => {
  const svc = db.createServiceToken('ro', ['read']);
  assert.equal((await req('GET', '/api/onboarding', { authorization: `Bearer ${svc}` })).status, 200, 'read scope may read');
  assert.equal((await req('POST', '/api/onboarding', { authorization: `Bearer ${svc}` }, { step: 'phone', done: true })).status, 403);
  const t = await req('POST', '/api/onboarding', admin, { step: 'phone', done: true });
  assert.equal(t.status, 403);
  assert.match(((await t.json()) as any).error.message, /only the user in the web panel/);
  const s: any = await (await req('POST', '/api/onboarding', web, { step: 'phone', done: true })).json();
  assert.equal(s.steps.phone, true);
  assert.equal((await req('POST', '/api/onboarding', web, { step: 'nope', done: true })).status, 400);
  assert.equal((await req('POST', '/api/onboarding', web, {})).status, 400);
  const o: any = await (await req('POST', '/api/onboarding', web, { reopen: true })).json();
  assert.deepEqual([o.pending, o.finishedAt, o.steps.phone], [true, null, true]);
  const g: any = await (await req('GET', '/api/onboarding', admin)).json();
  assert.deepEqual([g.pending, g.steps.phone], [true, true]);
});

test('installUrl from the config goes into the join command', async () => {
  cfg.installUrl = 'https://example.test/longhall/install.sh';
  try {
    const j: any = await (await req('GET', '/api/onboarding', web)).json();
    assert.equal(j.join.installUrl, 'https://example.test/longhall/install.sh');
    assert.match(j.join.command, /^curl -fsSL https:\/\/example\.test\/longhall\/install\.sh \| bash -s -- join --hub \S+@\S+$/);
  } finally { delete cfg.installUrl; }
});
