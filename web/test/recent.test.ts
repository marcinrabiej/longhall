import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recentSessions, isQuiet, orderRecent, recentCountOf, RECENT_DEFAULT, RECENT_MIN, RECENT_LIMIT } from '../src/recent.ts';

const now = Date.parse('2026-11-03T14:00:00Z');
const ago = (h: number) => new Date(now - h * 3600e3).toISOString();
const s = (id: string, h: number, extra: any = {}) => ({ sessionId: id, name: id, state: 'idle', lastActivity: ago(h), pending: 0, ...extra });
const tree: any = [
  { name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: [s('fresh', 1), s('old', 30), s('ended', 0.1, { state: 'ended' }), s('working-old', 50, { state: 'working' })] }] },
  { name: 'hub', status: 'online', dirs: [{ path: '/b', name: 'b', sessions: [s('hub-fresh', 2), s('dialog-old', 40, { dialog: { id: 'x' } })] }] },
  { name: 'off', status: 'offline', dirs: [{ path: '/c', name: 'c', sessions: [s('offline', 0.5)] }] },
];

test('recent (0.16.27): the 10 live sessions active most recently, no time window; needing you first; no ended or offline', () => {
  assert.deepEqual(recentSessions(tree, () => true, now).map(r => r.s.sessionId), ['dialog-old', 'working-old', 'fresh', 'hub-fresh', 'old']);
  assert.deepEqual(recentSessions(tree, x => x.sessionId !== 'fresh', now, 3).map(r => r.s.sessionId), ['dialog-old', 'working-old', 'hub-fresh']);
  const many: any = [{ name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: Array.from({ length: 14 }, (_, i) => s(`s${i}`, i * 20)) }] }];
  assert.deepEqual(recentSessions(many, () => true, now).map(r => r.s.sessionId), Array.from({ length: 10 }, (_, i) => `s${i}`), 'ten, also days old');
});

test('quiet: idle and older than a day; working, dialogs and ended are never quiet', () => {
  assert.equal(isQuiet(s('old', 30) as any, now), true);
  assert.equal(isQuiet(s('fresh', 1) as any, now), false);
  assert.equal(isQuiet(s('w', 50, { state: 'working' }) as any, now), false);
  assert.equal(isQuiet(s('d', 50, { dialog: { id: 'x' } }) as any, now), false);
  assert.equal(isQuiet(s('e', 50, { state: 'ended' }) as any, now), false);
});

const mkR = (id: string, agoS: number, state = 'idle') => ({ s: { sessionId: id, state, lastActivity: new Date(now - agoS * 1000).toISOString() } as any });
const keyR = (x: { s: any }) => x.s.sessionId;
test('orderRecent: sessions active now on top, the rest by activity', () => {
  const r = orderRecent([mkR('a', 600), mkR('b', 10), mkR('c', 300), mkR('d', 3000, 'working')], keyR, [], now);
  assert.deepEqual(r.items.map(keyR), ['b', 'd', 'c', 'a']);
});
test('orderRecent: the hot group is sticky, newcomers go on top', () => {
  const r = orderRecent([mkR('a', 5), mkR('b', 3, 'working'), mkR('c', 2)], keyR, ['a', 'b'], now);
  assert.deepEqual(r.items.map(keyR), ['c', 'a', 'b']);
  assert.deepEqual(r.hot, ['c', 'a', 'b']);
});

test('0.15.2: a Codex thread from days ago (listed for 7 days) is quiet - it folds under "Older", not into Recent', () => {
  const cx = s('codex-old', 50, { tool: 'codex', managed: false, writable: false });
  assert.equal(isQuiet(cx as any, now), true);
  const t: any = [{ name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: [cx] }] }];
  assert.deepEqual(recentSessions(t, () => true, now), []);
});

test('0.18.5: the row count is the user\'s setting - 3 to 30, 10 by default and for anything else', () => {
  assert.deepEqual([RECENT_DEFAULT, RECENT_MIN, RECENT_LIMIT], [10, 3, 30]);
  for (const v of [3, 10, 17, 30]) assert.equal(recentCountOf(v), v);
  for (const v of [undefined, null, 2, 31, 7.5, '12', NaN]) assert.equal(recentCountOf(v), 10, `${String(v)} → default`);
  const many: any = [{ name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: Array.from({ length: 40 }, (_, i) => s(`s${i}`, i * 5)) }] }];
  const ids = (n: number) => recentSessions(many, () => true, now, recentCountOf(n)).map(r => r.s.sessionId);
  assert.deepEqual(ids(3), ['s0', 's1', 's2'], 'the minimum');
  assert.equal(ids(25).length, 25);
  assert.deepEqual(ids(30), Array.from({ length: 30 }, (_, i) => `s${i}`), 'the maximum, newest first');
  assert.equal(ids(99).length, 10, 'out of range → 10');
});

test('0.18.5: with a small setting the sessions needing you still come first', () => {
  const t: any = [{ name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: [s('new1', 0.1), s('new2', 0.2), s('new3', 0.3), s('perm', 60, { state: 'permission' })] }] }];
  assert.deepEqual(recentSessions(t, () => true, now, 3).map(r => r.s.sessionId), ['perm', 'new1', 'new2']);
});

test('0.18.12: closed sessions - out of Pinned (the pin order kept) and out of Recent', async () => {
  const { pinnedSessions, isClosed } = await import('../src/recent.ts');
  const t: any = [{ name: 'mac', status: 'online', dirs: [{ path: '/a', name: 'a', sessions: [
    s('live', 1, { pid: 1, tmux: { pane: '%1' } }),
    s('codex-closed', 1, { tool: 'codex', state: 'ended', pid: null, tmux: null }),
    s('codex-live', 1, { tool: 'codex', pid: null, tmux: null }),
    s('gone', 0.5, { pid: null, tmux: null }),
    s('ended', 0.2, { state: 'ended' }),
  ] }] }];
  assert.equal(isClosed(t[0].dirs[0].sessions[3]), true, 'a Claude Code session without a process and a pane');
  assert.equal(isClosed(t[0].dirs[0].sessions[2]), false, 'a Codex thread has no pid of its own');
  assert.equal(isClosed(s('unknown', 1) as any), false, 'no pid/tmux fields at all: not counted as closed');
  const pins = ['mac/codex-closed', 'mac/gone', 'mac/codex-live', 'mac/ended', 'mac/live', 'mac/missing'];
  assert.deepEqual(pinnedSessions(t, pins).map(r => r.s.sessionId), ['codex-live', 'live']);
  assert.deepEqual(pinnedSessions(t, pins, 'mac/live').map(r => r.s.sessionId), ['codex-live'], 'the selected Jarl stays out');
  assert.deepEqual(recentSessions(t, () => true, now).map(r => r.s.sessionId).sort(), ['codex-live', 'live']);
});
