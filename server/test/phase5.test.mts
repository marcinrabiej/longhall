// Routines (cron in a fixture time zone with DST, policies, limit threshold, maximum runtime, session end after the
// report), limit reading, notifications (ntfy disabled without a topic), machine bootstrap through a fake ssh (missing requirements with hints, prefix, connector, removal).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub, routineSessionsAvailable, routineStepsAvailable } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { dueTick, evaluatePolicies, overRuntime, routineRow, RoutineError } from '../src/routines.mjs';
import { describeCron } from '../../collector/src/lib/cron.mjs';
import { currentFromReadings } from '../src/limits.mjs';
import { Notifier, NtfySink, stalePermissions, waitingFormNotices } from '../src/notify.mjs';
import { parseProbe, missing, sshArgs, validateAdd, targetPaths, BUNDLE_FILES } from '../src/bootstrap.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); }
  throw new Error(`${what}: not met in time`);
}
const TZ = 'Europe/Warsaw'; // fixture time zone (DST changes on 29 Mar and 25 Oct 2026)

// ---------- pure functions: routines ----------

test('dueTick: tick in the window, wall clock key, no catch-up before creation, DST changes', () => {
  const at = (s: string) => Date.parse(s);
  // every minute: 10:05:20 -> tick 10:05
  const d = dueTick('* * * * *', at('2026-11-02T10:05:20Z'), null, at('2026-11-02T10:00:00Z'), TZ)!;
  assert.equal(new Date(d.tickMs).toISOString(), '2026-11-02T10:05:00.000Z');
  assert.equal(d.key, '2026-11-02 11:05');
  assert.equal(dueTick('* * * * *', at('2026-11-02T10:05:40Z'), d.key, at('2026-11-02T10:00:00Z'), TZ), null, 'the same tick a second time');
  assert.equal(dueTick('* * * * *', at('2026-11-02T10:05:20Z'), null, at('2026-11-02T10:05:10Z'), TZ), null, 'tick before creation');
  assert.ok(dueTick('* * * * *', at('2026-11-02T10:06:01Z'), d.key, at('2026-11-02T10:05:10Z'), TZ));
  // 08:30 Mon-Fri in winter time = 07:30 UTC; outside the 2 min window - no catch-up
  assert.ok(dueTick('30 8 * * 1-5', at('2026-11-02T07:31:00Z'), null, 0, TZ));
  assert.equal(dueTick('30 8 * * 1-5', at('2026-11-02T07:40:00Z'), null, 0, TZ), null);
  assert.equal(dueTick('30 8 * * 1-5', at('2026-11-01T07:30:30Z'), null, 0, TZ), null, 'Sunday');
  // autumn DST change: 02:30 twice, the same key -> the second occurrence is skipped
  const a = dueTick('30 2 * * *', at('2026-10-25T00:30:30Z'), null, 0, TZ)!;
  assert.equal(dueTick('30 2 * * *', at('2026-10-25T01:30:30Z'), a.key, 0, TZ), null);
  // spring: 02:30 does not exist on 29 Mar
  assert.equal(dueTick('30 2 * * *', at('2026-03-29T01:30:30Z'), null, 0, TZ), null);
  // another time zone gives another wall clock key
  assert.equal(dueTick('* * * * *', at('2026-11-02T10:05:20Z'), null, 0, 'UTC')!.key, '2026-11-02 10:05');
});

test('policies: running order, concurrency, limit threshold (also without a reading)', () => {
  const r = { max_concurrent: 1, skip_if_running: 1, limit_threshold: 85 };
  assert.deepEqual(evaluatePolicies(r, { running: 0, limitPct: 10 }), { run: true, note: undefined });
  assert.equal((evaluatePolicies(r, { running: 1, limitPct: 10 }) as any).result, 'skipped_running');
  assert.equal((evaluatePolicies({ ...r, skip_if_running: 0, max_concurrent: 2 }, { running: 1, limitPct: 10 }) as any).run, true);
  assert.equal((evaluatePolicies({ ...r, skip_if_running: 0, max_concurrent: 2 }, { running: 2, limitPct: 10 }) as any).result, 'skipped_running');
  const lim = evaluatePolicies(r, { running: 0, limitPct: 86, limitSource: 'test override' }) as any;
  assert.equal(lim.result, 'skipped_limit');
  assert.match(lim.reason, /86% >= threshold 85%.*test override/);
  assert.equal((evaluatePolicies(r, { running: 0, limitPct: 85 }) as any).result, 'skipped_limit', 'threshold inclusive');
  assert.equal((evaluatePolicies({ ...r, limit_threshold: null }, { running: 0, limitPct: 99 }) as any).run, true);
  assert.match((evaluatePolicies(r, { running: 0, limitPct: null }) as any).note, /no limit reading/);
});

