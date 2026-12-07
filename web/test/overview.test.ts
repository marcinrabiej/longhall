// Home overview (0.13.1): machine summaries, recently active sessions and the plan limits worth a glance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machineSummaries, recentSessions, topLimits, authNote } from '../src/overview.ts';

const sess = (id: string, state: string, at: string | null, extra: Record<string, unknown> = {}) => ({ sessionId: id, name: id, state, lastActivity: at, ...extra }) as any;
const tree = [
  { name: 'hub', status: 'online', info: { platform: 'linux', agentVersion: '0.13.0' }, permissions: [], dirs: [
    { path: '/w/a', name: 'a', sessions: [sess('s1', 'working', '2026-11-03T10:00:00Z'), sess('s2', 'idle', '2026-11-03T11:00:00Z', { dialog: { question: 'q' } }), sess('s3', 'ended', '2026-11-03T12:00:00Z')] },
    { path: '/w/b', name: 'b', sessions: [sess('s4', 'idle', '2026-11-03T09:00:00Z'), sess('s5', 'idle', '2026-11-03T13:00:00Z', { depth: 1 })] },
  ] },
  { name: 'laptop', status: 'offline', info: { platform: 'darwin' }, permissions: [], dirs: [{ path: '/u/c', name: 'c', sessions: [sess('s6', 'working', '2026-11-03T08:00:00Z')] }] },
] as any;

test('machine summaries: live sessions, working and needing you; an offline machine reports no activity', () => {
  const [hub, laptop] = machineSummaries(tree);
  assert.deepEqual(hub, { name: 'hub', status: 'online', platform: 'linux', agentVersion: '0.13.0', live: 4, working: 1, attention: 1, auth: null });
  assert.equal(laptop.live, 1);
  assert.equal(laptop.working, 0, 'state of an offline machine is unknown');
  assert.equal(laptop.agentVersion, null);
});

test('recent sessions: newest first, ended sessions and sub-threads left out, open dialog shown as needing you', () => {
  const r = recentSessions(tree, 10);
  assert.deepEqual(r.map(x => x.session.sessionId), ['s2', 's1', 's4', 's6']);
  assert.equal(r[0].state, 'permission');
  assert.equal(r[3].state, 'unknown', 'offline machine');
  assert.equal(recentSessions(tree, 2).length, 2);
});

test('top limits: only current readings, fullest first', () => {
  const l = (id: string, usedPct: number | null, state = 'ok') => ({ limitId: id, usedPct, state }) as any;
  const p = { provider: 'anthropic', label: 'Anthropic', limits: [l('a', 10), l('b', null), l('c', 80), l('d', 99, 'expired'), l('e', 40)] } as any;
  assert.deepEqual(topLimits(p, 2).map(x => x.limitId), ['c', 'e']);
  assert.deepEqual(topLimits({ ...p, limits: [] }).map(x => x.limitId), []);
});

test('top limits (0.14.0): the most used first; ties go to the fresher reading, then the shorter window', () => {
  const L = (id: string, pct: number | null, kind: string, extra: Record<string, unknown> = {}) => ({ limitId: id, usedPct: pct, state: 'ok', stale: false, window: { kind, minutes: null }, ...extra }) as any;
  const p = { provider: 'google', limits: [L('g:week', 0, 'week'), L('g:5h', 0, '5h'), L('c:week', 12, 'week'), L('c:5h', 40, '5h'), L('x', null, 'week'), L('old', 90, 'week', { state: 'expired' })] } as any;
  assert.deepEqual(topLimits(p, 2).map(l => l.limitId), ['c:5h', 'c:week']);
  const tie = { provider: 'google', limits: [L('a:week', 0, 'week'), L('a:5h', 0, '5h', { stale: true }), L('b:5h', 0, '5h')] } as any;
  assert.deepEqual(topLimits(tie, 2).map(l => l.limitId), ['b:5h', 'a:week']);
});

test('recent sessions carry their directory aliases for the shown name', () => {
  const t = [{ name: 'hub', status: 'online', info: {}, permissions: [], dirs: [{ path: '/d/exampleapp', name: 'exampleapp', aliases: ['exampleapp', 'EA'], sessions: [sess('z', 'idle', '2026-11-03T10:00:00Z')] }, { path: '/d/x', name: 'x', sessions: [sess('y', 'idle', '2026-11-03T09:00:00Z')] }] }] as any;
  assert.deepEqual(recentSessions(t).map(r => r.aliases), [['exampleapp', 'EA'], ['x']]);
});

test('0.17.1 Claude Code login: logged out is red, ending within 7 days amber, the rest quiet', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const v = (x: Record<string, unknown>) => ({ loggedIn: true, expiresAt: null, daysLeft: null, email: null, checkedAt: '2026-12-10T12:00:00Z', error: null, ...x }) as any;
  assert.equal(authNote(null), null);
  assert.equal(authNote(v({ state: 'ok', expiresAt: '2027-01-10T12:00:00Z' }), now), null);
  assert.equal(authNote(v({ state: 'unknown', loggedIn: null })), null, 'an unknown answer is not a warning');
  const out = authNote(v({ state: 'expired', loggedIn: false, error: 'Login reached its time limit' }), now)!;
  assert.equal(out.tone, 'bad');
  assert.equal(out.short, 'Claude logged out');
  assert.match(out.long, /time limit.*Routines on this machine do not start.*\/login/);
  const soon = authNote(v({ state: 'expiring', expiresAt: '2026-12-14T21:18:34Z', daysLeft: 4.4 }), now)!;
  assert.equal(soon.tone, 'warn');
  assert.equal(soon.short, 'login ends in 4 d');
  assert.equal(authNote(v({ state: 'expiring', expiresAt: '2026-12-10T17:00:00Z' }), now)!.short, 'login ends in 5 h');
  const [m] = machineSummaries([{ ...tree[0], claudeAuth: v({ state: 'expired', loggedIn: false }) }] as any);
  assert.equal(m.auth!.tone, 'bad');
});
