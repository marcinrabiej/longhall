import { defineConfig } from '@playwright/test';
// Deliberately independent of env.ts/global-setup: never falls back to a real hub.
if (!process.env.LONGHALL_WIZARD_URL || !process.env.LONGHALL_WIZARD_LOGIN_FILE) {
  throw new Error('Set LONGHALL_WIZARD_URL and LONGHALL_WIZARD_LOGIN_FILE for an isolated test hub');
}
export default defineConfig({
  testDir: './wizard-tests', workers: 1, timeout: 60_000,
  reporter: 'list', use: { baseURL: process.env.LONGHALL_WIZARD_URL, headless: true },
});