test('maximum runtime and routine definition validation', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  assert.equal(overRuntime({ started_at: '2026-11-02T11:00:00Z', status: 'in_progress' }, 30, now), true);
  assert.equal(overRuntime({ started_at: '2026-11-02T11:45:00Z', status: 'in_progress' }, 30, now), false);
  assert.equal(overRuntime({ started_at: '2026-11-02T11:00:00Z', status: 'review' }, 30, now), false);
  assert.equal(overRuntime({ started_at: '2026-11-02T11:00:00Z', status: 'in_progress', timeout_at: '2026-11-02T11:40:00Z' }, 30, now), false, 'once');
  const tpl = { title: 't', brief: 'b', machine: 'fake', cwd: '/x' };
  const row = routineRow({ name: 'test-a', cron: '* * * * *', template: tpl });
  assert.equal(row.limit_threshold, 85);
  assert.equal(row.max_concurrent, 1);
  assert.equal(row.skip_if_running, 1);
  assert.equal(row.max_runtime_min, 60);
  assert.equal(JSON.parse(row.template).permissionMode, 'default');
  assert.throws(() => routineRow({ name: 'x a', cron: '* * * * *', template: tpl }), RoutineError);
  assert.throws(() => routineRow({ name: 'ok', cron: '* * *', template: tpl }), /cron/);
  assert.throws(() => routineRow({ name: 'ok', cron: '* * * * *', template: { ...tpl, permissionMode: 'bypassPermissions' } }), /bypassPermissions/);
  assert.throws(() => routineRow({ name: 'ok', cron: '* * * * *', template: { ...tpl, cwd: 'rel' } }), /cwd/);
  assert.deepEqual(Object.keys(routineRow({ enabled: false }, true)), ['enabled']);
});

// Synthetic reset schedule: 9 Nov 2024 10:00 UTC; readings are invented.
test('limit: current week, highest percentage (tie -> earliest), reset in the past = no reading', () => {
  const now = Date.parse('2024-11-04T12:00:00Z');
  const R = 1731146400; // Synthetic reset: 9 Nov 2024 10:00 UTC
  const c = currentFromReadings([
    { ts: '2024-11-04T10:00:00Z', seven_day_pct: 8, seven_day_resets_at: R, machine: 'laptop' },
    { ts: '2024-11-04T09:00:00Z', seven_day_pct: 8, seven_day_resets_at: R, machine: 'hub' },
    { ts: '2024-11-03T09:00:00Z', seven_day_pct: 99, seven_day_resets_at: R - 7 * 86400, machine: 'laptop' },
  ], now);
  assert.deepEqual([c.pct, c.machine, c.source], [8, 'hub', 'statusline']);
  assert.equal(currentFromReadings([{ ts: 'x', seven_day_pct: 50, seven_day_resets_at: Math.floor(now / 1000) - 10 }], now).pct, null);
  assert.equal(currentFromReadings([], now).source, 'none');
});

