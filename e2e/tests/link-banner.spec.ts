// The lost-connection banner (0.18.5): instead of a bare "reconnecting" it says what is wrong and since when - the tunnel
// down with its reason (the local panel proxy's 503 + X-Longhall-Tunnel: down), the hub server not answering behind a
// working tunnel (502 + X-Longhall-Tunnel: up), no network on this computer - with a "Retry now" button, and it goes away
// when the live connection is back. Read-only: the live connection is held closed and /api/health answered in the browser.
import { test, expect } from '@playwright/test';
import { shot, guardProtectedSessions } from '../helpers';

guardProtectedSessions();

const since = new Date(Date.now() - 95_000).toISOString();
const tunnelDown = (state: string, detail: string, error: string, nextIn: number | null) => ({
  status: 503, headers: { 'x-longhall-tunnel': 'down', 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify({ ok: false, upstream: 'refused', tunnel: { v: 1, state, since, stateSince: since, detail, error, attempt: 3, next: nextIn === null ? null : Math.round(Date.now() / 1000) + nextIn, machine: 'mac', hub: 'hub.example' } }),
});

test('banner: tunnel down (refused login), hub not answering, offline, then back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/');
  await expect(page.locator('[data-machine]').first()).toBeVisible({ timeout: 30_000 });
  let hold = true;
  let health: any = tunnelDown('auth', 'The hub refused the login from this network (outside its allowed addresses it may ask for a second factor, which the tunnel cannot give). Tries again every 2 min or at once on another network.', 'marcin@hub: Permission denied (keyboard-interactive).', 140);
  await page.routeWebSocket(/\/api\/ws/, ws => { if (hold) ws.close(); else ws.connectToServer(); });
  await page.route(/\/api\/health/, route => (hold ? route.fulfill(health) : route.continue()));
  let retried = 0;
  await page.route(/\/__longhall\/tunnel\/retry/, route => { retried++; return route.fulfill({ status: 202, body: '{"ok":true}' }); });
  await page.reload();

  const banner = page.getByTestId('link-banner');
  await expect(banner).toHaveAttribute('data-kind', 'tunnel', { timeout: 15_000 });
  await expect(banner).toContainText('login refused from this network');
  await expect(banner).toContainText(/since \d\d:\d\d:\d\d \(1 min \d+ s\)/);
  await expect(banner).toContainText(/Next try in 2 min/);
  await expect(banner).toContainText('Permission denied');
  await shot(page, 'link-banner-auth');
  await banner.getByTestId('link-retry').click();
  await expect.poll(() => retried).toBe(1);

  health = { status: 502, headers: { 'x-longhall-tunnel': 'up', 'content-type': 'application/json' }, body: '{"ok":false,"upstream":"closed","tunnel":{"v":1,"state":"up"}}' };
  await expect(banner).toHaveAttribute('data-kind', 'hub-down', { timeout: 10_000 });
  await expect(banner).toContainText('The hub server is not answering');
  await shot(page, 'link-banner-hub-down');

  await page.context().setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(banner).toHaveAttribute('data-kind', 'offline', { timeout: 10_000 });
  await expect(banner).toContainText('No network on this computer');
  await page.context().setOffline(false);

  // phone width: the banner fits without a horizontal scroll
  await page.setViewportSize({ width: 390, height: 800 });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(0);
  await shot(page, 'link-banner-phone');

  hold = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-machine]').first()).toBeVisible();
  // the "Live connection back after N s" toast is not checked here: a socket closed by routeWebSocket opens in the page
  // first, so every try restarts the outage clock (a tunnel that is down never opens it; checked on a test tunnel)
});
