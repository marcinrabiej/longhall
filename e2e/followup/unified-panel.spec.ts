import { test, expect } from '@playwright/test';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVv0AAAAASUVORK5CYII=';
for (const width of [1440, 320]) test(`shared images, question dock and USD at ${width}px`, async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
  await ctx.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ctx.newPage();
  const writes: any[] = [];
  page.on('request', r => { if (r.method() === 'POST') writes.push({ path: new URL(r.url()).pathname, body: r.postDataJSON() }); });
  const paste = async (kind: string) => page.locator('.composer textarea').evaluate((el, { png, kind }) => {
    const data = new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'sample.png', { type: 'image/png' }));
    el.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }) : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  }, { png, kind });
  try {
    for (const sid of ['agy-working', 'claude-managed']) {
      await page.goto(`/#/s/test-node/${sid}`); await expect(page.locator('.composer textarea')).toBeVisible();
      await paste('paste'); await expect(page.getByAltText('Attached image')).toHaveCount(1);
      await page.route(`**/${sid}/upload`, r => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'OFFLINE', message: 'Synthetic upload failure' } }) }));
      await page.getByTestId('send-btn').click(); await expect(page.locator('.toast')).toContainText('Synthetic upload failure');
      await expect(page.getByAltText('Attached image')).toHaveCount(1);
      expect(writes.filter(x => x.path.endsWith(`/${sid}/send`))).toHaveLength(0);
      await page.unroute(`**/${sid}/upload`);
      while (await page.locator('.toast').count()) await page.locator('.toast').first().click();
      await page.getByTestId('send-btn').click(); await expect(page.getByAltText('Attached image')).toHaveCount(0);
      const sent = writes.filter(x => x.path.endsWith(`/${sid}/send`)); expect(sent).toHaveLength(1);
      expect(sent[0].body.text).toBe(sid.startsWith('agy') ? `Attached image: \"/synthetic/uploads/${sid}.png\" (open with the image viewer).` : `/synthetic/uploads/${sid}.png`);
      if (sid.startsWith('agy')) { expect(sent[0].body).toMatchObject({ force: false, queue: true, queueUntilIdle: true }); await expect(page.getByTestId('session-inbox')).toBeVisible(); }
      while (await page.locator('.toast').count()) await page.locator('.toast').first().click();
      await paste('drop'); await expect(page.getByAltText('Attached image')).toHaveCount(1);
      await page.getByRole('button', { name: 'Remove image', exact: true }).click();
      while (await page.locator('.toast').count()) await page.locator('.toast').first().click();
    }
    for (const sid of ['cx-working', 'agy-working']) {
      await page.goto(`/#/s/test-node/${sid}`);
      if (!(await page.getByTestId('session-panel').isVisible())) await page.getByTestId('toggle-panel').click();
      const usd = page.getByTestId('usage-usd'); await expect(usd).toContainText('$');
      await page.getByTestId('tip-usage-usd').click(); await expect(page.getByText(/Standard API price list equivalent/)).toBeVisible();
      if (sid.startsWith('agy')) await expect(page.getByText(/Antigravity does not record historical model/)).toBeVisible();
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `screenshots/unified-usage-${sid}-${width}.png` });
    }
    await page.goto('/#/s/test-node/agy-permission');
    if (width === 320 && await page.getByTestId('session-panel').isVisible()) await page.getByRole('button', { name: 'Close panel', exact: true }).click();
    const card = page.getByTestId('tui-dialog'); await expect(card).toBeVisible();
    await expect(card).toHaveClass(/perm/); await expect(page.getByTestId('agy-allow-once')).toBeVisible();
    await page.getByTestId('agy-allow-once').click(); await expect(page.getByRole('dialog')).toContainText('Allow this Antigravity action once?');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(writes.filter(x => x.path.endsWith('/agy-decision'))).toHaveLength(0);
    await page.screenshot({ path: `screenshots/unified-agy-question-${width}.png` });
  } finally { await ctx.close(); }
});
