// Offline panel test of the bulk actions (0.27.1): "Deploy all" and "Approve all" at the top of the Armory, Accept in
// the proposal list, routines awaiting approval on top with "Approve all", and the links on Waiting for you. No hub,
// no agent: the built panel (web/dist) with made-up answers from this script, which records every POST body. Headless
// in Chromium and WebKit with their own profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/bulk.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js LONGHALL_OFFLINE_BROWSERS=chromium node offline/bulk.mjs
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

const err = (status, code, message, data) => [status, { error: { code, message, ...(data ? { data } : {}) } }];
const PI = (node, item, action = 'create') => ({ key: `${node}|${item}`, node, item, kind: null, tool: item.startsWith('codex-') ? 'codex' : 'claude', action, path: `~/x/${item}`, libraryKey: null });
const PENDING = () => ({
  at: '2026-12-08T10:00:00Z', count: 3, hash: 'ph1', blocked: null, source: 'bindings', notes: [], branches: [], keys: [],
  items: [PI('mac', 'codex-agent:ai-code-reviewer'), PI('mac', 'skill:release-notes', 'update'), PI('beta', 'skill:release-notes', 'update')],
  nodes: [{ node: 'mac', state: 'ok', count: 2, reason: null, notes: [] }, { node: 'beta', state: 'ok', count: 1, reason: null, notes: [] }, { node: 'pc', state: 'offline', count: 0, reason: 'pc is offline', notes: [] }],
});
const NONE = () => ({ ...PENDING(), count: 0, hash: 'ph0', items: [], nodes: [] });
const PROP = (id, title, status = 'open') => ({ id, title, status, armory: 'personal', actor: 'token', source: 'DD - Sales', at: '2026-12-08T09:00:00Z', reason: null, note: null, decidedBy: null, decidedAt: null, result: null,
  files: [{ path: `skills/s${id}/SKILL.md`, action: 'change', size: 10 }] });
const RT = (id, name, approval = null) => ({
  id, name, kind: 'session', cron: '0 7 * * 1', tz: 'Europe/Warsaw', schedule: 'weekly on Mon at 07:00', template: null, enabled: true, running: 0,
  nextRunAt: '2026-12-14T06:00:00Z', lastRunAt: null, lastResult: null, runs7d: {}, usage7d: null, maxConcurrent: 1, skipIfRunning: true,
  session: { machine: 'mac', cwd: '/Users/x/dev/p', model: null, effort: null, permissionMode: 'auto', skipPermissions: false, allowedTools: [], disallowedTools: [], prompt: { armory: 'personal', path: `routines/${name}.md` } },
  prompt: { armory: 'personal', path: `routines/${name}.md`, sha: null, readAt: null, bytes: null }, approval,
});
const AP = changedAt => ({ pending: true, changedAt, changedBy: 'jarl', fields: ['steps', 'allow rules'], before: null });
const ROUTINES = () => [RT(1, 'alpha-daily'), RT(2, 'beta-weekly', AP('2026-12-08T08:00:00Z')), RT(3, 'gamma-monthly'), RT(4, 'delta-daily', AP('2026-12-08T08:30:00Z'))];

