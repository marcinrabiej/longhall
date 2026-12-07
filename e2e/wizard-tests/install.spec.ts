import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('fresh hub login, paired host, roles, enrollment and one-time login replay', async ({ page, request, baseURL }) => {
  const health = await request.get('/api/health');
  expect(health.ok()).toBeTruthy();
  expect((await request.get('/api/machines')).status()).toBe(401);
  const login = new URL(readFileSync(process.env.LONGHALL_WIZARD_LOGIN_FILE!, 'utf8').trim());
  // Keep the login secret out of test titles/output and use the explicit test tunnel.
  await page.goto(new URL(login.pathname + login.search, baseURL!).toString());
  await expect(page).toHaveURL(baseURL + '/');
  const machines = await page.request.get('/api/machines');
  expect(machines.ok()).toBeTruthy();
  const rows = (await machines.json()).machines;
  expect(rows.map((x: any) => x.name).sort()).toEqual(['test-hub', 'test-peer']);
  expect(rows.every((x: any) => x.status === 'online')).toBeTruthy();
  for (const name of ['test-hub', 'test-peer']) {
    const response = await page.request.get(`/api/machines/${name}/roles`);
    expect(response.ok()).toBeTruthy();
    expect(JSON.stringify(await response.json())).toContain('builder');
  }
  const enrollment = await page.request.get('/api/armory/nodes');
  const peer = (await enrollment.json()).nodes.find((n: any) => n.name === 'test-peer');
  for (const tool of ['claude', 'codex', 'antigravity']) expect(peer.tools[tool].enrolled).toBeTruthy();
  const replay = await request.get(login.pathname + login.search, { maxRedirects: 0 });
  expect(replay.status()).toBeGreaterThanOrEqual(400);
  await expect(page.locator('body')).toContainText('test-hub');
  await expect(page.locator('body')).toContainText('test-peer');
});
