// Offline panel test of account profiles (0.24.0): the switch under the sidebar head, Settings > Accounts (sign-ins,
// adding, the active profile), the Account field of New session, the profile badge of a session, a phone width.
// No hub, no agent - the built panel with a made-up machine.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/profiles.mjs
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
const now = () => new Date().toISOString();
const D = '/Users/e2e/dev/app';
const sess = (id, name, profile) => ({ sessionId: id, tool: 'claude', name, cwd: D, kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: `longhall-${id}`, window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null, ...(profile ? { profile } : {}) });
const S1 = 'e2e00000-0000-4000-8000-000000000301', S2 = 'e2e00000-0000-4000-8000-000000000302';
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.24.0', platform: 'darwin', features: ['profiles', 'tools', 'codex', 'antigravity'] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: D, name: 'app', configured: true, sessions: [sess(S1, 'mine', 'default'), sess(S2, 'hers', 'anna')] }], permissions: [] };
const login = (tool, ok, account) => ({ tool, installed: true, signedIn: ok, account: ok ? account : null, detail: ok ? null : 'not signed in' });

async function open(browser, viewport, hash = `#/s/${encodeURIComponent(M)}/${encodeURIComponent(S1)}`) {
  const ctx = await browser.newContext({ viewport, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const st = { active: 'default', profiles: [{ id: 'default', name: 'Marcin', createdAt: null, isDefault: true }, { id: 'anna', name: 'Anna', createdAt: now(), isDefault: false }], posts: [] };
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.24.0' });
    if (r.method() === 'POST') st.posts.push([url.pathname, r.postDataJSON()]);
    if (url.pathname === '/api/profiles/active') return json(200, { active: { [M]: st.active } });
    if (url.pathname === `/api/machines/${M}/profiles` && r.method() === 'GET') {
      const logins = url.searchParams.get('logins') === '1';
      return json(200, { platform: 'darwin', active: st.active, profiles: st.profiles.map(p => ({ ...p, drift: [], ...(logins ? { logins: p.isDefault ? [login('claude', true, 'marcin@example.com'), login('codex', true, 'marcin@example.com'), login('antigravity', true, null)] : [login('claude', false), login('codex', true, 'anna@example.com'), login('antigravity', false)] } : {}) })) });
    }
    if (url.pathname === `/api/machines/${M}/profiles` && r.method() === 'POST') { const b = r.postDataJSON(); const p = { id: b.name.toLowerCase(), name: b.name, createdAt: now(), isDefault: false }; st.profiles.push(p); return json(200, p); }
    if (url.pathname === `/api/machines/${M}/profiles/active`) { st.active = r.postDataJSON().id; return json(200, { ok: true, active: st.active }); }
    if (/\/profiles\/[^/]+\/login$/.test(url.pathname)) return json(200, { ok: true, opened: true, command: 'claude auth login' });
    if (/\/sessions$/.test(url.pathname) && r.method() === 'POST') return json(200, { sessionId: 'new-1', started: true });
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (/\/history/.test(url.pathname)) return json(200, { entries: [], from: 0, total: 0, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, machine.dirs[0].sessions[0]);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${hash}`);
  return { page, ctx, st };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 5).join('\n    ')}`); }
}
const shot = async (page, n) => { if (process.env.LONGHALL_OFFLINE_SHOTS) await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${n}.png`) }); };

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'the switch under the sidebar head shows the active profile and switches it; a session of another profile has its badge', async () => {
    const { page, ctx, st } = await open(browser, { width: 1400, height: 900 });
    const sw = page.locator('[data-testid="profile-switch"]');
    await sw.waitFor({ timeout: 15000 });
    assert.match(await sw.innerText(), /Marcin/);
    assert.deepEqual([...new Set(await page.locator('.sess [data-testid="profile-badge"]').allInnerTexts())], ['Anna'], 'only the non-default session (in Recent and in the tree)');
    await shot(page, `profiles-${engine}-sidebar`);
    await sw.click();
    await page.locator('[data-testid="profile-pick-anna"]').click();
    await page.waitForFunction(() => /Anna/.test(document.querySelector('[data-testid="profile-switch"]')?.textContent || ''));
    assert.deepEqual(st.posts.find(p => p[0].endsWith('/profiles/active'))?.[1], { id: 'anna' });
    await ctx.close();
  });

  await step(engine, 'Settings > Accounts: sign-ins per tool, Sign in opens the login, a profile is added, the active one is picked', async () => {
    const { page, ctx, st } = await open(browser, { width: 1400, height: 900 }, '#/settings/accounts');
    await page.locator('[data-testid="pf-login-anna-claude"]').waitFor({ timeout: 15000 });
    assert.match(await page.locator('[data-testid="pf-login-default-claude"]').innerText(), /marcin@example\.com/);
    assert.match(await page.locator('[data-testid="pf-login-anna-claude"]').innerText(), /not signed in/);
    assert.match(await page.locator('[data-testid="pf-login-anna-codex"]').innerText(), /anna@example\.com/);
    await shot(page, `profiles-${engine}-settings`);
    await page.locator('[data-testid="pf-signin-anna-claude"]').click();
    for (let i = 0; i < 40 && !st.posts.some(p => p[0].endsWith('/anna/login')); i++) await page.waitForTimeout(50);
    assert.deepEqual(st.posts.find(p => p[0].endsWith('/anna/login'))?.[1], { tool: 'claude' });
    await page.locator('[data-testid="pf-new-name"]').fill('Eva');
    await page.locator('[data-testid="pf-add"]').click();
    await page.locator('[data-testid="pf-card-eva"]').waitFor();
    await page.locator('[data-testid="pf-activate-anna"]').click();
    for (let i = 0; i < 40 && st.active !== 'anna'; i++) await page.waitForTimeout(50);
    assert.equal(st.active, 'anna');
    await ctx.close();
  });

  await step(engine, 'New session: the Account field starts on the active profile (nothing sent) and can name another', async () => {
    const { page, ctx, st } = await open(browser, { width: 1400, height: 900 });
    await page.locator('[data-testid="profile-switch"]').waitFor({ timeout: 15000 });
    for (const [pick, want] of [['', undefined], ['anna', 'anna']]) {
      st.posts.length = 0;
      await page.locator('[data-testid="new-session"]').click();
      const acc = page.locator('[data-testid="ns-account"]');
      await acc.waitFor();
      assert.match(await acc.locator('option').first().innerText(), /Marcin \(active\)/);
      if (pick) await acc.selectOption(pick);
      await page.locator('.modal input').first().fill(`t ${pick || 'default'}`);
      await page.locator('.modal .btn.primary').last().click();
      for (let i = 0; i < 60 && !st.posts.some(p => p[0].endsWith('/sessions')); i++) await page.waitForTimeout(50);
      const body = st.posts.find(p => p[0].endsWith('/sessions'))?.[1];
      assert.ok(body, 'a session was requested');
      assert.equal(body.recipe.profile, want);
      await page.keyboard.press('Escape').catch(() => {});
      await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(S1)}`);
      await page.locator('[data-testid="profile-switch"]').waitFor({ timeout: 15000 });
    }
    await ctx.close();
  });

  await step(engine, '0.27.8: with another account active, the Account field lists every account (the active one marked) and the default one can be named', async () => {
    const { page, ctx, st } = await open(browser, { width: 1400, height: 900 });
    st.active = 'anna';
    await page.reload();
    await page.locator('[data-testid="profile-switch"]').waitFor({ timeout: 15000 });
    for (const [pick, want] of [['', undefined], ['default', 'default'], ['anna', 'anna']]) {
      st.posts.length = 0;
      await page.locator('[data-testid="new-session"]').click();
      const acc = page.locator('[data-testid="ns-account"]');
      await acc.waitFor();
      assert.deepEqual(await acc.locator('option').allInnerTexts(), ['Anna (active)', 'Marcin']);
      assert.equal(await acc.inputValue(), 'anna', 'starts on the active account');
      if (pick) await acc.selectOption(pick);
      await page.locator('.modal input').first().fill(`t2 ${pick || 'left alone'}`);
      await page.locator('.modal .btn.primary').last().click();
      for (let i = 0; i < 60 && !st.posts.some(p => p[0].endsWith('/sessions')); i++) await page.waitForTimeout(50);
      const body = st.posts.find(p => p[0].endsWith('/sessions'))?.[1];
      assert.ok(body, 'a session was requested');
      assert.equal(body.recipe.profile, want, `picked ${pick || 'nothing'}`);
      await page.keyboard.press('Escape').catch(() => {});
      await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(S1)}`);
      await page.locator('[data-testid="profile-switch"]').waitFor({ timeout: 15000 });
    }
    st.active = 'default';
    await ctx.close();
  });

  await step(engine, 'a phone: Settings > Accounts fits the width', async () => {
    const { page, ctx } = await open(browser, { width: 390, height: 844 }, '#/settings/accounts');
    await page.locator('[data-testid="pf-login-anna-claude"]').waitFor({ timeout: 15000 });
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `no sideways scroll (${over})`);
    await shot(page, `profiles-${engine}-390`);
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
