// Remembered tree collapse state (0.7.0): one localStorage key, resilience to storage errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTree, writeTree, isCollapsed, toggled, TREE_KEY } from '../src/treeState.ts';

function mem(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; }, m };
}

test('save and read back after reload: machine, directory, "Ended", "show all"', () => {
  const s = mem();
  let st = readTree(s);
  assert.equal(isCollapsed(st, 'm:laptop', false), false);
  st = toggled(st, 'm:laptop', false);
  st = toggled(st, 'laptop:/Users/dev/acme-app:ended', true); // collapsed by default -> expanded
  st = toggled(st, 'laptop:/Users/dev/empty', true);
  assert.equal(writeTree(s, st), true);
  const again = readTree(s); // "page reload"
  assert.equal(isCollapsed(again, 'm:laptop', false), true);
  assert.equal(isCollapsed(again, 'laptop:/Users/dev/acme-app:ended', true), false);
  assert.equal(isCollapsed(again, 'laptop:/Users/dev/empty', true), false);
  assert.equal(isCollapsed(again, 'm:hub', false), false, 'node without a saved value = default');
  assert.deepEqual(JSON.parse(s.m.get(TREE_KEY)!), { 'm:laptop': true, 'laptop:/Users/dev/acme-app:ended': false, 'laptop:/Users/dev/empty': false });
});

test('store throws or holds broken JSON: defaults, no exception', () => {
  const bad = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceeded'); } };
  assert.deepEqual(readTree(bad), {});
  assert.equal(writeTree(bad, { a: true }), false);
  assert.deepEqual(readTree(mem({ [TREE_KEY]: '{broken' })), {});
  assert.deepEqual(readTree(null), {});
});
