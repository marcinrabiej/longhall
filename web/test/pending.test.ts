import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPending, markSent, mayExpire, pendingOf, removePending, setSessionBusy, unmatched } from '../src/pending.ts';

test('pending: a sent message disappears once the transcript has the same user text (whitespace ignored)', () => {
  const at = Date.parse('2026-11-03T15:00:00Z');
  const p = [{ id: 1, key: 'mac/s', text: 'hello\n world', match: 'hello\n world', images: 0, at, status: 'sent' as const }, { id: 2, key: 'mac/s', text: 'second', match: 'second', images: 0, at, status: 'sending' as const }];
  assert.deepEqual(unmatched(p, [{ text: 'hello world', time: '2026-11-03T15:00:02Z' }]).map(x => x.id), [2]);
  // an old identical message (sent long before) does not hide the new one
  assert.deepEqual(unmatched(p, [{ text: 'second', time: '2026-11-03T14:00:00Z' }]).map(x => x.id), [1, 2]);
});

test('pending: a message with an image matches the transcript text without the "[1 image]" note (0.15.2)', () => {
  const at = Date.parse('2026-11-04T13:51:00Z');
  const p = [{ id: 3, key: 'mac/s', text: 'look', match: 'look', images: 1, at, status: 'sent' as const }, { id: 4, key: 'mac/s', text: '', match: '', images: 2, at, status: 'sent' as const }];
  assert.deepEqual(unmatched(p, [{ text: 'look', time: '2026-11-04T13:51:02Z' }]).map(x => x.id), [4]);
  assert.deepEqual(unmatched(p, [{ text: '', time: '2026-11-04T13:51:02Z', uploads: [{}, {}] }]).map(x => x.id), [3]);
});

test('pending: a "!" command disappears once the transcript has it as a command, with or without a space (0.18.28)', () => {
  const at = Date.parse('2026-11-21T13:43:56Z');
  const p = (id: number, line: string) => ({ id, key: 'mac/s', text: line, match: line, images: 0, at, status: 'sent' as const });
  assert.deepEqual(unmatched([p(1, '! ssh box uptime'), p(2, '!ssh box uptime')], [{ text: '! ssh box uptime', time: '2026-11-21T13:43:58Z' }]), []);
  // the same command run long before does not hide the new one
  assert.deepEqual(unmatched([p(3, '! ls')], [{ text: '! ls', time: '2026-11-21T12:00:00Z' }]).map(x => x.id), [3]);
});

test('pending: a message that joined a running turn stays until the transcript has it, however long the step takes (0.18.33)', () => {
  const at = Date.parse('2026-11-21T16:43:30Z');
  const p = [{ id: 9, key: 'mac/s', text: 'gdzie jestesmy', match: 'gdzie jestesmy', images: 0, at, status: 'steered' as const }];
  assert.deepEqual(unmatched(p, []).map(x => x.id), [9]);
  assert.deepEqual(unmatched(p, [{ text: 'gdzie jestesmy', time: '2026-11-21T16:46:13Z' }]), []);
});

test('pending: a message queued during a turn stays while the session works, then gets a grace period (0.19.2)', async () => {
  const key = 'mac/queued';
  setSessionBusy(key, true, 1000);
  assert.equal(mayExpire(key, 500000), false);
  const id = addPending(key, 'first queued');
  markSent(id, 'sent', 5);
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual(pendingOf(key).map(p => p.text), ['first queued']);
  setSessionBusy(key, false, 2000);
  assert.equal(mayExpire(key, 2000 + 59e3), false);
  assert.equal(mayExpire(key, 2000 + 60e3), true);
  removePending(id);
  // a session never seen busy keeps the old one-minute expiry
  assert.equal(mayExpire('mac/never-busy'), true);
});

test('pending: attached images are thumbnails in every state, never a "[n images]" note in the text (30.11.2026)', () => {
  const key = 'mac/claude-images';
  const png = () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
  const id = addPending(key, 'look at this', [png(), png()]);
  const check = () => {
    const [p] = pendingOf(key);
    assert.equal(p.text, 'look at this');
    assert.doesNotMatch(p.text, /image/);
    assert.equal(p.images, 2);
    assert.equal(p.previews?.length, 2);
    assert.ok(p.previews!.every(u => u.startsWith('blob:')));
  };
  check();
  markSent(id, 'sent', 60e3); // queued in Claude Code for the running turn
  check();
  const only = addPending(key, '', [png()]);
  assert.equal(pendingOf(key).find(p => p.id === only)?.text, '');
  removePending(only);
  // Claude Code's transcript has the uploaded path as a line of the text (split off as an upload by items.ts)
  const [p] = pendingOf(key);
  const time = new Date(p.at + 1000).toISOString();
  assert.deepEqual(unmatched([p], [{ text: 'look at this', time, uploads: ['a.png'] }]).map(x => x.id), [id], 'one image of two is not this message');
  assert.deepEqual(unmatched([p], [{ text: 'look at this', time, uploads: ['a.png', 'b.png'] }]), []);
  removePending(id);
  assert.deepEqual(pendingOf(key), []);
});

// 0.26.10: a sent message the idle session already took leaves even when the phone never read its transcript line
test('takenWhileAway: idle session with a newer transcript entry', async () => {
  const { takenWhileAway } = await import('../src/pending.ts');
  const p = { id: 1, key: 'k', text: 'x', match: 'x', images: 0, at: 1_000_000, status: 'sent' as const };
  assert.equal(takenWhileAway(p, true, 1_000_000 + 60_000), true);
  assert.equal(takenWhileAway(p, false, 1_000_000 + 60_000), false);
  assert.equal(takenWhileAway(p, true, 1_000_000 + 1_000), false);
  assert.equal(takenWhileAway(p, true, null), false);
  assert.equal(takenWhileAway({ ...p, status: 'sending' }, true, 1_000_000 + 60_000), false);
});
