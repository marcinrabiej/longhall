// Messages sent into a session by someone other than the user (0.16.11): the dispatcher's MCP `sessions send` (also
// delivered later by the hub's inbox) lands in the transcript as plain user text. The hub lists those sends
// (GET .../relayed, from the audit); the panel folds a user entry with the same text like a message from another
// session (sender, the start of the text, the whole on a tap). Without the list a leading "Od X:" / "Do X od Y:" marks
// one. The user's own messages stay bubbles. The inbox bar ("Messages queued for this session") is as wide as the
// conversation column and leaves when nothing waits. One idle test session on the local machine (never sent a
// message); its history, the relayed list and the inbox are made up in the test browser. Desktop and phone width.
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';

guardProtectedSessions();

const SENT = 'Please fix the draft: the second paragraph repeats the first.\nAnd keep the signature.';
const PREFIXED = 'Od Jarla: fix the text of the draft - the second paragraph repeats the first.\nSignature unchanged.';
const OWN = 'This one I typed myself in the panel.';

let machine = '';
let sid = '';

async function fakeData(page: Page, inbox: any[]) {
  await page.route(/\/history\?/, async route => {
    const url = route.request().url();
    const res = await route.fetch();
    const j = await res.json();
    if (!/afterLine=|beforeLine=/.test(url) && Array.isArray(j.entries)) {
      const last = j.entries.reduce((m: number, e: any) => Math.max(m, e.line || 0), 0);
      const at = new Date().toISOString();
      const user = (n: number, text: string) => ({ line: last + n, uuid: null, parentUuid: null, type: 'user', rawType: 'user', timestamp: at, isSidechain: false, blocks: [{ kind: 'text', text }] });
      j.entries.push(user(1, SENT), user(2, PREFIXED), user(3, OWN));
    }
    await route.fulfill({ response: res, json: j });
  });
  await page.route(/\/relayed$/, route => route.fulfill({ json: { messages: [{ at: new Date().toISOString(), actor: 'service:dispatcher (inbox #7)', text: SENT }] } }));
  await page.route(/\/inbox$/, route => route.fulfill({ json: { messages: inbox } }));
}
const row = (id: number, status: string, text: string) => ({ id, text, force: false, actor: 'service:dispatcher', reason: 'the session has an open dialog', status, error: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

test.describe.serial('messages sent through Longhall, folded; the inbox bar', () => {
  test.afterAll(async ({ browser }) => {
    if (!sid) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    await ctx.close();
  });

  test('desktop: dispatcher message and "Od X:" folded, own message a bubble; the inbox bar in the column, gone when delivered', async ({ page }) => {
    const tgt = sessionTarget(); // 0.16.12: the remote test machine when configured, the local one only outside working hours
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const TDIR = tgt.cwd;
    await page.setViewportSize({ width: 1400, height: 850 });
    await page.goto('/');
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: TDIR, name: 'e2e-relayed', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()}`).toBeTruthy();
    sid = (await r.json()).sessionId;
    await fakeData(page, [row(1, 'queued', 'Waiting message from the dispatcher')]);
    await page.goto(sessHref(machine, sid));
    const cards = page.getByTestId('relayed');
    await expect(cards).toHaveCount(2, { timeout: 30_000 });
    await expect(cards.nth(0)).toContainText('dispatcher');
    await expect(cards.nth(0)).toContainText('Please fix the draft');
    await expect(cards.nth(0)).not.toContainText('keep the signature');
    await expect(cards.nth(0)).toContainText('sent through Longhall by dispatcher');
    await expect(cards.nth(1)).toContainText('Od Jarla');
    await expect(page.locator('.msg-user .bubble', { hasText: OWN })).toBeVisible();
    await cards.nth(0).locator('.xs-head').click();
    await expect(cards.nth(0).getByTestId('cross-session-body')).toContainText('And keep the signature.');
    // the inbox bar: inside the conversation column
    const bar = page.getByTestId('session-inbox');
    await expect(bar).toBeVisible();
    const b = (await bar.boundingBox())!, c = (await page.locator('.conv').boundingBox())!;
    expect(b.width, 'bar not wider than the column').toBeLessThanOrEqual(c.width + 1);
    expect(b.x).toBeGreaterThanOrEqual(c.x - 1);
    await shot(page, 'relayed-01-desktop');
  });

  test('delivered: the bar goes away; phone width: cards and the bar fit', async ({ browser }) => {
    test.skip(!sid, 'needs the session of the first test');
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await ctx.newPage();
    try {
      await fakeData(page, [row(1, 'delivered', 'Delivered message'), row(2, 'cancelled', 'Cancelled message')]);
      await page.goto(sessHref(machine, sid));
      await expect(page.getByTestId('relayed')).toHaveCount(2, { timeout: 30_000 });
      await expect(page.getByTestId('session-inbox')).toHaveCount(0);
      const b = (await page.getByTestId('relayed').nth(0).locator('.xs-card').boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(390);
      await shot(page, 'relayed-02-phone');
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      // waiting again: the bar is back and fits the screen
      await fakeData(page, [row(3, 'queued', 'Another waiting message from the dispatcher, quite long so that it wraps on a phone screen')]);
      await page.reload();
      const bar = page.getByTestId('session-inbox');
      await expect(bar).toBeVisible({ timeout: 30_000 });
      const bb = (await bar.boundingBox())!;
      expect(bb.x).toBeGreaterThanOrEqual(0);
      expect(bb.x + bb.width).toBeLessThanOrEqual(390);
    } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await ctx.close(); }
  });
});
