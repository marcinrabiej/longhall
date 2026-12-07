// The "more" menu of the session panel for ended sessions (0.16.25). A Codex thread closed with "sessions kill" has no
// Clear and no Close, so "…" stood alone at the left edge of the panel; its menu was aligned to the button's right edge,
// opened to the left, outside the panel, and showed as an empty white box (11.11, Marcin). Now it opens inside the
// panel and offers "Reopen" (the agent loads the closed thread again) and "Log". An ended Claude Code session and a
// Codex thread of another client have no action bar at all. A live Codex thread keeps Clear, Close and the menu on the
// right. The sessions are made up in the test browser (../fake.ts); the restart call is caught - nothing reaches a machine.
import { test, expect, type Page, type Locator } from '@playwright/test';
import { E2E, missing } from '../env';
import { shot, guardProtectedSessions, sessHref } from '../helpers';
import { fakeLive, fakeSession } from '../fake';

guardProtectedSessions();

const inside = async (inner: Locator, outer: Locator) => {
  const a = (await inner.boundingBox())!, b = (await outer.boundingBox())!;
  return a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1;
};

test('ended sessions: the "more" menu opens inside the panel with real items, or there is no menu', async ({ page }) => {
  const why = missing('localMachine');
  test.skip(!!why, why!);
  const M = E2E.localMachine!;
  await page.setViewportSize({ width: 1440, height: 900 });
  const live = await fakeLive(page);
  const restarts: string[] = [];
  await page.route(/\/api\/machines\/[^/]+\/sessions\/[^/]+\/restart$/, async route => { restarts.push(route.request().url()); await route.fulfill({ json: { ok: true } }); });
  const P = '/tmp/e2e-ended-menu';
  const codex = (o: { name: string; state: string; managed: boolean }) => ({ ...fakeSession({ name: o.name, cwd: P, state: o.state }), tool: 'codex', managed: o.managed, writable: o.managed, pid: null, tmux: null, model: 'gpt-test', configuredModel: 'gpt-test', permissionMode: 'never', stateSource: 'longhall' });
  const closed = codex({ name: 'Codex closed e2e', state: 'ended', managed: true });
  const foreign = codex({ name: 'Codex foreign e2e', state: 'ended', managed: false });
  const idle = codex({ name: 'Codex idle e2e', state: 'idle', managed: true });
  const claude = fakeSession({ name: 'Claude ended e2e', cwd: P, state: 'ended', minutesAgo: 30 });
  live.addDir(M, { path: P, name: 'e2e-ended-menu', configured: false, aliases: [], markers: [], sessions: [closed, foreign, idle, claude] });

  const open = async (s: any) => {
    await page.goto(sessHref(M, s.sessionId));
    const panel = page.getByTestId('session-panel');
    if (!(await panel.isVisible().catch(() => false))) await page.getByRole('button', { name: /panel/i }).first().click().catch(() => {});
    await expect(panel).toBeVisible({ timeout: 30_000 });
    return panel;
  };
  await page.goto('/');
  await expect(page.getByTestId('session-panel').or(page.locator('.dir').first())).toBeVisible({ timeout: 30_000 });

  // the closed Codex thread: the menu opens inside the panel with Reopen and Log
  let panel = await open(closed);
  const more = panel.getByTestId('session-more');
  await expect(more).toBeVisible();
  await more.click();
  const menu = panel.getByTestId('session-more-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText([/Reopen/, /Log/]);
  expect(await inside(menu, panel), 'the menu lies inside the panel').toBe(true);
  for (const item of await menu.getByRole('menuitem').all()) { await expect(item).toBeInViewport(); expect(await inside(item, panel)).toBe(true); }
  await shot(page, 'ended-menu-01-codex-closed');
  await menu.getByTestId('restart').click();
  await expect(page.getByText('Reopen Codex thread')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(restarts).toEqual([]);

  // a Codex thread of another client and an ended Claude Code session: no action bar, no empty menu
  panel = await open(foreign);
  await expect(panel.getByTestId('session-more')).toHaveCount(0);
  await expect(panel.getByTestId('codex-actions')).toHaveCount(0);
  panel = await open(claude);
  await expect(panel.getByTestId('session-more')).toHaveCount(0);

  // a live Codex thread: Clear and Close stay, the menu still opens inside the panel, with Restart
  panel = await open(idle);
  await expect(panel.getByTestId('clear')).toBeVisible();
  await expect(panel.getByTestId('kill')).toBeVisible();
  await panel.getByTestId('session-more').click();
  await expect(panel.getByTestId('session-more-menu').getByRole('menuitem').first()).toHaveText(/Restart/);
  expect(await inside(panel.getByTestId('session-more-menu'), panel)).toBe(true);
  await shot(page, 'ended-menu-02-codex-live');
  expect(live.answers).toEqual([]);
});
