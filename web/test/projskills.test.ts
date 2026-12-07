// Project skills per tool (0.18.2): the state of each cell (Claude / Codex / Antigravity per machine) and the plan that
// fills the gaps. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellState, fillPlan, gapCount, referenceHash, type PProject } from '../src/projskills.ts';

const sk = (hash: string, extra: any = {}) => ({ hash, description: null, files: 1, git: 'clean', ...extra });
const M = ['mac', 'remote', 'old'];

function project(): PProject {
  return {
    id: 'p', name: 'app', url: '', skills: ['a', 'b', 'c'],
    cells: {
      // mac: a (Claude + linked for Codex/Antigravity), b only for Claude, c only for Codex/Antigravity (own copy)
      mac: { state: 'ok', path: '~/dev/app', skills: { a: sk('A1'), b: sk('B1') }, agents: { a: sk('A1', { link: 'claude' }), c: sk('C1') }, agy: [] },
      // remote: a differs, nothing else; Antigravity reads .claude/skills through skills.json
      remote: { state: 'ok', path: '~/dev/app', skills: { a: sk('A2') }, agents: {}, agy: [{ path: '.claude/skills', skills: { a: 'A2' } }] },
      // old agent: Claude only
      old: { state: 'ok', path: '~/dev/app', skills: { a: sk('A1'), b: sk('B1') } },
    },
  };
}

test('cell states: same, linked, via skills.json, differs, missing, own version, na on an old agent', () => {
  const p = project();
  const k = (s: string, m: string, t: any) => cellState(p, s, m, t, M).k;
  assert.equal(referenceHash(p, 'a', M), 'A1');
  assert.equal(k('a', 'mac', 'claude'), 'same');
  assert.equal(k('a', 'mac', 'codex'), 'linked');
  assert.equal(k('a', 'mac', 'antigravity'), 'linked');
  assert.equal(k('a', 'remote', 'claude'), 'differs');
  assert.equal(k('a', 'remote', 'codex'), 'missing');
  assert.equal(k('a', 'remote', 'antigravity'), 'via');
  assert.equal(k('a', 'old', 'codex'), 'na');
  assert.equal(k('b', 'mac', 'codex'), 'missing');
  assert.equal(k('c', 'mac', 'claude'), 'missing');
  assert.equal(k('c', 'mac', 'codex'), 'same');
  // a Codex copy that differs from Claude's on that machine but is the same everywhere: its own version
  p.cells.mac.agents!.b = sk('B-codex');
  assert.equal(k('b', 'mac', 'codex'), 'own');
});

test('fill plan: Claude copies from the common version, then one link for Codex and Antigravity; differing copies stay', () => {
  const p = project();
  assert.deepEqual(fillPlan(p, 'a', M), [{ kind: 'link', skill: 'a', node: 'remote' }]);
  assert.deepEqual(fillPlan(p, 'b', M), [
    { kind: 'link', skill: 'b', node: 'mac' },
    { kind: 'copy', skill: 'b', from: 'mac', fromDir: 'claude', node: 'remote', dir: 'claude' },
    { kind: 'link', skill: 'b', node: 'remote' },
  ]);
  // only a Codex copy anywhere: Claude gets a copy of it, .agents/skills on the other machine gets a link
  assert.deepEqual(fillPlan(p, 'c', M), [
    { kind: 'copy', skill: 'c', from: 'mac', fromDir: 'agents', node: 'mac', dir: 'claude' },
    { kind: 'copy', skill: 'c', from: 'mac', fromDir: 'agents', node: 'remote', dir: 'claude' },
    { kind: 'link', skill: 'c', node: 'remote' },
    { kind: 'copy', skill: 'c', from: 'mac', fromDir: 'agents', node: 'old', dir: 'claude' },
  ]);
  // remote's whole .agents/skills is a link to .claude/skills: the Claude copy is all it needs
  p.cells.remote.agentsFolder = 'claude';
  assert.deepEqual(fillPlan(p, 'b', M).filter(s => s.node === 'remote'), [{ kind: 'copy', skill: 'b', from: 'mac', fromDir: 'claude', node: 'remote', dir: 'claude' }]);
  p.cells.remote.agentsFolder = null;
  assert.equal(gapCount(p, 'a', M), 1);
  assert.equal(gapCount(p, 'b', M), 5);
});
