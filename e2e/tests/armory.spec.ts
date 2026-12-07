// Armory E2E (0.10.0): the panel views on a THROWAWAY node and THROWAWAY armories only. On the hub, in the test dir:
// a throwaway HOME, a second agent instance pointed at it (tmux longhall-test-armory-agent, attached to the server by
// its socket), a throwaway personal armory (auto-commit on) and a throwaway team armory. Live nodes are only read
// (inventory, differences). Covers: inventory, differences, armories, layers editor with the preview diff, enroll and
// deploy, drift (accept into canon, overwrite with canon), skills (mapping, adopt), settings fragments (edit, diff,
// remove), learned approvals (promote), teams (mapping, invitation form, member removal) and history. Everything is
// removed at the end.
import { test, expect, type Page } from '@playwright/test';
import { E2E, hub, missing, remoteTestDir } from '../env';
import { apiGet, apiPost, guardProtectedSessions, shot, until, sleep } from '../helpers';

guardProtectedSessions();
test.describe.configure({ mode: 'serial' });

const why = missing('testDir', 'machine');
const TS = Date.now().toString(36);
const NODE = `e2e-armory-${TS}`.slice(0, 30);
const TMUX = 'longhall-test-armory-agent';
const PERSONAL = `e2e-me-${TS}`;
const TEAM = `e2e-team-${TS}`;
let base = '', home = '';
const SECRET = `e2e-secret-value-${TS}-000111`;
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const put = (path: string, content: string) => hub(`mkdir -p "$(dirname ${q(path)})" && printf %s ${q(content)} > ${q(path)}`);
const read = (path: string) => hub(`cat ${q(path)} 2>/dev/null || true`);
const commits = (dir: string) => Number(hub(`git -C ${q(dir)} rev-list --count HEAD`));

async function confirm(page: Page, label: string, opts: { check?: boolean; input?: string } = {}) {
  const dlg = page.locator('.modal');
  await expect(dlg).toBeVisible();
  if (opts.check) await dlg.locator('label.check input[type=checkbox]').first().check();
  if (opts.input !== undefined) await dlg.getByTestId('confirm-input').fill(opts.input);
  await dlg.getByRole('button', { name: label, exact: true }).click();
  await expect(dlg).toBeHidden();
}

test.beforeAll(async ({ request }) => {
  test.skip(!!why, why!);
  base = `${remoteTestDir()}/armory-e2e-${TS}`;
  home = `${base}/home`;
  // throwaway HOME: own skill, CLAUDE.md, settings with an env secret, a project with an "allow always" rule
  put(`${home}/.claude/skills/e2e-own/SKILL.md`, '---\ndescription: e2e own skill\n---\nown\n');
  put(`${home}/.claude/CLAUDE.md`, '# e2e node rules\n');
  put(`${home}/.claude/settings.json`, JSON.stringify({ model: 'haiku', env: { E2E_PRIVATE: SECRET }, permissions: { allow: ['Bash(ls)'] } }, null, 2) + '\n');
  put(`${home}/dev/acme/.claude/settings.local.json`, JSON.stringify({ permissions: { allow: [`Bash(echo e2e-${TS}:*)`] } }, null, 2) + '\n');
  hub(`mkdir -p ${q(home + '/dev/webshop/.claude')} ${q(base + '/state')}`);
  put(`${home}/.claude.json`, JSON.stringify({ projects: {} }));
  put(`${base}/agent.json`, JSON.stringify({ name: NODE, directories: [`${home}/dev/acme`, `${home}/dev/webshop`], claudePath: '/bin/true', tmuxPath: `${base}/no-tmux` }));
  // throwaway armories
  put(`${base}/me/armory.json`, JSON.stringify({ layout: 1, name: PERSONAL, kind: 'personal', nodes: [NODE] }));
  put(`${base}/me/rules/common.md`, '# Common e2e rules\nBe brief.\n');
  put(`${base}/me/rules/nodes/${NODE}.md`, `## ${NODE}\nThrowaway node.\n`);
  put(`${base}/me/skills/e2e-shared/SKILL.md`, '---\ndescription: shared e2e skill\n---\nshared\n');
  put(`${base}/me/settings/e2e.json`, JSON.stringify({ env: { E2E_FLAG: 'on' } }, null, 2) + '\n');
  put(`${base}/team/armory.json`, JSON.stringify({ layout: 1, name: TEAM, kind: 'team', nodes: [] }));
  put(`${base}/team/rules/common.md`, 'Team e2e rule.\n');
  put(`${base}/team/members.json`, JSON.stringify({ members: [] }) + '\n');
  for (const d of ['me', 'team']) hub(`cd ${q(base + '/' + d)} && git init -q && git -c user.name=e2e -c user.email=e2e@example.com add -A && git -c user.name=e2e -c user.email=e2e@example.com commit -q -m init`);
  // second agent instance on the throwaway HOME, attached by its socket
  hub(`tmux kill-session -t =${TMUX} 2>/dev/null; tmux new-session -d -s ${TMUX} "env HOME=${q(home)} LONGHALL_STATE_DIR=${q(base + '/state')} LONGHALL_CONFIG=${q(base + '/agent.json')} LONGHALL_SOCK=${q(base + '/state/agent.sock')} LONGHALL_HOME=${q(base + '/share')} node ${E2E.installDir}/agent.mjs serve >> ${q(base + '/agent.log')} 2>&1"`);
  await until(async () => hub(`test -S ${q(base + '/state/agent.sock')} && echo yes || true`) === 'yes', 30_000, 'throwaway agent socket');
  await apiPost(request, '/api/machines/attach', { name: NODE, socket: `${base}/state/agent.sock` });
  await until(async () => (await apiGet(request, '/api/armory/nodes')).nodes.some((n: any) => n.name === NODE && n.available), 30_000, 'throwaway node online');
  await apiPost(request, '/api/armory/armories', { name: PERSONAL, node: E2E.machine, path: `${base}/me`, autoCommit: true });
  await apiPost(request, '/api/armory/armories', { name: TEAM, node: null, path: `${base}/team`, autoCommit: true });
});

