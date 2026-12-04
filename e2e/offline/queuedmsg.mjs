// Offline panel test of messages typed while Claude Code works (0.19.2): Claude Code keeps them in its own queue and
// writes them to the transcript only when it takes them, so the panel must keep showing them for that whole time, not
// for a fixed minute. No hub, no agent - the built panel (web/dist) with a made-up session and a fake clock.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/queuedmsg.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000000192';
const now = () => new Date().toISOString();
const session = { sessionId: SID, tool: 'claude', name: 'e2e-queue', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'working', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null };
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.18.28', features: [] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [session] }], permissions: [] };
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });
const HISTORY = [entry(1, 'assistant', [{ kind: 'text', text: 'Working on it.' }])];

const UPLOAD = '/Users/e2e/.local/state/longhall/uploads/2026-11-30T10-00-00-000Z-e2e00000-abc123.png';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGioAAAAASUVORK5CYII=';

async function open(browser, viewport) {
  const ctx = await browser.newContext({ viewport, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.clock.install();
  const sent = [];
  let peer = null;
  // an image upload is answered only after release(), so the test sees the message while it is still "sending…"
  let release; const uploaded = new Promise(r => { release = r; });
  await page.routeWebSocket(/\/api\/ws/, ws => { peer = ws; ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.28' });
    if (/\/send$/.test(url.pathname) && r.method() === 'POST') { sent.push(r.postDataJSON()); return json(200, { ok: true }); }
    if (/\/upload$/.test(url.pathname) && r.method() === 'POST') { await uploaded; return json(200, { ok: true, path: UPLOAD }); }
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (/\/history/.test(url.pathname)) return json(200, url.searchParams.get('afterLine') ? { entries: [], from: 0, total: 1, done: true } : { entries: HISTORY, from: 0, total: 1, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, session);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`);
  const push = e => peer.send(JSON.stringify({ type: 'transcript.entry', machine: M, sessionId: SID, entry: e }));
  const state = st => (session.state = st, peer.send(JSON.stringify({ type: 'session.state', machine: M, sessionId: SID, state: st })));
  return { page, ctx, sent, push, state, release };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}
const shown = page => page.locator('[data-testid="pending-msg"] .bubble').allInnerTexts();
async function say(page, text, count) {
  const box = page.locator('textarea[data-session-key]');
  await box.fill(text);
  await box.press('Enter');
  await page.waitForFunction(n => document.querySelectorAll('[data-testid="pending-msg"]').length === n, count, { timeout: 5000 });
  await page.getByText('sent', { exact: true }).nth(count - 1).waitFor({ timeout: 5000 });
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  await step(engine, 'queued messages stay during a long turn, leave one by one, and the rest goes after the turn', async () => {
    const { page, ctx, push, state } = await open(browser, { width: 1500, height: 900 });
    await page.locator('textarea[data-session-key]').waitFor({ timeout: 15000 });
    await say(page, 'first queued message', 1);
    await say(page, 'second queued message', 2);
    await page.clock.runFor(10 * 60e3);
    assert.deepEqual(await shown(page), ['first queued message', 'second queued message'], 'both still visible after 10 minutes of work');
    push({ ...entry(2, 'attachment', []), subtype: 'queued_command', text: 'first queued message' });
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="pending-msg"]').length === 1, null, { timeout: 5000 });
    assert.deepEqual(await shown(page), ['second queued message'], 'only the message Claude took leaves the waiting list');
    state('idle');
    await page.waitForFunction(() => !!document.querySelector('textarea[placeholder^="Message"]'), null, { timeout: 5000 });
    await page.clock.runFor(30e3);
    assert.equal((await shown(page)).length, 1, 'a moment after the turn it is still there');
    await page.clock.runFor(45e3);
    await page.getByTestId('pending-msg').waitFor({ state: 'detached', timeout: 5000 });
    await ctx.close();
  });
  await step(engine, 'a queued message with a pasted image shows its thumbnail while sending and waiting, never "[1 image]"', async () => {
    session.state = 'working';
    const { page, ctx, sent, push, release } = await open(browser, { width: 1500, height: 900 });
    const box = page.locator('textarea[data-session-key]');
    await box.waitFor({ timeout: 15000 });
    const text = 'look at this screenshot';
    await box.fill(text);
    await page.locator('.composer').evaluate((el, png) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    }, PNG);
    await page.getByAltText('Attached image').waitFor({ timeout: 5000 });
    await box.press('Enter');
    const pending = page.getByTestId('pending-msg');
    const thumbs = async status => {
      await pending.getByText(status, { exact: true }).waitFor({ timeout: 5000 });
      assert.deepEqual(await shown(page), [text], `only the typed text in the bubble (${status})`);
      assert.equal(await pending.locator('.bubble img.img-thumb').count(), 1, `one thumbnail (${status})`);
      await page.waitForFunction(() => { const img = document.querySelector('[data-testid="pending-msg"] .bubble img.img-thumb'); return !!img && img.complete && img.naturalWidth > 0; }, null, { timeout: 5000 }); // the image itself, not a broken link
    };
    await thumbs('sending…');
    release();
    await thumbs('sent');
    assert.equal(sent.at(-1)?.text, `${text}\n\n${UPLOAD}`, 'Claude gets the uploaded path');
    await page.clock.runFor(10 * 60e3);
    await thumbs('sent');
    push({ ...entry(3, 'attachment', []), subtype: 'queued_command', text: `${text}\n\n${UPLOAD}` });
    await pending.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await page.locator('.bubble.queued').filter({ hasText: text }).count(), 1, 'the message Claude took is in the conversation once');
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
