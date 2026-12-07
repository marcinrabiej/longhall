// One canon for all tools (0.12.0) on a THROWAWAY node and a THROWAWAY armory only. On the hub, in the test dir: a
// throwaway HOME with Claude Code, Codex and Antigravity configs (synthetic MCP servers, a fake token), a second agent
// instance pointed at it (tmux longhall-test-canon-agent, attached by its socket) and a throwaway personal armory.
// Covers: the Layers tool switch with the Antigravity preview (inline Claude-only block left out), the MCP tab
// (adoptable servers, adopt dry run with the secret moved to the node's store, adopt, conflict, take over, deploy to
// Codex and Antigravity), the per-tool Skills view, and that no secret value ever reaches the page. Live nodes are only
// read (the MCP tab and Layers screenshots). Everything is removed at the end.
import { test, expect, type Page } from '@playwright/test';
import { E2E, hub, missing, remoteTestDir } from '../env';
import { apiGet, apiPost, guardProtectedSessions, shot, until, sleep } from '../helpers';

guardProtectedSessions();
test.describe.configure({ mode: 'serial' });

const why = missing('testDir', 'machine');
const TS = Date.now().toString(36);
const NODE = `e2e-canon-${TS}`.slice(0, 30);
const TMUX = 'longhall-test-canon-agent';
const PERSONAL = `e2e-canon-${TS}`;
const TOKEN = `e2e-fake-token-${TS}-0123456789abcdef`;
let base = '', home = '';
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const put = (path: string, content: string) => hub(`mkdir -p "$(dirname ${q(path)})" && printf %s ${q(content)} > ${q(path)}`);
const read = (path: string) => hub(`cat ${q(path)} 2>/dev/null || true`);

async function confirm(page: Page, label: string, opts: { check?: boolean } = {}) {
  const dlg = page.locator('.modal');
  await expect(dlg).toBeVisible();
  if (opts.check) await dlg.locator('label.check input[type=checkbox]').first().check();
  await dlg.getByRole('button', { name: label, exact: true }).click();
  await expect(dlg).toBeHidden();
}