test.afterAll(async ({ request }) => {
  if (why || !base) return;
  const tryPost = async (p: string, d: any) => { try { await request.post(p, { data: d }); } catch {} };
  await tryPost(`/api/armory/nodes/${NODE}/unenroll`, {});
  await tryPost(`/api/machines/${NODE}/remove`, {});
  await tryPost(`/api/armory/armories/${PERSONAL}/remove`, {});
  await tryPost(`/api/armory/armories/${TEAM}/remove`, {});
  hub(`tmux kill-session -t =${TMUX} 2>/dev/null || true`);
  await sleep(500);
  if (base.includes('/armory-e2e-')) hub(`rm -rf ${q(base)}`);
});

test('1. inventory: throwaway node (redacted, adoptable skill) and a live node read-only', async ({ page }) => {
  await page.goto('/#/armory/inventory');
  await expect(page.getByTestId('armory-page')).toBeVisible();
  await page.getByTestId('inventory-node').locator(`[data-v="${NODE}"]`).click();
  const inv = page.locator(`.inv[data-node="${NODE}"]`);
  await expect(inv).toBeVisible();
  await expect(inv.locator('[data-testid="inv-skill-row"][data-skill="e2e-own"][data-scope="global"]').getByTestId('adopt-skill')).toBeVisible();
  await expect(inv.getByTestId('inv-permissions')).toContainText(`Bash(echo e2e-${TS}:*)`);
  await inv.getByTestId('inv-settings').locator('.inv-fold-head').first().click();
  await expect(inv.getByTestId('inv-settings')).toContainText('[redacted]');
  expect(await page.content()).not.toContain(SECRET);
  await shot(page, '60-armory-inventory');
  await page.getByTestId('inventory-node').locator(`[data-v="${E2E.machine}"]`).click();
  await expect(page.locator(`.inv[data-node="${E2E.machine}"]`)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(`.inv[data-node="${E2E.machine}"]`).getByTestId('inv-claudemd')).toBeVisible();
});

test('2. differences and armories', async ({ page }) => {
  await page.goto('/#/armory/differences');
  await expect(page.getByTestId('armory-differences')).toBeVisible();
  await expect(page.locator(`[data-testid="diff-row"][data-category="skill"][data-name="e2e-own"]`)).toBeVisible({ timeout: 60_000 });
  await shot(page, '61-armory-differences');
  await page.goto('/#/armory/armories');
  await expect(page.locator(`[data-testid="armory-row"][data-armory="${PERSONAL}"]`)).toContainText('personal');
  await expect(page.locator(`[data-testid="armory-row"][data-armory="${TEAM}"]`)).toContainText('team');
});

