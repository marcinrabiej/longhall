// Offline panel test of a conversation that must not stand still (0.23.37). The live stream of a session can be lost
// without the WebSocket closing for good: the Mac's display slept and the panel reconnected, the request for the missed
// entries failed or never came back, the hub's subscription was gone, or the browser dropped a scheduled frame. Nothing
// else on the page stops then, so the conversation has to notice by itself and catch up.
// No hub, no agent - the built panel (web/dist) with a made-up session.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/livefollow.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000002337';
const T0 = Date.now() - 60e3;
const at = line => new Date(T0 + line * 1000).toISOString();
const entry = (line, text) => ({ line, uuid: `u${line}`, parentUuid: null, type: 'assistant', rawType: 'assistant', timestamp: at(line), isSidechain: false, blocks: [{ kind: 'text', text }] });

async function open(browser, init) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  if (init) await page.addInitScript(init);
  const s = { file: [entry(1, 'Entry number 1.')], peers: [], subscribes: [], catchUps: 0, onCatchUp: null };
  const node = () => ({ sessionId: SID, tool: 'claude', name: 'e2e-live', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
    tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'working', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
    lastActivity: s.file.at(-1).timestamp, eventAt: at(1), pending: 0, dialog: null, draft: null, recipe: null });
  const machine = () => ({ name: M, status: 'online', since: T0, lastError: null, info: { version: '0.23.37', features: [] }, stale: false, sessionsAt: Date.now(),
    dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [node()] }], permissions: [] });
  await page.routeWebSocket(/\/api\/ws/, ws => {
    s.peers.push(ws);
    ws.onMessage(m => { const j = JSON.parse(String(m)); if (j.type === 'ping') ws.send(JSON.stringify({ type: 'pong' })); if (j.type === 'subscribe') s.subscribes.push(j); });
    ws.send(JSON.stringify({ type: 'hello', tree: [machine()] }));
  });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.23.37' });
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (/\/history/.test(url.pathname)) {
      const after = url.searchParams.get('afterLine');
      if (after !== null) {
        s.catchUps++;
        const how = s.onCatchUp?.(s.catchUps);
        if (how === 'fail') return json(502, { error: { code: 'OFFLINE', message: 'made-up failure' } });
        if (how === 'hang') return; // never answered
      }
      const entries = s.file.filter(e => after === null || e.line > Number(after));
      return json(200, { entries, nextLine: s.file.length, totalLines: s.file.length });
    }
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, node());
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`);
  await page.getByText('Entry number 1.').waitFor({ timeout: 15000 });
  const write = (line, stream) => {
    const e = entry(line, `Entry number ${line}.`);
    s.file.push(e);
    const peer = s.peers.at(-1);
    if (stream) peer.send(JSON.stringify({ type: 'transcript.entry', machine: M, sessionId: SID, line, entry: e }));
    return e;
  };
  const snapshot = () => s.peers.at(-1).send(JSON.stringify({ type: 'machine', machine: machine() }));
  const sees = (line, ms) => page.getByText(`Entry number ${line}.`).waitFor({ timeout: ms });
  return { page, ctx, s, write, snapshot, sees };
}

/** The socket drops and an entry is written while it is away. */
async function dropAndWrite({ s, write }, line) {
  const n = s.peers.length;
  write(line, false);
  await s.peers.at(-1).close({ code: 1001 });
  for (let i = 0; i < 100 && s.peers.length === n; i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(s.peers.length > n, 'the panel reconnected');
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  await step(engine, 'a working stream: every entry shows, nothing is fetched again', async () => {
    const t = await open(browser);
    for (const line of [2, 3, 4]) { t.write(line, true); t.snapshot(); await t.sees(line, 3000); await t.page.waitForTimeout(700); }
    await t.page.waitForTimeout(5000);
    assert.equal(t.s.catchUps, 0, 'no history request while the stream keeps up');
    await t.ctx.close();
  });
  await step(engine, 'after a reconnect the missed entries come although the first request for them failed', async () => {
    const t = await open(browser);
    t.s.onCatchUp = n => (n === 1 ? 'fail' : null);
    await dropAndWrite(t, 2);
    await t.sees(2, 15000);
    await t.ctx.close();
  });
  await step(engine, 'after a reconnect the missed entries come although the first request for them never came back', async () => {
    const t = await open(browser);
    t.s.onCatchUp = n => (n === 1 ? 'hang' : null);
    await dropAndWrite(t, 2);
    await t.sees(2, 25000);
    await t.ctx.close();
  });
  await step(engine, 'a lost subscription: the conversation catches up from the snapshots and subscribes again', async () => {
    const t = await open(browser);
    const before = t.s.subscribes.length;
    t.write(2, false); t.snapshot();
    await t.sees(2, 15000);
    assert.ok(t.s.subscribes.length > before, 'subscribed again');
    assert.equal(t.s.subscribes.at(-1).fresh, true, 'the hub is asked to renew the subscription on the agent');
    const n = t.s.catchUps;
    t.snapshot(); await t.page.waitForTimeout(5000);
    assert.equal(t.s.catchUps, n, 'nothing new: no more requests');
    await t.ctx.close();
  });
  await step(engine, 'a frame the browser never drew does not freeze the conversation', async () => {
    const t = await open(browser, () => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = cb => (window.__lostFrames ? 1 : raf(cb)); });
    await t.page.evaluate(() => { window.__lostFrames = true; });
    t.write(2, true);
    await t.page.waitForTimeout(300);
    await t.page.evaluate(() => { window.__lostFrames = false; });
    await t.sees(2, 3000);
    t.write(3, true);
    await t.sees(3, 3000);
    await t.ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
