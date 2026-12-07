// Orders board: pure functions (transitions, template, report) and the API on the fake agent with service tokens.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { buildDirs } from '../src/tree.mjs';
import { autoTransition, checkMove, orderPrompt, findReport, orderSessionName, normalizeStatus, normalizeCreatedBy, OrderStatus } from '../src/orders.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(25); }
  throw new Error('condition not met in time');
}

test('status automaton: permissions, work, report, turn end without a report, session end, untracked statuses', () => {
  const o = (state: string, x: Partial<{ pending: number; report: string | null; seenWorking: boolean }> = {}) => ({ state, pending: 0, report: null, seenWorking: true, ...x });
  const t = (s: OrderStatus, obs: any) => autoTransition(s, obs)?.status ?? null;
  assert.equal(t('in_progress', o('permission')), 'waiting');
  assert.equal(t('in_progress', o('working', { pending: 1 })), 'waiting');
  assert.equal(t('waiting', o('working')), 'in_progress');
  assert.equal(t('in_progress', o('working')), null);
  assert.equal(t('in_progress', o('idle', { report: '## Report' })), 'review');
  assert.equal(t('waiting', o('waiting', { report: '## Report' })), 'review');
  assert.equal(t('in_progress', o('idle')), 'waiting');
  assert.equal(t('in_progress', o('idle', { seenWorking: false })), null, 'right after start, before the brief arrived');
  assert.equal(t('review', o('waiting')), null, 'idle_prompt after the report does not move the order back');
  assert.equal(t('review', o('working')), 'in_progress', 'the user added something to an order under review');
  assert.equal(t('in_progress', o('ended')), 'waiting');
  assert.equal(t('in_progress', o('ended', { report: '## Report' })), 'review');
  assert.equal(t('review', o('ended')), null);
  for (const s of ['new', 'done', 'cancelled'] as OrderStatus[]) assert.equal(t(s, o('permission')), null);
  assert.equal(autoTransition('in_progress', o('permission'))!.reason, 'permission request');
  assert.equal(t('in_progress', o('unknown')), null);
});

test('status automaton: fast turn without "working", TUI dialog, turn end from the transcript', () => {
  const o = (state: string, x: any = {}) => ({ state, pending: 0, report: null, seenWorking: false, ...x });
  const t = (s: OrderStatus, obs: any) => autoTransition(s, obs)?.status ?? null;
  // report after 4 s: the "working" state never hit a poll - the report itself is proof of work
  assert.equal(t('in_progress', o('idle', { report: '## Report\nOK' })), 'review');
  assert.equal(t('in_progress', o('waiting', { report: '## Report\nOK' })), 'review');
  // turn ended (Stop after start / end_turn after the brief) without a report -> waiting
  assert.equal(t('in_progress', o('idle', { turnEnded: true })), 'waiting');
  assert.equal(t('in_progress', o('idle')), null, 'right after start without proof of work - no change');
  // TUI dialog without a card (e.g. the request expired)
  assert.equal(t('in_progress', o('waiting', { dialog: true, seenWorking: true })), 'waiting');
  assert.equal(autoTransition('in_progress', o('idle', { dialog: true }))!.reason, 'TUI dialog open');
  // findReport: turn end with stop_reason end_turn after the last user message
  const u = (text: string) => ({ type: 'user', blocks: [{ kind: 'text', text }] });
  assert.equal(findReport([u('brief'), { type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text: 'OK' }] }]).ended, true);
  assert.equal(findReport([u('brief'), { type: 'assistant', stopReason: 'tool_use', blocks: [{ kind: 'text', text: 'working on it' }] }]).ended, false);
  assert.equal(findReport([u('brief')]).ended, false);
});

