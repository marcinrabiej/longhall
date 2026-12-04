import { defineConfig } from '@playwright/test';
import { E2E } from './env';
import { STATE } from './global-setup';

// Targets come from e2e/env.ts (~/.config/longhall/e2e.env or $LONGHALL_E2E_ENV). Browsers live in node_modules
// (PLAYWRIGHT_BROWSERS_PATH=0); screenshots go to LONGHALL_E2E_SHOTS_DIR (default e2e/screenshots).
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 300_000,
  expect: { timeout: 30_000 },
  reporter: [['list']],
  globalSetup: './global-setup.ts',
  use: {
    baseURL: E2E.baseUrl,
    storageState: STATE,
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: 'en-GB',
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
});
