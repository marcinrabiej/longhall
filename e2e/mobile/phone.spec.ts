// 0.25.0: the phone UI modelled on the Claude Code app - tabs, standardized session rows for Claude / Codex /
// Antigravity, the session view (transcript, tool rows, Load earlier, pinned waiting cards, composer), the confirmation
// sheet, Needs you, Settings and pairing, at 360x740 and 412x915 without horizontal page scroll.
// Disposable hub with synthetic sessions (server/test/mobile-hub.mts). Screenshots: LONGHALL_MOBILE_SHOTS (default
// screenshots/phone).
import { test, expect, type Page } from '@playwright/test';
import { fits, shot, shots, tabs } from './phone-helpers';
const token = 'synthetic-local-mobile-admin-token';
const VIEWPORTS = [{ width: 360, height: 740 }, { width: 412, height: 915 }];
const HUB = 'Refactor the hub attention long-poll and the notification delivery for Android phones';
const CODEX = 'Migrate billing exports to streaming CSV with back-pressure and resumable cursors';
const AGY = 'Landing page copy review and accessibility pass for the pricing section';
const PLAN = 'Split the mobile UI into components';


test('phone UI: sessions, session view, waiting cards answered at once, Needs you, Settings, pairing', async ({ browser, baseURL }) => {
  test.setTimeout(120000);
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: VIEWPORTS[0], colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    const page = await phone.newPage();
    // pairing screen (before pairing), both sizes
    await page.goto(new URL(grant.webUrl).pathname + new URL(grant.webUrl).hash);
    await expect(page.getByRole('heading', { name: 'Take your sessions with you.' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Phone navigation' })).toHaveCount(0);
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '6-pairing'); }
    await page.setViewportSize(VIEWPORTS[0]);
    await page.getByLabel('Device name', { exact: true }).fill('Pixel test phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();

    // session list: sections, one row shape for every tool, machine filter, ended collapsed
    // (pairing.spec.ts may have answered the two requests of test-m already)
    const tree = await (await admin.request.get('/api/tree')).json();
    const testM = tree.machines.find((m: any) => m.name === 'test-node').permissions.filter((p: any) => p.sessionId === 'aaaaaaaa-0000-0000-0000-000000000001').length;
    // 0.25.3: All shows Jarl, pinned, recent and ended; Working and Needs you are filters above the list
    const views = page.getByRole('group', { name: 'Show' });
    await views.getByRole('button', { name: /^Needs you/ }).click();
    const needs = page.getByRole('region', { name: 'Needs you' });
    await expect(needs.locator('.m-row')).toHaveCount(3 + (testM ? 1 : 0));
    await views.getByRole('button', { name: /^Working/ }).click();
    await expect(page.getByRole('region', { name: 'Working' }).locator('.m-row').filter({ hasText: HUB })).toHaveCount(1);
    // 0.25.6: Unread = the green-dot sessions (finished, not opened since)
    const unreadPill = views.getByRole('button', { name: /^Unread/ });
    await unreadPill.click();
    const unreadN = Number(await unreadPill.locator('.m-pill-n').textContent());
    if (unreadN) await expect(page.getByRole('region', { name: 'Unread' }).locator('.m-row .m-unseen')).toHaveCount(unreadN);
    else await expect(page.getByText('No finished session waits to be read.')).toBeVisible();
    await views.getByRole('button', { name: /^All/ }).click();
    for (const [name, tool] of [[HUB, 'claude'], [CODEX, 'codex'], [AGY, 'antigravity']]) {
      const row = page.locator(`.m-row[data-tool="${tool}"]`).filter({ hasText: name });
      await expect(row).toHaveCount(1);
      await expect(row.locator('.m-mark')).toHaveCount(1);
      await expect(row.locator('.m-chip')).toHaveCount(1);
      // the name stays on one line
      expect(await row.locator('.m-row-name').evaluate(el => getComputedStyle(el).whiteSpace)).toBe('nowrap');
    }
    await expect(page.locator('.m-row').filter({ hasText: HUB }).locator('.m-chip')).toHaveText('Working');
    await expect(page.locator('.m-row').filter({ hasText: HUB }).locator('.m-row-meta')).toHaveText('longhall-engine · test-node · work');
    await expect(page.getByRole('region', { name: 'Ended' }).locator('.m-row')).toHaveCount(0);
    await page.getByRole('button', { name: /^Ended/ }).click();
    await expect(page.getByRole('region', { name: 'Ended' }).locator('.m-row')).toHaveCount(1);
    await page.getByRole('button', { name: /^Ended/ }).click();
    // 0.26.14 (owner, 6.12): Pinned and Recent fold too, and stay folded after a reload
    for (const name of ['Pinned', 'Recent']) {
      const region = page.getByRole('region', { name });
      if (!await region.count()) { expect(name).toBe('Pinned'); continue; }
      const n = await region.locator('.m-row').count();
      await region.getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await expect(region.locator('.m-row')).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('region', { name }).locator('.m-row')).toHaveCount(0);
      await page.getByRole('region', { name }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
      await expect(page.getByRole('region', { name }).locator('.m-row')).toHaveCount(n);
    }
    await page.getByRole('group', { name: 'Machine' }).getByRole('button', { name: 'studio-mac' }).click();
    await expect(page.locator('.m-row')).toHaveCount(1);
    await page.getByRole('group', { name: 'Machine' }).getByRole('button', { name: 'All machines' }).click();
    const badge = tabs(page).locator('.m-badge');
    await expect(badge).toHaveText(String(4 + testM));
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '1-sessions'); }
    await page.setViewportSize(VIEWPORTS[0]);

    // session view: header, transcript at the end, tool rows, code scrolls inside, Load earlier
    await page.locator('.m-row').filter({ hasText: HUB }).click();
    await expect(page.locator('.m-head-session h1')).toHaveText(HUB);
    await expect(page.locator('.m-head-sub')).toHaveText('longhall-engine · test-node');
    // 0.25.8: a working session shows the panel's "… is working" row under the transcript
    await expect(page.getByTestId('working-row')).toHaveText('Claude is working…');
    await shot(page, VIEWPORTS[0], '2-session-working');
    // 0.25.8: messages go in while the session works, as in the panel: Claude Code reads them during the turn
    const box = page.getByLabel('Message', { exact: true });
    await expect(box).toHaveAttribute('placeholder', 'Read during this turn');
    await box.fill('Synthetic note during the turn');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(box).toHaveValue('');
    await expect(page.locator('.m-msg-user').last()).toContainText('Synthetic note during the turn');
    await expect(page.getByText('Hidden reasoning that the phone never shows.')).toHaveCount(0);
    const scroller = page.locator('.m-scroll');
    await expect.poll(() => scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4);
    // 0.25.2: Read, Grep, Edit and the failed Bash run collapse into one group row with a failure marker
    const group = page.getByTestId('tool-group').first();
    await expect(group.locator(':scope > .m-tool-head')).toContainText('Read a file, ran a search, edited a file, ran a command');
    await expect(group.locator('.m-tgroup-fail')).toHaveText('1');
    await group.locator(':scope > .m-tool-head').click();
    const bashRow = group.locator('.m-tool[data-tool="Bash"]').first();
    await expect(bashRow.locator('.m-tool-head')).toContainText('Bash · npm --prefix server test -- --test-name-pattern');
    await expect(page.locator('.m-tool[data-tool="Edit"] .m-tool-head')).toContainText('Edit · ~/longhall-engine/server/src/http.mts');
    await bashRow.locator('.m-tool-head').click();
    await expect(bashRow.locator('.m-tool-body')).toContainText('cancels the wait when the device is revoked');
    const code = page.locator('.m-md pre').first();
    expect(await code.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === 'auto')).toBe(true);
    await bashRow.scrollIntoViewIfNeeded();
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await bashRow.scrollIntoViewIfNeeded(); await fits(page); await shot(page, vp, '2-session-tool-expanded'); }
    await page.setViewportSize(VIEWPORTS[0]);
    const before = await page.locator('.m-msg-user').count();
    await scroller.evaluate(el => { el.scrollTop = 0; });
    await page.getByRole('button', { name: 'Load earlier' }).click();
    await expect.poll(() => page.locator('.m-msg-user').count()).toBeGreaterThan(before);
    await expect(page.getByText('Earlier step 1: check notices batch 1', { exact: true })).toBeAttached();
    await expect(page.getByRole('button', { name: 'Load earlier' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // Codex session: tool rows from Codex entries, pinned approval + form above the composer, the form answered by message
    await page.locator('.m-row').filter({ hasText: CODEX }).click();
    await page.getByTestId('tool-group').first().locator(':scope > .m-tool-head').click();
    await expect(page.locator('.m-tool[data-tool="Bash"] .m-tool-head')).toContainText('Bash · rg -n "toCsv\\(" src --type ts');
    await expect(page.locator('.m-tool[data-tool="apply_patch"] .m-tool-head')).toContainText('Edit · 2 files: stream.ts, batch.ts');
    const pinned = page.getByTestId('pinned-cards');
    await expect(pinned).toContainText('2 items need you');
    await expect(pinned.getByTestId('wait-permission')).toContainText('Codex: run a command');
    const form = pinned.getByTestId('wait-async-form');
    // 0.26.12: a one-question form is answered by the tap itself and collapses to one line with the answer
    await form.getByLabel('Semicolon (Excel in PL/DE)').click();
    await expect(pinned.getByTestId('wait-async-form')).toHaveCount(0);
    await expect(page.locator('.m-msg-user').last()).toContainText('Answer to Codex question');
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // Antigravity: same transcript rendering, the terminal dialog answered from the pinned card
    await page.locator('.m-row').filter({ hasText: AGY }).click();
    await page.getByTestId('tool-group').first().locator(':scope > .m-tool-head').click();
    await expect(page.locator('.m-tool[data-tool="view_file"] .m-tool-head')).toContainText('Read · ~/acme-site/src/components/Pricing.astro');
    await expect(page.locator('.m-tool[data-tool="run_command"] .m-tool-head')).toContainText('Bash · npx lighthouse');
    const dialogCard = page.getByTestId('pinned-cards').getByTestId('wait-dialog');
    await expect(dialogCard.getByRole('button', { name: /No, tell the agent/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
    await dialogCard.getByRole('button', { name: /^1\s*Yes$/ }).click();
    await expect(page.getByTestId('pinned-cards')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // a session started outside Longhall: sending needs a confirmation
    await page.locator('.m-row').filter({ hasText: 'acme-app - review' }).click();
    await page.getByLabel('Message', { exact: true }).fill('Synthetic note for an unmanaged session');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(page.getByRole('dialog')).toContainText('started outside Longhall');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Synthetic note for an unmanaged session');
    // 0.25.8: the composer grows with the text and shrinks back to one line once the text is cleared (as after a send)
    const composer = page.getByLabel('Message', { exact: true });
    const oneLine = await composer.evaluate(el => el.getBoundingClientRect().height);
    await composer.fill('line 1\nline 2\nline 3\nline 4');
    await expect.poll(() => composer.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThan(oneLine + 20);
    await composer.fill('');
    await expect.poll(() => composer.evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(oneLine + 2);
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // Needs you: grouped by session, read in place; a group head opens its session
    await tabs(page).getByRole('button', { name: /Needs you/ }).click();
    await expect(page.getByRole('heading', { name: 'Needs you', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: PLAN }).getByTestId('wait-plan')).toBeVisible();
    await expect(page.getByRole('region', { name: CODEX }).getByTestId('wait-permission')).toBeVisible();
    await expect(page.getByRole('region', { name: 'test-m' }).locator('.m-card')).toHaveCount(testM);
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '4-needs-you'); }
    await page.setViewportSize(VIEWPORTS[0]);
    await expect(page.getByRole('region', { name: PLAN }).getByRole('button', { name: 'Approve plan' })).toBeEnabled();
    await page.getByRole('region', { name: PLAN }).locator('.m-group-head').click();
    await expect(page.locator('.m-head-session h1')).toHaveText(PLAN);
    await expect(page.getByTestId('pinned-cards').getByTestId('wait-plan')).toBeVisible();
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // Settings
    // 0.26.12: Settings shows every provider's plan limits (the hub's last readings; synthetic here)
    const at = new Date(Date.now() - 120e3).toISOString();
    const lim = (provider: string, limitId: string, label: string, kind: string, usedPct: number, account: string | null = null, models: string[] = [], group: string | null = null) => ({
      provider, account, tool: provider === 'openai' ? 'codex' : 'claude', limitId, label, group, models, window: { minutes: kind === '5h' ? 300 : 10080, kind }, plan: provider === 'anthropic' ? 'Max 20x' : null, order: null,
      usedPct, resetsAt: new Date(Date.now() + (kind === '5h' ? 2 : 50) * 3600e3).toISOString(), state: 'ok', value: { usedPct, at, source: { kind: 'statusline', machine: 'mac' } }, fresh: { at, source: { kind: 'statusline', machine: 'mac' } },
      ageSec: 120, stale: false, readings: 3, machines: ['mac'], last: null });
    const probe = (provider: string) => ({ provider, machine: null, enabled: false, running: false, status: null, error: null, lastRunAt: null, lastOkAt: null, nextAllowedAt: null, why: null });
    await page.route('**/api/limits/all', route => route.fulfill({ json: { at, probing: [], polledAt: at, defaultLimitId: 'week', machines: [], providers: [
      { provider: 'anthropic', label: 'Anthropic (Claude)', tool: 'claude', probe: probe('anthropic'), limits: [lim('anthropic', 'session', 'Current session', '5h', 42), lim('anthropic', 'week', 'Current week (all models)', 'week', 63), lim('anthropic', 'week-opus', 'Current week (Opus)', 'week', 86, null, ['opus'], 'opus'), lim('anthropic', 'week', 'Current week (all models)', 'week', 12, 'profile:work')] },
      { provider: 'openai', label: 'OpenAI (Codex)', tool: 'codex', probe: probe('openai'), limits: [lim('openai', 'primary', '5 h', '5h', 7), lim('openai', 'secondary', 'Weekly', 'week', 31)] },
      { provider: 'google', label: 'Google (Antigravity)', tool: 'antigravity', probe: probe('google'), limits: [] }] } }));
    await tabs(page).getByRole('button', { name: 'Settings' }).click();
    // 0.26.12 (owner, 6.12): Usage is its own screen, opened from Settings
    await page.getByTestId('open-usage').click();
    const limits = page.getByTestId('usage-screen');
    await expect(limits.getByTestId('limits-anthropic').getByTestId('limit-row')).toHaveCount(4);
    await expect(limits.getByTestId('limits-anthropic')).toContainText('Weekly · Opus');
    await expect(limits.getByTestId('limits-openai')).toContainText('31%');
    await expect(limits.getByTestId('limits-google')).toHaveCount(0);
    await expect(limits).toContainText('work');
    await expect(limits).toContainText(/Resets in \d+ h/);
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); }
    await page.setViewportSize(VIEWPORTS[0]);
    await page.screenshot({ path: `${shots}/0.26.12-usage.png`, fullPage: true });
    await limits.getByRole('button', { name: 'Back to settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'This device' })).toContainText('Pixel test phone');
    await expect(page.getByRole('region', { name: 'Live alerts' })).toContainText('Live alerts need the Android app.');
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '5-settings'); }
    // touch targets: every button in the app is at least 44 px high (filter pills and link buttons excepted)
    await tabs(page).getByRole('button', { name: 'Sessions' }).click();
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.m-app button')].filter(b => !b.closest('.m-filter') && !b.classList.contains('m-link-btn') && b.getBoundingClientRect().height < 44).map(b => b.textContent));
    expect(small).toEqual([]);
    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    expect((await admin.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} })).ok()).toBe(true);
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});