test('manual moves: any status, in progress / waiting only with a session; legacy input aliases', () => {
  assert.equal(checkMove({ status: 'new', session_id: null }, 'done'), null);
  assert.match(checkMove({ status: 'new', session_id: null }, 'in_progress')!, /no session/);
  assert.equal(checkMove({ status: 'done', session_id: 's' }, 'review'), null);
  assert.match(checkMove({ status: 'new', session_id: null }, 'finished')!, /status/);
  // Polish values from before 0.8.0 are accepted as input for one version
  assert.deepEqual(['nowe', 'w_toku', 'czeka_na_ciebie', 'do_przegladu', 'gotowe', 'anulowane'].map(normalizeStatus), ['new', 'in_progress', 'waiting', 'review', 'done', 'cancelled']);
  assert.equal(normalizeStatus('review'), 'review');
  assert.equal(normalizeStatus('bogus'), 'bogus');
  assert.deepEqual([normalizeCreatedBy('dispatcher'), normalizeCreatedBy('user'), normalizeCreatedBy('alice')], ['dispatcher', 'user', null]);
});

test('first message template: number, title, brief, role, worktree, report marker', () => {
  const p = orderPrompt({ id: 12, title: 'Add feature X', brief: 'Task description\nwith two lines', role: 'builder', machine: 'hub', cwd: '/home/dev/repo', created_by: 'dispatcher', task_url: 'https://tasks.example.com/app/tasks/1' }, { reportMarker: '## Report', worktree: true });
  assert.match(p, /^# Longhall order #12: Add feature X/);
  assert.match(p, /Requested by: the dispatcher on behalf of the user\. Machine: hub\. Directory: `\/home\/dev\/repo`\. Role: builder\./);
  assert.match(p, /## Brief\n\nTask description\nwith two lines\n/);
  assert.match(p, /separate git worktree/);
  assert.match(p, /External task this order came from: https:\/\/tasks\.example\.com/);
  assert.match(p, /final report of your role.*`## Report`/);
  assert.ok(!/\u2014|\u2013/.test(p), 'no em or en dashes');
  const q = orderPrompt({ id: 1, title: 't', brief: 'b', role: null, machine: 'laptop', cwd: '/x', created_by: 'user' });
  assert.match(q, /Requested by: the user\./);
  assert.match(q, /`## Report`/, 'default report marker');
  assert.ok(!/worktree/.test(q));
  assert.equal(orderSessionName({ id: 3, title: 'Short' }), 'Order 3 - Short');
  assert.equal(orderSessionName({ id: 3, title: 'Short' }, 2), 'Order 3.2 - Short');
  assert.ok(orderSessionName({ id: 3, title: 'x'.repeat(100) }).length <= 60);
});

test('report from the last turn: marker, tool results do not end the turn, an older report does not count', () => {
  const u = (text: string) => ({ type: 'user', blocks: [{ kind: 'text', text }] });
  const tr = { type: 'user', blocks: [{ kind: 'tool_result', text: '' }] };
  const a = (text: string) => ({ type: 'assistant', blocks: [{ kind: 'text', text }] });
  const r1 = findReport([u('task'), a('Working'), tr, a('Intro\n\n## Report: X\n\n**Status:** done')]);
  assert.equal(r1.report, '## Report: X\n\n**Status:** done');
  assert.equal(findReport([u('task'), a('## Report\nold'), u('now fix Y'), a('Which version should I pick?')]).report, null);
  assert.equal(findReport([u('task'), a('## Report\nold'), u('now fix Y'), a('Which version should I pick?')]).lastText, 'Which version should I pick?');
  assert.equal(findReport([u('t'), { type: 'assistant', isSidechain: true, blocks: [{ kind: 'text', text: '## Report of a subagent' }] }]).report, null);
  assert.equal(findReport([u('t'), a('## Result\nok')], '## Result').report, '## Result\nok');
});

test('tree: a session in a Longhall worktree goes under the repo directory', () => {
  const d = buildDirs([{ path: '/h/dev/webshop', name: 'webshop' }], [
    { sessionId: 'w1', cwd: '/h/dev/webshop/.longhall-worktrees/order-3/sub', state: 'idle', pid: 1, tmux: null },
    { sessionId: 'w2', cwd: '/h/longhall-test/builder-demo/.longhall-worktrees/order-4', state: 'idle', pid: 2, tmux: null },
  ], []);
  assert.deepEqual(d.map(x => [x.name, x.sessions.map(s => s.sessionId)]), [['webshop', ['w1']], ['builder-demo', ['w2']]]);
  assert.equal(d[0].sessions[0].cwd, '/h/dev/webshop/.longhall-worktrees/order-3/sub', 'the session node keeps the real cwd');
});

// ---------- orders API and service tokens on the fake agent ----------

let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string;
const TOKEN = 'tok-' + Math.random().toString(36).slice(2);

before(async () => {
  fa = new FakeAgent();
  await fa.start();
  db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'fake', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: mkdtempSync(join(tmpdir(), 'longhall-web-')), dataDir: collectorDir, pollMs: 100 };
  writeFileSync(join(cfg.webDir, 'index.html'), '<!doctype html><title>Longhall</title>');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  srv.orders.watch();
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
});
after(async () => { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); });

