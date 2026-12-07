import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coordinatorView, COORDINATOR_AUTO_RESTART } from '../src/coordinatorView.ts';

const jarl = (id: string, extra: any = {}) => ({ sessionId: id, name: 'coordinator', role: 'jarl', managed: true, adopted: false, writable: true, stale: false, state: 'idle', ...extra });
const tree = (sessions: any[]): any => [{ name: 'alpha', status: 'online', stale: false, dirs: [{ path: '/a', name: 'a', sessions }] }];
const sel = (sessionId: string, changedBy: string) => ({ machine: 'alpha', sessionId, name: 'coordinator', revision: 2, changedAt: '2026-11-24T08:00:00Z', changedBy });

test('coordinatorView (0.23.1): "followed" only while the hub-moved selection is the active session', () => {
  const t = tree([jarl('new'), jarl('old', { state: 'ended' })]);
  const auto = coordinatorView(t, sel('new', COORDINATOR_AUTO_RESTART));
  assert.equal(auto.active?.s.sessionId, 'new');
  assert.equal(auto.followed, true);
  assert.equal(auto.unavailable, false);
  // a manual choice clears the hint
  assert.equal(coordinatorView(t, sel('new', 'web:admin')).followed, false);
  // a moved selection whose session is not active: unavailable, no hint
  const gone = coordinatorView(tree([jarl('new', { state: 'ended' })]), sel('new', COORDINATOR_AUTO_RESTART));
  assert.equal(gone.followed, false);
  assert.equal(gone.unavailable, true);
});