test.beforeAll(async ({ request }) => {
  test.skip(!!why, why!);
  base = `${remoteTestDir()}/canon-e2e-${TS}`;
  home = `${base}/home`;
  // throwaway HOME: a Claude server with a (fake) token, a Codex-only server with an approval table, a different
  // "docs" server in Codex (conflict), Antigravity data and an empty GEMINI.md
  put(`${home}/.claude.json`, JSON.stringify({ projects: {}, mcpServers: { tracker: { type: 'stdio', command: 'npx', args: ['-y', 'tracker-mcp'], env: { TRACKER_TOKEN: TOKEN, TRACKER_HOME: `${home}/.tracker` } }, docs: { type: 'stdio', command: 'node', args: ['/srv/docs.js'] } } }, null, 2));
  put(`${home}/.codex/config.toml`, `# e2e codex config\nmodel = "gpt-test"\n\n[mcp_servers.notes]\ncommand = "python3"\nargs = ["/srv/notes.py"]\n\n[mcp_servers.notes.tools.search]\napproval_mode = "approve"\n\n[mcp_servers.docs]\ncommand = "node"\nargs = ["/srv/docs-v2.js"]\n`);
  put(`${home}/.gemini/GEMINI.md`, '');
  put(`${home}/.gemini/config/mcp_config.json`, JSON.stringify({ mcpServers: {} }, null, 2) + '\n');
  put(`${home}/.claude/CLAUDE.md`, '# e2e node rules\n');
  hub(`mkdir -p ${q(base + '/state')} ${q(home + '/.claude/skills')} ${q(home + '/.gemini/antigravity')}`);
  put(`${base}/agent.json`, JSON.stringify({ name: NODE, directories: [], claudePath: '/bin/true', tmuxPath: `${base}/no-tmux`, codex: { enabled: false } }));
  // throwaway armory: one canon with a Claude-only block and a Claude-only skill
  put(`${base}/me/armory.json`, JSON.stringify({ layout: 1, name: PERSONAL, kind: 'personal', nodes: [NODE] }));
  put(`${base}/me/rules/common.md`, '# Canon e2e rules\n\nBe brief.\n\n<!-- longhall:only claude -->\n## Claude only\nDelegate to subagents.\n<!-- longhall:end -->\n');
  put(`${base}/me/skills/e2e-shared/SKILL.md`, '---\ndescription: shared canon skill\n---\nshared\n');
  put(`${base}/me/skills/e2e-claude/SKILL.md`, '---\ndescription: claude-in-chrome only\n---\nchrome\n');
  put(`${base}/me/skills/e2e-claude/longhall.json`, JSON.stringify({ tools: { only: ['claude'] } }) + '\n');
  put(`${base}/me/nodes/${NODE}.json`, JSON.stringify({ skills: ['e2e-shared', 'e2e-claude'] }) + '\n');
  hub(`cd ${q(base + '/me')} && git init -q && git -c user.name=e2e -c user.email=e2e@example.com add -A && git -c user.name=e2e -c user.email=e2e@example.com commit -q -m init`);
  hub(`tmux kill-session -t =${TMUX} 2>/dev/null; tmux new-session -d -s ${TMUX} "env HOME=${q(home)} LONGHALL_STATE_DIR=${q(base + '/state')} LONGHALL_CONFIG=${q(base + '/agent.json')} LONGHALL_SOCK=${q(base + '/state/agent.sock')} LONGHALL_HOME=${q(base + '/share')} LONGHALL_SECRETS_FILE=${q(base + '/secrets.env')} node ${E2E.installDir}/agent.mjs serve >> ${q(base + '/agent.log')} 2>&1"`);
  await until(async () => hub(`test -S ${q(base + '/state/agent.sock')} && echo yes || true`) === 'yes', 30_000, 'throwaway agent socket');
  await apiPost(request, '/api/machines/attach', { name: NODE, socket: `${base}/state/agent.sock` });
  await until(async () => (await apiGet(request, '/api/armory/nodes')).nodes.some((n: any) => n.name === NODE && n.available && n.canon), 30_000, 'throwaway node online (0.12 agent)');
  await apiPost(request, '/api/armory/armories', { name: PERSONAL, node: E2E.machine, path: `${base}/me`, autoCommit: true });
});

test.afterAll(async ({ request }) => {
  if (why || !base) return;
  const tryPost = async (p: string, d: any) => { try { await request.post(p, { data: d }); } catch {} };
  for (const tool of ['antigravity', 'codex', 'claude']) await tryPost(`/api/armory/nodes/${NODE}/unenroll`, { tool });
  await tryPost(`/api/machines/${NODE}/remove`, {});
  await tryPost(`/api/armory/armories/${PERSONAL}/remove`, {});
  hub(`tmux kill-session -t =${TMUX} 2>/dev/null || true`);
  await sleep(500);
  if (base.includes('/canon-e2e-')) hub(`rm -rf ${q(base)}`);
});