const req = (tok: string, path: string, body?: any) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });

test('service tokens: scopes, denials (permissions, RPC, MCP, WebSocket), audit log with the token name, revocation', async () => {
  const st = db.createServiceToken('dispatcher', ['read', 'sessions', 'orders']);
  assert.match(st, /^lhs_/);
  assert.ok(!JSON.stringify(db.serviceTokens()).includes(st), 'only the hash is stored');
  const me = await (await req(st, '/api/me')).json();
  assert.deepEqual([me.principal, me.name], ['service', 'dispatcher']);
  assert.equal((await req(st, '/api/tree')).status, 200);
  assert.equal((await req(st, '/api/roles')).status, 200);
  // never for services: answering permissions, raw RPC, directory MCP
  const r403 = await req(st, '/api/machines/fake/permissions/p1/respond', { decision: 'allow' });
  assert.equal(r403.status, 403);
  assert.match((await r403.json()).error.message, /admin only/);
  assert.equal((await req(st, '/api/machines/fake/rpc', { method: 'sessions.list' })).status, 403);
  assert.equal((await req(st, '/api/machines/fake/mcp', { dir: '/x', scope: 'local', name: 'a', config: {} })).status, 403);
  assert.ok(!fa.calls.some(c => c.method === 'permissions.respond'), 'the agent got no decision');
  // unmanaged session: a service token gets 403 even with confirm
  assert.equal((await req(st, `/api/machines/fake/sessions/bbbbbbbb-0000-0000-0000-000000000002/send`, { text: 'x' })).status, 403);
  // a read-only token creates neither sessions nor orders
  const ro = db.createServiceToken('viewer', ['read']);
  assert.equal((await req(ro, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: '/x' })).status, 403);
  assert.equal((await req(ro, '/api/orders')).status, 200);
  // WebSocket only for the browser and the main token
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/ws', { headers: { authorization: `Bearer ${st}` } } as any);
  const closed = await new Promise<boolean>(r => { ws.onerror = () => r(true); ws.onopen = () => r(false); });
  assert.equal(closed, true);
  // audit log: every call with the token name (reads, denials)
  const rows = db.auditList(200).filter(r => r.actor === 'service:dispatcher');
  assert.ok(rows.some(r => r.method === 'api' && r.ok === 1 && r.params!.includes('/api/tree')));
  assert.ok(rows.some(r => r.method === 'api' && r.ok === 0 && r.params!.includes('/respond') && /FORBIDDEN/.test(r.error || '')));
  assert.ok(rows.some(r => r.method === 'sessions.send' && r.ok === 0), 'write through the hub with the service actor');
  // revocation and rotation
  assert.equal(db.revokeServiceToken('viewer'), true);
  assert.equal((await req(ro, '/api/me')).status, 401);
  const st2 = db.createServiceToken('dispatcher', ['read', 'sessions', 'orders']);
  assert.equal((await req(st, '/api/me')).status, 401, 'the old token does not work after rotation');
  assert.equal((await req(st2, '/api/me')).status, 200);
});