test('notifications: ntfy disabled without a topic; with a topic JSON to the ntfy server; deduplication by key', async () => {
  const db = new Db(':memory:');
  const evs: any[] = [];
  const off = new Notifier(db, e => evs.push(e), {});
  assert.equal(off.sinks.length, 0, 'no external sinks by default');
  assert.ok(off.notify({ kind: 'review', key: 'k1', title: 'Order #1 ready for review', url: '#/o/1' }));
  assert.equal(off.notify({ kind: 'review', key: 'k1', title: 'second time' }), null);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'notify');
  // fake ntfy server
  const got: any[] = [];
  const ntfy = createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { got.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.end('{}'); }); });
  await new Promise<void>(r => ntfy.listen(0, '127.0.0.1', () => r()));
  const port = (ntfy.address() as any).port;
  const on = new Notifier(db, () => {}, { ntfy: { topic: 'longhall-test', server: `http://127.0.0.1:${port}`, token: 'tk', clickBase: 'http://localhost:8740' } });
  assert.deepEqual(on.sinks.map(s => s.name), ['ntfy']);
  on.notify({ kind: 'permission', key: 'p1', title: 'Permission request waiting: Bash', body: 'session x', url: '#/s/m/s' });
  await until(() => got.length === 1);
  assert.deepEqual([got[0].body.topic, got[0].body.title, got[0].body.priority, got[0].body.click, got[0].auth], ['longhall-test', 'Permission request waiting: Bash', 4, 'http://localhost:8740/#/s/m/s', 'Bearer tk']);
  await until(() => !!db.notifications(10).find(n => n.key === 'p1')?.sent);
  assert.equal(db.notifications(10).find(n => n.key === 'p1').sent, 'ntfy: ok');
  const kinds = new NtfySink({ topic: 't', server: `http://127.0.0.1:${port}`, kinds: ['failure'] });
  await kinds.send({ id: 9, at: '', kind: 'review', key: 'x', title: 'x', body: null, url: null });
  assert.equal(got.length, 1, 'a kind outside the list is not sent');
  ntfy.close(); db.close();
  assert.equal(stalePermissions([{ createdAt: new Date(Date.now() - 31e3).toISOString() }, { createdAt: new Date().toISOString() }], Date.now()).length, 1);
});

test('bootstrap: validation, ssh arguments, machine probe and missing requirements with hints, prefix paths', () => {
  assert.equal(validateAdd({ name: 'remote-bootstrap-test', host: '127.0.0.1', user: 'dev', keyPath: '~/.ssh/k', prefix: '~/.longhall-bootstrap-test', directories: ['~/longhall-test'] }, ['laptop']), null);
  assert.match(validateAdd({ name: 'laptop', host: 'h', user: 'u' }, ['laptop'])!, /already registered/);
  assert.match(validateAdd({ name: 'x1', host: 'h;rm', user: 'u' }, [])!, /host/);
  assert.match(validateAdd({ name: 'x1', host: 'h', user: 'u', prefix: '/etc' }, [])!, /prefix/);
  assert.match(validateAdd({ name: 'x1', host: 'h', user: 'u', directories: ['~/a;rm -rf'] }, [])!, /directories/);
  assert.deepEqual(sshArgs({ host: 'h', user: 'u', keyPath: '~/.ssh/k', port: 2222, jump: 'j@b' }, '/kh'), ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'UserKnownHostsFile=/kh ~/.ssh/known_hosts', '-o', 'StrictHostKeyChecking=accept-new', '-i', '~/.ssh/k', '-o', 'IdentitiesOnly=yes', '-p', '2222', '-J', 'j@b', 'u@h']);
  const p = parseProbe('home=/home/u\nos=Linux\narch=x86_64\nnode=/usr/bin/node\nnode_version=v20.1.0\ntar=yes\n');
  assert.deepEqual(missing(p).map(x => x.what), ['node >= 22 (found v20.1.0)', 'tmux', 'claude (Claude Code)']);
  assert.match(missing(p)[1].hint, /apt-get install -y tmux/);
  assert.match(missing({ ...p, os: 'Darwin', tmux: null })[1].hint, /brew install tmux/);
  assert.deepEqual(targetPaths('/home/u', '~/.longhall-bt'), { prefix: '/home/u/.longhall-bt', inst: '/home/u/.longhall-bt/share', incoming: '/home/u/.longhall-bt/incoming', state: '/home/u/.longhall-bt/state' });
  assert.equal(targetPaths('/home/u', null).inst, '/home/u/.local/share/longhall');
});

// ---------- API on the fake agent: routines, limit, notifications, bootstrap ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, bin: string, sshLog: string, bundle: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, tok = TOKEN) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const J = async (path: string, body?: any, tok?: string) => { const r = await req(path, body, tok); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; };

