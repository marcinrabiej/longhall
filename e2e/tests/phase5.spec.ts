// Routines and machines E2E: a Longhall routine from the panel (create, run now -> routine order with a report and an
// ended session, disable, delete; the page lists only Longhall routines - external routines were removed in 0.15.4), the "Add machine" dialog (ssh bootstrap from the hub to itself), and browser notifications for a
// permission request (Notification API; 0.18.15: no counter in the tab title). Cheap model (haiku, effort low), test dir only,
// everything cleaned up in the test.
import { test, expect } from '@playwright/test';
import { E2E, missing, remoteTestDir } from '../env';
import { apiGet, apiPost, guardProtectedSessions, sessHref, sessPath, shot, until } from '../helpers';

import { fakeLive, fakeRequest } from '../fake';
guardProtectedSessions();

test.describe.configure({ mode: 'serial' });

test('1. Longhall routine from the panel: create, run now -> routine order -> report -> session ended; disable, delete', async ({ page }) => {
  const why = missing('machine', 'testDir');
  test.skip(!!why, why!);
  const M = E2E.machine!;
  const TEST_DIR = remoteTestDir();
  const name = 'e2e-routine-' + Date.now().toString(36).slice(-4);
  await page.goto('/#/routines');
  await expect(page.getByTestId('routines-page')).toBeVisible();
  await expect(page.getByTestId('external-routines')).toHaveCount(0); // 0.15.4: no external routines section
  await page.getByTestId('new-routine').click();
  await page.getByTestId('routine-name').fill(name);
  await page.getByTestId('routine-cron').fill('0 3 1 1 *');
  await page.getByTestId('routine-title').fill('E2E routine: README');
  await page.getByTestId('routine-brief').fill('Read-only task. Read the file README.md in the current directory with the Read tool (if it does not exist, say so) and finish with a short report starting with the heading ## Report, in which you summarize its content. Do not use Bash, do not change anything and do not ask questions.');
  await page.getByTestId('routine-machine').selectOption(M);
  await page.getByTestId('routine-dir').selectOption('__custom');
  await page.getByTestId('routine-custom-dir').fill(TEST_DIR);
  await page.getByTestId('routine-role').selectOption('');
  await page.getByTestId('routine-model').selectOption('haiku');
  await page.getByTestId('routine-effort').selectOption('low');
  await page.getByTestId('routine-max-runtime').fill('5');
  await page.getByTestId('routine-test').check();
  await shot(page, '32-routine-new');
  await page.getByTestId('routine-save').click();
  const row = page.locator(`[data-testid="longhall-routine"][data-routine="${name}"]`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('0 3 1 1 *');
  const list = await apiGet(page.request, '/api/routines');
  const r = list.routines.find((x: any) => x.name === name);
  expect(r.limitThresholdPct).toBe(85);
  expect(r.template.cwd).toBe(TEST_DIR);
  let orderId: number | null = null;
  try {
    await row.getByTestId('routine-run').click();
    const res = row.getByTestId('routine-run-result');
    await expect(res).toHaveAttribute('data-result', 'started', { timeout: 120_000 });
    const det = await apiGet(page.request, `/api/routines/${r.id}`);
    orderId = det.routine.runs[0].orderId;
    expect(orderId).toBeTruthy();
    const o0 = await apiGet(page.request, `/api/orders/${orderId}`);
    expect(o0.createdBy).toBe('routine');
    expect(o0.routineId).toBe(r.id);
    // a second run meanwhile is skipped (previous order still running)
    await row.getByTestId('routine-run').click();
    await expect(res).toHaveAttribute('data-result', 'skipped_running', { timeout: 60_000 });
    await shot(page, '33-routine-started');
    await until(async () => (await apiGet(page.request, `/api/orders/${orderId}`)).status === 'review', 240_000, 'routine order report');
    // closeSession: after the report the order session is ended
    await until(async () => { const o = await apiGet(page.request, `/api/orders/${orderId}`); return !o.session || o.session.state === 'ended'; }, 60_000, 'session ended after the report');
    await row.getByTestId('routine-details').click();
    await expect(row.getByTestId('routine-run-row').first()).toBeVisible();
    await expect(row.getByTestId('routine-details-body')).toContainText(/to review/i);
    await shot(page, '34-routine-details');
    await page.goto(`/#/o/${orderId}`);
    await expect(page.getByTestId('order-routine')).toBeVisible();
    await expect(page.locator('body')).toContainText('Report');
    await shot(page, '35-routine-order');
    await page.goto('/#/routines');
    await row.getByTestId('routine-toggle').click();
    await expect(row.getByTestId('routine-toggle')).toContainText('Enable');
    expect((await apiGet(page.request, `/api/routines/${r.id}`)).routine.enabled).toBe(false);
  } finally {
    if (orderId) await page.request.post(`/api/orders/${orderId}/cancel`, { data: { note: 'E2E cleanup' } }).catch(() => {});
    await page.goto('/#/routines');
    const del = page.locator(`[data-testid="longhall-routine"][data-routine="${name}"]`).getByTestId('routine-delete');
    if (await del.isVisible().catch(() => false)) {
      await del.click();
      await page.getByRole('button', { name: 'Delete routine' }).click();
      await expect(page.locator(`[data-testid="longhall-routine"][data-routine="${name}"]`)).toHaveCount(0);
    }
    const left = (await apiGet(page.request, '/api/routines')).routines.filter((x: any) => x.name === name);
    for (const x of left) await page.request.post(`/api/routines/${x.id}/delete`, { data: {} });
  }
});

test('2. add machine: ssh bootstrap from the hub; without an authorized key the "probe" step fails and the machine is not added', async ({ page }) => {
  const why = missing('bootstrapUser', 'bootstrapKey', 'testDir');
  test.skip(!!why, why!);
  const NAME = 'remote-bootstrap-test';
  await page.goto('/');
  await page.getByTestId('add-machine').click();
  await page.getByTestId('am-name').fill(NAME);
  await page.getByTestId('am-host').fill('127.0.0.1');
  await page.getByTestId('am-user').fill(E2E.bootstrapUser!);
  await page.getByTestId('am-key').fill(E2E.bootstrapKey!);
  await page.getByTestId('am-dirs').fill(E2E.testDir!);
  await page.getByTestId('am-prefix').fill('~/.longhall-bootstrap-test');
  await shot(page, '36-add-machine');
  await page.getByTestId('am-submit').click();
  const steps = page.getByTestId('am-steps');
  await expect(steps).toHaveAttribute('data-status', /ok|failed/, { timeout: 90_000 });
  const status = await steps.getAttribute('data-status');
  await shot(page, '37-add-machine-result');
  if (status === 'failed') {
    // the hub key is not authorized to log in to the hub itself (authorized_keys is not changed)
    await expect(steps.locator('[data-step="probe"]')).toHaveAttribute('data-status', 'failed');
    await expect(steps.locator('[data-step="probe"]')).toContainText(/ssh failed/);
    const ms = await apiGet(page.request, '/api/machines');
    expect(ms.machines.some((m: any) => m.name === NAME)).toBe(false);
  } else {
    // if the key is authorized: full run, then removal with uninstalling the prefix
    await expect(page.getByTestId('am-done')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(`[data-machine="${NAME}"]`)).toBeVisible();
    await page.locator(`[data-testid="machine-remove"][data-machine="${NAME}"]`).click();
    await page.locator('.modal').getByRole('checkbox').check();
    await page.locator('.modal').getByRole('button', { name: /Remove machine/ }).click();
    await expect(page.locator(`[data-machine="${NAME}"]`)).toHaveCount(0, { timeout: 30_000 });
  }
});

test('3. notifications: a permission request waiting -> browser notification, plain tab title, deny from the card', async ({ page }) => {
  const why = missing('machine', 'testDir');
  test.skip(!!why, why!);
  const M = E2E.machine!;
  // Notification API stub (headless): permission granted, calls recorded in window.__notes
  await page.addInitScript(() => {
    (window as any).__notes = [];
    class N { static permission = 'granted'; static requestPermission() { return Promise.resolve('granted'); } onclick: any = null; constructor(title: string, opts: any) { (window as any).__notes.push({ title, ...opts }); } close() {} }
    (window as any).Notification = N;
  });
  // the request and the hub's notice about it are made up in this browser (../fake.ts): nothing reaches anyone's
  // "Waiting for you" or phone; the hub's notice after 30 s is covered by server/test/phase5.test.mts
  const live = await fakeLive(page);
  await page.goto('/#/notifications');
  await expect(page.getByTestId('notices-page')).toBeVisible();
  const en = page.getByTestId('notify-enable');
  if (await en.isVisible().catch(() => false)) await en.click();
  await expect(page.getByTestId('notify-state')).toHaveAttribute('data-state', 'on');
  await page.getByTestId('notices-read').click().catch(() => {});
  await page.goto('/#/');
  const res = await apiPost(page.request, `/api/machines/${encodeURIComponent(M)}/sessions`, { recipe: { cwd: remoteTestDir(), name: 'test-e2e-notifications', model: 'haiku', effort: 'low', permissionMode: 'default' }, trust: true });
  const sid = res.sessionId;
  try {
    const req = fakeRequest({ sessionId: sid, toolName: 'Bash', toolInput: { command: 'date >> dates.log', description: 'E2E notification test' } });
    live.addPermission(M, req);
    live.emit({ type: 'notify', notice: { id: 2_000_000_000 + Math.floor(Math.random() * 1e6), at: new Date().toISOString(), kind: 'permission', key: `perm:${M}:${req.id}`, title: 'Permission request waiting: Bash', body: 'test-e2e-notifications: date >> dates.log', url: `/s/${encodeURIComponent(M)}/${sid}` } });
    await until(async () => (await page.evaluate(() => (window as any).__notes.length)) > 0, 30_000, 'browser notification');
    const notes = await page.evaluate(() => (window as any).__notes);
    expect(notes.some((n: any) => /Permission request waiting/.test(n.title))).toBe(true);
    // 0.18.15: the title carries no unread counter
    expect(await page.title()).not.toMatch(/^\(\d+\) /);
    await page.goto('/#/notifications');
    await expect(page.locator('[data-testid="notice"][data-kind="permission"]').first()).toBeVisible();
    await shot(page, '38-notifications');
    // deny from the permission card in the session
    await page.goto(sessHref(M, sid));
    const card = page.locator('.perm').filter({ hasText: 'date >> dates.log' });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.getByRole('button', { name: 'Deny' }).click();
    await card.getByPlaceholder(/Reason for denial/).fill('E2E notification test - do not run.');
    await card.getByRole('button', { name: 'Deny' }).click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.map(a => a.body)).toEqual([{ decision: 'deny', message: 'E2E notification test - do not run.' }]);
  } finally {
    await page.request.post(sessPath(M, sid, '/kill'), { data: {} }).catch(() => {});
  }
});
