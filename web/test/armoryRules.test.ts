// Armory > Rules (0.17.0): layer scope, reach of an armory, per-tool coverage, sections, wrapping a block.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layerScope, scopeText, pathAppliesTo, armoryReach, compositionOrder, analyzeLayer, coverage, sectionLimit, wrapLines, isBlank, provenance, layerOrder, changedLayers, newLineMarks } from '../src/armoryRules.ts';

const TOOLS = ['claude', 'codex', 'antigravity'];

test('layer scope and plain-language text', () => {
  assert.deepEqual(layerScope('rules/common.md'), { kind: 'common' });
  assert.deepEqual(layerScope('rules/nodes/mac.md'), { kind: 'node', node: 'mac' });
  assert.deepEqual(layerScope('rules/tools/codex.md'), { kind: 'tool', tool: 'codex' });
  assert.deepEqual(layerScope('rules/nodes/mac/codex.md'), { kind: 'nodeTool', node: 'mac', tool: 'codex' });
  assert.equal(layerScope('rules/other.md').kind, 'other');
  assert.deepEqual(scopeText('rules/tools/codex.md', id => id.toUpperCase()), { machines: 'Every machine', tools: 'CODEX only' });
  assert.deepEqual(scopeText('rules/nodes/mac.md'), { machines: 'mac only', tools: 'every tool' });
  assert.ok(pathAppliesTo('rules/nodes/mac/codex.md', 'mac', 'codex'));
  assert.ok(!pathAppliesTo('rules/nodes/mac/codex.md', 'mac', 'claude'));
  assert.ok(!pathAppliesTo('rules/nodes/mac.md', 'claude-remote', 'claude'));
  assert.deepEqual(['rules/nodes/mac/codex.md', 'rules/tools/codex.md', 'rules/common.md', 'rules/nodes/mac.md'].sort((a, b) => layerOrder(a) - layerOrder(b)), ['rules/common.md', 'rules/nodes/mac.md', 'rules/tools/codex.md', 'rules/nodes/mac/codex.md']);
});

test('reach: personal by manifest or mapping, switched off per tool, team global or directories', () => {
  const p = { name: 'me', kind: 'personal' as const, manifest: { nodes: ['mac'] }, nodes: { hub: { tools: { codex: { layers: false } } } } };
  assert.equal(armoryReach(p, 'mac', 'claude'), 'global');
  assert.equal(armoryReach(p, 'hub', 'claude'), 'global');
  assert.equal(armoryReach(p, 'hub', 'codex'), 'off');
  assert.equal(armoryReach(p, 'laptop', 'claude'), 'none');
  const t = { name: 'team', kind: 'team' as const, manifest: { nodes: ['mac'] }, nodes: { mac: { directories: ['~/dev/x/**'] }, hub: { global: true } } };
  assert.equal(armoryReach(t, 'mac', 'claude'), 'dirs');
  assert.equal(armoryReach(t, 'mac', 'codex'), 'none');
  assert.equal(armoryReach(t, 'hub', 'antigravity'), 'global');
  assert.equal(armoryReach(t, 'laptop', 'claude'), 'none');
  assert.deepEqual(compositionOrder([p, t]).map(a => a.name), ['team', 'me']);
});

test('coverage and sections follow the inline blocks', () => {
  const layer = [
    '# Rules', '', 'Shared line.', '',
    '<!-- longhall:only claude -->', '## Fable', '', 'Delegate to Opus.', '<!-- longhall:end -->', '',
    '## Waiting', 'At most 270 s.',
    '<!-- longhall:except antigravity -->', 'Not for Antigravity.', '<!-- longhall:end -->',
  ].join('\n');
  assert.deepEqual(coverage(layer, 'claude', TOOLS), { cov: 'full', seen: 7, total: 7 });
  assert.equal(coverage(layer, 'codex', TOOLS).cov, 'part');
  assert.equal(coverage('<!-- longhall:only claude -->\nOnly Claude.\n<!-- longhall:end -->', 'codex', TOOLS).cov, 'none');
  assert.equal(coverage('<!-- placeholder -->\n', 'codex', TOOLS).cov, 'empty');
  const a = analyzeLayer(layer, TOOLS);
  assert.equal(a.blocks, 2);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(a.sections.map(s => [s.title, s.seen.claude, s.seen.codex, s.seen.antigravity]), [
    ['Rules', 'full', 'full', 'full'], ['Fable', 'full', 'none', 'none'], ['Waiting', 'full', 'full', 'part'],
  ]);
  assert.equal(sectionLimit(a.sections[1].seen, id => ({ claude: 'Claude Code' } as any)[id] || id), 'only Claude Code');
  assert.equal(sectionLimit(a.sections[0].seen), null);
  assert.equal(sectionLimit(a.sections[2].seen), 'partly tool-specific');
});

test('marker errors are reported', () => {
  const a = analyzeLayer('<!-- longhall:only robot -->\ntext\n<!-- longhall:end -->\n<!-- longhall:end -->\ninline <!-- longhall:only claude -->', TOOLS);
  assert.equal(a.errors.length, 3);
  assert.match(a.errors[0], /unknown tool robot/);
  assert.ok(isBlank('  <!-- x -->\n'));
  assert.ok(!isBlank('x'));
});

test('wrapping the selected lines in a block', () => {
  const t = 'one\ntwo\nthree';
  const r = wrapLines(t, 5, 6, 'only', ['claude']);
  assert.equal(r.text, 'one\n<!-- longhall:only claude -->\ntwo\n<!-- longhall:end -->\nthree');
  const r2 = wrapLines(t, 0, t.length, 'except', ['codex', 'antigravity']);
  assert.equal(r2.text, '<!-- longhall:except codex,antigravity -->\none\ntwo\nthree\n<!-- longhall:end -->');
});

test('provenance maps file lines to layers', () => {
  assert.deepEqual(provenance(6, [{ armory: 'a', path: 'x', start: 2, end: 4 }, { armory: 'a', path: 'y', start: 5, end: 6 }]), [null, null, 0, 0, null, 1]);
});

test('changed layers come from the diff and the old header', () => {
  const ranges = [{ armory: 'a', path: 'rules/common.md', start: 2, end: 5 }, { armory: 'a', path: 'rules/tools/claude.md', start: 5, end: 7 }];
  const diff = ['--- old', '+++ new', '@@ -1,6 +1,7 @@', '-<!-- from armory layers (a:rules/common.md, a:rules/nodes/mac.md) -->', '+<!-- from armory layers (a:rules/common.md, a:rules/tools/claude.md) -->', ' ', ' # T', ' x', ' y', '+new claude line', ' z', '-gone'].join('\n');
  const r = changedLayers(diff, ranges, '<!-- from armory layers (a:rules/common.md, a:rules/nodes/mac.md) -->\n');
  assert.deepEqual([...r.changed], [['a:rules/tools/claude.md', 2]]);
  assert.deepEqual(r.removed, ['a:rules/nodes/mac.md']);
  assert.equal(changedLayers('', ranges).changed.size, 0);
});

test('new line marks: added vs moved', () => {
  const diff = ['--- a', '+++ b', '@@ -1,4 +1,4 @@', ' keep', '-moved line', ' keep2', '+brand new', '+moved line', ' end'].join('\n');
  assert.deepEqual([...newLineMarks(diff)], [[2, 'add'], [3, 'moved']]);
});
