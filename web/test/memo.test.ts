// 0.26.23: what keeps the panel shell quiet on hub events - equal props, stable derived maps, the open session's slice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameProps, stableMap, sessionSlice } from '../src/memo.ts';
import { shareEqual } from '../src/fluid.ts';

const sess = (id: string, extra: Record<string, any> = {}) => ({ sessionId: id, name: id, state: 'idle', lastActivity: '2026-12-07T10:00:00Z', ...extra }) as any;
const machine = (sessions: any[][], extra: Record<string, any> = {}) => ({
  name: 'm1', status: 'online', since: 1, lastError: null, info: { features: ['x'] }, stale: false, sessionsAt: 1, permissions: [],
  dirs: sessions.map((s, i) => ({ path: `/p${i}`, name: `p${i}`, configured: true, aliases: [`p${i}`], sessions: s })), ...extra,
}) as any;

test('sameProps: identical values, arrays rebuilt with the same items', () => {
  const s = sess('a'), al = ['x'];
  assert.ok(sameProps({ s, n: 1, al }, { s, n: 1, al: [...al] }));
  assert.ok(!sameProps({ s, n: 1 }, { s, n: 2 }));
  assert.ok(!sameProps({ s }, { s: { ...s } }), 'objects by identity only');
  assert.ok(!sameProps({ al: ['x'] }, { al: ['x', 'y'] }));
  assert.ok(!sameProps({ a: 1 }, { a: 1, b: undefined }), 'a prop that appeared counts');
});

test('stableMap: the previous map while the entries are the same', () => {
  const a = new Map([['k', 1], ['j', 2]]);
  assert.equal(stableMap(a, new Map([['j', 2], ['k', 1]])), a);
  const b = new Map([['k', 1], ['j', 3]]);
  assert.equal(stableMap(a, b), b);
  assert.equal(stableMap(null, b), b);
  const c = new Map<string, number | undefined>([['k', undefined]]);
  const d = new Map<string, number | undefined>([['z', undefined]]);
  assert.equal(stableMap(c, d), d, 'a missing key is not an undefined value');
});

test('sessionSlice: the same object while another session changes, a new one when this session or its requests change', () => {
  const t0 = [machine([[sess('a'), sess('b')], [sess('c')]])];
  const s0 = sessionSlice(t0, 'm1', 'a', null)!;
  assert.equal(s0.session.sessionId, 'a');
  assert.deepEqual(s0.machine.dirs.map(d => d.sessions.map(x => x.sessionId)), [['a']], 'only the session\'s own directory, with only that session');
  assert.deepEqual(s0.machine.dirs[0].aliases, ['p0']);
  // another session's lastActivity (same directory) and a new sessionsAt: the hub snapshot after shareEqual
  const n1 = machine([[sess('a'), sess('b', { lastActivity: '2026-12-07T10:05:00Z' })], [sess('c')]], { sessionsAt: 2, since: 5 });
  const t1 = [shareEqual(t0[0], n1)];
  assert.notEqual(t1[0], t0[0]);
  assert.equal(sessionSlice(t1, 'm1', 'a', s0), s0);
  // the session itself
  const t2 = [shareEqual(t1[0], machine([[sess('a', { state: 'working' }), sess('b', { lastActivity: '2026-12-07T10:05:00Z' })], [sess('c')]]))];
  const s2 = sessionSlice(t2, 'm1', 'a', s0)!;
  assert.notEqual(s2, s0);
  assert.equal(s2.session.state, 'working');
  // a permission request of another session does not count, one of this session does
  const perm = (sid: string) => ({ id: `p-${sid}`, sessionId: sid, toolName: 'Bash' });
  const t3 = [{ ...t2[0], permissions: [perm('b')] }];
  assert.equal(sessionSlice(t3, 'm1', 'a', s2), s2);
  const t4 = [{ ...t2[0], permissions: [perm('b'), perm('a')] }];
  const s4 = sessionSlice(t4, 'm1', 'a', s2)!;
  assert.notEqual(s4, s2);
  assert.deepEqual(s4.machine.permissions.map(p => p.id), ['p-a']);
  // the machine going offline, a context window learned from another session
  assert.notEqual(sessionSlice([{ ...t2[0], status: 'offline' }], 'm1', 'a', s2), s2);
  const win = { ...t2[0], dirs: [t2[0].dirs[0], { ...t2[0].dirs[1], sessions: [sess('c', { model: 'opus', context: { size: 1000000, source: 'statusline' } })] }] };
  const s5 = sessionSlice([win], 'm1', 'a', s2)!;
  assert.notEqual(s5, s2);
  assert.equal(s5.windows.get('opus'), 1000000);
  assert.equal(s5.session, s2.session);
  // not in the tree
  assert.equal(sessionSlice(t2, 'm1', 'zz', s2), null);
  assert.equal(sessionSlice(t2, 'other', 'a', s2), null);
});
