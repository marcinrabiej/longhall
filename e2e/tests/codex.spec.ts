// Codex (0.11.0): the Codex adapter in the panel. Read-only by default: tool badges and the tool filter in the tree,
// a foreign Codex thread (Codex Desktop) opened read-only (banner, disabled composer, nothing sent), the Codex weekly
// limit meter with its as-of time, the Codex section of the armory inventory, the Codex fields of the new session
// dialog (opened and cancelled). With LONGHALL_E2E_CODEX_LIVE=1 one live turn on a NEW throwaway thread in the Codex
// test directory: created from the dialog (cheap model, low effort, read-only sandbox, untrusted approvals), asked for a
// plain reply without commands; an approval card of that thread, made up in the test browser (../fake.ts, nothing in
// anyone's "Waiting for you"), is DENIED and the decision is caught there. Never touches existing Codex threads.
import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { E2E, localLoadBlocked } from '../env';
import { apiGet, guardProtectedSessions, shot, until } from '../helpers';
import { fakeLive, fakeRequest } from '../fake';

guardProtectedSessions();
test.describe.configure({ mode: 'serial' });

/** machine whose agent (0.11.0+) has Codex installed */
const CM = E2E.codexMachine || E2E.localMachine;
/** directory for NEW throwaway Codex threads (local path on that machine) */
const CDIR = E2E.codexDir;
const LIVE = E2E.codexLive;
const MODEL = E2E.codexModel;
const created: string[] = [];

test.beforeAll(async ({ request }) => {
  test.skip(!CM, 'needs LONGHALL_E2E_CODEX_MACHINE or LONGHALL_E2E_LOCAL_MACHINE');
  const tree = await apiGet(request, '/api/tree');
  const m = tree.machines.find((x: any) => x.name === CM);
  test.skip(!m || m.status !== 'online', `machine ${CM} is not online`);
  test.skip(!(Number(m.info?.protocol) >= 3 && m.info?.tools?.codex?.installed), `${CM}: agent older than 0.11.0 or codex not installed`);
});

async function codexThreads(request: any): Promise<any[]> {
  const tree = await apiGet(request, '/api/tree');
  return tree.machines.filter((m: any) => m.name === CM).flatMap((m: any) => m.dirs.flatMap((d: any) => d.sessions)).filter((s: any) => s.tool === 'codex');
}

test('tree: tool badges and the tool filter', async ({ page, request }) => {
  const threads = await codexThreads(request);
  test.skip(!threads.length, `no Codex threads listed on ${CM} in the last 24 h`);
  await page.goto('/');
  const codexRow = page.locator(`[data-session="${threads[0].sessionId}"]`).first();
  await expect(codexRow).toBeVisible({ timeout: 30_000 });
  await expect(codexRow).toHaveAttribute('data-tool', 'codex');
  await expect(codexRow.getByTestId('tool-badge')).toBeVisible();
  const filter = page.getByTestId('tool-filter');
  await filter.locator('[data-tool-filter="claude"]').click();
  await expect(page.locator('[data-session][data-tool="codex"]')).toHaveCount(0);
  await filter.locator('[data-tool-filter="codex"]').click();
  await expect(page.locator('[data-session][data-tool="claude"]')).toHaveCount(0);
  await expect(codexRow).toBeVisible();
  await shot(page, 'codex-tree');
  await filter.locator('[data-tool-filter="all"]').click();
});

test('a foreign Codex thread opens read-only: banner, disabled composer, nothing sent', async ({ page, request }) => {
  const foreign = (await codexThreads(request)).find(s => !s.writable && s.codex?.owner !== 'longhall' && !s.parentId);
  test.skip(!foreign, `no foreign Codex thread on ${CM}`);
  await page.goto(`/#/s/${encodeURIComponent(CM!)}/${encodeURIComponent(foreign.sessionId)}`);
  await expect(page.getByTestId('codex-readonly')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('usage')).toBeVisible();
  // conversation rendered from the rollout
  await expect(page.locator('.msg').first()).toBeVisible({ timeout: 30_000 });
  const ta = page.locator('textarea').first();
  if (await ta.count()) await expect(ta).toBeDisabled();
  await shot(page, 'codex-readonly-thread');
  const audit = (await apiGet(request, '/api/audit?limit=200')).rows;
  expect(audit.some((r: any) => r.session_id === foreign.sessionId), 'no write action on the foreign thread').toBe(false);
});

test('usage page: Codex weekly limit meter with an as-of time', async ({ page }) => {
  await page.goto('/#/usage');
  const m = page.getByTestId('codex-limit').first();
  await expect(m).toBeVisible({ timeout: 60_000 });
  const pct = Number(await m.getAttribute('data-pct'));
  expect(pct).toBeGreaterThanOrEqual(0);
  expect(pct).toBeLessThanOrEqual(100);
  await expect(m).toContainText(/as of/i);
  await shot(page, 'codex-limit');
});

