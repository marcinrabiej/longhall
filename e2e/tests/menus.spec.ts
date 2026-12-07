// Full-screen slash menus of Claude Code in the terminal card (0.16.28), and the routine page's save bar. /mcp: the list
// (servers only), a server's menu with Reconnect as a one-click option, Esc back and closed. /model: Enter (default for
// every new session) asks first, "s" (this session only) is a button. /config: tabs and rows. /resume: Enter asks
// first. The project MCP servers prompt (it was no dialog at all): Space and Enter. The screens are the agent parser's
// readings of agent/test-fixtures/screens (build the agent first); they are made up in the test browser (../fake.ts)
// and the keys caught there - nothing reaches a terminal. The routine page: a greyed-out "Create routine" lists what is
// missing; a refused create stays on the page until the form changes (the POST is answered here - nothing is saved).
import { test, expect } from '@playwright/test';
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

test.describe.serial('slash menus in the terminal card', () => {
  test.afterAll(async ({ browser }) => {
    if (!sid) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    await ctx.request.post(sessPath(machine, sid, '/kill'), { data: {} }).catch(() => {});
    await ctx.close();
  });

  test('/mcp Reconnect, /model, /config, /resume, project MCP servers - keys only, never a digit for a settings row', async ({ page }) => {
    test.skip(!existsSync(PARSER), 'build the agent first (cd agent && npm run build)');
    const tgt = sessionTarget();
    test.skip(!!tgt.why, tgt.why!);
    machine = tgt.machine;
    if (!tgt.remote) mkdirSync(tgt.cwd, { recursive: true });
    const { parseDialog } = await import(pathToFileURL(PARSER).href);
    const fx = (name: string) => parseDialog(readFileSync(join(AGENT, 'test-fixtures', 'screens', `${name}.ansi`), 'utf8'));
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    const r = await page.request.post(`/api/machines/${encodeURIComponent(machine)}/sessions`, { data: { recipe: { cwd: tgt.cwd, name: 'e2e-menus', model: 'haiku', effort: 'low', permissionMode: 'default', remoteControl: false, role: null }, trust: true } });
    expect(r.ok(), `create: ${r.status()} ${await r.text()}`).toBeTruthy();
    sid = (await r.json()).sessionId;

    const live = await fakeLive(page);
    const sent: any[] = [];
    let next: any = null;
    await page.route(/\/api\/machines\/[^/]+\/sessions\/[^/]+\/dialog$/, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      sent.push(route.request().postDataJSON());
      const screen = next; next = null;
      await route.fulfill({ json: screen ? { ok: true, closed: false, dialog: screen, label: 'x' } : { ok: true, closed: true, dialog: null, label: 'x' } });
      live.patchSession(machine, sid, { dialog: screen });
    });
    const step = async (screen: any, act: () => Promise<void>) => { const n = sent.length; next = screen; await act(); await expect.poll(() => sent.length).toBe(n + 1); return sent[n]; };
    const show = async (screen: any) => { live.patchSession(machine, sid, { dialog: screen }); await expect(card).toHaveAttribute('data-dialog-kind', screen.kind, { timeout: 30_000 }); };
    const card = page.getByTestId('tui-dialog');
    await page.goto(sessHref(machine, sid));
    await page.reload();
    await expect(page.locator('.sv-title .badge')).toBeVisible({ timeout: 60_000 });

    // /mcp: a server menu, Reconnect is a one-click option, Esc goes back to the list, Esc closes
    const list = fx('mcp-list');
    await show(list);
    await expect(card.getByTestId('tui-rows').locator('.tui-row').first()).toBeVisible();
    const server = fx('mcp-server-failed');
    expect(await step(server, () => card.locator('[data-key="Enter"]').click())).toMatchObject({ keys: ['Enter'] });
    await expect(card.getByTestId('tui-dialog').or(card)).toContainText('Sample-notes MCP Server');
    await shot(page, 'menus-01-mcp-server');
    expect(await step(list, () => card.locator('[data-option="1"]').click())).toMatchObject({ key: '1' }); // 1. Reconnect
    expect(await step(null, () => card.locator('[data-key="Escape"]').click())).toMatchObject({ keys: ['Escape'] });
    await expect(card).toHaveCount(0, { timeout: 15_000 });

    // /model: Enter asks first (it changes the default for new sessions), "s" is a button of its own
    await show(fx('model-select'));
    await expect(card.locator('.perm-head')).toContainText('model picker (/model)');
    await expect(card.locator('[data-option]')).toHaveCount(0);
    let n = sent.length;
    await card.locator('[data-key="Enter"]').click();
    await expect(page.getByText('Make Haiku 5.5 the default model?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForTimeout(400);
    expect(sent.length, 'a cancelled Enter sends nothing').toBe(n);
    expect(await step(null, () => card.locator('[data-key="s"]').click())).toMatchObject({ keys: ['s'] });
    await expect(card).toHaveCount(0, { timeout: 15_000 });

    // /config: the tabs and the setting rows; the search box is a field
    const cfg = fx('config-list');
    await show(cfg);
    await expect(card.getByTestId('tui-tabs').getByRole('tab')).toHaveText(['Status', 'Config', 'Usage', 'Stats']);
    await expect(card.getByTestId('tui-field')).toHaveAttribute('data-field', 'search');
    await shot(page, 'menus-02-config');
    expect(await step(cfg, () => card.locator('[data-tab="Usage"]').click())).toMatchObject({ keys: ['Up', 'Up', 'Right'] });
    expect(await step(null, () => card.locator('[data-key="Escape"]').click())).toMatchObject({ keys: ['Escape'] });

    // /resume: Enter asks before another conversation loads into the terminal
    await show(fx('resume-list'));
    await expect(card.getByTestId('tui-rows').locator('.tui-row-label')).toHaveText(['Settings.local.json permissions file', 'Force push to main']);
    n = sent.length;
    await card.locator('[data-key="Enter"]').click();
    await expect(page.getByText('Resume this conversation here?')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.waitForTimeout(400);
    expect(sent.length).toBe(n);
    expect(await step(null, () => card.locator('[data-key="Escape"]').click())).toMatchObject({ keys: ['Escape'] });

    // the project MCP servers prompt: Space toggles the highlighted server, Enter confirms
    const ap = fx('mcp-approve-project');
    await show(ap);
    await expect(card.locator('.perm-head')).toContainText('project MCP servers');
    expect(await step(ap, () => card.locator('[data-key="Space"]').click())).toMatchObject({ keys: ['Space'] });
    expect(await step(null, () => card.locator('[data-key="Enter"]').click())).toMatchObject({ keys: ['Enter'] });

    expect(sent.filter(b => b.key !== undefined).map(b => b.key), 'option digits only on the MCP server menu').toEqual(['1']);
    expect(live.answers).toEqual([]);
  });
});

test('routine page: "Create routine" greyed out says what is missing; a refused create stays until the form changes', async ({ page }) => {
  const posts: any[] = [];
  await page.route(/\/api\/routines$/, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts.push(route.request().postDataJSON());
    await route.fulfill({ status: 400, json: { error: { code: 'PARAMS', message: 'session.pre: made-up refusal for the test' } } });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/#/routines/new');
  const missing = page.getByTestId('routine-missing');
  await expect(missing).toContainText('name', { timeout: 30_000 });
  await expect(missing).toContainText('prompt text');
  await expect(page.getByTestId('routine-save')).toBeDisabled();
  await page.getByTestId('routine-name').fill('e2e-never-saved');
  await page.getByTestId('routine-cron').fill('0 7 * * 1-5');
  await page.locator('textarea.rt-md').fill('A made-up prompt.');
  const dir = page.getByTestId('routine-dir');
  const opts = await dir.locator('option').evaluateAll(os => os.map(o => (o as HTMLOptionElement).value));
  const pick = opts.find(v => v.startsWith('/'));
  if (pick) await dir.selectOption(pick); else { await dir.selectOption('__custom'); await page.getByTestId('routine-custom-dir').fill('/tmp/e2e-routine'); }
  await expect(missing).toHaveCount(0);
  await expect(page.getByTestId('routine-save')).toBeEnabled();
  await page.getByTestId('routine-save').click();
  const err = page.getByTestId('routine-save-error');
  await expect(err).toContainText('Not created: session.pre: made-up refusal for the test');
  await page.waitForTimeout(11_000); // longer than the toast
  await expect(err).toBeVisible();
  await shot(page, 'menus-03-routine-refused');
  await page.getByTestId('routine-name').fill('e2e-never-saved-2');
  await expect(err).toHaveCount(0);
  expect(posts.length).toBe(1);
});
