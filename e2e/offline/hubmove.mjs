// Offline panel test of Settings > Hub (0.26.0) - no hub, no agent: the built panel (web/dist) is served from a local
// port and its REST API is answered by this script. Runs headless in Chromium and WebKit with their own profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/hubmove.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js LONGHALL_OFFLINE_BROWSERS=chromium node offline/hubmove.mjs
//   LONGHALL_OFFLINE_SHOTS=/tmp/shots node offline/hubmove.mjs
//
// Covers: a hub set up by hand shows why the panel cannot move it; a movable hub: an invalid address keeps Check
// disabled; an unknown server shows its fingerprint and "It matches" checks again with trustHost; a server without key
// login shows the authorize command; a passing check shows the plan, work by hand needs the checkbox, "Move now" posts
// the start; the page waits while the hub is down and, once it answers as the moved hub, says where it runs and shows
// the rehome command for the other computers; a move that failed early ("back") shows the log; no horizontal overflow
// at 390 px.
import '../../testing/tmpclean.mjs';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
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

const machine = (name, status) => ({ name, status, since: Date.now(), lastError: null, info: { version: '0.26.0', features: [], platform: 'darwin' }, stale: false, sessionsAt: Date.now(), dirs: [], permissions: [] });
const TREE = [machine('laptop', 'online'), machine('desk', 'online')];
const placement = (x = {}) => ({ version: '0.26.0', machine: 'laptop', host: 'laptop.local', user: 'ann', platform: 'darwin', movable: true, reason: null, prefix: '/home/ann/.local/share/longhall-managed', service: 'auto', importedFrom: null, log: [], started: null, ...x });
const FP = 'SHA256:' + 'k'.repeat(43);
const PUB = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIsynthetic longhall-laptop';
const PLAN = { target: 'ann@server.example', sshPort: 22, targetOs: 'Linux', targetName: 'server', version: '0.26.0', versionSource: 'local', source: 'laptop', others: ['desk'], warnings: [], blockers: [{ kind: 'armory', name: 'main', text: 'Armory "main" keeps its repository on this hub\'s own disk.' }], key: null };

