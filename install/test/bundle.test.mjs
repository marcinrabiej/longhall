// The release archive's file list (install/bundle.mjs bundleFiles): development-only files stay out, everything the
// installer's copyRuntime() and doctor read is in. A synthetic source tree; the real tree is checked when it is built.
import '../../testing/tmpclean.mjs'; // removes the temp dirs this file creates, on exit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundleFiles } from '../bundle.mjs';

/** What an installation from the archive needs (copyRuntime, the hooks rewrite, doctor's role check). */
const NEEDED = ['agent/dist/agent.mjs', 'agent/dist/hook.mjs', 'agent/dist/hooks.json', 'agent/dist/hooks-test.json', 'agent/dist/hooks-test-short.json',
  'agent/build/armory/toml.mjs', 'mcp/dist/mcp.mjs', 'server/dist/server.mjs', 'web/dist/index.html',
  'roles/builder/ROLE.md', 'roles/builder/hooks/guard.mjs', 'roles/builder/hooks/hooks.json', 'roles/jarl/ROLE.md',
  'install/wizard.mjs', 'install/core.mjs', 'install/release.mjs', 'install/services.mjs', 'install/tools.mjs', 'install/pairing.mjs', 'install/prompt.mjs', 'install/get.sh',
  'install.sh', 'LICENSE', 'NOTICE'];

function checkList(list) {
  assert.ok(!list.some(p => /^roles\/(.*\/)?README\.md$/.test(p)), 'no README.md under roles/');
  assert.ok(!list.some(p => /\.test\.[a-z]+$/.test(p)), 'no *.test.* files');
  assert.ok(!list.some(p => /(^|\/)bundle\.mjs$/.test(p)), 'no bundle.mjs');
  assert.ok(!list.some(p => p.endsWith('.map')), 'no source maps');
  assert.ok(!list.some(p => p.startsWith('install/test/')), 'no installer tests');
}

test('bundleFiles leaves out role docs and tests, the bundler, installer tests and source maps', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lh-bundle-list-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = rel => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), 'x'); };
  const extra = ['roles/README.md', 'roles/builder/hooks/guard.test.mjs', 'roles/jarl/x.test.mts', 'roles/jarl/y.test.js', 'roles/jarl/skills/release-review/SKILL.md',
    'install/bundle.mjs', 'install/test/oneline.test.mjs', 'install/test/bundle-e2e.mjs', 'agent/dist/agent.mjs.map', 'web/dist/assets/index.js', 'web/dist/assets/index.js.map'];
  for (const f of [...NEEDED, ...extra]) put(f);
  const list = bundleFiles(root).map(([rel]) => rel);
  checkList(list);
  for (const f of NEEDED) assert.ok(list.includes(f), `${f} is in the archive`);
  assert.ok(list.includes('roles/jarl/skills/release-review/SKILL.md'));
  assert.ok(list.includes('web/dist/assets/index.js'));
});

test('bundleFiles of this source tree (when built)', t => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  if (!['agent/dist', 'server/dist', 'web/dist', 'mcp/dist/mcp.mjs', 'agent/build/armory/toml.mjs'].every(p => existsSync(join(root, p)))) return t.skip('not built');
  const list = bundleFiles(root).map(([rel]) => rel);
  checkList(list);
  for (const f of NEEDED) assert.ok(list.includes(f), `${f} is in the archive`);
});
