// 0.23.4 (contract C2 sections 1 to 3, agent side): replacePrompt in every composition path, the bundled roles'
// facts and files for the library, and the machine's local additions (<role>.local.md) read and written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { roleArgs, codexRoleInstructions, resolveRole, roleSettingsErrors, promptStart, bundledRoleFacts, readBundledRoleFile, bundledSkillFiles, readRoleOverlay, writeRoleOverlay, bundledRolePathError } from '../roles.mjs';

function put(p: string, text: string) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }

function node() {
  const root = mkdtempSync(join(tmpdir(), 'longhall-rolelib-'));
  const builtin = join(root, 'share', 'roles'), armory = join(root, 'state', 'armory', 'roles');
  const local = { overlays: join(root, 'config', 'roles'), prompts: join(root, 'state', 'role-prompts'), plugins: join(root, 'state', 'role-plugins') };
  put(join(builtin, 'builder', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'builder', description: 'Builds things' }));
  put(join(builtin, 'builder', 'ROLE.md'), 'BUILTIN BUILDER TEXT');
  put(join(builtin, 'builder', 'agents', 'builder.md'), '---\nname: builder\ndescription: Builds things\n---\nBuilder agent prompt');
  put(join(builtin, 'builder', 'longhall.json'), JSON.stringify({ title: 'Builder', worktree: true }));
  put(join(builtin, 'builder', 'skills', 'release-check', 'SKILL.md'), '---\nname: release-check\ndescription: Checks a release\n---\nbuilt-in steps');
  put(join(builtin, 'builder', 'skills', 'release-check', 'tool.bin'), '\u0000\u0001binary');
  put(join(builtin, 'plain', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'plain' }));
  put(join(builtin, 'plain', 'ROLE.md'), 'PLAIN TEXT');
  return { root, builtin, armory, local, src: { builtin, armory } };
}
const layer = (n: ReturnType<typeof node>, settings: any, text = 'LAYER TEXT') => {
  put(join(n.armory, 'builder', 'longhall.json'), JSON.stringify(settings));
  put(join(n.armory, 'builder', 'ROLE.md'), text);
};
const roleText = (args: string[]) => readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8');

test('replacePrompt: settings key validated; promptStart picks the last armory layer with it', () => {
  assert.deepEqual(roleSettingsErrors({ extends: 'builder', replacePrompt: true }), []);
  assert.match(roleSettingsErrors({ replacePrompt: 'yes' }).join(), /replacePrompt: true \| false/);
  assert.equal(promptStart([{ kind: 'builtin', settings: { replacePrompt: true } }, { kind: 'armory', settings: {} }]), 0, 'a built-in layer never replaces');
  assert.equal(promptStart([{ kind: 'builtin', settings: {} }, { kind: 'armory', settings: { replacePrompt: true } }, { kind: 'armory', settings: {} }]), 1);
});

