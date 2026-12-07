// TUI dialog and draft handling in a real browser, on test sessions (haiku, effort low) on the remote machine, or on
// the local machine with FIX_TARGET=local: a terminal dialog without a Longhall card (request expired; session without
// hooks), the terminal draft after an interrupt, plan approval with a mode choice, the usage page (current period,
// fast first load). The dialogs and the plan request are made up in the test browser (../fake.ts) and the answers
// caught there: nothing reaches anyone's "Waiting for you" (reading dialogs from the screen, DIALOG_OPEN for a message
// and the keys sent to the terminal are covered by the agent's unit tests). Sessions are created with the agent CLI
// and ended at the end. Screenshots: fix-<target>-*.png.
import { test, expect, type Page } from '@playwright/test';
import { E2E, hub, local, missing, remoteTestDir, localLoadBlocked } from '../env';
import { assertNotProtected, guardProtectedSessions, sessHref, sessPath, shot, shotPath } from '../helpers';
import { fakeLive, fakeRequest, fakeDialog } from '../fake';

guardProtectedSessions();

const LOCAL = process.env.FIX_TARGET === 'local';
const tag = LOCAL ? 'local' : 'remote';
// 0.16.12: on the local machine only outside working hours (real sessions load its agent)
const why = LOCAL ? (missing('localMachine', 'localTestDir') || localLoadBlocked()) : missing('machine', 'testDir');
const MACHINE = (LOCAL ? E2E.localMachine : E2E.machine) || '';

/** Command on the test machine (local, or the remote machine through the hub). Test dirs and sessions only. */
const sh = (cmd: string): string => (LOCAL ? local(cmd) : hub(cmd));
const Y = `${E2E.installDir}/longhall`;
const yjson = (args: string) => JSON.parse(sh(`${Y} ${args} --json`));
const badge = (page: Page) => page.locator('.sv-title .badge');
async function waitIdle(page: Page, timeout = 120_000) { await expect(badge(page)).toContainText(/idle|waiting for you/, { timeout }); }
async function send(page: Page, text: string) { const ta = page.locator('.composer textarea'); await ta.fill(text); await ta.press('Enter'); await expect(ta).toHaveValue('', { timeout: 20_000 }); }
async function apiCall(page: Page, method: string, path: string, body?: any) {
  const r = await page.request.fetch(path, { method, headers: { 'Content-Type': 'application/json' }, data: body ? JSON.stringify(body) : undefined });
  let j: any = null; try { j = await r.json(); } catch {}
  return { status: r.status(), body: j };
}
const open = (page: Page, sid: string) => page.goto(sessHref(MACHINE, sid));
async function confirmModal(page: Page) {
  // unmanaged session: the usual confirmation first, then the option confirmation
  for (let i = 0; i < 2; i++) {
    const m = page.locator('.modal');
    if (!(await m.count())) break;
    await m.locator('.modal-foot .btn.primary, .modal-foot .btn.danger').first().click();
    await page.waitForTimeout(300);
  }
}

let sDialog = '', sPlan = '', DIR = '';
const names = [`fix-dialog-${tag}`, `fix-plan-${tag}`];
const bashDialog = (cmd: string) => fakeDialog({ kind: 'permission', question: 'Do you want to proceed?', text: `Bash command\n\n  ${cmd}\n  E2E test command\n\nDo you want to proceed?`, options: ['Yes', "Yes, and don't ask again for date commands in this directory", 'No'] });

