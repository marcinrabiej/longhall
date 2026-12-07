// UI 0.7.0: tree without jumping on hover, remembered collapse state, tool calls collapsed into groups, compact session
// settings buttons, usage in limit periods, prompt cache state by the composer.
// READ-ONLY: existing sessions are only viewed (no messages, settings changes or restarts). Sessions are picked at
// runtime through the API; protected sessions are never opened. Screenshots: ui2-*.png.
import { test, expect, type Page, type Locator, type APIRequestContext } from '@playwright/test';
import { E2E, missing } from '../env';
import { apiGet, guardProtectedSessions, isProtected, sessHref, sessPath, shot } from '../helpers';

guardProtectedSessions();

// every tree and sidebar row whose position must not change on hover
const ROWS = '.sidebar .machine-row, .sidebar .dir-row, .sidebar .sess, .sidebar .ended-group, .sidebar .more-link, .sidebar .navlink, .sidebar .wait-item, .sidebar .add-machine';

async function boxes(page: Page): Promise<string[]> {
  return page.locator(ROWS).evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return `${Math.round(r.x * 2) / 2},${Math.round(r.y * 2) / 2},${Math.round(r.width * 2) / 2},${Math.round(r.height * 2) / 2}`; }));
}

async function hoverNoShift(page: Page, el: Locator, what: string) {
  await el.scrollIntoViewIfNeeded();
  await page.mouse.move(1200, 10); // outside the sidebar
  await page.waitForTimeout(120);
  const before = await boxes(page);
  await el.hover();
  await page.waitForTimeout(150);
  const after = await boxes(page);
  const diff = before.map((b, i) => (b !== after[i] ? `${i}: ${b} -> ${after[i]}` : null)).filter(Boolean);
  expect(after.length, `${what}: number of rows after hover`).toBe(before.length);
  expect(diff, `${what}: tree rows moved on hover`).toEqual([]);
}

type Sess = { machine: string; s: any };
/** All sessions from /api/tree (online machines), protected ones excluded, most recent first. */
async function treeSessions(rq: APIRequestContext): Promise<Sess[]> {
  const tree = await apiGet(rq, '/api/tree');
  const out: Sess[] = [];
  for (const m of tree.machines) if (m.status === 'online') for (const d of m.dirs) for (const s of d.sessions) if (!isProtected(s)) out.push({ machine: m.name, s });
  return out.sort((a, b) => Date.parse(b.s.lastActivity || 0) - Date.parse(a.s.lastActivity || 0));
}

