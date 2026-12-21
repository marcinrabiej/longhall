// Roles from the armory (0.16.29) in the panel's role pickers: an armory role is marked "(armory)", a role that cannot
// start is disabled with its reason, and the role info names the extends chain and the role's permission rules. The
// machine's role list is answered in the browser (route); nothing is created.
import { test, expect } from '@playwright/test';
import { guardProtectedSessions, shot } from '../helpers';
import { E2E } from '../env';

guardProtectedSessions();

const ROLES = {
  rolesDir: '/x/roles', armoryRolesDir: '/x/state/armory/roles', roleMode: 'append',
  roles: [
    { name: 'assistant', displayName: null, description: 'Personal assistant', model: 'opus', effort: 'high', version: null, path: '/a', hasRolePrompt: true, hasAgent: false, skills: ['offer-follow-up', 'lead-review'], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: 'auto', source: 'armory', armory: 'personal', extends: null, chain: ['armory:assistant'], permissions: { allow: [], deny: ['mcp__gmail-work__send_email'] } },
    { name: 'builder', displayName: 'Builder', description: 'Builds', model: 'opus', effort: 'high', version: '1', path: '/b', hasRolePrompt: true, hasAgent: true, skills: ['task-start'], hasHooks: true, worktree: true, reportMarker: '## Report', defaultPermissionMode: null, source: 'builtin' },
    { name: 'loose', displayName: null, description: null, model: null, effort: null, version: null, path: '/l', hasRolePrompt: false, hasAgent: false, skills: [], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: null, source: 'armory', error: 'role loose: permissionMode: one of default, manual, acceptEdits, plan, auto' },
    { name: 'support', displayName: null, description: 'Acme support (Helpdesk)', model: 'opus', effort: 'high', version: null, path: '/s', hasRolePrompt: true, hasAgent: false, skills: ['offer-follow-up', 'helpdesk', 'lead-review'], hasHooks: false, worktree: false, reportMarker: '## Report', defaultPermissionMode: 'auto', source: 'armory', armory: 'personal', extends: 'assistant', chain: ['armory:assistant', 'armory:support'], permissions: { allow: ['Bash(python3 tools/hd_api.py get:*)', 'Bash(python3 tools/post_notes.py:*)'], deny: ['mcp__gmail-work__send_email'] } },
  ],
};

test('roles: armory roles in the new session dialog - marked, extends chain, a broken role disabled', async ({ page }) => {
  const machine = E2E.localMachine || 'mac';
  await page.route('**/api/machines/*/roles', route => route.fulfill({ json: ROLES }));
  await page.goto('/');
  await page.getByTestId('new-session').click();
  await page.getByTestId('ns-machine').selectOption(machine);
  const sel = page.getByTestId('ns-role');
  await expect(sel.locator('option[value="support"]')).toHaveText('support (armory)', { timeout: 30_000 });
  await expect(sel.locator('option[value="builder"]')).toHaveText('Builder');
  const loose = sel.locator('option[value="loose"]');
  await expect(loose).toHaveText('loose (armory) - cannot start');
  await expect(loose).toHaveAttribute('disabled', '');
  await expect(loose).toHaveAttribute('title', /permissionMode/);
  await sel.selectOption('support');
  const info = page.getByTestId('ns-role-info');
  await expect(info).toContainText('Acme support (Helpdesk)');
  await expect(info).toContainText('from the armory personal');
  await expect(info).toContainText('extends armory assistant');
  await expect(info).toContainText('permission rules: 2 allow, 1 deny');
  await expect(info).toContainText('is appended to the Claude Code system prompt');
  await shot(page, 'roles-armory-new-session');
  // phone width: the dialog keeps the info without horizontal scroll
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(info).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
