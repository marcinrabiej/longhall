// One copy per tool (0.19.1): where ~/.agents/skills is a link to ~/.claude/skills, Codex already reads every Claude Code
// skill, so Longhall keeps no second copy in ~/.codex/skills (Codex would list it twice). Without the link, or when the
// Claude Code copy is not the same skill, Codex keeps its own copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArmory, computeDesired, TreeFile } from '../armory/model.mjs';
import { plan, apply, enroll, readManifest, status } from '../armory/node.mjs';
import { buildInventory } from '../armory/inventory.mjs';

const f = (path: string, content: string): TreeFile => ({ path, encoding: 'utf8', content, size: Buffer.byteLength(content) });
const skill = (name: string, body = 'body') => f(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
function node(link: boolean, tools: ('claude' | 'codex')[] = ['claude', 'codex']) {
  const root = mkdtempSync(join(tmpdir(), 'lh-codexlink-')), home = join(root, 'home');
  const ctx: any = { root, name: 'n', home, claudeDir: join(home, '.claude'), codexDir: join(home, '.codex'), geminiDir: join(home, '.gemini'), stateDir: join(root, 'state'), rolesDir: null, directories: [], env: { HOME: home }, antigravityApps: [], agyBins: [] };
  mkdirSync(join(ctx.claudeDir, 'skills'), { recursive: true }); mkdirSync(join(ctx.codexDir, 'skills'), { recursive: true }); mkdirSync(join(home, '.agents'), { recursive: true });
  if (link) symlinkSync(join(ctx.claudeDir, 'skills'), join(home, '.agents', 'skills'));
  for (const t of tools) enroll(ctx, 'test', t);
  return ctx;
}
const desiredOf = (files: TreeFile[]) => computeDesired('n', [parseArmory({ name: 'me', node: null, path: '/x', autoCommit: false }, { root: '/x', files: [f('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['n'] })), ...files] })]);
const codexDir = (ctx: any) => readdirSync(join(ctx.codexDir, 'skills'));
const item = (r: any, id: string) => r.changes.find((c: any) => c.item === id);

test('with the link a new skill goes only to Claude Code, and Codex inventory still shows it as delivered', () => {
  const ctx = node(true);
  apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  assert.ok(existsSync(join(ctx.claudeDir, 'skills', 'a', 'SKILL.md')));
  assert.deepEqual(codexDir(ctx), []);
  assert.deepEqual(Object.keys(readManifest(ctx).tools.codex.skills), []);
  const inv: any = buildInventory(ctx, { manifest: readManifest(ctx) });
  const seen = inv.tools.codex.skills.find((s: any) => s.name === 'a');
  assert.equal(seen.via, '~/.agents/skills');
  assert.equal(seen.managed, true);
  assert.equal(seen.adoptable, false);
  assert.equal(plan(ctx, desiredOf([skill('a')])).changes.filter(c => c.tool !== 'antigravity' && c.action !== 'none').length, 0, 'deploying twice changes nothing');
  assert.deepEqual((status(ctx) as any).drift, []);
});

test('an existing managed second copy is removed with a backup once the link serves the same content', () => {
  const ctx = node(false);
  apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  assert.deepEqual(codexDir(ctx), ['a']);
  symlinkSync(join(ctx.claudeDir, 'skills'), join(ctx.home, '.agents', 'skills'));
  const p = plan(ctx, desiredOf([skill('a')]));
  const c = item(p, 'codex-skill:a');
  assert.equal(c.action, 'delete');
  assert.match(c.notes.join(' '), /through ~\/\.agents\/skills/);
  const r = apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  assert.deepEqual(codexDir(ctx), []);
  assert.ok(r.backupDir && existsSync(join(r.backupDir, '.codex', 'skills', 'a', 'SKILL.md')));
  assert.deepEqual(Object.keys(readManifest(ctx).tools.codex.skills), []);
});

test('a new version reaches Claude Code in the same deploy that drops the Codex copy', () => {
  const ctx = node(false);
  apply(ctx, desiredOf([skill('a', 'v1')]), { actor: 't' });
  symlinkSync(join(ctx.claudeDir, 'skills'), join(ctx.home, '.agents', 'skills'));
  const p = plan(ctx, desiredOf([skill('a', 'v2')]));
  assert.equal(item(p, 'skill:a').action, 'update');
  assert.equal(item(p, 'codex-skill:a').action, 'delete');
});

test('without the link Codex keeps its own copy', () => {
  const ctx = node(false);
  apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  assert.deepEqual(codexDir(ctx), ['a']);
  assert.equal((buildInventory(ctx, { manifest: readManifest(ctx) }) as any).tools.codex.skills[0].via, undefined);
});

test('a Claude Code copy that is skipped keeps the Codex copy', () => {
  const ctx = node(false);
  apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  symlinkSync(join(ctx.claudeDir, 'skills'), join(ctx.home, '.agents', 'skills'));
  writeFileSync(join(ctx.claudeDir, 'skills', 'a', 'SKILL.md'), 'edited on the node\n'); // drift: the deploy skips it
  const p = plan(ctx, desiredOf([skill('a', 'v2')]));
  assert.equal(item(p, 'skill:a').action, 'skip');
  assert.notEqual(item(p, 'codex-skill:a').action, 'delete');
});

test('a node not enrolled for Claude Code keeps the Codex copy, because nothing is written behind the link', () => {
  const ctx = node(true, ['codex']);
  apply(ctx, desiredOf([skill('a')]), { actor: 't' });
  assert.deepEqual(codexDir(ctx), ['a']);
});

test('a partial deploy of the Codex item never removes the only copy', () => {
  const ctx = node(false);
  apply(ctx, desiredOf([skill('a', 'v1')]), { actor: 't' });
  symlinkSync(join(ctx.claudeDir, 'skills'), join(ctx.home, '.agents', 'skills'));
  // Claude Code still has v1 and its item is outside this deploy
  const p = plan(ctx, desiredOf([skill('a', 'v2')]), { only: ['codex-skill:a'] });
  assert.notEqual(item(p, 'codex-skill:a').action, 'delete');
});

test('a skill excluded from Codex is reported, because the link still shows it', () => {
  const ctx = node(true);
  const p = plan(ctx, desiredOf([skill('a'), f('skills/a/longhall.json', JSON.stringify({ tools: { only: ['claude'] } }))]));
  assert.ok(p.notes.some(n => /a is excluded from Codex/.test(n)));
});
