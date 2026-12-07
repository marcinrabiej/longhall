import { test } from 'node:test';
import assert from 'node:assert/strict';
import { behind, newestAt } from '../src/follow.ts';

test('0.23.37: the newest entry time ignores entries without one and their order', () => {
  assert.equal(newestAt([]), 0);
  assert.equal(newestAt([{ timestamp: null }, { timestamp: '2026-11-30T21:20:50.045Z' }, { timestamp: 'x' }, { timestamp: '2026-11-30T21:20:50.022Z' }]), Date.parse('2026-11-30T21:20:50.045Z'));
});

test('0.23.37: a conversation is behind only when the session wrote something newer than what is shown', () => {
  const shown = Date.parse('2026-11-30T21:13:20.000Z');
  assert.equal(behind('2026-11-30T21:13:20.000Z', shown), false);
  assert.equal(behind('2026-11-30T21:13:19.000Z', shown), false);
  assert.equal(behind('2026-11-30T21:13:21.000Z', shown), true);
  assert.equal(behind(null, shown), false);
  assert.equal(behind('2026-11-30T21:13:21.000Z', 0), false, 'nothing loaded yet');
});
