// Offline panel test of the first-run setup page #/welcome (0.20.0) - no hub, no agent: the built panel (web/dist) is
// served from a local port and its REST API and live connection are answered by this script (one made-up online
// machine with Claude Code ready, Codex needing a sign-in and Antigravity not installed, one offline machine). Runs
// headless in Chromium and WebKit with their own profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/welcome.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js node offline/welcome.mjs
//   LONGHALL_OFFLINE_BROWSERS=chromium LONGHALL_OFFLINE_SHOTS=/tmp/shots node offline/welcome.mjs
//
// Covers: the home view goes to #/welcome once while setup is pending (and not again after leaving it); the sidebar
// "Finish setup" link; the three engine badges with commands and "Run this in a terminal on <machine>"; "Check again"
// refetches with fresh=1; the offline machine shows "offline"; editing the hub address rewrites the join command;
// the collapsed "Moving the hub" note (0.21.0) opens and shows the command; "Mark as done" posts the step and the progress follows; Finish posts {finish:true} and goes home without another
// redirect; finished: the "Setup finished" note and "Run setup again"; a hub without /api/onboarding (404) stays on the
// overview; no horizontal overflow at 390 px; screenshots (desktop light and dark, phone).
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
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

const M = 'studio', OFF = 'old-laptop';
const machine = (name, status) => ({ name, status, since: Date.now(), lastError: null, info: { version: '0.20.0', features: [], platform: 'darwin' }, stale: false, sessionsAt: Date.now(), dirs: [], permissions: [] });
const TREE = [machine(M, 'online'), machine(OFF, 'offline')];
const JOIN = 'curl -fsSL https://studio.local:8740/install.sh | sh -s -- --join ann@studio.local --port 8740';
const onboarding = () => ({ pending: true, startedAt: new Date().toISOString(), finishedAt: null,
  steps: { engines: false, folders: false, phone: false, machines: false, session: false },
  hub: { version: '0.20.0', machine: M, user: 'ann', host: 'studio.local', port: 8740, publicUrl: 'http://studio.local:8740' },
  join: { installUrl: 'https://studio.local:8740/install.sh', command: JOIN } });
const engine = (id, label, state, x = {}) => ({ id, label, installed: state !== 'missing', enabled: state !== 'disabled', version: state === 'missing' ? null : '2.1.0', binary: state === 'missing' ? null : `/usr/local/bin/${id}`,
  signedIn: state === 'ready' ? true : state === 'sign-in' ? false : null, account: state === 'ready' ? 'ann@example.com' : null, detail: null, state,
  install: { commands: [`npm install -g ${id}-cli`], url: `https://example.com/install/${id}` }, signIn: { commands: [`${id} login`], note: state === 'sign-in' ? 'A browser window opens to sign in.' : null }, ...x });
const ENGINES = { machine: M, platform: 'darwin', checkedAt: new Date().toISOString(), engines: [engine('claude', 'Claude Code', 'ready'), engine('codex', 'Codex', 'sign-in'), engine('antigravity', 'Antigravity', 'missing')] };
const PROJECTS = { ready: true, projects: [{ id: 'github.com/ann/shop', name: 'shop', url: 'git@github.com:ann/shop.git', addedAt: '', cells: { [M]: { state: 'ok' }, [OFF]: { state: 'offline' } } }], found: [], noRemote: [],
  machines: [{ name: M, status: 'online', unavailable: null, home: '/Users/ann', roots: ['~/dev'], rootsFound: [{ path: '~/dev', exists: true }], folders: ['~/notes'], error: null, version: '0.20.0' },
    { name: OFF, status: 'offline', unavailable: 'offline', home: null, roots: ['~/dev', '~/work'], rootsFound: [], folders: [], error: null, version: null }] };

