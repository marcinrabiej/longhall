// Panel fluidity (0.16.14): structural sharing of machine snapshots, following a session to its new id after a /clear.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shareEqual, findSuccessor } from '../src/fluid.ts';

const sess = (o: any) => ({ sessionId: 's1', name: 'a', state: 'idle', pid: 10, tmux: { session: 't', window: 0, pane: '%1' }, ...o });
const machine = (sessions: any[]) => ({ name: 'mac', status: 'online', sessionsAt: Date.now(), dirs: [{ path: '/x', sessions }], permissions: [] }) as any;

test('shareEqual: an equal snapshot keeps the previous objects, a changed session only replaces its own path', () => {
  const prev = machine([sess({}), sess({ sessionId: 's2', pid: 11 })]);
  const same = machine([sess({}), sess({ sessionId: 's2', pid: 11 })]);
  same.sessionsAt = prev.sessionsAt;
  assert.equal(shareEqual(prev, same), prev);
  const changed = machine([sess({}), sess({ sessionId: 's2', pid: 11, state: 'working' })]);
  const r = shareEqual(prev, changed);
  assert.notEqual(r, prev);
  assert.equal(r.dirs[0].sessions[0], prev.dirs[0].sessions[0]);
  assert.notEqual(r.dirs[0].sessions[1], prev.dirs[0].sessions[1]);
  assert.equal(r.dirs[0].sessions[1].state, 'working');
  assert.equal(r.permissions, prev.permissions);
});

test('shareEqual: added and removed keys, arrays of other length, primitives', () => {
  assert.deepEqual(shareEqual({ a: 1 } as any, { a: 1, b: 2 }), { a: 1, b: 2 });
  assert.deepEqual(shareEqual({ a: 1, b: 2 } as any, { a: 1 }), { a: 1 });
  assert.deepEqual(shareEqual([1, 2] as any, [1, 2, 3]), [1, 2, 3]);
  assert.deepEqual(shareEqual([1, 2, 3] as any, [1, 2]), [1, 2]);
  assert.equal(shareEqual(null as any, { a: 1 }).a, 1);
  assert.equal(shareEqual({ a: 1 } as any, null), null);
});

test('findSuccessor: a managed session by cleared.from, an unmanaged one by the same process or pane', () => {
  const tree = [machine([sess({ sessionId: 'new1', cleared: { from: 'old1', at: 'x', pending: true } }), sess({ sessionId: 'other', pid: 99, tmux: { session: 'o', window: 0, pane: '%9' } })])];
  assert.equal(findSuccessor(tree, 'mac', 'old1', null)?.sessionId, 'new1');
  const tree2 = [machine([sess({ sessionId: 'new2', pid: 42, tmux: null }), sess({ sessionId: 'other', pid: 99, tmux: null })])];
  assert.equal(findSuccessor(tree2, 'mac', 'old2', sess({ sessionId: 'old2', pid: 42, tmux: null }) as any)?.sessionId, 'new2');
  const tree3 = [machine([sess({ sessionId: 'new3', pid: 7, tmux: { session: 'lh', window: 0, pane: '%5' } })])];
  assert.equal(findSuccessor(tree3, 'mac', 'old3', sess({ sessionId: 'old3', pid: null, tmux: { session: 'lh', window: 0, pane: '%5' } }) as any)?.sessionId, 'new3');
  assert.equal(findSuccessor(tree3, 'mac', 'old3', null), null, 'no cleared.from and nothing remembered: no guess');
  assert.equal(findSuccessor(tree3, 'other-machine', 'old3', null), null);
  const ended = [machine([sess({ sessionId: 'gone', pid: 42, state: 'ended', tmux: null })])];
  assert.equal(findSuccessor(ended, 'mac', 'old4', sess({ sessionId: 'old4', pid: 42, tmux: null }) as any), null, 'an ended session is not a successor');
});
