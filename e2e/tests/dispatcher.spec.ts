// Dispatcher settings (0.16.7; in Settings since 0.16.27, before above the board): "Codex threads with full access" is off by default; turning it on asks
// for a confirmation first. The hub API is answered in the browser (route), so nothing changes on the real hub; the
// hub side (web session only, audit, the guard for service tokens) is covered by server/test/codex.test.mts.
import { test, expect } from '@playwright/test';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

test('board: the dispatcher Codex full access switch is off, turning it on asks first, off again without asking; the default mode', async ({ page }) => {
  let state: any = { codexFullAccess: false, defaultMode: 'default', changedAt: null as string | null, changedBy: null as string | null };
  const posts: any[] = [];
  await page.route('**/api/settings/dispatcher', async route => {
    if (route.request().method() === 'POST') {
      const b = route.request().postDataJSON();
      posts.push(b);
      state = { ...state, ...b, changedAt: new Date().toISOString(), changedBy: 'web:test' };
    }
    await route.fulfill({ json: state });
  });
  await page.goto('/#/settings');
  const box = page.getByTestId('dispatcher-settings');
  await expect(box).toContainText('Off: the dispatcher may start Codex threads only with a sandbox');
  await expect(page.getByTestId('disp-codex-full')).not.toBeChecked();
  // on: a confirmation first; cancel keeps it off
  await page.getByTestId('disp-codex-full').click({ force: true });
  await expect(page.locator('.modal')).toContainText('Codex threads with full access for the dispatcher?');
  await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
  expect(posts).toEqual([]);
  await page.getByTestId('disp-codex-full').click({ force: true });
  await page.locator('.modal').getByRole('button', { name: 'Turn on' }).click();
  await expect(box).toContainText('On: the dispatcher may start and switch Codex threads');
  await expect(page.getByTestId('disp-codex-full')).toBeChecked();
  // off: no confirmation
  await page.getByTestId('disp-codex-full').click({ force: true });
  await expect(box).toContainText('Off:');
  expect(posts).toEqual([{ codexFullAccess: true }, { codexFullAccess: false }]);
  // 0.16.9: the default mode for orders and sessions without one
  await expect(page.getByTestId('disp-default-mode')).toHaveValue('default');
  await page.getByTestId('disp-default-mode').selectOption('auto');
  await expect(page.getByTestId('disp-default-mode')).toHaveValue('auto');
  expect(posts[2]).toEqual({ defaultMode: 'auto' });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('board: the dispatcher Antigravity auto mode switch (0.16.13) is off, says what auto does, turning it on asks first', async ({ page }) => {
  let state: any = { codexFullAccess: false, defaultMode: 'default', agyAuto: false, changedAt: null as string | null, changedBy: null as string | null };
  const posts: any[] = [];
  await page.route('**/api/settings/dispatcher', async route => {
    if (route.request().method() === 'POST') {
      const b = route.request().postDataJSON();
      posts.push(b);
      state = { ...state, ...b, changedAt: new Date().toISOString(), changedBy: 'web:test' };
    }
    await route.fulfill({ json: state });
  });
  await page.goto('/#/settings');
  const sw = page.getByTestId('disp-agy-auto');
  await expect(sw).toBeVisible({ timeout: 30_000 });
  await expect(sw).not.toBeChecked();
  const desc = page.getByTestId('disp-agy-auto-desc');
  await expect(desc).toContainText('Off: the dispatcher starts Antigravity sessions only in modes that ask');
  await expect(desc).toContainText('reviewed by a separate agent');
  await expect(desc).toContainText('not --dangerously-skip-permissions');
  // on: a confirmation first; cancelled = nothing sent
  await sw.click({ force: true });
  const modal = page.locator('.modal');
  await expect(modal).toContainText('Antigravity auto mode for the dispatcher?');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  expect(posts).toEqual([]);
  await expect(sw).not.toBeChecked();
  await sw.click({ force: true });
  await page.locator('.modal').getByRole('button', { name: 'Turn on' }).click();
  await expect(sw).toBeChecked();
  expect(posts).toEqual([{ agyAuto: true }]);
  await expect(desc).toContainText('On: the dispatcher may start and restart Antigravity (agy) sessions in auto mode');
  // off again without asking
  await sw.click({ force: true });
  await expect(sw).not.toBeChecked();
  expect(posts).toEqual([{ agyAuto: true }, { agyAuto: false }]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
