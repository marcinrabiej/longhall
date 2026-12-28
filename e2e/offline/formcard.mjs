// Offline panel test of the question / permission card (0.18.12) - no hub, no agent, no real sessions:
// the built panel (web/dist) is served from a local port, and its REST API and live connection are answered by this
// script (made-up machine, session and requests; every answer the panel sends is caught here). Runs headless in
// Chromium and WebKit (Safari's engine, as in the Mac app).
//
//   cd web && npm run build && cd ../e2e && node offline/formcard.mjs            (playwright from e2e/node_modules)
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js node offline/formcard.mjs   (another Playwright install)
//   LONGHALL_OFFLINE_BROWSERS=chromium node offline/formcard.mjs                  (one engine)
//
// Covers: dictation as a composition (Chromium: a real IME composition through CDP; WebKit: marked text that is not in
// the value, as macOS dictation leaves it) - no placeholder under the text, "Send answer" on; one text field per question
// that wraps and grows, and text in it is the answer (allow, never a denial), a form with a question left open goes with
// "(not answered)" (0.27.9); Close form closes a question card in one click (0.27.7); the
// typed text survives a reload; the card stays until the hub confirms (an error keeps it and the text); a decision
// Claude Code did not take shows the terminal dialog with a warning and the reason, and "Reject and send" sends Esc
// and then the reason as a message; a long form scrolled to the bottom stays there (0.18.19).
// C2 (0.23.4): the status line stays under a docked question form and a permission prompt; a model picked while a
// question waits on a machine with "answer-on-model" becomes a pending choice ("Answer on <model>", no settings request)
// and is sent with the answers; INTERRUPT_FAILED keeps the form, resent-same-model says so, ANSWER_NOT_SENT puts the
// message into the input box; without the feature the change is queued as before with "applies when this turn ends".
// LONGHALL_OFFLINE_SHOTS_C2=/dir saves c2-session-answer-on-model.png.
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
const SID = 'e2e00000-0000-4000-8000-000000000200';
const now = () => new Date().toISOString();
const ASK = { questions: [{ question: 'Example Ltd asks for a refund of $18 - refund and cancel now?', header: 'Refund', multiSelect: false,
  options: [{ label: 'Yes, refund and cancel (Recommended)', description: 'Refund in the payment system, cancel, a short confirmation mail.' }, { label: 'No, try to keep them', description: 'A mail offering help first.' }] }] };
