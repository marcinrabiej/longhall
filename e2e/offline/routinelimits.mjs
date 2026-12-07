// Offline panel test of a routine's usage limits (0.22.0) - no hub, no agent: the built panel (web/dist) is served from
// a local port and its REST API and live connection are answered by this script (one made-up machine, made-up session
// and order routines, made-up plan limits; every write the panel sends is caught here). Runs headless in Chromium and
// WebKit with their own profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/routinelimits.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js node offline/routinelimits.mjs
//   LONGHALL_OFFLINE_BROWSERS=chromium LONGHALL_OFFLINE_SHOTS=/tmp/shots node offline/routinelimits.mjs
//
// Covers: a session routine with only the legacy threshold shows one rule row with its values; "Add limit" picks the
// first unused limit and disables used limits in the other rows; a stop value and the retry hours are saved and the
// exact JSON body is checked (limitRules, limitRetryHours, no limitThresholdPct / limitId); inline validation of stop
// not above skip (save disabled, the section's "to fix" count, the hub's 400 message shown in the save bar); a routine
// with two rules, a pending retry and a stopped_limit run (rows, the pending line, the run label, remove and Add limit
// when every limit is used); the order routine dialog sends the same fields; no horizontal overflow at 390 px;
// screenshots of the Usage limits block (desktop dark, phone).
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

const M = 'studio';
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const WEEK = 'anthropic:week:all', FABLE = 'anthropic:week:fable', FIVE = 'anthropic:5h:all';
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.22.0', features: [], platform: 'darwin' }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: '/Users/ann/dev/shop', name: 'shop', configured: true, sessions: [] }], permissions: [] };
const at = new Date().toISOString();
const limit = (limitId, label, kind, usedPct, group = null) => ({ provider: 'anthropic', account: 'ann@example.com', tool: 'claude', limitId, label, group, models: [], window: { minutes: kind === '5h' ? 300 : 10080, kind }, plan: 'max', order: 0,
  usedPct, resetsAt: null, state: 'ok', value: { usedPct, at, source: { kind: 'probe', machine: M } }, fresh: { at, source: { kind: 'probe', machine: M } }, ageSec: 60, stale: false, readings: 1, machines: [M], last: null });
const LIMITS = { at, probing: [], polledAt: at, defaultLimitId: WEEK, machines: [],
  providers: [{ provider: 'anthropic', label: 'Anthropic', tool: 'claude', probe: { provider: 'anthropic', machine: M, enabled: true, running: false, status: 'ok', error: null, lastRunAt: at, lastOkAt: at, nextAllowedAt: null, why: null },
    limits: [limit(WEEK, 'Current week (all models)', 'week', 62), limit(FABLE, 'Current week (Fable)', 'week', 71), limit(FIVE, 'Current session', '5h', 20)] }] };
const LABEL = { [WEEK]: 'Anthropic: Current week (all models)', [FABLE]: 'Anthropic: Current week (Fable)', [FIVE]: 'Anthropic: Current session' };

/** Local today at hh:mm as ISO (the panel shows today's times as HH:MM). */
const today = (h, m) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const session = { machine: M, cwd: '/Users/ann/dev/shop', model: null, effort: null, permissionMode: 'default', skipPermissions: false, allowedTools: ['Read'], disallowedTools: [],
  prompt: { armory: 'personal', path: 'routines/support-round.md' }, env: {}, pre: null, post: null, postAlways: false, stepTimeoutMin: 15 };
const base = (o) => ({ cron: '30 7 * * 1-5', tz: 'Europe/Warsaw', schedule: 'At 07:30 on weekdays', template: null, kind: 'session', session,
  prompt: { armory: 'personal', path: 'routines/support-round.md', sha: 'abcdef1234', readAt: at, bytes: 12 }, maxAgeHours: null, lastOkAt: null,
  enabled: true, maxConcurrent: 1, skipIfRunning: true, maxRuntimeMin: 30, closeSession: true, test: false, nextRunAt: today(23, 30), lastRunAt: null, lastResult: null, lastOrderId: null,
  createdBy: 'web', createdAt: at, updatedAt: at, approval: null, runs7d: {}, running: 0, usage7d: { orders: 0, runs: 0, lu: 0, usd: 0, pctWeek: 0, pctPerRun: null }, runs: [], orders: [], ...o });
