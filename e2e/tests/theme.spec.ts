// Theme (0.18.2): Settings > Display > Appearance - System (default) / Light / Dark, kept in this browser
// (localStorage longhall-theme), applied before the first paint (public/theme.js) so a reload never flashes the other one.
import { test, expect } from '@playwright/test';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

test('theme: dark and light override the system, survive a reload, System follows the device again', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/#/settings/display');
  const html = page.locator('html');
  await expect(page.getByTestId('theme-settings')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('theme-system').locator('input')).toBeChecked();
  await expect(html).not.toHaveAttribute('data-theme', /./);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(await bg()).toBe('rgb(250, 249, 245)');
  await page.getByTestId('theme-dark').click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect.poll(bg).toBe('rgb(38, 38, 36)');
  await page.screenshot({ path: 'test-results/theme-dark.png' });
  // before the first paint after a reload: the attribute is there before the app's script runs
  await page.reload();
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('dark');
  await expect(page.getByTestId('theme-dark').locator('input')).toBeChecked({ timeout: 30_000 });
  expect(await page.locator('meta[name="theme-color"]').first().getAttribute('content')).toBe('#262624');
  // light on a dark device
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByTestId('theme-light').click();
  await expect.poll(bg).toBe('rgb(250, 249, 245)');
  // System: the device decides again
  await page.getByTestId('theme-system').click();
  await expect(html).not.toHaveAttribute('data-theme', /./);
  await expect.poll(bg).toBe('rgb(38, 38, 36)');
  expect(await page.evaluate(() => localStorage.getItem('longhall-theme'))).toBeNull();
});
