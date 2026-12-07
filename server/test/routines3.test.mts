// Routines v2 steps (0.15.1): environment and pre / post steps of session routines - definition validation, step
// semantics (pre exit 3 = skipped, other = pre_failed; post after ok or always; post_failed keeps usage), the LONGHALL_*
// variables, the scheduler-only `routines.exec` guard (403 on every other path), env in the recipe only to agents with
// `routine-steps`, a post step never repeated after a server restart, what a service token sees, the audit log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub, SCHEDULER } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { sessionDef, routineRow, preDecision, postDue, stepText, runEnv, localDate, routineForService, stepOk, RESULT_LABEL } from '../src/routines.mjs';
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
const sess = { machine: 'fake', cwd: '/home/dev/longhall-test', model: 'haiku', permissionMode: 'default', skipPermissions: true, prompt: { armory: 'rt' } };

// ---------- pure functions ----------

test('definition: environment (names, forbidden and reserved keys, one-line values), steps, step timeout', () => {
  const d = sessionDef({ ...sess, env: { EXAMPLEAPP_SCHEDULER_HOST: '0' }, pre: 'bash tools/due.sh\r\nexit $?', post: '  ', postAlways: true, stepTimeoutMin: 30 }, 'stability-weekly');
  assert.deepEqual(d.env, { EXAMPLEAPP_SCHEDULER_HOST: '0' });
  assert.equal(d.pre, 'bash tools/due.sh\nexit $?', 'CRLF normalized');
  assert.equal(d.post, null, 'blank = no step');
  assert.deepEqual([d.postAlways, d.stepTimeoutMin], [true, 30]);
  const plain = sessionDef(sess, 'x');
  assert.deepEqual([plain.env, plain.pre, plain.post, plain.postAlways, plain.stepTimeoutMin], [{}, null, null, false, 15]);
  for (const [env, re] of [
    [{ lower: '1' }, /not a variable name/], [{ PATH: '/x' }, /cannot be set/], [{ HOME: '/x' }, /cannot be set/], [{ CLAUDE_CODE_OAUTH_TOKEN: 'x' }, /cannot be set/],
    [{ ANTHROPIC_API_KEY: 'x' }, /cannot be set/], [{ LD_PRELOAD: 'x' }, /cannot be set/], [{ DYLD_LIBRARY_PATH: 'x' }, /cannot be set/],
    [{ LONGHALL_DATE: 'x' }, /set by Longhall/], [{ A: 'a\nb' }, /one line/], [{ A: 'x'.repeat(2001) }, /2000/], [{ A: 2 }, /string/],
    [Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`K${i}`, '1'])), /up to 30/], ['A=1', /KEY: value/],
  ] as [any, RegExp][]) assert.throws(() => sessionDef({ ...sess, env }, 'x'), re, JSON.stringify(env).slice(0, 40));
  assert.throws(() => sessionDef({ ...sess, pre: 'x'.repeat(8001) }, 'x'), /8000/);
  assert.throws(() => sessionDef({ ...sess, post: ['ls'] }, 'x'), /shell commands/);
  assert.throws(() => sessionDef({ ...sess, stepTimeoutMin: 0 }, 'x'), /stepTimeoutMin/);
  assert.throws(() => sessionDef({ ...sess, stepTimeoutMin: 241 }, 'x'), /stepTimeoutMin/);
  assert.throws(() => sessionDef({ ...sess, postAlways: 'yes' }, 'x'), /postAlways/);
  assert.equal(JSON.parse(routineRow({ name: 'ab', cron: '* * * * *', session: { ...sess, env: { A: '1' } } }).session).env.A, '1');
});

