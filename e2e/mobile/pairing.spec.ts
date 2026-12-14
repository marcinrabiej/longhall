import { test, expect } from '@playwright/test';
const token = 'synthetic-local-mobile-admin-token';
const sid = 'aaaaaaaa-0000-0000-0000-000000000001';
test('panel QR → PWA pairing → message → confirmed approvals and questions → immediate disconnect', async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: { width: 393, height: 851 } });
  const panel = await admin.newPage(), page = await phone.newPage();
  try {
    await panel.goto('/#/phone');
    await panel.getByRole('button', { name: 'Create pairing code', exact: true }).click();
    const link = panel.getByTestId('pairing-link');
    await expect(link).toBeVisible();
    await expect(panel.getByAltText('Scan to pair with this hub')).toBeVisible();
    const url = (await link.getAttribute('href'))!;
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Take your sessions with you.' })).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    await page.getByLabel('Device name', { exact: true }).fill('Test phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    await page.screenshot({ path: 'screenshots/mobile-sessions.png', fullPage: true });
    await panel.screenshot({ path: 'screenshots/mobile-phone-panel.png', fullPage: true });
    expect((await phone.cookies()).find(c => c.name === 'longhall_device')?.httpOnly).toBe(true);
    expect(await page.evaluate(() => localStorage.length)).toBe(0);
    expect(await page.evaluate(() => document.cookie)).not.toContain('longhall_device');
    await page.getByRole('button', { name: /test-m/i }).first().click();
    await expect(page.getByText('Ready for your message.')).toBeVisible();
    await page.getByLabel('Message', { exact: true }).fill('Phone message fixture');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText('Phone message fixture', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to sessions' }).click();
    const tabs = page.getByRole('navigation', { name: 'Phone navigation' });
    await tabs.getByRole('button', { name: /Needs you/ }).click();
    const testM = page.getByRole('region', { name: 'test-m' });
    const bash = testM.getByTestId('wait-permission');
    // 0.25.4: a card answer goes at once, no confirmation sheet
    await page.screenshot({ path: 'screenshots/mobile-confirm.png', fullPage: true });
    await bash.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect(testM.getByRole('heading', { name: 'Bash', exact: true })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 0.26.12: one question with one choice - the tap is the answer; the card collapses to the answer at once
    await testM.getByLabel('Blue', { exact: true }).click();
    await expect(testM.getByTestId('wait-question')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(testM).toHaveCount(0);
    await tabs.getByRole('button', { name: 'Settings' }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect.poll(() => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration('/mobile/')))).toBe(true);
    const manifest = await (await phone.request.get('/mobile/manifest.webmanifest')).json();
    expect(manifest.start_url).toBe('/mobile/');
    await page.reload();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    await expect(panel.getByText('Test phone', { exact: true })).toBeVisible();
    await panel.locator('.phone-device').filter({ hasText: 'Test phone' }).getByRole('button', { name: 'Disconnect', exact: true }).click();
    const denied = await phone.request.get('/api/tree'); expect(denied.status()).toBe(401);
    await expect(page.getByRole('heading', { name: 'Take your sessions with you.' })).toBeVisible();
    await expect(page.getByText('Ready for your message.')).toHaveCount(0);
    // Reusing the QR never creates another device.
    await page.goto(url); await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('alert')).toContainText('invalid, expired or already used');
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});

test('read-only pairing and offline navigation never queue a write or cache private responses', async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: { width: 393, height: 851 } });
  try {
    const response = await admin.request.post('/api/devices/pairing', { data: { readonly: true } });
    const grant = await response.json(); const page = await phone.newPage();
    await page.goto(grant.webUrl); await page.getByRole('button', { name: 'Pair this device' }).click();
    await page.getByRole('navigation', { name: 'Phone navigation' }).getByRole('button', { name: 'Settings' }).click();
    const access = page.getByRole('region', { name: 'This device' });
    await expect(access).toContainText('My phone');
    await expect(access).toContainText('Read-only');
    await page.getByRole('navigation', { name: 'Phone navigation' }).getByRole('button', { name: 'Sessions' }).click();
    await page.getByRole('button', { name: /test-m/i }).first().click();
    await expect(page.getByText('This device has read-only access.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send message' })).toHaveCount(0);
    const denied = await phone.request.post(`/api/machines/test-node/sessions/${sid}/send`, { data: { text: 'No' } }); expect(denied.status()).toBe(403);
    await expect.poll(() => page.evaluate(async () => !!navigator.serviceWorker.controller)).toBe(true);
    expect(await page.evaluate(() => caches.keys())).toEqual([]);
    await phone.setOffline(true); await page.reload();
    // 0.25.8: Offline is shown after the hub stayed unreachable for 12 s (OFFLINE_AFTER_MS), not at the first failed read
    await expect(page.getByRole('heading', { name: 'Hub unreachable' })).toBeVisible({ timeout: 20000 });
    await phone.setOffline(false); await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});
