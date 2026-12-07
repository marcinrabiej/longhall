// Where the panel goes after the open session is closed (0.18.29). Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterCloseHref } from '../src/router.ts';

test('after closing a session: the active Jarl, or the board', () => {
  const jarl = { machine: 'mac', sessionId: 'j1' };
  assert.equal(afterCloseHref(jarl, 'mac', 's1'), '#/s/mac/j1');
  assert.equal(afterCloseHref(jarl, 'hub', 'j1'), '#/s/mac/j1', 'same id on another machine is another session');
  assert.equal(afterCloseHref(jarl, 'mac', 'j1'), '#/board', 'Jarl itself was closed');
  assert.equal(afterCloseHref(null, 'mac', 's1'), '#/board');
});