/** The made-up hub: state per test, every non-GET recorded by the router below. */
function hub(st, method, url, body) {
  const p = url.pathname;
  if (p === '/api/armory/library/pending') return [200, st.pending];
  if (p === '/api/armory/library/deploy') {
    if (st.stale) return err(409, 'STALE', 'what a deploy would change is different from the list you reviewed: review it again', { pending: st.pending });
    st.pending = NONE();
    return [200, { ok: true, hash: 'ph1', count: 3, results: [{ node: 'mac', ok: true, applied: 2, error: null, backupDir: null, changes: [], notes: [] }, { node: 'beta', ok: true, applied: 1, error: null, backupDir: null, changes: [], notes: [] }], skipped: [], branches: [], notes: [] }];
  }
  if (p === '/api/armory/proposals') return [200, { proposals: st.proposals.filter(x => url.searchParams.get('status') !== 'open' || x.status === 'open') }];
  let m;
  if ((m = p.match(/^\/api\/armory\/proposals\/(\d+)\/accept$/))) {
    const id = Number(m[1]);
    if (st.conflict.includes(id)) return err(409, 'CONFLICT', `changed in the armory since the proposal: skills/s${id}/SKILL.md - review the diff and accept with force to overwrite`);
    st.proposals = st.proposals.map(x => x.id === id ? { ...x, status: 'accepted' } : x);
    return [200, { ok: true, paths: [`skills/s${id}/SKILL.md`], commit: null }];
  }
  if ((m = p.match(/^\/api\/armory\/proposals\/(\d+)\/supersede$/))) {
    const id = Number(m[1]);
    st.proposals = st.proposals.map(x => x.id === id ? { ...x, status: 'superseded', note: `replaced by #${body?.by}` } : x);
    return [200, { ok: true, id, status: 'superseded', by: body?.by }];
  }
  if ((m = p.match(/^\/api\/armory\/proposals\/(\d+)$/))) {
    const x = st.proposals.find(x => x.id === Number(m[1]));
    return [200, { ...x, available: true, files: st.detail?.[x.id]?.files || [], newer: st.detail?.[x.id]?.newer || [] }];
  }
  if (p === '/api/routines' && method === 'GET') return [200, { routines: st.routines, limit: { pct: 10, source: 'probe', machine: 'mac', at: null, resetsAt: null }, tz: 'Europe/Warsaw' }];
  if ((m = p.match(/^\/api\/routines\/(\d+)\/approve$/))) {
    const id = Number(m[1]);
    const r = st.routines.find(x => x.id === id);
    if (body?.changedAt !== r?.approval?.changedAt) return err(409, 'STALE', 'the routine changed since');
    st.routines = st.routines.map(x => x.id === id ? { ...x, approval: null } : x);
    return [200, { routine: st.routines.find(x => x.id === id) }];
  }
  return null;
}

const OVERVIEW = { armories: [{ name: 'personal', node: 'mac', path: '~/dev/armory', autoCommit: false, source: 'panel', kind: 'personal', title: 'Private', error: null, counts: {}, errors: [] }], nodes: [], tools: [{ id: 'claude', label: 'Claude Code' }], canon: { layers: [], skills: [], mcp: [], settings: [] } };
const state = (x = {}) => ({ pending: PENDING(), proposals: [PROP(1, 'Tighten win-back'), PROP(2, 'New skill acme-board'), PROP(3, 'Rule for mail')], conflict: [3], routines: ROUTINES(), stale: false, ...x });

