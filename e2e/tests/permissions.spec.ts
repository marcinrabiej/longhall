// The /permissions screen of Claude Code in the terminal card (0.16.23). It used to be shown as a "permission dialog":
// the list rows were one-key "options" (a digit - on "Recently blocked" the row's approval), and there were no tabs, no
// key bar and no text field. Now it is a settings screen: tabs switch with ←/→, rows are reached with ↑/↓ and picked
// with Enter, a new rule is typed from the panel, Esc closes it; on "Recently blocked" Enter and an approving Esc ask
// first and nothing can be typed. The screens are the agent parser's own readings of the sanitized captures in
// agent/test-fixtures/screens (build the agent first: cd agent && npm run build); they are made up in the test browser
// (../fake.ts) and every key the panel sends is caught here - nothing reaches a terminal or anyone's "Waiting for you".
// One idle test session (Haiku, effort low, never sent a message), ended at the end.
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E, E2E_DIR, sessionTarget } from '../env';
import { shot, guardProtectedSessions, sessPath, sessHref } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive } from '../fake';

guardProtectedSessions();

const AGENT = join(E2E_DIR, '..', 'agent');
const PARSER = join(AGENT, 'build', 'screen.mjs');
let machine = '';
let sid = '';

async function screens() {
  const { parseDialog } = await import(pathToFileURL(PARSER).href);
  return (name: string) => parseDialog(readFileSync(join(AGENT, 'test-fixtures', 'screens', `permissions-${name}.ansi`), 'utf8'));
}

/** the same screen with the ❯ cursor on another row (the id follows, like the parser's) */
const cursorAt = (d: any, i: number) => ({ ...d, id: `${d.id}-r${i}`, rows: d.rows.map((r: any, k: number) => ({ ...r, selected: k === i })) });

