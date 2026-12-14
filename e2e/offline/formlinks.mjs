// Offline panel test of links in decision forms (0.18.27): no hub, no agent - the built panel (web/dist) with made-up
// sessions and requests. http(s) addresses and Markdown links are clickable in the question, option descriptions and
// previews; they open a new tab without window.opener; a click or Enter on a link neither picks an option nor sends the
// form; other schemes stay text. Claude's card, the expired form, Codex questions, the answered question in the
// conversation and the phone view. Chromium and WebKit.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/formlinks.mjs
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
const SID = 'e2e00000-0000-4000-8000-000000000227';
const now = () => new Date().toISOString();
const Q_URL = 'https://drive.example.test/file/d/film_1/view?usp=sharing';
const D_URL = 'https://docs.example.test/brief';
const P_URL = 'https://preview.example.test/mail';
const ASK = { questions: [{ question: `Is the film ok? ${Q_URL}. Not this: [bad](javascript:alert(1))`, header: 'Film', multiSelect: false, options: [
  { label: 'Publish (Recommended)', description: `Brief: [the brief](${D_URL}), then publish.`, preview: `Film for the newsletter\n\nWatch it: ${P_URL}\n\nLast paragraph of the mail, long enough to click beside the link.` },
  { label: 'Not yet', description: 'Nothing is published.' },
] }] };
const request = (id, toolInput = ASK) => ({ id, sessionId: SID, event: 'PermissionRequest', toolName: 'AskUserQuestion', toolInput, suggestions: null, permissionMode: 'default', cwd: '/tmp/e2e', lead: null, createdAt: now(), expiresAt: new Date(Date.now() + 3600e3).toISOString() });
const session = (patch = {}) => ({ sessionId: SID, tool: 'claude', name: 'e2e-links', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'permission', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null, ...patch });
const machine = st => ({ name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.18.27', features: [] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [st.sess] }], permissions: st.perms });
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });

