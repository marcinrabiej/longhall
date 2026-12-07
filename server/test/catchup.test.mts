// 0.17.2: a cron tick lost in a server restart is caught up once, a minute after the scheduler starts - the tick the
// old process took but never recorded (15.11, daily-report 22:30: a deploy killed it during the limit probe) and a
// tick that fell into the downtime; never a tick older than 30 minutes, one with a run recorded, or before the delay.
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
import { missedTick, tickLabel, CATCHUP_MIN, CATCHUP_DELAY_MS } from '../src/routines.mjs';
import { localKey } from '../../collector/src/lib/cron.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); } throw new Error('not met in time'); }
const MIN = 60e3;

test('missedTick: the latest tick in the window without a run at or after it, not before the last edit', () => {
  const tz = 'Europe/Warsaw';
  const t = Date.parse('2026-11-15T21:30:00Z'); // 22:30 in Warsaw
  const cron = '30 22 * * *';
  assert.deepEqual([CATCHUP_MIN, CATCHUP_DELAY_MS], [30, 60e3]);
  const m = missedTick(cron, t + 74e3, t - 86400e3, Date.parse('2026-11-15T21:15:07Z'), tz)!;
  assert.equal(m.tickMs, t);
  assert.equal(tickLabel(m.tickMs, tz), '22:30');
  assert.equal(missedTick(cron, t + 74e3, t - 86400e3, null, tz)!.tickMs, t, 'no run ever');
  assert.equal(missedTick(cron, t + 74e3, t - 86400e3, t + 2e3, tz), null, 'a run was recorded after the tick');
  assert.equal(missedTick(cron, t + 31 * MIN, t - 86400e3, null, tz), null, 'older than 30 minutes');
  assert.equal(missedTick(cron, t + 29 * MIN, t - 86400e3, null, tz)!.tickMs, t);
  assert.equal(missedTick(cron, t + 5 * MIN, t + 10e3, null, tz), null, 'edited after the tick');
  assert.equal(missedTick('*/15 * * * *', t + 20 * MIN, 0, t + 1e3, tz)!.tickMs, t + 15 * MIN, 'only the latest tick, once');
});

// ---------- through the scheduler ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const J = async (path: string, body?: any) => {
  const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
};

before(async () => {
  fa = new FakeAgent();
  await fa.start();
  db = new Db(':memory:');
  const armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-cu-'));
  writeFileSync(join(armoryDir, 'armory.json'), JSON.stringify({ name: 'rt', kind: 'personal' }));
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: 'UTC', armories: [{ name: 'rt', node: null, path: armoryDir }] } as any;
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
  hub.get('fake').conn.info = { name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.330', agentVersion: '0.17.2', protocol: 7, features: ['routine-sessions', 'routine-steps'] };
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

/** a daily routine with its tick at `tickMs` (a few minutes ahead, so the tick never precedes its creation) */
const T0 = Math.ceil((Date.now() + 3 * MIN) / MIN) * MIN;
async function mkRoutine(name: string, tickMs = T0) {
  const d = new Date(tickMs);
  const { routine } = await J('/api/routines', { name, cron: `${d.getUTCMinutes()} ${d.getUTCHours()} * * *`, tz: 'UTC', session: { machine: 'fake', cwd: '/home/dev/x', model: 'haiku', permissionMode: 'default', prompt: { armory: 'rt' } }, maxRuntimeMin: 5 });
  await J(`/api/routines/${routine.id}/prompt`, { content: '# Report\n\nWrite it and stop.' });
  return routine;
}
const runs = (id: number) => db.routineRuns(id, 50);
const R = (s: LonghallServer) => (s as any).routines;

test('a tick the old process took but never recorded is caught up once, a minute after the start, with a note', async () => {
  const r = await mkRoutine('cu-lost');
  // the old process stored the tick key and died before the run row (the 15.11 case)
  db.updateRoutine(r.id, { last_tick_key: localKey(T0, 'UTC') }, false);
  R(srv).catchUpAt = T0 + 60e3;
  await R(srv).tick(T0 + 14e3);
  assert.equal(runs(r.id).length, 0, 'the plain tick sees it as done, and the catch-up waits for its minute');
  await R(srv).tick(T0 + 74e3);
  const x = runs(r.id);
  assert.equal(x.length, 1);
  assert.equal(x[0].trigger, 'cron');
  assert.match(x[0].reason, /^catching up the \d\d:\d\d run missed while the server restarted/);
  await R(srv).tick(T0 + 84e3);
  assert.equal(runs(r.id).length, 1, 'one pass only');
});

test('a tick inside a downtime longer than the 2-minute window is caught up; one older than 30 minutes is not', async () => {
  const a = await mkRoutine('cu-down', T0 + MIN);
  const b = await mkRoutine('cu-down-2', T0 + 2 * MIN);
  R(srv).catchUpAt = 0;
  // the server is back 25 minutes after a's tick (24 after b's): both caught up in the same pass
  await R(srv).tick(T0 + MIN + 25 * MIN);
  assert.equal(runs(a.id).length, 1);
  assert.match(runs(a.id)[0].reason, /catching up/);
  assert.equal(runs(b.id).length, 1);
  const c = await mkRoutine('cu-old', T0 + 3 * MIN);
  R(srv).catchUpAt = 0;
  await R(srv).tick(T0 + 3 * MIN + 31 * MIN);
  assert.equal(runs(c.id).length, 0, 'older than 30 minutes');
});

test('a tick with a run recorded is never repeated, and nothing is caught up before the minute after the start', async () => {
  const r = await mkRoutine('cu-done', T0 + 4 * MIN);
  R(srv).catchUpAt = null;
  await R(srv).tick(T0 + 4 * MIN + 5e3);
  assert.equal(runs(r.id).length, 1, 'the normal tick');
  // the test clock is ahead of the real one: the row gets the tick's time, as it would in production
  db.updateRoutineRun(runs(r.id)[0].id, { at: new Date(T0 + 4 * MIN + 5e3).toISOString() });
  R(srv).catchUpAt = 0;
  await R(srv).tick(T0 + 4 * MIN + 70e3);
  assert.equal(runs(r.id).length, 1, 'already recorded');
  const q = await mkRoutine('cu-early', T0 + 5 * MIN);
  R(srv).catchUpAt = T0 + 5 * MIN + 10 * MIN;
  await R(srv).tick(T0 + 5 * MIN + 5 * MIN);
  assert.equal(runs(q.id).length, 0, 'before the catch-up minute');
});
