// 0.24.0: account profiles on the hub - the active profile per machine, the profile a new session starts on (the active
// one unless named, the coordinator too since 0.27.8; never for a routine run), older agents, the panel-only routes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const TOKEN = 'profiles-token';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let fa: FakeAgent, old: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, web: string;
const PROFILES = [{ id: 'default', name: 'Marcin', isDefault: true }, { id: 'anna', name: 'Anna', isDefault: false }];

before(async () => {
  fa = new FakeAgent('node-a');
  old = new FakeAgent('node-old');
  await fa.start(); await old.start();
  fa.handlers['machine.info'] = () => ({ name: 'node-a', protocol: 7, agentVersion: '0.24.0', features: ['profiles', 'tools', 'codex', 'antigravity'] });
  fa.handlers['profiles.list'] = () => ({ profiles: PROFILES, platform: 'darwin' });
  web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9,
    machines: [{ name: 'node-a', type: 'local', socket: fa.sock }, { name: 'node-old', type: 'local', socket: old.sock }] } as unknown as ServerConfig;
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  (cfg as any).port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${(cfg as any).port}`;
  hub.start();
  for (let i = 0; i < 200 && (hub.get('node-a').conn.status !== 'online' || hub.get('node-old').conn.status !== 'online'); i++) await sleep(25);
});
after(async () => { hub?.stop(); srv?.close(); db?.close(); await fa?.stop(); await old?.stop(); fa?.cleanup(); old?.cleanup(); rmSync(web, { recursive: true, force: true }); });

const req = (path: string, body?: any, token = TOKEN) => fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
const created = () => fa.created.at(-1)?.recipe ?? fa.created.at(-1);
const create = (recipe: any, m = 'node-a') => hub.call({ actor: 'test' }, m, 'sessions.create', { recipe });

test('the active profile: default until set, only an existing one, an event and an audit row', async () => {
  assert.deepEqual((await (await req('/api/profiles/active')).json()).active, { 'node-a': 'default', 'node-old': 'default' });
  assert.equal((await req('/api/machines/node-a/profiles/active', { id: 'nobody' })).status, 400);
  const events: any[] = [];
  hub.on('event', (e: any) => { if (e.type === 'settings') events.push(e); });
  assert.equal((await req('/api/machines/node-a/profiles/active', { id: 'anna' })).status, 200);
  assert.equal(hub.activeProfile('node-a'), 'anna');
  assert.ok(events.some(e => e.key === 'profiles.active' && e.machine === 'node-a' && e.id === 'anna'));
  assert.ok(db.auditList(50).some((a: any) => a.method === 'profiles.active'));
  const list = await (await req('/api/machines/node-a/profiles')).json();
  assert.equal(list.active, 'anna');
});

test('a new session starts on the active profile unless it names one, the coordinator too (0.27.8); routine runs bring their own', async () => {
  await create({ cwd: '/w', name: 'a' });
  assert.equal(created().profile, 'anna');
  await create({ cwd: '/w', name: 'b', profile: 'default' });
  assert.equal(created().profile, undefined, 'the default profile is sent as none');
  await create({ cwd: '/w', name: 'c', role: 'jarl' });
  assert.equal(created().profile, 'anna', 'Jarl follows the active account');
  await create({ cwd: '/w', name: 'c2', role: 'jarl', profile: 'default' });
  assert.equal(created().profile, undefined, 'Jarl on the default account when named')
  await create({ cwd: '/w', name: 'd', tool: 'codex' });
  assert.equal(created().profile, 'anna', 'every tool');
});

test('an agent without profiles: no profile is pushed on it, a named one is refused', async () => {
  await create({ cwd: '/w', name: 'e' }, 'node-old');
  assert.equal((old.created.at(-1)?.recipe ?? old.created.at(-1)).profile, undefined);
  db.kvSet('profiles.active:node-old', 'anna');
  await assert.rejects(create({ cwd: '/w', name: 'f' }, 'node-old'), /no account profiles/);
});

test('service tokens may not manage profiles or switch the active one', async () => {
  const svc = db.createServiceToken('disp', ['read', 'sessions']);
  assert.equal((await req('/api/machines/node-a/profiles', undefined, svc)).status, 403);
  assert.equal((await req('/api/machines/node-a/profiles/active', { id: 'default' }, svc)).status, 403);
  assert.equal((await req('/api/machines/node-a/profiles/anna/login', { tool: 'claude' }, svc)).status, 403);
});

test('0.24.5: the dispatcher (scope sessions) lists profiles without logins and switches the active one; read-only tokens cannot', async () => {
  const disp = db.createServiceToken('disp2', ['read', 'sessions', 'orders']);
  const ro = db.createServiceToken('ro', ['read']);
  const brief = await (await req('/api/machines/node-a/profiles/brief', undefined, disp)).json();
  assert.deepEqual(brief.profiles, [{ id: 'default', name: 'Marcin', isDefault: true }, { id: 'anna', name: 'Anna', isDefault: false }]);
  assert.equal(typeof brief.active, 'string');
  assert.equal((await req('/api/machines/node-a/profiles/brief', undefined, ro)).status, 403);
  assert.equal((await req('/api/machines/node-a/profiles/active/set', { id: 'anna' }, ro)).status, 403);
  assert.equal((await req('/api/machines/node-a/profiles/active/set', { id: 'nobody' }, disp)).status, 400);
  hub.setActiveProfile('node-a', 'default', 'test');
  const set = await req('/api/machines/node-a/profiles/active/set', { id: 'anna' }, disp);
  assert.equal(set.status, 200);
  assert.deepEqual(await set.json(), { ok: true, machine: 'node-a', active: 'anna', was: 'default' });
  assert.equal(hub.activeProfile('node-a'), 'anna');
  assert.ok(db.auditList(50).some((a: any) => a.method === 'profiles.active' && /disp2/.test(a.actor)));
  await create({ cwd: '/w', name: 'g' });
  assert.equal(created().profile, 'anna', 'a new session starts on the switched profile');
  // the panel-only routes stay panel-only (the logins of the profiles)
  assert.equal((await req('/api/machines/node-a/profiles?logins=1', undefined, disp)).status, 403);
});