async function open(browser, st, where, contextOpts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block', ...contextOpts });
  const page = await ctx.newPage();
  const caught = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    const body = r.method() === 'GET' ? null : (r.postDataJSON?.() ?? null);
    if (url.pathname === '/api/desk/active') return json(200, { ok: true });
    if (r.method() !== 'GET') caught.push({ path: url.pathname, body });
    const h = hub(st, r.method(), url, body);
    if (h) return json(h[0], h[1]);
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.27.1' });
    if (url.pathname === '/api/tree') return json(200, { machines: [] });
    if (url.pathname === '/api/settings/display') return json(200, { names: 'norse' });
    if (url.pathname === '/api/armory') return json(200, OVERVIEW);
    if (url.pathname === '/api/armory/pending') return json(200, { nodes: [{ node: 'mac', count: 2, auto: 0, items: [] }, { node: 'beta', count: 1, auto: 0, items: [] }], total: 3, at: new Date().toISOString(), autoDeploy: { enabled: true, intervalSec: 120 } });
    if (url.pathname === '/api/armory/auto-deploy') return json(200, { enabled: true, changedAt: null, changedBy: null, intervalSec: 120, last: [] });
    if (url.pathname === '/api/armory/drift') return json(200, { nodes: [] });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${where}`);
  return { page, ctx, caught, errors };
}

const writes = (caught, re) => caught.filter(c => re.test(c.path));
async function waitWrites(page, caught, re, n) {
  for (let i = 0; i < 100 && writes(caught, re).length < n; i++) await page.waitForTimeout(50);
  assert.equal(writes(caught, re).length, n, `${n} write(s) to ${re}`);
  return writes(caught, re);
}
const confirmBtn = (page, label) => page.locator('.modal').getByRole('button', { name: label, exact: true });
const toasts = page => page.locator('.toast').allInnerTexts();
async function toastMatching(page, re) {
  for (let i = 0; i < 60; i++) { if ((await toasts(page)).some(t => re.test(t))) return; await page.waitForTimeout(50); }
  assert.fail(`no toast matching ${re}: ${JSON.stringify(await toasts(page))}`);
}
const noSideScroll = page => page.evaluate(() => {
  const docW = document.documentElement.clientWidth;
  const p = document.querySelector('.page');
  return document.documentElement.scrollWidth <= docW + 1 && (!p || p.scrollWidth <= p.clientWidth + 1);
});
const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS;
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 14).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'the bar is on every Armory section: deploy line with machines, proposals count, two buttons', async () => {
    const { page, ctx, errors } = await open(browser, state(), '#/armory/deploy');
    const bar = page.getByTestId('armory-actions');
    await bar.waitFor();
    assert.match(await page.getByTestId('aa-deploy').innerText(), /3 changes waiting for deploy on mac, beta/);
    assert.match(await page.getByTestId('aa-proposals').innerText(), /3 proposals waiting for your decision/);
    assert.equal(await page.getByTestId('deploy-all').innerText(), 'Deploy all');
    assert.equal(await page.getByTestId('approve-all-proposals').innerText(), 'Approve all');
    await shot(page, `${engine}-armory-bar`);
    await page.goto(`${BASE}/#/armory/proposals`);
    await page.getByTestId('armory-proposals').waitFor();
    await page.getByTestId('armory-actions').waitFor();
    await page.goto(`${BASE}/#/armory/history`);
    await page.getByTestId('armory-actions').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Deploy all: the dialog lists every machine, Cancel writes nothing, Deploy all posts the reviewed hash', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st, '#/armory/history');
    await page.getByTestId('deploy-all').click();
    const plan = await page.getByTestId('deploy-all-plan').innerText();
    assert.match(plan, /mac\s+2 changes/); assert.match(plan, /beta\s+1 change/);
    assert.match(plan, /agent ai-code-reviewer \(Codex\)/);
    assert.match(plan, /Not deployed: pc: /);
    await shot(page, `${engine}-deploy-dialog`);
    await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(200);
    assert.equal(writes(caught, /library\/deploy/).length, 0);
    await page.getByTestId('deploy-all').click();
    await confirmBtn(page, 'Deploy all').click();
    const [w] = await waitWrites(page, caught, /library\/deploy/, 1);
    assert.deepEqual(w.body, { confirm: true, expectHash: 'ph1' });
    await toastMatching(page, /Deployed to 2 machines/);
    await page.getByTestId('aa-deploy').waitFor({ state: 'detached', timeout: 5000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Deploy all on a list that changed meanwhile: nothing more, the bar says to look again', async () => {
    const { page, ctx, caught, errors } = await open(browser, state({ stale: true }), '#/armory/deploy');
    await page.getByTestId('deploy-all').click();
    await confirmBtn(page, 'Deploy all').click();
    await waitWrites(page, caught, /library\/deploy/, 1);
    await toastMatching(page, /different from the list you reviewed/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Approve all: lists the open proposals, accepts each without force, a conflicting one is left for you', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st, '#/armory/proposals');
    await page.getByTestId('approve-all-proposals').click();
    const plan = await page.getByTestId('approve-all-plan').innerText();
    for (const t of ['#1 Tighten win-back', '#2 New skill acme-board', '#3 Rule for mail']) assert.ok(plan.includes(t), t);
    await confirmBtn(page, 'Approve all').click();
    const ws = await waitWrites(page, caught, /proposals\/\d+\/accept/, 3);
    assert.deepEqual(ws.map(w => w.path), ['/api/armory/proposals/1/accept', '/api/armory/proposals/2/accept', '/api/armory/proposals/3/accept']);
    assert.ok(ws.every(w => !w.body?.force), 'never with force');
    await toastMatching(page, /2 proposals approved, 1 left for you/);
    await toastMatching(page, /#3 Rule for mail: changed in the armory since it was proposed/);
    for (let i = 0; i < 60 && !/1 proposal waiting/.test(await page.getByTestId('aa-proposals').innerText()); i++) await page.waitForTimeout(50);
    assert.match(await page.getByTestId('aa-proposals').innerText(), /1 proposal waiting/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // 0.27.2 (8.12.2026: #63 replaced #62; Approve all accepted #63 and left #62, accepting #62 by hand undid #63)
  const SAME = (id, title) => ({ ...PROP(id, title), armory: 'acme', files: [{ path: 'skills/review-prospects/references/procedura.md', action: 'change' }] });
  await step(engine, 'Approve all with two proposals of one file: accepts the newest, closes the older as replaced', async () => {
    const st = state({ proposals: [SAME(63, 'procedure v2'), SAME(62, 'procedure v1'), PROP(61, 'Routine prompt')], conflict: [] });
    const { page, ctx, caught, errors } = await open(browser, st, '#/armory/proposals');
    assert.match(await page.locator('[data-testid="proposal-row"][data-id="62"]').getByTestId('proposal-row-newer').innerText(), /newer proposal of the same file: #63/);
    await page.getByTestId('approve-all-proposals').click();
    assert.match(await page.getByTestId('approve-all-replaced').innerText(), /#62 procedure v1\s*→ replaced by #63/);
    const plan = await page.getByTestId('approve-all-plan').innerText();
    assert.ok(plan.includes('#63 procedure v2') && plan.includes('#61 Routine prompt'));
    await confirmBtn(page, 'Approve all').click();
    const ws = await waitWrites(page, caught, /proposals\/\d+\/(accept|supersede)/, 3);
    assert.deepEqual(ws.map(w => w.path), ['/api/armory/proposals/61/accept', '/api/armory/proposals/63/accept', '/api/armory/proposals/62/supersede']);
    assert.equal(ws[2].body.by, 63);
    assert.ok(ws.every(w => !w.body?.force), 'never with force');
    await toastMatching(page, /2 proposals approved, 1 closed as replaced by a newer one/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'An older proposal over an accepted newer one: its page names the proposal it would undo, closes it as replaced', async () => {
    const files = [{ path: 'skills/review-prospects/references/procedura.md', action: 'change', conflict: true, changedBy: { id: 63, title: 'procedure v2', decidedAt: new Date().toISOString() }, diff: '--- a\n+++ b\n@@ -1 +1 @@\n-v2\n+v1\n' }];
    const st = state({ proposals: [{ ...SAME(62, 'procedure v1') }], conflict: [62], detail: { 62: { files, newer: [{ id: 63, title: 'procedure v2', status: 'accepted', decidedAt: new Date().toISOString(), paths: [files[0].path] }] } } });
    const { page, ctx, caught, errors } = await open(browser, st, '#/armory/proposals/62');
    await page.getByTestId('proposal-newer').waitFor();
    assert.match(await page.getByTestId('proposal-file-conflict').innerText(), /#63 procedure v2 changed this file .* accepting this one undoes it/s);
    assert.match(await page.getByTestId('proposal-accept').innerText(), /Accept \(undo #63\)/);
    await page.getByTestId('proposal-accept').click();
    assert.match(await page.locator('.modal').innerText(), /Undo proposal #63\?/);
    await page.keyboard.press('Escape');
    await page.getByTestId('proposal-supersede').click();
    await confirmBtn(page, 'Close as replaced by #63').click();
    const ws = await waitWrites(page, caught, /proposals\/62\/(accept|supersede)/, 1);
    assert.deepEqual(ws.map(w => [w.path, w.body.by]), [['/api/armory/proposals/62/supersede', 63]]);
    await toastMatching(page, /Proposal #62 closed as replaced by #63/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Accept in the proposal list: one row accepted; a conflicting one opens its page', async () => {
    const { page, ctx, caught, errors } = await open(browser, state(), '#/armory/proposals');
    const row = id => page.locator(`[data-testid="proposal-row"][data-id="${id}"]`);
    await row(1).getByTestId('proposal-row-accept').click();
    await waitWrites(page, caught, /proposals\/1\/accept/, 1);
    await toastMatching(page, /Proposal #1 accepted/);
    assert.match(page.url(), /#\/armory\/proposals$/, 'the click did not open the row');
    await row(3).getByTestId('proposal-row-accept').click();
    await waitWrites(page, caught, /proposals\/3\/accept/, 1);
    for (let i = 0; i < 60 && !/proposals\/3$/.test(page.url()); i++) await page.waitForTimeout(50);
    assert.match(page.url(), /#\/armory\/proposals\/3$/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'nothing waits: no bar', async () => {
    const { page, ctx, errors } = await open(browser, state({ pending: NONE(), proposals: [] }), '#/armory/proposals');
    await page.getByTestId('armory-page').waitFor();
    await page.waitForTimeout(800);
    assert.equal(await page.getByTestId('armory-actions').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Routines: awaiting approval on top in their order, Approve all posts each changedAt', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st, '#/routines');
    const top = page.getByTestId('routines-awaiting');
    await top.waitFor();
    assert.match(await top.innerText(), /2 routines awaiting your approval/);
    assert.deepEqual(await top.getByTestId('session-routine').evaluateAll(es => es.map(e => e.getAttribute('data-routine'))), ['beta-weekly', 'delta-daily']);
    const rest = await page.locator('[data-testid="session-routine"]').evaluateAll(es => es.filter(e => !e.closest('[data-testid="routines-awaiting"]')).map(e => e.getAttribute('data-routine')));
    assert.deepEqual(rest, ['alpha-daily', 'gamma-monthly']);
    const box = await top.boundingBox(), first = await page.locator('[data-routine="alpha-daily"]').boundingBox();
    assert.ok(box.y < first.y, 'the awaiting box is above the other routines');
    await shot(page, `${engine}-routines`);
    await page.getByTestId('routines-approve-all').click();
    const plan = await page.getByTestId('routines-approve-all-plan').innerText();
    assert.match(plan, /beta-weekly on mac: steps, allow rules \(changed by jarl\)/);
    await shot(page, `${engine}-routines-dialog`);
    await confirmBtn(page, 'Approve all').click();
    const ws = await waitWrites(page, caught, /routines\/\d+\/approve/, 2);
    assert.deepEqual(ws.map(w => [w.path, w.body.changedAt]), [['/api/routines/2/approve', '2026-12-08T08:00:00Z'], ['/api/routines/4/approve', '2026-12-08T08:30:00Z']]);
    await toastMatching(page, /2 routines approved/);
    await top.waitFor({ state: 'detached', timeout: 5000 });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Waiting for you: links to the proposals and the routines awaiting approval', async () => {
    const { page, ctx, errors } = await open(browser, state(), '#/waiting');
    await page.getByTestId('waiting-also').waitFor();
    assert.match(await page.getByTestId('waiting-proposals').innerText(), /3 armory proposals/);
    assert.match(await page.getByTestId('waiting-routines').innerText(), /2 routines awaiting your approval/);
    assert.equal(await page.getByTestId('waiting-routines').getAttribute('href'), '#/routines');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'no sideways scroll at 390 px: Armory bar and routines awaiting approval', async () => {
    const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    let { page, ctx, errors } = await open(browser, state(), '#/armory/proposals', mobile);
    await page.getByTestId('armory-actions').waitFor();
    assert.ok(await noSideScroll(page), 'armory bar');
    const b = await page.getByTestId('deploy-all').boundingBox();
    assert.ok(b.x + b.width <= 391, `Deploy all fits: ${JSON.stringify(b)}`);
    assert.deepEqual(errors, []);
    await ctx.close();
    ({ page, ctx, errors } = await open(browser, state(), '#/routines', mobile));
    await page.getByTestId('routines-awaiting').waitFor();
    assert.ok(await noSideScroll(page), 'routines');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await browser.close();
}
await new Promise(r => server.close(r));
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
process.exit(failed.length ? 1 : 0);
