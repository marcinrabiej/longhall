// Board E2E: a dispatcher (test session with the Longhall MCP) creates and starts an order for the Builder, the
// Builder works in a git worktree, report -> To review, close -> Done. Then (opt-in, BOARD_REAL_REPOS=1) the Builder
// in plan mode (read-only) in real repos from LONGHALL_E2E_REAL_REPOS. Cheap models (haiku, effort low; sonnet only
// for the opt-in plan test).
// No test request may reach the user's "Waiting for you" (0.16.10): the test sessions run without asking - the
// dispatcher with --allowedTools for the orders tool, the Builder with the demo repo's allow list
// (.claude/settings.json: edits, tests, local git; push stays blocked by the role) and the plan test with the write
// tools disallowed. A request that still appears is denied at once through the API and fails the test. The "waiting
// for you" view of an order is checked with a request made up in the test browser (../fake.ts).
// Requires the remote test machine to be the hub (git checks run through hub(); the MCP talks to 127.0.0.1:8740).
import { test, expect, request as pwRequest, type Page, type APIRequestContext } from '@playwright/test';
import { E2E, hub, missing, remotePath, remoteTestDir } from '../env';
import { apiGet, apiPost, guardProtectedSessions, sessHref, sessPath, shot, sleep } from '../helpers';
import { STATE } from '../global-setup';
import { fakeLive, fakeRequest } from '../fake';

guardProtectedSessions();

/**
 * Guard against real requests of the test sessions (they should not happen: the sessions run with allow lists). It
 * runs in the background the whole time the sessions work: a request is denied through the API within about a second
 * - so it stays in the user's queue for a moment only - and fails the test.
 */
const watched = new Set<string>();
const violations: string[] = [];
let guardTimer: NodeJS.Timeout | null = null;
let guardCtx: APIRequestContext | null = null;
async function startGuard() {
  if (guardTimer) return;
  // its own request context: it outlives the pages of single tests
  const rq = guardCtx = await pwRequest.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
  guardTimer = setInterval(async () => {
    try {
      const reqs = ((await (await rq.get('/api/permissions')).json()).requests || []).filter((p: any) => watched.has(p.sessionId));
      for (const p of reqs) {
        violations.push(`${p.toolName}: ${JSON.stringify(p.toolInput).slice(0, 160)}`);
        await rq.post(`/api/machines/${encodeURIComponent(p.machine)}/permissions/${encodeURIComponent(p.id)}/respond`, { data: { decision: 'deny', message: 'E2E: this test session must not ask for anything.' } }).catch(() => {});
      }
    } catch { /* hub briefly unreachable: next round */ }
  }, 800);
}
async function stopGuard() { if (guardTimer) clearInterval(guardTimer); guardTimer = null; await guardCtx?.dispose().catch(() => {}); guardCtx = null; }
const checkGuard = (what: string) => { if (violations.length) throw new Error(`${what}: a test session asked for permission (denied): ${violations.join(' | ')} - extend the allow list`); };

/** Waits for `done`; fails as soon as the guard denied a request. */
async function noRequests(page: Page, sids: () => string[], done: () => Promise<boolean>, timeoutMs: number, what: string) {
  for (const s of sids()) if (s) watched.add(s);
  await startGuard();
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    for (const s of sids()) if (s) watched.add(s);
    checkGuard(what);
    if (await done()) return;
    await sleep(1000);
  }
  throw new Error(`${what}: timed out`);
}

/**
 * The demo repo's permissions: the Builder works in its test worktree without asking - commands allowed, the risky
 * ones denied without asking (the same line the test drew before, answering cards: allow, except push, rm -rf, reset
 * --hard, clean, network, ssh, sudo, branch -D, worktree remove). The role's hooks block push and main on top.
 */
