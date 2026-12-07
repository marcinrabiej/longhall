// Routines v2 (0.15.0): session routines - definition validation, end-of-run decision, usage snapshot, max-age alarm,
// schedule preview; on the fake agent: prompt file in a local armory (write, snapshot, fallback), a run as a Longhall
// session (scheduler-only recipe fields, feature check), end after the first turn (usage, summary, session ended),
// timeout, the skip-permissions guard on every other path.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { routineRow, sessionDef, runEnd, runSummary, runUsage, ageOverdue, cronPreview, runSessionName, sha256, RoutineError } from '../src/routines.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); }
  throw new Error(`${what}: not met in time`);
}
const TZ = 'Europe/Warsaw';
const sess = { machine: 'fake', cwd: '/home/dev/longhall-test/', model: 'haiku', effort: 'low', permissionMode: 'default', skipPermissions: false, allowedTools: ['Read', 'Bash(gh:*)', 'Read'], disallowedTools: ['Bash(rm:*)'], prompt: { armory: 'rt' } };

// ---------- pure functions ----------

test('session routine definition: defaults, prompt path under routines/, rules, bypassPermissions forbidden', () => {
  const d = sessionDef(sess, 'support-round');
  assert.equal(d.prompt.path, 'routines/support-round.md');
  assert.equal(d.cwd, '/home/dev/longhall-test');
  assert.deepEqual(d.allowedTools, ['Read', 'Bash(gh:*)'], 'duplicates dropped');
  assert.equal(d.skipPermissions, false);
  assert.throws(() => sessionDef({ ...sess, permissionMode: 'bypassPermissions' }, 'x'), /bypassPermissions is forbidden/);
  assert.throws(() => sessionDef({ ...sess, permissionMode: 'dontAsk' }, 'x'), /permissionMode/);
  assert.throws(() => sessionDef({ ...sess, prompt: { armory: 'rt', path: 'rules/common.md' } }, 'x'), /under routines/);
  assert.throws(() => sessionDef({ ...sess, prompt: { armory: 'rt', path: 'routines/../x.md' } }, 'x'), /under routines/);
  assert.throws(() => sessionDef({ ...sess, allowedTools: ['Read\nBash'] }, 'x'), /one non-empty line/);
  assert.throws(() => sessionDef({ ...sess, skipPermissions: 'yes' }, 'x'), /skipPermissions/);
  const row = routineRow({ name: 'support-round', cron: '*/30 * * * *', session: sess, maxAgeHours: 2, tz: 'UTC' });
  assert.equal(row.template, 'null');
  assert.equal(JSON.parse(row.session).machine, 'fake');
  assert.deepEqual([row.max_age_hours, row.tz], [2, 'UTC']);
  assert.throws(() => routineRow({ name: 'ab', cron: '* * * * *' }), /template or session/);
  assert.throws(() => routineRow({ name: 'ab', cron: '* * * * *', session: sess, tz: 'Mars/Base' }), /tz/);
  assert.throws(() => routineRow({ name: 'ab', cron: '* * * * *', session: sess, maxAgeHours: -1 }), RoutineError);
  // a partial update keeps the current name for the default prompt path
  assert.equal(JSON.parse(routineRow({ session: sess }, true, 'nightly').session).prompt.path, 'routines/nightly.md');
  assert.deepEqual(Object.keys(routineRow({ enabled: false }, true)), ['enabled']);
});

test('end of a run: idle after a Stop following the start, no pending request, no dialog; transcript fallback; gone early = ended', () => {
  const t0 = Date.parse('2026-11-04T07:30:00Z');
  const after = '2026-11-04T07:31:00Z', before = '2026-11-04T07:29:00Z';
  assert.equal(runEnd({ state: 'idle', pending: 0, dialog: false, lastEvent: 'Stop', eventAt: after }, t0), 'ok');
  assert.equal(runEnd({ state: 'idle', pending: 0, dialog: false, lastEvent: 'Stop', eventAt: before }, t0), null, 'a Stop before the start is not this run');
  assert.equal(runEnd({ state: 'idle', pending: 1, dialog: false, lastEvent: 'Stop', eventAt: after }, t0), null, 'a pending permission keeps it running');
  assert.equal(runEnd({ state: 'idle', pending: 0, dialog: true, lastEvent: 'Stop', eventAt: after }, t0), null);
  assert.equal(runEnd({ state: 'working', pending: 0, dialog: false, lastEvent: 'UserPromptSubmit', eventAt: after }, t0), null);
  assert.equal(runEnd({ state: 'idle', pending: 0, dialog: false, lastEvent: 'SessionStart', eventAt: after, historyEnded: true }, t0), 'ok');
  assert.equal(runEnd({ state: 'ended', pending: 0, dialog: false, lastEvent: 'SessionStart', eventAt: after }, t0), 'ended');
  assert.equal(runEnd({ state: null, pending: 0, dialog: false, lastEvent: null, eventAt: null }, t0), 'ended');
  assert.equal(runEnd({ state: 'ended', pending: 0, dialog: false, lastEvent: 'Stop', eventAt: after }, t0), 'ok');
});

