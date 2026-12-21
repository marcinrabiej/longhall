// The countdown of the naming prompt after a /clear keeps running when the view goes away (0.29.1). Run: npm test.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_KEEP_MS, countdownKey, expire, resetCountdowns, secondsLeft, startCountdown, stopCountdown } from '../src/nameCountdown.ts';

test('the prompt lasts 9 s, shown as whole seconds left', () => {
  assert.equal(AUTO_KEEP_MS, 9000);
  assert.equal(secondsLeft(10_000, 1_000), 9);
  assert.equal(secondsLeft(10_000, 1_001), 9);
  assert.equal(secondsLeft(10_000, 9_001), 1);
  assert.equal(secondsLeft(10_000, 10_000), 0);
  assert.equal(secondsLeft(10_000, 25_000), 0);
});

test('opening the session again keeps the first deadline, and the keep goes out without the view', () => {
  resetCountdowns();
  mock.timers.enable({ apis: ['setTimeout'], now: 0 });
  try {
    const key = countdownKey('box', 's1', '2026-01-01T10:00:00Z');
    let fired = 0;
    const first = startCountdown(key, () => fired++, 0);
    assert.equal(first.deadline, 9000);
    // the user leaves after 3 s and comes back after 5 s: the same deadline, not a new 9 s
    const again = startCountdown(key, () => fired++, 5000);
    assert.equal(again.deadline, 9000);
    mock.timers.tick(8999);
    assert.equal(fired, 0);
    mock.timers.tick(1);
    assert.equal(fired, 1, 'expired with no view mounted');
    expire(key);
    assert.equal(fired, 1, 'only once');
    // a new /clear is a new countdown
    const next = startCountdown(countdownKey('box', 's1', '2026-01-01T11:00:00Z'), () => fired++, 20_000);
    assert.equal(next.deadline, 29_000);
  } finally { mock.timers.reset(); resetCountdowns(); }
});

test('typing or a click stops the countdown for that clear', () => {
  resetCountdowns();
  mock.timers.enable({ apis: ['setTimeout'], now: 0 });
  try {
    const key = countdownKey('box', 's2', 'x');
    let fired = 0;
    startCountdown(key, () => fired++, 0);
    mock.timers.tick(2000);
    stopCountdown(key);
    mock.timers.tick(20_000);
    expire(key);
    assert.equal(fired, 0);
    assert.equal(startCountdown(key, () => fired++, 30_000).stopped, true, 'still stopped when the view comes back');
  } finally { mock.timers.reset(); resetCountdowns(); }
});