test.describe.serial('/permissions in the terminal card', () => {
  test.afterAll(async ({ browser }) => {
    if (!sid) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    await ctx.close();
  });

  test('tabs, rows, a rule typed from the panel, Recently blocked asks first, Esc closes; never an option digit', async ({ page }) => {
    test.skip(!existsSync(PARSER), 'build the agent first (cd agent && npm run build)');
    const tgt = sessionTarget();
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const fx = await screens();
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto('/');
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: tgt.cwd, name: 'e2e-permissions', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
    sid = (await r.json()).sessionId;

    const live = await fakeLive(page);
    // the terminal's answer to each request: the next screen (registered after fakeLive, so it is asked first)
    const sent: any[] = [];
    let next: any[] = [];
    await page.route(/\/api\/machines\/[^/]+\/sessions\/[^/]+\/dialog$/, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = route.request().postDataJSON();
      sent.push(body);
      const screen = next.shift();
      await route.fulfill({ json: screen ? { ok: true, closed: false, dialogKind: 'settings', dialog: screen } : { ok: true, closed: true, dialog: null } });
      live.patchSession(machine, sid, { dialog: screen || null });
    });
    const step = async (screen: any | null, act: () => Promise<void>) => {
      const before = sent.length;
      next = screen ? [screen] : [];
      await act();
      await expect.poll(() => sent.length).toBe(before + 1);
      return sent[before];
    };
    const card = page.getByTestId('tui-dialog');
    const tab = (label: string) => card.locator(`[data-tab="${label}"]`);

    await page.goto(sessHref(machine, sid));
    await page.reload();
    await expect(page.locator('.sv-title .badge')).toBeVisible({ timeout: 60_000 });
    live.patchSession(machine, sid, { dialog: fx('allow-search') });
    await expect(card).toBeVisible({ timeout: 30_000 });

    // a settings screen, not a permission request: tabs, rows, key bar, a search field, no option buttons
    await expect(card).toHaveAttribute('data-dialog-kind', 'settings');
    await expect(card.locator('.perm-head')).toContainText('Settings screen open in the terminal');
    await expect(card.locator('.perm-head')).toContainText('settings screen (/permissions)');
    await expect(card.getByTestId('tui-settings-title')).toHaveText('Permissions: Allow');
    await expect(card.getByTestId('tui-tabs').getByRole('tab')).toHaveText(['Recently blocked', 'Allow', 'Ask', 'Deny', 'Auto mode', 'Workspace']);
    await expect(tab('Allow')).toHaveAttribute('aria-selected', 'true');
    await expect(card.getByTestId('tui-rows').locator('.tui-row')).toHaveCount(10);
    await expect(card.locator('[data-option]')).toHaveCount(0);
    await expect(card.locator('.tui-options')).toHaveCount(0);
    await expect(card.getByTestId('tui-keys').locator('[data-key]')).toHaveCount(5); // ↑ ↓ ← → Esc - no Enter: the screen does not name it here (0.16.24)
    await expect(card.getByTestId('tui-field')).toHaveAttribute('data-field', 'search');
    await shot(page, 'permissions-01-allow');

    // the search box: "Filter" types the text (the agent gives the box the focus), no Enter
    await card.getByTestId('tui-field-input').fill('curl');
    expect(await step(fx('search-typed'), () => card.getByTestId('tui-type').click())).toMatchObject({ text: 'curl', submit: false });
    await expect(card.getByTestId('tui-field-now')).toContainText('curl');
    await expect(card.getByTestId('tui-rows').locator('.tui-row')).toHaveCount(1);
    // a tab from the search box: ↑ to the tab bar ("↑ to tabs"), then as many → as tabs between (0.16.24)
    expect(await step(fx('workspace'), () => tab('Workspace').click())).toMatchObject({ keys: ['Up', 'Right', 'Right', 'Right', 'Right'] });
    await expect(tab('Workspace')).toHaveAttribute('aria-selected', 'true');
    await expect(card).toContainText('Original working directory');
    await expect(card.getByTestId('tui-field')).toHaveCount(0); // no search box on this tab

    // Recently blocked: rows only, nothing to type, Enter asks first
    const blocked = fx('recent-blocked');
    expect(await step(blocked, () => tab('Recently blocked').click())).toMatchObject({ keys: ['Left', 'Left', 'Left', 'Left', 'Left'] });
    await expect(card.getByTestId('tui-blocked-note')).toBeVisible();
    await expect(card.getByTestId('tui-field')).toHaveCount(0);
    await expect(card.locator('[data-option]')).toHaveCount(0);
    await expect(card.getByTestId('tui-rows').locator('.tui-row')).toHaveCount(5);
    await shot(page, 'permissions-02-recently-blocked');
    const n = sent.length;
    await card.locator('[data-key="Enter"]').click();
    await expect(page.getByText('Mark this blocked command as approved?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForTimeout(500);
    expect(sent.length, 'a cancelled Enter on Recently blocked sends nothing').toBe(n);
    // a row is reached with ↓, never with its number; this one cannot be approved: the TUI offers no Enter
    expect(await step(fx('recent-blocked-unapprovable'), () => card.locator('.tui-row[data-row="2"] .tui-row-main').click())).toMatchObject({ keys: ['Down'] });
    await expect(card).toContainText("This row can't be approved here");
    await expect(card.locator('[data-key="Enter"]')).toHaveCount(0);
    await shot(page, 'permissions-02b-recently-blocked-unapprovable');
    // 11.11 (Marcin): the footer names no ←/→ here, and the tabs did nothing. ↑ up to the tab bar, then → (0.16.24)
    const list = fx('allow-list');
    expect(await step(list, () => tab('Allow').click())).toMatchObject({ keys: ['Up', 'Up', 'Up', 'Right'] });

    // row "Add a new rule…", Enter, the rule typed, the place to save it, Enter
    expect(await step(cursorAt(list, 0), () => card.locator('.tui-row[data-row="0"] .tui-row-main').click())).toMatchObject({ keys: ['Up'] });
    expect(await step(fx('add-rule-empty'), () => card.locator('[data-key="Enter"]').click())).toMatchObject({ keys: ['Enter'] });
    await expect(card.getByTestId('tui-tabs')).toHaveCount(0);
    await expect(card).toContainText('Add ask permission rule');
    await expect(card.getByTestId('tui-field')).toHaveAttribute('data-field', 'text');
    await expect(card.getByTestId('tui-field-input')).toHaveAttribute('placeholder', 'Enter permission rule…');
    await expect(card.getByTestId('tui-keys').locator('[data-key]')).toHaveCount(2); // Enter (submit), Esc - no ↑/↓ without rows
    await card.getByTestId('tui-field-input').fill('Bash(npm test:*)');
    await shot(page, 'permissions-03-add-rule');
    const where = fx('rule-where');
    expect(await step(where, () => card.getByTestId('tui-type-enter').click())).toMatchObject({ text: 'Bash(npm test:*)', submit: true });
    await expect(card).toContainText('Where should this rule be saved?');
    await expect(card.getByTestId('tui-rows').locator('.tui-row-label')).toHaveText(['Project settings (local)', 'Project settings', 'User settings']);
    await expect(card.locator('[data-option]')).toHaveCount(0);
    expect(await step(cursorAt(where, 2), () => card.locator('.tui-row[data-row="2"] .tui-row-main').click())).toMatchObject({ keys: ['Down', 'Down'] });
    expect(await step(list, () => card.locator('[data-key="Enter"]').click())).toMatchObject({ keys: ['Enter'] });

    // Esc closes the screen
    await step(null, () => card.locator('[data-key="Escape"]').click());
    await expect(card).toHaveCount(0, { timeout: 15_000 });

    // never an option number, and the panel's other route caught nothing
    expect(sent.every(b => b.key === undefined), JSON.stringify(sent)).toBe(true);
    expect(live.answers).toEqual([]);
  });
});