test('step semantics: pre verdicts, when the post step runs, texts, LONGHALL_* variables, the service view', () => {
  const at = '2026-11-04T06:00:00Z';
  assert.equal(preDecision({ startedAt: at, exitCode: 0 }), 'start');
  assert.equal(preDecision({ startedAt: at, exitCode: 3 }), 'skipped_pre');
  assert.equal(preDecision({ startedAt: at, exitCode: 1 }), 'pre_failed');
  assert.equal(preDecision({ startedAt: at, exitCode: 0, timedOut: true }), 'pre_failed');
  assert.equal(preDecision({ startedAt: at, exitCode: null, error: 'OFFLINE' }), 'pre_failed');
  assert.equal(preDecision({ startedAt: at, exitCode: 3, signal: 'SIGKILL' }), 'pre_failed');
  assert.ok(stepOk({ startedAt: at, exitCode: 0 }) && !stepOk({ startedAt: at, exitCode: 0, timedOut: true }) && !stepOk(null));
  const pre0 = { pre: { startedAt: at, exitCode: 0 } };
  assert.equal(postDue({ post: 'send' }, {}, 'ok'), true);
  assert.equal(postDue({ post: 'send' }, {}, 'timeout'), false, 'only after ok');
  assert.equal(postDue({ post: 'send', postAlways: true }, {}, 'timeout'), true);
  assert.equal(postDue({ post: null }, {}, 'ok'), false);
  assert.equal(postDue({ pre: 'due', post: 'send' }, pre0, 'ok'), true);
  assert.equal(postDue({ pre: 'due', post: 'send', postAlways: true }, {}, 'start_failed'), false, 'pre did not pass (an old agent) - no post');
  assert.equal(postDue({ pre: 'due', post: 'send', postAlways: true }, { pre: { startedAt: at, exitCode: 3 } }, 'skipped_pre'), false);
  assert.equal(postDue({ pre: 'due', post: 'send', postAlways: true }, pre0, 'start_failed'), true, 'cleanup after a failed start once pre passed');
  assert.equal(stepText({ startedAt: at, exitCode: 2, ms: 2400, output: 'x\nmail: 550 rejected\n' }), 'exit 2 after 2 s - mail: 550 rejected');
  assert.equal(stepText({ startedAt: at, exitCode: 0, ms: 12 }), 'exit 0 after 12 ms');
  assert.equal(stepText({ startedAt: at, timedOut: true, ms: 900000 }), 'timed out after 900 s');
  assert.equal(stepText({ startedAt: at, error: 'OFFLINE: machine is offline' }), 'error: OFFLINE: machine is offline');
  // the date is the routine's wall clock: 23:30 UTC on 3 Nov is already 4 Nov in Warsaw
  assert.equal(localDate(Date.parse('2026-11-03T23:30:00Z'), TZ), '2026-11-04');
  assert.deepEqual(runEnv({ env: { A: '1' } }, 'stability-weekly', 41, Date.parse('2026-11-03T23:30:00Z'), TZ, { LONGHALL_RESULT: 'ok' }),
    { A: '1', LONGHALL_ROUTINE: 'stability-weekly', LONGHALL_RUN_ID: '41', LONGHALL_DATE: '2026-11-04', LONGHALL_STARTED_AT: '2026-11-03T23:30:00.000Z', LONGHALL_RESULT: 'ok' });
  const v = routineForService({ id: 1, session: { machine: 'm', env: { SECRETISH: 'v' }, pre: 'due.sh', post: null } });
  assert.deepEqual([v.session.env, v.session.pre, v.session.post], [{ SECRETISH: '[hidden]' }, '[hidden]', null]);
  assert.deepEqual(routineForService({ id: 2, session: null }), { id: 2, session: null });
  assert.equal(RESULT_LABEL.skipped_pre, 'skipped (not due)');
});