const request = (id, toolName = 'AskUserQuestion', toolInput = ASK) => ({ id, sessionId: SID, event: 'PermissionRequest', toolName, toolInput, suggestions: null, permissionMode: 'default', cwd: '/tmp/e2e', lead: null, createdAt: now(), expiresAt: new Date(Date.now() + 3600e3).toISOString() });
const session = (patch = {}) => ({ sessionId: SID, tool: 'claude', name: 'e2e-formcard', cwd: '/tmp/e2e', kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'permission', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null, ...patch });
const machine = (perms, sess, features = [], over = {}) => ({ name: M, status: over.status || 'online', since: Date.now(), lastError: null, info: { version: '0.23.15', protocol: 3, features, tools: { codex: { installed: true, enabled: true } }, ...over.info }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/tmp/e2e', name: 'e2e', configured: true, sessions: [sess] }], permissions: perms });

/** A page with the made-up hub: `state` is what the hub has; `caught` the panel's writes. */
async function open(browser, st) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-GB', colorScheme: 'light' });
  const page = await ctx.newPage();
  const caught = [];
  let wsPeer = null;
  const push = () => wsPeer?.send(JSON.stringify({ type: 'machine', machine: machine(st.perms, st.sess, st.features, st.over) }));
  await page.routeWebSocket(/\/api\/ws/, ws => {
    wsPeer = ws;
    ws.onMessage(m => st.onWs?.(JSON.parse(String(m)), ws)); // what the panel sends on the live connection (0.29.8: deltas, resync)
    ws.send(JSON.stringify({ type: 'hello', tree: [machine(st.perms, st.sess, st.features, st.over)] }));
  });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.18.12' });
    // 0.26.4: the panel's activity reports (phones stay quiet meanwhile) are not answers
    if (url.pathname === '/api/desk/active') return json(200, { ok: true });
    if (st.agyModels && /\/antigravity\/models$/.test(url.pathname)) { st.agyCalls = (st.agyCalls || 0) + 1; return json(200, { installed: true, models: st.agyModels.map(id => ({ id, displayName: id })), error: null }); }
    if (/\/codex\/models$/.test(url.pathname)) return json(200, { models: [{ id: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', isDefault: true, hidden: false, defaultEffort: 'high', efforts: ['low', 'high'] }] });
    if (st.usage && url.pathname.endsWith('/usage')) return json(200, st.usage);
    if (st.picture && url.pathname.endsWith('/upload')) return json(200, { path: '/fixture/upload.png' });
    if (st.picture && url.pathname.endsWith('/image')) return route.fulfill({ contentType: 'image/png', body: Buffer.from(st.picture, 'base64') });
    let m;
    if ((m = /\/permissions\/([^/]+)\/respond$/.exec(url.pathname)) && r.method() === 'POST') {
      caught.push({ kind: 'respond', id: m[1], body });
      if (st.respondDelay) await new Promise(res => setTimeout(res, st.respondDelay));
      if (body?.model && st.onModel) { const [status, x] = st.onModel(body); return json(status, x); }
      if (st.respondFails) return json(502, { error: { code: 'OFFLINE', message: 'the agent did not answer' } });
      return json(200, { ok: true, id: m[1] }); // the card goes only with the hub's next snapshot (st.confirm)
    }
    if (/\/sessions\/[^/]+\/dialog$/.test(url.pathname) && r.method() === 'POST') { caught.push({ kind: 'dialog', body }); st.sess = { ...st.sess, dialog: null, expiredRequest: null }; setTimeout(push, 50); return json(200, { ok: true, closed: true, keys: body?.keys }); }
    if (/\/sessions\/[^/]+\/send$/.test(url.pathname) && r.method() === 'POST') {
      caught.push({ kind: 'send', body });
      if (st.sendDelay) await new Promise(res => setTimeout(res, st.sendDelay));
      if (st.sendFails) return json(502, { error: { code: 'OFFLINE', message: 'the agent did not answer' } });
      return json(200, st.sendResult || { ok: true });
    }
    if (/\/sessions\/[^/]+\/set$/.test(url.pathname) && r.method() === 'POST') { caught.push({ kind: 'set', body }); return json(200, { ok: true, queued: true, pendingSet: { changes: Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'confirm')) } }); }
    if (r.method() !== 'GET') { caught.push({ kind: 'other', path: url.pathname, body }); return json(200, { ok: true }); }
    if (/\/history/.test(url.pathname)) return json(200, { openQuestions: st.openQuestions, totalLines: st.totalLines, entries: st.history || [], from: 0, total: st.history?.length || 0, done: true });
    if (url.searchParams.get('skills') === '1') return json(200, st.skillView);
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: st.pins || [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { messages: st.inbox || [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, st.sess);
    // anything else this test does not need: "not found" (the panel shows such parts as unavailable)
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`);
  return { page, ctx, caught, push, event: ev => wsPeer.send(JSON.stringify(ev)), confirm: id => { st.perms = st.perms.filter(p => p.id !== id); push(); } };
}

const card = page => page.locator('.perm[data-perm]');
const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null; // a directory: screenshots of the card states
const shot = async (page, engine, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${engine}-${name}.png`) }); };
const other = page => card(page).locator('textarea.other-ans[data-other-answer]');
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

/** Dictation in progress: Chromium - a real IME composition; WebKit - marked text outside the value (macOS dictation). */
async function dictate(page, engine, text) {
  const el = other(page);
  await el.click();
  if (engine === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    return;
  }
  await el.evaluate((t, text) => {
    t.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
    t.dispatchEvent(new CompositionEvent('compositionupdate', { data: text }));
  }, text);
}

const SAY = 'Może przeczytajmy jeszcze raz. Tak naprawdę. Bo tego nie widzę';
const LONG = 'Najpierw wyjaśnij mi dokładnie, o co chodzi w zadaniu i czego oczekuje, bo z opisu nic nie wynika. '.repeat(4);

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, '0.29.8: machine changes as deltas - one on the held revision shows, one on another revision asks for the whole node, the next delta applies again', async () => {
    const sent = [];
    const named = name => machine([], session({ state: 'idle', name }));
    const st = { perms: [], sess: session({ state: 'idle' }), onWs: (m, ws) => {
      sent.push(m.type);
      if (m.type === 'deltas') ws.send(JSON.stringify({ type: 'deltas', revs: { [M]: 1 } }));
      if (m.type === 'resync') ws.send(JSON.stringify({ type: 'machine', machine: named('after-resync'), rev: 9 }));
    } };
    const { page, ctx, event } = await open(browser, st);
    try {
      const title = page.getByTestId('session-title');
      await title.waitFor();
      for (let i = 0; i < 50 && !sent.includes('deltas'); i++) await page.waitForTimeout(100);
      assert.ok(sent.includes('deltas'), 'the panel opts in to deltas after the hello');
      const delta = (name, base, rev) => { const { dirs, ...node } = named(name); event({ type: 'machine.delta', name: M, base, rev, node, dirs: { [dirs[0].path]: dirs[0] } }); };
      delta('renamed-by-delta', 1, 2);
      await page.waitForFunction(() => document.querySelector('[data-testid="session-title"]')?.textContent?.includes('renamed-by-delta'));
      delta('must-not-show', 7, 8); // not the revision the panel holds
      await page.waitForFunction(() => document.querySelector('[data-testid="session-title"]')?.textContent?.includes('after-resync'));
      assert.equal(sent.filter(t => t === 'resync').length, 1, 'one resync');
      delta('delta-after-resync', 9, 10);
      await page.waitForFunction(() => document.querySelector('[data-testid="session-title"]')?.textContent?.includes('delta-after-resync'));
    } finally { await ctx.close(); }
  });

  for (const [tool, managed] of [['claude', true], ['codex', true], ['antigravity', true], ['codex', false]]) {
    await step(engine, `rename from the session title: ${tool}, managed=${managed}`, async () => {
      const st = { perms: [], features: ['codex-rename'], sess: session({ tool, managed, writable: managed, state: 'idle' }) };
      const { page, ctx, caught } = await open(browser, st);
      try {
        await page.getByTestId('session-title').click();
        await page.getByTestId('name-input').fill('New display name');
        const path = '/api/machines/' + M + '/sessions/' + SID + (managed ? '/rename' : '/label');
        const sent = page.waitForResponse(r => new URL(r.url()).pathname === path);
        await page.getByTestId('name-apply').click();
        await sent;
        assert.equal(caught.find(c => c.path === path)?.body.name, 'New display name');
      } finally { await ctx.close(); }
    });
  }

  for (const tool of ['claude', 'codex', 'antigravity']) {
    await step(engine, `pinned successor after Clear and reconnect: ${tool}`, async () => {
      const st = { perms: [], sess: session({ tool, name: 'Before Clear', state: 'idle' }), pins: [M + '/' + SID] };
      const { ctx, page, push, event } = await open(browser, st);
      try {
        const pinned = page.getByTestId('pinned');
        await pinned.getByText('Before Clear').waitFor();
        const next = SID.slice(0, -2) + '88';
        st.pins = [M + '/' + next];
        st.sess = { ...st.sess, sessionId: next, name: 'After Clear', cleared: { from: SID, pending: false } };
        event({ type: 'pins', pins: st.pins });
        push();
        await pinned.getByText('After Clear').waitFor();
        assert.equal(await pinned.getByText('Before Clear').count(), 0);
        await page.reload();
        await pinned.getByText('After Clear').waitFor();
      } finally { await ctx.close(); }
    });
    await step(engine, `skill copy, conflict and trace evidence: ${tool}`, async () => {
      const sha = 'ab'.repeat(32);
      const copy = { id: 'example/guide', name: 'guide', directory: '/project/skills/guide', files: ['SKILL.md', 'references/list.md'],
        scope: 'project', delivery: tool === 'claude' ? 'plugin' : 'file', hash: sha, skipped: ['Version conflict with another copy'] };
      const st = { perms: [], sess: session({ tool, state: 'idle' }), features: ['session-skills'],
        skillView: { snapshot: { tool, at: now(), phase: 'resume', skills: [copy], notes: [] }, evidence: [{ directory: copy.directory, file: 'references/list.md', line: 7, callId: 'read' }], inspected: 9 } };
      const { ctx, page } = await open(browser, st);
      try {
        await page.getByTestId('session-title').waitFor();
        if (!await page.getByTestId('session-panel').isVisible()) await page.getByTestId('toggle-panel').click();
        const skills = page.getByTestId('session-skills');
        await skills.getByRole('button').click();
        await skills.getByText('example/guide', { exact: false }).click();
        await skills.getByText(sha).waitFor();
        await skills.getByText('Version conflict with another copy').waitFor();
        await skills.getByText('Trace line 7').waitFor();
      } finally { await ctx.close(); }
    });
  }

  const usageSamples = {
    claude: { tokens: { in: 8, out: 4, cr: 2, cw5: 0, cw1h: 0 }, main: { models: [] }, subagents: { models: [] }, luBy: {} },
    codex: { codex: { total: { total: 14, input: 10, output: 4, cachedInput: 2 } } },
    antigravity: { agy: { tokens: { total: 14, output: 4, cacheRead: 2 } } },
  };
  for (const [tool, usage] of Object.entries(usageSamples)) {
    await step(engine, `shared session usage metrics: ${tool}`, async () => {
      const { ctx, page } = await open(browser, { perms: [], sess: session({ tool, state: 'idle' }), usage });
      try {
        await page.getByTestId('session-title').waitFor();
        if (!await page.getByTestId('session-panel').isVisible()) await page.getByTestId('toggle-panel').click();
        const tiles = page.getByTestId('usage').locator('.stat-grid .stat');
        await tiles.first().filter({ hasText: '14' }).waitFor();
        assert.deepEqual((await tiles.locator('.k').allTextContents()).slice(0, 4), ['tokens total', 'output', 'cache read', 'USD']);
        assert.deepEqual((await tiles.locator('.v').allTextContents()).slice(0, 3), ['14', '4', '2']);
      } finally { await ctx.close(); }
    });
  }

  await step(engine, 'a) dictation: no placeholder under the text, Send answer on while the dictated text is composed; one text field, no reply field, no Deny', async () => {
    const st = { perms: [request('r-dict-' + engine)], sess: session() };
    const { page, ctx } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    await dictate(page, engine, SAY);
    await page.waitForTimeout(500);
    const s = await other(page).evaluate(t => ({ ph: t.placeholder, shown: t.matches(':placeholder-shown'), composing: t.dataset.composing }));
    assert.equal(s.ph, '', 'placeholder removed while composing');
    assert.equal(s.composing, '1');
    assert.equal(await page.getByTestId('ask-send').isEnabled(), true, 'Send answer is on while the dictated text is composed');
    // 0.27.9: one way to answer - no second text field, no "Send reply", no Deny on a question card
    for (const id of ['perm-deny-open', 'deny-reason', 'deny-confirm', 'deny-warn']) assert.equal(await page.getByTestId(id).count(), 0, `no ${id}`);
    assert.equal(await card(page).locator('textarea').count(), 1, 'one text field');
    await ctx.close();
  });

  await step(engine, 'b) the answer field wraps and grows; its placeholder says Enter sends', async () => {
    const st = { perms: [request('r-grow-' + engine)], sess: session() };
    const { page, ctx } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    assert.match(await other(page).getAttribute('placeholder'), /^Or answer in your own words \(Enter sends/);
    const h0 = await other(page).evaluate(t => t.getBoundingClientRect().height);
    await other(page).fill(LONG);
    await page.waitForTimeout(200);
    const o = await other(page).evaluate(t => ({ h: t.getBoundingClientRect().height, sw: t.scrollWidth, cw: t.clientWidth }));
    assert.ok(o.h > h0 * 2, `Other grows (${h0} -> ${o.h})`);
    assert.ok(o.sw <= o.cw + 1, 'Other wraps (no horizontal overflow)');
    await shot(page, engine, 'other-grows');
    await ctx.close();
  });

  await step(engine, 'c) text in the answer field is the answer: Enter sends it as an answer (allow), never a denial; Shift+Enter is a new line', async () => {
    const st = { perms: [request('r-own-' + engine)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    await card(page).locator('.opt').first().click();
    await other(page).click();
    await page.keyboard.type('All five thousand went');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('as a present.');
    await page.waitForTimeout(100);
    assert.equal(caught.length, 0, 'Shift+Enter sent nothing');
    await shot(page, engine, 'own-words');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    assert.equal(caught.length, 1);
    assert.equal(caught[0].body.decision, 'allow', 'an answer, not a denial');
    assert.deepEqual(caught[0].body.answers, ['All five thousand went\nas a present.'], 'the own words replace the picked option');
    assert.equal(caught[0].body.ui.via, 'enter');
    await ctx.close();
  });

  await step(engine, 'c1) two questions, one answered: Send answer goes, the other one as "(not answered)" (said under the buttons); Enter on an option waits for both', async () => {
    const TWO = { questions: [ASK.questions[0], { question: 'Mail the customer now?', header: 'Mail', multiSelect: false, options: [{ label: 'Yes', description: 'Now.' }, { label: 'Later', description: 'Tomorrow.' }] }] };
    const st = { perms: [request('r-two-' + engine, 'AskUserQuestion', TWO)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    await other(page).first().waitFor({ timeout: 15000 });
    assert.equal(await page.getByTestId('ask-send').isEnabled(), false, 'nothing answered: off');
    const opt = card(page).locator('.opt').first();
    await opt.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    assert.equal(caught.length, 0, 'Enter on an option with question 2 open sends nothing');
    assert.equal(await page.getByTestId('ask-send').isEnabled(), true, 'one answered: on');
    assert.match(await page.getByTestId('ask-partial').innerText(), /Question 2 is not answered: it goes as "\(not answered\)"/);
    await page.getByTestId('ask-send').click();
    await page.waitForTimeout(400);
    assert.equal(caught.length, 1);
    assert.equal(caught[0].body.decision, 'allow');
    assert.deepEqual(caught[0].body.answers, ['Yes, refund and cancel (Recommended)', '(not answered)']);
    await ctx.close();
  });

  await step(engine, '0.28.0: a mail to approve in the option previews is quoted once above the options - headers, paragraphs, a list, line breaks; the options refer to it', async () => {
    const MAIL = 'Do: jordan@example.com\nBCC: contact-group@example.com\nTemat: Re: Support Request\n\nHello Jordan,\n\nthank you for the detailed report. We found the cause and it is on our side: https://status.example.test/10240\n\n- Messenger: fixed today\n- WhatsApp: next week\n\nBest regards\nAlex\nAcme';
    const FORM = { questions: [{ question: 'Ticket #1234: send this reply?', header: 'Reply', multiSelect: false, options: [
      { label: 'Send, keep open (Recommended)', description: 'The reply goes out with BCC.', preview: MAIL }, { label: 'Send and resolve', description: 'The ticket is resolved.', preview: MAIL }, { label: 'Not yet', description: 'Nothing goes out.' }] }] };
    const st = { perms: [request('r-mail-' + engine, 'AskUserQuestion', FORM)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    const q = card(page).getByTestId('msg-quote');
    await q.waitFor({ timeout: 15000 });
    assert.equal(await q.count(), 1, 'quoted once');
    assert.equal(await card(page).locator('.opts [data-testid="msg-quote"]').count(), 0, 'above the options, not inside one');
    assert.deepEqual(await q.locator('dt').allInnerTexts(), ['Do', 'BCC', 'Temat']);
    assert.deepEqual(await q.locator('dd').allInnerTexts(), ['jordan@example.com', 'contact-group@example.com', 'Re: Support Request']);
    assert.equal(await q.locator('.msg-body p').count(), 3, 'paragraphs');
    assert.deepEqual(await q.locator('.msg-body li').allInnerTexts(), ['Messenger: fixed today', 'WhatsApp: next week']);
    // WebKit's innerText folds pre-line breaks into spaces: the source text and the rendered height tell instead
    const sig = await q.locator('.msg-body p').last().evaluate(e => ({ ws: getComputedStyle(e).whiteSpace, text: e.textContent, lines: Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)) }));
    assert.deepEqual(sig, { ws: 'pre-line', text: 'Best regards\nAlex\nAcme', lines: 3 }, 'the signature keeps its three lines, no gaps');
    assert.equal(await card(page).getByTestId('opt-preview-quoted').count(), 2);
    // a link in the quoted mail opens a new tab without window.opener and picks nothing
    const link = q.locator('a[href="https://status.example.test/10240"]');
    assert.deepEqual(await link.evaluate(a => ({ t: a.target, r: a.rel, inButton: !!a.closest('button') })), { t: '_blank', r: 'noreferrer noopener', inButton: false });
    await ctx.route('https://status.example.test/**', r => r.fulfill({ status: 200, body: 'ok' }));
    const [tab] = await Promise.all([ctx.waitForEvent('page'), link.click()]);
    await tab.close();
    assert.equal(await card(page).locator('.opt.sel').count(), 0, 'the link picked nothing');
    assert.deepEqual(caught, [], 'the link sent nothing');
    assert.equal(await card(page).getByTestId('opt-preview').count(), 0, 'no raw monospace copy');
    assert.equal(await q.evaluate(e => getComputedStyle(e).fontFamily.includes('mono')), false);
    await shot(page, engine, 'mail-quote');
    await card(page).locator('.opt').nth(1).click();
    await page.getByTestId('ask-send').click();
    await page.waitForTimeout(400);
    assert.deepEqual(caught[0]?.body.answers, ['Send and resolve']);
    await ctx.close();
  });

  await step(engine, 'c2) Close form closes a question card in one click; Claude is told to wait for the next message', async () => {
    const st = { perms: [request('r-close-' + engine)], sess: session() };
    const { page, ctx, caught } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    await page.getByTestId('ask-close').click();
    await page.waitForTimeout(400);
    assert.equal(caught.length, 1, 'one click sent it');
    assert.equal(caught[0].body.decision, 'deny');
    assert.match(caught[0].body.message, /^The user closed this form in the Longhall panel without answering\. Do not ask it again now: wait for their next message\.$/);
    await ctx.close();
  });

  await step(engine, 'd) typed text survives a reload; the card stays until the hub confirms; an error keeps the text', async () => {
    const id = 'r-keep-' + engine;
    const st = { perms: [request(id)], sess: session(), respondFails: true };
    const { page, ctx, caught, confirm } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    await other(page).fill(SAY);
    await page.waitForTimeout(150);
    await page.reload();
    await other(page).waitFor({ timeout: 15000 });
    assert.equal(await other(page).inputValue(), SAY, 'Other answer restored after the reload');
    await page.getByTestId('ask-send').click();
    await page.waitForTimeout(500);
    assert.equal(caught.length, 1);
    assert.equal(await card(page).count(), 1, 'the hub refused: the card stays');
    assert.equal(await other(page).inputValue(), SAY);
    assert.match(await page.locator('.toast, [data-testid=toast]').first().innerText(), /Error|answer/i);
    st.respondFails = false;
    await page.getByTestId('ask-send').click();
    await page.waitForTimeout(400);
    assert.equal(caught.length, 2);
    assert.equal(await card(page).count(), 1, 'answered, but the hub has not dropped it yet: still shown');
    confirm(id);
    await card(page).waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await page.evaluate(k => localStorage.getItem(k), `longhall-card-draft:${M}/${id}`), null, 'draft cleared after the confirmation');
    await ctx.close();
  });

  await step(engine, 'e) a long form scrolled to the bottom stays there: idle, picking the last option, typing into the last Other', async () => {
    const preview = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the preview text for this option.`).join('\n');
    const BIG = { questions: Array.from({ length: 4 }, (_, q) => ({ question: `Question ${q + 1}: which variant?`, header: `Q${q + 1}`, multiSelect: false,
      options: [0, 1, 2].map(o => ({ label: `Variant ${q + 1}.${o + 1}`, description: 'What happens after this choice.', preview })) })) };
    const st = { perms: [request('r-long-' + engine, 'AskUserQuestion', BIG)], sess: session() };
    const { page, ctx, push } = await open(browser, st);
    await other(page).first().waitFor({ timeout: 15000 });
    const last = other(page).last();
    // the hub's snapshots keep coming (new session and request objects), as in a live panel
    const live = setInterval(() => { st.sess = { ...st.sess, lastActivity: now(), eventAt: now() }; st.perms = st.perms.map(p => ({ ...p })); push(); }, 300);
    // the element that scrolls the card
    const scroller = await last.evaluateHandle(t => { for (let p = t.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p; } return document.scrollingElement; });
    const gap = () => scroller.evaluate(p => Math.round(p.scrollHeight - p.clientHeight - p.scrollTop));
    await scroller.evaluate(p => { p.scrollTop = p.scrollHeight; });
    await page.waitForTimeout(80);
    assert.ok((await scroller.evaluate(p => p.scrollHeight - p.clientHeight)) > 200, 'the form is taller than the view');
    assert.ok(await gap() <= 2, 'at the bottom');
    await page.waitForTimeout(1500);
    assert.ok(await gap() <= 2, `idle: still at the bottom (gap ${await gap()})`);
    await card(page).locator('.q').last().locator('.opt').last().click();
    await page.waitForTimeout(800);
    assert.ok(await gap() <= 2, `picking the last option: still at the bottom (gap ${await gap()})`);
    await last.click();
    await page.keyboard.type('a short answer');
    await page.waitForTimeout(800);
    assert.ok(await gap() <= 2, `typing into the last Other: still at the bottom (gap ${await gap()})`);
    const box = await last.boundingBox(), view = await scroller.evaluate(p => p === document.scrollingElement ? { top: 0, bottom: innerHeight } : p.getBoundingClientRect());
    assert.ok(box.y + box.height <= view.bottom + 1, 'the last Other field is in view, not under the bottom edge');
    await shot(page, engine, 'long-form-bottom');
    clearInterval(live);
    await ctx.close();
  });

  await step(engine, 'f) long previews, a small window, the wheel over the card: the bottom of the form stays reachable', async () => {
    const big = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: a long line of preview text that wraps in the option, like a whole document shown for approval.`).join('\n');
    const FORM = { questions: [
      { question: 'First: save the new text?', header: 'Text', multiSelect: false, options: [{ label: 'Save (Recommended)', description: 'Writes the file.', preview: big }, { label: 'Not yet', description: 'Nothing is written.' }] },
      { question: 'Second: add the rule?', header: 'Rule', multiSelect: false, options: [{ label: 'Add (Recommended)', description: 'Adds one line.', preview: big.slice(0, 600) }, { label: 'Do not add', description: 'No change.' }] },
    ] };
    const st = { perms: [request('r-wheel-' + engine, 'AskUserQuestion', FORM)], sess: session() };
    const { page, ctx, push } = await open(browser, st);
    await page.setViewportSize({ width: 1100, height: 720 });
    const live = setInterval(() => { st.sess = { ...st.sess, lastActivity: now() }; st.perms = st.perms.map(p => ({ ...p })); push(); }, 400);
    await other(page).first().waitFor({ timeout: 15000 });
    const body = card(page).locator('.perm-body');
    const gap = () => body.evaluate(p => Math.round(p.scrollHeight - p.clientHeight - p.scrollTop));
    // the wheel over the gaps between options (not over a preview), as far as it goes
    const bb = await body.boundingBox();
    await page.mouse.move(bb.x + 6, bb.y + bb.height / 2);
    for (let i = 0; i < 40 && await gap() > 2; i++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(40); }
    assert.ok(await gap() <= 2, `the wheel reaches the bottom (gap ${await gap()})`);
    await page.waitForTimeout(1200);
    assert.ok(await gap() <= 2, `idle at the bottom (gap ${await gap()})`);
    const q2 = card(page).locator('.q').last();
    await q2.locator('.opt').last().click();
    await page.waitForTimeout(600);
    assert.ok(await gap() <= 2, `after picking the last option (gap ${await gap()})`);
    // a person clicks the part of the option they see (Playwright's click would scroll the option's top into view)
    const ob = await q2.locator('.opt').first().boundingBox(), vb = await body.boundingBox();
    const y = Math.min(ob.y + ob.height, vb.y + vb.height) - 8;
    assert.ok(y > vb.y && y > ob.y, 'part of the option is in view');
    await page.mouse.click(ob.x + 30, y);
    await page.waitForTimeout(600);
    assert.equal(await q2.locator('.opt').first().getAttribute('aria-pressed'), 'true', 'picked');
    assert.ok(await gap() <= 2, `after picking an option with a preview (gap ${await gap()})`);
    await other(page).last().click();
    await page.keyboard.type('x');
    await page.waitForTimeout(600);
    assert.ok(await gap() <= 2, `after typing into the last Other (gap ${await gap()})`);
    await shot(page, engine, 'wheel-bottom');
    clearInterval(live);
    // the request missing from one snapshot (a flicker) and back: the card is built again - the position stays
    const keep = st.perms;
    st.perms = []; push();
    await page.waitForTimeout(150);
    st.perms = keep.map(p => ({ ...p })); push();
    await card(page).locator('.perm-body').waitFor();
    await page.waitForTimeout(400);
    assert.ok(await gap() <= 2, `after the card is built again (gap ${await gap()})`);
    // folded and opened again (display none in between): the position stays
    await page.getByTestId('dock-fold').click();
    await page.waitForTimeout(150);
    await page.getByTestId('dock-mini').locator('.dock-mini-main').click();
    await page.waitForTimeout(400);
    assert.ok(await gap() <= 2, `after folding and opening the form (gap ${await gap()})`);
    await ctx.close();
  });

  await step(engine, 'f2) a long "Other answer" keeps its end in view while it is typed (0.23.8)', async () => {
    const FORM = { questions: [{ question: 'Send the draft?', header: 'Draft', multiSelect: false, options: [{ label: 'Send (Recommended)', description: 'Sends it.' }, { label: 'Not yet', description: 'Nothing is sent.' }] }] };
    const st = { perms: [request('r-long-' + engine, 'AskUserQuestion', FORM)], sess: session() };
    const { page, ctx, push } = await open(browser, st);
    await page.setViewportSize({ width: 1100, height: 620 });
    const live = setInterval(() => { st.sess = { ...st.sess, lastActivity: now() }; st.perms = st.perms.map(p => ({ ...p })); push(); }, 400);
    await other(page).first().waitFor({ timeout: 15000 });
    const body = card(page).locator('.perm-body');
    // how far the end of the field is below the visible part of the form's body (0 or less: in view)
    const hidden = () => other(page).first().evaluate(el => { const b = el.closest('.perm-body').getBoundingClientRect(), r = el.getBoundingClientRect(); return Math.round(r.bottom - b.bottom); });
    await other(page).first().click();
    const line = 'A long dictated answer that goes on and on, wraps over several lines and makes the field taller than the form. ';
    for (let i = 0; i < 14; i++) { await page.keyboard.type(line, { delay: 0 }); await page.waitForTimeout(60); }
    assert.ok(await body.evaluate(p => p.scrollHeight > p.clientHeight + 40), 'the answer made the form taller than its body');
    assert.ok(await hidden() <= 2, `the end of the field is in view after typing (hidden ${await hidden()} px)`);
    await page.waitForTimeout(1300);
    assert.ok(await hidden() <= 2, `and stays in view while idle (hidden ${await hidden()} px)`);
    await page.keyboard.type(line);
    await page.waitForTimeout(500);
    assert.ok(await hidden() <= 2, `and after more text (hidden ${await hidden()} px)`);
    // scrolled up by hand to read the question: the position is kept while nothing is typed
    await body.evaluate(p => { p.scrollTop = 0; });
    await page.waitForTimeout(1300);
    assert.equal(await body.evaluate(p => p.scrollTop), 0, 'a position chosen by hand is kept while idle');
    await shot(page, engine, 'long-other');
    clearInterval(live);
    await ctx.close();
  });

  // 0.26.1: an image in "Other answer" - pasted or added with the small button in the field's corner (the field keeps
  // its width), uploaded to the session's machine; the field shows the text, a thumbnail shows the image, and the
  // answer names the file after the text
  await step(engine, 'h) an image in "Other answer": the button sits in the field, a thumbnail, the answer names the file (0.26.1)', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const st = { perms: [request('r-img-' + engine)], sess: session(), picture: png };
    const { page, ctx, caught } = await open(browser, st);
    await other(page).waitFor({ timeout: 15000 });
    const field = await other(page).boundingBox(), button = await card(page).getByTestId('other-image').boundingBox();
    assert.ok(button.x > field.x && button.x + button.width <= field.x + field.width + 1 && button.y + button.height <= field.y + field.height + 1, 'the button is inside the field');
    await other(page).fill('Like this, but darker');
    await card(page).locator('input[type=file]').setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await card(page).getByTestId('other-thumbs').locator('img').waitFor({ timeout: 5000 });
    assert.equal(await other(page).inputValue(), 'Like this, but darker', 'the field shows only the text');
    await shot(page, engine, 'other-image');
    await page.getByTestId('ask-send').click();
    for (let i = 0; i < 40 && !caught.some(c => c.kind === 'respond'); i++) await page.waitForTimeout(50);
    assert.deepEqual(caught.find(c => c.kind === 'respond').body.answers, ['Like this, but darker\nAttached image: "/fixture/upload.png" (open it to see it)']);
    await ctx.close();
  });

  await step(engine, 'g) the message box empties at once on Enter while the hub answers; a refused send puts the text back', async () => {
    const st = { perms: [], sess: session({ state: 'idle' }), sendDelay: 1500 };
    const { page, ctx, caught } = await open(browser, st);
    const box = page.locator('textarea[data-session-key]').first();
    await box.waitFor({ timeout: 15000 });
    await box.click();
    await page.keyboard.type('Check the Hotres prices');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(250);
    assert.equal(caught.filter(c => c.kind === 'send').length, 1, 'sent');
    assert.equal(await box.inputValue(), '', 'empty while the hub has not answered yet');
    await page.waitForTimeout(1600);
    assert.equal(await box.inputValue(), '');
    st.sendFails = true; st.sendDelay = 300;
    await box.click();
    await page.keyboard.type('Second message');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    assert.equal(await box.inputValue(), '');
    await page.waitForTimeout(700);
    assert.equal(await box.inputValue(), 'Second message', 'refused: the text is back');
    await ctx.close();
  });

  await step(engine, 'A) a decision Claude Code did not take: warning with the reason; Reject sends Esc, then the reason', async () => {
    const reason = 'Explain to the hotel why the integration helps: guests can check availability.\n\nAnswers picked in the Longhall form before Deny (the user did not send them as the answer; ask again if unsure):\n- "Send the mail?": Not yet';
    const dialog = { kind: 'question', id: 'dlg1', baseId: 'dlg1', question: 'Send the win-back mail to Example Ltd?', text: '☐ Mail', footer: 'Enter to select · Esc to cancel',
      options: [{ key: '1', label: 'Send', selected: true }, { key: '2', label: 'Not yet', selected: false }, { key: '3', label: 'Type something.', selected: false, needsText: true }] };
    const exp = { ...request('r-lost'), toolInput: { questions: [{ question: 'Send the win-back mail to Example Ltd?', header: 'Mail', multiSelect: false, options: [{ label: 'Send' }, { label: 'Not yet' }] }] },
      expiredAt: now(), by: 'unapplied', unapplied: { decision: 'deny', message: reason, answers: null, at: now() } };
    const st = { perms: [], sess: session({ dialog, expiredRequest: exp }) };
    const { page, ctx, caught } = await open(browser, st);
    const warn = page.getByTestId('unapplied');
    await warn.waitFor({ timeout: 15000 });
    assert.match(await warn.innerText(), /Claude Code did not take the decision sent from Longhall/);
    assert.equal(await page.getByTestId('unapplied-text').innerText(), reason);
    assert.equal(await page.getByTestId('expired-request').count(), 0, 'not shown as a plain expiry');
    await shot(page, engine, 'unapplied');
    await page.getByTestId('unapplied-reject').click();
    await page.waitForTimeout(800);
    assert.deepEqual(caught.map(c => c.kind), ['dialog', 'send']);
    assert.deepEqual(caught[0].body.keys, ['Escape']);
    assert.equal(caught[0].body.dialogId, 'dlg1');
    assert.equal(caught[1].body.text, reason);
    await ctx.close();
  });


  // ---------- 0.23.4 (C2): the status line under a docked form, answer a question on another model ----------
  const C2SHOTS = process.env.LONGHALL_OFFLINE_SHOTS_C2 || null;
  const c2shot = async (page, name) => { if (C2SHOTS && engine === 'chromium') await page.screenshot({ path: join(C2SHOTS, `c2-${name}.png`) }); };
  const foot = page => page.getByTestId('session-foot-docked');
  const pickIn = async (page, chip, v) => { await foot(page).getByTestId(chip).click(); await foot(page).getByTestId(`${chip}-${v}`).click(); };
  const ON_MODEL = ['answer-on-model', 'set-queue'];
  const STEPS = [{ step: 'interrupt', ok: true }, { step: 'idle', ok: true }, { step: 'model', ok: true }, { step: 'message', ok: true }];

  await step(engine, 'C2) the status line stays visible under a question form and under a permission prompt; no input box', async () => {
    const st = { perms: [request('r-foot-' + engine)], sess: session(), features: ON_MODEL };
    const { page, ctx } = await open(browser, st);
    await foot(page).waitFor({ timeout: 15000 });
    assert.match(await foot(page).innerText(), new RegExp(`${M}[\\s\\S]*/tmp/e2e`));
    assert.equal(await foot(page).getByTestId('chip-model').isVisible(), true);
    assert.equal(await foot(page).getByTestId('chip-effort').isVisible(), true);
    assert.equal(await page.getByTestId('composer-slot').isVisible(), false, 'the input box is not shown');
    assert.equal(await page.locator('.composer textarea:visible').count(), 0);
    await ctx.close();
    const st2 = { perms: [request('r-bash2-' + engine, 'Bash', { command: 'ls', description: 'list' })], sess: session(), features: ON_MODEL };
    const o = await open(browser, st2);
    await foot(o.page).waitFor({ timeout: 15000 });
    assert.match(await foot(o.page).innerText(), new RegExp(M));
    // a permission prompt: the model menu is queued as today, with the note
    await pickIn(o.page, 'chip-model', 'fable');
    for (let i = 0; i < 40 && !o.caught.some(c => c.kind === 'set'); i++) await o.page.waitForTimeout(50);
    assert.deepEqual(o.caught.filter(c => c.kind === 'set').map(c => c.body.model), ['fable']);
    assert.equal(await o.page.getByTestId('form-model-pending').count(), 0);
    assert.equal(await foot(o.page).getByTestId('foot-queued-note').innerText(), 'a change applies when this turn ends');
    await o.ctx.close();
  });

  await step(engine, 'C2) answer on another model: the pending choice, the label, no settings request; cancel; submit sends the model', async () => {
    const st = { perms: [request('r-aom-' + engine)], sess: session({ configuredModel: 'opus', model: 'claude-opus-5-5' }), features: ON_MODEL, respondDelay: 1800,
      onModel: () => [200, { ok: true, mode: 'resent', model: 'fable', steps: STEPS }] };
    const { page, ctx, caught } = await open(browser, st);
    await foot(page).waitFor({ timeout: 15000 });
    assert.equal(await page.getByTestId('ask-send').innerText(), 'Send answer');
    await pickIn(page, 'chip-model', 'fable');
    assert.match(await foot(page).getByTestId('form-model-pending').innerText(), /^Opus -> Fable, when you answer\s*cancel\s*$/);
    assert.equal(await page.getByTestId('ask-send').innerText(), 'Answer on Fable');
    assert.match(await page.getByTestId('form-answer-on-model').innerText(), /The turn is interrupted, the model is switched for this session, and your answers are sent as a message\./);
    assert.equal(await foot(page).getByTestId('foot-queued-note').innerText(), 'effort, mode: applies when this turn ends');
    // effort keeps the queued change
    await pickIn(page, 'chip-effort', 'max');
    for (let i = 0; i < 40 && !caught.some(c => c.kind === 'set'); i++) await page.waitForTimeout(50);
    assert.deepEqual(caught.filter(c => c.kind === 'set').map(c => c.body), [{ effort: 'max', confirm: false }], 'only the effort is sent as a settings change');
    // cancel and pick again
    await foot(page).getByTestId('form-model-pending-cancel').click();
    assert.equal(await page.getByTestId('form-model-pending').count(), 0);
    assert.equal(await page.getByTestId('ask-send').innerText(), 'Send answer');
    await pickIn(page, 'chip-model', 'fable');
    await card(page).locator('.opt').first().click();
    await c2shot(page, 'session-answer-on-model');
    await page.getByTestId('ask-send').click();
    await page.getByTestId('form-answer-progress').getByText('Interrupting…').waitFor();
    await page.locator('.toast').getByText(/^Answered on Fable/).waitFor({ timeout: 10000 });
    const r = caught.filter(c => c.kind === 'respond');
    assert.equal(r.length, 1);
    assert.deepEqual({ ...r[0].body, ui: undefined }, { decision: 'allow', answers: ['Yes, refund and cancel (Recommended)'], ui: undefined, model: 'fable' });
    assert.equal(caught.filter(c => c.kind === 'set').length, 1, 'no settings request for the model');
    await ctx.close();
  });

  await step(engine, 'C2) answer on another model fails: interrupt refused keeps the form, the model not switched, the answers not sent go to the input box', async () => {
    // 409 INTERRUPT_FAILED
    let st = { perms: [request('r-f1-' + engine)], sess: session({ configuredModel: 'opus' }), features: ON_MODEL,
      onModel: () => [409, { error: { code: 'INTERRUPT_FAILED', message: 'the session did not stop the turn' } }] };
    let o = await open(browser, st);
    await foot(o.page).waitFor({ timeout: 15000 });
    await pickIn(o.page, 'chip-model', 'fable');
    await card(o.page).locator('.opt').first().click();
    await o.page.getByTestId('ask-send').click();
    await o.page.getByTestId('form-answer-error').getByText(/the session did not stop the turn/).waitFor();
    assert.equal(await card(o.page).count(), 1, 'the form stays open');
    assert.equal(await o.page.getByTestId('ask-send').innerText(), 'Answer on Fable', 'the choice stays to try again');
    await o.ctx.close();
    // resent-same-model
    st = { perms: [request('r-f2-' + engine)], sess: session({ configuredModel: 'opus' }), features: ON_MODEL,
      onModel: () => [200, { ok: true, mode: 'resent-same-model', model: 'opus', steps: [{ step: 'interrupt', ok: true }, { step: 'idle', ok: true }, { step: 'model', ok: false, detail: 'needs a restart' }, { step: 'message', ok: true }] }] };
    o = await open(browser, st);
    await foot(o.page).waitFor({ timeout: 15000 });
    await pickIn(o.page, 'chip-model', 'fable');
    await card(o.page).locator('.opt').first().click();
    await o.page.getByTestId('ask-send').click();
    await o.page.locator('.toast').getByText(/The model could not be switched to Fable \(needs a restart\): your answers were sent on the current model\./).waitFor({ timeout: 10000 });
    await o.ctx.close();
    // 502 ANSWER_NOT_SENT: the composed message lands in the input box, which opens
    const MSG = 'Answers to your questions (the turn was interrupted to switch the model; continue from here):\n1. Example Ltd asks for a refund of $18 - refund and cancel now?\n   Answer: Yes, refund and cancel (Recommended)';
    st = { perms: [request('r-f3-' + engine)], sess: session({ configuredModel: 'opus' }), features: ON_MODEL,
      onModel: () => [502, { error: { code: 'ANSWER_NOT_SENT', message: 'the message was not delivered', data: { message: MSG } } }] };
    o = await open(browser, st);
    await foot(o.page).waitFor({ timeout: 15000 });
    await pickIn(o.page, 'chip-model', 'fable');
    await card(o.page).locator('.opt').first().click();
    await o.page.getByTestId('ask-send').click();
    await o.page.getByTestId('form-answer-error').getByText(/They are in the input box below/).waitFor();
    const ta = o.page.locator('[data-testid="composer-slot"] .composer textarea');
    await ta.waitFor({ state: 'visible' });
    for (let i = 0; i < 40 && (await ta.inputValue()) !== MSG; i++) await o.page.waitForTimeout(50);
    assert.equal(await ta.inputValue(), MSG);
    await o.ctx.close();
  });

  await step(engine, 'C2) without the agent feature: the model change is queued as today, with the note; the answer has no model', async () => {
    const st = { perms: [request('r-old-' + engine)], sess: session({ configuredModel: 'opus' }), features: ['set-queue'] };
    const { page, ctx, caught } = await open(browser, st);
    await foot(page).waitFor({ timeout: 15000 });
    await pickIn(page, 'chip-model', 'fable');
    for (let i = 0; i < 40 && !caught.some(c => c.kind === 'set'); i++) await page.waitForTimeout(50);
    assert.deepEqual(caught.filter(c => c.kind === 'set').map(c => c.body), [{ model: 'fable', confirm: false }]);
    assert.equal(await page.getByTestId('form-model-pending').count(), 0);
    assert.equal(await page.getByTestId('form-answer-on-model').count(), 0);
    assert.equal(await page.getByTestId('ask-send').innerText(), 'Send answer');
    assert.equal(await foot(page).getByTestId('foot-queued-note').innerText(), 'a change applies when this turn ends');
    await card(page).locator('.opt').first().click();
    await page.getByTestId('ask-send').click();
    for (let i = 0; i < 40 && !caught.some(c => c.kind === 'respond'); i++) await page.waitForTimeout(50);
    assert.equal('model' in caught.find(c => c.kind === 'respond').body, false);
    await ctx.close();
  });

  await step(engine, 'Codex paste becomes one message with expandable thumbnails, including after reload', async () => {
    const st = { perms: [], features: ['codex-images'], sess: session({ tool: 'codex', writable: true, managed: true, state: 'idle', codex: { owner: 'longhall' } }),
      picture: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGioAAAAASUVORK5CYII=', sendResult: { turnId: 't' }, history: [] };
    const { ctx, page, event } = await open(browser, st);
    try {
      const box = page.getByTestId('codex-composer');
      const text = 'Compare these screenshots';
      await box.locator('textarea').fill(text);
      await box.evaluate((el, png) => {
        const data = new DataTransfer();
        for (let i = 0; i < 4; i++) data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'sample' + i + '.png', { type: 'image/png' }));
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: data }));
      }, st.picture);
      await box.getByAltText('Attached image').nth(3).waitFor();
      await box.locator('textarea').press('Enter');
      const pending = page.getByTestId('pending-msg');
      await pending.getByText('accepted as a new turn').waitFor();
      assert.equal(await pending.locator('img').count(), 4);
      const entry = { line: 1, type: 'user', rawType: 'response_item:message', timestamp: now(),
        blocks: [{ kind: 'text', text }, ...[0, 1, 2, 3].map(n => ({ kind: 'image', n, mediaType: 'image/png' }))] };
      st.history.push(entry);
      event({ type: 'transcript.entry', machine: M, sessionId: SID, entry });
      await pending.waitFor({ state: 'detached' });
      await page.locator('.bubble .img-thumb').nth(3).click();
      await page.getByTestId('lightbox-close').click();
      await page.reload();
      await page.locator('.bubble .img-thumb').nth(3).waitFor();
      assert.equal(await page.getByText(text, { exact: true }).count(), 1);
    } finally { await ctx.close(); }
  });

  await step(engine, 'Antigravity decision: Allow once on the card sends it at once, without a second confirmation (0.23.29)', async () => {
    const dialog = { id: 'agy-d1', kind: 'permission', question: 'Run this command?', text: 'Requesting permission for:\n   git status', options: [{ key: '1', label: 'Yes, run command', num: 1, selected: true }, { key: '4', label: 'No, cancel', num: 4 }] };
    const st = { perms: [], sess: session({ tool: 'antigravity', state: 'permission', dialog, agy: { conversationId: 'c', permissionChoices: [{ decision: 'yes', key: '1', label: 'Yes, run command' }, { decision: 'no', key: '4', label: 'No, cancel' }] } }) };
    const { page, ctx, caught } = await open(browser, st);
    try {
      await page.getByTestId('agy-allow-once').click();
      for (let i = 0; i < 40 && !caught.some(x => /agy-decision$/.test(x.path || '')); i++) await page.waitForTimeout(50);
      const sent = caught.find(x => /agy-decision$/.test(x.path || ''));
      assert.ok(sent, 'the decision is sent by the click on the card');
      assert.deepEqual([sent.body.dialogId, sent.body.decision], ['agy-d1', 'yes']);
      assert.equal(await page.getByRole('dialog').count(), 0, 'no confirmation window');
    } finally { await ctx.close(); }
  });

  await step(engine, 'sidebar dots: an empty ring at rest and while working, filled green when finished unseen; opening the session marks it seen (0.23.32)', async () => {
    const st = { perms: [], sess: session({ state: 'working' }) };
    const { page, ctx, caught, push } = await open(browser, st);
    try {
      const dot = page.locator(`.sess[data-session="${SID}"] [data-testid="seen-dot"]`).first();
      const look = () => dot.evaluate(el => { const c = getComputedStyle(el); return [c.backgroundColor, parseFloat(c.borderTopWidth) > 0, c.animationName]; });
      await dot.waitFor();
      await page.waitForFunction(() => document.documentElement.classList.contains('anim-ok'));
      assert.equal(JSON.stringify(await look()), JSON.stringify(['rgba(0, 0, 0, 0)', true, 'pulse']));
      await page.evaluate(() => { document.hasFocus = () => false; location.hash = '#/board'; });
      st.sess = { ...st.sess, state: 'idle', unseen: true }; push();
      await page.locator('[data-testid="seen-dot"][data-unseen="1"]').first().waitFor();
      const filled = await look();
      assert.notEqual(filled[0], 'rgba(0, 0, 0, 0)'); assert.equal(filled[2], 'none');
      await page.locator(`.sess[data-session="${SID}"]`).first().click();
      await page.waitForTimeout(300);
      assert.ok(!caught.some(x => x.path === '/api/seen'), 'a window without focus does not mark it');
      await page.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); });
      for (let i = 0; i < 40 && !caught.some(x => x.path === '/api/seen'); i++) await page.waitForTimeout(50);
      assert.equal(caught.find(x => x.path === '/api/seen').body.sessionId, SID);
      st.sess = { ...st.sess, unseen: undefined }; push();
      await page.waitForTimeout(200);
      assert.equal((await look())[0], 'rgba(0, 0, 0, 0)');
    } finally { await ctx.close(); }
  });

  await step(engine, 'a background shell of an idle session shows as in progress: tree, conversation, input box (0.23.35)', async () => {
    const shell = { kind: 'shell', name: 'shell', label: '', elapsed: null, elapsedSec: null, tokens: null };
    const st = { perms: [], sess: session({ state: 'idle', background: [shell, shell] }) };
    const { page, ctx, push } = await open(browser, st);
    try {
      const row = page.locator(`.sess[data-session="${SID}"]`).first();
      assert.equal(await row.getByTestId('sess-bg').getAttribute('title'), 'in the background: 2 shells');
      await page.waitForFunction(() => document.documentElement.classList.contains('anim-ok'));
      assert.equal(await row.getByTestId('seen-dot').evaluate(e => getComputedStyle(e).animationName), 'pulse');
      assert.match(await page.getByTestId('background-row').innerText(), /Running in the background: 2 shells/);
      assert.match(await page.getByTestId('background-work').innerText(), /2 shells in the background/);
      assert.equal(await page.getByTestId('send-btn').getAttribute('data-working'), '1');
      st.sess = { ...st.sess, background: undefined }; push();
      await page.getByTestId('background-row').waitFor({ state: 'detached' });
      assert.equal(await row.getByTestId('sess-bg').count(), 0);
      assert.equal(await row.getByTestId('seen-dot').evaluate(e => getComputedStyle(e).animationName), 'none');
    } finally { await ctx.close(); }
  });

  await step(engine, 'clicking the open session in the tree never asks for a name; the row menu still renames (0.23.33)', async () => {
    const st = { perms: [], sess: session({ state: 'idle' }) };
    const { page, ctx } = await open(browser, st);
    try {
      const row = page.locator(`.sess[data-session="${SID}"]`).first();
      await row.click();
      await page.locator(`.sess.active[data-session="${SID}"]`).first().waitFor();
      await row.click();
      await row.dblclick();
      await page.waitForTimeout(400);
      assert.equal(await page.getByRole('dialog').count(), 0, 'no rename dialog');
      await row.click({ button: 'right' });
      await page.getByTestId('menu-rename').click();
      await page.getByRole('dialog').getByText('Rename session').first().waitFor();
    } finally { await ctx.close(); }
  });

  await step(engine, 'New Codex session accepts full access and never ask', async () => {
    const st = { perms: [], sess: session({ state: 'idle' }), features: ['codex'] };
    const { page, ctx, caught } = await open(browser, st);
    await page.getByTestId('new-session-dir').first().click({ force: true });
    await page.getByTestId('ns-tool').selectOption('codex');
    await page.getByTestId('ns-codex-model').selectOption('gpt-6.2-astra');
    assert.equal(await page.getByTestId('ns-codex-sandbox').inputValue(), 'danger-full-access');
    assert.equal(await page.getByTestId('ns-codex-approval').inputValue(), 'never');
    await page.getByRole('button', { name: 'Start Codex thread', exact: true }).click();
    await page.waitForTimeout(200);
    const write = caught.find(x => x.kind === 'other' && /\/sessions$/.test(x.path));
    assert.ok(write, 'the dialog submits the request');
    assert.equal(write.body.recipe.sandbox, 'danger-full-access');
    assert.equal(write.body.recipe.approvalPolicy, 'never');
    assert.equal(write.body.recipe.model, 'gpt-6.2-astra');
    assert.equal(write.body.recipe.effort, 'high');
    await ctx.close();
  });

  await step(engine, 'New Antigravity session keeps the picked model and tool when the machine blinks offline and the list refreshes (0.23.28)', async () => {
    const agyInfo = { protocol: 7, tools: { codex: { installed: true, enabled: true }, antigravity: { installed: true, cli: { installed: true, enabled: true } } } };
    const st = { perms: [], sess: session({ state: 'idle' }), features: ['codex'], over: { info: agyInfo },
      agyModels: ['gemini-4-neon-high', 'gemini-4-neon-low', 'gemini-3.8-flash-low', 'gemini-4-argon-medium'] };
    const { page, ctx, caught, push } = await open(browser, st);
    try {
      await page.getByTestId('new-session-dir').first().click({ force: true });
      await page.getByTestId('ns-tool').selectOption('antigravity');
      await page.locator('[data-testid="ns-agy-model"] option[value="gemini-4-neon-high"]').waitFor({ state: 'attached' });
      await page.getByTestId('ns-agy-model').selectOption('gemini-4-neon-high');
      // the agent restarts: the machine goes offline, comes back, and its fresh `agy models` lists fewer models
      st.over = { status: 'offline', info: agyInfo }; push(); await page.waitForTimeout(300);
      st.agyModels = ['gemini-3.8-flash-low', 'gemini-3.8-flash-medium', 'gemini-4-argon-medium'];
      st.over = { info: agyInfo }; push();
      for (let i = 0; i < 40 && st.agyCalls < 2; i++) await page.waitForTimeout(50);
      await page.waitForTimeout(300);
      assert.equal(st.agyCalls, 2, 'the list was fetched again');
      assert.equal(await page.getByTestId('ns-tool').inputValue(), 'antigravity', 'the tool stays');
      assert.equal(await page.getByTestId('ns-agy-model').inputValue(), 'gemini-4-neon-high', 'the picked model stays');
      await page.getByRole('button', { name: 'Start Antigravity session', exact: true }).click();
      for (let i = 0; i < 40 && !caught.some(x => x.kind === 'other' && /\/sessions$/.test(x.path)); i++) await page.waitForTimeout(50);
      assert.equal(caught.find(x => x.kind === 'other' && /\/sessions$/.test(x.path)).body.recipe.model, 'gemini-4-neon-high');
    } finally { await ctx.close(); }
  });

  await step(engine, 'Codex restart replaces an open form in the main view and survives reopening the panel', async () => {
    const question = { kind: 'async_question', id: 'before-restart', questions: [{ title: 'Continue the task?', options: ['Continue', 'Wait'] }] };
    const st = { perms: [], features: ['codex-control'], sess: session({ tool: 'codex', state: 'idle', codex: { owner: 'longhall', openQuestionCount: 1 } }),
      history: [{ type: 'assistant', blocks: [question], line: 1, uuid: 'question', rawType: 'event_msg', timestamp: now() }] };
    const { page, ctx, push, caught } = await open(browser, st);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    try {
      await page.route('**/sessions/*/restart', async route => {
        await gate;
        await route.fulfill({ status: 409, json: { error: { code: 'STATE', message: 'Restart timed out' } } });
      });
      const form = page.locator('[data-testid=async-question]:visible');
      await form.getByText('Wait', { exact: true }).click();
      await page.getByTestId('session-more').click();
      await page.getByTestId('restart').click();
      await page.getByRole('dialog').getByRole('button', { name: 'Restart', exact: true }).click();
      const progress = page.locator('.conv-col [role=status]').filter({ hasText: 'Restarting Codex' });
      await progress.waitFor();
      assert.equal(await page.locator('.sv-head .badge').innerText(), 'Restarting');
      assert.equal(await form.count(), 0);
      assert.equal(await page.getByTestId('sess-waiting').count(), 0);
      assert.equal(await page.getByTestId('clear').isDisabled(), true);
      await page.getByTestId('toggle-panel').click();
      push(); // an older machine snapshot cannot cancel the local request
      await page.locator('[data-state=restarting] .time').first().getByText('Restarting').waitFor();
      assert.equal(await progress.isVisible(), true);
      await page.getByTestId('toggle-panel').click();
      assert.equal(await page.getByTestId('clear').isDisabled(), true);
      release();
      await page.locator('.toast').getByText('Restart failed: Restart timed out').waitFor();
      await progress.waitFor({ state: 'hidden' });
      assert.equal(await form.getByTestId('ask-send').isEnabled(), true, 'the unsent choice survives');
      assert.equal(await page.getByTestId('clear').isEnabled(), true);

      st.sess.codex.restarting = true; st.sess.state = 'working';
      await page.reload(); // hello, with no request in this browser
      await progress.waitFor();
      assert.equal(await page.getByTestId('clear').isDisabled(), true);
      await page.evaluate(() => { location.hash = '#/'; });
      await page.locator('.ov-recent .ov-row').filter({ hasText: 'Restarting' }).click();
      await progress.waitFor();
      st.sess.codex.restarting = false; st.sess.state = 'idle'; push();
      await progress.waitFor({ state: 'hidden' });
      await form.waitFor();
      assert.equal(await page.getByTestId('clear').isEnabled(), true);
      assert.equal(caught.filter(x => x.kind === 'respond' || x.kind === 'send').length, 0);
    } finally { release(); await ctx.close(); }
  });

  await step(engine, 'Codex async form Deny sends the reason once and survives reload', async () => {
    const q = { kind: 'async_question', id: 'async-deny-' + engine, questions: [{ title: 'Deploy this version?', options: ['Deploy', 'Wait'] }] };
    const history = [{ type: 'assistant', blocks: [q], line: 1, uuid: 'q-entry', parentUuid: null, rawType: 'event_msg', timestamp: now(), isSidechain: false }];
    const st = { perms: [], sess: session({ tool: 'codex', state: 'working', codex: { owner: 'longhall', openQuestionCount: 1 } }), history };
    const { page, ctx, caught, push } = await open(browser, st);
    await page.getByTestId('sess-waiting').first().waitFor({ state: 'attached' });
    assert.match(await page.getByTestId('nav-waiting').innerText(), /1/);
    const box = page.locator('[data-testid=async-question]:visible');
    await box.getByTestId('perm-deny-open').click();
    await box.getByTestId('deny-reason').fill('Fix the scope first');
    await box.getByTestId('deny-confirm').click();
    await page.waitForTimeout(200);
    const sent = caught.filter(x => x.kind === 'send');
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /user declined/);
    st.sess.codex.openQuestionCount = 0; push();
    await page.getByTestId('sess-waiting').first().waitFor({ state: 'detached' });
    assert.match(sent[0].body.text, /Fix the scope first/);
    assert.equal(sent[0].body.force, true);
    await page.reload();
    await page.waitForTimeout(500);
    assert.equal(await page.getByTestId('deny-confirm').count(), 0);
    assert.equal(caught.filter(x => x.kind === 'send').length, 1);
    await ctx.close();
  });

  await step(engine, 'the waiting mark opens a Codex question older than the visible history', async () => {
    const q = { kind: 'async_question', id: 'older-' + engine, questions: [{ title: 'An earlier decision?', options: ['Proceed', 'Defer'] }] };
    const st = { perms: [], sess: session({ tool: 'codex', state: 'working', codex: { owner: 'longhall', openQuestionCount: 1 } }),
      history: [{ type: 'assistant', blocks: [{ kind: 'text', text: 'Latest turn' }], line: 300, uuid: 'latest', rawType: 'message', timestamp: now() }],
      openQuestions: [q], totalLines: 300 };
    const { page, ctx, caught } = await open(browser, st);
    await page.getByTestId('sess-waiting').first().waitFor({ state: 'attached' });
    const box = page.locator('[data-testid=async-question]:visible');
    await box.getByText(q.questions[0].title).waitFor();
    await box.getByText('Defer', { exact: true }).click();
    await box.getByTestId('ask-send').click();
    await box.getByText(/Accepted for a new Codex turn/).waitFor();
    assert.match(caught.find(x => x.kind === 'send').body.text, /Answer: Defer/);
    await ctx.close();
  });

  await step(engine, 'queued form tracks cancellation and delivery without replay', async () => {
    const q = { kind: 'async_question', id: 'queue-' + engine, questions: [{ title: 'Proceed?', options: ['Yes', 'Later'] }] };
    const st = { perms: [], sess: session({ tool: 'codex', state: 'idle', codex: { owner: 'longhall', openQuestionCount: 1 } }),
      history: [{ type: 'assistant', blocks: [q], line: 1, uuid: q.id, rawType: 'event_msg', timestamp: now() }],
      sendResult: { queued: true, inboxId: 123 }, inbox: [{ id: 123, status: 'queued', actor: 'web:e2e', text: 'test answer', createdAt: now() }] };
    const { page, ctx, caught } = await open(browser, st);
    const box = page.locator('[data-testid=async-question]:visible');
    await box.getByText('Later', { exact: true }).click();
    await box.getByTestId('ask-send').click();
    await box.getByText(/Queued on the hub/).waitFor();
    st.inbox[0].status = 'cancelled';
    await box.getByText(/Delivery cancelled/).waitFor();
    st.sendResult.inboxId = 124;
    st.inbox = [{ id: 124, status: 'delivered', actor: 'web:e2e', text: 'test answer', createdAt: now() }];
    await box.getByTestId('ask-send').click();
    await box.getByText('Delivered to Codex.').waitFor();
    assert.equal(caught.filter(x => x.kind === 'send').length, 2);
    await ctx.close();
  });

  await step(engine, 'Codex native questions and MCP elicitation are answered explicitly', async () => {
    const q = { ...request('cx-question-' + engine), event: 'CodexInput' };
    const st = { perms: [q], sess: { ...session(), tool: 'codex', codex: { owner: 'longhall' } } };
    const { page, ctx, caught, push } = await open(browser, st);
    await other(page).fill('Use the updated role');
    await page.getByTestId('ask-send').click();
    await page.waitForTimeout(150);
    assert.deepEqual(caught.find(x => x.kind === 'respond').body.answers, ['Use the updated role']);
    st.perms = [{ ...q, id: 'cx-mcp-' + engine, event: 'CodexElicitation', toolName: 'mcp:drive', toolInput: { mode: 'form', message: 'Allow this request?', requested_schema: { type: 'object', properties: { confirmed: { type: 'boolean', title: 'Confirm request' } }, required: ['confirmed'] } } }];
    push();
    const card = page.getByTestId('codex-elicitation');
    await card.waitFor();
    assert.equal(caught.filter(x => x.kind === 'respond').length, 1, 'MCP is not auto-declined or auto-approved');
    await card.locator('select').selectOption('true');
    await card.getByRole('button', { name: 'Send answer' }).click();
    await page.waitForTimeout(150);
    assert.deepEqual(caught.filter(x => x.kind === 'respond').at(-1).body, { decision: 'allow', updatedInput: { confirmed: true } });
    await ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
