// 0.29.8: sessions.list and usage.report {raw} answer with changes only when the hub asks with `delta: true`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-listdelta-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
mkdirSync(join(dir, 'claude', 'projects'), { recursive: true });
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'laptop', directories: [], codex: { enabled: false }, antigravity: { enabled: false } }));
const { Agent } = await import('../server.mjs');
const { SessionsDeltaState, RawDeltaState, sessionKeys, recordKeys, encodeSeq, applySeq } = await import('../listdelta.mjs');

const HUB = { tools: ['claude', 'codex', 'antigravity'] };
const sess = (sessionId: string, extra: any = {}) => ({ sessionId, name: `acme-${sessionId}`, cwd: '/w/app', state: 'idle', lastActivity: '2026-11-02T10:00:00Z', tool: 'claude', ...extra });
const msg = (sid: string, n: number) => ({ t: 'msg', sid, ts: `2026-11-0${1 + (n % 9)}T10:00:00Z`, model: 'claude-haiku-5-5', in: n, out: n * 2 });

test('session keys: tool and id, a repeated key gets an occurrence number', () => {
  assert.deepEqual(sessionKeys([sess('a'), sess('a', { tool: 'codex' }), sess('b'), sess('a')]), ['claude:a', 'codex:a', 'claude:b', 'claude:a#2']);
});

test('sessions delta: first answer full, then only changed and new sessions, ids in list order', () => {
  const st = new SessionsDeltaState();
  const one = st.answer([sess('a'), sess('b')], 'hub');
  assert.equal(one.delta, true);
  assert.deepEqual(one.ids, ['claude:a', 'claude:b']);
  assert.deepEqual(Object.keys(one.changed), ['claude:a', 'claude:b']);
  const two = st.answer([sess('c'), sess('a', { state: 'busy' }), sess('b')], 'hub', one.token);
  assert.deepEqual(two.ids, ['claude:c', 'claude:a', 'claude:b']);
  assert.deepEqual(Object.keys(two.changed).sort(), ['claude:a', 'claude:c']);
  assert.equal(two.changed['claude:a'].state, 'busy');
  assert.notEqual(two.token, one.token);
  // nothing changed: no session objects at all; a removed session just leaves `ids`
  const three = st.answer([sess('c'), sess('a', { state: 'busy' })], 'hub', two.token);
  assert.deepEqual(three.ids, ['claude:c', 'claude:a']);
  assert.deepEqual(three.changed, {});
});

test('sessions delta: unknown token, other params or a missing since = everything in changed', () => {
  const st = new SessionsDeltaState();
  const one = st.answer([sess('a')], 'hub');
  assert.deepEqual(Object.keys(st.answer([sess('a')], 'hub', 'no-such-token').changed), ['claude:a']);
  assert.deepEqual(Object.keys(st.answer([sess('a')], 'all', one.token).changed), ['claude:a']);
  assert.deepEqual(Object.keys(st.answer([sess('a')], 'hub').changed), ['claude:a']);
  // the token is still known: an unchanged list under it sends nothing
  assert.deepEqual(st.answer([sess('a')], 'hub', one.token).changed, {});
});

test('sessions delta: only the last few tokens are kept', () => {
  const st = new SessionsDeltaState();
  const first = st.answer([sess('a')], 'hub');
  for (let i = 0; i < 4; i++) st.answer([sess('a')], 'hub');
  assert.deepEqual(Object.keys(st.answer([sess('a')], 'hub', first.token).changed), ['claude:a']);
});

