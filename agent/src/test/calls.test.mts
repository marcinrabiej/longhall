import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CallLog, CALL_KEEP_MS, watchLoop } from '../calls.mjs';

test('0.16.12: CallLog - running, done with a result or an error, too big, forgotten after 15 minutes', () => {
  let now = 1_000_000;
  const l = new CallLog(() => now);
  l.start('a', 'sessions.send');
  assert.deepEqual(l.results(['a', 'zz']), { a: { state: 'running', method: 'sessions.send' } });
  l.done('a', { result: { ok: true } });
  l.start('b', 'sessions.kill');
  l.done('b', { error: { code: -32001, message: 'no' } });
  l.start('c', 'armory.apply');
  l.done('c', { result: { blob: 'x'.repeat(300 << 10) } });
  const r = l.results(['a', 'b', 'c']);
  assert.deepEqual(r.a, { state: 'done', method: 'sessions.send', result: { ok: true } });
  assert.deepEqual(r.b.error, { code: -32001, message: 'no' });
  assert.match(r.c.result.note, /too big/);
  now += CALL_KEEP_MS + 1;
  assert.deepEqual(l.results(['a', 'b', 'c']), {});
});

test('0.16.12: watchLoop reports a blocked event loop', async () => {
  const seen: number[] = [];
  const stop = watchLoop(ms => seen.push(ms), 150, 20);
  await new Promise(r => setTimeout(r, 60));
  const t = Date.now(); while (Date.now() - t < 300) { /* block */ }
  await new Promise(r => setTimeout(r, 80));
  stop();
  assert.ok(seen.some(ms => ms >= 150), `reported: ${seen.join(',')}`);
});
