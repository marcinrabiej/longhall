// Project skills per tool (0.18.2): every machine has a column for Claude Code, Codex and Antigravity; a row fills its
// gaps (copy + link), the dialog shows a link, copies to another project and moves a skill into a library. The project
// skills API is answered in the browser (route): nothing is written to the real checkouts or armories. The hub and agent
// side is covered by server/test/projects.test.mts and agent/src/test/projskills.test.mts.
import { test, expect, type Page } from '@playwright/test';
import { guardProtectedSessions } from '../helpers';

guardProtectedSessions();

const sk = (hash: string, extra: any = {}) => ({ hash, description: `Skill ${hash}`, files: 1, git: 'clean', ...extra });
const MD = '---\nname: x\ndescription: Test\n---\nbody\n';

function overview() {
  return {
    machines: [{ name: 'm1', status: 'online', unavailable: null, tools: true }, { name: 'm2', status: 'online', unavailable: null, tools: true }],
    projects: [
      { id: 'e2e/app', name: 'e2e-app', url: '', skills: ['deploy', 'lint'], cells: {
        m1: { state: 'ok', path: '~/dev/app', skills: { deploy: sk('D1'), lint: sk('L1') }, agents: { deploy: sk('D1', { link: 'claude' }) }, agy: [] },
        m2: { state: 'ok', path: '~/dev/app', skills: { deploy: sk('D1') }, agents: {}, agy: [{ path: '.claude/skills', skills: { deploy: 'D1' } }] },
      } },
      { id: 'e2e/tool', name: 'e2e-tool', url: '', skills: [], cells: {
        m1: { state: 'ok', path: '~/dev/tool', skills: {}, agents: {}, agy: [] },
        m2: { state: 'missing', path: null },
      } },
    ],
  };
}

async function mock(page: Page) {
  const posts: { path: string; body: any }[] = [];
  await page.route(/\/api\/armory\/project-skills(\?.*)?$/, route => route.fulfill({ json: overview() }));
  await page.route(/\/api\/armory\/project-skills\/skill\?/, route => {
    const u = new URL(route.request().url());
    return route.fulfill({ json: { node: u.searchParams.get('node'), name: u.searchParams.get('skill'), hash: 'D1', files: [{ path: 'SKILL.md', content: MD }], link: null } });
  });
  await page.route(/\/api\/armory\/project-skills\/(copy|link|promote|save|remove|commit)$/, async route => {
    const path = new URL(route.request().url()).pathname.split('/').pop()!;
    const body = route.request().postDataJSON();
    posts.push({ path, body });
    const results = path === 'link' ? body.nodes.map((n: string) => ({ node: n, ok: true, linked: true }))
      : path === 'copy' ? (body.targets || []).map((t: any) => ({ ...t, ok: true, created: true })) : [];
    return route.fulfill({ json: path === 'promote' ? { ok: true, skill: body.name, armory: body.armory, removed: (body.remove || []).map((r: any) => ({ ...r, ok: true })) } : { ok: true, results } });
  });
  return posts;
}

test('project skills: Claude / Codex / Antigravity columns, fill the gaps of a row, copy to another project, move into a library', async ({ page }) => {
  const posts = await mock(page);
  await page.goto('/#/armory/skills');
  const map = page.locator('[data-testid=project-skills-map][data-project="e2e/app"]');
  await expect(map).toBeVisible({ timeout: 30_000 });
  await map.scrollIntoViewIfNeeded();
  const cell = (skill: string, node: string, tool: string) => map.locator(`[data-testid=project-skill-row][data-skill=${skill}] td[data-node=${node}][data-tool=${tool}]`);
  // deploy: in sync for Claude, linked for Codex/Antigravity on m1; on m2 Codex is a gap and Antigravity reads it through skills.json
  await expect(cell('deploy', 'm1', 'claude')).toHaveAttribute('data-state', 'same');
  await expect(cell('deploy', 'm1', 'codex')).toHaveAttribute('data-state', 'linked');
  await expect(cell('deploy', 'm2', 'codex')).toHaveAttribute('data-state', 'missing');
  await expect(cell('deploy', 'm2', 'antigravity')).toHaveAttribute('data-state', 'via');
  await expect(map.locator('.ps-stat-gap')).toContainText('gaps');
  await page.screenshot({ path: 'test-results/project-skills-map.png' });

  // fill the gaps of lint: m1 gets a link, m2 a Claude copy from m1 and then a link
  await map.locator('[data-skill=lint] [data-testid=project-skill-fill]').click();
  const modal = page.locator('.modal').last();
  await expect(modal).toContainText('Fill the gaps of lint?');
  await modal.getByRole('button', { name: /^Fill \(3 steps\)/ }).click();
  await expect.poll(() => posts.length).toBe(3);
  expect(posts.map(p => [p.path, p.body.nodes?.[0] || p.body.targets?.[0]?.node])).toEqual([['link', 'm1'], ['copy', 'm2'], ['link', 'm2']]);
  expect(posts[1].body).toMatchObject({ project: 'e2e/app', skill: 'lint', from: 'm1', fromDir: 'claude', targets: [{ node: 'm2', dir: 'claude' }] });
  posts.length = 0;

  // the dialog: Codex & Antigravity on m1 is a link to the Claude copy
  await map.locator('[data-skill=deploy] [data-testid=project-skill-to-project]').click();
  const dlg = page.getByTestId('project-skill-dialog');
  await expect(dlg).toBeVisible();
  await dlg.getByTestId('project-skill-dir').locator('[data-v=agents]').click();
  await expect(dlg.getByTestId('project-skill-linked')).toContainText('Codex and Antigravity read the Claude Code copy');
  await dlg.getByRole('button', { name: 'Edit the Claude copy' }).click();
  await expect(dlg.getByTestId('project-skill-text')).toHaveValue(MD);

  // copy to another project with a new name, Codex & Antigravity linked there
  await dlg.locator('.ps-tab[data-tab=project]').click();
  await expect(dlg.getByTestId('project-skill-target')).toHaveValue('e2e/tool');
  await dlg.getByTestId('project-skill-target-name').fill('deploy-tool');
  await dlg.getByTestId('project-skill-copy-project-go').click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[0]).toMatchObject({ path: 'copy', body: { project: 'e2e/app', skill: 'deploy', from: 'm1', fromDir: 'claude', targets: [{ node: 'm1', project: 'e2e/tool', dir: 'claude', name: 'deploy-tool' }] } });
  expect(posts[1]).toMatchObject({ path: 'link', body: { project: 'e2e/tool', skill: 'deploy-tool', nodes: ['m1'] } });
  posts.length = 0;

  // move into a library: the library copy first, then every copy in the project goes
  const lib = dlg.locator('.ps-tab[data-tab=library]');
  if (await lib.isDisabled()) test.skip(true, 'no armory registered on this hub');
  await lib.click();
  await expect(dlg.getByTestId('project-skill-library')).toBeVisible();
  await expect(dlg.getByTestId('project-skill-lib-move')).toBeChecked();
  await page.screenshot({ path: 'test-results/project-skills-library.png' });
  const go = dlg.getByTestId('project-skill-lib-go');
  if (await go.isDisabled()) await dlg.getByTestId('project-skill-lib-name').fill(`e2e-deploy-${Date.now()}`);
  await go.click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0].path).toBe('promote');
  expect(posts[0].body).toMatchObject({ project: 'e2e/app', node: 'm1', dir: 'claude', skill: 'deploy' });
  expect(posts[0].body.remove).toEqual([{ node: 'm1', dir: 'claude' }, { node: 'm1', dir: 'agents' }, { node: 'm2', dir: 'claude' }]);
});