test('1. layers: a tool switch for every tool; Antigravity gets the canon without the Claude-only block', async ({ page }) => {
  await page.goto('/#/armory/layers');
  await page.getByTestId('layers-armory').locator(`[data-v="${PERSONAL}"]`).click();
  await expect(page.getByTestId('layer-editor')).toHaveValue(/longhall:only claude/, { timeout: 30_000 });
  const tools = page.getByTestId('layers-tool');
  await expect(tools.locator('[data-tool="claude"]')).toBeVisible();
  await expect(tools.locator('[data-tool="codex"]')).toBeVisible();
  await tools.locator('[data-tool="antigravity"]').click();
  await page.getByTestId('layers-node').locator(`[data-v="${NODE}"]`).click();
  const pv = page.locator(`[data-testid="node-preview"][data-node="${NODE}"][data-tool="antigravity"]`);
  await expect(pv.getByTestId('preview-antigravity-not-enrolled')).toBeVisible({ timeout: 60_000 });
  const ch = pv.locator('[data-testid="preview-change"][data-item="antigravityMd"]');
  await expect(ch).toHaveAttribute('data-action', 'update');
  await expect(ch.locator('.diff')).toContainText('Be brief.');
  await expect(ch.locator('.diff')).not.toContainText('Delegate to subagents.');
  await expect(ch.locator('.diff')).not.toContainText('longhall:');
  await expect(pv.locator('[data-testid="preview-change"][data-item="antigravity-skill:e2e-shared"]')).toBeVisible();
  await expect(pv.locator('[data-testid="preview-change"][data-item="antigravity-skill:e2e-claude"]')).toHaveCount(0);
  await expect(page.getByTestId('layers-help')).toContainText('longhall:only claude');
  await shot(page, '70-armory-layers-antigravity');
  await pv.getByTestId('enroll-antigravity').click();
  await confirm(page, 'Enroll Antigravity', { check: true });
  await expect(pv.getByTestId('unenroll-antigravity')).toBeVisible({ timeout: 30_000 });
});

test('2. MCP: adoptable servers, adopt with the token moved to the node store, conflict and take over, deploy', async ({ page }) => {
  await apiPost(page.request, `/api/armory/nodes/${NODE}/enroll`, { confirm: true });
  await apiPost(page.request, `/api/armory/nodes/${NODE}/enroll`, { confirm: true, tool: 'codex' });
  await page.goto('/#/armory/mcp');
  const n = page.locator(`[data-testid="mcp-node"][data-node="${NODE}"]`);
  await expect(n).toBeVisible({ timeout: 60_000 });
  const pick = page.getByTestId('mcp-armory');
  if (await pick.count()) await pick.locator(`[data-v="${PERSONAL}"]`).click();
  await expect(n.locator('[data-testid="mcp-adoptable-row"][data-server="tracker"]')).toBeVisible();
  await expect(n.locator('[data-testid="mcp-adoptable-row"][data-server="notes"]')).toContainText('Codex');
  // adopt tracker from Claude Code: the dry run shows placeholders and secret names only
  await n.locator('[data-testid="mcp-tool"][data-tool="claude"] [data-testid="mcp-row"][data-server="tracker"]').getByTestId('mcp-adopt').click();
  const pre = page.getByTestId('mcp-adopt-preview');
  await expect(pre).toContainText('${secret:TRACKER_TRACKER_TOKEN}');
  await expect(pre).toContainText('~/.tracker');
  expect(await page.content()).not.toContain(TOKEN);
  await shot(page, '72-armory-mcp-adopt');
  await page.getByTestId('mcp-adopt-confirm').click();
  await until(async () => read(`${base}/me/mcp/tracker.json`).includes('${secret:TRACKER_TRACKER_TOKEN}'), 30_000, 'canon written');
  expect(read(`${base}/me/mcp/tracker.json`)).not.toContain(TOKEN);
  expect(read(`${base}/secrets.env`)).toContain(TOKEN);
  // adopt notes from Codex (its approval table becomes a Codex override) and docs from Claude (Codex has a different one)
  await apiPost(page.request, '/api/armory/mcp/adopt', { node: NODE, tool: 'codex', name: 'notes', armory: PERSONAL, confirm: true });
  expect(JSON.parse(read(`${base}/me/mcp/notes.longhall.json`)).overrides.codex.tools.search.approval_mode).toBe('approve');
  await apiPost(page.request, '/api/armory/mcp/adopt', { node: NODE, tool: 'claude', name: 'docs', armory: PERSONAL, confirm: true });
  await page.getByTestId('armory-refresh').click();
  await expect(page.locator('[data-testid="mcp-canon-row"][data-server="tracker"]')).toBeVisible({ timeout: 60_000 });
  const docsCodex = n.locator('[data-testid="mcp-tool"][data-tool="codex"] [data-testid="mcp-row"][data-server="docs"]');
  await expect(docsCodex).toHaveAttribute('data-state', 'conflict', { timeout: 60_000 });
  await docsCodex.getByTestId('mcp-diff').click();
  await expect(n.locator('.diff').first()).toContainText('docs-v2.js');
  expect(await page.content()).not.toContain(TOKEN);
  await shot(page, '71-armory-mcp', true);
  // deploy: Codex and Antigravity get the canon servers, the token resolved on the node; the conflict stays
  await apiPost(page.request, '/api/armory/deploy', { nodes: [NODE], confirm: true });
  const toml = read(`${home}/.codex/config.toml`);
  expect(toml.startsWith('# e2e codex config\nmodel = "gpt-test"\n')).toBeTruthy();
  expect(toml).toContain(`TRACKER_TOKEN = "${TOKEN}"`);
  expect(toml).toContain('args = ["/srv/docs-v2.js"]');
  const ag = JSON.parse(read(`${home}/.gemini/config/mcp_config.json`));
  expect(ag.mcpServers.tracker.env.TRACKER_TOKEN).toBe(TOKEN);
  expect(ag.mcpServers.notes.command).toBe('python3');
  expect(read(`${home}/.gemini/GEMINI.md`)).toContain('Be brief.');
  expect(read(`${home}/.gemini/GEMINI.md`)).not.toContain('Delegate to subagents.');
  // take over the hand-made Codex docs
  await page.reload();
  await expect(docsCodex.getByTestId('mcp-takeover')).toBeVisible({ timeout: 60_000 });
  await docsCodex.getByTestId('mcp-takeover').click();
  await confirm(page, 'Take over');
  await until(async () => read(`${home}/.codex/config.toml`).includes('args = ["/srv/docs.js"]'), 30_000, 'docs taken over');
  expect(read(`${home}/.codex/config.toml`)).toContain('[mcp_servers.notes.tools.search]\napproval_mode = "approve"');
});