/** st: { placement, checks: [answers in order], down: ms the hub is unreachable after the start, after: placement once back } */
async function open(browser, st, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB', colorScheme: 'light', ...opts });
  const page = await ctx.newPage();
  const caught = [];
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: TREE })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    const isDown = () => st.startedAt && Date.now() - st.startedAt < st.down;
    if (url.pathname === '/api/health') return isDown() ? route.abort('connectionrefused') : json(200, { ok: true, version: '0.26.0' });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/hub/placement') return json(200, st.startedAt && !isDown() && st.after ? st.after : st.placement);
    if (url.pathname === '/api/hub/move/check') { caught.push({ kind: 'check', body }); return json(200, st.checks.shift()); }
    if (url.pathname === '/api/hub/move/start') { caught.push({ kind: 'start', body }); st.startedAt = Date.now(); return json(200, { started: true, target: body.target }); }
    if (url.pathname === '/api/onboarding') return json(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ kind: 'other', path: url.pathname, body }); return json(200, { ok: true }); }
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] }, '/api/limits/all': { providers: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/settings/hub`);
  return { page, ctx, caught };
}

const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shot = async (page, engine, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${engine}-hub-${name}.png`), fullPage: true }); };
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'a) a hub set up by hand: where it runs and why the panel cannot move it', async () => {
    const { page, ctx } = await open(browser, { placement: placement({ movable: false, reason: 'This hub was not set up by the Longhall installer.', prefix: null, service: null }), checks: [] });
    await page.getByTestId('hub-where').waitFor({ timeout: 15000 });
    assert.match(await page.getByTestId('hub-where').innerText(), /laptop/);
    assert.match(await page.getByTestId('hub-not-movable').innerText(), /not set up by the Longhall installer/);
    assert.equal(await page.getByTestId('hub-target').count(), 0);
    await shot(page, engine, 'a-not-movable');
    await ctx.close();
  });

  await step(engine, 'b) fingerprint, key login, plan with work by hand, move, reconnect as the moved hub', async () => {
    const st = { placement: placement(), checks: [
      { ok: false, need: 'host-key', fingerprints: [FP], error: 'unknown host' },
      { ok: false, need: 'key-login', keyFile: '/p/config/ssh/hub_ed25519', publicKey: PUB, error: 'no key login' },
      { ok: true, plan: PLAN },
    ], down: 4000, after: placement({ machine: 'server', host: 'server', platform: 'linux', importedFrom: { name: 'laptop', version: '0.26.0', at: new Date().toISOString() } }) };
    const { page, ctx, caught } = await open(browser, st);
    const input = page.getByTestId('hub-target');
    await input.waitFor({ timeout: 15000 });
    await input.fill('ann@server example');
    assert.equal(await page.getByTestId('hub-check').isDisabled(), true);
    await input.fill('ann@server.example');
    await page.getByTestId('hub-check').click();
    await page.getByTestId('hub-host-key').waitFor();
    assert.match(await page.getByTestId('hub-host-key').innerText(), new RegExp(FP.replace('+', '\\+')));
    await shot(page, engine, 'b1-host-key');
    await page.getByTestId('hub-trust').click();
    await page.getByTestId('hub-key-login').waitFor();
    assert.deepEqual(caught.filter(c => c.kind === 'check').map(c => c.body.trustHost ?? null), [null, FP]);
    assert.match(await page.getByTestId('hub-authorize').innerText(), /authorized_keys/);
    await shot(page, engine, 'b2-key-login');
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByTestId('hub-plan').waitFor();
    assert.match(await page.getByTestId('hub-plan').innerText(), /desk/);
    assert.equal(await page.getByTestId('hub-move-btn').isDisabled(), true, 'work by hand needs the checkbox');
    await page.getByTestId('hub-accept').check();
    await shot(page, engine, 'b3-plan');
    await page.getByTestId('hub-move-btn').click();
    await page.getByTestId('hub-move-confirm').click();
    await page.getByTestId('hub-moving').waitFor();
    const start = caught.find(c => c.kind === 'start');
    assert.deepEqual(start.body, { target: 'ann@server.example', sshPort: 22, acceptManualWork: true });
    await page.getByText('Done. The hub runs on server now.').waitFor({ timeout: 20000 });
    assert.match(await page.getByTestId('hub-rehome').innerText(), /bin\/longhall" rehome ann@server\.example/);
    await page.getByTestId('hub-moved').waitFor();
    await shot(page, engine, 'b4-moved');
    await ctx.close();
  });

  await step(engine, 'c) a move that stopped early: the hub is back here and the log says why', async () => {
    const st = { placement: placement(), checks: [{ ok: true, plan: { ...PLAN, blockers: [] } }], down: 2500, after: placement({ log: ['12:00:01 Stopping the hub on this computer...', '12:00:09 Copying failed: Permission denied', '12:00:10 The move stopped before anything reached ann@server.example; this hub runs again as before.'] }) };
    const { page, ctx } = await open(browser, st);
    await page.getByTestId('hub-target').fill('ann@server.example');
    await page.getByTestId('hub-check').click();
    await page.getByTestId('hub-move-btn').click();
    await page.getByTestId('hub-move-confirm').click();
    await page.getByTestId('hub-move-failed').waitFor({ timeout: 20000 });
    await page.getByTestId('hub-log').locator('summary').click();
    assert.match(await page.getByTestId('hub-log').innerText(), /Permission denied/);
    await shot(page, engine, 'c-failed');
    await ctx.close();
  });

  await step(engine, 'd) 390 px: no horizontal overflow with the plan open', async () => {
    const st = { placement: placement(), checks: [{ ok: true, plan: PLAN }] };
    const { page, ctx } = await open(browser, st, { viewport: { width: 390, height: 844 } });
    await page.getByTestId('hub-target').waitFor({ timeout: 15000 });
    await page.getByTestId('hub-target').fill('ann@server.example');
    await page.getByTestId('hub-check').click();
    await page.getByTestId('hub-plan').waitFor();
    const over = await page.evaluate(() => [...document.querySelectorAll('[data-testid="hub-move"] *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => e.className || e.tagName).slice(0, 5));
    assert.deepEqual(over, []);
    await shot(page, engine, 'd-phone');
    await ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
