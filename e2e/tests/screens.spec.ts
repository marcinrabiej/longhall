// English screenshots of the main views into LONGHALL_E2E_SHOTS_DIR as en-<view>.png (docs and README material).
// READ-ONLY: dialogs are opened and closed with Cancel, nothing is submitted, no Allow / Deny / Send is clicked,
// no message is typed. Sessions are picked at runtime through the API; protected sessions are never opened.
import { test, expect, type Page } from '@playwright/test';
import { apiGet, guardProtectedSessions, isProtected, sessHref, shot } from '../helpers';

guardProtectedSessions();

const settle = (page: Page, ms = 800) => page.waitForTimeout(ms);
async function cancelDialog(page: Page) {
  await page.locator('.modal-foot').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.modal')).toHaveCount(0);
}

test.describe.serial('English screenshots', () => {
  test('tree (home)', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-machine]').first().waitFor({ timeout: 30_000 });
    await page.locator('.sidebar .sess').first().waitFor({ timeout: 30_000 }).catch(() => {});
    await settle(page);
    await shot(page, 'en-tree');
  });

  test('session view (read-only)', async ({ page }) => {
    await page.goto('/');
    const tree = await apiGet(page.request, '/api/tree');
    const all: { machine: string; s: any }[] = [];
    for (const m of tree.machines) if (m.status === 'online') for (const d of m.dirs) for (const s of d.sessions) if (!isProtected(s) && s.state !== 'ended') all.push({ machine: m.name, s });
    all.sort((a, b) => Number(b.s.managed) - Number(a.s.managed) || Date.parse(b.s.lastActivity || 0) - Date.parse(a.s.lastActivity || 0));
    const pick = all[0];
    test.skip(!pick, 'no live session to show');
    await page.goto(sessHref(pick.machine, pick.s.sessionId));
    await page.locator('.msg, .note, .tool').first().waitFor({ timeout: 60_000 }).catch(() => {});
    if (!(await page.getByTestId('session-panel').count())) await page.getByTestId('toggle-panel').click();
    await settle(page, 1500);
    await shot(page, 'en-session');
  });

  test('board and order', async ({ page }) => {
    await page.goto('/#/board');
    await expect(page.getByTestId('board-page')).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await shot(page, 'en-board');
    const orders = (await apiGet(page.request, '/api/orders?all=1')).orders as any[];
    if (!orders.length) { console.log('[screens] no orders - order page skipped'); return; }
    const o = orders.find(x => x.status === 'review') || orders.find(x => x.status === 'done') || orders[0];
    await page.goto(`/#/o/${o.id}`);
    await expect(page.getByTestId('order-status')).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await shot(page, 'en-order');
  });

  test('routines', async ({ page }) => {
    await page.goto('/#/routines');
    await expect(page.getByTestId('routines-page')).toBeVisible();
    await expect(page.getByTestId('longhall-routines')).toBeVisible();
    await settle(page, 1500);
    await shot(page, 'en-routines');
  });

  test('usage', async ({ page }) => {
    await page.goto('/#/usage');
    await expect(page.getByTestId('current-week')).toBeVisible({ timeout: 240_000 });
    await settle(page, 1500);
    await shot(page, 'en-usage');
  });

  test('notifications, audit log, waiting for you', async ({ page }) => {
    await page.goto('/#/notifications');
    await expect(page.getByTestId('notices-page')).toBeVisible();
    await settle(page);
    await shot(page, 'en-notifications');
    await page.goto('/#/audit');
    await expect(page.locator('table.t')).toBeVisible({ timeout: 30_000 });
    await settle(page);
    await shot(page, 'en-audit');
    await page.goto('/#/waiting');
    await settle(page);
    await shot(page, 'en-waiting');
  });

  test('dialogs: new session, new order, add machine (opened, then cancelled)', async ({ page }) => {
    await page.goto('/');
    await page.locator('[data-machine]').first().waitFor({ timeout: 30_000 });
    await page.getByTestId('new-session').click();
    await expect(page.getByTestId('ns-machine')).toBeVisible();
    await settle(page, 500);
    await shot(page, 'en-new-session');
    await cancelDialog(page);

    await page.goto('/#/board');
    await page.getByTestId('new-order').click();
    await expect(page.getByTestId('order-title')).toBeVisible();
    await settle(page, 500);
    await shot(page, 'en-new-order');
    await cancelDialog(page);

    await page.goto('/');
    await page.getByTestId('add-machine').click();
    await expect(page.getByTestId('am-name')).toBeVisible();
    await settle(page, 300);
    await shot(page, 'en-add-machine');
    await cancelDialog(page);
  });
});
