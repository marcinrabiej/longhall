// Offline panel test of the composer text around a send (0.23.40): a sent message never comes back into the box, also when
// the user goes to another session in the same moment; a refused one always does, also when its view was closed or
// opened again meanwhile. Claude Code, Codex and Antigravity; Chromium and WebKit. No hub, no agent.
// 0.29.9: attached images leave the box with the text and come back with it after a refused send.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/composerdraft.mjs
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
const FEATURES = ['codex-images', 'agy-steer', 'agy-role', 'agy-runtime', 'agy-clear', 'agy-sessions', 'codex-control', 'codex-role', 'codex', 'antigravity', 'tools', 'worker-mcp'];

const SEND = { fail: false };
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
    if (/\/upload$/.test(url.pathname)) { caught.push({ path: url.pathname, body: { mediaType: body?.mediaType, bytes: body?.data?.length } }); return json(200, { ok: true, path: `/tmp/e2e/uploads/${caught.length}.png`, bytes: 1 }); }
    if (/\/send$/.test(url.pathname)) { caught.push({ path: url.pathname, body }); await new Promise(x => setTimeout(x, 1200)); return SEND.fail ? json(409, { error: { code: 'INPUT', message: 'refused in the test' } }) : json(200, { ok: true, sessionId: AGY, turnId: 't', draft: null, steered: false }); }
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
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

const TEXT = ('A dictated message without new lines. '.repeat(90)).slice(0, 2951);
const go = (page, s) => page.evaluate(h => { location.hash = h; }, at(s));
const box = page => page.locator('textarea[data-session-key]');
const value = async page => { await box(page).waitFor(); await page.waitForTimeout(500); return box(page).inputValue(); };
/** Types, then clicks Send and goes to another session `gap` ms later (0 = in the same task). */
async function sendAndLeave(page, text, gap, to) {
  await box(page).waitFor(); await box(page).fill(text); await page.waitForTimeout(600);
  await page.evaluate(([h, gap]) => { document.querySelector('[data-testid=send-btn], .send-btn').click(); const leave = () => { location.hash = h; }; if (gap) setTimeout(leave, gap); else leave(); }, [at(to), gap]);
}

// a 1x1 PNG dropped on the input box
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const dropImage = page => page.evaluate(b64 => {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
  document.querySelector('.composer').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
}, PNG);
const attached = page => page.locator('[data-testid=attachments] .att').count();

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  for (const [tool, sid, state] of [['Claude', CLAUDE, 'idle'], ['Codex', CODEX, 'idle'], ['Antigravity', AGY, 'working']]) {
    const other = sid === CLAUDE ? AGY : CLAUDE;
    await step(engine, `${tool}: a sent message does not come back`, async () => {
      SEND.fail = false;
      for (const gap of [0, 1, 50, 400]) {
        const { page, ctx, caught } = await open(browser, at(sid), true, {}, { [sid]: { state } });
        await sendAndLeave(page, TEXT, gap, other);
        await page.waitForTimeout(1800);
        assert.equal(await value(page), '', 'nothing in the other session');
        await go(page, sid); assert.equal(await value(page), '', `empty after coming back (gap ${gap})`);
        await page.reload(); assert.equal(await value(page), '', `empty after a reload (gap ${gap})`);
        assert.equal(caught.filter(c => c.path.endsWith('/send')).length, 1);
        await ctx.close();
      }
    });
    await step(engine, `${tool}: a refused message comes back: staying, after leaving, leaving and back`, async () => {
      SEND.fail = true;
      const stay = await open(browser, at(sid), true, {}, { [sid]: { state } });
      await box(stay.page).waitFor(); await box(stay.page).fill(TEXT); await stay.page.waitForTimeout(600); await box(stay.page).press('Enter');
      await stay.page.waitForTimeout(400); await box(stay.page).fill('typed meanwhile');
      await stay.page.waitForTimeout(1500);
      assert.equal(await value(stay.page), `${TEXT}\n\ntyped meanwhile`, 'before what was typed meanwhile');
      await stay.ctx.close();
      for (const back of [2000, 300]) {
        const { page, ctx } = await open(browser, at(sid), true, {}, { [sid]: { state } });
        await sendAndLeave(page, TEXT, 100, other);
        await page.waitForTimeout(back);
        if (back === 2000) assert.equal(await value(page), '', 'nothing in the other session');
        await go(page, sid); await page.waitForTimeout(1800);
        assert.equal(await value(page), TEXT, `back in the box (returned after ${back} ms)`);
        await page.reload(); assert.equal(await value(page), TEXT, 'and after a reload');
        await ctx.close();
      }
    });
  }
  for (const [tool, sid, state] of [['Claude', CLAUDE, 'idle'], ['Claude during a turn', CLAUDE, 'working'], ['Codex', CODEX, 'idle'], ['Antigravity', AGY, 'working']]) {
    await step(engine, `${tool}: an attached image leaves the box with the text and is gone after the send`, async () => {
      SEND.fail = false;
      const { page, ctx, caught } = await open(browser, at(sid), true, {}, { [sid]: { state } });
      await box(page).waitFor(); await page.waitForTimeout(300);
      await dropImage(page);
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=attachments] .att').length === 1);
      await box(page).fill('look at this'); await box(page).press('Enter');
      // the send answers after 1.2 s: the box is empty long before that
      await page.waitForTimeout(400);
      assert.equal(await box(page).inputValue(), '', 'text gone at once');
      assert.equal(await attached(page), 0, 'image gone from the box at once');
      assert.equal(caught.filter(c => c.path.endsWith('/send')).length, 1, 'the send is still on its way');
      await page.waitForTimeout(1600);
      assert.equal(await attached(page), 0, 'and after the acknowledgement');
      assert.equal(caught.filter(c => c.path.endsWith('/upload')).length, 1);
      await page.reload(); await box(page).waitFor(); await page.waitForTimeout(600);
      assert.equal(await attached(page), 0, 'nothing comes back after a reload');
      await ctx.close();
    });
    await step(engine, `${tool}: a refused send puts the image back with the text`, async () => {
      SEND.fail = true;
      const { page, ctx } = await open(browser, at(sid), true, {}, { [sid]: { state } });
      await box(page).waitFor(); await page.waitForTimeout(300);
      await dropImage(page);
      await page.waitForFunction(() => document.querySelectorAll('[data-testid=attachments] .att').length === 1);
      await box(page).fill('look at this'); await box(page).press('Enter');
      await page.waitForTimeout(400);
      assert.equal(await attached(page), 0, 'gone while the send runs');
      await page.waitForTimeout(1600);
      assert.equal(await box(page).inputValue(), 'look at this', 'text back');
      assert.equal(await attached(page), 1, 'image back');
      await ctx.close();
    });
  }
  await step(engine, 'a draft that was not sent stays when the view closes', async () => {
    const { page, ctx } = await open(browser, at(CLAUDE));
    await box(page).waitFor(); await page.waitForTimeout(300); await box(page).fill('not sent yet');
    await go(page, AGY); assert.equal(await value(page), '');
    for (let i = 0; i < 6; i++) { await page.evaluate(h => { location.hash = h; }, at(i % 2 ? AGY : CLAUDE)); }
    await go(page, CLAUDE); assert.equal(await value(page), 'not sent yet');
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
