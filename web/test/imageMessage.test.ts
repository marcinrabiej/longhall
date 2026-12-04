import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageMessage } from '../src/imageMessage.ts';
test('Antigravity images are explicit file references, not bare paths transformed by its TUI', () => {
  assert.equal(imageMessage('', ['/synthetic/a.png'], true), 'Attached image: "/synthetic/a.png" (open with the image viewer).');
  assert.equal(imageMessage('Inspect', ['/synthetic/a.png'], false), 'Inspect\n\n/synthetic/a.png');
  assert.equal(imageMessage('Keep draft', [], true), 'Keep draft');
});