test('orders: created by the dispatcher, start (role, worktree, brief), status automaton, result, usage, close', async () => {
  const st = db.createServiceToken('dispatcher-2', ['read', 'sessions', 'orders']);
  const events: any[] = [];
  const ws = new WebSocket(base.replace('http', 'ws') + '/api/ws', { headers: { authorization: `Bearer ${TOKEN}` } } as any);
  ws.onmessage = e => { const m = JSON.parse(String(e.data)); if (m.type === 'order') events.push(m.order); };
  await until(() => ws.readyState === WebSocket.OPEN);
  assert.equal((await req(st, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: 'relative' })).status, 400);
  assert.equal((await req(st, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: '/x', permissionMode: 'bypassPermissions' })).status, 400);
  const c = await (await req(st, '/api/orders', { title: 'Builder: add feature X with a test', brief: 'Add multiply(a, b) with a test.', role: 'builder', machine: 'fake', cwd: '/home/dev/longhall-test/builder-demo', model: 'sonnet', effort: 'low', test: true, taskUrl: 'https://tasks.example.com/t/9' })).json();
  const id = c.order.id;
  assert.equal(c.order.status, 'new');
  assert.equal(c.order.taskUrl, 'https://tasks.example.com/t/9', 'task link');
  assert.equal(c.order.createdBy, 'dispatcher');
  assert.equal(c.order.test, true);
  // start: a session from the recipe with the role and the brief as the first message
  const s = await (await req(st, `/api/orders/${id}/start`, {})).json();
  assert.equal(s.order.status, 'in_progress');
  const cr = fa.created.at(-1);
  assert.equal(cr.recipe.role, 'builder');
  assert.equal(cr.recipe.orderId, String(id));
  assert.equal(cr.recipe.model, 'sonnet');
  assert.equal(cr.recipe.permissionMode, 'default');
  assert.equal(cr.trust, true);
  assert.match(cr.prompt, new RegExp(`# Longhall order #${id}: Builder: add feature X with a test`));
  assert.match(cr.prompt, /Add multiply\(a, b\) with a test\./);
  assert.match(cr.prompt, /separate git worktree/);
  assert.match(cr.prompt, /External task this order came from: https:\/\/tasks\.example\.com\/t\/9/);
  assert.equal(cr.recipe.name, `Order ${id} - Builder: add feature X with a test`);
  assert.equal(s.order.worktree, `/home/dev/longhall-test/builder-demo/.longhall-worktrees/order-${id}`);
  const sid = s.order.sessionId;
  assert.equal((await req(st, `/api/orders/${id}/start`, {})).status, 409, 'a second start = restart');
  const sess = () => fa.sessions.find(x => x.sessionId === sid);
  const status = async () => (await (await req(st, `/api/orders/${id}`)).json()).status;
  // session working -> permission request -> waiting
  sess().state = 'working';
  await until(async () => db.order(id).seen_working === 1);
  const perm = { id: 'p42', sessionId: sid, event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'npm test' }, suggestions: [], createdAt: 'x', expiresAt: 'y' };
  fa.perms = [perm]; sess().state = 'permission';
  fa.notify('permission.request', perm);
  await until(async () => (await status()) === 'waiting');
  fa.perms = []; sess().state = 'working';
  fa.notify('permission.resolved', { id: 'p42', decision: 'allow', by: 'cli', sessionId: sid });
  await until(async () => (await status()) === 'in_progress');
  // turn end with a report -> review, result and usage
  fa.history = [
    { line: 1, type: 'user', blocks: [{ kind: 'text', text: '# Longhall order' }] },
    { line: 2, type: 'assistant', blocks: [{ kind: 'text', text: 'Finishing.\n\n## Report: multiply\n\n**Status:** done' }] },
  ];
  sess().state = 'idle';
  await until(async () => (await status()) === 'review');
  const d = await (await req(st, `/api/orders/${id}`)).json();
  assert.equal(d.result, '## Report: multiply\n\n**Status:** done');
  assert.ok(d.usage && d.usage.lu > 0, 'usage stored on the move to review');
  assert.equal(d.session.sessionId, sid);
  assert.deepEqual(d.events.map((e: any) => e.to).filter(Boolean), ['new', 'in_progress', 'waiting', 'in_progress', 'review']);
  assert.equal(d.events.find((e: any) => e.to === 'waiting').data.reason, 'permission request');
  const u = await (await req(st, `/api/orders/${id}/usage`)).json();
  assert.ok(Math.abs(u.usage.lu - 114) < 1e-9, 'order usage = usage of its session');
  // idle_prompt after the report does not move the order back
  sess().state = 'waiting';
  await sleep(400);
  assert.equal(await status(), 'review');
  // manual move (legacy status alias accepted) and close (ends the managed session, the agent removes the worktree)
  assert.equal((await req(st, `/api/orders/${id}/move`, { status: 'in_progress_x' })).status, 400);
  assert.equal((await (await req(st, `/api/orders/${id}/move`, { status: 'do_przegladu', note: 'legacy alias' })).json()).order.status, 'review');
  const cl = await (await req(st, `/api/orders/${id}/close`, { note: 'test' })).json();
  assert.equal(cl.order.status, 'done');
  assert.ok(cl.order.closedAt);
  assert.ok(fa.calls.some(x => x.method === 'sessions.kill' && x.params.sessionId === sid));
  assert.equal(cl.kill.worktree.removed, true);
  // after close the automaton leaves the status alone
  sess().state = 'working';
  await sleep(400);
  assert.equal(await status(), 'done');
  // WebSocket events for the panel
  assert.ok(events.some(o => o.id === id && o.status === 'review'));
  // audit log: order actions with the service actor
  const methods = db.auditList(500).filter(r => r.actor === 'service:dispatcher-2').map(r => r.method);
  for (const m of ['orders.create', 'orders.start', 'sessions.create', 'orders.close', 'sessions.kill']) assert.ok(methods.includes(m), m);
  // list: closed in the last 7 days visible, status filter (also with the legacy alias)
  const list = await (await req(st, '/api/orders?status=done')).json();
  assert.ok(list.orders.some((o: any) => o.id === id));
  const legacy = await (await req(st, '/api/orders?status=gotowe')).json();
  assert.ok(legacy.orders.some((o: any) => o.id === id && o.status === 'done'));
  ws.close();
});