test('armory inventory: Codex section (read-only, config.toml redacted)', async ({ page, request }) => {
  const inv = (await apiGet(request, `/api/inventory?node=${encodeURIComponent(CM!)}`)).nodes[CM!];
  test.skip(!!inv.error, inv.error);
  expect(JSON.stringify(inv.codex || {})).not.toMatch(/sk-[A-Za-z0-9]{12,}/);
  await page.goto('/#/armory/inventory');
  await expect(page.getByTestId('inv-codex').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, 'codex-inventory');
});

test('new session dialog: Codex fields (opened and cancelled)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('new-session').click();
  await page.getByTestId('ns-machine').selectOption(CM!);
  await pickTool(page);
  await expect(page.getByTestId('ns-codex-model')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('ns-codex-effort')).toBeVisible();
  await expect(page.getByTestId('ns-codex-sandbox')).toBeVisible();
  await expect(page.getByTestId('ns-codex-approval')).toBeVisible();
  await shot(page, 'codex-new-session');
  await page.keyboard.press('Escape');
});

async function pickTool(page: any) {
  const t = page.getByTestId('ns-tool');
  if ((await t.evaluate((el: any) => el.tagName)) === 'SELECT') await t.selectOption('codex');
  else await t.locator('[value="codex"], [data-value="codex"], button:has-text("Codex")').first().click();
}

test('live (opt-in): new throwaway thread, reply arrives; approval card denied', async ({ page, request }) => {
  test.skip(!LIVE, 'set LONGHALL_E2E_CODEX_LIVE=1 to run one live Codex turn (uses the Codex weekly limit)');
  const busy = CM === E2E.localMachine ? localLoadBlocked() : null; // 0.16.12: not on the user's computer while they work
  test.skip(!!busy, busy!);
  test.skip(!CDIR || !MODEL, 'needs LONGHALL_E2E_CODEX_DIR and LONGHALL_E2E_CODEX_MODEL');
  test.setTimeout(240_000);
  const live = await fakeLive(page);
  await page.goto('/');
  await page.getByTestId('new-session').click();
  await page.getByTestId('ns-machine').selectOption(CM!);
  await pickTool(page);
  await page.getByTestId('ns-codex-model').selectOption(MODEL!);
  await page.getByTestId('ns-codex-effort').selectOption('low');
  await page.getByTestId('ns-codex-sandbox').selectOption('read-only');
  // untrusted: Codex asks before any command that is not known to be safe, whatever the model decides (on-request
  // asks only when the model requests an escalation, so a model may just fail inside the sandbox instead)
  await page.getByTestId('ns-codex-approval').selectOption('untrusted');
  await page.getByTestId('ns-dir').selectOption('__custom');
  await page.getByTestId('ns-custom-dir').fill(CDIR!);
  await page.getByTestId('ns-name').fill(`longhall-test-codex-${Date.now().toString(36)}`);
  const msg = page.getByTestId('ns-prompt');
  await msg.fill('This is a UI test. Do not run any command and do not read any file. Reply with exactly: hello from the e2e test');
  await page.getByTestId('create-session').click();
  await page.waitForURL(u => /#\/s\//.test(u.toString()), { timeout: 60_000 });
  const sid = decodeURIComponent(page.url().split('/').pop()!);
  created.push(sid);
  await until(async () => {
    const h = await apiGet(request, `/api/machines/${encodeURIComponent(CM!)}/sessions/${encodeURIComponent(sid)}/history?limit=50`);
    return h.entries.some((e: any) => e.type === 'assistant' && e.blocks.some((b: any) => b.kind === 'text' && b.text.trim()));
  }, 120_000, 'the assistant reply');
  // an approval card of this thread (made up here): never approved by the test
  live.addPermission(CM!, fakeRequest({ sessionId: sid, event: 'CodexApproval', toolName: 'Bash', toolInput: { command: 'touch e2e-probe.txt', reason: 'E2E test: write a probe file', cwd: CDIR } }));
  const card = page.locator('[data-perm][data-codex="1"]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('touch e2e-probe.txt');
  await shot(page, 'codex-approval-card');
  await card.getByTestId('perm-deny').click();
  await expect(card).toBeHidden({ timeout: 30_000 });
  expect(live.answers.map(a => a.body)).toEqual([{ decision: 'deny' }]);
  await shot(page, 'codex-after-deny');
  expect(existsSync(join(CDIR!, 'e2e-probe.txt')), 'nothing written').toBe(false);
  const s = await apiGet(request, `/api/machines/${encodeURIComponent(CM!)}/sessions/${encodeURIComponent(sid)}`);
  expect(s.tool).toBe('codex');
  expect(s.managed).toBe(true);
  const u = await apiGet(request, `/api/machines/${encodeURIComponent(CM!)}/sessions/${encodeURIComponent(sid)}/usage`);
  expect(u.tool).toBe('codex');
  expect(u.codex.total.total).toBeGreaterThan(0);
  expect(u.lu).toBeUndefined();
});

test.afterAll(() => {
  // throwaway threads stay in the Codex home (archive them in Codex if wanted); their ids are printed for the report
  if (created.length) console.log(`codex e2e created threads: ${created.join(', ')}`);
});
