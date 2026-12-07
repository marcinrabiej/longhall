// Synthetic session footer: invented task label, duration and token count.
// 0.15.3: the tree passes queued live changes, context usage and background agents through to the panel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDirs, pendingSetOf } from '../src/tree.mjs';

const sess = (extra: any) => ({ sessionId: 'c-1', tool: 'claude', name: 'x', cwd: '/home/dev/app', state: 'working', pid: 42, tmux: { session: 'longhall-x', window: 0, pane: '%1' }, managed: true, ...extra });

test('pendingSet, context and background reach the tree node', () => {
  const dirs = buildDirs([{ path: '/home/dev/app', name: 'app' }], [sess({
    pendingSet: { changes: { effort: 'high', bogus: 1 }, at: '2026-11-04T10:00:00Z', waiting: 'session is working', tries: 0, failed: null },
    context: { used: 182000, size: 1000000, pct: 18.2, source: 'statusline', at: '2026-11-04T10:00:00Z' },
    background: [{ kind: 'agent', name: 'general-purpose', label: 'Reviewing fixture output', elapsed: '2m 10s', elapsedSec: 130, tokens: '1.0k tokens' }],
  })], []);
  const n = dirs[0].sessions[0];
  assert.deepEqual(n.pendingSet, { changes: { effort: 'high' }, at: '2026-11-04T10:00:00Z', waiting: 'session is working', failed: null });
  assert.deepEqual(n.context, { used: 182000, size: 1000000, pct: 18.2, source: 'statusline', at: '2026-11-04T10:00:00Z' });
  assert.equal(n.background![0].label, 'Reviewing fixture output');
});

test('stale machine or ended session: no pending set, no background; nothing queued = null', () => {
  const stale = buildDirs([], [sess({ pendingSet: { changes: { effort: 'high' }, at: 'x' }, background: [{ kind: 'agent', name: 'a', label: 'b' }] })], [], true)[0].sessions[0];
  assert.equal(stale.pendingSet, null);
  assert.equal(stale.background, undefined);
  const ended = buildDirs([], [sess({ state: 'ended', pid: null, background: [{ kind: 'agent', name: 'a', label: 'b' }] })], [])[0].sessions[0];
  assert.equal(ended.background, undefined);
  assert.equal(pendingSetOf({ changes: {}, at: 'x', failed: null }), null);
  assert.deepEqual(pendingSetOf({ changes: {}, at: 'x', failed: { changes: { model: 'claude-x' }, reason: 'not in the menu', needsRestart: true, at: 'y' } })!.failed, { changes: { model: 'claude-x' }, reason: 'not in the menu', needsRestart: true, at: 'y' });
});
