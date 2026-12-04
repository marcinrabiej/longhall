// Bundles the Longhall MCP into a single file dist/mcp.mjs (MCP SDK and zod inside), run with plain `node` without node_modules.
import { build } from 'esbuild';
import { mkdirSync, chmodSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
await build({
  bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning',
  entryPoints: ['src/mcp.mts'], outfile: 'dist/mcp.mjs',
  banner: { js: '#!/usr/bin/env node\nimport { createRequire as __longhallCreateRequire } from "node:module"; const require = __longhallCreateRequire(import.meta.url);' },
});
chmodSync('dist/mcp.mjs', 0o755);
console.log('dist: mcp.mjs');
