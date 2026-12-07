// Routines managed by the dispatcher (0.16.26): MCP routines create / update / delete through a service token, only
// after the user's switch "Dispatcher: manage routines"; never skip-permissions; no dontAsk; a user's routine only with
// confirm; delete only with confirm; steps, allow rules and environment from the dispatcher wait for the user's approval
// in the panel (runs skipped until then, a notification, approve from the web panel only, stale approvals refused);
// write-only environment values; the audit diff without values.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { surfaceWidening, surfaceOf, definitionDiff, mergeSessionPatch, routineForService, sessionDef, RESULT_LABEL } from '../src/routines.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const TZ = 'Europe/Warsaw';
const sess = { machine: 'fake', cwd: '/home/dev/longhall-test', model: 'opus', permissionMode: 'auto', prompt: { armory: 'rt' } };

// ---------- pure functions ----------

test('surface widening: new or changed steps, allow rules, variables, machine / directory; narrowing needs nothing', () => {
  const a = surfaceOf(sessionDef({ ...sess, pre: 'due.sh', post: 'send.sh', allowedTools: ['Read', 'Bash(ls:*)'], env: { A: '1' } }, 'x'));
  assert.deepEqual(surfaceWidening(null, a), ['pre step', 'post step', 'allowed tools', 'environment'], 'nothing approved yet');
  assert.deepEqual(surfaceWidening(a, a), []);
  assert.deepEqual(surfaceWidening(null, surfaceOf(sessionDef(sess, 'x'))), [], 'a routine without steps, rules or variables');
  assert.deepEqual(surfaceWidening(a, { ...a, pre: null, post: null, allowedTools: ['Read'], env: {} }), [], 'removing is narrowing');
  assert.deepEqual(surfaceWidening(a, { ...a, pre: 'due.sh && curl x' }), ['pre step']);
  assert.deepEqual(surfaceWidening(a, { ...a, postAlways: true }), ['post after every result']);
  assert.deepEqual(surfaceWidening(a, { ...a, allowedTools: ['Read', 'Bash'] }), ['allowed tools']);
  assert.deepEqual(surfaceWidening(a, { ...a, env: { A: '2' } }), ['environment'], 'a changed value');
  assert.deepEqual(surfaceWidening(a, { ...a, env: { A: '1', B: '' } }), ['environment'], 'a new variable');
  assert.deepEqual(surfaceWidening(a, { ...a, cwd: '/elsewhere' }), ['machine or directory']);
  const bare = surfaceOf(sessionDef(sess, 'x'));
  assert.deepEqual(surfaceWidening(bare, { ...bare, machine: 'other' }), [], 'nothing runs outside the permission checks');
});

test('audit diff: changed fields with was / now, environment names only; partial merge with [hidden]', () => {
  const v = (session: any, extra: any = {}) => ({ name: 'n', cron: '0 1 * * *', tz: TZ, enabled: true, session, ...extra });
  const d = definitionDiff(v({ ...sess, env: { TOKENISH: 'abc123', KEEP: 'k', GONE: 'g' }, pre: 'a' }), v({ ...sess, env: { TOKENISH: 'xyz789', KEEP: 'k', NEW: 'n' }, pre: 'b' }, { cron: '0 2 * * *' }));
  assert.deepEqual(d.cron, { was: '0 1 * * *', now: '0 2 * * *' });
  assert.deepEqual(d['session.pre'], { was: 'a', now: 'b' });
  assert.deepEqual(d['session.env'], { added: ['NEW'], changed: ['TOKENISH'], removed: ['GONE'] });
  assert.doesNotMatch(JSON.stringify(d), /abc123|xyz789/);
  assert.ok(definitionDiff(null, v(sess)).name, 'create: every field is new');
  const cur = sessionDef({ ...sess, env: { SECRETISH: 's3cret', B: '1' }, pre: 'user step' }, 'x');
  const m = mergeSessionPatch(cur, { env: { SECRETISH: '[hidden]', C: '2' }, pre: '[hidden]', model: 'sonnet', prompt: { path: 'routines/y.md' } });
  assert.deepEqual(m.env, { SECRETISH: 's3cret', C: '2' }, 'hidden keeps the value; the map replaces the variables');
  assert.deepEqual([m.pre, m.model, m.cwd, m.prompt], ['user step', 'sonnet', sess.cwd, { armory: 'rt', path: 'routines/y.md' }]);
  assert.throws(() => mergeSessionPatch(cur, { env: { NOPE: '[hidden]' } }), /not set - give a value/);
  // the service view: own steps visible, the user's hidden, values never; approval without the approved surface
  const own = routineForService({ id: 1, createdBy: 'service:disp', approval: { pending: true, changedAt: 't', changedBy: 'service:disp', fields: ['pre step'], before: { pre: 'old', env: { A: 'v' } } }, session: { env: { A: 'v' }, pre: 'mine', post: null } } as any) as any;
  assert.deepEqual([own.session.pre, own.session.env.A, own.approval], ['mine', '[hidden]', { pending: true, changedAt: 't', changedBy: 'service:disp', fields: ['pre step'] }]);
  assert.equal((routineForService({ id: 2, createdBy: 'user', approval: null, session: { env: {}, pre: 'theirs' } } as any) as any).session.pre, '[hidden]');
  assert.equal(RESULT_LABEL.skipped_unapproved, 'skipped (awaiting your approval)');
});

