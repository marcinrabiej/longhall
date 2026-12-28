// 0.29.8: the hub's periodic sessions.list and usage.report {raw} with changes only (agent/src/listdelta.mts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { UsageService, applySteps, applyRawDelta } from '../src/usagesvc.mjs';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return; await sleep(20); }
  throw new Error(`${what}: not met in time`);
}
const sess = (id: string, extra: any = {}) => ({ sessionId: id, name: `acme-${id}`, cwd: '/w/app', kind: 'interactive', managed: false, tmux: null, pid: null, state: 'idle', stateSource: 'hook', model: null, effort: null, permissionMode: null, lastActivity: '2026-11-02T10:00:00Z', transcriptPath: null, recipe: null, tool: 'claude', ...extra });

async function hubWith(handler: (p: any) => any) {
  const fa = new FakeAgent('box');
  fa.handlers['sessions.list'] = handler;
  await fa.start();
  const db = new Db(':memory:');
  const hub = new Hub({ machines: [{ name: 'box', type: 'local', socket: fa.sock }], pollMs: 1e9 } as any, db, { reconnectMinMs: 50 });
  hub.start();
  await until(() => hub.get('box').conn.status === 'online' && hub.get('box').sessionsAt !== null, 5000, 'online');
  return { fa, db, hub, done: async () => { hub.stop(); await fa.stop(); fa.cleanup(); db.close(); } };
}

test('sessions delta: the hub asks with its token and rebuilds the full list in the order of ids', async () => {
  const asks: any[] = [];
  let answer: (p: any) => any = () => ({ delta: true, token: 't1', ids: ['claude:a', 'claude:b'], changed: { 'claude:a': sess('a'), 'claude:b': sess('b') } });
  const h = await hubWith(p => { asks.push(p); return answer(p); });
  try {
    const m = h.hub.get('box');
    assert.equal(asks[0].delta, true);
    assert.equal(asks[0].since, undefined);
    assert.deepEqual(m.sessions.map(s => s.sessionId), ['a', 'b']);
    const bBefore = m.sessions[1];
    answer = () => ({ delta: true, token: 't2', ids: ['claude:b', 'claude:a'], changed: { 'claude:a': sess('a', { state: 'busy' }) } });
    await h.hub.refresh('box');
    assert.equal(asks.at(-1).since, 't1');
    assert.deepEqual(m.sessions.map(s => [s.sessionId, s.state]), [['b', 'idle'], ['a', 'busy']]);
    assert.deepEqual(m.sessions[0], bBefore);
    assert.notEqual(m.sessions[0], bBefore, 'an unchanged session is a fresh object, as with a full answer');
    // a hub-side change to a listed object does not leak into the next rebuild
    m.sessions[0].name = 'changed here';
    answer = () => ({ delta: true, token: 't3', ids: ['claude:b'], changed: {} });
    await h.hub.refresh('box');
    assert.equal(asks.at(-1).since, 't2');
    assert.deepEqual(m.sessions.map(s => [s.sessionId, s.name]), [['b', 'acme-b']]);
    assert.equal(h.hub.tree()[0].dirs.flatMap((d: any) => d.sessions).length, 1);
  } finally { await h.done(); }
});

test('sessions delta: an id the hub does not hold asks once more without since', async () => {
  const asks: any[] = [];
  const h = await hubWith(p => {
    asks.push(p);
    // under a token the agent names a session it never sent (the hub cannot rebuild it); without one, all in full
    if (p.since) return { delta: true, token: 'tx', ids: ['claude:a', 'claude:zz'], changed: {} };
    return { delta: true, token: `full${asks.length}`, ids: asks.length === 1 ? ['claude:a'] : ['claude:a', 'claude:zz'], changed: asks.length === 1 ? { 'claude:a': sess('a') } : { 'claude:a': sess('a'), 'claude:zz': sess('zz') } };
  });
  try {
    const m = h.hub.get('box');
    const n = asks.length;
    await h.hub.refresh('box');
    assert.deepEqual(asks.slice(n).map(p => p.since ?? null), [`full${n}`, null]);
    assert.deepEqual(m.sessions.map(s => s.sessionId), ['a', 'zz']);
    assert.equal(m.sessDelta?.token, `full${n + 2}`);
  } finally { await h.done(); }
});

test('sessions delta: an old agent answers the plain array and the hub uses it as before', async () => {
  const asks: any[] = [];
  const h = await hubWith(p => { asks.push(p); return [sess('a'), sess('b')]; });
  try {
    await h.hub.refresh('box');
    assert.ok(asks.every(p => p.since === undefined));
    assert.deepEqual(h.hub.get('box').sessions.map(s => s.sessionId), ['a', 'b']);
    assert.equal(h.hub.get('box').sessDelta, null);
  } finally { await h.done(); }
});

test('sessions delta: a reconnect forgets the token', async () => {
  const asks: any[] = [];
  let k = 0;
  const h = await hubWith(p => { asks.push(p); k++; return { delta: true, token: `t${k}`, ids: ['claude:a'], changed: { 'claude:a': sess('a') } }; });
  try {
    for (const c of h.fa.clients) c.destroy();
    await until(() => h.hub.get('box').conn.status !== 'online', 5000, 'offline');
    const n = asks.length;
    await until(() => asks.length > n, 5000, 'list after reconnect');
    assert.equal(asks[n].since, undefined);
  } finally { await h.done(); }
});

