// The session tree (0.16.11): a directory's "Ended" and "Older" groups come after its sub-projects and live sessions
// (Ended first) and are indented like its sessions - a sub-project's Ended group looked like its parent's, in the middle
// of the parent's sub-projects; an ended session does not make a live one with the same name "(2)". The directories and
// sessions are made up in the test browser (../fake.ts); nothing is created on a machine.
import { test, expect } from '@playwright/test';
import { E2E, missing } from '../env';
import { shot, guardProtectedSessions } from '../helpers';
import { fakeLive, fakeSession } from '../fake';

guardProtectedSessions();

test('Ended after the live sessions, indented like its directory; no "(2)" next to an ended namesake', async ({ page }) => {
  const why = missing('localMachine');
  test.skip(!!why, why!);
  const M = E2E.localMachine!;
  await page.setViewportSize({ width: 1280, height: 900 });
  const live = await fakeLive(page);
  const P = '/tmp/e2e-tree-parent', C = `${P}/website`;
  live.addDir(M, { path: P, name: 'e2e-tree-parent', configured: false, aliases: [], markers: [], sessions: [
    fakeSession({ name: 'Aboutcars e2e', cwd: P, state: 'idle', minutesAgo: 1 }),
    fakeSession({ name: 'Aboutcars e2e', cwd: P, state: 'ended', minutesAgo: 30 }),
    fakeSession({ name: 'Second live e2e', cwd: P, state: 'working', minutesAgo: 2 }),
  ] });
  live.addDir(M, { path: C, name: 'website', configured: false, parent: P, aliases: [], markers: ['CLAUDE.md'], sessions: [
    fakeSession({ name: 'Website ended e2e', cwd: C, state: 'ended', minutesAgo: 20 }),
    fakeSession({ name: 'Website live e2e', cwd: C, state: 'idle', minutesAgo: 3 }),
  ] });
  await page.goto('/');
  // ended and older groups shown (the "show old sessions" toggle)
  const tog = page.getByTestId('toggle-old');
  await expect(tog).toBeVisible({ timeout: 30_000 });
  if ((await tog.getAttribute('aria-pressed')) !== 'true') await tog.click();
  const parent = page.locator(`.dir[data-dir="${P}"]`).first();
  const child = parent.locator(`.dir[data-dir="${C}"]`);
  await expect(parent).toBeVisible({ timeout: 30_000 });
  await expect(child).toBeVisible();
  // the parent's own Ended group: after its live sessions (and after the sub-project), not inside the sub-project
  const parentEnded = parent.locator(':scope > [data-testid="ended-group"]');
  const childEnded = child.locator('[data-testid="ended-group"]');
  await expect(parentEnded).toHaveText(/Ended \(1\)/);
  await expect(childEnded).toHaveText(/Ended \(1\)/);
  const y = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())!.y;
  const lastLive = parent.locator('.sess', { hasText: 'Second live e2e' });
  expect(await y(parentEnded), 'Ended below the live sessions').toBeGreaterThan(await y(lastLive));
  expect(await y(parentEnded), 'Ended below the sub-project').toBeGreaterThan(await y(child.locator('.sess', { hasText: 'Website live e2e' })));
  // indentation: a sub-project's group sits deeper than its parent's group, like its sessions
  const x = async (l: ReturnType<typeof page.locator>) => l.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
  expect(await x(childEnded)).toBeGreaterThan(await x(parentEnded));
  // the live "Aboutcars e2e" has no "(2)": its namesake ended
  const aboutcars = parent.locator('.sess:not(.ended)', { hasText: 'Aboutcars e2e' }).first();
  await expect(aboutcars).not.toContainText('(2)');
  await expect(aboutcars).not.toContainText('(1)');
  await parent.scrollIntoViewIfNeeded();
  await shot(page, 'tree-01-ended-order');
});
