// 0.25.5: a decision form folded by hand stays folded when the conversation is scrolled to the bottom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldOnScroll } from '../src/dockFold.ts';

test('dock fold: folds after scrolling up, opens at the bottom only when it was not folded by hand', () => {
  assert.deepEqual(foldOnScroll({ up: 0, byHand: false, pinned: false }, -30, false), { up: 30 });
  assert.deepEqual(foldOnScroll({ up: 30, byHand: false, pinned: false }, -20, false), { up: 50, collapse: true });
  assert.deepEqual(foldOnScroll({ up: 30, byHand: false, pinned: true }, -20, false), { up: 50 });
  // folded by scrolling: back at the bottom it opens again
  assert.deepEqual(foldOnScroll({ up: 50, byHand: false, pinned: false }, 40, true), { up: 0, collapse: false });
  // folded by hand: scrolling down to the bottom keeps it folded
  assert.deepEqual(foldOnScroll({ up: 0, byHand: true, pinned: false }, 40, true), { up: 0 });
  assert.deepEqual(foldOnScroll({ up: 0, byHand: true, pinned: false }, 40, false), { up: 0 });
});
