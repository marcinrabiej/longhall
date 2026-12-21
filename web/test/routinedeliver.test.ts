// 0.29.0 routine delivery in the panel: the editor's checks, the run chip, the approval line, the steps summary.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverIssues, deliverLabel, deliverLine, approvalChanges, stepsSummary, RUN_RESULT_LABEL, RUN_RESULT_CLS } from '../src/routines.ts';
import type { RoutineSession } from '../src/types.ts';

const SID = 'dddddddd-0000-0000-0000-000000000004';

test('editor checks: an empty session is no delivery; post, machine and a clean path are required otherwise', () => {
  assert.deepEqual(deliverIssues({ machine: '', session: '', file: '../x', post: '' }), []);
  assert.deepEqual(deliverIssues({ machine: 'node-2', session: SID, file: 'out/{date}-*/message.txt', post: 'bash post.sh' }), []);
  assert.deepEqual(deliverIssues({ machine: '', session: SID, file: 'a/../b', post: '' }), ['Delivery: needs a post step', 'Delivery: target machine', 'Delivery file: no ".." in the path']);
  assert.deepEqual(deliverIssues({ machine: 'node-2', session: SID, file: 'out/', post: 'p' }), ['Delivery file: a file, not a directory']);
});

test('run chip, definition line, approval line, steps summary, result label', () => {
  const b = { startedAt: '2026-11-04T06:00:00Z', target: `node-2/${SID}`, kind: 'result' };
  assert.deepEqual(deliverLabel({ ...b }), { text: 'sending', cls: 'run' });
  assert.deepEqual(deliverLabel({ ...b, endedAt: b.startedAt, status: 'ok' }), { text: 'delivered', cls: 'good' });
  assert.deepEqual(deliverLabel({ ...b, endedAt: b.startedAt, status: 'queued' }), { text: 'queued', cls: 'good' });
  assert.deepEqual(deliverLabel({ ...b, endedAt: b.startedAt, status: 'none' }), { text: 'nothing to send', cls: 'meh' });
  assert.deepEqual(deliverLabel({ ...b, endedAt: b.startedAt, status: 'failed' }), { text: 'failed', cls: 'bad' });
  assert.equal(deliverLabel(null), null);
  assert.equal(deliverLine({ machine: 'node-2', sessionId: SID, file: null, kind: 'fyi' }), 'node-2/dddddddd · fyi · $LONGHALL_DELIVER_FILE');
  assert.equal(deliverLine({ machine: 'node-2', sessionId: 'release desk', file: 'out/m.txt', kind: 'result' }), 'node-2/release desk · result · out/m.txt');
  const s: RoutineSession = { machine: 'node-1', cwd: '/w/app', model: null, effort: null, permissionMode: 'default', skipPermissions: false, allowedTools: [], disallowedTools: [], prompt: { armory: 'a', path: 'routines/x.md' }, post: 'p', deliver: { machine: 'node-2', sessionId: SID, file: 'out/m.txt', kind: 'result' } };
  const surf = { machine: 'node-1', cwd: '/w/app', pre: null, post: 'p', postAlways: false, allowedTools: [], env: {} };
  assert.deepEqual(approvalChanges(surf, s), [{ key: 'deliver', label: 'Delivery to a session', was: null, now: 'node-2/dddddddd · result · out/m.txt' }]);
  assert.deepEqual(approvalChanges({ ...surf, deliver: s.deliver }, s), []);
  assert.equal(stepsSummary({ pre: '', post: 'p', postAlways: false, timeoutMin: '15', deliverTo: 'release desk' }), 'post · deliver to release desk · 15 min per step');
  assert.equal(stepsSummary({ pre: '', post: '', postAlways: false, timeoutMin: '15', deliverTo: 'x' }), 'none');
  assert.deepEqual([RUN_RESULT_LABEL.deliver_failed, RUN_RESULT_CLS.deliver_failed], ['delivery failed', 'bad']);
});
