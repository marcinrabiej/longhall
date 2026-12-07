// Offline panel test of a "!" command in the conversation (0.18.28): no hub, no agent - the built panel (web/dist) with a
// made-up session. Run shows the command as a block at once; when the transcript has it, the block gets the output and
// no second copy stays; a long line stays inside the conversation column. Chromium and WebKit.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/shellrun.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000000228';
const now = () => new Date().toISOString();
const CMD = `ssh example-host 'for c in $(docker ps --format "{{.Names}}"); do e=$(docker inspect --format "{{range .Config.Env}}{{println .}}{{end}}" "$c"); echo "$e" | grep -E "^(FIRST_SETTING_NAME|SECOND_SETTING_NAME)=" | sed "s/^/$c: /"; echo "$e" | cut -d= -f1 | grep -i -E "alpha|beta|gamma" | sed "s/^/$c: /"; done; echo end'`;
const LINE = `! ${CMD}`;
const session = { sessionId: SID, tool: 'claude', name: 'e2e-shell', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null };
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.18.28', features: [] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [session] }], permissions: [] };
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });
const HISTORY = [entry(1, 'assistant', [{ kind: 'text', text: `Run this:\n\n\`\`\`\n${LINE}\n\`\`\`` }])];

async function open(browser, viewport) {
  const ctx = await browser.newContext({ viewport, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const sent = [];
  let peer = null;
  await page.routeWebSocket(/\/api\/ws/, ws => { peer = ws; ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.28' });
    if (/\/send$/.test(url.pathname) && r.method() === 'POST') { sent.push(r.postDataJSON()); return json(200, { ok: true }); }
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
  return { page, ctx, sent, push };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}
/** The block stays inside the column of the conversation's messages and nothing in it scrolls sideways. */
async function inColumn(page) {
  const x = await page.evaluate(() => {
    const b = document.querySelector('[data-testid="shell-run"]').getBoundingClientRect();
    const m = document.querySelector('.msg-assistant .md').getBoundingClientRect();
    const wide = [...document.querySelectorAll('[data-testid="shell-run"], [data-testid="shell-run"] *')].filter(el => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0).length;
    return { right: b.right, left: b.left, colRight: m.right, colLeft: m.left, wide };
  });
  assert.ok(x.right <= x.colRight + 1, `right edge ${x.right} > column ${x.colRight}`);
  assert.ok(x.left >= x.colLeft - 1, `left edge ${x.left} < column ${x.colLeft}`);
  assert.equal(x.wide, 0, 'nothing scrolls sideways');
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);
  for (const [label, viewport] of [['wide', { width: 1500, height: 900 }], ['narrow', { width: 760, height: 800 }]]) {
    await step(engine, `${label}: Run shows one block, the output joins it, no copy stays, the line stays in the column`, async () => {
      const { page, ctx, sent, push } = await open(browser, viewport);
      await page.getByTestId('md-run').click({ timeout: 15000 });
      await page.locator('.modal').getByRole('button', { name: 'Run', exact: true }).click();
      await page.getByTestId('pending-msg').getByTestId('shell-run').waitFor({ timeout: 5000 });
      assert.equal(sent[0].text, LINE);
      assert.equal(await page.locator('.bubble.pending').count(), 0, 'no chat bubble for a command');
      await inColumn(page);
      push(entry(2, 'user', [{ kind: 'text', text: `<bash-input> ${CMD}</bash-input>` }]));
      await page.getByTestId('pending-msg').waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.getByTestId('shell-run').count(), 1, 'one block');
      push(entry(3, 'user', [{ kind: 'text', text: '<bash-stdout>** WARNING: connection is not using a post-quantum key exchange algorithm.\r\nend</bash-stdout><bash-stderr></bash-stderr>' }]));
      await page.getByTestId('shell-output').waitFor({ timeout: 5000 });
      assert.equal(await page.getByTestId('shell-run').count(), 1, 'the output is in the same block');
      assert.match(await page.getByTestId('shell-output').innerText(), /post-quantum[^\n]*\nend/);
      await inColumn(page);
      if (process.env.LONGHALL_OFFLINE_SHOTS) await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${engine}-shell-${label}.png`) });
      await ctx.close();
    });
  }
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
