// 0.26.23: the panel shell after the render work (memoized sidebar rows, narrow App subscriptions, lazy pages, the
// draft written after a typing pause): relative times still tick with no hub event, a machine event still updates the
// changed row's badges and the waiting count, lazily loaded pages open from a deep link and with the back button, a
// typed draft survives a reload and leaving the session. Disposable hub with a synthetic agent (server/test/mobile-hub.mts).
import { test, expect } from '@playwright/test';
const HUB_ID = 'dddddddd-0000-0000-0000-000000000004';

test('panel shell: clock, badges, lazy pages, draft', async ({ browser, baseURL }) => {
  test.setTimeout(150000);
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1400, height: 900 } });
  await ctx.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ctx.newPage();
  // keep the panel's WebSocket reachable, to replay hub events into it
  await page.addInitScript(() => { const W = window.WebSocket; (window as any).WebSocket = class extends W { constructor(u: any, p?: any) { super(u, p); (window as any).__ws = this; } }; });
  const send = (msg: any) => page.evaluate(m => (window as any).__ws.onmessage?.({ data: JSON.stringify(m) }), msg);
  try {
    // a lazily loaded page from a deep link, another one from the sidebar, the back button
    await page.goto('/#/routines');
    await expect(page.getByTestId('nav-routines')).toHaveClass(/active/);
    await expect(page.locator('main h1, main h2').first()).toContainText('Routines', { timeout: 15000 });
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('nav-settings')).toHaveClass(/active/);
    await expect(page.locator('main h1, main h2').first()).toContainText('Settings', { timeout: 15000 });
    await page.goBack();
    await expect(page).toHaveURL(/#\/routines$/);
    await expect(page.locator('main h1, main h2').first()).toContainText('Routines');
    await page.getByTestId('nav-board').click();
    await expect(page.getByTestId('nav-board')).toHaveClass(/active/);
    await page.goBack();
    await expect(page).toHaveURL(/#\/routines$/);

    // the session view
    const tree = await (await page.request.get('/api/tree')).json();
    const node = tree.machines.find((m: any) => m.dirs.some((d: any) => d.sessions.some((s: any) => s.sessionId === HUB_ID)));
    await page.goto(`/#/s/${encodeURIComponent(node.name)}/${HUB_ID}`);
    const box = page.locator('textarea').first();
    await expect(box).toBeVisible({ timeout: 20000 });

    // relative time: a session active 40 s ago reads "now" and turns into "1 min" by itself (the shared 15 s clock)
    const other = node.dirs.flatMap((d: any) => d.sessions).find((s: any) => s.sessionId !== HUB_ID && s.state !== 'ended' && !s.depth);
    const at = (n: any, fn: (s: any) => void) => { const c = JSON.parse(JSON.stringify(n)); fn(c.dirs.flatMap((d: any) => d.sessions).find((s: any) => s.sessionId === other.sessionId)); return c; };
    const n1 = at(node, s => { s.lastActivity = new Date(Date.now() - 40e3).toISOString(); });
    await send({ type: 'machine', machine: n1 });
    const row = page.locator(`.sidebar a.sess[data-session="${other.sessionId}"]`).first();
    await expect(row.locator('.time')).toHaveText('now');
    await expect(row.locator('.time')).toHaveText('1 min', { timeout: 40000 });

    // a permission request for that session: its row gets the waiting mark, the waiting count goes up; then it goes away
    const waitingBefore = Number(await page.getByTestId('nav-waiting').locator('.pill-n').textContent().catch(() => '0')) || 0;
    const perm = { ...(node.permissions[0] || { event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'ls' } }), id: 'shell-check-perm', sessionId: other.sessionId, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600e3).toISOString() };
    await expect(row.getByTestId('sess-waiting')).toHaveCount(0);
    const n2 = at(n1, s => { s.pending = 1; }); // the hub counts the session's requests on the session too
    await send({ type: 'machine', machine: { ...n2, permissions: [...n2.permissions, perm] } });
    await expect(row.getByTestId('sess-waiting')).toBeVisible();
    await expect(page.getByTestId('nav-waiting').locator('.pill-n')).toHaveText(String(waitingBefore + 1));
    await send({ type: 'machine', machine: n1 });
    await expect(row.getByTestId('sess-waiting')).toHaveCount(0);
    // the state badge of the open session follows a session.state event
    await send({ type: 'session.state', machine: node.name, sessionId: other.sessionId, state: 'working' });
    await expect(row).toHaveAttribute('data-state', 'working');

    // the draft: a reload right after typing keeps it (written on page hide, not only after the pause)
    await box.click();
    await page.keyboard.type('draft typed just before a reload');
    await page.reload();
    await expect(page.locator('textarea').first()).toHaveValue('draft typed just before a reload', { timeout: 20000 });
    // leaving the session right after typing keeps it too
    await page.locator('textarea').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(', and more');
    await page.goto('/#/board');
    await expect(page.getByTestId('nav-board')).toHaveClass(/active/);
    await page.goBack();
    await expect(page.locator('textarea').first()).toHaveValue('draft typed just before a reload, and more', { timeout: 20000 });
    // an emptied box stays empty after a reload
    await page.locator('textarea').first().fill('');
    await page.reload();
    await expect(page.locator('textarea').first()).toBeVisible({ timeout: 20000 });
    await expect(page.locator('textarea').first()).toHaveValue('');
  } finally {
    await ctx.close();
  }
});
