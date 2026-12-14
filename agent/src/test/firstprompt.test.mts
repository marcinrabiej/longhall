// 0.26.22: the first prompt of a new session on a loaded machine (routine dysk-mac, 7.12: start_failed while the
// hook events came 30-96 s late)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstPromptStuck } from '../server.mjs';

test('first prompt: stuck only when a dialog is open or the text still waits in the box', () => {
  const box = (draft: string | null, present = true) => ({ dialog: null, input: { present, draft } });
  assert.equal(firstPromptStuck(box(null)), false, 'an empty box: keep waiting for the hook');
  assert.equal(firstPromptStuck(box(null, false)), false, 'no box (Claude works): keep waiting');
  assert.equal(firstPromptStuck(null), false, 'no screen read: keep waiting');
  assert.equal(firstPromptStuck(box('# Disk check of the user')), true, 'the text never left the box');
  assert.equal(firstPromptStuck({ dialog: { kind: 'permission' }, input: { present: false, draft: null } }), true, 'a dialog');
});