/** an older hub's view: only the legacy threshold, no limitRules */
const legacy = () => base({ id: 7, name: 'support-round', limitThresholdPct: 80, limitId: null });
const RETRY = { tickAt: today(7, 30), nextTryAt: today(9, 30), until: today(13, 30) };
const STOP_REASON = 'weekly limit (Fable) 96% >= stop threshold 95% (probe studio) - turn interrupted, session left open';
const twoRules = () => base({ id: 8, name: 'nightly-report', limitThresholdPct: 85, limitId: null, limitRetryHours: 6, limitRetry: RETRY,
  limitRules: [{ limitId: WEEK, skipAtPct: 85, stopAtPct: null }, { limitId: FABLE, skipAtPct: 80, stopAtPct: 95 }],
  lastRunAt: today(7, 30), lastResult: 'stopped_limit',
  runs: [{ id: 41, at: today(7, 30), trigger: 'cron', result: 'stopped_limit', resultLabel: 'stopped (limit)', reason: STOP_REASON, orderId: null, outcome: null, outcomeAt: null, machine: M, sessionId: 'e2e00000-0000-4000-8000-000000000301',
    startedAt: today(7, 30), endedAt: today(7, 52), promptSha: 'abcdef1234', promptSource: 'file', usage: null, summary: null, steps: null,
    data: { limits: [{ limitId: FABLE, label: 'weekly limit (Fable)', pct: 96, skipAtPct: 80, stopAtPct: 95, source: 'probe', at }] } }] });
const orderRoutine = () => ({ ...base({ id: 9, name: 'morning-report', kind: 'order', session: null, prompt: null, limitThresholdPct: 70, limitId: FABLE, maxRuntimeMin: 60 }),
  template: { title: 'Morning report', brief: 'Report the repository status.', machine: M, cwd: '/Users/ann/dev/shop', role: null, model: null, effort: null, permissionMode: 'default', worktree: null } });

