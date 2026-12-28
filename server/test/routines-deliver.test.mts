// 0.29.0 routine delivery: after a successful post step the hub sends the message file the agent read to a Longhall
// session (session.deliver) - definition validation, the approval of a dispatcher's delivery, the header, a delivered /
// queued / missing / failed message stored on the run, an agent without the feature, a target that is not a running
// Longhall session, a delivery never repeated after a hub restart.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub, DISPATCHER_SETTINGS_KEY } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { sessionDef, deliverDef, deliverHeader, deliverText, surfaceOf, surfaceWidening, RESULT_LABEL, mergeSessionPatch, DELIVER_TEXT_MAX } from '../src/routines.mjs';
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
const TARGET = 'aaaaaaaa-0000-0000-0000-000000000001';
const sess = { machine: 'fake', cwd: '/home/dev/longhall-test', model: 'haiku', permissionMode: 'default', skipPermissions: true, prompt: { armory: 'rt' } };
const DEL = { machine: 'fake', sessionId: TARGET, file: 'out/handoff/{date}-*/message.txt', kind: 'result' };

// ---------- pure functions ----------

test('definition: deliver needs a post step; machine, session, file pattern and kind validated and normalized', () => {
  const d = sessionDef({ ...sess, post: 'bash tools/post.sh', deliver: { machine: ' fake ', sessionId: ` ${TARGET} `, file: ' out/{date}-*/message.txt ' } }, 'x');
  assert.deepEqual(d.deliver, { machine: 'fake', sessionId: TARGET, file: 'out/{date}-*/message.txt', kind: 'result' });
  assert.equal(sessionDef({ ...sess, post: 'p', deliver: { ...DEL, file: '', kind: 'fyi' } }, 'x').deliver!.file, null, 'blank file = only $LONGHALL_DELIVER_FILE');
  assert.equal(sessionDef({ ...sess, post: 'p', deliver: null }, 'x').deliver, null);
  assert.equal(sessionDef(sess, 'x').deliver, null);
  assert.throws(() => sessionDef({ ...sess, deliver: DEL }, 'x'), /needs a post step/);
  for (const [v, re] of [
    [{ ...DEL, machine: '' }, /deliver.machine/], [{ ...DEL, machine: 'a b' }, /deliver.machine/], [{ ...DEL, sessionId: '' }, /deliver.sessionId/],
    [{ ...DEL, sessionId: 'a\nb' }, /deliver.sessionId/], [{ ...DEL, file: '../etc/passwd' }, /\.\./], [{ ...DEL, file: 'a/../b' }, /\.\./],
    [{ ...DEL, file: 'out/' }, /not a directory/], [{ ...DEL, file: 'a\nb' }, /one line/], [{ ...DEL, file: 'x'.repeat(501) }, /500/], [{ ...DEL, file: 5 }, /a path/],
    [{ ...DEL, kind: 'urgent' }, /one of result, blocker, question, fyi/], ['mac/abc', /machine, sessionId/], [[DEL], /machine, sessionId/],
  ] as [any, RegExp][]) assert.throws(() => deliverDef(v, true), re, JSON.stringify(v).slice(0, 60));
  assert.equal(DELIVER_TEXT_MAX, 20000);
  assert.equal(RESULT_LABEL.deliver_failed, 'delivery failed');
});

test('approval: a new or changed delivery widens the surface; removing it or keeping it does not; a dispatcher patch keeps it', () => {
  const base = sessionDef({ ...sess, post: 'p' }, 'x');
  const withDel = sessionDef({ ...sess, post: 'p', deliver: DEL }, 'x');
  assert.deepEqual(surfaceWidening(surfaceOf(base), surfaceOf(withDel)), ['delivery to a session']);
  assert.deepEqual(surfaceWidening(surfaceOf(withDel), surfaceOf(withDel)), []);
  assert.deepEqual(surfaceWidening(surfaceOf(withDel), surfaceOf(base)), [], 'removing a delivery narrows');
  const other = sessionDef({ ...sess, post: 'p', deliver: { ...DEL, sessionId: 'bbbbbbbb-0000-0000-0000-000000000002' } }, 'x');
  assert.deepEqual(surfaceWidening(surfaceOf(withDel), surfaceOf(other)), ['delivery to a session'], 'another target');
  // an approval stored before 0.29.0 has no deliver field
  const { deliver: _drop, ...old } = surfaceOf(base);
  assert.deepEqual(surfaceWidening(old as any, surfaceOf(base)), []);
  assert.deepEqual(mergeSessionPatch(withDel, { model: 'sonnet' }).deliver, withDel.deliver);
  assert.equal(mergeSessionPatch(withDel, { deliver: null }).deliver, null);
});