test('raw steps: copies and inline records, out of range = null', () => {
  const prev = [{ t: 'msg', n: 1 }, { t: 'msg', n: 2 }, { t: 'msg', n: 3 }];
  assert.deepEqual(applySteps(prev, [[1, 2], [{ t: 'msg', n: 4 }], [0, 1]]), [{ t: 'msg', n: 2 }, { t: 'msg', n: 3 }, { t: 'msg', n: 4 }, { t: 'msg', n: 1 }]);
  assert.equal(applySteps(prev, [[2, 2]]), null);
  assert.equal(applySteps(prev, [[0, 0]]), null);
  assert.equal(applySteps(prev, 'x'), null);
  assert.equal(applyRawDelta(null, { delta: true, recordSteps: [], rateLimitSteps: [] }), null);
});

/** a hub stand-in with one machine whose usage.report is `fn` */
function fakeHub(fn: (p: any) => any) {
  const calls: any[] = [];
  const conn: any = { status: 'online', lastError: null, call: async (method: string, p: any) => { calls.push({ method, p }); return fn(p); } };
  return { calls, conn, hub: { machines: new Map([['box', { def: { name: 'box' }, conn }]]) } as any };
}
const rec = (n: number) => ({ t: 'msg', sid: 's1', ts: '2026-11-02T10:00:00Z', model: 'claude-haiku-5-5', in: n, out: 1 });

test('raw delta: full first, then steps merged in the agent order; other ranges full; duplicates kept', async () => {
  const base = [rec(1), rec(1), rec(2)];
  let reply: (p: any) => any = () => ({ machine: 'box', days: 14, records: base.map(x => ({ ...x })), rateLimits: [{ ts: 1, pct: 10 }], token: 'r1' });
  const f = fakeHub(p => reply(p));
  const svc: any = new UsageService({ dataDir: collectorDir, timezone: 'UTC' } as any, { kvGet: () => null } as any, f.hub);
  const one = await svc.fetchRaw(14, true);
  assert.deepEqual(f.calls[0].p, { days: 14, raw: true, delta: true });
  assert.deepEqual(one.records, base.map(x => ({ ...x, machine: 'box' })));
  assert.deepEqual(one.rateLimits, [{ ts: 1, pct: 10, machine: 'box' }]);
  // the second: rec(2) gone, one more rec(1), a new rec(3) in front, a new rate limit line
  reply = () => ({ machine: 'box', days: 14, delta: true, token: 'r2', since: 'r1', recordSteps: [[{ ...rec(3) }], [0, 2], [{ ...rec(1) }]], rateLimitSteps: [[0, 1], [{ ts: 2, pct: 11 }]] });
  const two = await svc.fetchRaw(14, true);
  assert.deepEqual(f.calls[1].p, { days: 14, raw: true, delta: true, since: 'r1' });
  assert.deepEqual(two.records, [rec(3), rec(1), rec(1), rec(1)].map(x => ({ ...x, machine: 'box' })));
  assert.deepEqual(two.rateLimits.map((x: any) => x.ts), [1, 2]);
  assert.ok(two.records.every((x: any) => x.machine === 'box'));
  assert.equal(svc.rawCache.get('box').records[0].machine, undefined, 'the cache keeps the records as the agent sent them');
  // another range: the old full call without delta, the cache stays
  reply = () => ({ machine: 'box', days: 90, records: [rec(9)], rateLimits: [] });
  const other = await svc.fetchRaw(90);
  assert.deepEqual(f.calls[2].p, { days: 90, raw: true });
  assert.equal(other.records.length, 1);
  assert.equal(svc.rawCache.get('box').token, 'r2');
});

test('raw delta: steps the hub cannot apply ask again in full; an old agent, an error or offline drop the cache', async () => {
  let reply: (p: any) => any = () => ({ days: 14, records: [rec(1)], rateLimits: [], token: 'r1' });
  const f = fakeHub(p => reply(p));
  const svc: any = new UsageService({ dataDir: collectorDir, timezone: 'UTC' } as any, { kvGet: () => null } as any, f.hub);
  await svc.fetchRaw(14, true);
  reply = p => p.since ? { days: 14, delta: true, token: 'bad', since: p.since, recordSteps: [[5, 1]], rateLimitSteps: [] } : { days: 14, records: [rec(1), rec(2)], rateLimits: [], token: 'r3' };
  const r = await svc.fetchRaw(14, true);
  assert.deepEqual(f.calls.slice(1).map(c => c.p.since ?? null), ['r1', null]);
  assert.equal(r.records.length, 2);
  assert.equal(svc.rawCache.get('box').token, 'r3');
  // a failure drops the cache: the next call has no token
  reply = () => { throw new Error('collector failed'); };
  const e = await svc.fetchRaw(14, true).catch((x: any) => x);
  assert.match(String(e.message), /collector failed/);
  assert.equal(svc.rawCache.has('box'), false);
  reply = () => ({ days: 14, records: [rec(1)], rateLimits: [], token: 'r4' });
  await svc.fetchRaw(14, true);
  assert.equal(f.calls.at(-1).p.since, undefined);
  // offline: dropped too
  f.conn.status = 'offline';
  await svc.fetchRaw(14, true).catch(() => {});
  assert.equal(svc.rawCache.has('box'), false);
  // an old agent: no token in the answer, nothing cached, every call full
  f.conn.status = 'online';
  reply = () => ({ days: 14, records: [rec(1)], rateLimits: [] });
  await svc.fetchRaw(14, true);
  await svc.fetchRaw(14, true);
  assert.equal(svc.rawCache.has('box'), false);
  assert.equal(f.calls.at(-1).p.since, undefined);
});