test('orders: cancel without start, restart of a new order = start, unknown role, createdBy', async () => {
  const c = await (await req(TOKEN, '/api/orders', { title: 'To cancel', brief: 'b', machine: 'fake', cwd: '/x', createdBy: 'routine' })).json();
  assert.equal(c.order.createdBy, 'routine');
  const legacyUser = await (await req(TOKEN, '/api/orders', { title: 'Legacy user', brief: 'b', machine: 'fake', cwd: '/x', createdBy: 'alice' })).json();
  assert.equal(legacyUser.order.createdBy, 'user', 'unknown createdBy (e.g. a legacy personal name) -> user');
  const an = await (await req(TOKEN, `/api/orders/${c.order.id}/cancel`, {})).json();
  assert.equal(an.order.status, 'cancelled');
  assert.equal(an.kill, null);
  const bad = await (await req(TOKEN, '/api/orders', { title: 'Bad role', brief: 'b', role: 'unknown', machine: 'fake', cwd: '/x' })).json();
  const r = await req(TOKEN, `/api/orders/${bad.order.id}/start`, {});
  assert.equal(r.status, 400);
  assert.match((await r.json()).error.message, /has no role unknown/);
  const ok = await (await req(TOKEN, '/api/orders', { title: 'Restart', brief: 'b', machine: 'fake', cwd: '/x', start: true })).json();
  assert.equal(ok.order.status, 'in_progress');
  assert.equal(fa.created.at(-1).recipe.role, null);
  const rs = await (await req(TOKEN, `/api/orders/${ok.order.id}/restart`, {})).json();
  assert.equal(rs.order.status, 'in_progress');
  assert.ok(fa.calls.some(x => x.method === 'sessions.restart' && x.params.sessionId === ok.order.sessionId), 'running session: restart from the recipe');
});

