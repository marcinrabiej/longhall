// Longhall panel E2E in a real browser. Test sessions: `e2e-test` on the remote machine (LONGHALL_E2E_TEST_DIR) and
// `e2e-test-local` on the local machine (LONGHALL_E2E_LOCAL_TEST_DIR), Haiku + effort low, ended at the end.
// Unmanaged sessions are only READ (nothing is sent). Permission requests and questions are made up in the test
// browser (../fake.ts) and their answers caught there: nothing reaches anyone's "Waiting for you" (the hook path from
// the terminal to the hub is covered by the agent's and server's unit tests).
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { E2E, missing, remoteTestDir, localLoadBlocked } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive, fakeRequest, askInput, type FakeLive } from '../fake';

guardProtectedSessions();

async function send(page: Page, text: string) {
  const ta = page.locator('.composer textarea');
  await ta.fill(text);
  await ta.press('Enter');
  await expect(ta).toHaveValue('', { timeout: 20_000 });
}
const badge = (page: Page) => page.locator('.sv-title .badge');
async function waitIdle(page: Page, timeout = 120_000) { await expect(badge(page)).toContainText('idle', { timeout }); }

/** A test session through the API (the new session dialog is covered by other specs), then its view. */
async function createSession(page: Page, o: { machine: string; dir: string; name: string }) {
  const r = await page.request.post(`/api/machines/${encodeURIComponent(o.machine)}/sessions`, { data: { recipe: { cwd: o.dir, name: o.name, model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
  expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
  await page.goto(sessHref(o.machine, (await r.json()).sessionId));
  await expect(page.getByTestId('session-title')).toHaveText(o.name, { timeout: 30_000 });
  await waitIdle(page, 60_000);
}

/** A made-up Bash permission request of the open session; returns its card. */
async function fakeBash(page: Page, live: FakeLive, machine: string, sid: string, cmd: string) {
  live.addPermission(machine, fakeRequest({ sessionId: sid, toolName: 'Bash', toolInput: { command: cmd, description: 'E2E test command' } }));
  const card = page.locator('.perm').filter({ hasText: cmd });
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}
const lastSid = () => created[created.length - 1].sid;

async function endSession(page: Page) {
  await page.getByTestId('kill').click();
  await page.locator('.modal .modal-foot .btn.danger').click();
  await expect(badge(page)).toContainText('ended', { timeout: 60_000 });
}

const unmanaged = (page: Page) => page.locator(`[data-machine="${E2E.machine}"] .sess`, { hasText: E2E.unmanagedSessionName! }).first();

// sessions created here, ended in afterAll if a test failed half-way
const created: { machine: string; sid: string }[] = [];
const rememberSession = (page: Page, machine: string) => {
  const m = /#\/s\/[^/]+\/([^/?#]+)/.exec(page.url());
  if (m) created.push({ machine, sid: decodeURIComponent(m[1]) });
};

test.describe.serial('Longhall E2E', () => {
  test.afterAll(async ({ browser }) => {
    if (!created.length) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    for (const s of created) {
      const r = await ctx.request.get(sessPath(s.machine, s.sid)).catch(() => null);
      const st = r && r.ok() ? await r.json() : null;
      if (st && st.state !== 'ended') await ctx.request.post(sessPath(s.machine, s.sid, '/kill'), { data: {} }).catch(() => {});
    }
    await ctx.close();
  });

  test('1. tree: both machines online, unmanaged session with a lock', async ({ page }) => {
    const why = missing('machine', 'localMachine');
    test.skip(!!why, why!);
    await page.goto('/');
    await expect(page.locator(`[data-machine="${E2E.machine}"]`)).toHaveAttribute('data-status', 'online');
    await expect(page.locator(`[data-machine="${E2E.localMachine}"]`)).toHaveAttribute('data-status', 'online');
    if (E2E.unmanagedSessionName) {
      await expect(unmanaged(page)).toBeVisible();
      await expect(unmanaged(page).locator('.lock')).toBeVisible();
    }
    expect(await page.locator('.sidebar .sess').count()).toBeGreaterThan(0);
    await shot(page, '01-tree');
  });

  test('2. unmanaged session: read-only history, paging upwards', async ({ page }) => {
    const why = missing('machine', 'unmanagedSessionName');
    test.skip(!!why, why!);
    await page.goto('/');
    await unmanaged(page).click();
    await expect(page.locator('.msg').first()).toBeVisible();
    await expect(page.locator('.composer textarea')).toHaveAttribute('placeholder', /unmanaged/);
    const before = await page.locator('.conv [class^="msg"], .conv .note, .conv .tool').count();
    await page.locator('.conv-scroll').evaluate(el => { el.scrollTop = 0; });
    await expect.poll(async () => page.locator('.conv [class^="msg"], .conv .note, .conv .tool').count(), { timeout: 20_000 }).toBeGreaterThan(before);
    await page.locator('.conv-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(500);
    await shot(page, '02-unmanaged-session');
  });

  test('3-6, 10. remote: new session, permissions, question, end', async ({ page }) => {
    const why = missing('machine', 'testDir');
    test.skip(!!why, why!);
    const live = await fakeLive(page);
    const M = E2E.machine!;
    await page.goto('/');
    await createSession(page, { machine: M, dir: remoteTestDir(), name: 'e2e-test' });
    rememberSession(page, M);
    const sid = lastSid();
    await expect(page.getByTestId('chip-model')).toContainText('haiku');
    await shot(page, '03-new-session');

    // 4. Bash permission: allow (card in the session and in "Waiting for you")
    const card = await fakeBash(page, live, M, sid, 'date >> dates.log');
    await page.getByTestId('nav-waiting').hover(); // 0.15.6: the waiting items open in a card on hover
    await expect(page.locator('.wait-item[data-wait="perm"]').filter({ hasText: 'date >> dates.log' })).toHaveCount(1);
    await page.mouse.move(700, 300);
    await expect(card).toContainText('Always allow');
    await shot(page, '04-permission-card');
    await card.getByRole('button', { name: 'Allow once', exact: true }).click();
    await expect(card).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.at(-1)!.body).toEqual({ decision: 'allow' });
    await shot(page, '05-after-permission');

    // 5. deny with a reason
    const card2 = await fakeBash(page, live, M, sid, 'touch denied-e2e.txt');
    await card2.getByRole('button', { name: 'Deny' }).click();
    await card2.getByPlaceholder(/Reason for denial/).fill('Denial test from Longhall');
    await card2.getByRole('button', { name: 'Deny' }).click();
    await expect(card2).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.at(-1)!.body).toEqual({ decision: 'deny', message: 'Denial test from Longhall' });

    // 6. AskUserQuestion
    live.addPermission(M, fakeRequest({ sessionId: sid, toolName: 'AskUserQuestion', toolInput: askInput('Which color do you prefer?', ['Red', 'Green', 'Blue'], false, 'Color') }));
    const ask = page.locator('.perm');
    await expect(ask).toContainText('Question from Claude', { timeout: 30_000 });
    await ask.locator('.opt', { hasText: 'Green' }).click();
    await shot(page, '06-question');
    await ask.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.locator('.perm')).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.at(-1)!.body).toMatchObject({ decision: 'allow', answers: ['Green'] });

    // 10. end
    await endSession(page);
  });

  test('7-9. live effort, mode and model from the header, restart (same conversation), session usage', async ({ page }) => {
    const why = missing('machine', 'testDir');
    test.skip(!!why, why!);
    const M = E2E.machine!;
    await page.goto('/');
    await createSession(page, { machine: M, dir: remoteTestDir(), name: 'e2e-test-live' });
    rememberSession(page, M);
    await send(page, 'This is a UI test. Remember this color: green. Reply with just OK.');
    await waitIdle(page);

    // 7. effort and mode, live (header menus since 0.15.3)
    await page.getByTestId('chip-effort').click();
    await page.getByTestId('chip-effort-medium').click();
    await expect(page.getByTestId('chip-effort')).toContainText('medium', { timeout: 60_000 });
    await expect(page.getByTestId('chip-effort')).not.toHaveAttribute('data-pending', '1', { timeout: 60_000 });
    await expect(page.getByTestId('chip-effort').locator('.spinner')).toHaveCount(0, { timeout: 60_000 }); // the change is confirmed (another pick waits until then)
    await page.getByTestId('chip-mode').click();
    await page.getByTestId('chip-mode-acceptEdits').click();
    await expect(page.getByTestId('chip-mode')).toContainText('edits', { timeout: 60_000 });
    await expect(page.getByTestId('chip-mode')).not.toHaveAttribute('data-pending', '1', { timeout: 60_000 });
    await expect(page.getByTestId('chip-mode').locator('.spinner')).toHaveCount(0, { timeout: 60_000 }); // the change is confirmed (another pick waits until then)
    await shot(page, '07-live-changes');

    // 8. model change, then a restart from the session panel: same conversation, the new model
    const userMsgs = await page.locator('.msg-user').count();
    await page.getByTestId('chip-model').click();
    await page.getByTestId('chip-model-sonnet').click();
    // live when Claude Code confirms the switch; otherwise the panel offers a restart with the model (same conversation)
    const modal = page.locator('.modal');
    await expect(modal.or(page.getByTestId('chip-model').filter({ hasText: 'sonnet' }))).toBeVisible({ timeout: 90_000 });
    if (await modal.isVisible()) {
      await modal.locator('.modal-foot .btn.primary, .modal-foot .btn.danger').first().click();
    } else {
      await expect(page.getByTestId('chip-model').locator('.spinner')).toHaveCount(0, { timeout: 60_000 });
      if (!(await page.getByTestId('session-panel').isVisible())) await page.getByTestId('toggle-panel').click();
      await page.getByTestId('session-more').click();
      await page.getByTestId('restart').click();
      await page.locator('.modal .modal-foot .btn.primary').click();
    }
    await expect(page.locator('.toast', { hasText: 'Session restarted' })).toBeVisible({ timeout: 120_000 });
    await waitIdle(page, 120_000);
    await expect(page.getByTestId('chip-model')).toContainText('sonnet', { timeout: 60_000 });
    await expect(page.locator('.msg-user')).toHaveCount(userMsgs);
    await send(page, 'Which color did I ask you to remember earlier in this conversation? Reply with one word.');
    await waitIdle(page);
    await expect(page.locator('.msg-assistant .md').last()).toContainText(/green/i, { timeout: 60_000 });
    await expect(page.locator('.msg-assistant .msg-meta').last()).toContainText('sonnet');
    await shot(page, '08-after-restart');

    // 9. session usage
    if ((await page.getByTestId('usage').getAttribute('data-open')) === '0') await page.getByTestId('usage').locator('.psec-t').click(); // 0.14.3: sections start collapsed
    const usage = page.getByTestId('usage');
    await usage.getByTitle('Refresh').click();
    await expect(usage.getByTestId('usage-week')).toContainText('this session · week', { timeout: 60_000 });
    await expect(usage.getByTestId('usage-5h')).toContainText('this session · 5 h');
    await expect(usage.locator('.stat .v').first()).toHaveText(/%$/, { timeout: 60_000 });
    await usage.scrollIntoViewIfNeeded();
    await shot(page, '09-session-usage');
    await endSession(page);
  });

  test('11. local machine through the reverse tunnel: new session, message, question, end', async ({ page }) => {
    // the local machine through the reverse tunnel: real sessions there only outside working hours (0.16.12)
    const why = missing('localMachine', 'localTestDir') || localLoadBlocked();
    test.skip(!!why, why!);
    const dir = E2E.localTestDir!;
    mkdirSync(dir, { recursive: true });
    const live = await fakeLive(page);
    const M = E2E.localMachine!;
    await page.goto('/');
    await createSession(page, { machine: M, dir, name: 'e2e-test-local' });
    rememberSession(page, M);
    const sid = lastSid();
    await send(page, 'This is a UI test. Reply with exactly one word: pong');
    await waitIdle(page);
    await expect(page.locator('.msg-assistant .md').last()).toContainText(/pong/i, { timeout: 60_000 });
    // a question of this session (made up in this browser): card and "Waiting for you" entry
    live.addPermission(M, fakeRequest({ sessionId: sid, toolName: 'AskUserQuestion', toolInput: askInput('Which fruit do you prefer?', ['Apple', 'Pear'], false, 'Fruit') }));
    const ask = page.locator('.perm');
    await expect(ask).toContainText('Question from Claude', { timeout: 30_000 });
    await page.getByTestId('nav-waiting').hover();
    await expect(page.locator('.wait-item').filter({ hasText: 'e2e-test-local' })).toHaveCount(1);
    await page.mouse.move(700, 300);
    await ask.locator('.opt', { hasText: 'Pear' }).click();
    await ask.getByRole('button', { name: 'Send answer' }).click();
    await expect(page.locator('.perm')).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.at(-1)!.body).toMatchObject({ decision: 'allow', answers: ['Pear'] });
    await shot(page, '11-local');
    await endSession(page);
  });

  test('12. usage page and audit log', async ({ page }) => {
    await page.goto('/#/usage');
    await expect(page.getByTestId('usage-page')).toContainText('Current period', { timeout: 240_000 });
    await page.getByTestId('rolling-toggle').click();
    await expect(page.getByTestId('usage-page')).toContainText('Most expensive sessions');
    await shot(page, '12-usage');
    await page.goto('/#/audit');
    await expect(page.locator('table.t')).toContainText('new session');
    await shot(page, '13-audit');
  });

  test('13. phone: tree in the drawer', async ({ browser }) => {
    const why = missing('machine');
    test.skip(!!why, why!);
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Menu', exact: true }).click(); // the overview's menu button opens the drawer
    await expect(page.locator(`[data-machine="${E2E.machine}"]`)).toBeVisible();
    await page.waitForTimeout(400);
    await shot(page, '14-phone');
    if (E2E.unmanagedSessionName) {
      await unmanaged(page).click();
      await expect(page.locator('.msg').first()).toBeVisible();
      await page.waitForTimeout(800);
      await shot(page, '14b-phone-session');
    }
    await ctx.close();
  });

  test('14. directory MCP panel (list only)', async ({ page }) => {
    const why = missing('machine', 'testDir');
    test.skip(!!why, why!);
    await page.goto(`/#/mcp/${encodeURIComponent(E2E.machine!)}/${encodeURIComponent(remoteTestDir())}`);
    await expect(page.locator('table.t')).toBeVisible({ timeout: 150_000 });
    await expect(page.getByRole('heading', { name: /MCP servers/ })).toBeVisible();
    await shot(page, '15-mcp');
  });
});
