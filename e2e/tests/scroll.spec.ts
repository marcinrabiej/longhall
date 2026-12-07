// The conversation keeps where you were (0.16.22). Switching A -> B -> A comes back to the same position: the bottom
// when you were at the bottom, the same place when you were reading higher up. A session the tab has not seen (after a
// reload, beyond the 15 kept in memory, on a phone) opens at the bottom, never at the top. Desktop and phone width.
// READ-ONLY: two existing idle or ended sessions on the remote test machine are opened; their history is replaced in
// this browser by a long made-up conversation (nothing real is shown, nothing is sent). Protected sessions are never
// opened.
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { E2E, missing } from '../env';
import { apiGet, guardProtectedSessions, isProtected, sessHref } from '../helpers';

guardProtectedSessions();

const TOTAL = 400;
const PARA = 'Made-up text for the scroll test. Line after line, so the conversation is long enough to scroll through.';

function entry(line: number) {
  const at = new Date(Date.UTC(2026, 10, 11, 8, 0, line)).toISOString();
  const base = { line, uuid: `u${line}`, parentUuid: null, rawType: null, timestamp: at, isSidechain: false };
  if (line % 2) return { ...base, type: 'user', rawType: 'user', blocks: [{ kind: 'text', text: `Scroll test question ${line}` }] };
  return { ...base, type: 'assistant', rawType: 'assistant', messageId: `m${line}`, blocks: [{ kind: 'text', text: `Scroll test answer ${line}.\n\n${PARA}\n\n${PARA}\n\n${PARA}` }] };
}

/** The history of the given sessions: TOTAL made-up entries, served by page (only in this browser). */
async function fakeHistory(page: Page, sids: string[]) {
  await page.route(/\/history\?/, async route => {
    const url = new URL(route.request().url());
    if (!sids.some(s => url.pathname.includes(encodeURIComponent(s)))) return route.continue();
    const q = url.searchParams;
    const limit = Number(q.get('limit') || 150);
    let lines: number[] = [];
    if (q.has('afterLine')) lines = [];
    else if (q.has('beforeLine')) { const b = Number(q.get('beforeLine')); for (let l = Math.max(1, b - limit); l < b; l++) lines.push(l); }
    else for (let l = TOTAL - limit + 1; l <= TOTAL; l++) lines.push(l);
    await route.fulfill({ json: { entries: lines.map(entry), totalLines: TOTAL } });
  });
}

/** Two sessions on the remote test machine that are not working and not protected, most recent first. */
async function pickSessions(rq: APIRequestContext): Promise<string[]> {
  const tree = await apiGet(rq, '/api/tree');
  const m = tree.machines.find((x: any) => x.name === E2E.machine && x.status === 'online');
  if (!m) return [];
  const all = m.dirs.flatMap((d: any) => d.sessions).filter((s: any) => !isProtected(s) && s.state !== 'working' && !s.dialog);
  all.sort((a: any, b: any) => Number(a.state !== 'ended') - Number(b.state !== 'ended'));
  return all.slice(0, 2).map((s: any) => s.sessionId);
}

const pos = (page: Page) => page.locator('.conv-scroll').evaluate((el: HTMLElement) => ({ top: Math.round(el.scrollTop), gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight), h: el.scrollHeight }));

/** Opens a session inside the app (hash change, no reload) and waits for its made-up conversation to settle. */
async function open(page: Page, sid: string) {
  await page.evaluate(h => { location.hash = h.slice(1); }, sessHref(E2E.machine!, sid));
  await expect(page.getByTestId('conv-loading')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('.conv')).toContainText(`Scroll test answer ${TOTAL}`, { timeout: 30_000 });
  await page.waitForTimeout(900); // the first screen's check for older entries (300 ms) and their layout
}

async function scrollUp(page: Page, px: number) {
  // in steps, as a wheel or a finger would (each step is a scroll event)
  for (let left = px; left > 0; left -= 400) { await page.locator('.conv-scroll').evaluate((el, d) => { el.scrollTop -= d; }, Math.min(400, left)); await page.waitForTimeout(40); }
  await page.waitForTimeout(400);
}

async function atBottom(page: Page, what: string) {
  const p = await pos(page);
  expect(p.h, `${what}: the conversation is long`).toBeGreaterThan(5000);
  expect(p.gap, `${what}: at the bottom (top ${p.top}, height ${p.h})`).toBeLessThan(5);
}

async function run(page: Page, tag: string) {
  const [A, B] = await pickSessions(page.request);
  test.skip(!B, `fewer than two idle sessions on ${E2E.machine}`);
  await fakeHistory(page, [A, B]);
  await page.goto('/');
  await page.locator('[data-machine]').first().waitFor({ timeout: 30_000 });

  // a session not seen in this tab: at the bottom
  await open(page, A);
  await atBottom(page, `${tag}: A, first open`);
  // reading higher up, then B and back: the same place
  await scrollUp(page, 2400);
  const mid = await pos(page);
  expect(mid.gap, `${tag}: A scrolled up`).toBeGreaterThan(1500);
  expect(mid.top, `${tag}: A scrolled up, not at the top`).toBeGreaterThan(1500);
  await open(page, B);
  await atBottom(page, `${tag}: B, first open`);
  await open(page, A);
  const back = await pos(page);
  expect(Math.abs(back.top - mid.top), `${tag}: A after B - was at ${mid.top}, now ${back.top}`).toBeLessThan(3);
  // a little above the bottom (the start of the last answer): kept as well
  await page.getByRole('button', { name: 'To bottom' }).click();
  await scrollUp(page, 400);
  const near = await pos(page);
  expect(near.gap, `${tag}: A a little above the bottom`).toBeGreaterThan(200);
  await open(page, B);
  await atBottom(page, `${tag}: B again (was at the bottom)`);
  await open(page, A);
  expect(Math.abs((await pos(page)).top - near.top), `${tag}: A after B, a little above the bottom`).toBeLessThan(3);
  // at the bottom, B and back: at the bottom
  await page.getByRole('button', { name: 'To bottom' }).click();
  await page.waitForTimeout(300);
  await atBottom(page, `${tag}: A, to bottom`);
  await open(page, B);
  await open(page, A);
  await atBottom(page, `${tag}: A after B (was at the bottom)`);
  // after a reload nothing is kept in memory: at the bottom, not at the top
  await scrollUp(page, 2400);
  await page.reload();
  await page.locator('[data-machine]').first().waitFor({ timeout: 30_000 });
  await expect(page.getByTestId('conv-loading')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('.conv')).toContainText(`Scroll test answer ${TOTAL}`, { timeout: 30_000 });
  await page.waitForTimeout(900);
  await atBottom(page, `${tag}: A after a reload`);
}

test.describe.serial('conversation scroll position', () => {
  test.beforeAll(() => { const why = missing('machine'); test.skip(!!why, why!); });

  test('1. desktop: A -> B -> A keeps the position; a session not seen opens at the bottom', async ({ page }) => {
    await run(page, 'desktop');
  });

  test('2. phone width: the same', async ({ browser }) => {
    const ctx = await browser.newContext({ storageState: (await import('../global-setup')).STATE, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-GB' });
    const page = await ctx.newPage();
    try { await run(page, 'phone'); } finally { await ctx.close(); }
  });
});
