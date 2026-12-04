// Undeployed armory changes (0.16.9): a count on Armory in the sidebar, on the node chip and a "not deployed" box with
// "Review and deploy" (the node's deploy preview, read-only here - nothing is deployed). The pending list is answered
// in the browser (route); the preview is the hub's real, read-only one.
import { test, expect } from '@playwright/test';
import { guardProtectedSessions, shot } from '../helpers';
import { E2E } from '../env';

guardProtectedSessions();

test('armory: undeployed changes are marked on Armory, on the node and open the deploy preview', async ({ page }) => {
  const node = E2E.localMachine || 'mac';
  await page.route('**/api/armory/pending*', route => route.fulfill({ json: { nodes: [{ node, count: 2, items: [{ item: 'claudeMd', action: 'update', tool: 'claude' }, { item: 'mcp:longhall', action: 'create', tool: 'codex' }] }], total: 2, at: new Date().toISOString() } }));
  await page.route('**/api/armory/proposals?status=open*', route => route.fulfill({ json: { proposals: [] } }));
  await page.goto('/#/');
  await expect(page.getByTestId('nav-undeployed')).toHaveText('2', { timeout: 30_000 });
  await expect(page.getByTestId('nav-armory')).toHaveAttribute('title', /2 changes not deployed/);
  await page.getByTestId('nav-armory').click();
  const box = page.getByTestId('undeployed');
  await expect(box).toContainText(`${node}: 2 changes not deployed`);
  await expect(box).toContainText('update claudeMd, create mcp:longhall');
  await expect(page.locator(`[data-testid="armory-node-chip"][data-node="${node}"] [data-testid="armory-node-undeployed"]`)).toHaveText('2 to deploy');
  await box.getByTestId('undeployed-review').click();
  await expect(box.getByTestId('node-preview')).toBeVisible({ timeout: 60_000 });
  await expect(box.getByTestId('deploy-node')).toBeVisible();
  await shot(page, 'undeployed-armory');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
