// 0.26.23, a measurement run on demand: what the phone asks the hub while nothing happens, on the session list and in
// an open conversation. LONGHALL_PERF=1 node mobile-runner.mjs phone-traffic
import { test, expect, type Page } from '@playwright/test';
const token = 'synthetic-local-mobile-admin-token';

const VP = { width: 393, height: 851 };
test('phone: requests and bytes per minute, idle', async ({ browser, baseURL }) => {
  test.skip(!process.env.LONGHALL_PERF, 'measurement: set LONGHALL_PERF=1');
  test.setTimeout(240000);
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const phone = await browser.newContext({ baseURL, viewport: VP, colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    const page: Page = await phone.newPage();
    const seen: { path: string; wire: number; body: number }[] = [];
    page.on('response', async res => {
      const u = new URL(res.url());
      if (!u.pathname.startsWith('/api/')) return;
      const body = await res.body().then(b => b.length, () => 0);
      const sizes = await res.request().sizes().catch(() => null);
      seen.push({ path: u.pathname.replace(/sessions\/[^/]+/, 'sessions/:sid') + (u.search ? '?…' : ''), wire: sizes ? sizes.responseBodySize : body, body });
    });
    await page.goto(new URL(grant.webUrl).pathname + new URL(grant.webUrl).hash);
    await page.getByLabel('Device name', { exact: true }).fill('Traffic phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();
    const report = (label: string, secs: number) => {
      const by = new Map<string, { n: number; wire: number; body: number }>();
      for (const s of seen) { const e = by.get(s.path) ?? { n: 0, wire: 0, body: 0 }; e.n++; e.wire += s.wire; e.body += s.body; by.set(s.path, e); }
      const total = [...by.values()].reduce((a, e) => ({ n: a.n + e.n, wire: a.wire + e.wire, body: a.body + e.body }), { n: 0, wire: 0, body: 0 });
      const per = (v: number) => Math.round(v * 60 / secs);
      console.log(`[phone-traffic] ${label}: ${per(total.n)} requests/min, ${Math.round(per(total.wire) / 1024)} kB/min on the wire (${Math.round(per(total.body) / 1024)} kB/min of JSON): ${[...by.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, e]) => `${k}×${e.n}`).join(', ')}`);
      seen.length = 0;
    };
    await page.waitForTimeout(5000); seen.length = 0;
    await page.waitForTimeout(60000);
    report('session list, 60 s', 60);
    await page.locator('.m-row').first().click();
    await expect(page.getByTestId('mobile-session')).toBeVisible();
    await page.waitForTimeout(5000); seen.length = 0;
    await page.waitForTimeout(60000);
    report('open conversation, 60 s', 60);
    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    await admin.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} });
  } finally { await admin.close(); await phone.close(); }
});
