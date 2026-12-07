// Routines managed by the dispatcher (0.16.26): the Settings switch (on the board until 0.16.26) "Dispatcher: manage routines" (off by default, a
// confirmation before turning it on) and the approval card of a routine whose steps, allow rules and environment the
// dispatcher changed (what changed, Approve with a confirmation, the version on screen sent). The hub API of these
// views is answered in the browser (route), so nothing changes on the real hub; the hub side (service tokens, the
// rules, skipped runs, web-only approval, audit) is covered by server/test/routines4.test.mts.
import { test, expect, type Page } from '@playwright/test';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

test('board: the "Dispatcher: manage routines" switch is off, says what it allows, turning it on asks first', async ({ page }) => {
  let state: any = { codexFullAccess: false, defaultMode: 'default', agyAuto: false, manageRoutines: false, changedAt: null as string | null, changedBy: null as string | null };
  const posts: any[] = [];
  await page.route('**/api/settings/dispatcher', async route => {
    if (route.request().method() === 'POST') {
      const b = route.request().postDataJSON();
      posts.push(b);
      state = { ...state, ...b, changedAt: new Date().toISOString(), changedBy: 'web:test' };
    }
    await route.fulfill({ json: state });
  });
  await page.goto('/#/settings');
  const sw = page.getByTestId('disp-routines');
  await expect(sw).toBeVisible({ timeout: 30_000 });
  await expect(sw).not.toBeChecked();
  const desc = page.getByTestId('disp-routines-desc');
  await expect(desc).toContainText('Off: the dispatcher may only list, run, enable and disable routines');
  await expect(desc).toContainText('does not run until you approve the change');
  await expect(desc).toContainText('never dontAsk or skip-permissions');
  await sw.click({ force: true });
  const modal = page.locator('.modal');
  await expect(modal).toContainText('Let the dispatcher manage routines?');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  expect(posts).toEqual([]);
  await expect(sw).not.toBeChecked();
  await sw.click({ force: true });
  await page.locator('.modal').getByRole('button', { name: 'Turn on' }).click();
  await expect(sw).toBeChecked();
  await expect(desc).toContainText('On: the dispatcher may create, edit and delete routines');
  await sw.click({ force: true });
  await expect(sw).not.toBeChecked();
  expect(posts).toEqual([{ manageRoutines: true }, { manageRoutines: false }]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

const RID = 990_026;
const CHANGED_AT = '2026-11-12T10:00:00.000Z';
const SESSION = {
  machine: 'e2e-made-up', cwd: '/home/dev/e2e-routine', model: 'opus', effort: null, permissionMode: 'auto', skipPermissions: false,
  allowedTools: ['Read', 'Bash(python3 tools/x.py:*)', 'Bash(curl:*)'], disallowedTools: ['Bash(git push:*)'], prompt: { armory: 'e2e', path: 'routines/e2e-routine-approval.md' },
  env: { EXAMPLEAPP_SCHEDULER_HOST: '0' }, pre: 'bash tools/due.sh daily || exit 3', post: 'node tools/send.js', postAlways: true, stepTimeoutMin: 5,
};
const routine = (approval: any) => ({
  id: RID, name: 'e2e-routine-approval', kind: 'session', cron: '0 10-14 * * 1-5', tz: 'Europe/Warsaw', schedule: 'at minute 0 past every hour from 10 through 14 on Monday through Friday', template: null,
  session: SESSION, prompt: { armory: 'e2e', path: SESSION.prompt.path, sha: null, readAt: null, bytes: null }, maxAgeHours: 80, lastOkAt: null,
  enabled: true, maxConcurrent: 1, skipIfRunning: true, limitThresholdPct: 85, limitId: null, maxRuntimeMin: 40, closeSession: true, test: true,
  nextRunAt: null, lastRunAt: '2026-11-12T10:00:05.000Z', lastResult: approval ? 'skipped_unapproved' : null, lastOrderId: null,
  createdBy: 'service:jarl', createdAt: CHANGED_AT, updatedAt: CHANGED_AT, approval,
  runs7d: {}, running: 0, usage7d: { orders: 0, runs: 0, lu: 0, usd: 0, pctWeek: 0, pctPerRun: null },
  runs: approval ? [{ id: 1, at: '2026-11-12T10:00:05.000Z', trigger: 'cron', result: 'skipped_unapproved', resultLabel: 'skipped (awaiting your approval)', reason: "waiting for the user's approval in the panel - the dispatcher changed: allowed tools, environment", orderId: null, outcome: null, outcomeAt: null }] : [],
  orders: [],
});
const PENDING = { pending: true, changedAt: CHANGED_AT, changedBy: 'service:jarl', fields: ['allowed tools', 'environment'],
  before: { machine: SESSION.machine, cwd: SESSION.cwd, pre: SESSION.pre, post: SESSION.post, postAlways: true, allowedTools: ['Read', 'Bash(python3 tools/x.py:*)'], env: { EXAMPLEAPP_SCHEDULER_HOST: '1' } } };

async function mockRoutine(page: Page, approves: any[]) {
  let current: any = routine(PENDING);
  // any other call for this made-up routine must not leave the browser (registered first: later routes win)
  await page.route(`**/api/routines/${RID}/*`, route => route.fulfill({ status: 418, json: { error: { code: 'E2E', message: 'not expected in this test' } } }));
  await page.route(`**/api/routines/${RID}/approve`, async route => { approves.push(route.request().postDataJSON()); current = routine(null); await route.fulfill({ json: { routine: current } }); });
  await page.route(`**/api/routines/${RID}/prompt`, route => route.fulfill({ json: { armory: 'e2e', path: SESSION.prompt.path, content: '# Daily round\n\nRun the round.', sha: 'abcdef1234567', source: 'file', readAt: CHANGED_AT, node: null, online: true, exists: true } }));
  await page.route(`**/api/routines/${RID}`, route => route.fulfill({ json: { routine: current } }));
}

test('routine page: the dispatcher\'s changes await approval - what changed, Approve asks first and sends the version on screen', async ({ page }) => {
  const approves: any[] = [];
  await mockRoutine(page, approves);
  await page.goto(`/#/routines/${RID}`);
  const card = page.getByTestId('routine-approval');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('routine-approval-chip')).toBeVisible();
  await expect(card).toContainText('The dispatcher (jarl) changed this routine - it does not run until you approve');
  await expect(card).toContainText('allowed tools, environment');
  await expect(page.getByTestId('routine-approval-allow')).toContainText('Bash(curl:*)');
  await expect(page.getByTestId('routine-approval-allow')).not.toContainText('python3', { timeout: 1000 });
  await expect(page.getByTestId('routine-approval-env')).toContainText('EXAMPLEAPP_SCHEDULER_HOST=1');
  await expect(page.getByTestId('routine-approval-env')).toContainText('EXAMPLEAPP_SCHEDULER_HOST=0');
  await expect(page.getByTestId('routine-approval-pre')).toHaveCount(0);
  // phone width: no horizontal scroll
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  // approve: a confirmation first; cancel sends nothing
  await page.getByTestId('routine-approve').click();
  const modal = page.locator('.modal');
  await expect(modal).toContainText('Approve the dispatcher\'s changes of e2e-routine-approval?');
  await modal.getByRole('button', { name: 'Cancel' }).click();
  expect(approves).toEqual([]);
  await page.getByTestId('routine-approve').click();
  await page.locator('.modal').getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('routine-approval-chip')).toHaveCount(0);
  expect(approves).toEqual([{ changedAt: CHANGED_AT }]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