test('replacePrompt in the Claude Code plugin: base text left out, layer text kept, local text appended last; skills and settings still from the base', () => {
  const n = node();
  try {
    layer(n, { extends: 'builder' });
    put(join(n.local.overlays, 'builder.local.md'), 'LOCAL TEXT');
    const appended = roleText(roleArgs('builder', n.src, 'append', true, n.local));
    assert.ok(appended.indexOf('BUILTIN BUILDER TEXT') < appended.indexOf('LAYER TEXT') && appended.indexOf('LAYER TEXT') < appended.indexOf('LOCAL TEXT'));
    layer(n, { extends: 'builder', replacePrompt: true });
    const args = roleArgs('builder', n.src, 'append', true, n.local);
    const t = roleText(args);
    assert.ok(!t.includes('BUILTIN BUILDER TEXT'));
    assert.ok(t.indexOf('LAYER TEXT') >= 0 && t.indexOf('LAYER TEXT') < t.indexOf('LOCAL TEXT'), 'the local text is still last');
    const plugin = args[args.indexOf('--plugin-dir') + 1];
    assert.ok(existsSync(join(plugin, 'skills', 'release-check', 'SKILL.md')), 'the base skill still comes');
    const r = resolveRole(n.src, 'builder');
    assert.equal(r.worktree, true, 'base settings still apply');
    assert.equal(r.title, 'Builder');
    // agent mode: ROLE.append.md has no base text either
    const ag = roleArgs('builder', n.src, 'agent', true, n.local);
    assert.ok(ag.includes('--agent'));
    const app = readFileSync(ag[ag.indexOf('--append-system-prompt-file') + 1], 'utf8');
    assert.ok(!app.includes('BUILTIN BUILDER TEXT') && app.includes('LAYER TEXT') && app.includes('LOCAL TEXT'));
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});

test('replacePrompt in Codex and Antigravity instructions', () => {
  const n = node();
  try {
    layer(n, { extends: 'builder', replacePrompt: true });
    put(join(n.local.overlays, 'builder.local.md'), 'LOCAL TEXT');
    for (const tool of ['Codex', 'Antigravity'] as const) {
      const t = codexRoleInstructions(n.src, 'builder', n.local, tool);
      assert.ok(!t.includes('BUILTIN BUILDER TEXT'), tool);
      assert.ok(t.indexOf('LAYER TEXT') > 0 && t.indexOf('LAYER TEXT') < t.indexOf('LOCAL TEXT'), tool);
      assert.match(t, /Skill builder:release-check/, `${tool}: base skill still listed`);
    }
    // a layer with replacePrompt and no text of its own: no role text error, the local text still goes
    layer(n, { extends: 'builder', replacePrompt: true }, '');
    const t = codexRoleInstructions(n.src, 'builder', n.local, 'Codex');
    assert.ok(!t.includes('BUILTIN BUILDER TEXT') && !t.includes('Builder agent prompt') && t.includes('LOCAL TEXT'));
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});

test('a bundled role with no armory layer is unchanged (replacePrompt in the bundled longhall.json has no effect)', () => {
  const n = node();
  try {
    put(join(n.builtin, 'plain', 'longhall.json'), JSON.stringify({ replacePrompt: true }));
    const args = roleArgs('plain', n.src, 'append', true, n.local);
    assert.deepEqual(args, ['--plugin-dir', join(n.builtin, 'plain'), '--append-system-prompt-file', join(n.builtin, 'plain', 'ROLE.md')]);
    assert.match(codexRoleInstructions(n.src, 'plain', n.local), /PLAIN TEXT/);
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});

test('bundledRoleFacts: content hash, files, skills, overlay; the same content gives the same hash', () => {
  const n = node();
  try {
    put(join(n.local.overlays, 'builder.local.md'), 'local');
    const f = bundledRoleFacts(n.builtin, n.local.overlays);
    assert.deepEqual(f.map(x => x.name), ['builder', 'plain']);
    const b = f[0];
    assert.equal(b.title, 'Builder');
    assert.equal(b.description, 'Builds things');
    assert.deepEqual(b.settings, { title: 'Builder', worktree: true });
    assert.ok(b.files.some(x => x.path === 'ROLE.md') && b.files.some(x => x.path === 'skills/release-check/SKILL.md'));
    assert.deepEqual(b.skills.map(s => [s.name, s.description, s.files]), [['release-check', 'Checks a release', 2]]);
    assert.equal(b.overlay?.bytes, 5);
    assert.equal(f[1].overlay, null);
    const again = bundledRoleFacts(n.builtin, n.local.overlays)[0];
    assert.equal(again.hash, b.hash);
    put(join(n.builtin, 'builder', 'ROLE.md'), 'changed');
    assert.notEqual(bundledRoleFacts(n.builtin, n.local.overlays)[0].hash, b.hash);
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});

test('readBundledRoleFile: allowed paths only, no traversal, text null for binary', () => {
  const n = node();
  try {
    const r = readBundledRoleFile(n.builtin, 'builder', 'ROLE.md');
    assert.equal(r.text, 'BUILTIN BUILDER TEXT');
    assert.equal(r.size, 20);
    assert.match(r.hash, /^[0-9a-f]{64}$/);
    assert.equal(readBundledRoleFile(n.builtin, 'builder', 'agents/builder.md').text?.startsWith('---'), true);
    assert.equal(readBundledRoleFile(n.builtin, 'builder', 'skills/release-check/tool.bin').text, null);
    for (const bad of ['../plain/ROLE.md', 'skills/../ROLE.md', '/etc/passwd', 'hooks/hooks.json', '.claude-plugin/plugin.json', 'agents/x/y.md', 'skills/release-check', '']) assert.ok(bundledRolePathError(bad), bad);
    assert.throws(() => readBundledRoleFile(n.builtin, 'builder', '../plain/ROLE.md'), /path:/);
    assert.throws(() => readBundledRoleFile(n.builtin, '../x', 'ROLE.md'), /role:/);
    assert.throws(() => readBundledRoleFile(n.builtin, 'nope', 'ROLE.md'), /no built-in role/);
    // a link inside the role that points outside it is not followed
    symlinkSync('/etc/hosts', join(n.builtin, 'builder', 'skills', 'release-check', 'hosts'));
    assert.throws(() => readBundledRoleFile(n.builtin, 'builder', 'skills/release-check/hosts'), /no file/);
    const sk = bundledSkillFiles(n.builtin, 'builder', 'release-check');
    assert.deepEqual(sk.files.map(f => [f.path, f.encoding]).filter(([p]) => p !== 'hosts'), [['SKILL.md', 'utf8'], ['tool.bin', 'base64']]);
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});

test('role overlay: read, write with expectHash, backup of the previous file, empty text removes, stale refused', () => {
  const n = node();
  const backups = join(n.root, 'state', 'armory', 'backups');
  try {
    assert.deepEqual(readRoleOverlay(n.local.overlays, 'builder'), { role: 'builder', exists: false, text: null, hash: null, bytes: 0 });
    const w1: any = writeRoleOverlay(n.local.overlays, backups, 'builder', 'first', null);
    assert.equal(w1.ok, true);
    assert.equal(w1.backup, null);
    const r1 = readRoleOverlay(n.local.overlays, 'builder');
    assert.equal(r1.text, 'first');
    assert.equal(r1.hash, w1.hash);
    // stale: nothing written
    const st: any = writeRoleOverlay(n.local.overlays, backups, 'builder', 'second', null);
    assert.equal(st.stale, true);
    assert.equal(st.current.text, 'first');
    const w2: any = writeRoleOverlay(n.local.overlays, backups, 'builder', 'second', r1.hash);
    assert.ok(w2.backup && readFileSync(w2.backup, 'utf8') === 'first');
    const w3: any = writeRoleOverlay(n.local.overlays, backups, 'builder', '', w2.hash);
    assert.equal(w3.exists, false);
    assert.ok(readFileSync(w3.backup, 'utf8') === 'second');
    assert.ok(!existsSync(join(n.local.overlays, 'builder.local.md')));
    assert.throws(() => writeRoleOverlay(n.local.overlays, backups, '../evil', 'x', null), /role:/);
    assert.throws(() => readRoleOverlay(n.local.overlays, 'a/b'), /role:/);
    assert.deepEqual(readdirSync(n.local.overlays).filter(f => f.includes('tmp')), []);
  } finally { rmSync(n.root, { recursive: true, force: true }); }
});
