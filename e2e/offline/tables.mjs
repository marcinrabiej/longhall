// Offline panel test of tables in the conversation (0.23.38): a column of short labels next to a long text must not be
// squeezed until its words break in the middle; long paths in code still wrap, and the table never widens the page.
// No hub, no agent - the built panel (web/dist) with a made-up session.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/tables.mjs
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
const session = { sessionId: SID, tool: 'claude', name: 'e2e-tables', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null };
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.18.28', features: [] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [session] }], permissions: [] };
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });
const LONG = 'Sanity and the production build were not run; resuming after a new key is covered by unit tests only; two mirrors answer 403 and are practically not detected; one mirror is detected only at the next login; `api/v1` is not paused; after the release check the log `[CACHE_KEY]` after 24 hours';
const PATH = '/Users/e2e/dev/project/some/very/long/directory/name/that/never/ends/and/goes/on/and/on/and/on/reports/2026-12-01/handover-of-the-change.md';
const TEXT = [
  'Report.', '---', '# ✅ DONE',
  '| Wydanie | 2026-12-02-release |\n|---|---|\n| **Przekazane** | delivered |\n| **Stan w wydaniu** | waiting |\n| **Luki** | ' + LONG + ' |\n| **Od Ciebie** | nothing |',
  '| File | Note |\n|---|---|\n| `' + PATH + '` | ' + LONG + ' |',
].join('\n\n');
const HISTORY = [entry(1, 'assistant', [{ kind: 'text', text: TEXT }])];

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

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  for (const width of [1500, 390]) await step(engine, `words in label cells stay whole, long paths wrap (${width} px)`, async () => {
    const { page, ctx } = await open(browser, { width, height: 900 });
    await page.locator('.msg-assistant .md table').nth(1).waitFor({ timeout: 15000 });
    if (process.env.LONGHALL_OFFLINE_SHOTS) await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `tables-${engine}-${width}.png`) });
    const r = await page.evaluate(() => {
      const [labels, files] = document.querySelectorAll('.msg-assistant .md table');
      // a word is whole when its characters sit on one line
      const broken = [];
      for (const cell of labels.querySelectorAll('tr > :first-child')) {
        const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let n; (n = walk.nextNode());) for (const m of n.data.matchAll(/\S+/g)) {
          const range = document.createRange(); range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
          if (new Set([...range.getClientRects()].map(x => Math.round(x.top))).size > 1) broken.push(m[0]);
        }
      }
      const code = files.querySelector('code').getBoundingClientRect();
      const note = files.querySelector('tbody td:last-child').getBoundingClientRect();
      return { broken, label: labels.querySelector('td').getBoundingClientRect().width, codeCell: files.querySelector('tbody td').getBoundingClientRect().width, note: note.width, box: files.clientWidth, scroll: files.scrollWidth, labelsScroll: labels.scrollWidth - labels.clientWidth, page: document.documentElement.scrollWidth - innerWidth, codeW: code.width };
    });
    console.log('   ', JSON.stringify(r));
    assert.deepEqual(r.broken, [], 'no label word is broken');
    assert.ok(r.labelsScroll <= 1, 'the label table needs no horizontal scroll');
    assert.ok(r.scroll - r.box <= 1, 'a long path wraps instead of scrolling the table');
    assert.ok(r.codeCell >= 80, `a column of code keeps a readable width (${r.codeCell})`);
    assert.ok(r.page <= 0, 'the page itself does not scroll sideways');
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
