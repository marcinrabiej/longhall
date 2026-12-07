import { test, expect } from '@playwright/test';

for (const width of [1440, 320]) test(`Codex Enter feedback precedes transport ACK at ${width}px`, async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
  await ctx.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ctx.newPage();
  let held: any;
  let sends = 0;
  await page.route('**/cx-working/send', async route => { sends++; held = route; });
  try {
    await page.goto('/#/s/test-node/cx-working');
    const input = page.getByTestId('codex-composer').locator('textarea');
    // 0.18.10: the fixture's pending Codex question takes the dock; open the input box as a user would
    await expect(page.getByTestId('dock-write')).toBeVisible(); await page.getByTestId('dock-write').click();
    await expect(input).toBeVisible();
    await input.fill('Follow-up while a tool is running');
    await input.evaluate(el => { for (let i = 0; i < 2; i++) el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    await expect(input).toHaveValue('', { timeout: 1000 });
    await expect(page.locator('.msg-meta').filter({ hasText: /^sending…$/ })).toBeVisible({ timeout: 1000 });
    await expect.poll(() => sends).toBe(1);
    await input.fill('Next draft');
    await input.press('Enter');
    expect(sends).toBe(1);
    await held.fulfill({ json: { ok: true, steered: true } });
    await expect(page.getByText('Added to the running Codex turn', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('Next draft');
    await expect(page.locator('.msg-meta').filter({ hasText: /^added to the running turn$/ })).toBeVisible();
    await input.press('Enter');
    await expect.poll(() => sends).toBe(2);
    await expect(input).toHaveValue('');
    await input.fill('New text typed during send');
    await held.fulfill({ json: { ok: true, via: 'exec' } });
    await expect(page.getByText(/Delivery not confirmed:/)).toBeVisible();
    await expect(input).toHaveValue('Next draft\nNew text typed during send');
    expect(sends).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `screenshots/incident-send-feedback-${width}.png` });
  } finally { await ctx.close(); }
});
