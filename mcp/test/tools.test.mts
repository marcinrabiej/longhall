// Weekly reset and calibration examples use a synthetic November 2024 schedule.
// Tool handling tests without stdio: handleTool -> LonghallClient -> fake longhall-server.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LonghallClient, configFromEnv, DEFAULT_URL } from '../src/client.mjs';
import { handleTool, TOOLS, renderHistory, MAX_TEXT, INSTRUCTIONS, STATUSES } from '../src/tools.mjs';
import { startFake, Fake, TOKEN, MANAGED, UNMANAGED, ADOPTED, DIALOG, ENDED, HISTORY } from './fake-server.mjs';

let fake: Fake;
let client: LonghallClient;
before(async () => { fake = await startFake(); client = new LonghallClient({ url: fake.url, token: TOKEN }); });
after(async () => { await fake.close(); });
beforeEach(() => fake.reset());

const text = (r: any): string => r.content.map((c: any) => c.text).join('\n');
const call = (name: string, args: any) => handleTool(name, args, client);
const last = () => fake.requests[fake.requests.length - 1];
const posts = () => fake.requests.filter(r => r.method === 'POST');

/** No en or em dashes in user-facing texts. */
function noDashes(s: string) { assert.ok(!/[–—]/.test(s), `en/em dash in text: ${s.slice(0, 200)}`); }
/** English only: no Polish diacritics. */
const POLISH = /[\u0105\u0107\u0119\u0142\u0144\u00f3\u015b\u017a\u017c\u0104\u0106\u0118\u0141\u0143\u00d3\u015a\u0179\u017b]/;

// ---------- definitions ----------

test('tools: exactly sessions, orders, roles, usage, permissions, routines, armory; English descriptions without dashes', () => {
  assert.deepEqual(TOOLS.map(t => t.name), ['sessions', 'orders', 'roles', 'usage', 'permissions', 'routines', 'armory']);
  for (const t of TOOLS) {
    noDashes(t.description); assert.ok(t.description.length > 50); assert.ok(!POLISH.test(t.description), t.name);
    assert.ok(!POLISH.test(JSON.stringify(t.schema.shape)), `${t.name} schema`);
  }
  noDashes(INSTRUCTIONS);
  assert.ok(!POLISH.test(INSTRUCTIONS));
  assert.match(INSTRUCTIONS, /Waiting for you/);
  assert.match(INSTRUCTIONS, /dispatcher/);
  assert.deepEqual([...STATUSES], ['new', 'in_progress', 'waiting', 'review', 'done', 'cancelled']);
});

test('unknown tool and unknown action -> error', async () => {
  const r1 = await call('nope', { action: 'list' });
  assert.equal(r1.isError, true);
  const r2 = await call('sessions', { action: 'explode' });
  assert.equal(r2.isError, true);
  assert.match(text(r2), /Invalid parameters for tool sessions/);
  const r3 = await call('orders', { action: 'list', bogus: 1 });
  assert.equal(r3.isError, true, 'unknown parameter rejected');
  assert.equal(fake.requests.length, 0);
});

test('permissions: no respond action (schema rejects it), list works', async () => {
  const t = TOOLS.find(x => x.name === 'permissions')!;
  assert.equal(t.schema.safeParse({ action: 'respond', id: 'perm-1', decision: 'allow' }).success, false);
  assert.equal(t.schema.safeParse({ action: 'respond' }).success, false);
  const r = await call('permissions', { action: 'respond', machine: 'hub', id: 'perm-1' });
  assert.equal(r.isError, true);
  assert.equal(fake.requests.length, 0, 'nothing sent to the server');
  const l = await call('permissions', { action: 'list' });
  assert.ok(!l.isError);
  assert.deepEqual([last().method, last().path], ['GET', '/api/permissions']);
  assert.match(text(l), /Permission requests: 1/);
  assert.match(text(l), /Waiting for you/);
  assert.match(text(l), /rm -rf build/);
  assert.ok(!fake.requests.some(r => r.path.includes('respond')));
});

// ---------- client ----------

test('client: Bearer, JSON content-type for POST, Host 127.0.0.1', async () => {
  await call('orders', { action: 'start', id: 8 });
  const r = last();
  assert.equal(r.auth, `Bearer ${TOKEN}`);
  assert.match(r.contentType || '', /application\/json/);
  assert.match(r.host || '', /^127\.0\.0\.1:\d+$/);
});

test('client: token from file (trimmed), missing token -> clear error for every tool', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-mcp-test-'));
  const f = join(dir, 'mcp-token');
  writeFileSync(f, `  ${TOKEN}\n`);
  const c1 = new LonghallClient({ url: fake.url, tokenFile: f });
  const r1 = await handleTool('roles', { action: 'list' }, c1);
  assert.ok(!r1.isError, text(r1));
  assert.equal(last().auth, `Bearer ${TOKEN}`);

  fake.reset();
  const c2 = new LonghallClient({ url: fake.url, tokenFile: join(dir, 'missing') });
  for (const [name, args] of [['sessions', { action: 'list' }], ['orders', { action: 'list' }], ['roles', { action: 'list' }], ['usage', { action: 'week' }], ['permissions', { action: 'list' }]] as const) {
    const r = await handleTool(name, args, c2);
    assert.equal(r.isError, true);
    assert.match(text(r), /NO_TOKEN/);
    assert.match(text(r), /No Longhall service token/);
    assert.match(text(r), /service-token dispatcher > ~\/\.config\/longhall\/mcp-token/);
    noDashes(text(r));
  }
  writeFileSync(join(dir, 'empty'), '\n');
  const r3 = await handleTool('roles', { action: 'list' }, new LonghallClient({ url: fake.url, tokenFile: join(dir, 'empty') }));
  assert.match(text(r3), /is empty/);
  assert.equal(fake.requests.length, 0);
});

test('client: bad token -> server error with code; no server -> NO_CONNECTION', async () => {
  const r = await handleTool('roles', { action: 'list' }, new LonghallClient({ url: fake.url, token: 'lhs_bad' }));
  assert.equal(r.isError, true);
  assert.match(text(r), /\[UNAUTHORIZED\] \(HTTP 401\)/);
  const r2 = await handleTool('roles', { action: 'list' }, new LonghallClient({ url: 'http://127.0.0.1:1', token: TOKEN }));
  assert.equal(r2.isError, true);
  assert.match(text(r2), /NO_CONNECTION/);
});

test('configFromEnv: default URL and token file', () => {
  const c = configFromEnv({});
  assert.equal(c.url, DEFAULT_URL);
  assert.equal(DEFAULT_URL, 'http://127.0.0.1:8740');
  assert.match(c.tokenFile!, /\.config\/longhall\/mcp-token$/);
  const c2 = configFromEnv({ LONGHALL_URL: 'http://localhost:8740', LONGHALL_TOKEN: 'lhs_x', LONGHALL_TOKEN_FILE: '/x/y' });
  assert.deepEqual([c2.url, c2.token, c2.tokenFile], ['http://localhost:8740', 'lhs_x', '/x/y']);
});

test('403 from the server -> error with FORBIDDEN code and explanation', async () => {
  const r = await call('sessions', { action: 'get', machine: 'hub', sessionId: 'no-such-session' });
  assert.equal(r.isError, true);
  assert.match(text(r), /NOT_FOUND/);
  const odd = { request: (m: string, p: string, b?: any) => client.request('POST', '/api/machines/hub/rpc', { method: 'permissions.respond' }) };
  const r2 = await handleTool('roles', { action: 'list' }, odd);
  assert.equal(r2.isError, true);
  assert.match(text(r2), /\[FORBIDDEN\] \(HTTP 403\)/);
  assert.match(text(r2), /stays with the user/);
});