test('sessions.list rpc: without delta the plain array, with delta the changes against since', async () => {
  const a: any = new Agent();
  a.log = () => {};
  let list = [sess('a'), sess('b')];
  a.listSessions = async () => list.map(s => ({ ...s }));
  const plain = await a.dispatch(null, 'sessions.list', HUB);
  assert.ok(Array.isArray(plain));
  assert.equal(plain.length, 2);
  a.sharedLists.clear();
  const one = await a.dispatch(null, 'sessions.list', { ...HUB, delta: true });
  assert.equal(Object.keys(one.changed).length, 2);
  list = [sess('a', { lastActivity: '2026-11-02T11:00:00Z' }), sess('b')];
  a.sharedLists.clear();
  const two = await a.dispatch(null, 'sessions.list', { ...HUB, delta: true, since: one.token });
  assert.deepEqual(Object.keys(two.changed), ['claude:a']);
  // the all:true list is another scope: the hub-list token does not apply there
  a.sharedLists.clear();
  const all = await a.dispatch(null, 'sessions.list', { ...HUB, all: true, delta: true, since: two.token });
  assert.equal(Object.keys(all.changed).length, 2);
});

test('record keys: identical records are counted, not merged', () => {
  const k = recordKeys([msg('s1', 1), msg('s1', 1), msg('s1', 2)]);
  assert.equal(k[1], `${k[0]}#2`);
  assert.notEqual(k[2].split('#')[0], k[0]);
  assert.equal(k[0].length, 16);
});

test('steps: copies of runs, new records inline, removed records left out, order of the new list', () => {
  const prev = [msg('a', 1), msg('a', 2), msg('b', 1), msg('b', 2)];
  const next = [msg('b', 1), msg('b', 2), msg('b', 3), msg('a', 2)];
  const seq = encodeSeq(recordKeys(prev), recordKeys(next), next);
  assert.deepEqual(seq, [[2, 2], [msg('b', 3)], [1, 1]]);
  assert.deepEqual(applySeq(prev, seq), next);
  assert.equal(applySeq(prev.slice(0, 2), seq), null); // a step past the base
});

test('raw delta: first call full with a token, then steps; duplicates survive as a multiset', () => {
  const st = new RawDeltaState();
  const recs = [msg('a', 1), msg('a', 1), { t: 'session', sid: 'a', cwd: '/w/app' }];
  const rl = [{ ts: 1, five_hour: 10 }, { ts: 2, five_hour: 12 }];
  const one: any = st.answer(14, recs, rl);
  assert.equal(one.delta, undefined);
  assert.deepEqual(one.records, recs);
  assert.deepEqual(one.rateLimits, rl);
  assert.equal(typeof one.token, 'string');
  // one identical record more, the session record falls out of the window, a new record and a new rate limit line
  const recs2 = [msg('a', 1), msg('a', 1), msg('a', 1), msg('b', 5)];
  const rl2 = [...rl, { ts: 3, five_hour: 13 }];
  const two: any = st.answer(14, recs2, rl2, one.token);
  assert.equal(two.delta, true);
  assert.equal(two.since, one.token);
  assert.equal(two.records, undefined);
  assert.deepEqual(applySeq(recs, two.recordSteps), recs2);
  assert.deepEqual(applySeq(rl, two.rateLimitSteps), rl2);
  assert.deepEqual(two.rateLimitSteps, [[0, 2], [{ ts: 3, five_hour: 13 }]]);
  // only the new records travel inline
  assert.deepEqual(two.recordSteps, [[0, 2], [msg('a', 1)], [msg('b', 5)]]);
  // fewer duplicates than before: the multiset still matches
  const recs3 = [msg('a', 1), msg('b', 5)];
  const three: any = st.answer(14, recs3, rl2, two.token);
  assert.deepEqual(applySeq(recs2, three.recordSteps), recs3);
});

test('raw delta: unknown token or other days = a full answer', () => {
  const st = new RawDeltaState();
  const one: any = st.answer(14, [msg('a', 1)], []);
  const unknown: any = st.answer(14, [msg('a', 1)], [], 'no-such-token');
  assert.equal(unknown.delta, undefined);
  assert.deepEqual(unknown.records, [msg('a', 1)]);
  const other: any = st.answer(30, [msg('a', 1)], [], one.token);
  assert.equal(other.delta, undefined);
  assert.equal(other.days, 30);
  assert.deepEqual(other.records, [msg('a', 1)]);
});
