// bindings.json (0.23.0) on the agent side: the armory tree returns it and it is writable through the armory file API;
// the parsed file stays as read; the agent announces armory-bindings; the Codex inventory says whether ~/.agents/skills
// is the Claude Code skills folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTree, writeArmoryFile, removeArmoryPath } from '../armory/fsops.mjs';
import { parseArmory, writablePath, ARMORY_ROOT_FILES, BINDINGS_FILE } from '../armory/model.mjs';
import { codex as codexAdapter } from '../armory/tools/codex.mjs';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `longhall-bindings-${p}-`));

test('bindings.json: in the armory tree, writable and removable through the file API, parsed as read', () => {
  const root = tmp('repo');
  try {
    writeFileSync(join(root, 'armory.json'), JSON.stringify({ layout: 1, name: 'me', kind: 'personal' }));
    const text = JSON.stringify({ version: 1, bindings: [{ id: 'b_0123abcd', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'project', project: 'example.com/acme/app', mode: 'link' }, machines: ['alpha'], tools: ['claude'], extra: { kept: true } }] }, null, 2) + '\n';
    writeFileSync(join(root, BINDINGS_FILE), text);
    assert.ok(ARMORY_ROOT_FILES.includes('bindings.json'));
    assert.ok(writablePath('bindings.json'));
    assert.ok(!writablePath('nested/bindings.json') && !writablePath('bindings.json/x'));
    const t = readTree(root);
    assert.deepEqual(t.files.map(f => f.path).sort(), ['armory.json', 'bindings.json']);
    const a = parseArmory({ name: 'me', node: null, path: root, autoCommit: false }, t);
    assert.equal(a.bindingsFile!.text, text);
    assert.deepEqual(a.bindingsFile!.data.bindings[0].extra, { kept: true });
    assert.deepEqual(a.errors, [], 'bindings.json problems are not armory errors');
    writeArmoryFile(root, 'bindings.json', '{"version": 1, "bindings": []}\n');
    assert.equal(readFileSync(join(root, 'bindings.json'), 'utf8'), '{"version": 1, "bindings": []}\n');
    const bad = parseArmory({ name: 'me', node: null, path: root, autoCommit: false }, { root, files: [...t.files.filter(f => f.path !== 'bindings.json'), { path: 'bindings.json', encoding: 'utf8', content: '{', size: 1 }] });
    assert.match(bad.bindingsFile!.error!, /invalid JSON/);
    assert.equal(bad.bindingsFile!.data, null);
    assert.equal(removeArmoryPath(root, 'bindings.json').removed, true);
    assert.equal(parseArmory({ name: 'me', node: null, path: root, autoCommit: false }, readTree(root)).bindingsFile, null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agent: announces armory-bindings', async () => {
  const root = tmp('agent');
  // isolated state and config before the agent module is loaded (it reads them at import)
  process.env.LONGHALL_STATE_DIR = join(root, 'state');
  process.env.LONGHALL_SOCK = join(root, 'state', 'agent.sock');
  process.env.LONGHALL_CONFIG_DIR = join(root, 'config');
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  try {
    const { FEATURES } = await import('../server.mjs');
    assert.ok(FEATURES.includes('armory-bindings'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('codex inventory extra: readsClaudeSkills follows the ~/.agents/skills link', () => {
  const home = tmp('home');
  try {
    mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
    const ctx: any = { home, claudeDir: join(home, '.claude'), codexDir: join(home, '.codex') };
    assert.deepEqual(codexAdapter.inventoryExtra(ctx), { readsClaudeSkills: false });
    mkdirSync(join(home, '.agents'));
    symlinkSync(join(home, '.claude', 'skills'), join(home, '.agents', 'skills'));
    assert.deepEqual(codexAdapter.inventoryExtra(ctx), { readsClaudeSkills: true });
  } finally { rmSync(home, { recursive: true, force: true }); }
});