async function open(browser, st, path = `/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`, contextOpts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block', ...contextOpts });
  await ctx.route(/example\.test/, route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>target</title>ok' }));
  const page = await ctx.newPage();
  const caught = [];
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine(st)] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.27' });
    if (url.pathname === '/api/devices/me') return json(200, { device: { id: 'd1', name: 'e2e phone', scopes: ['read', 'message', 'respond'], expiresAt: new Date(Date.now() + 864e5).toISOString() } });
    if (url.pathname === '/api/tree') return json(200, { machines: [machine(st)] });
    if (url.pathname === '/api/settings/display') return json(200, { names: 'norse' });
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ path: url.pathname, body }); return json(200, { ok: true }); }
    if (/\/history/.test(url.pathname)) return json(200, { entries: st.history || [], from: 0, total: (st.history || []).length, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, st.sess);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}${path}`);
  return { page, ctx, caught };
}

/** A click on the link opens a new tab at its address, without window.opener. */
async function opensTab(ctx, link, href) {
  const [tab] = await Promise.all([ctx.waitForEvent('page', { timeout: 8000 }), link.click()]);
  await tab.waitForLoadState('domcontentloaded');
  assert.equal(tab.url(), href);
  assert.equal(await tab.evaluate(() => window.opener), null, 'no window.opener');
  await tab.close();
}
const attrs = l => l.evaluate(a => ({ target: a.target, rel: a.rel, inButton: !!a.closest('button') }));
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'Claude card: links in the question, description and preview open a tab, pick nothing, send nothing; javascript: stays text', async () => {
    const st = { perms: [request('r-links-' + engine)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    const card = page.locator('.perm[data-perm]');
    await card.waitFor({ timeout: 15000 });
    const links = card.getByTestId('form-link');
    assert.equal(await links.count(), 3);
    if (process.env.LONGHALL_OFFLINE_SHOTS) await card.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${engine}-formlinks.png`) });
    for (const a of await links.all()) {
      const x = await attrs(a);
      assert.equal(x.target, '_blank'); assert.match(x.rel, /\bnoopener\b/); assert.equal(x.inButton, false, 'no link inside a button');
    }
    assert.equal(await card.locator('a[href^="javascript" i]').count(), 0);
    assert.match(await card.locator('.q-title').innerText(), /\[bad\]\(javascript:alert\(1\)\)/);
    for (const href of [Q_URL, D_URL, P_URL]) await opensTab(ctx, card.locator(`a[href="${href}"]`), href);
    assert.equal(await card.locator('.opt.sel').count(), 0, 'nothing picked');
    assert.deepEqual(caught, [], 'nothing sent');
    await ctx.close();
  });

  await step(engine, 'Claude card: the rest of an option with links still picks it; Enter on a link does not send, Enter on the option does', async () => {
    const st = { perms: [request('r-pick-' + engine)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    const card = page.locator('.perm[data-perm]');
    await card.waitFor({ timeout: 15000 });
    const opt = card.locator('.opt').first();
    await opt.locator('.opt-label').click({ force: true });
    await card.locator('.opt.sel').waitFor({ timeout: 3000 });
    assert.equal(await opt.locator('.opt-hit').getAttribute('aria-pressed'), 'true');
    const link = card.locator(`a[href="${D_URL}"]`);
    await link.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    for (const p of ctx.pages()) if (p !== page) await p.close();
    assert.deepEqual(caught, [], 'Enter on a link sends nothing');
    assert.equal(await card.locator('.opt.sel').count(), 1, 'still picked');
    await opt.locator('.opt-hit').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(caught.filter(c => /\/respond$/.test(c.path)).length, 1, 'Enter on the option sends the answer');
    await ctx.close();
  });

  await step(engine, 'expired form: a link does not send the option to the terminal, the option does', async () => {
    const dialog = { kind: 'question', id: 'dlg1', baseId: 'dlg1', question: 'Is the film ok?', text: '☐ Film', footer: 'Enter to select · Esc to cancel',
      options: [{ key: '1', label: 'Publish (Recommended)', selected: true }, { key: '2', label: 'Not yet', selected: false }] };
    const exp = { ...request('r-exp'), expiredAt: now(), by: 'timeout' };
    const st = { perms: [], sess: session({ dialog, expiredRequest: exp }) };
    const { page, ctx, caught } = await open(browser, st);
    const form = page.getByTestId('expired-form');
    await form.waitFor({ timeout: 15000 });
    for (const href of [Q_URL, D_URL, P_URL]) await opensTab(ctx, form.locator(`a[href="${href}"]`), href);
    assert.deepEqual(caught, [], 'no key sent');
    await form.locator('[data-testid="expired-opt"][data-key="1"]').click({ force: true });
    await page.waitForTimeout(400);
    assert.equal(caught.filter(c => /\/dialog$/.test(c.path)).length, 1, 'the option sends its key');
    await ctx.close();
  });

  await step(engine, 'Codex question: a link in the title opens a tab and picks nothing', async () => {
    const q = { kind: 'async_question', id: 'q1', questions: [{ title: `Is the film ok? ${Q_URL}`, options: ['Yes', 'No'] }] };
    const st = { perms: [], sess: session({ tool: 'codex', state: 'idle' }), history: [entry(1, 'assistant', [q])] };
    const { page, ctx, caught } = await open(browser, st);
    const box = page.getByTestId('async-question').first();
    await box.waitFor({ timeout: 15000 });
    await opensTab(ctx, box.locator(`a[href="${Q_URL}"]`), Q_URL);
    assert.equal(await box.locator('.opt[aria-pressed="true"]').count(), 0);
    assert.deepEqual(caught, []);
    await ctx.close();
  });

  await step(engine, 'answered question in the conversation: its links work', async () => {
    const block = { kind: 'tool_use', id: 't1', name: 'AskUserQuestion', input: ASK };
    const st = { perms: [], sess: session({ state: 'idle' }), history: [entry(1, 'assistant', [block])] };
    const { page, ctx } = await open(browser, st);
    const asked = page.getByTestId('asked-question').first();
    await asked.waitFor({ timeout: 15000 });
    await opensTab(ctx, asked.locator(`a[href="${D_URL}"]`), D_URL);
    await ctx.close();
  });

  // 0.23.10: a text carried in the preview of several options (send and close / send and keep open) is shown once
  await step(engine, 'a preview repeated by a later option is shown once, with a reference (0.23.10)', async () => {
    // not message-shaped (0.28.0 quotes a mail above the options instead: formcard.mjs)
    const text = `Film for the newsletter\n\nWatch it: ${P_URL}`;
    const ask = { questions: [{ question: 'Send the reply?', header: 'Reply', multiSelect: false, options: [
      { label: 'Send and close (Recommended)', description: 'Sent, ticket closed.', preview: text },
      { label: 'Send, keep open', description: 'Sent, ticket stays open.', preview: `${text}\n` },
      { label: 'Other text', description: 'A different reply.', preview: 'Subject: Later' },
      { label: 'Not yet', description: 'Nothing is sent.' },
    ] }] };
    const { page, ctx, caught } = await open(browser, { perms: [request("r-same-" + engine, ask)], sess: session() });
    const card = page.locator('.perm').first();
    await card.waitFor({ timeout: 15000 });
    assert.equal(await card.getByTestId('opt-preview').count(), 2, 'the repeated text once, the different one too');
    assert.deepEqual((await card.getByTestId('opt-preview-same').allInnerTexts()).map(t => t.trim()), ['Same content as option 1.']);
    assert.equal(await card.locator('.opt').nth(1).getByTestId('opt-preview-same').count(), 1);
    await card.locator('.opt').nth(1).getByTestId('opt-preview-same').click();
    assert.equal(await card.locator('.opt[aria-pressed="true"], .opt.sel').count(), 1, 'the option without its own preview is still picked by a click');
    assert.deepEqual(caught, []);
    await ctx.close();
  });

  // 0.23.9: once answered, the question stays in the conversation as the form itself (locked): picked option marked,
  // preview and links kept, the typed answer shown; a denied one says so. Claude Code and Antigravity share the block.
  await step(engine, 'answered question stays in the conversation as the locked form (0.23.9)', async () => {
    const two = { questions: [ASK.questions[0], { question: 'Which channels?', header: 'Channels', multiSelect: true, options: [{ label: 'Site' }, { label: 'Newsletter' }, { label: 'Social' }] }] };
    const use = (id, input) => ({ kind: 'tool_use', id, name: 'AskUserQuestion', input });
    const res = (id, answers, more = {}) => ({ kind: 'tool_result', toolUseId: id, content: 'answered', isError: false, ...(answers ? { answers } : {}), ...more });
    const history = [
      entry(1, 'assistant', [use('t1', two)]),
      entry(2, 'user', [res('t1', { [two.questions[0].question]: 'Publish (Recommended)', [two.questions[1].question]: 'Site, Social, and the partner list' })]),
      entry(3, 'assistant', [use('t2', ASK)]),
      entry(4, 'user', [res('t2', null, { isError: true, content: 'Error: Not now, ask me tomorrow' })]),
    ];
    for (const tool of ['claude', 'antigravity']) {
      const { page, ctx, caught } = await open(browser, { perms: [], sess: session({ state: 'idle', tool }), history });
      const answered = page.locator('[data-testid="asked-question"][data-state="answered"]');
      await answered.waitFor({ timeout: 15000 });
      // 0.26.1: folded to one line (what was asked and answered); a tap opens the form as it was sent
      assert.equal(await answered.getAttribute('data-open'), '0');
      assert.equal(await answered.locator('.perm-head').count(), 0, 'folded: the form is not shown');
      assert.match(await answered.getByTestId('form-fold-bar').innerText(), /^Answered\s/);
      await answered.getByTestId('form-fold-bar').click();
      assert.equal(await answered.getAttribute('data-open'), '1');
      assert.equal((await answered.locator('.perm-head').innerText()).trim(), 'Question answered');
      assert.deepEqual((await answered.locator('.opt.sel .opt-label').allInnerTexts()).map(t => t.trim()), ['Publish (Recommended)', 'Site', 'Social'], tool);
      assert.equal(await answered.locator('button.opt:not([disabled]), .opt-hit:not([disabled])').count(), 0, 'every option is locked');
      // 0.23.34: an answered form does not react to the mouse (background, hand cursor, "Enter sends" tooltip)
      await page.mouse.move(2, 2);
      const look = o => o.evaluate(e => { const c = getComputedStyle(e); return [c.backgroundColor, c.borderTopColor, c.cursor].join('|'); });
      for (const o of await answered.locator('.opt').all()) {
        const rest = await look(o);
        assert.match(rest, /default$/);
        await o.hover({ force: true }); await page.waitForTimeout(200);
        assert.equal(await o.evaluate(e => e.matches(':hover')), true, 'the mouse is over the option');
        assert.equal(await look(o), rest, 'hover changes nothing');
      }
      assert.deepEqual(await answered.locator('textarea.other-ans').evaluateAll(els => els.map(e => e.title)), ['', '']);
      await answered.locator('.opt', { hasText: 'Not yet' }).click({ force: true });
      assert.deepEqual((await answered.locator('.opt.sel .opt-label').allInnerTexts()).map(t => t.trim()), ['Publish (Recommended)', 'Site', 'Social'], 'a click changes nothing');
      assert.equal(await answered.locator('.opt').count(), 5);
      assert.equal(await answered.getByTestId('opt-preview').count(), 1, 'the preview stays');
      const typed = answered.locator('textarea.other-ans');
      assert.deepEqual(await typed.evaluateAll(els => els.map(e => [e.value, e.disabled, getComputedStyle(e).display !== 'none'])), [['', true, false], ['and the partner list', true, true]]);
      assert.equal((await answered.getByTestId('asked-answer').innerText()).trim(), 'Answer recorded in the conversation.');
      assert.equal(await answered.locator('button', { hasText: /send/i }).count(), 0, 'nothing to send again');
      await opensTab(ctx, answered.locator(`a[href="${D_URL}"]`), D_URL);
      const denied = page.locator('[data-testid="asked-question"][data-state="denied"]');
      assert.match(await denied.getByTestId('form-fold-bar').innerText(), /^Denied\s/);
      await denied.getByTestId('form-fold-bar').click();
      assert.equal(await denied.locator('.opt.sel').count(), 0);
      assert.equal((await denied.getByTestId('asked-denied').innerText()).trim(), 'Denied: Not now, ask me tomorrow');
      if (process.env.LONGHALL_OFFLINE_SHOTS && tool === 'claude') { await answered.scrollIntoViewIfNeeded(); await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${engine}-answered-form.png`), fullPage: false }); }
      assert.deepEqual(caught, []);
      await ctx.close();
    }
  });

  // 0.23.12: a menu of the terminal (/mcp, /model) takes the keyboard in the panel: arrows, Enter and Esc go to the
  // terminal like the buttons do, and the banner holds the focus so a key press is not lost
  await step(engine, 'terminal menu: arrow keys, Enter and Esc from the keyboard (0.23.12)', async () => {
    const dialog = { kind: 'menu', id: 'menu-1', baseId: 'menu-b', question: 'sample-server', text: 'MCP server\nStatus: connected', options: [],
      rows: [{ label: 'View tools', selected: true }, { label: 'Reconnect', selected: false }, { label: 'Back', selected: false }],
      keys: [{ key: 'Enter', label: 'select' }, { key: 'Escape', label: 'go back' }], footer: 'Enter to select · Esc to go back' };
    const { page, ctx, caught } = await open(browser, { perms: [], sess: session({ state: 'waiting', dialog }) });
    const card = page.getByTestId('tui-dialog');
    await card.waitFor({ timeout: 20000 });
    assert.equal(await card.getAttribute('data-keys'), '1');
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'tui-dialog', null, { timeout: 5000 });
    const sentKeys = () => caught.filter(c => /\/dialog$/.test(c.path)).map(c => c.body.keys);
    for (const k of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape']) {
      const n = sentKeys().length;
      await page.keyboard.press(k);
      await page.waitForFunction(() => !document.querySelector('[data-testid="tui-dialog"] .spinner'), null, { timeout: 5000 });
      for (let i = 0; i < 40 && sentKeys().length === n; i++) await page.waitForTimeout(50);
    }
    assert.deepEqual(sentKeys(), [['Down'], ['Up'], ['Enter'], ['Escape']]);
    assert.ok(caught.every(c => c.body?.dialogId === 'menu-1'));
    // a letter or a digit is not a terminal key here
    await page.keyboard.press('x'); await page.keyboard.press('1'); await page.waitForTimeout(300);
    assert.equal(sentKeys().length, 4);
    await ctx.close();
    // a dialog with numbered options (a permission request, a question) is never answered from the keyboard
    const ask = { kind: 'question', id: 'q-1', baseId: 'q-b', question: 'Proceed?', text: '', rows: [], keys: [], footer: 'Esc to cancel',
      options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }] };
    const second = await open(browser, { perms: [], sess: session({ state: 'waiting', dialog: ask }) });
    const card2 = second.page.getByTestId('tui-dialog');
    await card2.waitFor({ timeout: 20000 });
    assert.equal(await card2.getAttribute('data-keys'), '0');
    for (const k of ['1', 'Enter', 'Escape', 'ArrowDown']) await second.page.keyboard.press(k);
    await second.page.waitForTimeout(400);
    assert.deepEqual(second.caught, []);
    await second.ctx.close();
  });

  await step(engine, 'phone view: a link opens a tab and does not tick the option', async () => {
    const st = { perms: [request('r-phone-' + engine)], sess: session() };
    const { page, ctx, caught } = await open(browser, st, '/mobile', { viewport: { width: 390, height: 800 } });
    await page.locator('.mobile-tabs button', { hasText: /waiting/i }).click({ timeout: 15000 });
    const card = page.locator('article.phone-card').first();
    await card.waitFor({ timeout: 5000 });
    await opensTab(ctx, card.locator(`legend a[href="${Q_URL}"]`), Q_URL);
    await opensTab(ctx, card.locator(`label a[href="${D_URL}"]`), D_URL);
    assert.equal(await card.locator('input[type="radio"]:checked').count(), 0, 'nothing ticked');
    assert.deepEqual(caught, []);
    await ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