test('0.26.17 orders restart: an ended session of the order resumes (agent with resume-ended); a STATE refusal falls back to a new session', async () => {
  const ok = await (await req(TOKEN, '/api/orders', { title: 'Resume ended', brief: 'b', machine: 'fake', cwd: '/x', start: true })).json();
  const sid = ok.order.sessionId;
  await req(TOKEN, `/api/machines/fake/sessions/${sid}/kill`, { confirm: true });
  const x = fa.sessions.find((y: any) => y.sessionId === sid);
  x.state = 'ended'; x.pid = null; x.tmux = null;
  const m = hub.get('fake');
  const info0 = m.conn.info;
  // the hub sees the session ended; the agent announces resume-ended
  await until(() => !!m.sessions.find((y: any) => y.sessionId === sid && y.state === 'ended' && !y.pid), 15000);
  const created0 = fa.created.length;
  m.conn.info = { ...info0, features: [...(info0?.features || []), 'resume-ended'] };
  const calls0 = fa.calls.length;
  const rs = await (await req(TOKEN, `/api/orders/${ok.order.id}/restart`, {})).json();
  assert.equal(rs.order.status, 'in_progress');
  assert.equal(rs.order.sessionId, sid, 'the same conversation');
  assert.ok(fa.calls.slice(calls0).some((c: any) => c.method === 'sessions.restart' && c.params.sessionId === sid));
  assert.equal(fa.created.length, created0, 'no new session');
  // the agent refuses (no transcript): a new session with the brief, the reason in the event
  fa.handlers['sessions.restart'] = async () => { throw Object.assign(new Error('the ended session has no transcript - nothing to resume'), { rpc: -32001 }); };
  const rs2 = await req(TOKEN, `/api/orders/${ok.order.id}/restart`, {});
  delete fa.handlers['sessions.restart'];
  m.conn.info = info0;
  assert.equal(rs2.status, 200, await rs2.clone().text());
  assert.equal(fa.created.length, created0 + 1, 'a new session');
  const ev = db.orderEvents(ok.order.id).find((e: any) => e.type === 'new_session');
  assert.match(JSON.stringify(ev), /no transcript - nothing to resume/);
});

test('dispatcher: limits enforced in the server - unmanaged sessions, modes, flags, permissions and dialogs', async () => {
  const st = db.createServiceToken('dispatcher-guard', ['read', 'sessions', 'orders']);
  const unm = '/api/machines/fake/sessions/bbbbbbbb-0000-0000-0000-000000000002';
  const before = fa.calls.length;
  for (const [path, body] of [['send', { text: 'x', confirm: true }], ['set', { effort: 'low', confirm: true }], ['restart', { changes: {}, confirm: true }], ['interrupt', { confirm: true }], ['kill', {}]] as const) {
    const r = await req(st, `${unm}/${path}`, body);
    assert.equal(r.status, 403, `${path} to an unmanaged session with confirm`);
    assert.match((await r.json()).error.message, /user's session|does not write|user's decision/);
  }
  assert.ok(!fa.calls.slice(before).some(c => ['sessions.send', 'sessions.set', 'sessions.restart', 'sessions.interrupt', 'sessions.kill'].includes(c.method)), 'the agent got nothing');
  // the user (main token) with confirm still can
  assert.equal((await req(TOKEN, `${unm}/send`, { text: 'x', confirm: true })).status, 200);
  // creating sessions: manual / acceptEdits / plan / auto (0.16.1), never dontAsk or bypass, no flags that change permissions
  const mk = (recipe: any) => req(st, '/api/machines/fake/sessions', { recipe: { cwd: '/home/dev/longhall-test', name: 'g-' + Math.random().toString(36).slice(2, 6), ...recipe } });
  assert.equal((await mk({ permissionMode: 'auto' })).status, 200, 'auto allowed for the dispatcher (0.16.1)');
  assert.equal(fa.created.at(-1).recipe.permissionMode, 'auto');
  assert.equal((await mk({ permissionMode: 'dontAsk' })).status, 403);
  assert.equal((await mk({ permissionMode: 'bypassPermissions' })).status, 400);
  for (const extra of [['--allowedTools', 'Bash'], ['--allowed-tools=Bash'], ['--permission-mode', 'auto'], ['--settings', '/x.json'], ['--mcp-config', '/m.json'], ['--dangerously-skip-permissions'], ['--add-dir', '/']]) {
    // --dangerously-* is rejected by the general guard (400) for everyone; the rest by the service guard (403)
    assert.ok([400, 403].includes((await mk({ permissionMode: 'default', extraArgs: extra })).status), extra.join(' '));
  }
  const ok = await mk({ permissionMode: 'acceptEdits' });
  assert.equal(ok.status, 200);
  const noMode = await (await mk({})).json();
  assert.equal(fa.created.at(-1).recipe.permissionMode, 'default', 'no mode = explicitly manual (not the account auto)');
  // live mode change and restart of a managed session: dontAsk forbidden, auto (0.16.1) and acceptEdits allowed
  const managed = `/api/machines/fake/sessions/${noMode.sessionId}`;
  assert.equal((await req(st, `${managed}/set`, { permissionMode: 'dontAsk' })).status, 403);
  assert.equal((await req(st, `${managed}/restart`, { changes: { permissionMode: 'dontAsk' } })).status, 403);
  assert.equal((await req(st, `${managed}/set`, { permissionMode: 'auto' })).status, 200);
  assert.equal((await req(st, `${managed}/set`, { permissionMode: 'acceptEdits' })).status, 200);
  assert.equal((await req(st, `${managed}/send`, { text: 'hello' })).status, 200, 'its own managed session is allowed');
  // orders: dontAsk forbidden, auto (0.16.1) and acceptEdits allowed
  assert.equal((await req(st, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: '/x', permissionMode: 'dontAsk' })).status, 403);
  assert.equal((await req(st, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: '/x', permissionMode: 'auto' })).status, 200);
  assert.equal((await req(st, '/api/orders', { title: 't', brief: 'b', machine: 'fake', cwd: '/x', permissionMode: 'acceptEdits' })).status, 200);
  // permissions and TUI dialogs: never (admin route and the hub guard regardless of the route)
  assert.equal((await req(st, `${managed}/dialog`, { dialogId: 'x', key: '1' })).status, 403);
  await assert.rejects(hub.call({ actor: 'service:dispatcher-guard' }, 'fake', 'permissions.respond', { id: 'p1', decision: 'allow' }), (e: any) => e.status === 403);
  await assert.rejects(hub.call({ actor: 'service:dispatcher-guard' }, 'fake', 'sessions.answerDialog', { sessionId: noMode.sessionId, dialogId: 'x', key: '1' }), (e: any) => e.status === 403);
  // the allowlist from the config permits the listed flag
  (hub.cfg as any).serviceExtraArgsAllowlist = ['--add-dir'];
  assert.equal((await mk({ permissionMode: 'default', extraArgs: ['--add-dir', '/home/dev/longhall-test'] })).status, 200);
  (hub.cfg as any).serviceExtraArgsAllowlist = [];
});

