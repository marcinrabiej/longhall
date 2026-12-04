// 0.24.3: the account profile of a session reaches the panel's tree (badge, limits of that account).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionNode } from '../src/tree.mjs';

const base = { sessionId: 's1', tool: 'claude', state: 'idle', pid: 1, tmux: { session: 'x', window: 0, pane: '%1' }, managed: true };

test('sessionNode: a profile session carries its profile; the default profile and none carry nothing', () => {
  assert.equal(sessionNode({ ...base, profile: 'second' }, 0).profile, 'second');
  assert.equal(sessionNode({ ...base, profile: 'default' }, 0).profile, undefined);
  assert.equal(sessionNode({ ...base }, 0).profile, undefined);
  assert.equal(sessionNode({ ...base, profile: 42 }, 0).profile, undefined);
});