/** A page with the made-up hub; `st.routines` by id, `st.updateFails` a 400 message; `caught` the panel's writes. */
async function open(browser, st, hash, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-GB', colorScheme: 'light', timezoneId: TZ, ...opts });
  const page = await ctx.newPage();
  const caught = [];
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.22.0' });
    if (url.pathname === '/api/limits/all') return json(200, LIMITS);
    if (url.pathname === '/api/armory') return json(200, { armories: [{ name: 'personal', node: M, autoCommit: true }] });
    if (url.pathname === '/api/routines/cron') return json(200, { ok: true, schedule: 'At 07:30 on weekdays', next: [], error: null, tz: 'Europe/Warsaw' });
    if (url.pathname === '/api/routines') return json(200, { routines: Object.values(st.routines), limit: { pct: 62, at, machine: M, resetsAt: null, source: 'probe' }, tz: 'Europe/Warsaw' });
    let m;
    if ((m = /^\/api\/routines\/(\d+)\/update$/.exec(url.pathname)) && r.method() === 'POST') {
      caught.push({ kind: 'update', id: Number(m[1]), body });
      if (st.updateFails) return json(400, { error: { code: 'BAD_REQUEST', message: st.updateFails } });
      const cur = st.routines[m[1]];
      const next = { ...cur, ...body, limitThresholdPct: body.limitRules[0]?.skipAtPct ?? null, limitId: body.limitRules[0]?.limitId === WEEK ? null : body.limitRules[0]?.limitId ?? null };
      st.routines[m[1]] = next;
      return json(200, { routine: next });
    }
    if ((m = /^\/api\/routines\/(\d+)\/prompt$/.exec(url.pathname))) return json(200, { armory: 'personal', path: 'routines/x.md', content: '# Support round\n\nAnswer new tickets.', sha: 'abcdef1234', source: 'file', readAt: at, node: M, online: true, exists: true });
    if ((m = /^\/api\/routines\/(\d+)$/.exec(url.pathname))) return st.routines[m[1]] ? json(200, { routine: st.routines[m[1]] }) : json(404, { error: { code: 'NOT_FOUND', message: 'no routine' } });
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ kind: 'other', path: url.pathname, body }); return json(200, { ok: true }); }
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${hash}`);
  return { page, ctx, caught };
}

const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shotOf = async (loc, engine, name) => { if (SHOTS) await loc.screenshot({ path: join(SHOTS, `${engine}-${name}.png`) }); };
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}
/** Opens the routine page's "Run policies" section (collapsed by default) and waits for the limit rows. */
async function openPolicies(page) {
  await page.getByTestId('routine-page').waitFor({ timeout: 15000 });
  const sec = page.getByTestId('routine-policies');
  if (await sec.getAttribute('data-open') !== '1') await page.getByTestId('routine-policies-toggle').click();
  await page.getByTestId('routine-limits').waitFor();
  // the limit labels arrive with /api/limits/all
  await page.waitForFunction(() => document.querySelector('[data-testid="routine-limit-id-0"]')?.selectedOptions?.[0]?.textContent?.startsWith('Anthropic'));
}
const rowValues = page => page.getByTestId('routine-limit-row').evaluateAll(rows => rows.map(r => [r.querySelector('select').value, r.querySelectorAll('input')[0].value, r.querySelectorAll('input')[1].value]));
const noOverflow = async (page, sel) => {
  const o = await page.evaluate(sel => {
    const docW = document.documentElement.clientWidth;
    const wide = [...document.querySelectorAll(`${sel} *`)].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > docW + 1 || r.left < -1); }).map(e => `${e.tagName}.${e.className}`).slice(0, 5);
    const scroller = document.querySelector('.page');
    return { docW, sw: document.documentElement.scrollWidth, pageSw: scroller.scrollWidth, pageCw: scroller.clientWidth, wide };
  }, sel);
  assert.ok(o.sw <= o.docW + 1, `document ${o.sw} > ${o.docW}`);
  assert.ok(o.pageSw <= o.pageCw + 1, `page ${o.pageSw} > ${o.pageCw}`);
  assert.deepEqual(o.wide, [], 'elements past the edge');
};

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'a) legacy threshold: one rule row; Add limit, a stop value and the retry are saved as limitRules / limitRetryHours only', async () => {
    const st = { routines: { 7: legacy() } };
    const { page, ctx, caught } = await open(browser, st, '#/routines/7');
    await openPolicies(page);
    assert.deepEqual(await rowValues(page), [[WEEK, '80', '']]);
    assert.equal(await page.getByTestId('routine-limit-retry').inputValue(), '');
    assert.equal(await page.getByTestId('routine-limit-retry').getAttribute('placeholder'), 'off');
    assert.equal(await page.getByTestId('routine-limit-stop-0').getAttribute('placeholder'), 'none');
    assert.equal(await page.getByTestId('routine-limit').count(), 0, 'the old single threshold field is gone');
    assert.match(await page.getByTestId('routine-limits').innerText(), /Usage limits[\s\S]*A run is skipped when any limit is at or above its skip value/);
    assert.equal(await page.getByTestId('routine-limit-remove-0').getAttribute('aria-label'), 'Remove limit 1');
    await page.getByTestId('routine-limit-add').click();
    assert.deepEqual(await rowValues(page), [[WEEK, '80', ''], [FABLE, '', '']], 'the first unused limit');
    // a limit used in another row is disabled in this row's list
    assert.deepEqual(await page.getByTestId('routine-limit-id-1').evaluate(s => [...s.options].filter(o => o.disabled).map(o => o.value)), [WEEK]);
    assert.deepEqual(await page.getByTestId('routine-limit-id-0').evaluate(s => [...s.options].filter(o => o.disabled).map(o => o.value)), [FABLE]);
    assert.match(await page.getByTestId('routine-limits-errors').innerText(), /Limit 2: set skip at, stop at or both/);
    assert.equal(await page.getByTestId('routine-save').isDisabled(), true);
    await page.getByTestId('routine-limit-stop-1').fill('95');
    await page.getByTestId('routine-limit-retry').fill('6');
    assert.equal(await page.getByTestId('routine-limits-errors').count(), 0);
    assert.match(await page.getByTestId('routine-policies-toggle').innerText(), /Run policies/);
    await page.getByTestId('routine-save').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="routine-save"]')?.disabled === true && !document.querySelector('.rt-savebar.dirty'));
    const ups = caught.filter(c => c.kind === 'update');
    assert.equal(ups.length, 1);
    assert.deepEqual(ups[0].body, {
      name: 'support-round', cron: '30 7 * * 1-5', tz: 'Europe/Warsaw', enabled: true,
      session: { machine: M, cwd: '/Users/ann/dev/shop', model: null, effort: null, permissionMode: 'default', skipPermissions: false, allowedTools: ['Read'], disallowedTools: [],
        prompt: { armory: 'personal', path: 'routines/support-round.md' }, env: {}, pre: null, profile: null, post: null, postAlways: false, stepTimeoutMin: 15 },
      maxConcurrent: 1, skipIfRunning: true,
      limitRules: [{ limitId: WEEK, skipAtPct: 80, stopAtPct: null }, { limitId: FABLE, skipAtPct: null, stopAtPct: 95 }], limitRetryHours: 6, resetUse: null,
      maxRuntimeMin: 30, maxAgeHours: null, closeSession: true,
    });
    assert.ok(!('limitThresholdPct' in ups[0].body) && !('limitId' in ups[0].body), 'no legacy fields');
    // the saved view comes back with the rules: the form shows them and is clean
    assert.deepEqual(await rowValues(page), [[WEEK, '80', ''], [FABLE, '', '95']]);
    assert.equal(await page.getByTestId('routine-limit-retry').inputValue(), '6');
    await ctx.close();
  });

  await step(engine, 'b) inline validation: stop not above skip blocks the save; the hub\'s 400 message shows in the save bar', async () => {
    const st = { routines: { 7: legacy() } };
    const { page, ctx, caught } = await open(browser, st, '#/routines/7');
    await openPolicies(page);
    await page.getByTestId('routine-limit-stop-0').fill('80');
    const errs = page.getByTestId('routine-limits-errors');
    await errs.waitFor();
    assert.equal((await errs.innerText()).trim(), 'Limit 1: stop at must be above skip at (80%)');
    assert.equal(await page.getByTestId('routine-limit-stop-0').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.getByTestId('routine-policies-errors').innerText(), '1 to fix');
    assert.equal(await page.getByTestId('routine-save').isDisabled(), true);
    assert.match(await page.getByTestId('routine-missing').innerText(), /valid usage limits/);
    await page.getByTestId('routine-limit-retry').fill('200');
    assert.match(await page.getByTestId('routine-limit-retry-hint').innerText(), /Retry: whole hours from 1 to 168/);
    await page.getByTestId('routine-limit-retry').fill('');
    await page.getByTestId('routine-limit-stop-0').fill('90');
    assert.equal(await errs.count(), 0);
    assert.equal(await page.getByTestId('routine-save').isDisabled(), false);
    st.updateFails = 'limitRules[0]: stopAtPct must be greater than skipAtPct';
    await page.getByTestId('routine-save').click();
    await page.getByTestId('routine-save-error').waitFor();
    assert.match(await page.getByTestId('routine-save-error').innerText(), /Not saved:.*stopAtPct must be greater than skipAtPct/);
    assert.equal(caught.filter(c => c.kind === 'update').length, 1);
    await ctx.close();
  });

  await step(engine, 'c) two rules, a pending retry and a stopped_limit run; remove and Add limit; desktop dark screenshot', async () => {
    const st = { routines: { 8: twoRules() } };
    const { page, ctx } = await open(browser, st, '#/routines/8', { colorScheme: 'dark' });
    await openPolicies(page);
    assert.deepEqual(await rowValues(page), [[WEEK, '85', ''], [FABLE, '80', '95']]);
    assert.equal(await page.getByTestId('routine-limit-retry').inputValue(), '6');
    const fmt = iso => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
    assert.equal((await page.getByTestId('routine-retry-pending').innerText()).trim(), `Retry pending: the ${fmt(RETRY.tickAt)} run was skipped at the limit; next check ${fmt(RETRY.nextTryAt)}, until ${fmt(RETRY.until)}`);
    if (await page.getByTestId('routine-runs').getAttribute('data-open') !== '1') await page.getByTestId('routine-runs-toggle').click();
    const run = page.locator('[data-testid="routine-run-row"][data-result="stopped_limit"]');
    await run.waitFor();
    assert.equal(await run.locator('.rres').first().innerText(), 'stopped (limit)');
    assert.match(await run.locator('.rres').first().getAttribute('class'), /\bbad\b/);
    await page.locator('[data-testid="routine-limits"]').scrollIntoViewIfNeeded();
    if (engine === 'chromium') await shotOf(page.getByTestId('routine-policies'), engine, 'desktop-dark');
    // all three known limits used: Add limit is disabled; removing a row frees it
    await page.getByTestId('routine-limit-add').click();
    assert.deepEqual((await rowValues(page)).map(r => r[0]), [WEEK, FABLE, FIVE]);
    assert.equal(await page.getByTestId('routine-limit-add').isDisabled(), true);
    await page.getByTestId('routine-limit-remove-1').click();
    assert.deepEqual((await rowValues(page)).map(r => r[0]), [WEEK, FIVE]);
    assert.equal(await page.getByTestId('routine-limit-add').isDisabled(), false);
    await ctx.close();
  });

  await step(engine, 'd) order routine dialog: the legacy threshold as one row; the save sends limitRules, no legacy fields; the list shows the summary', async () => {
    const st = { routines: { 9: orderRoutine() } };
    const { page, ctx, caught } = await open(browser, st, '#/routines');
    const card = page.locator('[data-testid="longhall-routine"][data-routine="morning-report"]');
    await card.waitFor({ timeout: 15000 });
    assert.match(await card.innerText(), new RegExp(`limit 70% \\(${FABLE}\\)`));
    await card.getByTestId('routine-edit').click();
    await page.getByTestId('routine-limits').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="routine-limit-id-0"]')?.selectedOptions?.[0]?.textContent?.startsWith('Anthropic'));
    assert.deepEqual(await rowValues(page), [[FABLE, '70', '']]);
    await page.getByTestId('routine-limit-stop-0').fill('90');
    await page.getByTestId('routine-limit-retry').fill('12');
    await page.getByTestId('routine-save').click();
    await page.getByTestId('routine-limits').waitFor({ state: 'detached' });
    const b = caught.find(c => c.kind === 'update').body;
    assert.deepEqual(b.limitRules, [{ limitId: FABLE, skipAtPct: 70, stopAtPct: 90 }]);
    assert.equal(b.limitRetryHours, 12);
    assert.ok(!('limitThresholdPct' in b) && !('limitId' in b), 'no legacy fields');
    assert.match(await card.innerText(), new RegExp(`limit 70%, stop 90% \\(${FABLE}\\) · retry within 12 h`));
    await ctx.close();
  });

  await step(engine, 'f) before the reset: off by default; on with an empty schedule saves resetUse and cron ""; range errors block the save; 390 px', async () => {
    const st = { routines: { 7: legacy() } };
    const { page, ctx, caught } = await open(browser, st, '#/routines/7');
    await page.getByTestId('routine-page').waitFor({ timeout: 15000 });
    if (await page.getByTestId('routine-general').getAttribute('data-open') !== '1') await page.getByTestId('routine-general-toggle').click();
    const box = page.getByTestId('routine-reset-use');
    await box.waitFor();
    assert.equal(await page.getByTestId('routine-reset-hours').count(), 0, 'off: no fields');
    await box.getByText("Use what's left before the reset").click();
    assert.equal(await page.getByTestId('routine-reset-limit').inputValue(), WEEK);
    assert.equal(await page.getByTestId('routine-reset-hours').inputValue(), '12');
    assert.equal(await page.getByTestId('routine-reset-below').inputValue(), '60');
    await page.getByTestId('routine-reset-hours').fill('80');
    assert.match(await page.getByTestId('routine-reset-errors').innerText(), /whole hours from 1 to 72/);
    assert.equal(await page.getByTestId('routine-save').isDisabled(), true);
    await page.getByTestId('routine-reset-hours').fill('6');
    await page.getByTestId('routine-reset-below').fill('50');
    await page.getByTestId('routine-cron').fill('');
    assert.match(await page.getByTestId('routine-cron-preview').innerText(), /No schedule: the routine runs only before the reset/);
    await page.getByTestId('routine-general-toggle').click();
    assert.match(await page.getByTestId('routine-general-toggle').innerText(), /only before the reset: 6 h, below 50%/);
    await page.getByTestId('routine-general-toggle').click();
    await page.getByTestId('routine-save').click();
    await page.waitForFunction(() => document.querySelector('[data-testid="routine-save"]')?.disabled === true && !document.querySelector('.rt-savebar.dirty'));
    const b = caught.filter(c => c.kind === 'update')[0].body;
    assert.equal(b.cron, '');
    assert.deepEqual(b.resetUse, { limitId: WEEK, hours: 6, belowPct: 50 });
    // turned off again, the empty schedule is not enough
    await box.getByText("Use what's left before the reset").click();
    assert.equal(await page.getByTestId('routine-save').isDisabled(), true);
    await box.getByText("Use what's left before the reset").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await noOverflow(page, '.rt-page');
    if (engine === 'chromium') await shotOf(box, engine, 'reset-use');
    await ctx.close();
  });

  await step(engine, 'e) 390 px wide: no horizontal overflow on the routine page with two rules; phone screenshot', async () => {
    const st = { routines: { 8: twoRules() } };
    const { page, ctx } = await open(browser, st, '#/routines/8', { viewport: { width: 390, height: 844 }, isMobile: engine === 'chromium', hasTouch: true });
    await openPolicies(page);
    await page.getByTestId('routine-limit-add').click();
    await page.waitForTimeout(250);
    await noOverflow(page, '.rt-page');
    // the captions name the inputs on a phone
    assert.equal(await page.locator('[data-testid="routine-limit-row"] .rt-limit-cap').first().isVisible(), true);
    await page.getByTestId('routine-limits').scrollIntoViewIfNeeded();
    if (engine === 'chromium') await shotOf(page.locator('.rt-limits-wrap'), engine, 'phone');
    await ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