test('orders: fast turn (report after a few s, no "working" in any poll) -> review; close with fresh usage; cancel without "review"', async () => {
  fa.history = null;
  const c = await (await req(TOKEN, '/api/orders', { title: 'Fast turn', brief: 'reply ## Report OK', machine: 'fake', cwd: '/x', start: true })).json();
  const id = c.order.id, sid = c.order.sessionId;
  const sess = () => fa.sessions.find(x => x.sessionId === sid);
  const status = async () => (await (await req(TOKEN, `/api/orders/${id}`)).json()).status;
  await sleep(300);
  assert.equal(await status(), 'in_progress', 'nothing happens without proof of work');
  // UserPromptSubmit -> Stop fit between two polls: the state stays "idle", only the last event changes
  fa.history = [
    { line: 1, type: 'user', blocks: [{ kind: 'text', text: '# Longhall order' }] },
    { line: 2, type: 'assistant', stopReason: 'end_turn', blocks: [{ kind: 'text', text: '## Report\nOK' }] },
  ];
  sess().lastEvent = 'Stop'; sess().eventAt = new Date().toISOString();
  await until(async () => (await status()) === 'review');
  assert.equal(db.order(id).seen_working, 1, 'Stop after start = proof of work');
  // close: the usage snapshot is recomputed (the session added a message after the move to review)
  const prevUsage = fa.usage;
  fa.usage = { ...prevUsage, messages: 7, main: { 'claude-haiku-5-5': { ...prevUsage.main['claude-haiku-5-5'], msgs: 7, out: 900 } } };
  const cl = await (await req(TOKEN, `/api/orders/${id}/close`, {})).json();
  assert.equal(cl.order.usage.messages, 7, 'close returns a fresh snapshot');
  fa.usage = prevUsage;
  // cancelling an order with a report in the session: ending the session must not move it to "review"
  const rep = fa.history;
  fa.history = null;
  const c2 = await (await req(TOKEN, '/api/orders', { title: 'Cancel me', brief: 'b', machine: 'fake', cwd: '/x', start: true })).json();
  const s2 = () => fa.sessions.find(x => x.sessionId === c2.order.sessionId);
  s2().state = 'working';
  await until(async () => db.order(c2.order.id).seen_working === 1);
  fa.history = rep; // the report is already in the file, the session still "works" - ending it by cancel gives "ended" with a report
  fa.delayMs = 150; // kill takes a while - meanwhile polls see the session ended with a report
  const an = await (await req(TOKEN, `/api/orders/${c2.order.id}/cancel`, {})).json();
  fa.delayMs = 0;
  assert.equal(an.order.status, 'cancelled');
  await sleep(400);
  const ev = (await (await req(TOKEN, `/api/orders/${c2.order.id}`)).json()).events;
  assert.ok(!ev.some((e: any) => e.to === 'review'), 'no move to review on cancel');
  assert.equal((await (await req(TOKEN, `/api/orders/${c2.order.id}`)).json()).status, 'cancelled');
  fa.history = null;
});

