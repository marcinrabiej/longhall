// The answer form in the session's dock (0.16.5): a question card stands at the bottom of the session view in place of
// the input box, the conversation (with the drafts Claude printed before asking) scrolls above it; unpinned it folds to
// one line on scrolling up and keeps the picked answers, pinned it stays at full height. Desktop and phone width.
// One test session on the local machine (Haiku, effort low, LONGHALL_E2E_LOCAL_TEST_DIR), ended at the end. The question
// is made up in the test browser (../fake.ts): nothing reaches anyone's "Waiting for you".
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive, fakeRequest, askInput } from '../fake';

guardProtectedSessions();

const badge = (page: Page) => page.locator('.sv-title .badge');
const dock = (page: Page) => page.getByTestId('perm-dock');
const LONG = 'This is a UI test. Reply with a numbered list of 40 different fruits, one per line, nothing else. Do not use any tools.';
const ask = (n: number) => fakeRequest({ sessionId: sid, toolName: 'AskUserQuestion', toolInput: askInput('Which drafts should I send?', [`A${n}`, `B${n}`, `C${n}`], true, 'Drafts'), cwd: E2E.localTestDir });

/** Scrolls the conversation up like a user (wheel on desktop, a scroll position change on the phone). */
async function scrollUp(page: Page, px = 900) {
  const box = await page.locator('.conv-scroll').boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 80);
  await page.mouse.wheel(0, -px);
  await page.waitForTimeout(300);
}
async function scrollToBottom(page: Page) {
  const box = await page.locator('.conv-scroll').boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 80);
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 3000);
  await page.waitForTimeout(300);
}
const inView = async (page: Page, sel: ReturnType<Page['locator']>) => {
  const b = await sel.boundingBox(); const vh = page.viewportSize()!.height;
  return !!b && b.height > 0 && b.y < vh && b.y + b.height > 0;
};

let machine = '';
let sid = '';

