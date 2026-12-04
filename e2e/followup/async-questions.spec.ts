import { test, expect } from '@playwright/test';

for (const width of [1440, 320]) test(`native async Codex questions at ${width}px`, async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width, height: 900 } });
  await ctx.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ctx.newPage();
  const writes: { path: string; body: any }[] = [];
  page.on('request', r => { if (r.method() === 'POST') writes.push({ path: new URL(r.url()).pathname, body: r.postDataJSON() }); });
  const open = async (sid: string) => {
    await page.goto(`/#/s/test-node/${sid}`);
    await expect(page.getByTestId('async-question')).toBeVisible();
    return page.getByTestId('async-question');
  };
  const fill = async (card: ReturnType<typeof page.getByTestId>) => {
    await card.getByRole('button', { name: /Local checks only/ }).click();
    await card.locator('textarea').nth(1).fill('Keep all existing services running.');
  };
  try {
    let card = await open(`cx-questions-${width}`);
    const references = page.getByTestId('message-references');
    await expect(references.getByText('Memory references', { exact: true })).toBeVisible();
    await expect(page.locator('.conv')).not.toContainText('<oai-mem-citation>');
    await expect(page.locator('.conv')).not.toContainText('synthetic-rollout');
    await references.locator('summary').click();
    await expect(references).toContainText('MEMORY.md:1-2 — example context');
    await expect(card.locator('.opt[aria-pressed="true"]')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Send answer' })).toBeDisabled();
    expect(writes).toHaveLength(0);
    await fill(card);
    await page.screenshot({ path: `screenshots/async-questions-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await card.getByRole('button', { name: 'Send answer' }).evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
    await expect(card).toContainText('Added to the running Codex turn.');
    const sent = writes.filter(r => r.path.endsWith('/send'));
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ force: true, queue: true });
    expect(sent[0].body.text).toContain('Answer: Local checks only. Keep services running.');
    expect(sent[0].body.text).toContain('Answer: Keep all existing services running.');
    // Another browser tab/client can reconstruct the answered state from transcript.
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByTestId('async-question')).toContainText('Answer recorded in the conversation.');
    await expect(page.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
    card = await open(`cx-unknown-${width}`);
    await page.route(`**/sessions/cx-unknown-${width}/send`, route => route.fulfill({ status: 504, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TIMEOUT', message: 'Synthetic lost acknowledgement' } }) }));
    await fill(card); await card.getByRole('button', { name: 'Send answer' }).click();
    await expect(card).toContainText('Delivery not confirmed.');
    await page.reload();
    card = page.getByTestId('async-question');
    await expect(card).toContainText('Delivery not confirmed.');
    await expect(card.locator('textarea').nth(1)).toHaveValue('Keep all existing services running.');
    await expect(card.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
    expect(writes.filter(r => r.path.includes(`/cx-unknown-${width}/send`))).toHaveLength(1);
    card = await open(`cx-queued-${width}`);
    await fill(card); await card.getByRole('button', { name: 'Send answer' }).click();
    await expect(card).toContainText('Queued on the hub.');
    await expect(page.getByTestId('session-inbox')).toContainText('Answer to Codex question');
    expect(writes.filter(r => /\/(respond|dialog|agy-decision)$/.test(r.path))).toHaveLength(0);
    await page.getByTestId('inbox-cancel').click();
    card = await open('cx-foreign');
    await expect(card).toContainText('Read-only session.');
    await expect(card.getByRole('button', { name: 'Send answer' })).toHaveCount(0);
    await expect(card.locator('textarea').first()).toBeDisabled();
  } finally { await ctx.close(); }
});
