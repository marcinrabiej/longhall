// Deliberately independent of the live E2E environment and global setup.
import { defineConfig } from '@playwright/test';
const port = Number(process.env.LONGHALL_MOBILE_TEST_PORT);
if (!Number.isInteger(port) || port < 1024) throw new Error('Use npm run test:mobile (allocates a disposable port).');
process.env.PLAYWRIGHT_BROWSERS_PATH = '0';
export default defineConfig({
  testDir: './mobile', workers: 1, fullyParallel: false, timeout: 30000,
  expect: { timeout: 10000 }, reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${port}`, headless: true, viewport: { width: 393, height: 851 }, locale: 'en-GB', colorScheme: 'light', trace: 'off' },
  webServer: { command: 'node --disable-warning=ExperimentalWarning ../server/build/server/test/mobile-hub.mjs', url: `http://127.0.0.1:${port}/api/health`, reuseExistingServer: false, timeout: 15000 },
});