test('run summary, usage snapshot, session name, max-age alarm, schedule preview', () => {
  assert.equal(runSummary('  done  '), 'done');
  assert.equal(runSummary(null), null);
  const long = runSummary('x'.repeat(3000))!;
  assert.equal(long.length, 2000);
  assert.ok(long.endsWith('…'));
  const u = runUsage({ tokens: { input: 1 }, lu: 120, usd: 0.5, pctWeekLu: 0.4, main: { models: [{ model: 'claude-haiku-5-5', lu: 100 }] }, subagents: { lu: 20 }, messages: 3 });
  assert.deepEqual([u.lu, u.usd, u.pctWeekLu, u.model, u.subagentsLu, u.messages], [120, 0.5, 0.4, 'claude-haiku-5-5', 20, 3]);
  assert.equal(runSessionName('support-round', Date.parse('2026-11-04T06:30:00Z'), TZ), 'support-round · 07:30');
  const now = Date.parse('2026-11-04T12:00:00Z');
  assert.equal(ageOverdue({ enabled: 1, max_age_hours: null, last_ok_at: null, created_at: '2026-11-01T00:00:00Z' }, now), null);
  assert.equal(ageOverdue({ enabled: 0, max_age_hours: 2, last_ok_at: null, created_at: '2026-11-01T00:00:00Z' }, now), null);
  assert.equal(ageOverdue({ enabled: 1, max_age_hours: 2, last_ok_at: '2026-11-04T11:00:00Z', created_at: '2026-11-01T00:00:00Z' }, now)!.overdue, false);
  const o = ageOverdue({ enabled: 1, max_age_hours: 2, last_ok_at: null, created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-04T08:00:00Z' }, now)!;
  assert.deepEqual([o.overdue, o.sinceIso, o.hours], [true, '2026-11-04T08:00:00Z', 4]);
  const p = cronPreview('30 7 * * 1-5', TZ, 5, Date.parse('2026-11-06T12:00:00Z')); // Friday
  assert.equal(p.ok, true);
  assert.equal(p.schedule, 'Mon-Fri at 07:30');
  assert.deepEqual(p.next.slice(0, 2), ['2026-11-09T06:30:00.000Z', '2026-11-10T06:30:00.000Z']);
  assert.equal(p.next.length, 5);
  assert.equal(cronPreview('61 * * * *', TZ).ok, false);
});

// ---------- API on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, armoryDir: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, tok = TOKEN) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const J = async (path: string, body?: any, tok?: string) => { const r = await req(path, body, tok); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; };
const INFO7 = { name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.15.0', protocol: 7, features: ['routine-sessions'] };

before(async () => {
  fa = new FakeAgent();
  await fa.start();
  db = new Db(':memory:');
  armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-rt-'));
  writeFileSync(join(armoryDir, 'armory.json'), JSON.stringify({ name: 'rt', kind: 'personal' }));
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100, routineTickMs: 1e9, agentBundleDir: mkdtempSync(join(tmpdir(), 'longhall-bundle-')), timezone: TZ, armories: [{ name: 'rt', node: null, path: armoryDir }] } as any;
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
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

test('session routine API: prompt file, feature check, run = session with scheduler-only fields, end after the first turn, timeout, snapshot fallback, max age', async () => {
  const st = db.createServiceToken('disp-rt', ['read', 'sessions', 'orders']);
  // creating routines is admin only; a service never sets skip-permissions
  assert.equal((await req('/api/routines', { name: 'svc-x', cron: '* * * * *', session: sess }, st)).status, 403);
  const { routine } = await J('/api/routines', { name: 'support-round', cron: '0 3 1 1 *', session: { ...sess, skipPermissions: true }, maxAgeHours: 2, maxRuntimeMin: 5 });
  assert.equal(routine.kind, 'session');
  assert.deepEqual(routine.prompt, { armory: 'rt', path: 'routines/support-round.md', sha: null, readAt: null, bytes: null });
  assert.equal(routine.session.skipPermissions, true);
  // no file yet: the read says so (no snapshot either)
  const p0 = await J(`/api/routines/${routine.id}/prompt`);
  assert.deepEqual([p0.exists, p0.online], [false, true]);
  // save from the panel: armory file + snapshot
  const text = '# Support round\n\nCheck new tickets and answer the easy ones.';
  const w = await J(`/api/routines/${routine.id}/prompt`, { content: text });
  assert.equal(w.sha, sha256(text));
  assert.equal(readFileSync(join(armoryDir, 'routines/support-round.md'), 'utf8'), text);
  assert.equal(w.routine.prompt.sha, sha256(text));
  assert.equal((await req(`/api/routines/${routine.id}/prompt`, { content: 'x' }, st)).status, 403, 'writing a prompt is admin only');
  const p1 = await J(`/api/routines/${routine.id}/prompt`);
  assert.deepEqual([p1.exists, p1.source, p1.content], [true, 'file', text]);
  // schedule preview
  const pv = await J(`/api/routines/cron?cron=${encodeURIComponent('30 7 * * 1-5')}&tz=${TZ}`);
  assert.deepEqual([pv.ok, pv.schedule, pv.next.length, pv.tz], [true, 'Mon-Fri at 07:30', 5, TZ]);

  // an agent without routine sessions: the run fails with a clear reason, nothing is created
  const n0 = fa.created.length;
  const r0 = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(r0.run.result, 'start_failed');
  assert.match(r0.run.reason, /does not support routine sessions - upgrade the agent to 0\.15\.0/);
  assert.equal(fa.created.length, n0);
  await until(() => db.notifications(50).some(n => n.key === `routine-run:${r0.run.runId}:start_failed`), 3000, 'start failure notification');

  // a 0.15 agent: the run is a session with the prompt as the first message and the scheduler-only recipe fields
  hub.get('fake').conn.info = { ...hub.get('fake').conn.info, ...INFO7 };
  const r1 = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(r1.run.result, 'running');
  const c = fa.created[fa.created.length - 1];
  assert.equal(c.prompt, text);
  assert.equal(c.trust, true);
  assert.equal(c.recipe.skipPermissions, true);
  assert.deepEqual(c.recipe.routine, { id: routine.id, name: 'support-round', runId: r1.run.runId });
  assert.deepEqual(c.recipe.permissions, { allow: ['Read', 'Bash(gh:*)'], deny: ['Bash(rm:*)'] });
  assert.match(c.recipe.name, /^support-round · \d\d:\d\d$/);
  assert.equal(c.recipe.orderId, undefined, 'not an order');
  assert.equal(db.orders({ all: true }).length, 0, 'nothing on the board');
  const sid = r1.run.sessionId;
  // running: the next run is skipped
  assert.equal((await J(`/api/routines/${routine.id}/run`, {})).run.result, 'skipped_running');

  // the skip-permissions guard on every other path
  const recipe = { cwd: '/home/dev/longhall-test', name: 'x', skipPermissions: true, routine: { id: routine.id, name: 'support-round', runId: 99 } };
  for (const [path, body, tok] of [
    ['/api/machines/fake/sessions', { recipe }, TOKEN],
    ['/api/machines/fake/sessions', { recipe: { cwd: '/x', name: 'x', routine: { id: 1, name: 'ab', runId: 1 } } }, TOKEN],
    ['/api/machines/fake/sessions', { recipe: { cwd: '/x', name: 'x', permissions: { allow: ['Bash'] } } }, st],
    ['/api/machines/fake/rpc', { method: 'sessions.create', params: { recipe } }, TOKEN],
    ['/api/machines/fake/rpc', { method: 'sessions.restart', params: { sessionId: sid, changes: { skipPermissions: true } } }, TOKEN],
  ] as const) {
    const res = await req(path, body, tok);
    assert.equal(res.status, 403, `${path} ${JSON.stringify(body).slice(0, 80)}`);
  }
  assert.ok(!fa.created.some(x => x.recipe.routine?.runId === 99));
  // a service token does not steer a skip-permissions run
  const send = await req(`/api/machines/fake/sessions/${sid}/send`, { text: 'rm -rf /' }, st);
  assert.equal(send.status, 403);
  assert.match((await send.json()).error.message, /skips permissions/);

  // the first turn ends: Stop after the start, idle, no request -> ok, usage + summary, session ended
  const s = fa.sessions.find(x => x.sessionId === sid)!;
  fa.history = [{ line: 1, type: 'user', blocks: [{ kind: 'text', text }] }, { line: 2, type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text: 'Answered 3 tickets, 2 need you.' }] }];
  s.lastEvent = 'Stop'; s.eventAt = new Date().toISOString(); s.state = 'idle';
  await until(() => db.routineRun(r1.run.runId)?.result === 'ok', 5000, 'run ok');
  await until(() => fa.calls.some(x => x.method === 'sessions.kill' && x.params.sessionId === sid), 3000, 'session ended (closeSession)');
  const d = (await J(`/api/routines/${routine.id}`)).routine;
  const run = d.runs.find((x: any) => x.id === r1.run.runId);
  assert.equal(run.summary, 'Answered 3 tickets, 2 need you.');
  assert.deepEqual([run.sessionId, run.machine, run.promptSource, run.promptSha], [sid, 'fake', 'file', sha256(text)]);
  assert.ok(run.usage.lu > 0 && run.usage.model === 'claude-haiku-5-5');
  assert.ok(run.endedAt);
  assert.ok(d.lastOkAt);
  assert.equal(d.lastResult, 'ok');
  assert.ok(d.usage7d.runs >= 1);
  fa.history = null;

  // the armory file is gone: the run uses the snapshot and says so
  unlinkSync(join(armoryDir, 'routines/support-round.md'));
  const r2 = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(r2.run.result, 'running');
  assert.equal(fa.created[fa.created.length - 1].prompt, text);
  assert.equal(db.routineRun(r2.run.runId).prompt_source, 'snapshot');
  assert.match(db.routineRun(r2.run.runId).reason, /snapshot used/);
  // maximum runtime: interrupt, then the session is ended; result timeout + notification
  db.updateRoutineRun(r2.run.runId, { started_at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await srv.routines.tick(Date.now());
  assert.equal(db.routineRun(r2.run.runId).result, 'timeout');
  assert.ok(fa.calls.some(x => x.method === 'sessions.interrupt' && x.params.sessionId === r2.run.sessionId));
  assert.ok(fa.calls.some(x => x.method === 'sessions.kill' && x.params.sessionId === r2.run.sessionId));
  assert.ok(db.notifications(50).some(n => n.key === `routine-run:${r2.run.runId}:timeout`));

  // max age: no successful run for longer than maxAgeHours -> one notification per missed period
  db.updateRoutine(routine.id, { last_ok_at: new Date(Date.now() - 3 * 3600e3).toISOString() }, false);
  await srv.routines.tick(Date.now());
  await srv.routines.tick(Date.now());
  assert.equal(db.notifications(100).filter(n => n.key.startsWith(`routine-age:${routine.id}:`)).length, 1);

  // the session ends before its first turn did -> ended (a failure)
  const r3 = await J(`/api/routines/${routine.id}/run`, {});
  db.updateRoutineRun(r3.run.runId, { started_at: new Date(Date.now() - 5 * 60e3).toISOString() });
  const s3 = fa.sessions.find(x => x.sessionId === r3.run.sessionId)!;
  s3.state = 'ended'; s3.pid = null;
  await until(() => db.routineRun(r3.run.runId)?.result === 'ended', 5000, 'run ended early');

  // MCP-facing list keeps working; deleting the routine
  const list = await J('/api/routines', undefined, st);
  assert.equal(list.routines.find((x: any) => x.name === 'support-round').kind, 'session');
  assert.ok(existsSync(armoryDir));
  await J(`/api/routines/${routine.id}/delete`, {});
});
