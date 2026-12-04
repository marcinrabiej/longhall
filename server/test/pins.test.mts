// 0.16.15: a pinned session stays pinned after /clear (the pin moves to the session /clear started).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followPins } from '../src/hub.mjs';

test('the pin of a cleared session moves to its successor, in the same place', () => {
  const pins = ['mac/a', 'mac/old', 'mac/z'];
  const out = followPins(pins, 'mac', [{ sessionId: 'new', cleared: { from: 'old' } }, { sessionId: 'a', cleared: null }]);
  assert.deepEqual(out, ['mac/a', 'mac/new', 'mac/z']);
});

test('nothing to move: the same array (no write, no event)', () => {
  const pins = ['mac/a', 'remote/old'];
  assert.equal(followPins(pins, 'mac', [{ sessionId: 'new', cleared: { from: 'x' } }]), pins);
  // another machine's key with the same session id is not touched
  assert.equal(followPins(pins, 'mac', [{ sessionId: 'new', cleared: { from: 'old' } }]), pins);
});

test('a chain of clears ends on the last session; a successor pinned again by hand is not doubled', () => {
  const sessions = [{ sessionId: 'b', cleared: { from: 'a' } }, { sessionId: 'c', cleared: { from: 'b' } }];
  assert.deepEqual(followPins(['mac/a'], 'mac', sessions), ['mac/c']);
  assert.deepEqual(followPins(['mac/x', 'mac/a', 'mac/c'], 'mac', sessions), ['mac/x', 'mac/c']);
});