test('header and texts', () => {
  assert.equal(deliverHeader('blog-article', 41, 'remote', 'result', '/w/app/out/x/message.txt'),
    '[Longhall message from routine "blog-article" (run #41 on remote, file /w/app/out/x/message.txt); type: result; sent by the routine\'s post step - a routine cannot read replies]');
  const b = { startedAt: '2026-11-04T06:00:00Z', target: `fake/${TARGET}`, kind: 'result' };
  assert.equal(deliverText({ ...b, status: 'ok', chars: 120 }), `delivered to fake/${TARGET} (result), 120 characters`);
  assert.equal(deliverText({ ...b, status: 'queued', note: 'the session has an open dialog' }), `queued for fake/${TARGET} (result) - the session has an open dialog`);
  assert.equal(deliverText({ ...b, status: 'none', note: 'the message file is empty' }), 'nothing to deliver - the message file is empty');
  assert.equal(deliverText({ ...b, status: 'failed', error: 'NOT_FOUND: x' }), `delivery to fake/${TARGET} (result) failed: NOT_FOUND: x`);
});

// ---------- API on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, armoryDir: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, tok = TOKEN) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const J = async (path: string, body?: any, tok?: string) => { const r = await req(path, body, tok); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; };
const INFO = (features: string[], agentVersion = '0.29.0') => ({ name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion, protocol: 7, features });
const execs: any[] = [];
/** what the fake agent's post step returns as `deliver` (undefined = an agent without the feature) */
let read: any = undefined;
let stepExit = 0;

before(async () => {
  fa = new FakeAgent();
  fa.handlers['routines.exec'] = async p => { execs.push(p); return { exitCode: p.command.startsWith('post') ? stepExit : 0, signal: null, timedOut: false, ms: 5, output: '', truncated: false, ...(p.deliver && read !== undefined ? { deliver: read } : {}) }; };
  await fa.start();
  db = new Db(':memory:');
  armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-rtd-'));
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
  srv.inbox.fyiHoldMs = 60e3;
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
  hub.get('fake').conn.info = INFO(['routine-sessions', 'routine-steps', 'routine-deliver']);
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

const PROMPT = '# Article\n\nWrite the article and stop.';
async function mkRoutine(name: string, deliver: any = DEL, extra: any = {}) {
  const { routine } = await J('/api/routines', { name, cron: '0 3 1 1 *', session: { ...sess, post: 'post.sh', deliver, ...extra }, maxRuntimeMin: 5 });
  await J(`/api/routines/${routine.id}/prompt`, { content: PROMPT });
  return routine;
}
function endTurn(sid: string) {
  const s = fa.sessions.find(x => x.sessionId === sid)!;
  fa.history = [{ line: 1, type: 'user', blocks: [{ kind: 'text', text: PROMPT }] }, { line: 2, type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text: 'Article handed over.' }] }];
  s.lastEvent = 'Stop'; s.eventAt = new Date().toISOString(); s.state = 'idle';
}
/** one run to its end; returns the run as `routines get` shows it */
async function runOnce(r: any, final: string) {
  const x = await J(`/api/routines/${r.id}/run`, {});
  assert.equal(x.run.result, 'running');
  endTurn(x.run.sessionId);
  await until(() => db.routineRun(x.run.runId)?.result === final, 5000, `run ${final}`);
  const d = (await J(`/api/routines/${r.id}`)).routine;
  return { run: d.runs.find((y: any) => y.id === x.run.runId), runId: x.run.runId, sessionId: x.run.sessionId, routine: d };
}
const sendsTo = (sid: string) => fa.calls.filter(c => c.method === 'sessions.send' && c.params.sessionId === sid);