/** A page with the made-up hub; `st.ob` is the hub's setup state (null = an older hub: 404), `caught` the panel's calls. */
async function open(browser, st, hash = '#/welcome', opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB', colorScheme: 'light', ...opts });
  const page = await ctx.newPage();
  const caught = [];
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: TREE })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.20.0' });
    if (url.pathname === '/api/onboarding') {
      if (!st.ob) return json(404, { error: { code: 'NOT_FOUND', message: 'not found' } });
      if (r.method() === 'POST') {
        caught.push({ kind: 'onboarding', body });
        if (body.step) st.ob = { ...st.ob, steps: { ...st.ob.steps, [body.step]: body.done } };
        if (body.finish) st.ob = { ...st.ob, pending: false, finishedAt: new Date().toISOString() };
        if (body.reopen) st.ob = { ...st.ob, pending: true, finishedAt: null };
      }
      return json(200, st.ob);
    }
    let m;
    if ((m = /^\/api\/machines\/([^/]+)\/engines$/.exec(url.pathname))) {
      caught.push({ kind: 'engines', machine: decodeURIComponent(m[1]), fresh: url.searchParams.get('fresh') });
      if (url.searchParams.get('fresh')) await new Promise(res => setTimeout(res, 400));
      return json(200, ENGINES);
    }
    if (url.pathname === '/api/projects') return json(200, PROJECTS);
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ kind: 'other', path: url.pathname, body }); return json(200, { ok: true }); }
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] }, '/api/limits/all': { providers: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${hash}`);
  return { page, ctx, caught };
}

const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
// the page scrolls inside .page, not the document: the window is made as tall as the page for the picture
const shot = async (page, engine, name) => {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  const h = await page.evaluate(() => { const p = document.querySelector('.welcome-page'); return p ? p.scrollHeight + 40 : innerHeight; });
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, `${engine}-${name}.png`) });
  await page.setViewportSize(vp);
};
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}
const hashOf = page => page.evaluate(() => location.hash);

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'a) pending: home goes to #/welcome once; the sidebar link; leaving works', async () => {
    const st = { ob: onboarding() };
    const { page, ctx } = await open(browser, st, '#/');
    await page.getByTestId('welcome').waitFor({ timeout: 15000 });
    assert.equal(await hashOf(page), '#/welcome');
    await page.getByTestId('nav-setup').waitFor();
    await page.getByTestId('nav-board').click();
    await page.waitForTimeout(200);
    await page.evaluate(() => { location.hash = '#/'; });
    await page.getByTestId('overview').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await hashOf(page), '#/', 'not sent back to the setup page');
    await ctx.close();
  });

  await step(engine, 'b) a hub without /api/onboarding: the overview as before, no setup link', async () => {
    const { page, ctx } = await open(browser, { ob: null }, '#/');
    await page.getByTestId('overview').waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    assert.equal(await hashOf(page), '#/');
    assert.equal(await page.getByTestId('nav-setup').count(), 0);
    await ctx.close();
  });

  await step(engine, 'c) engines: three badges, commands for the right machine, offline machine, Check again with fresh=1', async () => {
    const { page, ctx, caught } = await open(browser, { ob: onboarding() });
    const cards = page.getByTestId('wl-engine');
    await cards.first().waitFor({ timeout: 15000 });
    assert.equal(await cards.count(), 3);
    const badge = id => page.locator(`[data-engine="${id}"] [data-testid="wl-badge"]`).innerText();
    assert.equal(await badge('claude'), 'Ready · ann@example.com');
    assert.equal(await badge('codex'), 'Sign in needed');
    assert.equal(await badge('antigravity'), 'Not installed');
    assert.match(await page.locator('[data-engine="codex"]').innerText(), /Run this in a terminal on studio[\s\S]*codex login[\s\S]*A browser window opens/);
    assert.match(await page.locator('[data-engine="antigravity"]').innerText(), /npm install -g antigravity-cli/);
    assert.equal(await page.locator('[data-engine="antigravity"] a[href="https://example.com/install/antigravity"]').count(), 1);
    assert.equal(await page.locator('[data-engine="claude"] [data-testid="wl-cmd"]').count(), 0, 'nothing to run for a ready tool');
    assert.match(await page.locator(`.wl-machine[data-machine="${OFF}"]`).innerText(), /offline/);
    assert.equal(await page.locator(`.wl-machine[data-machine="${OFF}"] [data-testid="wl-engine"]`).count(), 0);
    assert.deepEqual(caught.filter(c => c.kind === 'engines').map(c => [c.machine, c.fresh]), [[M, null]], 'only the online machine is asked');
    const btn = page.getByTestId('wl-recheck');
    await btn.click();
    await page.waitForTimeout(100);
    assert.equal(await btn.isDisabled(), true, 'disabled while checking');
    await page.waitForTimeout(600);
    assert.equal(await btn.isDisabled(), false);
    assert.deepEqual(caught.filter(c => c.kind === 'engines').map(c => c.fresh), [null, '1']);
    // folders of step 2, read from the projects
    assert.match(await page.getByTestId('wl-folders').innerText(), /studio[\s\S]*~\/dev[\s\S]*1 project found · 1 other folder/);
    await ctx.close();
  });

  await step(engine, 'd) another computer: the typed address rewrites the join command; copy shows Copied or a fallback', async () => {
    const { page, ctx } = await open(browser, { ob: onboarding() });
    const join = page.getByTestId('wl-join').locator('code');
    await join.waitFor({ timeout: 15000 });
    assert.equal(await join.innerText(), JOIN);
    const input = page.getByTestId('wl-target');
    assert.equal(await input.inputValue(), 'ann@studio.local');
    await input.fill('ann@192.168.1.20');
    assert.equal(await join.innerText(), JOIN.replace('ann@studio.local', 'ann@192.168.1.20'));
    await input.fill('bad value');
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.equal(await join.innerText(), JOIN, 'an invalid address keeps the command');
    await input.fill('ann@192.168.1.20');
    const copy = page.getByTestId('wl-join').getByTestId('wl-copy');
    if (engine === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
    await copy.click();
    await page.waitForTimeout(300);
    const txt = await page.getByTestId('wl-join').innerText();
    assert.ok(/Copied/.test(txt) || /Could not copy here/.test(txt), 'a visible confirmation or the fallback');
    if (engine === 'chromium') assert.equal(await page.evaluate(() => navigator.clipboard.readText()), JOIN.replace('ann@studio.local', 'ann@192.168.1.20'));
    assert.match(await page.getByTestId('wl-attached').innerText(), /studio[\s\S]*online[\s\S]*old-laptop[\s\S]*offline/);
    const move = page.getByTestId('wl-move-hub');
    assert.equal(await move.getAttribute('open'), null, 'the hub move note starts collapsed');
    await move.locator('summary').click();
    assert.match(await move.innerText(), /Moving the hub to an always-on server later[\s\S]*studio stays in the panel[\s\S]*on studio, where the hub runs now[\s\S]*longhall hub move user@server/);
    await page.getByTestId('wl-add-ssh').click();
    await page.getByTestId('am-name').waitFor();
    await page.keyboard.press('Escape');
    await ctx.close();
  });

  await step(engine, 'e) Mark as done posts the step; progress follows; Finish posts {finish:true}, goes home and stays', async () => {
    const st = { ob: onboarding() };
    const { page, ctx, caught } = await open(browser, st);
    await page.getByTestId('wl-progress').waitFor({ timeout: 15000 });
    assert.match(await page.getByTestId('wl-progress').innerText(), /0 of 5 done/);
    await page.getByTestId('mark-engines').click();
    await page.getByTestId('undo-engines').waitFor();
    assert.deepEqual(caught.filter(c => c.kind === 'onboarding').map(c => c.body), [{ step: 'engines', done: true }]);
    assert.match(await page.getByTestId('wl-progress').innerText(), /1 of 5 done/);
    assert.equal(await page.getByTestId('step-engines').getAttribute('data-done'), '1');
    // keyboard: Tab reaches a Mark button and Enter presses it
    await page.getByTestId('mark-phone').focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('undo-phone').waitFor();
    assert.match(await page.getByTestId('wl-progress').innerText(), /2 of 5 done/);
    if (engine === 'chromium') { await page.waitForTimeout(250); await shot(page, engine, 'desktop-light'); }
    await page.getByTestId('wl-finish').click();
    await page.getByTestId('overview').waitFor();
    assert.deepEqual(caught.filter(c => c.kind === 'onboarding').at(-1).body, { finish: true });
    assert.equal(await hashOf(page), '#/');
    assert.equal(await page.getByTestId('nav-setup').count(), 0, 'the sidebar link is gone');
    await page.reload();
    await page.getByTestId('overview').waitFor({ timeout: 15000 });
    await page.waitForTimeout(400);
    assert.equal(await hashOf(page), '#/', 'finished: no redirect after a reload');
    // Settings > Setup guide opens it again; finished state with "Run setup again"
    await page.goto(`${BASE}/#/settings`);
    await page.getByTestId('settings-setup').click();
    await page.getByTestId('wl-finished').waitFor();
    assert.match(await page.getByTestId('wl-finished').innerText(), /Setup finished/);
    assert.equal(await page.getByTestId('wl-finish').count(), 0);
    await page.getByTestId('wl-reopen').click();
    await page.getByTestId('wl-finish').waitFor();
    assert.deepEqual(caught.filter(c => c.kind === 'onboarding').at(-1).body, { reopen: true });
    await ctx.close();
  });

  await step(engine, 'f) Skip for now also finishes', async () => {
    const st = { ob: onboarding() };
    const { page, ctx, caught } = await open(browser, st);
    await page.getByTestId('wl-skip').click();
    await page.getByTestId('overview').waitFor({ timeout: 15000 });
    assert.deepEqual(caught.filter(c => c.kind === 'onboarding').map(c => c.body), [{ finish: true }]);
    await ctx.close();
  });

  await step(engine, 'g) 390 px wide: no horizontal overflow; dark theme', async () => {
    const { page, ctx } = await open(browser, { ob: onboarding() }, '#/welcome', { viewport: { width: 390, height: 844 }, isMobile: engine === 'chromium', hasTouch: true });
    await page.getByTestId('wl-engine').first().waitFor({ timeout: 15000 });
    await page.getByTestId('wl-folders').waitFor();
    await page.waitForTimeout(300);
    const o = await page.evaluate(() => {
      const docW = document.documentElement.clientWidth;
      const wide = [...document.querySelectorAll('.welcome-page *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > docW + 1 || r.left < -1); }).map(e => `${e.tagName}.${e.className}`).slice(0, 5);
      const scroller = document.querySelector('.welcome-page');
      return { docW, sw: document.documentElement.scrollWidth, pageSw: scroller.scrollWidth, pageCw: scroller.clientWidth, wide };
    });
    assert.ok(o.sw <= o.docW + 1, `document ${o.sw} > ${o.docW}`);
    assert.ok(o.pageSw <= o.pageCw + 1, `page ${o.pageSw} > ${o.pageCw}`);
    assert.deepEqual(o.wide, [], 'elements past the edge');
    if (engine === 'chromium') await shot(page, engine, 'phone');
    await ctx.close();
    if (engine === 'chromium') {
      const d = await open(browser, { ob: onboarding() }, '#/welcome', { colorScheme: 'dark' });
      await d.page.getByTestId('wl-engine').first().waitFor({ timeout: 15000 });
      await d.page.getByTestId('wl-folders').waitFor();
      await d.page.waitForTimeout(300);
      await shot(d.page, engine, 'desktop-dark');
      await d.ctx.close();
    }
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
