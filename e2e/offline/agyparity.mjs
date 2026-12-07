// Offline panel test of Antigravity parity in the panel and of closing a session (0.18.29): no hub, no agent - the built
// panel (web/dist) with made-up sessions. Closing the open session of any tool goes to the active Jarl (the board when
// Jarl itself is closed, nowhere when another session is closed from the list); an Antigravity session takes a role in
// its settings (restart with the role) and in the new session dialog. Chromium and WebKit.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/agyparity.mjs
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const DIST = process.env.LONGHALL_OFFLINE_DIST || join(here, '..', '..', 'web', 'dist');
if (!existsSync(join(DIST, 'index.html'))) { console.error('build the panel first: cd web && npm run build'); process.exit(2); }
const pw = await import(process.env.LONGHALL_PW || 'playwright');
const { chromium, webkit } = pw.default || pw;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  let f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const M = 'testbox';
const id = n => `e2e00000-0000-4000-8000-00000000022${n}`;
const JARL = id(1), CLAUDE = id(2), CODEX = id(3), AGY = id(4);
const now = () => new Date().toISOString();
const sess = (sessionId, name, tool, patch = {}) => ({ sessionId, tool, name, cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: tool === 'codex' ? null : { session: `longhall-${name}`, window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'm', configuredModel: 'm', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: { tool, cwd: '/tmp/e2e', name }, role: null, ...patch });
const ROLES = [{ name: 'builder', displayName: 'Builder', hasRolePrompt: true, hasAgent: true, skills: [], hasHooks: true, worktree: true, reportMarker: '', defaultPermissionMode: null },
  { name: 'jarl', displayName: 'Jarl', hasRolePrompt: true, hasAgent: true, skills: [], hasHooks: false, worktree: false, reportMarker: '', defaultPermissionMode: null }];
const FEATURES = ['agy-steer', 'agy-role', 'agy-runtime', 'agy-clear', 'agy-sessions', 'codex-control', 'codex-role', 'codex', 'antigravity', 'tools', 'worker-mcp'];

async function open(browser, start, withJarl = true, agyPatch = {}, patches = {}) {
  const sessions = [sess(CLAUDE, 'work-claude', 'claude', patches[CLAUDE] || {}), sess(CODEX, 'work-codex', 'codex', patches[CODEX] || {}), sess(AGY, 'work-gemini', 'antigravity', { ...agyPatch, ...(patches[AGY] || {}) })];
  if (withJarl) sessions.unshift(sess(JARL, 'jarl', 'claude', { role: 'jarl', recipe: { tool: 'claude', cwd: '/tmp/e2e', name: 'jarl', role: 'jarl' } }));
  const machine = { name: M, status: 'online', since: Date.now(), lastError: null, stale: false, sessionsAt: Date.now(),
    info: { version: '0.18.29', agentVersion: '0.18.29', protocol: 6, features: FEATURES, tools: { claude: { installed: true }, codex: { enabled: true, installed: true }, antigravity: { installed: true, cli: { enabled: true, installed: true } } } },
    dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions }], permissions: [] };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const caught = [];
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.29' });
    if (url.pathname === '/api/settings/coordinator') return json(200, { selection: withJarl ? { machine: M, sessionId: JARL, name: 'jarl', revision: 1, changedAt: now(), changedBy: 'e2e' } : null, canChoose: true });
    if (r.method() !== 'GET' && url.pathname.endsWith('/agy-decision')) { caught.push({ path: url.pathname, body }); return json(409, { error: { code: 'STATE', message: 'the permission dialog changed, closed or was already answered - refresh it' } }); }
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ path: url.pathname, body }); return json(200, { ok: true, started: true, sessionId: AGY, steered: true }); }
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: ROLES, roleMode: 'append' });
    if (/\/antigravity\/models$/.test(url.pathname)) return json(200, { installed: true, models: [{ id: 'gemini-4-hydrogen-high', displayName: 'Gemini 4 Hydrogen (High)' }], error: null });
    if (/\/history/.test(url.pathname)) return json(200, { entries: [], from: 0, total: 0, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    const m = /\/sessions\/([^/]+)$/.exec(url.pathname);
    if (m) return json(200, sessions.find(s => s.sessionId === decodeURIComponent(m[1])) || sessions[0]);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${start}`);
  return { page, ctx, caught };
}
const at = s => `#/s/${M}/${s}`;
const confirm = page => page.locator('.modal-foot .btn').last().click();
const waitHash = (page, h) => page.waitForFunction(x => location.hash === x, h, { timeout: 6000 });
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  for (const [tool, sid] of [['Claude', CLAUDE], ['Codex', CODEX], ['Antigravity', AGY]]) {
    await step(engine, `${tool}: closing the open session goes to the active Jarl`, async () => {
      const { page, ctx, caught } = await open(browser, at(sid));
      await page.getByTestId('kill').click({ timeout: 15000 });
      await confirm(page);
      await waitHash(page, at(JARL));
      assert.ok(caught.some(c => c.path.endsWith(`/sessions/${sid}/kill`)), 'the session was closed');
      await ctx.close();
    });
  }
  await step(engine, 'Antigravity: a background task after the turn is background work, not a running turn (0.23.41)', async () => {
    const { page, ctx, caught } = await open(browser, at(AGY), true, { background: [{ kind: 'task', name: 'task', label: 'npx gatsby develop', elapsed: null, elapsedSec: null, tokens: null }] });
    await page.getByTestId('background-row').getByText('Running in the background: 1 task').waitFor({ timeout: 15000 });
    assert.equal(await page.getByText('Antigravity is working').count(), 0);
    const box = page.locator('textarea[data-session-key]');
    await box.fill('next step'); await box.press('Enter');
    await page.waitForTimeout(500);
    assert.equal(caught.find(c => c.path.endsWith('/send'))?.body.text, 'next step');
    assert.equal(await box.inputValue(), '');
    await ctx.close();
  });
  await step(engine, 'closing Jarl itself, or with no Jarl, goes to the board', async () => {
    const a = await open(browser, at(JARL));
    await a.page.getByTestId('kill').click({ timeout: 15000 });
    await confirm(a.page);
    await waitHash(a.page, '#/board');
    await a.ctx.close();
    const b = await open(browser, at(CLAUDE), false);
    await b.page.getByTestId('kill').click({ timeout: 15000 });
    await confirm(b.page);
    await waitHash(b.page, '#/board');
    await b.ctx.close();
  });
  await step(engine, 'Antigravity session: a role in its settings is a restart with that role', async () => {
    const { page, ctx, caught } = await open(browser, at(AGY));
    const sec = page.getByTestId('role-settings');
    await sec.waitFor({ timeout: 15000 });
    if (!(await page.getByTestId('session-role-choice').isVisible())) await sec.locator('button').first().click();
    await page.getByTestId('session-role-choice').selectOption('builder');
    await page.getByTestId('session-role-apply').click();
    await confirm(page);
    await page.waitForTimeout(400);
    const c = caught.find(x => x.path.endsWith(`/sessions/${AGY}/restart`));
    assert.deepEqual(c?.body?.changes, { role: 'builder' });
    await ctx.close();
  });
  await step(engine, 'a message to a working Antigravity session joins the turn and stands in the conversation', async () => {
    const { page, ctx, caught } = await open(browser, at(AGY), true, { state: 'working' });
    const box = page.locator('.composer textarea').first();
    await box.waitFor({ timeout: 15000 });
    await page.getByText('joins the turn after the current step').waitFor({ timeout: 5000 });
    await box.fill('where are we');
    await page.keyboard.press('Enter');
    const row = page.getByTestId('pending-msg');
    await row.waitFor({ timeout: 5000 });
    assert.match(await row.innerText(), /where are we/);
    await page.getByText('added to the running turn').waitFor({ timeout: 5000 });
    const c = caught.find(x => x.path.endsWith(`/sessions/${AGY}/send`));
    assert.equal(c?.body?.force, true);
    assert.equal(c?.body?.queue, undefined);
    await ctx.close();
  });
  for (const [tool, sid, kind, message] of [['Antigravity', AGY, 'credits', 'Your AI credits balance is too low to continue.'], ['Claude', CLAUDE, 'limit', "You've hit your weekly limit"], ['Codex', CODEX, 'limit', "You've hit your usage limit."]]) {
    await step(engine, `${tool}: a session stopped on its limit shows it in the conversation and on the list`, async () => {
      const stop = { kind, message, at: now(), provider: 'google', resetsAt: '2030-11-21T21:40:00.000Z' };
      const { page, ctx } = await open(browser, at(sid), true, {}, { [sid]: { limitStop: stop } });
      const b = page.getByTestId('limit-stop');
      await b.waitFor({ timeout: 15000 });
      assert.ok((await b.innerText()).includes(message));
      assert.match(await b.innerText(), kind === 'credits' ? /Out of credits/ : /Usage limit reached/);
      assert.match(await page.getByTestId('limit-stop-reset').innerText(), /resets .*21 Nov/);
      assert.equal(await page.getByTestId('sess-limit').count() > 0, true);
      await ctx.close();
    });
  }
  await step(engine, 'a stopped session says it resumes by itself, and the switch turns that off', async () => {
    const stop = { kind: 'credits', message: 'Your AI credits balance is too low to continue.', at: now(), provider: 'google', resetsAt: '2030-11-21T21:40:00.000Z', autoResume: true };
    const { page, ctx, caught } = await open(browser, at(AGY), true, {}, { [AGY]: { limitStop: stop } });
    await page.getByTestId('limit-resume-on').waitFor({ timeout: 15000 });
    assert.match(await page.getByTestId('limit-resume-on').innerText(), /resumes this session automatically after the reset/);
    await page.getByTestId('limit-resume-off-btn').click();
    await page.waitForTimeout(300);
    assert.deepEqual(caught.find(x => x.path.endsWith(`/sessions/${AGY}/limit-resume`))?.body, { enabled: false });
    await ctx.close();
  });
  // 0.23.29: a decision card whose dialog is gone (a restart, or agy moved on) disappears instead of staying with dead buttons
  await step(engine, 'Antigravity: a refused decision removes the stale card; a pending restart is named on it', async () => {
    const dialog = { kind: 'permission', id: 'agy-d1', baseId: 'agy-d1', question: 'Run this command?', text: 'Requesting permission for:\n   ls -la', footer: '↑/↓ Navigate · enter Confirm', rows: [], keys: [],
      options: [{ key: '1', label: 'Yes, run command', selected: true, needsText: true }, { key: '4', label: 'No, cancel', selected: false, needsText: true }] };
    const agy = { conversationId: null, mode: null, title: null, restartPending: { changes: { mode: 'auto' }, since: now() }, permissionChoices: [{ decision: 'yes', key: '1', label: 'Yes, run command' }, { decision: 'no', key: '4', label: 'No, cancel' }] };
    const { page, ctx, caught } = await open(browser, at(AGY), true, { state: 'permission', dialog, agy });
    const card = page.getByTestId('tui-dialog');
    await card.waitFor({ timeout: 15000 });
    assert.match(await page.getByTestId('agy-dialog-note').innerText(), /restart waits for the end of this turn/);
    await page.getByTestId('agy-allow-once').click();
    await card.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(caught.filter(x => x.path.endsWith(`/sessions/${AGY}/agy-decision`)).length, 1);
    await page.getByText('no longer on the screen').waitFor({ timeout: 5000 });
    await ctx.close();
  });
  await step(engine, 'Antigravity: a model agy did not take is marked on the model chip', async () => {
    const { page, ctx } = await open(browser, at(AGY), true, { configuredModel: 'gemini-3.8-flash-low', model: 'Gemini 4 Neon', agy: { conversationId: null, mode: null, title: null, modelMismatch: { configured: 'gemini-3.8-flash-low', running: 'Gemini 4 Neon · high' } } });
    const chip = page.getByTestId('chip-model').first();
    await chip.waitFor({ timeout: 15000 });
    assert.match(await chip.getAttribute('class'), /failed/);
    assert.match(await chip.getAttribute('title'), /agy runs Gemini 4 Neon · high, not gemini-3.8-flash-low/);
    await ctx.close();
  });
  await step(engine, 'new Antigravity session: the role goes with the recipe', async () => {
    const { page, ctx, caught } = await open(browser, at(CLAUDE));
    await page.getByTestId('new-session-dir').first().click({ timeout: 15000, force: true });
    await page.getByTestId('ns-tool').selectOption('antigravity');
    await page.getByTestId('ns-agy-role').selectOption('builder');
    assert.equal(await page.getByTestId('ns-agy-effort').isDisabled(), true, 'the model id carries the effort');
    await page.getByTestId('create-session').click();
    await page.waitForTimeout(400);
    const c = caught.find(x => /\/machines\/[^/]+\/sessions$/.test(x.path));
    assert.equal(c?.body?.recipe?.tool, 'antigravity');
    assert.equal(c?.body?.recipe?.role, 'builder');
    // 0.23.29: gemini-4-hydrogen-high sets its effort itself - no separate effort goes with it
    assert.equal(c?.body?.recipe?.model, 'gemini-4-hydrogen-high');
    assert.equal(c?.body?.recipe?.effort, undefined);
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
