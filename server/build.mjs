// Bundles the server into one file dist/server.mjs with no runtime dependencies (node:* only, including node:sqlite).
// The collector (weights, aggregation, calibration, user config) is pulled in from ../collector/src/lib sources.
// Only the product default weights are shipped; routines and weight overrides live in the user config dir.
import { build } from 'esbuild';
import { mkdirSync, copyFileSync, chmodSync, rmSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
rmSync('dist/routines.json', { force: true });
await build({
  bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  entryPoints: ['src/main.mts'], outfile: 'dist/server.mjs', external: ['node:*'],
  banner: { js: '#!/usr/bin/env node' },
});
chmodSync('dist/server.mjs', 0o755);
copyFileSync('../collector/weights.json', 'dist/weights.json');
console.log('dist: server.mjs weights.json');