test('0.16.11: a start whose answer is lost - create answers with the order, the poll attaches the running session; a retried start reuses it', async () => {
  const st = db.createServiceToken('dispatcher-lost', ['read', 'sessions', 'orders']);
  const createdBefore = fa.created.length;
  // the agent starts the session but its answer does not arrive (an OFFLINE error, like a ping timeout)
  fa.handlers['sessions.create'] = async (p: any) => {
    const r = p.recipe || {};
    const sid = `dddddddd-0000-0000-0000-${String(fa.sessions.length + 1).padStart(12, '0')}`;
    fa.sessions.push({ sessionId: sid, name: r.name, cwd: r.cwd, kind: 'interactive', managed: true, recipe: { ...r, sessionId: sid }, tmux: { session: 'longhall-y', window: 0, pane: '%10' }, pid: 1234, state: 'working', stateSource: 'hook', model: 'sonnet', effort: 'low', permissionMode: 'default', lastActivity: '2026-11-06T13:00:00Z', transcriptPath: '/t/d.jsonl' });
    const e: any = new Error('machine fake disconnected (ping: no answer from agent fake within 10 s)'); e.code = -32099; throw e;
  };
  try {
    const res = await req(st, '/api/orders', { title: 'Lost start', brief: 'b', machine: 'fake', cwd: '/x', start: true, test: true });
    assert.equal(res.status, 200, 'not an error: the order exists');
    const c = await res.json();
    assert.equal(c.started, false);
    assert.equal(c.startError.code, 'OFFLINE');
    assert.match(c.note, new RegExp(`Order #${c.order.id} was created`));
    const id = c.order.id;
    const sid = fa.sessions.at(-1).sessionId;
    // the order poll attaches it; a slow CI runner needs more than the default 4 s
    await until(() => db.order(id).status === 'in_progress', 15000);
    assert.equal(db.order(id).session_id, sid, 'the poll attached the running session');
    assert.equal(db.order(id).error, null);
    const ev = db.orderEvents(id).find((e: any) => e.type === 'started');
    assert.equal(JSON.parse(ev.data).adopted, true);

    // a start retried by hand: the order's session is already running - attached, not a second session
    const c2 = await (await req(st, '/api/orders', { title: 'Lost start 2', brief: 'b', machine: 'fake', cwd: '/x', test: true })).json();
    const r1 = await req(st, `/api/orders/${c2.order.id}/start`, {});
    assert.equal(r1.status, 503);
    assert.match((await r1.json()).error.message, /may still have reached the agent/);
    const sid2 = fa.sessions.at(-1).sessionId;
    // the hub sees the session with the next poll of the agent (a retry comes seconds later, not at once)
    await until(async () => JSON.stringify(await (await req(st, '/api/tree')).json()).includes(sid2), 15000);
    const r2 = await req(st, `/api/orders/${c2.order.id}/start`, {});
    // either the retry found it (reused) or the poll was faster (already started) - never a second session
    assert.ok(r2.status === 200 || r2.status === 409, `retry: ${r2.status}`);
    if (r2.status === 200) assert.equal((await r2.json()).reused, true);
    await until(() => db.order(c2.order.id).session_id === sid2, 15000);
    assert.equal(fa.sessions.filter((x: any) => x.recipe?.orderId === String(c2.order.id)).length, 1);
    assert.equal(fa.created.length, createdBefore, 'the built-in create never ran');
  } finally { delete fa.handlers['sessions.create']; }
});
