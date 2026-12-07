// Enter confirms in the panel (0.16.10, asked 6.11.2026):
// - a question card (AskUserQuestion): with an option picked Enter = "Send answer" (multiSelect: the picked ones); in
//   "Other answer" Enter sends and Shift+Enter starts a new line; with nothing picked or typed Enter sends nothing;
//   Enter in another field (the session's input box) never answers the card.
// - rename dialogs (a session from the tree menu and from the session view, an order): Enter saves, Esc cancels.
// The question cards are made up in the browser (nothing asks anyone; see fakeAsk). One idle test session on the local
// machine (Haiku, effort low, LONGHALL_E2E_LOCAL_TEST_DIR: renamed, never sent a message) and one test order that is
// never started; both ended at the end.
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive, fakeRequest, askInput } from '../fake';

guardProtectedSessions();

const badge = (page: Page) => page.locator('.sv-title .badge');
const dock = (page: Page) => page.getByTestId('perm-dock');

let machine = '';
let sid = '';
let orderId = 0;

/** A question card that exists only in this browser (see ../fake.ts); returns what the panel sent. */
async function fakeAsk(page: Page, multiSelect: boolean) {
  const live = await fakeLive(page);
  live.addPermission(machine, fakeRequest({ sessionId: sid, toolName: 'AskUserQuestion', toolInput: askInput('Which drafts should I send?', ['A1', 'B1', 'C1'], multiSelect, 'Drafts'), cwd: E2E.localTestDir }));
  return live.answers;
}

