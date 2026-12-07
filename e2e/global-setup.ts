// Login: a one-time link from the server (`server.mjs login-link` on the hub), cookie saved to .auth/state.json.
// LONGHALL_E2E_SKIP_SETUP=1 skips it (e.g. `playwright test --list`, or reusing an existing .auth/state.json).
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { E2E, E2E_DIR, hub } from './env';

export const STATE = join(E2E_DIR, '.auth', 'state.json');

export function loginLink(): string {
  return hub(`node ${E2E.installDir}/server/server.mjs login-link --hours 1`);
}

export default async function globalSetup() {
  if (process.env.LONGHALL_E2E_SKIP_SETUP === '1') return;
  process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
  mkdirSync(join(E2E_DIR, '.auth'), { recursive: true });
  mkdirSync(E2E.shotsDir, { recursive: true });
  // the link points at the server's public URL; keep only path and query so it works through LONGHALL_URL (e.g. a tunnel)
  const raw = loginLink().split('\n').filter(l => /^https?:\/\//.test(l.trim())).pop()?.trim();
  if (!raw) throw new Error('login-link printed no URL');
  const u = new URL(raw);
  const link = new URL(u.pathname + u.search + u.hash, E2E.baseUrl).toString();
  const b = await chromium.launch();
  const ctx = await b.newContext();
  const page = await ctx.newPage();
  await page.goto(link);
  await page.waitForURL(x => x.pathname === '/');
  await page.locator('[data-machine]').first().waitFor({ timeout: 30_000 });
  await ctx.storageState({ path: STATE });
  await b.close();
}