before(async () => {
  fa = new FakeAgent();
  await fa.start();
  db = new Db(':memory:');
  // fake ssh: machine probe, tar upload, install.sh, uninstall and a "connect" bridge to the fake agent
  bin = mkdtempSync(join(tmpdir(), 'longhall-ssh5-'));
  sshLog = join(bin, 'ssh.log');
  writeFileSync(join(bin, 'fake-ssh.cjs'), `
const fs = require('fs'); const net = require('net');
const args = process.argv.slice(2); const cmd = args[args.length - 1];
const chunks = []; let n = 0;
const log = (extra) => fs.appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ args, cmd, ...extra }) + '\\n');
if (/ connect$/.test(cmd)) { log({}); const s = net.connect(process.env.FAKE_SOCK); process.stdin.pipe(s); s.pipe(process.stdout); s.on('close', () => process.exit(0)); s.on('error', () => process.exit(1)); }
else {
  process.stdin.on('data', d => { n += d.length; });
  process.stdin.on('end', () => {
    log({ stdinBytes: n });
    if (cmd === 'sh -s') { process.stdout.write(process.env.FAKE_PROBE || ''); process.exit(0); }
    if (/tar -C/.test(cmd)) process.exit(0);
    if (/install\\.sh' local|install\\.sh local/.test(cmd)) { process.stdout.write('role: builder\\nagent.json: name x\\nagent: tmux longhall-agent-x\\nagent responds:\\n'); process.exit(0); }
    if (/uninstall/.test(cmd)) { process.stdout.write('removed the isolated install\\n'); process.exit(0); }
    process.exit(3);
  });
}
`);
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'fake-ssh.cjs')}" "$@"\n`);
  chmodSync(join(bin, 'ssh'), 0o755);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.FAKE_SSH_LOG = sshLog;
  process.env.FAKE_SOCK = fa.sock;
  bundle = mkdtempSync(join(tmpdir(), 'longhall-bundle-'));
  for (const f of BUNDLE_FILES) writeFileSync(join(bundle, f), `// ${f}\n`);
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: bundle, knownHostsFile: join(bin, 'known_hosts'), timezone: TZ };
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50, knownHostsFile: cfg.knownHostsFile });
  srv = new LonghallServer(cfg, db, hub, { onlineWaitMs: 8000 });
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  srv.orders.watch();
  srv.startServices();
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

const tpl = { title: 'Test routine: list files', brief: 'List the files in the directory and finish with a report.', machine: 'fake', cwd: '/home/dev/longhall-test', model: 'haiku', effort: 'low', permissionMode: 'default', worktree: false };