test('3. layers: edit, auto-commit, preview diff, enroll, deploy', async ({ page }) => {
  await page.goto('/#/armory/layers');
  await page.getByTestId('layers-armory').locator(`[data-v="${PERSONAL}"]`).click();
  await page.getByTestId('layers-list').locator('[data-path="rules/common.md"]').click();
  const ed = page.getByTestId('layer-editor');
  await expect(ed).toHaveValue(/Be brief\./);
  const c0 = commits(`${base}/me`);
  await ed.fill('# Common e2e rules\nBe brief.\nAdded from the panel.\n');
  await page.getByTestId('layer-save').click();
  await until(async () => commits(`${base}/me`) === c0 + 1, 20_000, 'auto-commit');
  expect(read(`${base}/me/rules/common.md`)).toContain('Added from the panel.');
  await page.getByTestId('layers-node').locator(`[data-v="${NODE}"]`).click();
  const pv = page.locator(`[data-testid="node-preview"][data-node="${NODE}"]`);
  await expect(pv.getByTestId('preview-not-enrolled')).toBeVisible({ timeout: 60_000 });
  const ch = pv.locator('[data-testid="preview-change"][data-item="claudeMd"]');
  await expect(ch).toHaveAttribute('data-action', 'update');
  await expect(ch.locator('.diff')).toContainText('Added from the panel.');
  await shot(page, '62-armory-layers-preview');
  await pv.getByTestId('enroll-node').click();
  await confirm(page, 'Enroll', { check: true });
  await expect(pv.getByTestId('deploy-node')).toBeVisible({ timeout: 30_000 });
  await pv.getByTestId('deploy-node').click();
  await confirm(page, 'Deploy');
  await until(async () => read(`${home}/.claude/CLAUDE.md`).includes('Added from the panel.'), 30_000, 'CLAUDE.md deployed');
  expect(read(`${home}/.claude/skills/e2e-shared/SKILL.md`)).toContain('shared e2e skill');
  expect(read(`${home}/.claude/skills/e2e-own/SKILL.md`)).toContain('e2e own skill');
  const st = JSON.parse(read(`${home}/.claude/settings.json`));
  expect(st.env.E2E_FLAG).toBe('on');
  expect(st.env.E2E_PRIVATE).toBe(SECRET);
});

test('4. drift: accept into canon, overwrite with canon', async ({ page }) => {
  hub(`printf '%s\\n' 'Printer attached.' >> ${q(home + '/.claude/CLAUDE.md')}`);
  put(`${home}/.claude/skills/e2e-shared/SKILL.md`, 'changed on the node\n');
  await page.goto('/#/armory/drift');
  const n = page.locator(`[data-testid="drift-node"][data-node="${NODE}"]`);
  await expect(n.locator('[data-testid="drift-item"][data-item="claudeMd"]')).toBeVisible({ timeout: 60_000 });
  await expect(n.locator('[data-testid="drift-item"][data-item="claudeMd"] .diff')).toContainText('Printer attached.');
  await shot(page, '63-armory-drift');
  await n.locator('[data-testid="drift-item"][data-item="claudeMd"]').getByTestId('drift-accept').click();
  await confirm(page, 'Accept into canon');
  await until(async () => read(`${base}/me/rules/nodes/${NODE}.md`).includes('Printer attached.'), 30_000, 'accepted into the node layer');
  await expect(n.locator('[data-testid="drift-item"][data-item="claudeMd"]')).toHaveCount(0, { timeout: 30_000 });
  await n.locator('[data-testid="drift-item"][data-item="skill:e2e-shared"]').getByTestId('drift-overwrite').click();
  await confirm(page, 'Overwrite with canon');
  await until(async () => read(`${home}/.claude/skills/e2e-shared/SKILL.md`).includes('shared e2e skill'), 30_000, 'skill restored');
});

test('5. skills: mapping per node and adopt into armory', async ({ page }) => {
  await page.goto('/#/armory/skills');
  const row = page.locator(`[data-testid="skills-armory"][data-armory="${PERSONAL}"] [data-testid="skill-row"][data-skill="e2e-shared"]`);
  await expect(row.locator(`td[data-node="${NODE}"]`)).toHaveAttribute('data-mapped', '1', { timeout: 60_000 });
  const own = page.locator(`[data-testid="unmanaged-skill"][data-node="${NODE}"][data-skill="e2e-own"]`);
  await expect(own).toBeVisible();
  await shot(page, '64-armory-skills');
  await own.getByTestId('adopt-skill').click();
  await confirm(page, 'Adopt', { input: PERSONAL });
  await until(async () => read(`${base}/me/skills/e2e-own/SKILL.md`).includes('e2e own skill'), 30_000, 'skill adopted');
});

