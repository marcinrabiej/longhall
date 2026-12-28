// Offline panel test of a command in progress (0.29.6). A long Bash call (a search over large logs) showed nothing in
// the panel until it ended: the folded tool line now names the call that runs and counts its time from the start,
// and the line goes back to the summary when the result comes.
// No hub, no agent - the built panel (web/dist) with a made-up session.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/runningtool.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000002960';
const T0 = Date.now() - 120e3;
const at = sec => new Date(T0 + sec * 1000).toISOString();
const base = (line, type, sec, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: at(sec), isSidechain: false, messageId: type === 'assistant' ? 'm1' : undefined, blocks });
const FILE = [
  base(1, 'user', 0, [{ kind: 'text', text: 'Find which handed-over changes came back rejected.' }]),
  base(2, 'assistant', 2, [{ kind: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls /tmp/e2e/reviews', description: 'List review reports' } }]),
  base(3, 'user', 3, [{ kind: 'tool_result', toolUseId: 'tu1', content: 'acme-101.md', isError: false }]),
  base(4, 'assistant', 45, [{ kind: 'tool_use', id: 'tu2', name: 'Bash', input: { command: 'grep -rl "rejected" /tmp/e2e/transcripts', description: 'Search the transcripts' } }]),
];

async function open(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 800 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const s = { file: [...FILE], peers: [] };
  const node = () => ({ sessionId: SID, tool: 'claude', name: 'e2e-running', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
    tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'working', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
    lastActivity: s.file.at(-1).timestamp, eventAt: at(1), pending: 0, dialog: null, draft: null, recipe: null });
  const machine = () => ({ name: M, status: 'online', since: T0, lastError: null, info: { version: '0.29.6', features: [] }, stale: false, sessionsAt: Date.now(),
    dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [node()] }], permissions: [] });
  await page.routeWebSocket(/\/api\/ws/, ws => {
    s.peers.push(ws);
    ws.onMessage(m => { const j = JSON.parse(String(m)); if (j.type === 'ping') ws.send(JSON.stringify({ type: 'pong' })); });
    ws.send(JSON.stringify({ type: 'hello', tree: [machine()] }));
  });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.29.6' });
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (/\/history/.test(url.pathname)) {
      const after = url.searchParams.get('afterLine');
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
  await page.getByTestId('tool-group').first().waitFor({ timeout: 15000 });
  const write = e => { s.file.push(e); s.peers.at(-1).send(JSON.stringify({ type: 'transcript.entry', machine: M, sessionId: SID, line: e.line, entry: e })); };
  return { page, ctx, write };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  await step(engine, 'the call in progress stands in the folded line with its running time, until its result comes', async () => {
    const t = await open(browser);
    const now = t.page.getByTestId('tool-group-now');
    await now.waitFor({ timeout: 5000 });
    assert.equal(await now.textContent(), 'Bash: grep -rl "rejected" /tmp/e2e/transcripts');
    const time = t.page.getByTestId('tool-group-elapsed');
    const first = await time.textContent();
    assert.match(first, /^1:[1-4]\d$/, `running for 75 s and the page load, shown ${first}`);
    await t.page.waitForTimeout(2200);
    assert.notEqual(await time.textContent(), first, 'the time ticks');
    if (process.env.LONGHALL_OFFLINE_SHOTS) await t.page.screenshot({ path: `${process.env.LONGHALL_OFFLINE_SHOTS}/runningtool-${engine}.png` });
    t.write(base(5, 'user', 118, [{ kind: 'tool_result', toolUseId: 'tu2', content: 'acme-101.jsonl', isError: false }]));
    await now.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await time.count(), 0, 'no running time once the call ended');
    await t.ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(failed.length ? `${failed.length} failed` : `all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