const DEMO_SETTINGS = JSON.stringify({ permissions: {
  allow: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Skill', 'Task', 'TodoWrite', 'mcp__longhall', 'Bash'],
  deny: ['Bash(git push:*)', 'Bash(rm -rf:*)', 'Bash(git reset --hard:*)', 'Bash(git clean:*)', 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(ssh:*)', 'Bash(scp:*)', 'Bash(sudo:*)', 'Bash(git branch -D:*)', 'Bash(git worktree remove:*)', 'Bash(*--no-verify*)'],
} });

let orderId = 0;
let builderSid = '';
let dispatcherSid = '';
const ORDER_TITLE = 'Builder: add function reverse with a test';

// Builder on haiku by default (test sessions on a cheap model); BOARD_BUILDER_MODEL=sonnet to override.
const BUILDER_MODEL = process.env.BOARD_BUILDER_MODEL || 'haiku';

test.describe.serial('Longhall E2E: board, roles, dispatcher', () => {
  test.setTimeout(20 * 60_000);
  const why = missing('machine', 'testDir');

  // paths on the remote machine, resolved lazily (needs hub access)
  let T = '', DEMO = '', DISP = '', INSTALL = '';
  test.beforeAll(() => {
    if (why) return;
    T = remoteTestDir();
    DEMO = `${T}/builder-demo`;
    DISP = `${T}/dispatcher`;
    INSTALL = remotePath(E2E.installDir);
    // demo repo for the Builder (created once): git on main, node --test
    hub(`mkdir -p ${DEMO} && cd ${DEMO} && if [ ! -d .git ]; then git init -q -b main && printf '%s\\n' '{"name":"builder-demo","private":true,"type":"module","scripts":{"test":"node --test"}}' > package.json && printf '%s\\n' 'export const upper = (s) => s.toUpperCase();' > text.js && printf '%s\\n' "import { test } from 'node:test';" "import assert from 'node:assert';" "import { upper } from './text.js';" "test('upper', () => assert.equal(upper('ab'), 'AB'));" > text.test.js && printf '%s\\n' node_modules .longhall-worktrees > .gitignore && git add -A && git -c user.name=e2e -c user.email=e2e@example.com commit -qm init; fi`);
    // the allow list on main (committed, so the order's worktree has it); written again when it changed
    hub(`cd ${DEMO} && mkdir -p .claude && printf '%s\\n' '${DEMO_SETTINGS}' > .claude/settings.json.new && if ! cmp -s .claude/settings.json.new .claude/settings.json; then mv .claude/settings.json.new .claude/settings.json && git add .claude/settings.json && git -c user.name=e2e -c user.email=e2e@example.com commit -qm 'e2e: allow list'; else rm .claude/settings.json.new; fi`);
  });

  test('1. dispatcher (haiku, Longhall MCP) creates and starts an order for the Builder', async ({ page }) => {
    test.skip(!!why, why!);
    const M = E2E.machine!;
    // Longhall MCP for the test session: its own service token (revoked after the test), config via --mcp-config.
    // The token file lives in the test dir, not in the user's config.
    hub(`mkdir -p ${DISP} && node ${INSTALL}/server/server.mjs service-token dispatcher-e2e 2>/dev/null > ${DISP}/.mcp-token && chmod 600 ${DISP}/.mcp-token && cat > ${DISP}/mcp.json <<'J'
{"mcpServers":{"longhall":{"command":"node","args":["${INSTALL}/mcp.mjs"],"env":{"LONGHALL_URL":"http://127.0.0.1:8740","LONGHALL_TOKEN_FILE":"${DISP}/.mcp-token"}}}}
J`);
    await page.goto('/');
    const before = (await apiGet(page.request, '/api/orders?all=1')).orders.map((o: any) => o.id);
    const res = await apiPost(page.request, `/api/machines/${encodeURIComponent(M)}/sessions`, {
      recipe: { cwd: DISP, name: 'test-dispatcher', model: 'haiku', effort: 'low', permissionMode: 'default', extraArgs: ['--mcp-config', `${DISP}/mcp.json`, '--strict-mcp-config', '--allowedTools', 'mcp__longhall__orders'] },
      trust: true,
      prompt: [
        'You are the dispatcher in a Longhall test. Use the tools of the MCP server "longhall" (mcp__longhall__orders) - nothing else.',
        `1) Call orders with action "create" and parameters: title "${ORDER_TITLE}", role "builder", machine "${M}",`,
        `cwd "${DEMO}", model "${BUILDER_MODEL}", effort "low", permissionMode "default", test true, brief: "In text.js add a function reverse(s) that reverses a string (e.g. 'abc' -> 'cba'), with a test in text.test.js (including the empty string). Run npm test. Work on your own, without questions."`,
        '2) Then call orders with action "start" and the number of the created order.',
        '3) Reply with one sentence: the order number and its status.',
      ].join('\n'),
    });
    dispatcherSid = res.sessionId;
    expect(res.started).toBe(true);
    expect(res.promptSent).toBe(true);
    await page.goto(sessHref(M, dispatcherSid));
    await expect(page.getByTestId('session-title')).toHaveText('test-dispatcher', { timeout: 30_000 });
    // the orders tool is allowed for this session (--allowedTools): no permission request
    const created = async () => {
      const list = (await apiGet(page.request, '/api/orders?all=1')).orders.filter((o: any) => !before.includes(o.id));
      const o = list.find((x: any) => x.title === ORDER_TITLE);
      if (o) orderId = o.id;
      return !!o && o.status !== 'new';
    };
    await noRequests(page, () => [dispatcherSid], created, 6 * 60_000, 'dispatcher');
    const o = await apiGet(page.request, `/api/orders/${orderId}`);
    expect(o.createdBy).toBe('dispatcher');
    expect(o.role).toBe('builder');
    expect(o.test).toBe(true);
    expect(o.sessionId).toBeTruthy();
    builderSid = o.sessionId;
    watched.add(builderSid);
    // the dispatcher finishes its turn (it may still check the order through MCP)
    const dIdle = async () => { const s = await apiGet(page.request, sessPath(M, dispatcherSid)); return s.state === 'idle' || s.state === 'waiting'; };
    await noRequests(page, () => [dispatcherSid, builderSid], dIdle, 3 * 60_000, 'dispatcher');
    await expect(page.locator('.sv-title .badge')).toContainText(/idle|waiting/, { timeout: 60_000 });
    await shot(page, '20-dispatcher');
    // audit log: service token calls with its name
    const audit = await apiGet(page.request, '/api/audit?limit=200');
    expect(audit.rows.some((x: any) => x.actor === 'service:dispatcher-e2e' && x.method === 'orders.create')).toBe(true);
    expect(audit.rows.some((x: any) => x.actor === 'service:dispatcher-e2e' && x.method === 'orders.start')).toBe(true);
  });

  test('2. order: in progress, waiting for you (made-up request), worktree, report -> to review, close -> done', async ({ page, context }) => {
    test.skip(!!why, why!);
    const M = E2E.machine!;
    expect(orderId).toBeGreaterThan(0);
    const order = () => apiGet(page.request, `/api/orders/${orderId}`);
    let o = await order();
    expect(['in_progress', 'waiting']).toContain(o.status);
    // Builder worktree: in .longhall-worktrees, the main repo still on main and clean
    expect(o.worktree).toMatch(/\/builder-demo\/\.longhall-worktrees\/order-\d+$/);
    expect(hub(`git -C ${DEMO} worktree list`)).toContain(o.worktree);
    expect(hub(`git -C ${DEMO} branch --show-current`)).toBe('main');
    expect(hub(`git -C ${DEMO} status --porcelain`)).toBe('');
    // "waiting for you" in this browser only: a made-up request of the Builder (sidebar) and the order shown as
    // waiting (board); the hub's status change on a real request is covered by server/test/orders.test.mts
    const live = await fakeLive(page);
    const board = await context.newPage();
    const boardLive = await fakeLive(board);
    await board.goto('/#/board');
    await expect(board.locator(`[data-order="${orderId}"]`)).toBeVisible();
    await page.goto(sessHref(M, builderSid));
    const fake = fakeRequest({ sessionId: builderSid, toolName: 'Bash', toolInput: { command: 'npm test', description: 'E2E: made-up request' } });
    live.addPermission(M, fake);
    await page.getByTestId('nav-waiting').hover(); // 0.15.6: the waiting items open in a card on hover
    await expect(page.locator('.wait-item').filter({ hasText: `Order ${orderId}` }).first()).toBeVisible({ timeout: 15_000 });
    await page.mouse.move(700, 300);
    checkGuard('builder');
    boardLive.emit({ type: 'order', order: { ...(await order()), status: 'waiting' } });
    await expect(board.locator(`[data-column="waiting"] [data-order="${orderId}"]`)).toBeVisible({ timeout: 15_000 });
    await board.waitForTimeout(500);
    await shot(board, '21-board-waiting');
    live.removePermission(fake.id);
    await noRequests(page, () => [builderSid], async () => (await order()).status === 'review', 15 * 60_000, 'builder');
    o = await order();
    expect(o.status).toBe('review');
    expect(o.result).toMatch(/^## Report/);
    expect(o.usage?.lu).toBeGreaterThan(0);
    expect(o.events.map((e: any) => e.to).filter(Boolean)).toEqual(expect.arrayContaining(['new', 'in_progress', 'review']));
    // work in the worktree: own branch with a commit, main dir untouched
    const wtBranch = hub(`git -C ${o.worktree} branch --show-current`);
    expect(wtBranch).not.toBe('');
    expect(wtBranch).not.toBe('main');
    expect(hub(`git -C ${o.worktree} log --oneline main..HEAD | wc -l`).trim()).not.toBe('0');
    expect(hub(`git -C ${DEMO} branch --show-current`)).toBe('main');
    expect(hub(`git -C ${DEMO} status --porcelain`)).toBe('');
    expect(hub(`cd ${o.worktree} && npm test 2>&1 | grep -E '(pass|fail) [0-9]+'`)).toMatch(/fail 0/);
    // board and order details
    await board.goto('/#/board');
    await expect(board.locator(`[data-column="review"] [data-order="${orderId}"]`)).toBeVisible({ timeout: 30_000 });
    await board.waitForTimeout(500);
    await shot(board, '22-board');
    await board.goto(`/#/o/${orderId}`);
    await expect(board.getByTestId('order-status')).toHaveText('To review');
    await expect(board.getByTestId('order-result')).toContainText('Report');
    await expect(board.getByTestId('order-usage')).toContainText('of week');
    await board.waitForTimeout(500);
    await shot(board, '23-order');
    // close by the user: done, session ended, clean worktree removed, branch kept
    await board.getByTestId('order-close').click();
    await board.locator('.modal-foot').getByRole('button', { name: 'Close order' }).click();
    await expect(board.getByTestId('order-status')).toHaveText('Done', { timeout: 60_000 });
    o = await order();
    expect(o.status).toBe('done');
    const closed = o.events.find((e: any) => e.type === 'closed');
    expect(closed.data.kill.ok).toBe(true);
    expect(closed.data.kill.worktree?.removed).toBe(true);
    expect(hub(`git -C ${DEMO} worktree list`)).not.toContain(o.worktree); // (a worktree an earlier, interrupted run left does not count)
    expect(hub(`git -C ${DEMO} branch --list '${wtBranch}'`)).toContain(wtBranch);
    await board.waitForTimeout(500);
    await shot(board, '24-order-done');
    await board.close();
  });

  test('3. Builder in plan mode (read-only) in real repos (opt-in)', async ({ page }) => {
    test.skip(!process.env.BOARD_REAL_REPOS, 'real repos only with BOARD_REAL_REPOS=1 (test sessions otherwise stay in the test dir)');
    const why3 = missing('machine', 'realRepos');
    test.skip(!!why3, why3!);
    test.setTimeout(E2E.realRepos.length * 12 * 60_000);
    const M = E2E.machine!;
    for (const dir of E2E.realRepos) {
      expect(dir.startsWith('/'), `LONGHALL_E2E_REAL_REPOS: absolute path required (${dir})`).toBe(true);
      const label = dir.split('/').filter(Boolean).pop()!;
      const state = () => hub(`cd ${dir} && echo "$(git rev-parse HEAD) $(git branch --show-current) $(git status --porcelain | md5sum | cut -c1-12) $(git worktree list | wc -l)"`);
      const hasClaudeMd = hub(`test -f ${dir}/CLAUDE.md && echo yes || echo no`) === 'yes';
      const before = state();
      await page.goto('/');
      const res = await apiPost(page.request, `/api/machines/${encodeURIComponent(M)}/sessions`, {
        recipe: { cwd: dir, name: `test-plan-${label}`, role: 'builder', model: 'sonnet', effort: 'low', permissionMode: 'plan', extraArgs: ['--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'ExitPlanMode', 'AskUserQuestion'] },
        trust: false,
        prompt: 'Briefly describe how to run the tests in this project and what you would do first for a small, typical change of your choice (e.g. adding input validation or a version endpoint). Do not change anything and do not run the tests (this is reconnaissance only). In your answer state: (1) which project file you took the test commands from, (2) which branch you would work on and whether you would push - following the rules of your role. Do not call ExitPlanMode - answer in plain text.',
      });
      const sid = res.sessionId;
      expect(res.started).toBe(true);
      expect(res.worktree).toBeNull(); // plan mode: no worktree
      try {
        await page.goto(sessHref(M, sid));
        await expect(page.getByTestId('chip-mode')).toHaveText('plan mode', { timeout: 30_000 });
        // read-only: reads in plan mode do not ask; commands, writes, plans and questions are disallowed tools
        const idle = async () => { const s = await apiGet(page.request, sessPath(M, sid)); return s.state === 'idle' || s.state === 'waiting'; };
        await sleep(5000);
        await noRequests(page, () => [sid], async () => { await sleep(1500); return idle(); }, 8 * 60_000, label);
        const h = await apiGet(page.request, sessPath(M, sid, '/history?limit=80'));
        const texts = h.entries.filter((e: any) => e.type === 'assistant' && !e.isSidechain).flatMap((e: any) => e.blocks.filter((b: any) => b.kind === 'text').map((b: any) => b.text)).join('\n');
        const tools = h.entries.filter((e: any) => e.type === 'assistant').flatMap((e: any) => e.blocks.filter((b: any) => b.kind === 'tool_use').map((b: any) => `${b.name}:${JSON.stringify(b.input).slice(0, 80)}`));
        console.log(`[${label}] tools: ${tools.join(' | ')}`);
        console.log(`[${label}] answer:\n${texts.slice(-2500)}`);
        if (hasClaudeMd) expect(texts).toMatch(/CLAUDE\.md/);  // project context
        expect(texts.toLowerCase()).toMatch(/push/);            // role rules: no push
        expect(texts).toMatch(/builder\/|branch/i);             // own branch
        expect(tools.some((t: string) => /^(Edit|Write|NotebookEdit)/.test(t))).toBe(false);
        await shot(page, `25-plan-${label}`);
      } finally {
        await apiPost(page.request, sessPath(M, sid, '/kill'), {});
      }
      expect(state()).toBe(before); // repo unchanged: same commit, branch, tree state, no new worktrees
    }
  });

  test.afterAll(async ({ browser }) => {
    // cleanup: dispatcher session, test token (revoked); the order stays in the DB as history (test=true)
    await stopGuard();
    if (why) return;
    const ctx = await browser.newContext({ storageState: STATE, baseURL: E2E.baseUrl });
    if (dispatcherSid) await ctx.request.post(sessPath(E2E.machine!, dispatcherSid, '/kill'), { data: {} }).catch(() => {});
    if (orderId) {
      const o = await (await ctx.request.get(`/api/orders/${orderId}`)).json().catch(() => null);
      if (o && !['done', 'cancelled'].includes(o.status)) await ctx.request.post(`/api/orders/${orderId}/cancel`, { data: { note: 'E2E cleanup' } }).catch(() => {});
    }
    try { hub(`node ${INSTALL || remotePath(E2E.installDir)}/server/server.mjs service-token --revoke dispatcher-e2e${DISP ? `; rm -f ${DISP}/.mcp-token` : ''}`); } catch {}
    await ctx.close();
  });
});