test.describe.serial('answer form in the dock', () => {
  test.afterAll(async ({ browser }) => {
    if (!sid) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    const r = await ctx.request.get(sessPath(machine, sid)).catch(() => null);
    const st = r && r.ok() ? await r.json() : null;
    if (st && st.state !== 'ended') await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    await ctx.close();
  });

  test('desktop: dock in place of the input box, fold on scroll, answers kept, pin, write a message', async ({ page }) => {
    const tgt = sessionTarget(); // 0.16.12: the remote test machine when configured, the local one only outside working hours
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const TDIR = tgt.cwd;
    await page.setViewportSize({ width: 1280, height: 800 });
    const live = await fakeLive(page);
    await page.goto('/');
    await page.evaluate(() => { try { localStorage.removeItem('longhall-dock-pin'); } catch {} });
    // created through the API (the new session dialog is covered by other specs)
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: TDIR, name: 'e2e-dock', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
    const created = await r.json();
    await page.goto(sessHref(machine, created.sessionId));
    sid = created.sessionId;
    await expect(badge(page)).toContainText('idle', { timeout: 90_000 });

    // no request: no dock, the input box is there
    await expect(dock(page)).toHaveCount(0);
    const ta = page.locator('.composer textarea');
    // a long answer first: the conversation has something to scroll while the form stands
    await ta.fill(LONG);
    await ta.press('Enter');
    await expect(badge(page)).toContainText('working', { timeout: 30_000 }).catch(() => {});
    await expect(badge(page)).toContainText('idle', { timeout: 120_000 });
    const listMsg = page.locator('.conv .msg-assistant').last();
    await expect.poll(() => listMsg.locator('li').count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(30);
    live.addPermission(machine, ask(1));

    // the question stands in the dock, not in the conversation; the input box is hidden
    await expect(dock(page)).toContainText('Question from Claude', { timeout: 30_000 });
    await expect(page.locator('.conv .perm')).toHaveCount(0);
    await expect(ta).toBeHidden();
    const card = dock(page).locator('.perm');
    await expect(card.locator('.opt')).toHaveCount(3);
    const draftA = listMsg; // the long text above the form (stands in for the drafts)
    await shot(page, 'dock-01-desktop');

    // unpinned: scrolling up to the drafts folds the form to one line
    await draftA.scrollIntoViewIfNeeded();
    await scrollUp(page, 400);
    await expect(dock(page)).toHaveAttribute('data-folded', '1');
    await expect(page.getByTestId('dock-mini')).toContainText('Which drafts should I send?');
    await expect(page.getByTestId('dock-picked')).toHaveText('nothing picked');
    // a tap opens it; picks survive folding again
    await page.locator('.dock-mini-main').click();
    await expect(dock(page)).toHaveAttribute('data-folded', '0');
    await card.locator('.opt', { hasText: 'A1' }).click();
    await card.locator('.opt', { hasText: 'C1' }).click();
    await scrollUp(page, 400);
    await expect(dock(page)).toHaveAttribute('data-folded', '1');
    await expect(page.getByTestId('dock-picked')).toHaveText('2 picked');
    await shot(page, 'dock-02-folded');
    // back at the bottom: open again, the picks are still there
    await scrollToBottom(page);
    await expect(dock(page)).toHaveAttribute('data-folded', '0');
    await expect(card.locator('.opt.sel')).toHaveCount(2);

    // pinned: stays at full height while the drafts are read
    await page.getByTestId('dock-pin').click();
    await expect(page.getByTestId('dock-pin')).toHaveAttribute('aria-pressed', 'true');
    await draftA.scrollIntoViewIfNeeded();
    await scrollUp(page, 600);
    await expect(dock(page)).toHaveAttribute('data-folded', '0');
    expect(await inView(page, card.getByRole('button', { name: 'Send answer' })), 'answer button on the screen').toBe(true);
    expect(await inView(page, listMsg), 'the long text on the screen').toBe(true);
    expect(await inView(page, card.getByRole('button', { name: 'Send answer' })), 'answer button still on the screen').toBe(true);
    await shot(page, 'dock-03-pinned');

    // "Write a message instead" shows the input box, and hides it again
    await page.getByTestId('dock-write').click();
    await expect(ta).toBeVisible();
    await page.mouse.move(5, 5);
    await page.getByTestId('dock-write').click();
    await expect(ta).toBeHidden();

    // the answer: the dock goes away, the input box is back
    await card.getByRole('button', { name: 'Send answer' }).click();
    await expect(dock(page)).toHaveCount(0, { timeout: 30_000 });
    await expect(ta).toBeVisible();
    expect(live.answers.map(a => a.body)).toMatchObject([{ decision: 'allow', answers: ['A1, C1'] }]);
    await page.evaluate(() => { try { localStorage.removeItem('longhall-dock-pin'); } catch {} });
  });

  test('0.16.19: a stray Deny + Enter sends nothing, and a Deny carries the picked answers', async ({ page }) => {
    test.skip(!sid, 'needs the session of the desktop test');
    const live = await fakeLive(page);
    await page.goto(sessHref(machine, sid));
    await expect(badge(page)).toContainText('idle', { timeout: 60_000 });
    live.addPermission(machine, ask(3));
    const card = dock(page).locator('.perm');
    await expect(card).toContainText('Question from Claude', { timeout: 30_000 });
    await card.locator('.opt', { hasText: 'A3' }).click();
    await card.locator('[data-other-answer]').fill('powierzchnia jak w kartach lokali');
    await card.getByRole('button', { name: 'Deny' }).click();
    await expect(card.getByTestId('deny-warn')).toContainText('2 answers');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    expect(live.answers, 'Enter in an empty reason field sends nothing').toHaveLength(0);
    await shot(page, 'dock-06-deny-warn');
    await card.getByTestId('deny-confirm').click();
    await expect(dock(page)).toHaveCount(0, { timeout: 30_000 });
    const body = live.answers[0].body;
    expect(body).toMatchObject({ decision: 'deny', ui: { via: 'button', picked: 2 } });
    expect(body.message).toContain('A3, powierzchnia jak w kartach lokali');
  });

  test('phone: the form takes at most about half of the screen and folds on scroll', async ({ browser }) => {
    test.skip(!sid, 'needs the session of the desktop test');
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    try {
      const live = await fakeLive(page);
      await page.goto(sessHref(machine, sid));
      await expect(badge(page)).toContainText('idle', { timeout: 60_000 });
      // (the conversation already has the long text of the desktop test to scroll)
      live.addPermission(machine, ask(2));
      await expect(dock(page)).toContainText('Question from Claude', { timeout: 30_000 });
      await expect(page.locator('.composer textarea')).toBeHidden();
      const b = await dock(page).locator('.perm').boundingBox();
      expect(b!.height, 'dock height on the phone').toBeLessThanOrEqual(844 * 0.56);
      await shot(page, 'dock-04-phone');
      // a scroll up (touch scrolling sets the position) folds it
      await page.locator('.conv-scroll').evaluate(el => { el.scrollTop = Math.max(0, el.scrollTop - 600); });
      await expect(dock(page)).toHaveAttribute('data-folded', '1');
      await shot(page, 'dock-05-phone-folded');
      await page.locator('.dock-mini-main').tap();
      const card = dock(page).locator('.perm');
      await card.locator('.opt', { hasText: 'B2' }).tap();
      await card.getByRole('button', { name: 'Send answer' }).tap();
      await expect(dock(page)).toHaveCount(0, { timeout: 30_000 });
      expect(live.answers.map(a => a.body)).toMatchObject([{ decision: 'allow', answers: ['B2'] }]);
    } finally {
      await page.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
      await ctx.close();
    }
  });
});
