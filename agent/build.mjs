// Bundles the agent and the hook into single .mjs files without runtime dependencies (node:* only),
// generates dist/hooks.json and copies the status line. Tests run on build/ (tsc output).
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, writeFileSync, chmodSync } from 'node:fs';
import { hooksSettings } from './build/hooksjson.mjs';

mkdirSync('dist', { recursive: true });
const common = { bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/agent.mts'], outfile: 'dist/agent.mjs', banner: { js: '#!/usr/bin/env node' } });
await build({ ...common, entryPoints: ['src/hook.mts'], outfile: 'dist/hook.mjs', banner: { js: '#!/usr/bin/env node' } });
chmodSync('dist/agent.mjs', 0o755);
chmodSync('dist/hook.mjs', 0o755);
copyFileSync('../hooks/statusline/statusline.mjs', 'dist/statusline.mjs');
copyFileSync('../collector/dist/collect.mjs', 'dist/collect.mjs');
// The install path is filled in by install.sh (placeholder __LONGHALL_HOME__).
// __LONGHALL_ENV__: empty or "LONGHALL_PREFIX=<prefix> " for an isolated install (install.sh --prefix).
const env = '__LONGHALL_ENV__';
writeFileSync('dist/hooks.json', JSON.stringify(hooksSettings('__LONGHALL_HOME__', { env }), null, 2) + '\n');
writeFileSync('dist/hooks-test.json', JSON.stringify(hooksSettings('__LONGHALL_HOME__', { hookTimeoutSec: 20, waitSec: 10, env }), null, 2) + '\n');
writeFileSync('dist/hooks-test-short.json', JSON.stringify(hooksSettings('__LONGHALL_HOME__', { hookTimeoutSec: 5, waitSec: 30, env }), null, 2) + '\n');
copyFileSync('install.sh', 'dist/install.sh');
chmodSync('dist/install.sh', 0o755);
console.log('dist: agent.mjs hook.mjs statusline.mjs collect.mjs hooks.json hooks-test.json hooks-test-short.json install.sh');
