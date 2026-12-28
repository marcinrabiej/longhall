// 0.29.8: machine deltas on the WebSocket, client side - applied deltas give the tree the full frames would have given,
// unchanged directories and sessions keep their objects, a delta for another revision asks for one resync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { machineDelta, type MachineDelta, type WireBase } from '../../shared/treedelta.mts';
import { machineWire, wireDelta, wireFull, wireHello, wireRemoved, wireRevs } from '../src/machineWire.ts';
import { sharedPoll } from '../src/sharedPoll.ts';

const sess = (id: string, state = 'idle') => ({ sessionId: id, name: `session ${id}`, state, lastActivity: '2026-01-01T10:00:00Z' });
const dir = (path: string, sessions: any[]) => ({ path, name: path.split('/').pop(), configured: true, sessions, aliases: [] });
const node = (name: string, dirs: any[], extra: any = {}) => ({ name, status: 'online', since: 1, lastError: null, info: {}, stale: false, dirs, permissions: [], sessionsAt: 5, claudeAuth: null, ...extra });
const wire = (x: any) => JSON.parse(JSON.stringify(x));

/** A hub side for one machine: the delta of each next node against the previous one, as JSON on the wire. */
function hub(first: any, rev0 = 10) {
  let base: WireBase | null = machineDelta(null, first, 0, rev0).next, rev = rev0;
  return { rev: () => rev, next(n: any): MachineDelta { const r: { delta: MachineDelta; next: WireBase } = machineDelta(base, n, rev, rev + 1); base = r.next; rev = r.delta.rev; return wire(r.delta); } };
}

test('deltas over a sequence of changes give the tree of the full frames; unchanged objects are kept', () => {
  const a = dir('/w/app', [sess('a1'), sess('a2')]), b = dir('/w/api', [sess('b1')]), c = dir('/w/site', []);
  const other = node('box', [dir('/w/x', [])]);
  const seq = [
    node('laptop', [a, b]),
    node('laptop', [a, { ...b, sessions: [sess('b1', 'working')] }]),
    node('laptop', [a, { ...b, sessions: [sess('b1', 'working')] }, c], { sessionsAt: 7 }),
    node('laptop', [{ ...b, sessions: [sess('b1', 'working')] }, c]),
    node('laptop', [c, { ...b, sessions: [sess('b1', 'working')] }]),
  ];
  const w = machineWire(), h = hub(seq[0]);
  let tree: any[] = wire([seq[0], other]);
  wireHello(w, tree);
  wireRevs(w, { laptop: h.rev() });
  for (let i = 1; i < seq.length; i++) {
    const prev = tree;
    const r = wireDelta(w, tree, h.next(seq[i]));
    assert.ok(r && 'tree' in r, `step ${i} applies`);
    tree = r.tree;
    assert.deepEqual(tree, wire([seq[i], other]), `step ${i}`);
    assert.equal(tree[1], prev[1], 'the other machine keeps its object');
    if (i === 1) {
      assert.equal(tree[0].dirs[0], prev[0].dirs[0], 'unchanged directory');
      assert.equal(tree[0].dirs[1].sessions.length, 1);
      assert.notEqual(tree[0].dirs[1], prev[0].dirs[1]);
      assert.equal(tree[0].permissions, prev[0].permissions, 'non-dirs parts equal by value keep their objects too');
    }
    if (i === 4) { assert.equal(tree[0].dirs[0], prev[0].dirs[1]); assert.equal(tree[0].dirs[1], prev[0].dirs[0]); }
  }
  // a delta with nothing new keeps the same tree array
  assert.equal((wireDelta(w, tree, h.next(seq[4])) as any).tree, tree);
});

test('a delta for another revision is refused: one resync, later deltas wait for the full node', () => {
  const n0 = node('laptop', [dir('/w/app', [sess('a1')])]);
  const w = machineWire(), h = hub(n0);
  const tree: any[] = wire([n0]);
  wireHello(w, tree);
  wireRevs(w, { laptop: h.rev() });
  h.next(node('laptop', [dir('/w/app', [sess('a1', 'working')])])); // a frame the client never got
  const n2 = node('laptop', [dir('/w/app', [sess('a1', 'idle')]), dir('/w/api', [])]);
  assert.deepEqual(wireDelta(w, tree, h.next(n2)), { resync: 'laptop' });
  assert.equal(wireDelta(w, tree, h.next(n2)), null, 'no second resync while one is on its way');
  // the full node of the current revision, then deltas apply again
  const after = wireFull(w, tree, wire(n2), h.rev());
  assert.deepEqual(after, wire([n2]));
  const n3 = node('laptop', [dir('/w/api', [])]);
  const r = wireDelta(w, after, h.next(n3));
  assert.ok(r && 'tree' in r);
  assert.deepEqual(r.tree, wire([n3]));
});