test('a delivered message: the post step gets the pattern and the run start, the target gets header + text, the run stores it', async () => {
  const r = await mkRoutine('rtd-ok');
  read = { path: '/home/dev/longhall-test/out/handoff/2026-11-04-a1/message.txt', text: 'Branch 2026-11-04-feature-blog-a1 is ready for the release.' };
  const e0 = execs.length, s0 = sendsTo(TARGET).length;
  const { run, runId } = await runOnce(r, 'ok');
  const post = execs.slice(e0).find(p => p.command === 'post.sh');
  assert.equal(post.deliver.file, DEL.file);
  assert.equal(post.deliver.maxChars, 20000);
  assert.ok(Math.abs(post.deliver.sinceMs - Date.parse(db.routineRun(runId).at)) < 1000, 'since = the run start');
  const sent = sendsTo(TARGET).slice(s0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.text, `[Longhall message from routine "rtd-ok" (run #${runId} on fake, file ${read.path}); type: result; sent by the routine's post step - a routine cannot read replies]\n${read.text}`);
  assert.equal(sent[0].params.force, true);
  assert.deepEqual([run.steps.deliver.status, run.steps.deliver.target, run.steps.deliver.path, run.steps.deliver.chars], ['ok', `fake/${TARGET}`, read.path, read.text.length]);
  assert.ok(run.steps.deliver.endedAt);
  assert.ok(db.auditList(50).some(a => a.method === 'routines.deliver' && a.ok && a.actor === 'routine:rtd-ok'));
});

test('no message file: nothing sent, the run stays ok with "nothing to deliver"', async () => {
  const r = await mkRoutine('rtd-none');
  read = { path: null, text: null, reason: 'no file matching out/handoff/2026-11-04-*/message.txt changed during this run' };
  const s0 = sendsTo(TARGET).length;
  const { run } = await runOnce(r, 'ok');
  assert.equal(sendsTo(TARGET).length, s0);
  assert.deepEqual([run.steps.deliver.status, run.steps.deliver.note], ['none', read.reason]);
});

test('a file the agent could not use, a target that is not a running Longhall session: deliver_failed with a notification', async () => {
  read = { path: '/w/app/out/m.txt', text: null, error: 'the message has 30000 characters - at most 20000' };
  const a = await mkRoutine('rtd-toolong');
  const x = await runOnce(a, 'deliver_failed');
  assert.match(x.run.reason, /at most 20000/);
  assert.ok(db.notifications(200).some(n => n.key === `routine-run:${x.runId}:deliver_failed`));
  read = { path: '/w/app/out/m.txt', text: 'Ready.' };
  for (const [name, target, re] of [
    ['rtd-missing', 'cccccccc-0000-0000-0000-000000000009', /NOT_FOUND: fake\/cccccccc.*no running Longhall session/],
    ['rtd-user', 'bbbbbbbb-0000-0000-0000-000000000002', /NOT_FOUND/],
    ['rtd-shortprefix', 'aaaaaaa', /NOT_FOUND/],
  ] as [string, string, RegExp][]) {
    const r = await mkRoutine(name, { ...DEL, sessionId: target });
    const s0 = fa.calls.filter(c => c.method === 'sessions.send').length;
    const y = await runOnce(r, 'deliver_failed');
    assert.equal(y.run.steps.deliver.status, 'failed');
    assert.match(y.run.steps.deliver.error, re, name);
    assert.equal(fa.calls.filter(c => c.method === 'sessions.send').length, s0, `${name}: nothing typed`);
  }
  const m = await mkRoutine('rtd-nomachine', { ...DEL, machine: 'elsewhere' });
  assert.match((await runOnce(m, 'deliver_failed')).run.steps.deliver.error, /no machine elsewhere/);
});