test('routines API: create, tick -> order (createdBy routine), skip while running, limit threshold, run now, disable, max runtime, session ended after the report', async () => {
  const { routine } = await J('/api/routines', { name: 'test-list', cron: '* * * * *', template: tpl, maxRuntimeMin: 5, test: true });
  assert.equal(routine.schedule, describeCron('* * * * *'));
  assert.equal(routine.tz, TZ, 'routine time zone from server.json timezone');
  assert.equal(routine.createdBy, 'token');
  assert.equal((await J('/api/routines')).tz, TZ);
  assert.ok(routine.nextRunAt);
  assert.equal(routine.limitThresholdPct, 85);
  // tick a minute later -> order started
  const t0 = Date.now() + 61e3;
  await srv.routines.tick(t0);
  let r = (await J(`/api/routines/${routine.id}`)).routine;
  assert.equal(r.runs[0].result, 'started');
  const oid = r.runs[0].orderId;
  const o = (await J(`/api/orders/${oid}`));
  assert.deepEqual([o.createdBy, o.routineId, o.status, o.test, o.model], ['routine', routine.id, 'in_progress', true, 'haiku']);
  const created = fa.created[fa.created.length - 1];
  assert.equal(created.recipe.orderId, String(oid));
  assert.match(created.prompt, /Requested by: a Longhall routine/);
  // the same tick a second time - nothing; the next one - skipped because the order is running
  await srv.routines.tick(t0 + 5e3);
  await srv.routines.tick(t0 + 60e3);
  r = (await J(`/api/routines/${routine.id}`)).routine;
  assert.deepEqual(r.runs.map((x: any) => x.result), ['skipped_running', 'started']);
  assert.match(r.runs[0].reason, /previous routine order still running/);
  assert.equal(r.runs[0].resultLabel, 'skipped (previous run still active)');
  // maximum runtime (5 min): order interrupted and marked
  db.updateOrder(oid, { started_at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await srv.routines.tick(t0 + 61e3);
  const ot = await J(`/api/orders/${oid}`);
  assert.equal(ot.status, 'waiting');
  assert.match(ot.error, /routine maximum runtime exceeded \(5 min\) - session interrupted/);
  assert.ok(ot.timeoutAt);
  assert.ok(fa.calls.some(c => c.method === 'sessions.interrupt' && c.params.sessionId === o.sessionId));
  assert.equal((await J(`/api/routines/${routine.id}`)).routine.runs.find((x: any) => x.orderId === oid).outcome, 'timeout');
  await until(() => db.notifications(50).some(n => n.key === `order-timeout:${oid}`), 3000, 'runtime exceeded notification');
  // close the order -> nothing running; test limit override 90% -> skipped
  await J(`/api/orders/${oid}/close`, {});
  const ov = await J('/api/limits/override', { pct: 90, minutes: 5 });
  assert.equal(ov.current.source, 'override');
  await srv.routines.tick(t0 + 125e3);
  r = (await J(`/api/routines/${routine.id}`)).routine;
  assert.equal(r.runs[0].result, 'skipped_limit');
  assert.match(r.runs[0].reason, /90% >= threshold 85% \(test override\)/);
  await until(() => db.notifications(50).some(n => n.kind === 'limit'), 3000, 'limit notification');
  assert.match(db.notifications(50).find(n => n.kind === 'limit').body, /^Used 90% of the weekly Max limit \(test override\); resets /);
  // run now: the same policies (still the limit)
  const rn = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(rn.run.result, 'skipped_limit');
  await J('/api/limits/override', { pct: null });
  // disabled routine: cron does not fire, "run now" works
  await J(`/api/routines/${routine.id}/disable`, {});
  const n0 = (await J(`/api/routines/${routine.id}`)).routine.runs.length;
  await srv.routines.tick(t0 + 185e3);
  assert.equal((await J(`/api/routines/${routine.id}`)).routine.runs.length, n0);
  const rn2 = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(rn2.run.result, 'started');
  // report -> review -> order session ended (closeSession), review notification
  const o2 = await J(`/api/orders/${rn2.run.orderId}`);
  const s2 = fa.sessions.find(x => x.sessionId === o2.sessionId)!;
  s2.state = 'working';
  await until(async () => db.order(o2.id).seen_working === 1, 4000, 'session working');
  fa.history = [{ line: 1, type: 'user', blocks: [{ kind: 'text', text: 'order' }] }, { line: 2, type: 'assistant', blocks: [{ kind: 'text', text: '## Report\n\nFiles: a, b.' }] }];
  s2.state = 'idle';
  await until(async () => (await J(`/api/orders/${o2.id}`)).status === 'review', 4000, 'review');
  await until(() => fa.calls.some(c => c.method === 'sessions.kill' && c.params.sessionId === o2.sessionId), 4000, 'session ended after the report');
  await until(() => db.notifications(50).some(n => n.key.startsWith(`order-review:${o2.id}:`)), 3000, 'review notification');
  assert.equal(db.notifications(50).find(n => n.key.startsWith(`order-review:${o2.id}:`)).title, `Order #${o2.id} ready for review`);
  await until(async () => (await J(`/api/routines/${routine.id}`)).routine.runs[0].outcome === 'review', 3000, 'run outcome');
  fa.history = null;
  // dispatcher service token: list, run, enable/disable yes; create and delete no (admin only)
  const st = db.createServiceToken('disp5', ['read', 'sessions', 'orders']);
  assert.equal((await req('/api/routines', undefined, st)).status, 200);
  assert.equal((await req(`/api/routines/${routine.id}/enable`, {}, st)).status, 200);
  assert.equal((await req(`/api/routines/${routine.id}/disable`, {}, st)).status, 200);
  assert.equal((await req('/api/routines', { name: 'x-z', cron: '* * * * *', template: tpl }, st)).status, 403);
  assert.equal((await req(`/api/routines/${routine.id}/delete`, {}, st)).status, 403);
  assert.equal((await req('/api/limits/override', { pct: 99 }, st)).status, 403);
  // delete
  const del = await J(`/api/routines/${routine.id}/delete`, {});
  assert.equal(del.name, 'test-list');
  assert.equal((await req(`/api/routines/${routine.id}`)).status, 404);
  assert.ok(db.auditList(200).some(a => a.method === 'routines.run'));
});

test('routines: fast turn (report after a few s, no "working") -> review; max runtime does not fire, the next run is not skipped', async () => {
  fa.history = null;
  const { routine } = await J('/api/routines', { name: 'test-fast', cron: '0 3 1 1 *', template: tpl, maxRuntimeMin: 1, closeSession: false, test: true });
  const rn = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(rn.run.result, 'started');
  const o = await J(`/api/orders/${rn.run.orderId}`);
  const s = fa.sessions.find(x => x.sessionId === o.sessionId)!;
  // UserPromptSubmit and Stop between two polls: the state stays "idle"
  fa.history = [{ line: 1, type: 'user', blocks: [{ kind: 'text', text: 'order' }] }, { line: 2, type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text: '## Report\nOK' }] }];
  s.lastEvent = 'Stop'; s.eventAt = new Date().toISOString();
  await until(async () => (await J(`/api/orders/${o.id}`)).status === 'review', 4000, 'fast turn to review');
  // the maximum runtime has passed: the order is no longer "in progress", so no false timeout
  db.updateOrder(o.id, { started_at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await srv.routines.tick(Date.now());
  const after = await J(`/api/orders/${o.id}`);
  assert.equal(after.status, 'review');
  assert.equal(after.timeoutAt, null);
  assert.ok(!fa.calls.some(c => c.method === 'sessions.interrupt' && c.params.sessionId === o.sessionId), 'no Escape to the session');
  const r1 = (await J(`/api/routines/${routine.id}`)).routine;
  assert.equal(r1.running, 0);
  assert.equal(r1.runs.find((x: any) => x.orderId === o.id).outcome, 'review');
  // the next "run now" is not skipped as running
  fa.history = null;
  const rn2 = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(rn2.run.result, 'started');
  await J(`/api/routines/${routine.id}/delete`, {});
});

test('external routines were removed (0.15.4): no /api/routines/external route, the hub refuses raw ext.* calls', async () => {
  // /api/routines/external now falls through to /api/routines/:id - an unknown routine, never an agent call
  assert.equal((await req('/api/routines/external')).status, 404);
  assert.equal((await req('/api/routines/external/log?machine=fake&source=x&name=y')).status, 404);
  assert.ok(!fa.calls.some((c: any) => String(c.method).startsWith('ext.')), 'no ext.* call reaches the agent');
  // an older agent (0.15.3) still connects and works; leftover or unknown feature flags are just ignored
  const old = { name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.15.3', protocol: 7, features: ['inventory', 'armory', 'tools', 'codex', 'limits', 'routine-sessions', 'routine-steps', 'codex-set', 'set-queue', 'ext-routines', 'external-routines'] };
  assert.equal(routineSessionsAvailable(old).available, true);
  assert.equal(routineStepsAvailable(old).available, true);
  const r = await req('/api/machines/fake/rpc', { method: 'ext.routines', params: {} });
  assert.equal(r.status, 400, 'raw ext.* calls are unknown methods now');
  assert.equal((await r.json()).error.code, 'NO_METHOD');
  assert.ok(!fa.calls.some((c: any) => String(c.method).startsWith('ext.')), 'not forwarded to the agent');
});

test('notification for a permission request waiting > 30 s (WebSocket notify + list)', async () => {
  fa.perms = [{ id: 'perm-old', sessionId: 'aaaaaaaa-0000-0000-0000-000000000001', event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'date >> x' }, suggestions: [], createdAt: new Date(Date.now() - 40e3).toISOString(), expiresAt: new Date(Date.now() + 500e3).toISOString() }];
  await until(() => db.notifications(50).some(n => n.key === 'perm:fake:perm-old'), 8000, 'permission notification');
  const l = await J('/api/notifications');
  const n = l.notifications.find((x: any) => x.key === 'perm:fake:perm-old');
  assert.equal(n.kind, 'permission');
  assert.equal(n.url, '#/s/fake/aaaaaaaa-0000-0000-0000-000000000001');
  assert.deepEqual(l.sinks, [], 'ntfy disabled');
  assert.equal(n.title, 'Permission request waiting: Bash');
  fa.perms = [];
});

test('bootstrap API: no tmux -> error with a hint; full bootstrap in a prefix -> ssh connector online -> removal with uninstall', async () => {
  const add = { name: 'remote-bt', host: '127.0.0.1', user: 'dev', keyPath: '~/.ssh/k', directories: ['~/longhall-test'], prefix: '~/.longhall-bt' };
  process.env.FAKE_PROBE = 'home=/home/dev\nos=Linux\narch=x86_64\nnode=/usr/bin/node\nnode_version=v22.23.1\nclaude=/home/dev/.local/bin/claude\nclaude_version=2.1.316\ntar=yes\n';
  let { job } = await J('/api/machines', add);
  await until(async () => (await J(`/api/bootstrap/${job.id}`)).job.status !== 'running', 8000, 'bootstrap without tmux');
  job = (await J(`/api/bootstrap/${job.id}`)).job;
  assert.equal(job.status, 'failed');
  assert.deepEqual(job.missing.map((x: any) => x.what), ['tmux']);
  assert.match(job.missing[0].hint, /apt-get install -y tmux/);
  assert.ok(!hub.machines.has('remote-bt'));
  process.env.FAKE_PROBE += 'tmux=/usr/bin/tmux\ntmux_version=tmux 3.4\n';
  ({ job } = await J('/api/machines', add));
  await until(async () => (await J(`/api/bootstrap/${job.id}`)).job.status !== 'running', 15000, 'bootstrap');
  job = (await J(`/api/bootstrap/${job.id}`)).job;
  assert.equal(job.status, 'ok', JSON.stringify(job.steps));
  assert.deepEqual(job.steps.map((s: any) => [s.step, s.status]), [['probe', 'ok'], ['upload', 'ok'], ['install', 'ok'], ['connect', 'ok']]);
  const log = readFileSync(sshLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const install = log.find(x => /install\.sh/.test(x.cmd) && / local /.test(x.cmd));
  assert.match(install.cmd, /--prefix \/home\/dev\/\.longhall-bt/);
  assert.match(install.cmd, /--agent-name remote-bt --dirs '\["~\/longhall-test"\]'/);
  assert.ok(log.find(x => /tar -C/.test(x.cmd)).stdinBytes > 0, 'bundle sent through stdin');
  const conn = log.find(x => / connect$/.test(x.cmd));
  assert.equal(conn.cmd, 'LONGHALL_PREFIX=/home/dev/.longhall-bt /usr/bin/node /home/dev/.longhall-bt/share/agent.mjs connect');
  assert.ok(conn.args.includes('StrictHostKeyChecking=accept-new'));
  assert.ok(conn.args.includes('dev@127.0.0.1'));
  assert.equal(hub.get('remote-bt').conn.status, 'online');
  const ms = await J('/api/machines');
  assert.deepEqual(ms.machines.filter((m: any) => m.removable).map((m: any) => m.name), ['remote-bt']);
  assert.equal((await J('/api/tree')).machines.find((m: any) => m.name === 'remote-bt').status, 'online');
  // the panel does not remove configured machines
  assert.equal((await req('/api/machines/fake/remove', {})).status, 400);
  const rm = await J('/api/machines/remote-bt/remove', { uninstall: true });
  assert.equal(rm.uninstall.ok, true);
  assert.ok(!hub.machines.has('remote-bt'));
  assert.equal(db.panelMachines().length, 0);
  const un = readFileSync(sshLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).find((x: any) => /uninstall/.test(x.cmd));
  assert.match(un.cmd, /\/home\/dev\/\.longhall-bt\/share\/install\.sh uninstall --agent-name remote-bt --prefix \/home\/dev\/\.longhall-bt/);
  assert.ok(db.auditList(200).some(a => a.method === 'machines.add' && a.ok));
  assert.ok(db.auditList(200).some(a => a.method === 'machines.remove'));
  assert.ok(!existsSync(join(bin, 'nothing')));
});

test('waiting notifications track outstanding forms and terminal requests without duplicating permission notices', () => {
  const seen = new Map();
  const sessions = [
    { state: 'working', sessionId: 'a', openFormIds: ['one'] },
    { state: 'permission', sessionId: 'b', dialog: { id: 'two', kind: 'permission' } },
    { state: 'ended', sessionId: 'c', openFormIds: ['closed'] },
  ];
  const machine = { name: 'test', sessions, permissions: [{ sessionId: 'b' }] };
  const poll = (now: number) => waitingFormNotices([machine], seen, now);
  assert.deepEqual(poll(0), []);
  assert.deepEqual(poll(29999), []);
  assert.deepEqual(poll(30000).map(n => n.url), ['#/s/test/a']);
  assert.deepEqual(poll(60000), []);
  sessions[0].openFormIds = [];
  machine.permissions = [];
  assert.deepEqual(poll(61000), []);
  assert.deepEqual(poll(91000).map(n => n.url), ['#/s/test/b']);
});