// ---------- sessions ----------

test('sessions list: flat rows, no ended sessions; all=true includes ended; machine filter', async () => {
  const r = await call('sessions', { action: 'list' });
  assert.ok(!r.isError, text(r));
  assert.deepEqual([last().method, last().path], ['GET', '/api/tree']);
  const t = text(r);
  // 0.18.15: by default only active managed sessions; an open dialog as its kind only
  assert.match(t, /^Sessions: 3 /);
  assert.ok(t.includes(MANAGED) && t.includes(ADOPTED) && t.includes(DIALOG));
  assert.ok(!t.includes(UNMANAGED) && !t.includes(ENDED));
  assert.match(t, /2 ended or unmanaged not shown \(all=true\)/);
  const drow = JSON.parse(t.split('\n').find(l => l.includes(DIALOG))!.replace(/,$/, ''));
  assert.equal(drow.dialog, 'permission');
  // pending requests of hidden (unmanaged) sessions still count
  assert.match(t, /Permission requests: 1/);
  const dl = text(await call('sessions', { action: 'list', dialogs: true }));
  assert.deepEqual(JSON.parse(dl.split('\n').find(l => l.includes(DIALOG))!.replace(/,$/, '')).dialog.options, ['1. Yes', '2. No']);
  const narrow = text(await call('sessions', { action: 'list', fields: ['name', 'state'] }));
  assert.deepEqual(Object.keys(JSON.parse(narrow.split('\n').find(l => l.includes(MANAGED))!.replace(/,$/, ''))), ['machine', 'sessionId', 'name', 'state']);
  const row = JSON.parse(t.split('\n').find(l => l.includes(MANAGED))!.replace(/,$/, ''));
  assert.deepEqual(Object.keys(row), ['machine', 'dir', 'sessionId', 'name', 'state', 'managed', 'model', 'effort', 'permissionMode', 'pending', 'role', 'orderId', 'lastActivity']);
  assert.equal(row.machine, 'hub');
  assert.equal(row.dir, '/home/dev/acme-app');
  assert.equal(row.role, 'builder');

  const all = text(await call('sessions', { action: 'list', all: true }));
  assert.match(all, /^Sessions: 5 /);
  assert.ok(all.includes(ENDED) && all.includes(UNMANAGED));

  const laptop = text(await call('sessions', { action: 'list', machine: 'laptop' }));
  assert.match(laptop, /^Sessions: 1 /);
  assert.match(laptop, /laptop \(offline, stale\)/);
  const bad = await call('sessions', { action: 'list', machine: 'no-such' });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /NO_MACHINE/);
});

test('sessions get: GET session with a panel link', async () => {
  const r = await call('sessions', { action: 'get', machine: 'hub', sessionId: UNMANAGED });
  assert.deepEqual([last().method, last().path], ['GET', `/api/machines/hub/sessions/${UNMANAGED}`]);
  assert.match(text(r), /UNMANAGED/);
  assert.ok(text(r).includes(`http://localhost:8740/#/s/hub/${UNMANAGED}`));
  const m = await call('sessions', { action: 'get', machine: 'hub' });
  assert.equal(m.isError, true);
  assert.match(text(m), /requires: sessionId/);
});