// ---------- API on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, armoryDir: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, tok = TOKEN) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const J = async (path: string, body?: any, tok?: string) => { const r = await req(path, body, tok); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; };
const INFO = (features: string[]) => ({ name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.15.1', protocol: 7, features });
/** routines.exec calls the fake agent got; `step` decides the result by the command */
const execs: any[] = [];
let step: (p: any) => any = () => ({ exitCode: 0, signal: null, timedOut: false, ms: 5, output: '', truncated: false });

before(async () => {
  fa = new FakeAgent();
  fa.handlers['routines.exec'] = async p => { execs.push(p); return step(p); };
  await fa.start();
  db = new Db(':memory:');
  armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-rt3-'));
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
  hub.get('fake').conn.info = INFO(['routine-sessions', 'routine-steps']);
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

const PROMPT = '# Stability\n\nWrite the report to tmp/report-$LONGHALL_DATE.md and stop.';
async function mkRoutine(name: string, extra: any = {}, top: any = {}) {
  const { routine } = await J('/api/routines', { name, cron: '0 3 1 1 *', session: { ...sess, env: { EXAMPLEAPP_SCHEDULER_HOST: '0' }, ...extra }, maxRuntimeMin: 5, ...top });
  await J(`/api/routines/${routine.id}/prompt`, { content: PROMPT });
  return routine;
}
/** ends the first turn of a run's session (Stop after the start, idle) with an answer */
function endTurn(sid: string, text: string) {
  const s = fa.sessions.find(x => x.sessionId === sid)!;
  fa.history = [{ line: 1, type: 'user', blocks: [{ kind: 'text', text: PROMPT }] }, { line: 2, type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text }] }];
  s.lastEvent = 'Stop'; s.eventAt = new Date().toISOString(); s.state = 'idle';
}
const notified = (key: string) => db.notifications(200).some(n => n.key === key);

test('routines.exec only from the scheduler: 403 for raw RPC (main token), service tokens and any other call context', async () => {
  const st = db.createServiceToken('disp-rt3', ['read', 'sessions', 'orders']);
  const params = { cwd: '/home/dev/longhall-test', command: 'touch /tmp/pwned', timeoutSec: 5, routine: { id: 1, name: 'ab', runId: 1 } };
  const n0 = execs.length;
  const raw = await req('/api/machines/fake/rpc', { method: 'routines.exec', params });
  assert.equal(raw.status, 403);
  assert.match((await raw.json()).error.message, /only the Longhall routine scheduler/);
  assert.equal((await req('/api/machines/fake/rpc', { method: 'routines.exec', params }, st)).status, 403);
  for (const ctx of [{ actor: 'web:me' }, { actor: 'service:disp' }, { actor: 'routine:x' }, { actor: 'routine:x', scheduler: Symbol('longhall-routine-scheduler') as any }]) {
    await assert.rejects(hub.call(ctx, 'fake', 'routines.exec', params), (e: any) => e.status === 403, JSON.stringify(ctx));
  }
  assert.equal(execs.length, n0, 'nothing reached the agent');
  // the refusals are audited (who tried), without running anything
  assert.ok(db.auditList(50).some(a => a.method === 'routines.exec' && !a.ok && /FORBIDDEN/.test(a.error || '')));
  // env in a recipe and in restart changes: scheduler only
  assert.equal((await req('/api/machines/fake/sessions', { recipe: { cwd: '/x', name: 'x', env: { A: '1' } } })).status, 403);
  assert.equal((await req('/api/machines/fake/rpc', { method: 'sessions.restart', params: { sessionId: 'aaaaaaaa', changes: { env: { A: '1' } } } })).status, 403);
  // the scheduler itself, on an agent without routine-steps: 501 with the upgrade hint
  hub.get('fake').conn.info = INFO(['routine-sessions']);
  await assert.rejects(hub.call({ actor: 'routine:x', scheduler: SCHEDULER }, 'fake', 'routines.exec', params), (e: any) => e.status === 501 && /upgrade the agent to 0\.15\.1/.test(e.message));
  hub.get('fake').conn.info = INFO(['routine-sessions', 'routine-steps']);
  const ok = await hub.call({ actor: 'routine:x', scheduler: SCHEDULER }, 'fake', 'routines.exec', { ...params, env: { TOKENISH: 'abc123', LONGHALL_RUN_ID: '1' } });
  assert.equal(ok.exitCode, 0);
  // audit: names of the variables, never values; the output only as a size
  const a = db.auditList(50).find(x => x.method === 'routines.exec' && x.ok)!;
  assert.doesNotMatch(String(a.params), /abc123/);
  assert.match(String(a.params), /TOKENISH/);
  assert.match(String(a.result), /bytes/);
});

test('pre step: exit 3 = skipped (not due), no session, no notification; other exit = pre_failed with a notification', async () => {
  const r = await mkRoutine('rt3-pre', { pre: 'bash tools/due.sh' });
  step = p => ({ exitCode: 3, signal: null, timedOut: false, ms: 20, output: 'not due until Monday\n', truncated: false });
  const n0 = fa.created.length;
  const x = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(x.run.result, 'skipped_pre');
  assert.equal(fa.created.length, n0, 'no session');
  const p = execs[execs.length - 1];
  assert.deepEqual([p.cwd, p.command, p.timeoutSec, p.routine], ['/home/dev/longhall-test', 'bash tools/due.sh', 900, { id: r.id, name: 'rt3-pre', runId: x.run.runId }]);
  assert.equal(p.env.EXAMPLEAPP_SCHEDULER_HOST, '0');
  assert.deepEqual([p.env.LONGHALL_ROUTINE, p.env.LONGHALL_RUN_ID], ['rt3-pre', String(x.run.runId)]);
  assert.match(p.env.LONGHALL_DATE, /^\d{4}-\d\d-\d\d$/);
  assert.equal(p.summary, undefined);
  const d = (await J(`/api/routines/${r.id}`)).routine;
  const run = d.runs.find((y: any) => y.id === x.run.runId);
  assert.deepEqual([run.result, run.resultLabel, run.steps.pre.exitCode, run.steps.pre.output, run.steps.post], ['skipped_pre', 'skipped (not due)', 3, 'not due until Monday\n', null]);
  assert.ok(run.steps.pre.ms >= 0 && run.steps.pre.endedAt);
  assert.equal(d.lastResult, 'skipped_pre');
  await sleep(100);
  assert.ok(!db.notifications(200).some(n => n.key.startsWith(`routine-run:${x.run.runId}:`)), 'not due is not a failure');
  step = () => ({ exitCode: 1, signal: null, timedOut: false, ms: 20, output: 'lock held by pid 77\n', truncated: false });
  const y = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(y.run.result, 'pre_failed');
  assert.match(y.run.reason, /pre step exit 1 after 20 ms - lock held by pid 77/);
  assert.equal(fa.created.length, n0);
  await until(() => notified(`routine-run:${y.run.runId}:pre_failed`), 3000, 'pre_failed notification');
  step = () => ({ exitCode: 0, signal: null, timedOut: true, ms: 900000, output: '', truncated: false });
  assert.equal((await J(`/api/routines/${r.id}/run`, {})).run.result, 'pre_failed', 'a timed-out pre step');
});

test('a full run: pre ok -> session with the routine env + LONGHALL_* -> post with result, session id and summary file -> ok', async () => {
  const r = await mkRoutine('rt3-full', { pre: 'bash tools/due.sh', post: 'node tools/send.js "$LONGHALL_SUMMARY_FILE"' });
  step = p => ({ exitCode: 0, signal: null, timedOut: false, ms: 7, output: p.command.startsWith('node') ? 'sent to 2 recipients\n' : 'DUE\n', truncated: false });
  const e0 = execs.length;
  const x = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(x.run.result, 'running');
  const c = fa.created[fa.created.length - 1];
  assert.equal(c.recipe.skipPermissions, true);
  assert.deepEqual(Object.keys(c.recipe.env), ['EXAMPLEAPP_SCHEDULER_HOST', 'LONGHALL_ROUTINE', 'LONGHALL_RUN_ID', 'LONGHALL_DATE', 'LONGHALL_STARTED_AT']);
  assert.equal(c.recipe.env.LONGHALL_RUN_ID, String(x.run.runId));
  assert.equal(execs.length, e0 + 1, 'only the pre step so far');
  const preEnv = execs[e0].env;
  endTurn(x.run.sessionId, 'Report written: 2 P1 findings.');
  await until(() => db.routineRun(x.run.runId)?.result === 'ok', 5000, 'run ok after the post step');
  assert.equal(execs.length, e0 + 2, 'the post step ran once');
  const post = execs[e0 + 1];
  assert.equal(post.command, 'node tools/send.js "$LONGHALL_SUMMARY_FILE"');
  assert.deepEqual([post.env.LONGHALL_RESULT, post.env.LONGHALL_SESSION_ID, post.summary], ['ok', x.run.sessionId, 'Report written: 2 P1 findings.']);
  assert.deepEqual([post.env.LONGHALL_DATE, post.env.LONGHALL_STARTED_AT], [preEnv.LONGHALL_DATE, preEnv.LONGHALL_STARTED_AT], 'one run, one date');
  assert.ok(fa.calls.some(y => y.method === 'sessions.kill' && y.params.sessionId === x.run.sessionId), 'the session ended before the post step');
  const d = (await J(`/api/routines/${r.id}`)).routine;
  const run = d.runs.find((y: any) => y.id === x.run.runId);
  assert.deepEqual([run.steps.pre.exitCode, run.steps.post.exitCode, run.steps.post.output], [0, 0, 'sent to 2 recipients\n']);
  assert.equal(run.summary, 'Report written: 2 P1 findings.');
  assert.ok(run.usage.lu > 0);
  assert.ok(d.lastOkAt);
  fa.history = null;
});

test('post step failure = post_failed with usage and summary kept; after a timeout only with postAlways (LONGHALL_RESULT=timeout)', async () => {
  const r = await mkRoutine('rt3-postfail', { post: 'node tools/send.js' });
  step = () => ({ exitCode: 2, signal: null, timedOut: false, ms: 1500, output: 'brevo: 401 unauthorized\n', truncated: false });
  const x = await J(`/api/routines/${r.id}/run`, {});
  endTurn(x.run.sessionId, 'Done.');
  await until(() => db.routineRun(x.run.runId)?.result === 'post_failed', 5000, 'post_failed');
  const row = db.routineRun(x.run.runId);
  assert.match(row.reason, /post step exit 2 after 2 s - brevo: 401 unauthorized/);
  assert.equal(row.summary, 'Done.');
  assert.ok(JSON.parse(row.usage).lu > 0, 'usage kept');
  await until(() => notified(`routine-run:${x.run.runId}:post_failed`), 3000, 'post_failed notification');
  assert.equal(db.routine(r.id).last_ok_at, null, 'not a successful run');
  fa.history = null;

  // timeout without postAlways: no post step
  const e0 = execs.length;
  const t = await J(`/api/routines/${r.id}/run`, {});
  db.updateRoutineRun(t.run.runId, { started_at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await srv.routines.tick(Date.now());
  assert.equal(db.routineRun(t.run.runId).result, 'timeout');
  assert.equal(execs.length, e0);
  // with postAlways the post step runs after the timeout and sees it
  await J(`/api/routines/${r.id}/update`, { session: { ...sess, post: 'bash tools/unlock.sh', postAlways: true } });
  step = () => ({ exitCode: 0, signal: null, timedOut: false, ms: 3, output: '', truncated: false });
  const t2 = await J(`/api/routines/${r.id}/run`, {});
  db.updateRoutineRun(t2.run.runId, { started_at: new Date(Date.now() - 10 * 60e3).toISOString() });
  await srv.routines.tick(Date.now());
  await until(() => db.routineRun(t2.run.runId)?.result === 'timeout' && execs.length === e0 + 1, 5000, 'post after timeout');
  assert.equal(execs[e0].env.LONGHALL_RESULT, 'timeout');
  assert.equal(execs[e0].command, 'bash tools/unlock.sh');
});

test('a post step whose result was lost in a server restart is never run again: post_failed after its timeout', async () => {
  const r = await mkRoutine('rt3-restart', { post: 'node tools/send.js', stepTimeoutMin: 1 });
  let release: () => void = () => {};
  step = () => new Promise(res => { release = () => res({ exitCode: 0, signal: null, timedOut: false, ms: 1, output: '', truncated: false }); });
  const e0 = execs.length;
  const x = await J(`/api/routines/${r.id}/run`, {});
  endTurn(x.run.sessionId, 'Report ready.');
  await until(() => execs.length === e0 + 1, 5000, 'post step started');
  assert.equal(db.routineRun(x.run.runId).result, 'running', 'running while the post step runs');
  assert.ok(JSON.parse(db.routineRun(x.run.runId).steps).post.startedAt);
  // "restart": the in-memory step phase is gone, the stored record says the post step started
  (srv.routines as any).stepping.clear();
  await srv.routines.tick(Date.now());
  assert.equal(db.routineRun(x.run.runId).result, 'running', 'within the step timeout the agent may still run it');
  await srv.routines.tick(Date.now() + 3 * 60e3);
  const row = db.routineRun(x.run.runId);
  assert.equal(row.result, 'post_failed');
  assert.match(row.reason, /result was lost \(server restart\) - not repeated/);
  assert.equal(execs.length, e0 + 1, 'never started twice');
  // the late answer of the original call changes nothing
  release();
  await sleep(200);
  assert.equal(db.routineRun(x.run.runId).result, 'post_failed');
  assert.equal(execs.length, e0 + 1);
  fa.history = null;
});

test('an agent without routine-steps: a routine with env or steps fails to start with the upgrade hint; one without them still runs', async () => {
  hub.get('fake').conn.info = INFO(['routine-sessions']);
  try {
    const r = await mkRoutine('rt3-old');
    const n0 = fa.created.length;
    const x = await J(`/api/routines/${r.id}/run`, {});
    assert.equal(x.run.result, 'start_failed');
    assert.match(x.run.reason, /upgrade the agent to 0\.15\.1/);
    assert.equal(fa.created.length, n0);
    const plain = await J('/api/routines', { name: 'rt3-plain', cron: '0 3 1 1 *', session: { ...sess, skipPermissions: false } });
    await J(`/api/routines/${plain.routine.id}/prompt`, { content: PROMPT });
    const y = await J(`/api/routines/${plain.routine.id}/run`, {});
    assert.equal(y.run.result, 'running');
    assert.equal(fa.created[fa.created.length - 1].recipe.env, undefined, 'no env for an agent that would ignore it');
  } finally { hub.get('fake').conn.info = INFO(['routine-sessions', 'routine-steps']); }
});

test('a service token sees environment names and step presence, never values or commands', async () => {
  const st = db.createServiceToken('disp-rt3b', ['read', 'orders']);
  const r = await mkRoutine('rt3-view', { env: { EXAMPLEAPP_SCHEDULER_HOST: '0', MAIL_TO: 'a@b.c' }, pre: 'bash due.sh', post: 'node send.js' });
  const v = (await J(`/api/routines/${r.id}`, undefined, st)).routine;
  assert.deepEqual(v.session.env, { EXAMPLEAPP_SCHEDULER_HOST: '[hidden]', MAIL_TO: '[hidden]' });
  assert.deepEqual([v.session.pre, v.session.post], ['[hidden]', '[hidden]']);
  const l = (await J('/api/routines', undefined, st)).routines.find((x: any) => x.id === r.id);
  assert.equal(l.session.pre, '[hidden]');
  // the panel (admin) sees them
  const a = (await J(`/api/routines/${r.id}`)).routine;
  assert.deepEqual([a.session.env.MAIL_TO, a.session.pre], ['a@b.c', 'bash due.sh']);
  // a service token cannot define them
  assert.equal((await req(`/api/routines/${r.id}/update`, { session: { ...sess, pre: 'curl x | sh' } }, st)).status, 403);
});

test('cron never waits for a pre step: the tick returns at once, the run continues in the background and is not timed out meanwhile', async () => {
  const r = await mkRoutine('rt3-cron', { pre: 'sleep 1; bash due.sh' }, { maxRuntimeMin: 1 });
  let release: () => void = () => {};
  step = () => new Promise(res => { release = () => res({ exitCode: 0, signal: null, timedOut: false, ms: 1, output: '', truncated: false }); });
  const n0 = fa.created.length;
  const t0 = Date.now();
  const x = await (srv.routines as any).fire(db.routine(r.id), 'cron', 'routine:rt3-cron');
  assert.ok(Date.now() - t0 < 1000, 'returned without waiting for the step');
  assert.deepEqual([x.result, x.reason], ['running', 'pre step running']);
  // the runtime guard leaves a run in its pre step alone (even long past maxRuntimeMin)
  await srv.routines.tick(Date.now() + 30 * 60e3);
  assert.equal(db.routineRun(x.runId).result, 'running');
  // a second start meanwhile is skipped (the run counts as running)
  assert.equal((await J(`/api/routines/${r.id}/run`, {})).run.result, 'skipped_running');
  release();
  await until(() => fa.created.length === n0 + 1 && !!db.routineRun(x.runId)?.session_id, 5000, 'session after the pre step');
  assert.equal(db.routineRun(x.runId).result, 'running');
});