test.describe.serial('UI 0.7.0', () => {
  test('1. tree: hovering a machine, directory, session and "Ended" does not change the size of any row', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator(E2E.machine ? `[data-machine="${E2E.machine}"]` : '[data-machine]').first()).toHaveAttribute('data-status', 'online', { timeout: 30_000 });
    await page.locator('.sidebar .sess').first().waitFor();
    const targets: [string, Locator][] = [
      ['machine', page.locator('.sidebar .machine-row').first()],
      ['directory', page.locator('.sidebar .dir-row').first()],
      ['session', page.locator('.sidebar .sess').first()],
      ['board', page.locator('.sidebar .board-link')],
      ['footer', page.locator('.sidebar .side-foot .navlink').first()],
    ];
    if (await page.locator('.sidebar .machine-row').count() > 1) targets.push(['machine 2', page.locator('.sidebar .machine-row').nth(1)]);
    if (await page.locator('.sidebar .dir-row').count() > 2) targets.push(['directory 3', page.locator('.sidebar .dir-row').nth(2)]);
    if (await page.locator('.sidebar .sess').count() > 3) targets.push(['session 4', page.locator('.sidebar .sess').nth(3)]);
    if (await page.locator('.sidebar .ended-group').count()) targets.push(['ended', page.locator('.sidebar .ended-group').first()]);
    if (await page.locator('.sidebar .wait-item').count()) targets.push(['waiting for you', page.locator('.sidebar .wait-item').first()]);
    for (const [what, el] of targets) await hoverNoShift(page, el, what);
    await page.locator('.sidebar .dir-row').first().hover();
    await shot(page, 'ui2-01-tree-hover');
  });

  test('2. remembered tree collapse state: machine and "Ended" after a reload and after opening a session', async ({ page }) => {
    const why = missing('machine', 'localMachine');
    test.skip(!!why, why!);
    const L = E2E.localMachine!, R = E2E.machine!;
    await page.goto('/');
    const lm = page.locator(`[data-machine="${L}"] > .machine-row`);
    await expect(lm).toHaveAttribute('data-collapsed', '0', { timeout: 30_000 });
    await lm.click();
    await expect(lm).toHaveAttribute('data-collapsed', '1');
    await expect(page.locator(`[data-machine="${L}"] .sess`)).toHaveCount(0);
    const ended = page.locator(`[data-machine="${R}"] [data-testid="ended-group"]`).first();
    const hasEnded = await ended.count() > 0;
    if (hasEnded) { await ended.click(); await expect(ended).toHaveAttribute('data-collapsed', '0'); }
    try {
      await page.reload();
      await expect(page.locator(`[data-machine="${L}"] > .machine-row`)).toHaveAttribute('data-collapsed', '1', { timeout: 30_000 });
      if (hasEnded) await expect(page.locator(`[data-machine="${R}"] [data-testid="ended-group"]`).first()).toHaveAttribute('data-collapsed', '0');
      // opening a session (route change) does not expand the tree
      const target = (await treeSessions(page.request)).find(x => x.machine === R);
      test.skip(!target, `no session on ${R} to open`);
      await page.goto(sessHref(R, target!.s.sessionId));
      await page.waitForURL(/#\/s\//);
      await expect(page.locator(`[data-machine="${L}"] > .machine-row`)).toHaveAttribute('data-collapsed', '1');
      const stored = await page.evaluate(() => localStorage.getItem('longhall-tree'));
      expect(JSON.parse(stored || '{}')[`m:${L}`]).toBe(true);
      await shot(page, 'ui2-02-tree-remembered');
    } finally {
      // restore
      const row = page.locator(`[data-machine="${L}"] > .machine-row`);
      if ((await row.getAttribute('data-collapsed').catch(() => null)) === '1') await row.click();
      if (hasEnded) {
        const g = page.locator(`[data-machine="${R}"] [data-testid="ended-group"]`).first();
        if ((await g.getAttribute('data-collapsed').catch(() => null)) === '0') await g.click();
      }
      await expect(page.locator(`[data-machine="${L}"] > .machine-row`)).toHaveAttribute('data-collapsed', '0');
    }
  });

  test('3. long conversation: tools collapsed into groups, expanding a group and a call', async ({ page }) => {
    await page.goto('/');
    // any session whose recent history has enough tool calls (found at runtime, read-only)
    let pick: Sess | null = null;
    // quiet sessions only: a conversation that is still growing re-renders and moves the groups under the cursor
    const quiet = (await treeSessions(page.request)).filter(c => c.s.state !== 'working' && Date.now() - Date.parse(c.s.lastActivity || 0) > 5 * 60e3);
    for (const c of quiet.slice(0, 25)) {
      const r = await page.request.get(sessPath(c.machine, c.s.sessionId, '/history?limit=200'));
      if (!r.ok()) continue;
      const h = await r.json();
      const calls = (h.entries || []).filter((e: any) => e.type === 'assistant' && !e.isSidechain).flatMap((e: any) => (e.blocks || []).filter((b: any) => b.kind === 'tool_use')).length;
      if (calls >= 12) { pick = c; break; }
    }
    test.skip(!pick, 'no session with a long enough conversation (12+ tool calls in the last 200 entries)');
    await page.goto(sessHref(pick!.machine, pick!.s.sessionId));
    await page.locator('.msg-assistant').first().waitFor({ timeout: 60_000 });
    await expect(page.locator('[data-testid="tool-group"]').first()).toBeVisible({ timeout: 30_000 });
    // scrolling up loads older entries - more groups
    for (let i = 0; i < 3; i++) { await page.locator('.conv-scroll').evaluate(el => { el.scrollTop = 0; }); await page.waitForTimeout(1200); }
    const groups = page.locator('[data-testid="tool-group"]');
    expect(await groups.count()).toBeGreaterThan(1);
    // nothing is expanded at the start: no call shows its content, groups collapsed
    expect(await page.locator('.tool.open').count()).toBe(0);
    expect(await page.locator('.tgroup.open').count()).toBe(0);
    const big = groups.filter({ hasText: /\d+ tool calls: / }).first();
    await expect(big).toContainText(/\d+ tool calls: /);
    const calls = Number(await big.getAttribute('data-calls'));
    expect(calls).toBeGreaterThan(1);
    await big.scrollIntoViewIfNeeded();
    await shot(page, 'ui2-03-tool-groups');
    await big.locator('.tgroup-head').click();
    await expect(big.locator('.tool')).toHaveCount(calls);
    expect(await big.locator('.tool.open').count()).toBe(0);
    // one call expanded by a click
    await big.locator('.tool .tool-head').first().click();
    await expect(big.locator('.tool.open')).toHaveCount(1);
    await big.scrollIntoViewIfNeeded();
    await shot(page, 'ui2-04-group-expanded');
    // groups with errors show a marker on the group line
    const withErr = page.locator('[data-testid="tool-group"]:not([data-errors="0"])');
    if (await withErr.count()) await expect(withErr.first().locator('[data-testid="tool-group-errors"]')).toContainText(/\d+ errors?/);
  });

  test('4. compact tmux session settings: three rows of buttons, current value, usage visible without scrolling (no clicks)', async ({ page }) => {
    const why = missing('machine', 'unmanagedSessionName');
    test.skip(!!why, why!);
    await page.goto('/');
    await page.locator(`[data-machine="${E2E.machine}"] .sess`, { hasText: E2E.unmanagedSessionName! }).first().click();
    await page.waitForURL(/#\/s\//);
    const panel = page.getByTestId('session-panel');
    if (!(await panel.count())) await page.getByTestId('toggle-panel').click();
    for (const k of ['seg-model', 'seg-effort', 'seg-mode']) {
      await expect(panel.getByTestId(k)).toBeVisible();
      const b = await panel.getByTestId(k).boundingBox();
      expect(b!.height, `${k}: low row`).toBeLessThan(34);
    }
    await expect(panel.getByTestId('seg-effort').locator('.segbtn.cur')).toHaveCount(1);
    // the mode of an unmanaged session without hooks may be unknown - then "?" by the label instead of a highlight
    const modeCur = await panel.getByTestId('seg-mode').locator('.segbtn.cur').count();
    if (modeCur === 0) await expect(panel.getByTestId('mode-unknown')).toBeVisible(); else expect(modeCur).toBe(1);
    expect(await panel.locator('select').count()).toBe(0);
    const settings = await panel.getByTestId('settings').boundingBox();
    expect(settings!.height).toBeLessThan(140);
    if ((await page.getByTestId('usage').getAttribute('data-open')) === '0') await page.getByTestId('usage').locator('.psec-t').click(); // 0.14.3: sections start collapsed
    await expect(panel.getByTestId('usage-week')).toBeVisible({ timeout: 60_000 });
    const uw = await panel.getByTestId('usage-week').boundingBox();
    expect(uw!.y + uw!.height, 'usage without scrolling').toBeLessThan(900);
    await expect(panel.getByTestId('usage-5h')).toBeVisible();
    // explanation as a tooltip (hover)
    await panel.getByTestId('tip-usage-week').hover();
    await expect(page.getByTestId('tip-usage-week-bubble')).toContainText('current Max limit week');
    await shot(page, 'ui2-05-compact-settings');
    // a session outside tmux (e.g. Terminal.app): one sentence instead of settings
    const noTmux = (await treeSessions(page.request)).find(x => !x.s.tmux && x.s.pid && x.s.state !== 'ended');
    if (!noTmux) { console.log('[ui2] no live session outside tmux - note check skipped'); return; }
    await page.goto(sessHref(noTmux.machine, noTmux.s.sessionId));
    const p2 = page.getByTestId('session-panel');
    if (!(await p2.count())) await page.getByTestId('toggle-panel').click();
    await expect(page.getByTestId('no-tmux-note')).toBeVisible();
    expect(await page.getByTestId('settings').count()).toBe(0);
  });

  test('5. usage in limit periods: current period, 5-hour windows, previous periods, suspects with sessions; fast first load', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-machine]').first().waitFor();
    const t0 = Date.now();
    await page.locator('.side-foot a[href="#/usage"]').click();
    await expect(page.getByTestId('current-week')).toBeVisible({ timeout: 10_000 });
    const ms = Date.now() - t0;
    expect(ms, 'first load of the usage page').toBeLessThan(1000);
    await expect(page.getByTestId('current-week')).toContainText('Current period');
    const D = '[A-Z][a-z]{2} \\d\\d [A-Z][a-z]{2} \\d\\d:\\d\\d';
    await expect(page.getByTestId('current-period-label')).toHaveText(new RegExp(`^${D} - ${D}$`));
    await expect(page.getByTestId('current-period-remaining')).toContainText('left');
    await expect(page.getByTestId('current-real-pct')).toHaveText(/^\d+%$/);
    await shot(page, 'ui2-06-usage-period');
    await expect(page.getByTestId('five-hour-current')).toBeVisible();
    if (await page.getByTestId('five-hour-row').count()) {
      await page.getByTestId('five-hour').scrollIntoViewIfNeeded();
      await page.getByTestId('five-hour-row').first().click();
      await shot(page, 'ui2-07-usage-5h-windows');
    }
    const rows = page.getByTestId('period-row');
    if (await rows.count()) {
      await page.getByTestId('periods').scrollIntoViewIfNeeded();
      // a period where the limit was reached, if any, else the most recent one
      const hit = rows.filter({ has: page.getByTestId('limit-hit') });
      if (await hit.count()) await expect(hit.first().getByTestId('limit-hit')).toContainText('limit reached');
      await ((await hit.count()) ? hit.first() : rows.first()).click();
      await shot(page, 'ui2-08-usage-previous-periods');
    }
    // suspects: tooltip and "which sessions"
    const idle = page.getByTestId('suspect-idle1h');
    await idle.scrollIntoViewIfNeeded();
    await page.getByTestId('suspect-idle1h-tip').hover();
    await expect(page.getByTestId('suspect-idle1h-tip-bubble')).toContainText('cache');
    if (await page.getByTestId('suspect-idle1h-sessions').count()) {
      await page.getByTestId('suspect-idle1h-sessions').locator('.expander-head').click();
      await expect(page.getByTestId('suspect-idle1h-sessions').locator('tbody tr').first()).toBeVisible();
    }
    await shot(page, 'ui2-09-usage-suspects');
    // the rolling window is secondary, but available
    await page.getByTestId('rolling-toggle').click();
    await expect(page.getByTestId('rolling-window')).toContainText('Rolling window');
    await page.getByTestId('rolling-toggle').click();
  });

  test('6. prompt cache state by the composer: expired (banner with an estimate and /clear) and warm (no clicks)', async ({ page }) => {
    await page.goto('/');
    await page.locator('.sidebar .sess').first().waitFor({ timeout: 30_000 });
    // writable tmux sessions - look for an expired and a warm cache through the API (read-only)
    const sess = (await treeSessions(page.request)).filter(x => x.s.tmux && x.s.state !== 'ended' && x.s.writable);
    let expired: Sess | null = null, warm: Sess | null = null;
    for (const x of sess) {
      const r = await page.request.get(sessPath(x.machine, x.s.sessionId, '/cache'));
      if (!r.ok()) continue;
      const c = await r.json();
      if (!expired && c.status === 'expired' && x.s.state !== 'working') expired = x;
      if (!warm && c.status === 'warm' && x.s.state !== 'working' && x.s.state !== 'permission' && !x.s.dialog) warm = x;
      if (expired && warm) break;
    }
    test.skip(!expired && !warm, 'no tmux session with an expired or warm prompt cache');
    if (expired) {
      await page.goto(sessHref(expired.machine, expired.s.sessionId));
      const banner = page.getByTestId('cache-banner');
      await expect(banner).toBeVisible({ timeout: 30_000 });
      await expect(banner).toContainText(/Cache expired \(break .+\)/);
      await expect(banner).toContainText(/tokens/);
      await expect(banner).toContainText('of week');
      // the banner does not block the composer
      await expect(page.locator('.composer textarea')).toBeEditable();
      await shot(page, 'ui2-cache-01-expired');
    }
    if (warm) {
      await page.goto(sessHref(warm.machine, warm.s.sessionId));
      await expect(page.getByTestId('cache-warm')).toContainText(/\d+ (min|h)/, { timeout: 30_000 }); // 0.15.3: "41 min" with a flame, in the row under the composer
      await page.getByTestId('cache-warm').locator('.tip').hover();
      await shot(page, 'ui2-cache-02-warm');
    }
  });
});