test('sessions history: default limit 20, beforeLine, compact text without thinking', async () => {
  const r = await call('sessions', { action: 'history', machine: 'hub', sessionId: MANAGED });
  assert.equal(last().path, `/api/machines/hub/sessions/${MANAGED}/history`);
  assert.deepEqual(last().query, { limit: '20' });
  const t = text(r);
  assert.match(t, /5 entries \(lines 101-105 of 120\)/);
  assert.match(t, /Older: beforeLine=101/);
  assert.match(t, /#101 user: Review the PR/);
  assert.match(t, /#103 assistant: Checking\. \[tool Bash: git diff main\]/);
  assert.ok(!t.includes('SECRET'));
  assert.ok(!t.includes('#102'));
  const res = t.split('\n').find(l => l.startsWith('#104'))!;
  assert.ok(res.length < 400, 'tool result truncated');
  await call('sessions', { action: 'history', machine: 'hub', sessionId: MANAGED, limit: 50, beforeLine: 101 });
  assert.deepEqual(last().query, { limit: '50', beforeLine: '101' });
  const over = await call('sessions', { action: 'history', machine: 'hub', sessionId: MANAGED, limit: 101 });
  assert.equal(over.isError, true);
});

test('renderHistory: async questions remain visible independently of tool acknowledgement', () => {
  const out = renderHistory([{ line: 1, type: 'assistant', blocks: [{ kind: 'async_question', id: 'call_question', questions: [{ title: 'Which scope?', options: ['Local only', 'Defer'] }] }] }]);
  assert.match(out, /Codex asks the user/);
  assert.match(out, /Which scope/);
  assert.match(out, /Local only/);
});

test('0.27.6 sessions create resumeFrom: continues an earlier conversation through the hub (--resume --fork-session)', async () => {
  const id = 'f0100000-df4c-4e26-a0c6-000000000003';
  const r = await call('sessions', { action: 'create', machine: 'hub', cwd: '/home/dev/acme-app', name: 'Order 238 - fixes', resumeFrom: id, prompt: 'Three fixes' });
  assert.ok(!r.isError, text(r));
  assert.deepEqual([last().method, last().path], ['POST', '/api/machines/hub/sessions']);
  assert.deepEqual(last().body.recipe.extraArgs, ['--resume', id, '--fork-session']);
  assert.match(text(r), new RegExp(`continues the conversation of ${id}`));
  const bad = await call('sessions', { action: 'create', machine: 'hub', cwd: '/x', name: 'x', resumeFrom: '--dangerously-skip-permissions' });
  assert.equal(bad.isError, true, 'only a session id');
});

test('renderHistory: tool_result as [result ...], images, errors', () => {
  const out = renderHistory([
    ...HISTORY.entries,
    { line: 106, type: 'user', blocks: [{ kind: 'tool_result', content: 'boom', isError: true }, { kind: 'image' }] },
    { line: 107, type: 'system', blocks: [], text: 'compacting' },
  ]);
  assert.match(out, /#104 user: \[result: x+…\]/);
  assert.match(out, /#106 user: \[result \(error\): boom\] \[image\]/);
  assert.match(out, /#107 system: compacting/);
});

test('sessions create: POST with recipe, trust=true and prompt', async () => {
  const r = await call('sessions', { action: 'create', machine: 'hub', cwd: '/home/dev/acme-app', name: 'Test', role: 'builder', model: 'sonnet', effort: 'low', permissionMode: 'default', worktree: true, prompt: 'Hi', remoteControl: false });
  assert.ok(!r.isError, text(r));
  assert.deepEqual([last().method, last().path], ['POST', '/api/machines/hub/sessions']);
  assert.deepEqual(last().body, { recipe: { cwd: '/home/dev/acme-app', name: 'Test', role: 'builder', model: 'sonnet', effort: 'low', permissionMode: 'default', worktree: true, remoteControl: false }, trust: true, prompt: 'Hi' });
  assert.match(text(r), /Created session "Test"/);
  assert.match(text(r), /prompt sent/);
  const miss = await call('sessions', { action: 'create', machine: 'hub', name: 'x' });
  assert.equal(miss.isError, true);
  assert.match(text(miss), /requires: cwd/);
  const bypass = await call('sessions', { action: 'create', machine: 'hub', cwd: '/x', name: 'x', permissionMode: 'bypassPermissions' });
  assert.equal(bypass.isError, true, 'bypassPermissions rejected by the schema');
});

test('sessions send: managed session OK; unmanaged and adopted -> local refusal without POST (also with confirm); TUI dialog -> DIALOG_OPEN', async () => {
  const r = await call('sessions', { action: 'send', machine: 'hub', sessionId: MANAGED, text: 'continue', force: true });
  assert.ok(!r.isError, text(r));
  assert.deepEqual([last().method, last().path, last().body], ['POST', `/api/machines/hub/sessions/${MANAGED}/send`, { text: 'continue', force: true, queue: true }]);
  fake.reset();
  for (const [sid, m] of [[UNMANAGED, 'hub'], [ADOPTED, 'laptop']]) {
    for (const extra of [{}, { confirm: true }]) {
      const nc = await call('sessions', { action: 'send', machine: m, sessionId: sid, text: 'hey', ...extra });
      assert.equal(nc.isError, true);
      const t = text(nc);
      assert.match(t, /NOT_MANAGED/);
      assert.match(t, /not even with confirm/);
      assert.match(t, /Tell the user/);
      noDashes(t);
    }
  }
  assert.equal(posts().length, 0, 'no POST to the user\'s sessions');
  // 0.16.3: the hub queues the message while the dialog is open - never typed into it
  const q = await call('sessions', { action: 'send', machine: 'hub', sessionId: DIALOG, text: 'report' });
  assert.ok(!q.isError, text(q));
  assert.match(text(q), /QUEUED on the hub \(#7, position 1\)/);
  assert.match(text(q), /Do not send it again/);
  noDashes(text(q));
  // an older hub (no inbox) still refuses
  (globalThis as any).__oldHub = true;
  const d = await call('sessions', { action: 'send', machine: 'hub', sessionId: DIALOG, text: 'yes' });
  (globalThis as any).__oldHub = false;
  assert.equal(d.isError, true);
  assert.match(text(d), /DIALOG_OPEN/);
  assert.match(text(d), /Only the user answers/);
  assert.match(text(d), /Do you want to proceed/);
});

test('sessions set: POST with fields; no fields -> local error; unmanaged -> refusal; dontAsk and bypassPermissions rejected by the schema', async () => {
  await call('sessions', { action: 'set', machine: 'hub', sessionId: MANAGED, effort: 'low', permissionMode: 'plan' });
  assert.deepEqual([last().method, last().path, last().body], ['POST', `/api/machines/hub/sessions/${MANAGED}/set`, { effort: 'low', permissionMode: 'plan' }]);
  fake.reset();
  const e = await call('sessions', { action: 'set', machine: 'hub', sessionId: MANAGED });
  assert.equal(e.isError, true);
  assert.equal(fake.requests.length, 0);
  const nc = await call('sessions', { action: 'set', machine: 'hub', sessionId: UNMANAGED, model: 'sonnet' });
  assert.match(text(nc), /NOT_MANAGED/);
  for (const mode of ['dontAsk', 'bypassPermissions']) {
    const r = await call('sessions', { action: 'set', machine: 'hub', sessionId: MANAGED, permissionMode: mode });
    assert.equal(r.isError, true, mode);
    assert.match(text(r), /Invalid parameters/);
  }
  assert.equal(posts().length, 0);
});

test('sessions restart: without confirm local refusal (nothing sent); managed with confirm POST {changes, confirm:true}; unmanaged with confirm refused', async () => {
  for (const confirm of [undefined, false]) {
    const r = await call('sessions', { action: 'restart', machine: 'hub', sessionId: MANAGED, model: 'opus', ...(confirm === undefined ? {} : { confirm }) });
    assert.equal(r.isError, true);
    assert.match(text(r), /requires confirm=true/);
    assert.match(text(r), /after the user explicitly agreed/);
    assert.match(text(r), /was not sent/);
  }
  assert.equal(fake.requests.length, 0);
  const u = await call('sessions', { action: 'restart', machine: 'hub', sessionId: UNMANAGED, effort: 'high', confirm: true });
  assert.equal(u.isError, true);
  assert.match(text(u), /NOT_MANAGED/);
  assert.equal(posts().length, 0);
  const r = await call('sessions', { action: 'restart', machine: 'hub', sessionId: MANAGED, effort: 'high', confirm: true });
  assert.ok(!r.isError, text(r));
  assert.deepEqual([last().method, last().path, last().body], ['POST', `/api/machines/hub/sessions/${MANAGED}/restart`, { changes: { effort: 'high' }, confirm: true }]);
});

test('sessions kill: managed and non-adopted only; unmanaged and adopted refused without POST kill', async () => {
  const r1 = await call('sessions', { action: 'kill', machine: 'hub', sessionId: UNMANAGED });
  assert.equal(r1.isError, true);
  assert.match(text(r1), /only works for sessions created by Longhall/);
  const r2 = await call('sessions', { action: 'kill', machine: 'laptop', sessionId: ADOPTED });
  assert.equal(r2.isError, true);
  assert.match(text(r2), /adopted/);
  assert.equal(posts().length, 0, 'no POST kill');
  assert.ok(fake.requests.every(r => r.method === 'GET'));

  const r3 = await call('sessions', { action: 'kill', machine: 'hub', sessionId: MANAGED });
  assert.ok(!r3.isError, text(r3));
  assert.deepEqual(fake.requests.map(r => `${r.method} ${r.path}`).slice(-2), [`GET /api/machines/hub/sessions/${MANAGED}`, `POST /api/machines/hub/sessions/${MANAGED}/kill`]);
  assert.deepEqual(last().body, {});
});

// ---------- orders ----------

test('orders list: GET /api/orders with filters, compact rows; old status values rejected', async () => {
  const r = await call('orders', { action: 'list' });
  assert.deepEqual([last().method, last().path, last().query], ['GET', '/api/orders', {}]);
  assert.match(text(r), /^Orders: 3 \(in_progress 1, new 1, review 1\)/);
  assert.ok(!text(r).includes('Test brief'), 'list without briefs');
  await call('orders', { action: 'list', status: 'in_progress', all: true });
  assert.deepEqual(last().query, { status: 'in_progress', all: '1' });
  for (const status of ['finished', 'pending']) {
    const bad = await call('orders', { action: 'list', status });
    assert.equal(bad.isError, true, status);
  }
});

test('orders get: brief, status, events, result, usage, taskUrl, panel links', async () => {
  const r = await call('orders', { action: 'get', id: 7 });
  assert.deepEqual([last().method, last().path], ['GET', '/api/orders/7']);
  const t = text(r);
  assert.match(t, /Order #7 "Test order 7" - To review/);
  assert.ok(t.includes('http://localhost:8740/#/o/7'));
  assert.ok(t.includes(`http://localhost:8740/#/s/hub/${MANAGED}`));
  // 0.18.15: no brief by default, full=true brings it back
  assert.ok(!/Test brief/.test(t));
  assert.match(t, /brief and older events: full=true/);
  assert.match(text(await call('orders', { action: 'get', id: 7, full: true })), /Test brief/);
  assert.match(t, /## Report/);
  assert.match(t, /final report/);
  assert.match(t, /"lu":1234\.5/);
  assert.match(t, /"taskUrl": "https:\/\/tracker\.example\/tasks\/1"/);
  assert.match(t, /in_progress -> review/);
  const nf = await call('orders', { action: 'get', id: 404 });
  assert.equal(nf.isError, true);
  assert.match(text(nf), /\[NOT_FOUND\] \(HTTP 404\): no order #404/);
  const noid = await call('orders', { action: 'get' });
  assert.match(text(noid), /requires: id/);
});

test('orders create: POST /api/orders with fields (taskUrl); start=true', async () => {
  const args = { action: 'create', title: 'Review', brief: 'Do a review', machine: 'hub', cwd: '/home/dev/acme-app', role: 'builder', model: 'sonnet', effort: 'low', permissionMode: 'default', worktree: false, taskUrl: 'https://tracker.example/tasks/1', links: [{ label: 'PR', url: 'https://x' }], test: true };
  const r = await call('orders', args);
  assert.ok(!r.isError, text(r));
  const { action, ...body } = args;
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders', body]);
  assert.match(text(r), /Created order #10/);
  assert.match(text(r), /not started/);
  const s = await call('orders', { action: 'create', title: 'A', brief: 'B', machine: 'hub', cwd: '/x', start: true });
  assert.equal(last().body.start, true);
  assert.match(text(s), /started it/);
  const miss = await call('orders', { action: 'create', title: 'A' });
  assert.match(text(miss), /requires: brief, machine, cwd/);
});

test('order updates acknowledge identifiers without echoing large briefs or reports', async () => {
  const brief = 'Synthetic brief. '.repeat(2000), result = 'Synthetic report. '.repeat(2000);
  const c = { request: async () => ({ order: { id: 8, title: 'Example', status: 'review', sessionId: 'synthetic-session', updatedAt: '2026-01-01', brief, result } }) } as any;
  const r = await handleTool('orders', { action: 'update', id: 8, result }, c);
  const out = text(r);
  assert.match(out, /Updated order #8/);
  assert.match(out, /review/);
  assert.match(out, /synthetic-session/);
  assert.ok(!out.includes('Synthetic brief') && !out.includes('Synthetic report'));
  assert.ok(out.length < 500, 'bounded acknowledgement rather than a repeated report');
});

test('orders start, restart, update, move, cancel, close: methods, paths, bodies', async () => {
  await call('orders', { action: 'start', id: 8 });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/start', {}]);
  await call('orders', { action: 'restart', id: 8 });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/restart', {}]);
  await call('orders', { action: 'update', id: 8, title: 'New', result: 'outcome', links: [{ url: 'https://y' }], taskUrl: 'https://tracker.example/tasks/2' });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/update', { title: 'New', taskUrl: 'https://tracker.example/tasks/2', links: [{ url: 'https://y' }], result: 'outcome' }]);
  fake.reset();
  const u = await call('orders', { action: 'update', id: 8 });
  assert.equal(u.isError, true);
  assert.equal(fake.requests.length, 0);
  await call('orders', { action: 'move', id: 8, status: 'review', note: 'manual' });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/move', { status: 'review', note: 'manual' }]);
  const c = await call('orders', { action: 'cancel', id: 8, killSession: false, note: 'obsolete' });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/cancel', { killSession: false, note: 'obsolete' }]);
  assert.match(text(c), /Cancelled order #8 .* - Cancelled\./);
  const cl = await call('orders', { action: 'close', id: 8 });
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/orders/8/close', {}]);
  assert.match(text(cl), /Closed order #8 .* - Done\. Session ended\./);
});

test('orders: close description says it is the user\'s decision', () => {
  const d = TOOLS.find(t => t.name === 'orders')!.description;
  assert.match(d, /close - close as done: this is the user's decision/);
});

// ---------- roles ----------

test('roles list: GET /api/roles, compact roles, machine filter', async () => {
  const r = await call('roles', { action: 'list' });
  assert.deepEqual([last().method, last().path], ['GET', '/api/roles']);
  const t = text(r);
  assert.match(t, /hub: builder, support \(extends assistant\), loose \[error\]; laptop: error \(offline\)/);
  assert.match(t, /"hasRolePrompt":true/);
  assert.ok(!t.includes('reportMarker'));
  const m = text(await call('roles', { action: 'list', machine: 'hub' }));
  assert.ok(!m.includes('"laptop"'));
});

// ---------- usage ----------

test('usage week: summary instead of the full report (top 10 sessions, no byDay/suspects/markdown), LU fields', async () => {
  const r = await call('usage', { action: 'week' });
  assert.deepEqual([last().method, last().path, last().query], ['GET', '/api/usage', { days: '7' }]);
  const t = text(r);
  assert.ok(t.length < 6000, `summary has ${t.length} chars`);
  // definitions as in the panel: current limit week (statusline + estimate) before the rolling window
  assert.match(t, /^Current limit week \(since 2024-11-02T10:00:00\.000Z\): 10% per the Claude Code status line, LU estimate 10\.52%\. Rolling 7-day window \(also covers the previous limit week\): 54321 LU, 54\.32% of the weekly limit/);
  assert.match(t, /"currentWeek"/);
  assert.match(t, /"pctEstLu":10\.52/);
  assert.match(t, /"luPerPercent":1000/);
  assert.match(t, /calibration: synthetic weekly limit 2 Nov/);
  assert.ok(t.includes('sess-9') && !t.includes('sess-10'));
  assert.ok(!t.includes('byDay') && !t.includes('bigWrites') && !t.includes('zzzz'));
  assert.match(t, /"machine":"hub","sessions":30/);
  assert.match(t, /"name":"nightly-check","runs":5/);
  await call('usage', { action: 'week', days: 14 });
  assert.equal(last().query.days, '14');
  const bad = await call('usage', { action: 'week', days: 31 });
  assert.equal(bad.isError, true);
});

test('usage session and order', async () => {
  const s = await call('usage', { action: 'session', machine: 'hub', sessionId: MANAGED });
  assert.deepEqual([last().method, last().path], ['GET', `/api/machines/hub/sessions/${MANAGED}/usage`]);
  assert.match(text(s), /0\.8% of the week \(this session in the current limit week, 800 LU\); lifetime 2500 LU \(2\.5% of the weekly limit\)/);
  assert.match(text(s), /"subagentsLu": 100/);
  const o = await call('usage', { action: 'order', id: 7 });
  assert.deepEqual([last().method, last().path], ['GET', '/api/orders/7/usage']);
  assert.match(text(o), /Usage of order #7: 1235 LU lifetime, 1\.23% of the weekly limit/);
});

// ---------- limits ----------

test('result truncated to about 20k chars', async () => {
  const huge = { request: async () => ({ sessionId: MANAGED, name: 'x', managed: true, state: 'idle', blob: 'q'.repeat(50000) }) };
  const r = await handleTool('sessions', { action: 'get', machine: 'hub', sessionId: MANAGED }, huge);
  const t = text(r);
  assert.ok(t.length <= MAX_TEXT + 100);
  assert.match(t, /\[truncated: \d+ more chars\]/);
});

// ---------- routines ----------

test('routines list: only Longhall routines (external routines were removed in 0.15.4); the old external option is refused', async () => {
  const r = await call('routines', { action: 'list' });
  const t = text(r);
  assert.match(t, /Longhall routines: 1\. Weekly limit now: 9%/);
  assert.ok(!/external/i.test(t), 'no external routines in the result');
  assert.deepEqual(fake.requests.map(x => x.path), ['/api/routines']);
  noDashes(t);
  assert.ok(!('external' in TOOLS.find(x => x.name === 'routines')!.shape), 'no external option in the schema');
  fake.reset();
  const old = await call('routines', { action: 'list', external: false });
  assert.equal(old.isError, true, 'strict schema: an unknown key is a local error');
  assert.deepEqual(fake.requests.map(x => x.path), []);
});

test('routines get / run_now / enable / disable: paths, English results, missing id -> local error', async () => {
  const g = await call('routines', { action: 'get', id: 'test-list' });
  assert.match(text(g), /Routine test-list \(#3\): enabled, every minute/);
  assert.match(text(g), /"outcome":"review"/);
  const rn = await call('routines', { action: 'run_now', id: 3 });
  assert.equal(last().path, '/api/routines/3/run');
  assert.equal(last().method, 'POST');
  assert.match(text(rn), /skipped \(limit\) - weekly limit 90% >= threshold 85%/);
  const d = await call('routines', { action: 'disable', id: 3 });
  assert.equal(last().path, '/api/routines/3/disable');
  assert.match(text(d), /disabled/);
  const e = await call('routines', { action: 'enable', id: 3 });
  assert.match(text(e), /enabled, next run/);
  const bad = await call('routines', { action: 'run_now' });
  assert.equal(bad.isError, true);
  assert.match(text(bad), /requires: id/);
  const nf = await call('routines', { action: 'get', id: 99 });
  assert.equal(nf.isError, true);
  assert.match(text(nf), /NOT_FOUND/);
  // 0.16.26: create needs its fields (checked locally before any request)
  const n0 = fake.requests.length;
  const cr = await call('routines', { action: 'create', id: 1 });
  assert.equal(cr.isError, true);
  assert.match(text(cr), /requires: name, cron/);
  assert.equal(fake.requests.length, n0);
});

test('routines create / update / delete / preview (0.16.26): body shape, approval reported, confirm hints, schema limits', async () => {
  const def = { name: 'firms-daily', cron: '0 10-14 * * 1-5', machine: 'server-1', cwd: '/home/dev/acme', promptArmory: 'personal', promptContent: '/companies-round daily',
    model: 'opus', permissionMode: 'auto', allowedTools: ['Read', 'Bash(python3 tools/x.py:*)'], disallowedTools: ['Bash(git push:*)'], env: { EXAMPLEAPP_SCHEDULER_HOST: '0' },
    pre: 'bash tools/due.sh daily || exit 3', post: 'node tools/send.js', postAlways: true, stepTimeoutMin: 5, maxRuntimeMin: 40, maxAgeHours: 80 };
  const pv = await call('routines', { action: 'preview', ...def });
  assert.ok(!pv.isError, text(pv));
  assert.deepEqual([last().path, last().body.dryRun, last().body.session.prompt, last().body.promptContent], ['/api/routines', true, { armory: 'personal' }, '/companies-round daily']);
  assert.match(text(pv), /Preview \(nothing saved\) of create: routine firms-daily/);
  assert.match(text(pv), /runs wait for the user's approval in the panel \(pre step, allowed tools, environment\)/);
  const c = await call('routines', { action: 'create', ...def });
  assert.ok(!c.isError, text(c));
  const b = last().body;
  assert.equal(b.dryRun, undefined);
  assert.deepEqual(Object.keys(b.session).sort(), ['allowedTools', 'cwd', 'disallowedTools', 'env', 'machine', 'model', 'permissionMode', 'post', 'postAlways', 'pre', 'prompt', 'stepTimeoutMin']);
  assert.deepEqual([b.name, b.cron, b.maxRuntimeMin, b.maxAgeHours, b.session.env], ['firms-daily', '0 10-14 * * 1-5', 40, 80, { EXAMPLEAPP_SCHEDULER_HOST: '0' }]);
  const t = text(c);
  assert.match(t, /Routine firms-daily \(#12\) created: enabled/);
  assert.match(t, /Prompt written to personal:routines\/firms-daily.md \(commit abc1234\)/);
  assert.match(t, /AWAITING THE USER'S APPROVAL in the panel \(pre step, allowed tools, environment\)/);
  assert.match(t, /"pre": "bash tools\/due.sh daily \|\| exit 3"/, 'own steps visible');
  assert.doesNotMatch(t, /"0"/, 'no environment values');
  // the switch off: the server's 403 with the panel hint
  const off = await call('routines', { action: 'create', ...def, name: 'off-routine' });
  assert.equal(off.isError, true);
  assert.match(text(off), /Dispatcher: manage routines/);
  // schema: no skip-permissions, no dontAsk / bypassPermissions
  const schema = TOOLS.find(x => x.name === 'routines')!.schema;
  assert.equal(schema.safeParse({ action: 'create', ...def, skipPermissions: true }).success, false);
  assert.equal(schema.safeParse({ action: 'create', ...def, permissionMode: 'dontAsk' }).success, false);
  assert.equal(schema.safeParse({ action: 'create', ...def, permissionMode: 'bypassPermissions' }).success, false);
  // update: GET first (kind), then only the passed fields
  const u = await call('routines', { action: 'update', id: 'test-list', cron: '0 4 * * *' });
  assert.equal(u.isError, true);
  assert.match(text(u), /Refused \[NEEDS_CONFIRM\]: routine test-list was created by the user.*pass confirm=true ONLY after they explicitly agreed/s);
  assert.doesNotMatch(text(u), /not managed by Longhall/);
  const u2 = await call('routines', { action: 'update', id: 'test-list', cron: '0 4 * * *', title: 'New title', confirm: true });
  assert.ok(!u2.isError, text(u2));
  assert.deepEqual(last().body, { cron: '0 4 * * *', confirm: true, template: { title: 'New title' } });
  const bad = await call('routines', { action: 'update', id: 'test-list', pre: 'x' });
  assert.match(text(bad), /pre: only for session routines/);
  const kind = await call('routines', { action: 'update', id: 'test-list', kind: 'session' });
  assert.match(text(kind), /changing the kind is done by the user in the panel/);
  const sk = await call('routines', { action: 'update', id: 'support-round', model: 'sonnet', confirm: true });
  assert.equal(sk.isError, true);
  assert.match(text(sk), /skips permissions/);
  assert.deepEqual(last().body, { confirm: true, session: { model: 'sonnet' } });
  const pu = await call('routines', { action: 'preview', id: 3, cron: '0 5 * * *' });
  assert.match(text(pu), /Preview \(nothing saved\) of update.*needs confirm=true/s);
  // delete: confirm
  const d = await call('routines', { action: 'delete', id: 3 });
  assert.match(text(d), /needs the user's explicit agreement/);
  const d2 = await call('routines', { action: 'delete', id: 3, confirm: true });
  assert.match(text(d2), /Routine test-list \(#3\) deleted/);
  noDashes(TOOLS.find(x => x.name === 'routines')!.description);
});

test('routines get (0.15.0 session routine): read-only permissions, skip-permissions flagged, runs with session links, usage, summary', async () => {
  const g = await call('routines', { action: 'get', id: 'support-round' });
  const t = text(g);
  assert.match(t, /Routine support-round \(#7, session routine\): enabled, every 30 min/);
  assert.match(t, /SKIP PERMISSIONS/);
  assert.match(t, /#\/routines\/7/);
  assert.match(t, /"skipPermissions": true/);
  assert.match(t, /"prompt": "personal:routines\/support-round.md \(abcdef1\)"/);
  assert.match(t, /#\/s\/hub\/cccc-1/);
  assert.match(t, /"summary":"Answered 3 tickets."/);
  // 0.15.1: environment names and step presence only (never values or commands), step results per run
  assert.match(t, /"envKeys": \[\s*"EXAMPLEAPP_SCHEDULER_HOST"\s*\]/);
  assert.match(t, /"preStep": true/);
  assert.match(t, /"postStep": true/);
  assert.doesNotMatch(t, /\[hidden\]/);
  assert.match(t, /"steps":\{"pre":\{"exitCode":0,"timedOut":false,"signal":null,"error":null,"ms":20,"outputTail":"DUE\\n"\},"post":\{"exitCode":2/);
  assert.match(t, /brevo: 401 unauthorized/);
});

// ---------- armory ----------

test('armory inventory / differences / status / drift: read-only GETs, summaries, unavailable nodes reported', async () => {
  let r = await call('armory', { action: 'inventory' });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /redacted/);
  assert.match(text(r), /does not support the armory/);
  assert.match(text(r), /"globalSkills":\["alpha"\]/);
  r = await call('armory', { action: 'inventory', node: 'hub', section: 'skills', refresh: true });
  assert.equal(last().path, '/api/inventory');
  assert.deepEqual(last().query, { node: 'hub', refresh: '1' });
  assert.match(text(r), /claude\.ai/);
  r = await call('armory', { action: 'differences' });
  assert.match(text(r), /1 item\(s\) differ/);
  assert.ok(!text(r).includes('"same"'));
  r = await call('armory', { action: 'status' });
  assert.match(text(r), /me \(personal\)/);
  r = await call('armory', { action: 'drift', node: 'laptop' });
  assert.match(text(r), /laptop: claudeMd/);
  assert.equal(posts().length, 0, 'no writes');
});

test('armory mcp: read-only overview of canon servers, per node and tool, adoptable ones; adopting stays in the panel', async () => {
  const r = await call('armory', { action: 'mcp' });
  assert.match(text(r), /Canon MCP servers: tracker \(me; nodes: laptop\)/);
  assert.match(text(r), /done by the user in the panel/);
  assert.match(text(r), /drive \(codex\)/);
  assert.match(text(r), /take over\?/);
  assert.deepEqual([last().method, last().path], ['GET', '/api/armory/mcp']);
});

test('armory library (0.23.0): read-only sections, bindings, their source and the check; changes go through propose', async () => {
  const r = await call('armory', { action: 'library' });
  assert.ok(!r.isError);
  assert.match(text(r), /Library: me \(private: 1 skill\(s\), 1 role\(s\), 2 agent\(s\)\)/);
  assert.match(text(r), /Source of skills and roles: bindings\.json in me\./);
  assert.match(text(r), /2 binding\(s\); check ok/);
  assert.match(text(r), /action=propose/);
  // 0.23.0: the role skill lists
  assert.match(text(r), /Role skills: me\/ops: private\/notes loaded-once, repo:example\.com\/acme\/app\/app-guide in-project\./);
  // 0.24.0: library skills in project checkouts
  assert.match(text(r), /Project skills: notes -> example\.com\/acme\/app on laptop: linked\./);
  // 0.24.1: kept in repositories (mode repo)
  assert.match(text(r), /In repositories: release-notes -> example\.com\/acme\/app on laptop: branch ready \(longhall\/library-20261123-abc123\); agent reviewer -> example\.com\/acme\/app on laptop: not in repo \(prepare a branch or accept a change in the panel, Armory > Library\)\./);
  // 0.27.0: library agents in project checkouts
  assert.match(text(r), /Project agents: reviewer -> example\.com\/acme\/app on laptop: pending\./);
  assert.deepEqual(JSON.parse(text(r).slice(text(r).indexOf('\n\n') + 2)).projectPlaces, [{ binding: 'b_00000003', project: 'example.com/acme/app', name: 'notes', mode: 'link', node: 'laptop', state: 'linked', reason: null },
    { binding: 'b_00000004', project: 'example.com/acme/app', name: 'release-notes', mode: 'repo', node: 'laptop', state: 'branch ready', reason: 'branch longhall/library-20261123-abc123 is ready to merge (~/dev/app/.longhall-worktrees/library-20261123-abc123)', branch: { branch: 'longhall/library-20261123-abc123', worktree: '~/dev/app/.longhall-worktrees/library-20261123-abc123', commit: 'c1' }, base: 'origin/main' },
    { binding: 'b_00000006', kind: 'agent', project: 'example.com/acme/app', name: 'reviewer', mode: 'link', node: 'laptop', state: 'pending', reason: 'waiting for deploy' },
    { binding: 'b_00000007', kind: 'agent', project: 'example.com/acme/app', name: 'reviewer', mode: 'repo', node: 'laptop', state: 'not in repo', reason: 'no .library.json entry in origin/main yet: prepare a branch to put the skill into the repository', branch: null, base: 'origin/main' }]);
  assert.deepEqual(JSON.parse(text(r).slice(text(r).indexOf('\n\n') + 2)).sections[0].agents, [{ name: 'reviewer', description: 'Reviews code', bindings: ['b_00000005'] }, { name: 'broken', description: null, bindings: [], errors: ['agents/broken/AGENT.md needs a frontmatter block (--- name, description ---)'] }]);
  const role = JSON.parse(text(r).slice(text(r).indexOf('\n\n') + 2)).sections[0].roles[0];
  assert.deepEqual(role.skillRefs, [
    { ref: 'private/notes', name: 'notes', kind: 'library', section: 'me', exists: true, status: 'loaded-once', alreadyOn: ['laptop'], conflictOn: [] },
    { ref: 'repo:example.com/acme/app/app-guide', name: 'app-guide', kind: 'repo', project: 'example.com/acme/app', exists: null, status: 'in-project', alreadyOn: [], conflictOn: [] },
  ]);
  // 0.23.4: the built-in roles and their layers
  assert.match(text(r), /Built-in roles: builder, jarl \(layer in me\) \(differs between machines\)\./);
  assert.deepEqual(JSON.parse(text(r).slice(text(r).indexOf('\n\n') + 2)).builtinRoles, [{ name: 'builder', layer: false, same: true }, { name: 'jarl', layer: true, same: false }]);
  // 0.25.x: the changes waiting for deploy
  assert.match(text(r), /Waiting for deploy: 3 change\(s\) \(laptop 3, server offline\); 1 repository place\(s\) need a branch - the user deploys in the panel \(Armory > Library, Review and deploy\)\./);
  assert.deepEqual(JSON.parse(text(r).slice(text(r).indexOf('\n\n') + 2)).pending, { count: 3, hash: 'p1', nodes: [{ node: 'laptop', state: 'ok', count: 3 }, { node: 'server', state: 'offline', count: 0 }], branches: 1 });
  noDashes(text(r));
  assert.deepEqual([last().method, last().path], ['GET', '/api/armory/library/pending']);
  assert.equal(posts().length, 0, 'no writes');
});

test('armory layer_read / layer_write / preview / deploy: deploy needs confirm (refused locally), writes go to the armory API', async () => {
  let r = await call('armory', { action: 'layer_read', armory: 'me', path: 'rules/common.md' });
  assert.match(text(r), /# Common/);
  r = await call('armory', { action: 'layer_write', armory: 'me', path: 'rules/common.md' });
  assert.ok(r.isError && /requires: content/.test(text(r)));
  r = await call('armory', { action: 'layer_write', armory: 'me', path: 'rules/common.md', content: '# New\n' });
  assert.ok(!r.isError);
  assert.deepEqual([last().method, last().path, last().body], ['POST', '/api/armory/armories/me/file', { path: 'rules/common.md', content: '# New\n' }]);
  assert.match(text(r), /Nothing changed on the nodes/);
  r = await call('armory', { action: 'preview', node: 'hub' });
  assert.match(text(r), /NOT enrolled/);
  assert.match(text(r), /1 item\(s\) would change/);
  fake.reset();
  r = await call('armory', { action: 'deploy', nodes: ['laptop'] });
  assert.ok(r.isError && /NEEDS_CONFIRM/.test(text(r)));
  assert.equal(fake.requests.length, 0, 'nothing sent without confirm');
  r = await call('armory', { action: 'deploy', nodes: ['laptop', 'hub'], confirm: true });
  assert.deepEqual(last().body, { nodes: ['laptop', 'hub'], confirm: true });
  assert.match(text(r), /laptop 1 change\(s\); hub FAILED/);
});

// ---------- Codex (0.11.0) ----------

test('codex: create sends a codex recipe; never / danger-full-access allowed (0.16.1), unknown values not', async () => {
  const r = await call('sessions', { action: 'create', tool: 'codex', machine: 'hub', cwd: '/home/dev/acme-app', model: 'gpt-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'on-request', prompt: 'hi' });
  assert.equal(r.isError, undefined, text(r));
  const req = last();
  assert.equal(req.path, '/api/machines/hub/sessions');
  assert.deepEqual(req.body.recipe, { tool: 'codex', cwd: '/home/dev/acme-app', model: 'gpt-small', effort: 'low', sandbox: 'read-only', approvalPolicy: 'on-request' });
  assert.equal(req.body.prompt, 'hi');
  assert.match(text(r), /Codex thread/);
  const full = await call('sessions', { action: 'create', tool: 'codex', machine: 'hub', cwd: '/x', approvalPolicy: 'never', sandbox: 'danger-full-access' });
  assert.equal(full.isError, undefined, text(full));
  assert.deepEqual([last().body.recipe.approvalPolicy, last().body.recipe.sandbox], ['never', 'danger-full-access']);
  for (const bad of [{ approvalPolicy: 'sometimes' }, { sandbox: 'everything' }]) {
    const n = fake.requests.length;
    const x = await call('sessions', { action: 'create', tool: 'codex', machine: 'hub', cwd: '/x', ...bad });
    assert.equal(x.isError, true);
    assert.equal(fake.requests.length, n, 'nothing sent');
  }
});

test('codex role (0.18.6): create carries role in the recipe, set and restart carry it to a thread', async () => {
  let r = await call('sessions', { action: 'create', tool: 'codex', machine: 'hub', cwd: '/x', name: 'Jarl2', role: 'jarl' });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(last().body.recipe.role, 'jarl');
  r = await call('sessions', { action: 'set', machine: 'hub', sessionId: MANAGED, role: 'jarl' });
  assert.equal(r.isError, undefined, text(r));
  assert.deepEqual(last().body, { role: 'jarl' });
  r = await call('sessions', { action: 'restart', machine: 'hub', sessionId: MANAGED, role: 'jarl', confirm: true });
  assert.equal(r.isError, undefined, text(r));
  assert.deepEqual(last().body.changes, { role: 'jarl' });
});

test('antigravity: create sends an agy recipe; auto (0.16.13, the server checks the switch) and extra directories pass through; restart carries mode and addDirs', async () => {
  const r = await call('sessions', { action: 'create', tool: 'antigravity', machine: 'hub', cwd: '/home/dev/acme-app', model: 'gemini-3.8-flash-low', effort: 'low', agyMode: 'plan', prompt: 'hi' });
  assert.equal(r.isError, undefined, text(r));
  const req = last();
  assert.equal(req.path, '/api/machines/hub/sessions');
  assert.deepEqual(req.body.recipe, { tool: 'antigravity', name: 'Antigravity', mode: 'plan', cwd: '/home/dev/acme-app', model: 'gemini-3.8-flash-low', effort: 'low' });
  assert.match(text(r), /Antigravity session/);
  const x = await call('sessions', { action: 'create', tool: 'antigravity', machine: 'hub', cwd: '/x', agyMode: 'auto', addDirs: ['/home/dev/acme-worktrees'] });
  assert.equal(x.isError, undefined, text(x));
  assert.deepEqual([last().body.recipe.mode, last().body.recipe.addDirs], ['auto', ['/home/dev/acme-worktrees']]);
  const y = await call('sessions', { action: 'restart', machine: 'hub', sessionId: MANAGED, agyMode: 'auto', addDirs: ['/home/dev/acme-worktrees'], confirm: true });
  assert.equal(y.isError, undefined, text(y));
  assert.deepEqual(last().body.changes, { addDirs: ['/home/dev/acme-worktrees'], mode: 'auto' });
});

test('usage limits: every provider and limit from /api/limits/all, read-only (no probe)', async () => {
  const r = await call('usage', { action: 'limits' });
  assert.deepEqual([last().method, last().path, last().query], ['GET', '/api/limits/all', {}]);
  const t = text(r);
  assert.match(t, /anthropic: Current week \(Fable\) 5% \(resets 2024-11-09T10:00:00.000Z\); google: GEMINI 4 ARGON · Gemini 4 Argon Weekly Limit 0% STALE/);
  assert.match(t, /"error":"parse failed"/);
  noDashes(t);
});

test('codex: usage codex shows the separate weekly limit with its as-of time and top threads', async () => {
  const r = await call('usage', { action: 'codex' });
  assert.equal(r.isError, undefined, text(r));
  const t = text(r);
  assert.match(t, /93% used/);
  assert.match(t, /as of 2026-11-02T10:00:00.000Z/);
  assert.match(t, /never counted in Claude LU/);
  assert.match(t, /codex thread/);
  noDashes(t);
});

test('armory propose / proposals (0.16.0): POST /api/armory/proposals, list, one with diffs', async () => {
  const r = await call('armory', { action: 'propose', armory: 'me', title: 'T', reason: 'why', source: 'test-session (laptop)', files: [{ path: 'rules/common.md', content: 'x' }] });
  assert.match(text(r), /Proposal #7 is waiting for the user/);
  assert.equal(last().method, 'POST');
  assert.equal(last().path, '/api/armory/proposals');
  assert.deepEqual(last().body, { armory: 'me', title: 'T', reason: 'why', source: 'test-session (laptop)', files: [{ path: 'rules/common.md', content: 'x' }] });
  assert.match(text(await call('armory', { action: 'proposals' })), /#7 open - T/);
  assert.match(text(await call('armory', { action: 'proposals', proposal: 7 })), /accepted by web:x/);
  const miss = await call('armory', { action: 'propose', armory: 'me', files: [{ path: 'a', content: 'b' }] });
  assert.ok(miss.isError && /requires: title/.test(text(miss)));
});

test('0.16.7: the instructions and the schema say Codex full access needs the user\'s setting in the panel', () => {
  const ins = String(INSTRUCTIONS);
  assert.match(ins, /Full access \(sandbox danger-full-access or approvalPolicy never\) is available only after the user turns on "Codex threads with full access"/);
  assert.doesNotMatch(ins, /danger-full-access with never works like Codex Desktop/);
  const sessions = TOOLS.find(t => t.name === 'sessions')!;
  const shape: any = sessions.schema.shape;
  const desc = (k: string) => String(shape[k]?.description ?? '');
  assert.match(desc('sandbox'), /ONLY after the user turned on "Codex threads with full access"/);
  assert.match(desc('approvalPolicy'), /ONLY after the user turned on "Codex threads with full access"/);
});

test('0.16.9: no permission mode = the user\'s default mode for the dispatcher from the panel', () => {
  const all = TOOLS.map(t => t.description).join('\n') + String(INSTRUCTIONS);
  assert.match(all, /no mode = the user's default mode for the dispatcher, set in the panel/);
  assert.match(all, /no mode = the user's default mode for the dispatcher from the panel/);
  assert.doesNotMatch(all, /no mode = default \(manual\)/);
});

test('0.16.11: orders create with a failed start says the order exists (do not create it again); a retried start that attached the session says so', async () => {
  const failed = { request: async () => ({ order: { id: 54, title: 'Panel banner', status: 'new', machine: 'mac' }, started: false, startError: { code: 'OFFLINE', message: 'machine mac disconnected' }, note: 'x' }) };
  const r = await handleTool('orders', { action: 'create', title: 'Panel banner', brief: 'b', machine: 'mac', cwd: '/x', start: true }, failed);
  assert.match(text(r), /starting it failed \(OFFLINE: machine mac disconnected\)/);
  assert.match(text(r), /Do NOT create it again/);
  const reused = { request: async () => ({ order: { id: 54, title: 'Panel banner', status: 'in_progress', machine: 'mac' }, reused: true, session: { sessionId: 'd4e5b6ea-0000' } }) };
  assert.match(text(await handleTool('orders', { action: 'start', id: 54 }, reused)), /^Attached the already running session to order/);
});

test('roles list: armory roles with source, extends, chain, permission rules and errors (0.16.29)', async () => {
  const t = text(await call('roles', { action: 'list', machine: 'hub' }));
  assert.match(t, /support \(extends assistant\)/);
  assert.match(t, /loose \[error\]/);
  assert.match(t, /"source":"armory"/);
  assert.match(t, /"chain":\["armory:assistant","armory:support"\]/);
  assert.match(t, /"defaultPermissionMode":"auto"/);
  assert.match(t, /"allow":\["Bash\(python3 tools\/hd_api.py get:\*\)"\]/);
  assert.match(t, /"error":"role loose: permissionMode/);
});

test('routines create / update (0.22.0): limitRules and limitRetryHours pass through; schema limits', async () => {
  const rules = [{ limitId: 'anthropic:session', skipAtPct: 70, stopAtPct: 90 }, { limitId: 'anthropic:week:fable', stopAtPct: 95 }];
  const c = await call('routines', { action: 'create', name: 'limits-daily', cron: '0 6 * * *', machine: 'server-1', cwd: '/home/dev/acme', promptArmory: 'personal', limitRules: rules, limitRetryHours: 6 });
  assert.ok(!c.isError, text(c));
  assert.deepEqual([last().body.limitRules, last().body.limitRetryHours], [rules, 6]);
  const u = await call('routines', { action: 'update', id: 'support-round', limitRules: null, limitRetryHours: null, confirm: true });
  assert.deepEqual([last().body.limitRules, last().body.limitRetryHours], [null, null], text(u));
  const schema = TOOLS.find(x => x.name === 'routines')!.schema;
  const base = { action: 'update', id: 3 };
  assert.equal(schema.safeParse({ ...base, limitRules: rules }).success, true);
  assert.equal(schema.safeParse({ ...base, limitRules: Array.from({ length: 7 }, (_, i) => ({ limitId: `a:b${i}`, skipAtPct: 50 })) }).success, false, 'up to 6 rules');
  assert.equal(schema.safeParse({ ...base, limitRules: [{ limitId: 'a:b', skipAtPct: 0 }] }).success, false, 'above 0');
  assert.equal(schema.safeParse({ ...base, limitRules: [{ limitId: 'a:b', stopAtPct: 101 }] }).success, false, 'up to 100');
  assert.equal(schema.safeParse({ ...base, limitRetryHours: 0 }).success, false);
  assert.equal(schema.safeParse({ ...base, limitRetryHours: 169 }).success, false);
  assert.equal(schema.safeParse({ ...base, limitRetryHours: 1.5 }).success, false);
  const d = JSON.stringify((schema as any).shape?.limitRules?.description ?? '') + TOOLS.find(x => x.name === 'routines')!.description;
  noDashes(d);
});

test('sessions profiles / set_profile (0.24.5): list a machine\'s profiles and switch the active one', async () => {
  const { handleTool } = await import('../src/tools.mjs');
  const reqs: any[] = [];
  const answers: Record<string, any> = {
    'GET /api/machines/mac/profiles/brief': { machine: 'mac', active: 'default', profiles: [{ id: 'default', name: 'Alex', isDefault: true }, { id: 'second', name: 'Second', isDefault: false }] },
    'POST /api/machines/mac/profiles/active/set': { ok: true, machine: 'mac', active: 'second', was: 'default' },
  };
  const c: any = { async request(method: string, path: string, body?: any) { reqs.push({ method, path, body }); return answers[`${method} ${path}`]; } };
  const list = await handleTool('sessions', { action: 'profiles', machine: 'mac' }, c);
  assert.match(list.content[0].text, /mac: active profile default/);
  assert.match(list.content[0].text, /"second"/);
  const set = await handleTool('sessions', { action: 'set_profile', machine: 'mac', profile: 'second' }, c);
  assert.match(set.content[0].text, /active profile is now second \(was default\)/);
  assert.deepEqual(reqs[1].body, { id: 'second' });
  assert.equal((await handleTool('sessions', { action: 'set_profile', machine: 'mac' }, c)).isError, true);
  assert.equal((await handleTool('sessions', { action: 'set_profile', machine: 'mac', profile: 'Bad Id' }, c)).isError, true);
});

test('routines deliver (0.29.0): passed in the session body, null removes it, the schema checks the type; only for session routines', async () => {
  const deliver = { machine: 'node-2', sessionId: 'dddddddd-0000-0000-0000-000000000004', file: 'out/handoff/{date}-*/message.txt', kind: 'result' as const };
  const pv = await call('routines', { action: 'preview', name: 'acme-blog', cron: '0 5 * * *', machine: 'server-1', cwd: '/home/dev/acme', promptArmory: 'personal', post: 'bash tools/post.sh', deliver });
  assert.ok(!pv.isError, text(pv));
  assert.deepEqual(last().body.session.deliver, deliver);
  await call('routines', { action: 'update', id: 'support-round', deliver: null, confirm: true });
  assert.equal(last().body.session.deliver, null);
  const schema = TOOLS.find(x => x.name === 'routines')!.schema;
  assert.equal(schema.safeParse({ action: 'update', id: 1, deliver: { ...deliver, kind: 'urgent' } }).success, false);
  assert.equal(schema.safeParse({ action: 'update', id: 1, deliver: { machine: 'node-2' } }).success, false);
  const bad = await call('routines', { action: 'update', id: 'test-list', deliver });
  assert.match(text(bad), /deliver: only for session routines/);
});