test('the target by its exact name; fyi is collected for the end of the turn (queued)', async () => {
  read = { path: '/w/app/out/m.txt', text: 'Two articles are waiting.' };
  const r = await mkRoutine('rtd-name', { ...DEL, sessionId: 'test-m', kind: 'fyi' });
  const s0 = sendsTo(TARGET).length;
  const { run } = await runOnce(r, 'ok');
  assert.equal(run.steps.deliver.status, 'queued');
  assert.equal(run.steps.deliver.target, `fake/${TARGET}`, 'resolved to the session id');
  assert.ok(run.steps.deliver.inboxId);
  assert.equal(sendsTo(TARGET).length, s0, 'held in the inbox');
  const msgs = srv.inbox.list('fake', TARGET).messages;
  assert.ok(msgs.some((x: any) => x.kind === 'fyi' && x.text.includes('type: fyi') && x.text.endsWith('Two articles are waiting.')));
  for (const x of msgs) await J(`/api/inbox/${x.id}/cancel`, {}).catch(() => {});
});

test('a failed post step delivers nothing; an agent without the feature fails the delivery with the upgrade hint', async () => {
  read = { path: '/w/app/out/m.txt', text: 'Ready.' };
  stepExit = 1;
  const a = await mkRoutine('rtd-postfail');
  const s0 = sendsTo(TARGET).length;
  const x = await runOnce(a, 'post_failed');
  assert.equal(x.run.steps.deliver, null);
  assert.equal(sendsTo(TARGET).length, s0);
  stepExit = 0;
  read = undefined;
  const b = await mkRoutine('rtd-oldagent');
  const y = await runOnce(b, 'deliver_failed');
  assert.match(y.run.steps.deliver.error, /does not read delivery files - upgrade the agent to 0.29.0/);
});

test('a delivery whose outcome was lost in a hub restart is never repeated: deliver_failed', async () => {
  const r = await mkRoutine('rtd-lost');
  const at = new Date(Date.now() - 60e3).toISOString();
  const runId = db.addRoutineRun({ routineId: r.id, trigger: 'manual', result: 'running' });
  db.updateRoutineRun(runId, { machine: 'fake', started_at: at, steps: JSON.stringify({ post: { startedAt: at, endedAt: at, exitCode: 0 }, deliver: { startedAt: at, target: `fake/${TARGET}`, kind: 'result' }, session: { result: 'ok', reason: null } }) });
  const s0 = sendsTo(TARGET).length;
  await srv.routines.finishRun(runId, 'timeout', 'maximum runtime exceeded', { kill: false });
  const run = db.routineRun(runId);
  assert.equal(run.result, 'deliver_failed');
  assert.match(run.reason, /outcome was lost \(server restart\) - not repeated/);
  assert.equal(JSON.parse(run.steps).deliver.status, 'failed');
  assert.equal(sendsTo(TARGET).length, s0);
});

test('a dispatcher that adds a delivery waits for the user\'s approval; the run is skipped until then', async () => {
  db.kvSet(DISPATCHER_SETTINGS_KEY, { manageRoutines: true });
  const tok = db.createServiceToken('disp-rtd', ['read', 'sessions', 'orders', 'propose']);
  const { routine } = await J('/api/routines', { name: 'rtd-disp', cron: '0 3 1 1 *', session: { ...sess, skipPermissions: false, post: 'post.sh' } });
  // the user's routine: the dispatcher changes it with confirm; the delivery widens it
  const up = await J(`/api/routines/${routine.id}/update`, { session: { deliver: DEL }, confirm: true }, tok);
  assert.deepEqual(up.routine.approval.fields, ['delivery to a session']);
  assert.deepEqual(up.routine.session.deliver, { ...DEL });
  const x = await J(`/api/routines/${routine.id}/run`, {});
  assert.equal(x.run.result, 'skipped_unapproved');
  // 0.29.8: the panel's count (GET /api/routines/awaiting) is the number of routines with an approval in the list
  const list = await J('/api/routines');
  const n = list.routines.filter((r: any) => !!r.approval).length;
  assert.ok(n >= 1);
  assert.deepEqual(await J('/api/routines/awaiting'), { awaiting: n });
  db.kvSet(DISPATCHER_SETTINGS_KEY, { manageRoutines: false });
});
