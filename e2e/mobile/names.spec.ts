// 0.16.30: role names - "Sindri · Builder" (Norse, default) or "Builder" (English) on the panel and the phone, one
// setting on the hub (Settings > Display). Disposable hub with a synthetic agent (server/test/mobile-hub.mts).
import { test, expect } from '@playwright/test';
const shots = 'screenshots';

test('role names: norse by default on the panel and the phone, english from Settings > Display', async ({ browser, baseURL }) => {
  // the panel: a web session cookie only (a bearer would be the admin token, which may not change display settings)
  const admin = await browser.newContext({ baseURL, viewport: { width: 1400, height: 900 } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: { width: 393, height: 851 } });
  const panel = await admin.newPage(), page = await phone.newPage();
  try {
    const order = await panel.request.post('/api/orders', { data: { title: 'Synthetic order for role names', brief: 'Made-up brief.', role: 'builder', machine: 'test-node', cwd: '/home/dev/longhall-test' } });
    expect(order.ok()).toBe(true);
    const { order: o } = await order.json();

    // board: a short card chip = the persona, the full name in the tooltip
    await panel.goto('/#/board');
    const card = panel.getByTestId('role-chip').first();
    await expect(card).toHaveText('Sindri');
    await expect(card).toHaveAttribute('title', 'Sindri · Builder (role builder)');
    await panel.screenshot({ path: `${shots}/names-norse-board.png` });
    // order page: the full name
    await panel.goto(`/#/o/${o.id}`);
    await expect(panel.getByTestId('role-chip').first()).toHaveText('Sindri · Builder');
    await panel.screenshot({ path: `${shots}/names-norse-order.png` });
    // session details: the name with the role id
    await panel.goto('/#/s/test-node/aaaaaaaa-0000-0000-0000-000000000001');
    await panel.getByRole('button', { name: 'Info', exact: true }).click();
    await expect(panel.getByTestId('session-role')).toHaveText('Sindri · Builder (builder)');
    await panel.screenshot({ path: `${shots}/names-norse-session.png` });
    // New order dialog: the role picker
    await panel.goto('/#/board');
    await panel.getByTestId('new-order').click();
    const pick = panel.locator('select').filter({ has: panel.locator('option[value="builder"]') }).first();
    await expect(pick.locator('option[value="builder"]')).toHaveText('Sindri · Builder');
    await expect(pick.locator('option[value="jarl"]')).toHaveText('Jarl · Chief of Staff');
    await pick.selectOption('jarl');
    await expect(panel.getByTestId('order-role-info')).toContainText('Jarl · Chief of Staff (jarl)');
    await panel.screenshot({ path: `${shots}/names-norse-new-order.png` });
    await panel.keyboard.press('Escape');

    // phone: pair, the session list with the names
    const g = await (await panel.request.post('/api/devices/pairing', { data: { readonly: true } })).json();
    await page.goto(new URL(g.webUrl).pathname + new URL(g.webUrl).hash);
    await page.getByLabel('Device name', { exact: true }).fill('Names phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    await expect(page.getByTestId('mobile-role')).toHaveText(['Jarl · Chief of Staff', 'Sindri · Builder']);
    await page.screenshot({ path: `${shots}/names-norse-phone.png`, fullPage: true });

    // Settings > Display: switch to English
    await panel.goto('/#/settings/display');
    await expect(panel.getByTestId('names-norse').locator('input')).toBeChecked();
    await panel.screenshot({ path: `${shots}/names-settings-norse.png` });
    await panel.getByTestId('names-english').click();
    await expect(panel.getByTestId('names-english').locator('input')).toBeChecked();
    await panel.screenshot({ path: `${shots}/names-settings-english.png` });
    await panel.goto('/#/board');
    await expect(panel.getByTestId('role-chip').first()).toHaveText('Builder');
    await panel.screenshot({ path: `${shots}/names-english-board.png` });
    await panel.goto('/#/s/test-node/aaaaaaaa-0000-0000-0000-000000000001');
    await expect(panel.getByTestId('session-role')).toHaveText('Builder (builder)');
    // 0.26.23: the phone reads the setting when it comes back to the front (and once a minute), not every 5 s
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('mobile-role')).toHaveText(['Chief of Staff', 'Builder'], { timeout: 12000 });
    await page.screenshot({ path: `${shots}/names-english-phone.png`, fullPage: true });
    // a device may read the setting, never change it
    expect((await page.request.post('/api/settings/display', { data: { names: 'norse' }, headers: { 'x-longhall-client': 'device' } })).status()).toBe(403);
    // leave the shared disposable hub as the other specs expect it: no extra device, the default names
    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    expect((await panel.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} })).ok()).toBe(true);
    expect((await panel.request.post('/api/settings/display', { data: { names: 'norse' } })).ok()).toBe(true);
  } finally { await admin.close(); await phone.close(); }
});