test('no revision (hello without the deltas reply, a full frame without rev, a removed machine): a resync', () => {
  const n0 = node('laptop', [dir('/w/app', [])]);
  const w = machineWire(), h = hub(n0);
  wireHello(w, wire([n0]));
  assert.deepEqual(wireDelta(w, wire([n0]), h.next(node('laptop', []))), { resync: 'laptop' });
  const w2 = machineWire();
  wireHello(w2, []);
  const t = wireFull(w2, [], wire(n0)); // an old hub: full frames without rev
  assert.deepEqual(wireDelta(w2, t, h.next(node('laptop', [dir('/w/b', [])]))), { resync: 'laptop' });
  const w3 = machineWire();
  wireHello(w3, wire([n0]));
  wireRevs(w3, { laptop: 1, box: 2 }); // a revision for a machine not in the hello is ignored
  assert.deepEqual([...w3.revs.keys()], ['laptop']);
  wireRemoved(w3, 'laptop');
  assert.equal(w3.bases.size, 0);
});

test('a session.state patch on the shown tree does not leak into the base: the next delta gives the full node', () => {
  const b = dir('/w/api', [sess('b1')]);
  const n0 = node('laptop', [dir('/w/app', [sess('a1')]), b]);
  const w = machineWire(), h = hub(n0);
  let tree: any[] = wire([n0]);
  wireHello(w, tree);
  wireRevs(w, { laptop: h.rev() });
  // quick badge update as store.ts does it (a new object for the session, the base untouched)
  tree = tree.map(m => ({ ...m, dirs: m.dirs.map((d: any) => ({ ...d, sessions: d.sessions.map((s: any) => s.sessionId === 'a1' ? { ...s, state: 'working' } : s) })) }));
  const n1 = node('laptop', [dir('/w/app', [sess('a1')]), { ...b, sessions: [sess('b1', 'working')] }]);
  const r = wireDelta(w, tree, h.next(n1));
  assert.ok(r && 'tree' in r);
  assert.deepEqual(r.tree, wire([n1]));
});

test('shared poll: two subscribers, one fetch on start, one per interval, one per burst of events, stopped with the last one', async () => {
  let loads = 0, now = 0;
  const intervals: { fn: () => void; ms: number }[] = [], timeouts: { fn: () => void; at: number }[] = [];
  const timers: any = {
    setInterval: (fn: () => void, ms: number) => { const x = { fn, ms }; intervals.push(x); return x; },
    clearInterval: (x: any) => { const i = intervals.indexOf(x); if (i >= 0) intervals.splice(i, 1); },
    setTimeout: (fn: () => void, ms: number) => { const x = { fn, at: now + ms }; timeouts.push(x); return x; },
    clearTimeout: (x: any) => { const i = timeouts.indexOf(x); if (i >= 0) timeouts.splice(i, 1); },
  };
  let poke: (() => void) | null = null;
  const p = sharedPoll<number>({ initial: 0, load: async () => ++loads, intervalMs: 120e3, debounceMs: 1500, timers, events: pk => { poke = pk; return () => { poke = null; }; } });
  const flush = () => new Promise(r => setImmediate(r));
  const seenA: number[] = [], seenB: number[] = [];
  const offA = p.subscribe(v => seenA.push(v));
  const offB = p.subscribe(v => seenB.push(v));
  await flush();
  assert.equal(loads, 1);
  assert.equal(intervals.length, 1);
  assert.deepEqual(seenA, [0, 1]);
  assert.deepEqual(seenB, [0, 1]);
  intervals[0].fn(); await flush();
  assert.equal(loads, 2);
  // a burst of notify events: one fetch after the last of them
  poke!(); now += 500; poke!(); now += 500; poke!();
  assert.equal(timeouts.length, 1);
  timeouts.shift()!.fn(); await flush();
  assert.equal(loads, 3);
  assert.deepEqual(seenB, [0, 1, 2, 3]);
  offA(); offB();
  assert.equal(intervals.length, 0);
  assert.equal(poke, null);
  // a later subscriber gets the last value at once and starts a fetch
  const seenC: number[] = [];
  const offC = p.subscribe(v => seenC.push(v));
  await flush();
  assert.deepEqual(seenC, [3, 4]);
  offC();
});
