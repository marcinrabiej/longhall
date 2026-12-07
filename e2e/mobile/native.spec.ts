// 0.25.0: the phone UI inside the Android shell, with a fake `LonghallDevice` bridge (Contract 2) injected before the
// app loads: lock screen, pairing by "Scan QR code", Settings (live alerts, delay, battery, update), opening a session
// from a notification (state().openSession and the `open` event), and an older shell without the 0.25 methods.
// The fake answers `request` with same-origin fetches to the disposable hub (server/test/mobile-hub.mts).
import { test, expect, type Page } from '@playwright/test';
import { fits, shot, tabs } from './phone-helpers';
const token = 'synthetic-local-mobile-admin-token';
const VIEWPORTS = [{ width: 360, height: 740 }, { width: 412, height: 915 }];
const HUB_SID = 'dddddddd-0000-0000-0000-000000000004';
const AGY = 'Landing page copy review and accessibility pass for the pricing section';

type FakeOpts = { scan: string; update: any; modern: boolean };
function fakeShell(o: FakeOpts) {
  const w = window as any;
  const keep = (k: string, v?: any) => { if (v !== undefined) sessionStorage.setItem(`fake-${k}`, JSON.stringify(v)); const t = sessionStorage.getItem(`fake-${k}`); return t ? JSON.parse(t) : null; };
  const listeners: Record<string, ((d: any) => void)[]> = {};
  w.__native = { calls: [] as string[], fire(event: string, data: any) { (listeners[event] || []).forEach(cb => cb(data)); }, open(t: any) { keep('open', t); } };
  const req = async (path: string, method: string, body?: any) => {
    const r = await fetch(path, { method, credentials: 'same-origin', headers: { 'x-longhall-client': 'device', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { /* text */ }
    return { status: r.status, body: j };
  };
  const link = () => keep('link') || { enabled: false, connected: false, lastError: null, batteryExempt: false, delaySec: 30 };
  const impl: Record<string, (x: any) => Promise<any>> = {
    state: async () => {
      const unlocked = !!keep('unlocked'); const open = unlocked ? keep('open') : null; if (open) sessionStorage.removeItem('fake-open');
      return { paired: !!keep('paired'), unlocked, notificationsEnabled: false, backgroundEnabled: false, ...(o.modern ? { version: '0.25.0', versionCode: 25000, link: link(), openSession: open } : {}) };
    },
    unlock: async () => { keep('unlocked', true); },
    pair: async ({ code, name }) => { const r = await req('/api/devices/exchange', 'POST', { code, name, transport: 'cookie' }); if (r.status === 200) keep('paired', true); return r; },
    request: async ({ path, method, body }) => req(path, method, body),
    forget: async () => { sessionStorage.removeItem('fake-paired'); },
    configureNotifications: async ({ enabled, background }) => ({ enabled, background }),
  };
  if (o.modern) Object.assign(impl, {
    configureLink: async ({ enabled, delaySec }: any) => keep('link', { ...link(), enabled, delaySec: delaySec ?? link().delaySec, connected: enabled }),
    requestBatteryExemption: async () => { keep('link', { ...link(), batteryExempt: true }); return { batteryExempt: true }; },
    checkUpdate: async () => ({ current: { version: '0.25.0', versionCode: 25000 }, available: o.update }),
    installUpdate: async () => ({ status: 'permission' }),
    scanPairingCode: async () => ({ text: o.scan }),
  });
  w.CapacitorCustomPlatform = { name: 'android' };
  w.Capacitor = {
    PluginHeaders: [{ name: 'LonghallDevice', methods: [...Object.keys(impl).map(name => ({ name, rtype: 'promise' })), { name: 'addListener', rtype: 'callback' }, { name: 'removeListener', rtype: 'callback' }] }],
    nativePromise: (_p: string, method: string, options: any) => { w.__native.calls.push(method); return impl[method](options || {}); },
    nativeCallback: (_p: string, method: string, options: any, cb: (d: any) => void) => { if (method === 'addListener') (listeners[options.eventName] ||= []).push(cb); return `cb-${Math.random()}`; },
  };
}

async function unlock(page: Page) {
  await expect(page.getByRole('heading', { name: 'Your hub. Your device.' })).toBeVisible();
  await page.getByRole('button', { name: 'Unlock Longhall' }).click();
}

test('Android shell: unlock, scan to pair, live alerts and update in Settings, open a session from a notification', async ({ browser, baseURL }) => {
  test.setTimeout(90000);
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: VIEWPORTS[0], colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    await phone.addInitScript(fakeShell, { scan: `https://phone-hub.example.ts.net/pair#code=${grant.code}`, update: { version: '0.25.1', versionCode: 25001, size: 18_400_000 }, modern: true } satisfies FakeOpts);
    const page = await phone.newPage();
    await page.goto('/mobile/');
    await unlock(page);
    // pairing: steps, Scan QR code next to paste, the hub from the scanned link
    await expect(page.getByRole('heading', { name: 'Take your sessions with you.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Paste link' })).toBeVisible();
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '7-native-pairing'); }
    await page.setViewportSize(VIEWPORTS[0]);
    await page.getByRole('button', { name: 'Scan QR code' }).click();
    await expect(page.getByLabel('Pairing link or code')).toHaveValue(/phone-hub\.example\.ts\.net/);
    await expect(page.getByText('Hub: phone-hub.example.ts.net')).toBeVisible();
    await page.getByLabel('Device name', { exact: true }).fill('Android test phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();

    // a newer APK on the hub: banner over the session list, leading to Settings
    await expect(page.getByTestId('update-banner')).toContainText('Longhall 0.25.1 is available');
    await expect(page.getByTestId('update-banner')).toContainText('You have 0.25.0');
    await fits(page);
    // 0.26.12 (owner, 6.12): the banner shows in every session too, under its header
    await page.locator('.m-row').first().click();
    await expect(page.getByRole('button', { name: 'Back to sessions' })).toBeVisible();
    await expect(page.getByTestId('update-banner')).toBeVisible();
    await fits(page);
    await page.screenshot({ path: 'screenshots/phone/0.26.12-update-banner-session.png' });
    await page.getByRole('button', { name: 'Back to sessions' }).click();
    // Settings: live alerts (switch, delay, battery), version and update
    await page.getByTestId('update-banner').click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    const alerts = page.getByRole('region', { name: 'Live alerts' });
    await alerts.getByRole('switch').check();
    await expect(alerts).toContainText('Connected to the hub');
    await alerts.getByRole('radio', { name: '2 min' }).click();
    await expect(alerts.getByRole('radio', { name: '2 min' })).toHaveAttribute('aria-checked', 'true');
    await alerts.getByRole('button', { name: 'Allow background' }).click();
    await expect(alerts).toContainText('Unrestricted');
    const app = page.getByRole('region', { name: 'App' });
    await expect(app).toContainText('0.25.0');
    await expect(app.getByTestId('update-available')).toContainText('0.25.1');
    for (const vp of VIEWPORTS) { await page.setViewportSize(vp); await fits(page); await shot(page, vp, '8-native-settings'); }
    await page.setViewportSize(VIEWPORTS[0]);
    await app.getByRole('button', { name: 'Install' }).click();
    await expect(app).toContainText('Install unknown apps');
    expect(await page.evaluate(() => (window as any).__native.calls)).toEqual(expect.arrayContaining(['configureLink', 'requestBatteryExemption', 'checkUpdate', 'installUpdate']));

    // a notification tapped while the app runs (event `open`) goes straight to that session
    await page.evaluate(sid => (window as any).__native.fire('open', { machine: 'test-node', sessionId: sid }), HUB_SID);
    await expect(page.locator('.m-head-session h1')).toHaveText(/^Refactor the hub attention/);
    // 0.26.6: Android Back in a session goes back to the list (MainActivity asks the page first), then leaves the app
    expect(await page.evaluate(() => (window as any).__longhallBack())).toBe(true);
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__longhallBack())).toBe(false);
    // reopened: the conversation is there at once from the phone's cache (no "Loading" while the read runs)
    await page.evaluate(sid => (window as any).__native.fire('open', { machine: 'test-node', sessionId: sid }), HUB_SID);
    await expect(page.locator('.m-head-session h1')).toHaveText(/^Refactor the hub attention/);
    expect(await page.getByText(/Loading the conversation/i).count()).toBe(0);
    // another tab: Back returns to Sessions
    expect(await page.evaluate(() => (window as any).__longhallBack())).toBe(true);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__longhallBack())).toBe(true);
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    // the update notice tapped while the app runs: Settings, scrolled to Install
    await page.setViewportSize({ width: 360, height: 520 });
    await page.evaluate(() => (window as any).__native.fire('openUpdate', {}));
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await expect(page.getByTestId('update-available')).toBeInViewport();
    await page.setViewportSize(VIEWPORTS[0]);
    // the app opened from a notification (state().openSession after unlock)
    await page.evaluate(() => (window as any).__native.open({ machine: 'test-node', sessionId: 'ffffffff-0000-0000-0000-000000000006' }));
    await page.reload();
    await expect(page.locator('.m-head-session h1')).toHaveText(AGY);
    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    expect((await admin.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} })).ok()).toBe(true);
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});

test('an older Android shell without the 0.25 bridge methods still pairs and keeps its notification switch', async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const phone = await browser.newContext({ baseURL, viewport: VIEWPORTS[0], reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    await phone.addInitScript(fakeShell, { scan: '', update: null, modern: false } satisfies FakeOpts);
    const page = await phone.newPage();
    await page.goto('/mobile/');
    await unlock(page);
    await page.getByRole('button', { name: 'Scan QR code' }).click();
    await expect(page.getByText('This app version cannot scan.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Scan QR code' })).toHaveCount(0);
    await page.getByLabel('Pairing link or code').fill(`https://phone-hub.example.ts.net/pair#code=${grant.code}`);
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    await tabs(page).getByRole('button', { name: 'Settings' }).click();
    const alerts = page.getByRole('region', { name: 'Live alerts' });
    await alerts.getByRole('switch').check();
    await expect(alerts.getByRole('switch')).toBeChecked();
    await expect(alerts.getByRole('radiogroup')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'App' })).toContainText('Unknown');
    expect(await page.evaluate(() => (window as any).__native.calls)).toContain('configureNotifications');
    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    expect((await admin.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} })).ok()).toBe(true);
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});
