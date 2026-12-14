// 0.26.23: the composer's draft is written 400 ms after the last key, never lost: an empty box at once, flush on blur.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { draftWriter } from '../src/composerDraft.ts';

test('draftWriter: one write after the typing pauses, the last text', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const writes: [string, string][] = [];
    const w = draftWriter((k, t) => writes.push([k, t]), 400);
    w.put('a', 'H'); mock.timers.tick(100);
    w.put('a', 'He'); mock.timers.tick(100);
    w.put('a', 'Hel'); mock.timers.tick(399);
    assert.deepEqual(writes, []);
    mock.timers.tick(1);
    assert.deepEqual(writes, [['a', 'Hel']]);
    mock.timers.tick(5000);
    assert.equal(writes.length, 1, 'nothing more without new text');
  } finally { mock.timers.reset(); }
});

test('draftWriter: an empty box (a send) is written at once and drops the waiting text', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const writes: [string, string][] = [];
    const w = draftWriter((k, t) => writes.push([k, t]), 400);
    w.put('a', 'message'); mock.timers.tick(50);
    w.put('a', '');
    assert.deepEqual(writes, [['a', '']]);
    mock.timers.tick(1000);
    assert.deepEqual(writes, [['a', '']], 'the typed text never lands after the empty one');
  } finally { mock.timers.reset(); }
});

test('draftWriter: flush writes what waits (blur), cancel drops it (the closing composer stores the box itself), another key flushes the first', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const writes: [string, string][] = [];
    const w = draftWriter((k, t) => writes.push([k, t]), 400);
    w.put('a', 'one'); w.flush();
    assert.deepEqual(writes, [['a', 'one']]);
    w.flush();
    assert.equal(writes.length, 1, 'flush without anything waiting writes nothing');
    w.put('a', 'two'); w.cancel(); mock.timers.tick(1000);
    assert.equal(writes.length, 1);
    w.put('a', 'three'); w.put('b', 'other');
    assert.deepEqual(writes.at(-1), ['a', 'three']);
    mock.timers.tick(400);
    assert.deepEqual(writes.at(-1), ['b', 'other']);
  } finally { mock.timers.reset(); }
});