// ---------- API on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, armoryDir: string, disp: string, cookie: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);
const req = (path: string, body?: any, h: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...h, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
const asSvc = () => ({ authorization: `Bearer ${disp}` });
const asWeb = () => ({ cookie });
async function J(path: string, body?: any, h?: Record<string, string>) { const r = await req(path, body, h); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(`${path}: ${r.status} ${JSON.stringify(j)}`), { status: r.status, body: j }); return j; }
async function S(path: string, body?: any, h?: Record<string, string>) { const r = await req(path, body, h); return { status: r.status, body: await r.json() as any }; }
const execs: any[] = [];
const setting = (on: boolean) => J('/api/settings/dispatcher', { manageRoutines: on }, asWeb());

before(async () => {
  fa = new FakeAgent();
  fa.handlers['routines.exec'] = async p => { execs.push(p); return { exitCode: 0, signal: null, timedOut: false, ms: 5, output: 'DUE\n', truncated: false }; };
  await fa.start();
  db = new Db(':memory:');
  armoryDir = mkdtempSync(join(tmpdir(), 'longhall-armory-rt4-'));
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
  const t0 = Date.now();
  while (!(hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null)) { if (Date.now() - t0 > 5000) throw new Error('fake agent not online'); await sleep(25); }
  hub.get('fake').conn.info = { name: 'fake', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.317', agentVersion: '0.16.26', protocol: 7, features: ['routine-sessions', 'routine-steps'] };
  disp = db.createServiceToken('disp-rt4', ['read', 'sessions', 'orders', 'propose']);
  cookie = `longhall_sid=${db.createWebSession('synthetic panel rt4')}`;
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

const FIRMS = {
  name: 'rt4-daily', cron: '0 10-14 * * 1-5', maxRuntimeMin: 40, maxAgeHours: 80, limitThresholdPct: 85,
  session: { ...sess, allowedTools: ['Read', 'Write(tmp/x/**)', 'Bash(python3 tools/x.py:*)'], disallowedTools: ['Bash(git push:*)'], env: { EXAMPLEAPP_SCHEDULER_HOST: '0' }, pre: 'bash tools/due.sh daily || exit 3', post: 'node tools/send.js', postAlways: true, stepTimeoutMin: 5 },
};

test('off by default: create / update / delete refused for the dispatcher; read, run, enable, disable as before', async () => {
  const off = await S('/api/routines', FIRMS, asSvc());
  assert.equal(off.status, 403);
  assert.match(off.body.error.message, /only after the user turns it on in the panel \(Board, "Dispatcher: manage routines"\)/);
  const { routine } = await J('/api/routines', { name: 'rt4-user', cron: '0 3 1 1 *', session: sess });
  assert.equal((await S(`/api/routines/${routine.id}/update`, { cron: '0 4 1 1 *' }, asSvc())).status, 403);
  assert.equal((await S(`/api/routines/${routine.id}/delete`, { confirm: true }, asSvc())).status, 403);
  assert.equal((await J(`/api/routines/${routine.id}/disable`, {}, asSvc())).routine.enabled, false);
  assert.equal((await J(`/api/routines/${routine.id}/enable`, {}, asSvc())).routine.enabled, true);
  // the switch: only the user in the web panel (not the admin bearer, not a service token), audited
  assert.equal((await S('/api/settings/dispatcher', { manageRoutines: true })).status, 403);
  assert.equal((await S('/api/settings/dispatcher', { manageRoutines: true }, asSvc())).status, 403);
  assert.equal((await S('/api/settings/dispatcher', { manageRoutines: 'yes' }, asWeb())).status, 400);
  const on = await setting(true);
  assert.deepEqual([on.manageRoutines, on.codexFullAccess, on.agyAuto], [true, false, false]);
  assert.ok(db.auditList(50).some(a => a.method === 'settings.dispatcher' && JSON.parse(String(a.params)).changed?.manageRoutines?.now === true));
  // a read-only token still lacks the scope
  const ro = db.createServiceToken('ro-rt4', ['read']);
  assert.equal((await S('/api/routines', FIRMS, { authorization: `Bearer ${ro}` })).status, 403);
});

test('never skip-permissions, dontAsk or bypassPermissions from the dispatcher', async () => {
  await setting(true);
  for (const [body, re] of [
    [{ ...FIRMS, name: 'rt4-skip', session: { ...FIRMS.session, skipPermissions: true } }, /skip-permissions is set by the user in the panel only/],
    [{ ...FIRMS, name: 'rt4-bypass', session: { ...FIRMS.session, permissionMode: 'bypassPermissions' } }, /bypassPermissions is forbidden/],
    [{ name: 'rt4-dontask', cron: '0 3 * * *', template: { title: 't', brief: 'b', machine: 'fake', cwd: '/x', permissionMode: 'dontAsk' } }, /only in modes default, acceptEdits, plan or auto/],
  ] as [any, RegExp][]) {
    const r = await S('/api/routines', body, asSvc());
    assert.ok(r.status === 403 || r.status === 400, `${body.name}: ${r.status}`);
    assert.match(r.body.error.message, re);
  }
  assert.ok(!db.routineByName('rt4-skip') && !db.routineByName('rt4-dontask'));
  // a routine with skip-permissions (the user's) is off limits except run / enable / disable
  const { routine } = await J('/api/routines', { name: 'rt4-userskip', cron: '0 3 1 1 *', session: { ...sess, skipPermissions: true } });
  const u = await S(`/api/routines/${routine.id}/update`, { cron: '0 5 1 1 *', confirm: true }, asSvc());
  assert.equal(u.status, 403);
  assert.match(u.body.error.message, /skips permissions - only the user changes it/);
  assert.equal((await S(`/api/routines/${routine.id}/delete`, { confirm: true }, asSvc())).status, 403);
  assert.equal((await J(`/api/routines/${routine.id}/disable`, {}, asSvc())).routine.enabled, false);
});

test('create: preview first, then a routine whose steps, allow rules and environment wait for the user\'s approval', async () => {
  await setting(true);
  const prompt = '# Daily round\n\nRun the daily round and write tmp/x/daily-$LONGHALL_DATE.md.';
  const pv = await J('/api/routines', { ...FIRMS, dryRun: true, promptContent: prompt }, asSvc());
  assert.equal(pv.preview, true);
  assert.deepEqual(pv.approvalNeeded, ['pre step', 'post step', 'post after every result', 'allowed tools', 'environment']);
  assert.equal(pv.needsConfirm, false);
  assert.equal(pv.schedule.next.length, 5);
  assert.equal(pv.routine.session.prompt.path, 'routines/rt4-daily.md');
  assert.ok(!db.routineByName('rt4-daily'), 'a preview saves nothing');
  assert.ok(!existsSync(join(armoryDir, 'routines', 'rt4-daily.md')));

  const res = await J('/api/routines', { ...FIRMS, promptContent: prompt }, asSvc());
  const r = res.routine;
  assert.equal(res.prompt.ok, true);
  assert.equal(readFileSync(join(armoryDir, 'routines', 'rt4-daily.md'), 'utf8'), prompt, 'the prompt file written to the armory');
  assert.equal(r.createdBy, 'service:disp-rt4');
  assert.deepEqual(r.approval.fields, ['pre step', 'post step', 'post after every result', 'allowed tools', 'environment']);
  assert.equal(r.approval.before, undefined, 'the service view has no approved surface');
  assert.deepEqual([r.session.env, r.session.pre, r.session.permissionMode, r.session.skipPermissions], [{ EXAMPLEAPP_SCHEDULER_HOST: '[hidden]' }, FIRMS.session.pre, 'auto', false], 'own steps visible, values never');
  assert.ok(db.notifications(50).some(n => n.key === `routine-approval:${r.id}:${r.approval.changedAt}` && n.kind === 'proposal'), 'the user is notified');
  const audit = db.auditList(80).find(a => a.method === 'routines.create' && JSON.parse(String(a.params)).name === 'rt4-daily')!;
  assert.match(String(audit.params), /"session.pre"/);
  assert.match(String(audit.params), /EXAMPLEAPP_SCHEDULER_HOST/);
  assert.doesNotMatch(String(audit.params), /"0"\]|"now":"0"/, 'no environment values in the audit');

  // no run until approved (cron and run now alike), nothing executed
  const n0 = execs.length, c0 = fa.created.length;
  const run = await J(`/api/routines/${r.id}/run`, {}, asSvc());
  assert.equal(run.run.result, 'skipped_unapproved');
  assert.match(run.run.reason, /waiting for the user's approval in the panel - the dispatcher changed: pre step/);
  assert.deepEqual([execs.length, fa.created.length], [n0, c0]);

  // approve: web panel only; a stale version is refused
  assert.equal((await S(`/api/routines/${r.id}/approve`, {})).status, 403, 'not the admin bearer');
  assert.equal((await S(`/api/routines/${r.id}/approve`, {}, asSvc())).status, 403);
  assert.equal((await S(`/api/routines/${r.id}/approve`, { changedAt: '2020-01-01T00:00:00.000Z' }, asWeb())).status, 409);
  const full = (await J(`/api/routines/${r.id}`, undefined, asWeb())).routine;
  assert.equal(full.approval.before, null, 'the panel sees the approved surface (none yet)');
  const ok = await J(`/api/routines/${r.id}/approve`, { changedAt: full.approval.changedAt }, asWeb());
  assert.equal(ok.routine.approval, null);
  assert.ok(db.auditList(50).some(a => a.method === 'routines.approve' && a.actor.startsWith('web:')));
  const run2 = await J(`/api/routines/${r.id}/run`, {}, asSvc());
  assert.equal(run2.run.result, 'running');
  assert.equal(execs[execs.length - 1].command, FIRMS.session.pre, 'the approved pre step ran');
});

test('update: partial, narrowing and the schedule need no approval; widening does; reverting clears it', async () => {
  await setting(true);
  const { routine: r0 } = await J('/api/routines', { ...FIRMS, name: 'rt4-edit', session: { ...FIRMS.session, pre: null, post: null, postAlways: false } }, asSvc());
  const cur = (await J(`/api/routines/${r0.id}`, undefined, asWeb())).routine;
  await J(`/api/routines/${r0.id}/approve`, { changedAt: cur.approval.changedAt }, asWeb());
  const up = (body: any) => J(`/api/routines/${r0.id}/update`, body, asSvc());
  let r = (await up({ cron: '0 11 * * 1-5', session: { disallowedTools: ['Bash(git push:*)', 'Bash(rm -rf:*)'], model: 'sonnet' } })).routine;
  assert.deepEqual([r.cron, r.session.model, r.session.allowedTools.length, r.approval], ['0 11 * * 1-5', 'sonnet', 3, null], 'partial update kept the rest');
  r = (await up({ session: { allowedTools: ['Read'] } })).routine;
  assert.equal(r.approval, null, 'fewer allow rules');
  r = (await up({ session: { allowedTools: ['Read', 'Bash(curl:*)'] } })).routine;
  assert.deepEqual(r.approval.fields, ['allowed tools']);
  const first = r.approval.changedAt;
  r = (await up({ maxRuntimeMin: 30 })).routine;
  assert.equal(r.approval.changedAt, first, 'an unrelated change keeps the pending version');
  r = (await up({ session: { allowedTools: ['Read'] } })).routine;
  assert.equal(r.approval, null, 'back to the approved rules: nothing to approve');
  // environment: [hidden] keeps the value (no approval); a new value needs one
  r = (await up({ session: { env: { EXAMPLEAPP_SCHEDULER_HOST: '[hidden]' } } })).routine;
  assert.equal(r.approval, null);
  assert.equal(JSON.parse(db.routine(r0.id).session).env.EXAMPLEAPP_SCHEDULER_HOST, '0');
  r = (await up({ session: { env: { EXAMPLEAPP_SCHEDULER_HOST: '1' } } })).routine;
  assert.deepEqual(r.approval.fields, ['environment']);
  const audit = db.auditList(10).find(a => a.method === 'routines.update')!;
  assert.match(String(audit.params), /"changed":\["EXAMPLEAPP_SCHEDULER_HOST"\]/);
  // a preview of an update: the diff and what it would need
  const pv = await J(`/api/routines/${r0.id}/update`, { dryRun: true, session: { pre: 'echo hi' } }, asSvc());
  assert.deepEqual([pv.preview, pv.diff['session.pre'], pv.approvalNeeded, pv.needsConfirm], [true, { was: null, now: 'echo hi' }, ['pre step', 'environment'], false]);
  assert.equal(JSON.parse(db.routine(r0.id).session).pre, null, 'not saved');
});

test('a user\'s routine: changes only with confirm, its steps stay hidden; delete only with confirm', async () => {
  await setting(true);
  const { routine } = await J('/api/routines', { name: 'rt4-mine', cron: '0 3 1 1 *', session: { ...sess, pre: 'user secret step', env: { SECRETISH: 's3cret' } } });
  const v = (await J(`/api/routines/${routine.id}`, undefined, asSvc())).routine;
  assert.deepEqual([v.session.pre, v.session.env.SECRETISH], ['[hidden]', '[hidden]']);
  const n = await S(`/api/routines/${routine.id}/update`, { cron: '0 4 1 1 *' }, asSvc());
  assert.equal(n.status, 409);
  assert.equal(n.body.error.code, 'NEEDS_CONFIRM');
  assert.equal((await J(`/api/routines/${routine.id}/update`, { dryRun: true, cron: '0 4 1 1 *' }, asSvc())).needsConfirm, true);
  const ok = (await J(`/api/routines/${routine.id}/update`, { cron: '0 4 1 1 *', confirm: true }, asSvc())).routine;
  assert.deepEqual([ok.cron, ok.approval, JSON.parse(db.routine(routine.id).session).pre], ['0 4 1 1 *', null, 'user secret step'], 'the hidden step kept, no approval for a schedule change');
  const d = await S(`/api/routines/${routine.id}/delete`, {}, asSvc());
  assert.equal(d.status, 409);
  assert.match(d.body.error.message, /needs the user's explicit agreement/);
  assert.equal((await J(`/api/routines/${routine.id}/delete`, { confirm: true }, asSvc())).ok, true);
  assert.equal(db.routine(routine.id), null);
  const a = db.auditList(10).find(x => x.method === 'routines.delete')!;
  assert.equal(a.actor, 'service:disp-rt4');
  // switched off again: refused again
  await setting(false);
  assert.equal((await S('/api/routines', { ...FIRMS, name: 'rt4-late' }, asSvc())).status, 403);
});

test('0.16.28: a refused write from the panel is in the audit log (a routine missing on the hub left no trace); reads are not', async () => {
  const bad = await S('/api/routines', { name: 'audit-probe', cron: 'not a cron', session: sess }, asWeb());
  assert.equal(bad.status, 400);
  const row = db.auditList(5).find(r => r.method === 'api' && /"path":"\/api\/routines"/.test(String(r.params)));
  assert.ok(row, 'the refused POST is audited');
  assert.match(String(row!.actor), /^web:/);
  assert.equal(Number(row!.ok), 0);
  assert.match(String(row!.error), /^PARAMS: /);
  assert.ok(!db.routineByName('audit-probe'));
  // a failed read from the panel stays out of the log
  const n = db.auditList(1000).length;
  assert.equal((await S('/api/routines/no-such-routine', undefined, asWeb())).status, 404);
  assert.equal(db.auditList(1000).length, n);
});