test('3. skills: one list, the Claude-only skill excluded from the other tools', async ({ page }) => {
  await page.goto('/#/armory/skills');
  const row = page.locator(`[data-testid="skills-armory"][data-armory="${PERSONAL}"] [data-testid="skill-row"][data-skill="e2e-claude"]`);
  await expect(row.getByTestId('skill-tools')).toContainText('claude', { timeout: 60_000 });
  await expect(row.locator(`td[data-node="${NODE}"] [data-testid="skill-tool-state"][data-tool="codex"]`)).toContainText('excluded');
  expect(read(`${home}/.codex/skills/e2e-shared/SKILL.md`)).toContain('shared canon skill');
  expect(read(`${home}/.gemini/config/skills/e2e-shared/SKILL.md`)).toContain('shared canon skill');
  expect(read(`${home}/.codex/skills/e2e-claude/SKILL.md`)).toBe('');
  expect(read(`${home}/.claude/skills/e2e-claude/longhall.json`)).toBe('');
  await shot(page, '73-armory-skills-tools');
});

test('4. live node, read-only: MCP tab and Layers per tool', async ({ page }) => {
  await page.goto('/#/armory/mcp');
  await expect(page.locator(`[data-testid="mcp-node"][data-node="${E2E.machine}"]`)).toBeVisible({ timeout: 90_000 });
  expect(await page.content()).not.toContain(TOKEN);
  await shot(page, '74-armory-mcp-live', true);
  await page.goto('/#/armory/layers');
  await page.getByTestId('layers-tool').locator('[data-tool="codex"]').click();
  await page.getByTestId('layers-node').locator(`[data-v="${E2E.machine}"]`).click();
  await expect(page.locator(`[data-testid="node-preview"][data-node="${E2E.machine}"][data-tool="codex"]`)).toBeVisible({ timeout: 60_000 });
  await shot(page, '75-armory-layers-codex-live');
});
