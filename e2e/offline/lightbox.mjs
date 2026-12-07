// Offline panel test of the image preview (0.18.25): no hub, no agent - the built panel (web/dist) with a made-up
// session whose history has a pasted image. A click opens the preview over the conversation (no new tab, no navigation);
// Escape, the X and a click beside the image close it. Chromium and WebKit.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/lightbox.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000000225';
const now = () => new Date().toISOString();
// a 64x48 PNG (solid colour), served for every /image request
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAZElEQVR4nO3PUQkAIBTAwBfMYEY0liH8OITBAtzm7PV1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY8dgEYG9EAPThRiAAAAABJRU5ErkJggg==', 'base64');
const session = { sessionId: SID, tool: 'claude', name: 'e2e-lightbox', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null };
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.18.25', features: [] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [session] }], permissions: [] };
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });
const HISTORY = [
  entry(1, 'user', [{ kind: 'text', text: 'Here is the screenshot' }, { kind: 'image', mediaType: 'image/png', n: 0 }]),
  entry(2, 'assistant', [{ kind: 'text', text: 'Thanks, I see it.' }]),
];

async function open(browser, userAgent) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB', colorScheme: 'light', ...(userAgent ? { userAgent } : {}) });
  const page = await ctx.newPage();
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const url = new URL(route.request().url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.25' });
    if (/\/image$/.test(url.pathname)) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    if (/\/history/.test(url.pathname)) return json(200, { entries: HISTORY, from: 0, total: HISTORY.length, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, session);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`);
  return { page, ctx };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  await step(engine, 'a click opens the preview in the panel; Escape, the X and a click beside the image close it', async () => {
    const { page, ctx } = await open(browser);
    const thumb = page.locator('.img-thumb').first();
    await thumb.waitFor({ timeout: 15000 });
    const url = page.url();
    const box = page.getByTestId('lightbox');
    let popups = 0; ctx.on('page', () => popups++);
    // 1. Escape
    await thumb.click();
    await box.waitFor({ timeout: 5000 });
    assert.equal(page.url(), url, 'no navigation');
    await box.locator('img').waitFor({ state: 'visible', timeout: 5000 }); // it has no size until the image has loaded
    await page.keyboard.press('Escape');
    await box.waitFor({ state: 'detached', timeout: 3000 });
    // 2. the X
    await thumb.click();
    await page.getByTestId('lightbox-close').click();
    await box.waitFor({ state: 'detached', timeout: 3000 });
    // 3. a click beside the image
    await thumb.click();
    await box.waitFor({ timeout: 5000 });
    await page.mouse.click(30, 820);
    await box.waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(page.url(), url, 'still on the session');
    assert.equal(popups, 0, 'no new tab');
    if (process.env.LONGHALL_OFFLINE_SHOTS) { await thumb.click(); await box.waitFor(); await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${engine}-lightbox.png`) }); }
    await ctx.close();
  });
  if (engine === 'webkit') await step(engine, 'Longhall.app: Cmd-click opens the preview too, and there is no new-tab button (the app would load it in its only window)', async () => {
    const { page, ctx } = await open(browser, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) LonghallMac/0.18.25');
    const thumb = page.locator('.img-thumb').first();
    await thumb.waitFor({ timeout: 15000 });
    const url = page.url();
    await thumb.click({ modifiers: ['Meta'] });
    await page.getByTestId('lightbox').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('.lightbox a.lightbox-btn').count(), 0, 'no new-tab button in the app');
    await page.keyboard.press('Escape');
    await page.getByTestId('lightbox').waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(page.url(), url);
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
