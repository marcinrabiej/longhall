import { defineConfig } from '@playwright/test';
import mobile from './mobile.config';
export default defineConfig({ ...mobile, timeout: 60000, use: { ...mobile.use, actionTimeout: 5000, launchOptions: { args: ['--disable-gpu'] } }, testDir: './followup', webServer: { ...mobile.webServer as object, command: 'node --disable-warning=ExperimentalWarning ../server/build/server/test/followup-hub.mjs' } });
