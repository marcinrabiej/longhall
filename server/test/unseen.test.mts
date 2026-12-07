// 0.23.32: the "finished, not seen yet" marks of the sidebar dots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackUnseen } from '../src/unseen.mjs';
const none = { busy: [], unseen: [] };
const one = (state: string, x: object = {}) => [{ sessionId: 'a', state, ...x }];

test('working then idle or waiting = finished and unseen; it stays until seen, and new work takes it away', () => {
  const w = trackUnseen(none, one('working'));
  assert.deepEqual(w, { busy: ['a'], unseen: [] });
  for (const st of ['idle', 'waiting']) assert.deepEqual(trackUnseen(w, one(st)), { busy: [], unseen: ['a'] });
  const u = trackUnseen(w, one('idle'));
  assert.equal(trackUnseen(u, one('idle')), u, 'nothing changes: the same object');
  assert.deepEqual(trackUnseen(u, one('working')), { busy: ['a'], unseen: [] });
  assert.equal(trackUnseen(none, one('idle')), none, 'a session that never worked has no mark');
});
test('a permission prompt and an agent restart (unknown) do not finish a turn; background agents are work', () => {
  const w = trackUnseen(none, one('working'));
  assert.equal(trackUnseen(w, one('permission')), w);
  assert.equal(trackUnseen(w, one('unknown')), w);
  assert.equal(trackUnseen(w, one('idle', { background: [{ kind: 'agent' }] })), w);
});
test('ended, vanished and subagent sessions have no mark', () => {
  const u = { busy: [], unseen: ['a'] };
  assert.deepEqual(trackUnseen(u, one('ended')), none);
  assert.deepEqual(trackUnseen(u, []), none);
  assert.equal(trackUnseen(none, one('working', { parentId: 'p' })), none);
});