test('6. settings fragments: edit, diff per node, deploy, remove only what Longhall added', async ({ page }) => {
  await page.goto('/#/armory/settings');
  await page.getByTestId('settings-armory').locator(`[data-v="${PERSONAL}"]`).click();
  await page.getByTestId('fragment-list').locator('[data-fragment="e2e"]').click();
  await page.getByTestId('fragment-editor').fill(JSON.stringify({ env: { E2E_FLAG: 'on', E2E_SECOND: 'two' }, permissions: { deny: ['Read(./e2e-secret.txt)'] } }, null, 2));
  await page.getByTestId('fragment-save').click();
  await until(async () => read(`${base}/me/settings/e2e.json`).includes('E2E_SECOND'), 20_000, 'fragment saved');
  await page.getByTestId('settings-node').locator(`[data-v="${NODE}"]`).click();
  const ch = page.locator(`[data-testid="node-preview"][data-node="${NODE}"] [data-testid="preview-change"][data-item="settings"]`);
  await expect(ch).toHaveAttribute('data-action', 'update', { timeout: 60_000 });
  await expect(ch.locator('.diff')).toContainText('E2E_SECOND');
  expect(await page.content()).not.toContain(SECRET);
  await shot(page, '65-armory-settings');
  await apiPost(page.request, '/api/armory/deploy', { nodes: [NODE], confirm: true });
  expect(JSON.parse(read(`${home}/.claude/settings.json`)).permissions.deny).toEqual(['Read(./e2e-secret.txt)']);
  await page.getByTestId('fragment-remove').click();
  await confirm(page, 'Remove');
  await until(async () => read(`${base}/me/settings/e2e.json`) === '', 20_000, 'fragment removed');
  await apiPost(page.request, '/api/armory/deploy', { nodes: [NODE], confirm: true });
  const st = JSON.parse(read(`${home}/.claude/settings.json`));
  expect(st.env).toEqual({ E2E_PRIVATE: SECRET });
  expect(st.permissions).toEqual({ allow: ['Bash(ls)'] });
});

test('7. learned approvals: grouped and promoted', async ({ page }) => {
  await page.goto('/#/armory/approvals');
  await page.getByTestId('approvals-filter').fill(`e2e-${TS}`);
  const row = page.locator(`[data-testid="approval-row"][data-rule="Bash(echo e2e-${TS}:*)"]`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  await expect(row).toContainText(NODE);
  await shot(page, '66-armory-approvals');
  await row.getByTestId('approval-promote').click();
  await confirm(page, 'Promote', { input: PERSONAL });
  await until(async () => read(`${base}/me/settings/learned-approvals.json`).includes(`e2e-${TS}`), 30_000, 'rule promoted');
  // the provenance is written right after the fragment: wait for it too
  await until(async () => read(`${base}/me/policies/learned-approvals.json`).includes(NODE), 30_000, 'provenance recorded');
});

test('8. teams: directory mapping with preview, invitation form (nothing sent), member removed', async ({ page }) => {
  await page.goto('/#/armory/teams');
  const card = page.locator(`[data-testid="team-card"][data-team="${TEAM}"]`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  const map = card.locator(`[data-testid="team-mapping"][data-node="${NODE}"]`);
  await map.getByTestId('mapping-dirs').fill(`${home}/dev/acme/**`);
  await map.getByTestId('mapping-save').click();
  await until(async () => read(`${base}/team/nodes/${NODE}.json`).includes('/dev/acme/**'), 20_000, 'mapping saved');
  await map.getByTestId('mapping-preview').click();
  const proj = card.locator('[data-testid="preview-change"][data-kind="project"]');
  await expect(proj).toBeVisible({ timeout: 60_000 });
  await expect(proj).toContainText('dev/acme/.claude/settings.local.json');
  await expect(card.locator('[data-testid="preview-change"][data-kind="project"]', { hasText: 'webshop' })).toHaveCount(0);
  await shot(page, '67-armory-team-mapping');
  // invitation: a throwaway member in the throwaway team armory
  const form = card.getByTestId('invite-form');
  await form.getByTestId('invite-name').fill('E2E Test Member');
  await form.getByTestId('invite-email').fill(`e2e.member.${TS}@example.com`);
  await form.getByTestId('invite-submit').click();
  await expect(page.getByTestId('invite-outbound')).toContainText('Sent: nothing');
  await expect(page.getByTestId('invite-text')).toContainText('For the inviter');
  await shot(page, '68-armory-invitation');
  await page.locator('.modal').getByRole('button', { name: 'Done' }).click();
  const member = card.locator(`[data-testid="team-member"][data-email="e2e.member.${TS}@example.com"]`);
  await expect(member).toBeVisible({ timeout: 30_000 });
  expect(read(`${base}/team/members.json`)).toContain(`e2e.member.${TS}@example.com`);
  await member.getByTestId('member-remove').click();
  await confirm(page, 'Remove');
  await expect(member).toHaveCount(0, { timeout: 30_000 });
  expect(read(`${base}/team/members.json`)).not.toContain('e2e.member');
  // clear the mapping again (nothing was deployed to the project)
  await map.getByTestId('mapping-dirs').fill('');
  await map.getByTestId('mapping-save').click();
  expect(read(`${home}/dev/acme/.claude/settings.local.json`)).not.toContain('enabledPlugins');
});

test('9. history lists who did what', async ({ page }) => {
  await page.goto('/#/armory/history');
  await expect(page.locator('[data-testid="history-row"][data-action="deploy"]').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="history-row"][data-action="team.member.add"]').first()).toBeVisible();
  await shot(page, '69-armory-history');
});