test.describe.serial(`TUI dialogs and drafts (${tag})`, () => {
  test.beforeAll(() => {
    if (why) return;
    for (const n of names) assertNotProtected(n);
    DIR = LOCAL ? `${E2E.localTestDir}/fix-e2e` : `${remoteTestDir()}/fix-e2e`;
    sh(`mkdir -p ${DIR}/a ${DIR}/b && cd ${DIR} && for d in a b; do (cd $d && [ -d .git ] || (git init -q && echo hi > r.txt && git add r.txt && git -c user.name=t -c user.email=t@example.com commit -qm init)); done`);
    sDialog = yjson(`create --cwd ${DIR}/a --name ${names[0]} --model haiku --effort low --mode default --trust`).sessionId;
    sPlan = yjson(`create --cwd ${DIR}/b --name ${names[1]} --model haiku --effort low --mode default --trust`).sessionId;
  });
  test.afterAll(() => {
    if (why) return;
    for (const n of names) { try { sh(`${Y} kill ${n}`); } catch {} }
  });
  test.beforeEach(() => { test.skip(!!why, why!); });

  test('terminal permission dialog after the Longhall request expired: banner, locked composer, option choice', async ({ page }) => {
    test.setTimeout(200_000);
    const live = await fakeLive(page);
    await open(page, sDialog);
    await expect(page.getByTestId('session-title')).toHaveText(names[0], { timeout: 30_000 });
    // the hook request expired, the TUI dialog stays -> banner with text and options from the screen
    const exp = fakeRequest({ sessionId: sDialog, toolName: 'Bash', toolInput: { command: 'date >> fix.log', description: 'E2E test command' } });
    live.patchSession(MACHINE, sDialog, { dialog: bashDialog('date >> fix.log'), expiredRequest: { ...exp, expiredAt: new Date().toISOString(), by: 'timeout' } });
    const banner = page.getByTestId('tui-dialog');
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText('Session is waiting for a decision in the terminal');
    await expect(banner).toContainText('Do you want to proceed?');
    await expect(banner).toContainText('date >> fix.log');
    await expect(page.getByTestId('expired-request')).toContainText('expired - answer in the terminal or here', { timeout: 30_000 });
    // 0.16.5: the banner stands in the dock in place of the input box; "Write a message" shows the locked composer
    await expect(page.getByTestId('perm-dock').getByTestId('tui-dialog')).toBeVisible();
    await expect(page.getByTestId('composer-slot')).toBeHidden();
    await page.getByTestId('dock-write').click();
    await expect(page.getByTestId('composer-dialog-lock')).toBeVisible();
    await expect(page.locator('.composer textarea')).toHaveCount(0);
    await page.mouse.move(5, 5); // the composer shown under the pointer opens a tooltip over the link
    await page.getByTestId('dock-write').click();
    await page.getByTestId('nav-waiting').hover(); // 0.15.6: the waiting items open in a card on hover
    await expect(page.locator('.wait-item[data-wait="dialog"]').filter({ hasText: names[0] })).toHaveCount(1);
    await page.mouse.move(700, 300);
    await shot(page, `fix-${tag}-01-terminal-dialog`);
    // option from the panel: a managed session - clicking is the decision (no confirmation)
    await banner.locator('[data-option="1"]').click();
    await expect(page.getByTestId('tui-dialog')).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.map(a => ({ kind: a.kind, key: a.body.key, confirm: a.body.confirm }))).toEqual([{ kind: 'dialog', key: '1', confirm: false }]);
  });

  test('draft after an interrupt: visible in the panel, saved and cleared before sending (not merged)', async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, sDialog);
    await waitIdle(page);
    // 0.18.1: sent and stopped from the panel (16.11.2026) - Claude Code puts the unanswered message back into the
    // terminal input box: the panel names it as interrupted (not a "terminal draft") and, once the next message takes
    // its place in the conversation, its bubble is marked "Claude did not get it"
    await send(page, 'Write a 300-word essay about tmux.');
    await expect(badge(page)).toContainText(/working/, { timeout: 20_000 });
    await page.locator('.composer .stop-btn').click();
    const td = page.getByTestId('terminal-draft');
    await expect(td).toContainText('essay about tmux', { timeout: 30_000 });
    await expect(td).toContainText('interrupted - Claude did not get it');
    await waitIdle(page, 30_000);
    await shot(page, `fix-${tag}-02-terminal-draft`);
    await send(page, 'Reply with exactly one word: pong');
    const sd = page.getByTestId('saved-draft');
    await expect(sd).toContainText('essay about tmux', { timeout: 20_000 });
    await expect(sd).toContainText('interrupted - Claude did not get it');
    await expect(page.locator('.msg-user .bubble').last()).toHaveText('Reply with exactly one word: pong', { timeout: 60_000 });
    await expect(page.getByTestId('withdrawn-msg')).toContainText('essay about tmux', { timeout: 30_000 });
    await waitIdle(page);
    await expect(page.locator('.msg-assistant .md').last()).toContainText(/pong/i, { timeout: 60_000 });
    await shot(page, `fix-${tag}-03-draft-saved`);
  });

  test('plan approval (ExitPlanMode) with a mode choice: the chosen mode goes with the approval', async ({ page }) => {
    test.setTimeout(200_000);
    const live = await fakeLive(page);
    await open(page, sPlan);
    await waitIdle(page, 60_000);
    live.addPermission(MACHINE, fakeRequest({ sessionId: sPlan, toolName: 'ExitPlanMode', toolInput: { plan: '## Plan\n\n1. Create `plan.txt` with the single word hello (Write tool).' } }));
    const card = page.locator('.perm', { hasText: 'Plan to approve' });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Create plan.txt');
    await card.getByTestId('plan-mode').selectOption('acceptEdits');
    await shot(page, `fix-${tag}-04-plan-to-approve`);
    await card.getByTestId('approve-plan').click();
    await expect(page.locator('.perm', { hasText: 'Plan to approve' })).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.map(a => a.body)).toEqual([{ decision: 'allow', mode: 'acceptEdits' }]);
  });

  test('session without Longhall hooks (unmanaged): dialog from the screen, an option needs two confirmations', async ({ page }) => {
    test.setTimeout(200_000);
    const live = await fakeLive(page);
    await open(page, sDialog);
    await expect(page.getByTestId('session-title')).toHaveText(names[0], { timeout: 30_000 });
    // shown as a session the user started (no Longhall hooks): made up in this browser only
    live.patchSession(MACHINE, sDialog, { managed: false, dialog: bashDialog('date >> unm.log'), expiredRequest: null });
    const banner = page.getByTestId('tui-dialog');
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText('Session without Longhall hooks');
    await expect(banner).toContainText('date >> unm.log');
    await shot(page, `fix-${tag}-06-unmanaged-dialog`);
    const no = banner.locator('.tui-options button', { hasText: /^\s*\d+\s*No\s*$/ });
    await no.click();
    await expect(page.locator('.modal')).toContainText('Unmanaged session');
    await confirmModal(page);
    await expect(page.getByTestId('tui-dialog')).toHaveCount(0, { timeout: 30_000 });
    expect(live.answers.map(a => ({ kind: a.kind, key: a.body.key, confirm: a.body.confirm }))).toEqual([{ kind: 'dialog', key: '3', confirm: true }]);
  });

  test('usage: first load with a ready result (< 2 s), current limit period next to the rolling window; session: week and total', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/');
    await page.locator('[data-machine]').first().waitFor();
    const t0 = Date.now();
    await page.goto('/#/usage');
    await expect(page.getByTestId('current-week')).toBeVisible({ timeout: 30_000 });
    const ms = Date.now() - t0;
    await expect(page.getByTestId('current-week')).toContainText('Current period');
    await page.getByTestId('rolling-toggle').click();
    await expect(page.getByTestId('rolling-window')).toContainText('Rolling window');
    await shot(page, `fix-${tag}-07-usage`);
    expect(ms, `first load of the usage page ${ms} ms`).toBeLessThan(2000);
    await open(page, sPlan);
    if (!(await page.getByTestId('session-panel').isVisible())) await page.getByTestId('toggle-panel').click();
    if ((await page.getByTestId('usage').getAttribute('data-open')) === '0') await page.getByTestId('usage').locator('.psec-t').click(); // 0.14.3: sections start collapsed
    await expect(page.getByTestId('usage-week')).toContainText('this session · week', { timeout: 60_000 });
    await expect(page.getByTestId('usage-lifetime')).toContainText('LU total');
    await page.getByTestId('session-panel').screenshot({ path: shotPath(`fix-${tag}-08-panel-usage`) });
  });
});
