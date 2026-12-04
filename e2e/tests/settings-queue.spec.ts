// Settings from the session header (0.16.11): a pick made while another change is still being applied waits for it
// and goes after it - the last pick per setting wins - instead of being dropped without a word; a model switch that
// Claude Code made after asking about the cached conversation says so. One idle test session on the local machine
// (never sent a message); the /set calls are caught in the test browser and answered there, nothing changes in it.
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';

guardProtectedSessions();

let machine = '';
let sid = '';

test.afterAll(async ({ browser }) => {
  if (!sid) return;
  const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
  await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
  await ctx.close();
});

test('a pick during a change waits for it (the last one per setting wins); the model switch note', async ({ page }) => {
  const tgt = sessionTarget(); // 0.16.12: the remote test machine when configured, the local one only outside working hours
  test.skip(!!tgt.why, tgt.why!);
  machine = tgt.machine;
  if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
  const TDIR = tgt.cwd;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: TDIR, name: 'e2e-settings-queue', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
  expect(r.ok(), `create: ${r.status()}`).toBeTruthy();
  sid = (await r.json()).sessionId;
  const calls: { body: any; start: number; end: number }[] = [];
  await page.route(/\/sessions\/[^/]+\/set$/, async route => {
    const body = route.request().postDataJSON();
    const c = { body, start: Date.now(), end: 0 };
    calls.push(c);
    const k = Object.keys(body).find(x => x !== 'confirm')!;
    if (calls.length === 1) await new Promise(res => setTimeout(res, 2500)); // the first change takes a while
    c.end = Date.now();
    await route.fulfill({ json: { sessionId: sid, [k]: { requested: body[k], observed: body[k], verified: true, sessionOnly: true, ...(k === 'model' ? { reread: true, label: 'Sonnet 5.5' } : {}) } } });
  });
  await page.goto(sessHref(machine, sid));
  await expect(page.locator('.sv-title .badge')).toContainText('idle', { timeout: 90_000 });
  await page.getByTestId('chip-effort').click();
  await page.getByTestId('chip-effort-medium').click();
  // while it is applied: effort high, then xhigh (the last one wins), and the mode
  await page.getByTestId('chip-effort').click();
  await page.getByTestId('chip-effort-high').click();
  await expect(page.locator('.toast', { hasText: 'applies when the current change is done' }).first()).toBeVisible();
  await page.getByTestId('chip-effort').click();
  await page.getByTestId('chip-effort-xhigh').click();
  await page.getByTestId('chip-mode').click();
  await page.getByTestId('chip-mode-acceptEdits').click();
  await shot(page, 'settings-queue-01');
  await expect.poll(() => calls.length, { timeout: 20_000 }).toBe(3);
  await page.waitForTimeout(1500);
  expect(calls.length, 'nothing more than the three').toBe(3);
  const bodies = calls.map(c => { const { confirm, ...b } = c.body; return b; });
  expect(bodies[0]).toEqual({ effort: 'medium' });
  expect(bodies.slice(1)).toEqual(expect.arrayContaining([{ effort: 'xhigh' }, { permissionMode: 'acceptEdits' }]));
  expect(calls[1].start, 'the queued picks go after the first change').toBeGreaterThanOrEqual(calls[0].end);
  // a model switch Claude Code made after asking about the cached conversation
  await page.getByTestId('chip-model').click();
  await page.getByTestId('chip-model-sonnet').click();
  await expect(page.locator('.toast', { hasText: 'reads the whole conversation again' })).toBeVisible({ timeout: 15_000 });
});