test.describe.serial('Enter confirms', () => {
  test.afterAll(async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    if (sid) {
      const r = await ctx.request.get(sessPath(machine, sid)).catch(() => null);
      const st = r && r.ok() ? await r.json() : null;
      if (st && st.state !== 'ended') await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    }
    if (orderId) await ctx.request.post(`/api/orders/${orderId}/cancel`, { data: { note: 'E2E cleanup' } }).catch(() => {});
    await ctx.close();
  });

  test('question card: Enter sends the picked answers, nothing without a pick, not from the input box', async ({ page }) => {
    const tgt = sessionTarget(); // 0.16.12: the remote test machine when configured, the local one only outside working hours
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const TDIR = tgt.cwd;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: TDIR, name: 'e2e-enter', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
    sid = (await r.json()).sessionId;
    const sent = await fakeAsk(page, true);
    await page.goto(sessHref(machine, sid));
    await page.reload(); // a new live connection (the hash navigation keeps the old one)
    await expect(dock(page)).toContainText('Question from Claude', { timeout: 60_000 });
    const card = dock(page).locator('.perm');
    const send = card.getByTestId('ask-send');
    await expect(card.locator('.opt')).toHaveCount(3);
    const ta = page.locator('.composer textarea');

    // nothing picked: Enter on the card and in the empty "Other answer" field sends nothing
    await card.locator('.q-title').click();
    await page.keyboard.press('Enter');
    const other = card.locator('[data-other-answer]');
    await other.focus();
    await other.press('Enter');
    await page.waitForTimeout(800);
    expect(sent).toEqual([]);
    await expect(send).toBeDisabled();
    await expect(card.locator('.opt.sel')).toHaveCount(0);

    // picked, but the focus in the session's input box: Enter there does not answer the card
    await card.locator('.opt', { hasText: 'B1' }).click();
    await card.locator('.opt', { hasText: 'C1' }).click();
    await page.getByTestId('dock-write').click();
    await expect(ta).toBeVisible();
    await ta.focus();
    await ta.press('Enter');
    await page.waitForTimeout(800);
    expect(sent).toEqual([]);
    await expect(card.locator('.opt.sel')).toHaveCount(2);
    await page.mouse.move(5, 5);
    await page.getByTestId('dock-write').click();
    // showing and hiding the input box does not fold the form (0.16.10: the view's new height moved the scroll position)
    await page.waitForTimeout(500);
    await expect(dock(page)).toHaveAttribute('data-folded', '0');
    await shot(page, 'enter-01-picked');

    // back on a picked option: Enter sends both picks (and does not toggle the option)
    await card.locator('.opt', { hasText: 'C1' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(1);
    expect(sent[0].body).toMatchObject({ decision: 'allow', answers: ['B1, C1'] });
    await expect(dock(page)).toHaveCount(0, { timeout: 10_000 });
  });

  test('question card: a click on an option, then Enter from the card (Safari does not focus a clicked button)', async ({ page }) => {
    test.skip(!sid, 'needs the session of the first test');
    await page.setViewportSize({ width: 1280, height: 800 });
    const sent = await fakeAsk(page, false);
    await page.goto(sessHref(machine, sid));
    await expect(dock(page)).toContainText('Question from Claude', { timeout: 60_000 });
    const card = dock(page).locator('.perm');
    // single choice, the focus taken away from the button after the click (as on Safari): Enter from the card sends
    await card.locator('.opt', { hasText: 'A1' }).click();
    await card.evaluate(el => (el as HTMLElement).focus());
    await page.keyboard.press('Enter');
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(1);
    expect(sent[0].body).toMatchObject({ answers: ['A1'] });
    await expect(dock(page)).toHaveCount(0, { timeout: 10_000 });
  });

  test('question card: "Other answer" - Shift+Enter a new line, Enter sends', async ({ page }) => {
    test.skip(!sid, 'needs the session of the first test');
    await page.setViewportSize({ width: 1280, height: 800 });
    const sent = await fakeAsk(page, false);
    await page.goto(sessHref(machine, sid));
    await expect(dock(page)).toContainText('Question from Claude', { timeout: 60_000 });
    const card = dock(page).locator('.perm');
    const other = card.locator('[data-other-answer]');
    await other.click();
    await page.keyboard.type('kiwi');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('mango');
    await expect(other).toHaveValue('kiwi\nmango');
    const h = await other.evaluate(el => el.getBoundingClientRect().height);
    expect(h, 'the field grew to two lines').toBeGreaterThan(40);
    expect(sent).toEqual([]);
    await shot(page, 'enter-02-other');
    await page.keyboard.press('Enter');
    await expect.poll(() => sent.length, { timeout: 10_000 }).toBe(1);
    expect(sent[0].body).toMatchObject({ answers: ['kiwi\nmango'] });
  });

  test('rename a session: Enter saves, Esc cancels (tree menu and session view)', async ({ page }) => {
    test.skip(!sid, 'needs the session of the first test');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(sessHref(machine, sid));
    await expect(badge(page)).toContainText('idle', { timeout: 60_000 });
    const nameOf = async () => (await (await page.request.get(sessPath(machine, sid))).json()).name;
    const row = page.locator(`.sidebar a.sess[href="${sessHref(machine, sid).slice(1)}"]`);

    // tree menu: Esc cancels
    const before = await nameOf();
    await row.click({ button: 'right' });
    await page.getByTestId('menu-rename').click();
    const inp = page.getByTestId('confirm-input');
    await inp.fill('e2e-enter-esc');
    await inp.press('Escape');
    await expect(inp).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(await nameOf()).toBe(before);
    // tree menu: Enter saves
    await row.click({ button: 'right' });
    await page.getByTestId('menu-rename').click();
    await inp.fill('e2e-enter-renamed');
    await inp.press('Enter');
    await expect(inp).toHaveCount(0);
    await expect.poll(nameOf, { timeout: 60_000 }).toBe('e2e-enter-renamed');

    // session view (the pencil): Esc closes, Enter names
    await expect(badge(page)).toContainText('idle', { timeout: 60_000 });
    await page.getByTestId('rename-session').click();
    const np = page.getByTestId('name-input');
    await np.fill('e2e-enter-esc2');
    await np.press('Escape');
    await expect(page.getByTestId('name-prompt')).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(await nameOf()).toBe('e2e-enter-renamed');
    await page.getByTestId('rename-session').click();
    await np.fill('e2e-enter-final');
    await np.press('Enter');
    await expect(page.getByTestId('name-prompt')).toHaveCount(0);
    await expect.poll(nameOf, { timeout: 60_000 }).toBe('e2e-enter-final');
  });

  test('rename an order: Enter saves, Esc cancels', async ({ page }) => {
    const tgt = sessionTarget(); // the order is never started - no load on any agent
    test.skip(!tgt.machine, 'needs a test machine');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const r = await page.request.post('/api/orders', { data: { title: 'E2E enter: order rename', brief: 'UI test order, never started.', machine: tgt.machine, cwd: tgt.cwd, test: true, start: false } });
    expect(r.ok(), `order: ${r.status()} ${await r.text()}`).toBeTruthy();
    const j = await r.json();
    orderId = (j.order || j).id;
    await page.goto(`/#/o/${orderId}`);
    const h = page.getByTestId('order-title-h');
    await expect(h).toContainText('E2E enter: order rename', { timeout: 30_000 });
    const inp = page.getByTestId('confirm-input');
    await page.getByTestId('order-rename').click();
    await expect(inp).toHaveValue('E2E enter: order rename');
    await inp.fill('E2E enter: cancelled rename');
    await inp.press('Escape');
    await expect(inp).toHaveCount(0);
    await page.waitForTimeout(1000);
    await expect(h).toContainText('E2E enter: order rename');
    await page.getByTestId('order-rename').click();
    await inp.fill('E2E enter: renamed order');
    await inp.press('Enter');
    await expect(inp).toHaveCount(0);
    await expect(h).toContainText('E2E enter: renamed order', { timeout: 15_000 });
    const o = await (await page.request.get(`/api/orders/${orderId}`)).json();
    expect(o.title).toBe('E2E enter: renamed order');
    await shot(page, 'enter-03-order');
  });
});
