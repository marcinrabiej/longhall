// Machine deltas on the panel WebSocket (0.29.8): delta computation and application over a sequence of changes, the
// directory keys, and the fan-out choice per socket (plain, opted-in at the base revision, opted-in behind).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMachineDelta, dirKeys, machineDelta, nodeOfBase, sameDirs, wireBase, type MachineDelta, type WireBase } from '../../shared/treedelta.mjs';
import { sendMachine, type WireSocket } from '../src/wiresend.mjs';

const sess = (id: string, state = 'idle', extra: any = {}) => ({ sessionId: id, name: `session ${id}`, state, lastActivity: '2026-01-01T10:00:00Z', ...extra });
const dir = (path: string, sessions: any[], extra: any = {}) => ({ path, name: path.split('/').pop(), configured: true, sessions, aliases: [], ...extra });
const node = (dirs: any[], extra: any = {}) => ({ name: 'laptop', status: 'online', since: 1, lastError: null, info: { host: 'laptop.example.com' }, stale: false, dirs, permissions: [], sessionsAt: 5, claudeAuth: null, ...extra });
const wire = (x: any) => JSON.parse(JSON.stringify(x));

/** what a client holds after each frame: the full node for the first, the delta applied for the rest */
function replay(nodes: any[]) {
  let base: WireBase | null = null, held: any = null, rev = 0;
  const out: { held: any; delta: MachineDelta }[] = [];
  for (const n of nodes) {
    const r: { delta: MachineDelta; next: WireBase } = machineDelta(base, n, rev, rev + 1);
    const d: MachineDelta = wire(r.delta);
    held = held ? applyMachineDelta(held, d) : wire(n);
    assert.ok(held, `delta ${d.rev} applies`);
    base = r.next; rev = d.rev;
    out.push({ held, delta: d });
  }
  return out;
}

test('delta: a sequence of changes gives the full node every time; unchanged directories keep their objects', () => {
  const a = dir('/w/app', [sess('a1'), sess('a2')]), b = dir('/w/api', [sess('b1')]), c = dir('/w/site', []);
  const seq = [
    node([a, b]),
    node([a, { ...b, sessions: [sess('b1', 'working')] }]),                      // a session changed
    node([a, { ...b, sessions: [sess('b1', 'working')] }, c], { sessionsAt: 9 }), // a directory added, non-dirs changed
    node([{ ...b, sessions: [sess('b1', 'working')] }, c]),                       // a directory removed
    node([c, { ...b, sessions: [sess('b1', 'working')] }]),                       // order changed
    node([c, { ...b, sessions: [sess('b1', 'working')] }], { status: 'offline', stale: true, permissions: [{ id: 'p1', sessionId: 'b1' }] }),
  ];
  const out = replay(seq);
  out.forEach((o, i) => assert.deepEqual(o.held, wire(seq[i]), `step ${i}`));
  // only what changed travels
  assert.deepEqual(Object.keys(out[1].delta.dirs), ['/w/api']);
  assert.equal(out[1].delta.order, undefined);
  assert.deepEqual(Object.keys(out[2].delta.dirs), ['/w/site']);
  assert.deepEqual(out[2].delta.order, ['/w/app', '/w/api', '/w/site']);
  assert.deepEqual(Object.keys(out[3].delta.dirs), []);
  assert.deepEqual(out[3].delta.order, ['/w/api', '/w/site']);
  assert.deepEqual(Object.keys(out[4].delta.dirs), []);
  assert.deepEqual(out[4].delta.order, ['/w/site', '/w/api']);
  assert.equal(out[5].delta.node.status, 'offline');
  assert.ok(!('dirs' in out[5].delta.node));
  // identity: the unchanged directory is the same object as in the node before
  assert.equal(out[1].held.dirs[0], out[0].held.dirs[0]);
  assert.notEqual(out[1].held.dirs[1], out[0].held.dirs[1]);
  assert.equal(out[4].held.dirs[0], out[3].held.dirs[1]);
  assert.equal(out[4].held.dirs[1], out[3].held.dirs[0]);
});

test('delta: without a base every directory travels with the order', () => {
  const n = node([dir('/w/app', [sess('a1')]), dir('/w/api', [])]);
  const { delta } = machineDelta(null, n, 0, 1);
  assert.equal(delta.base, 0);
  assert.deepEqual(delta.order, ['/w/app', '/w/api']);
  assert.deepEqual(Object.keys(delta.dirs), ['/w/app', '/w/api']);
});

test('directory keys: the path, a repeated path gets its occurrence number; a delta tells the two apart', () => {
  assert.deepEqual(dirKeys([{ path: '/w/app' }, { path: '/w/api' }, { path: '/w/app' }, { path: '/w/app' }]), ['/w/app', '/w/api', '/w/app\0' + 1, '/w/app\0' + 2]);
  const seq = [node([dir('/w/app', [sess('a1')]), dir('/w/app', [sess('a2')])]), node([dir('/w/app', [sess('a1')]), dir('/w/app', [sess('a2', 'working')])])];
  const out = replay(seq);
  assert.deepEqual(out[1].held, wire(seq[1]));
  assert.deepEqual(Object.keys(out[1].delta.dirs), ['/w/app\0' + 1]);
});

test('apply: refused for another machine, a missing directory, a directory outside the order', () => {
  const prev = wire(node([dir('/w/app', [])]));
  const d = (x: Partial<MachineDelta>): MachineDelta => ({ type: 'machine.delta', name: 'laptop', base: 1, rev: 2, node: { name: 'laptop' }, dirs: {}, ...x });
  assert.equal(applyMachineDelta(prev, d({ name: 'box' })), null);
  assert.equal(applyMachineDelta(prev, d({ order: ['/w/app', '/w/api'] })), null);
  assert.equal(applyMachineDelta(prev, d({ dirs: { '/w/api': dir('/w/api', []) } as any })), null);
  assert.ok(applyMachineDelta(prev, d({})));
});

test('base: same directories, the node rebuilt from the base', () => {
  const n = node([dir('/w/app', [sess('a1')])]);
  assert.ok(sameDirs(wireBase(n), wireBase(wire(n))));
  assert.ok(!sameDirs(wireBase(n), wireBase(node([dir('/w/app', [sess('a1', 'working')])]))));
  assert.ok(sameDirs(wireBase(n), wireBase(node(n.dirs, { sessionsAt: 99 })))); // non-dirs travel whole with every delta
  assert.deepEqual(nodeOfBase(wireBase(n)), wire(n));
});

test('fan-out: plain socket gets today\'s frame, opted-in at the base the delta, opted-in behind or new the full node with its revision', () => {
  const mk = (deltas: boolean, rev?: number): WireSocket & { got: any[] } => { const s: any = { deltas, revs: new Map(rev ? [['laptop', rev]] : []), got: [] }; s.send = (t: string) => s.got.push(JSON.parse(t)); return s; };
  const plain = mk(false, 3), atBase = mk(true, 3), behind = mk(true, 2), fresh = mk(true);
  const n = node([dir('/w/app', [sess('a1')])]);
  const { delta } = machineDelta(wireBase(node([dir('/w/app', [])])), n, 3, 4);
  sendMachine([plain, atBase, behind, fresh], n, delta);
  assert.deepEqual(plain.got, [{ type: 'machine', machine: wire(n) }]);
  assert.equal(atBase.got[0].type, 'machine.delta');
  assert.equal(atBase.got[0].rev, 4);
  assert.deepEqual(behind.got, [{ type: 'machine', machine: wire(n), rev: 4 }]);
  assert.deepEqual(fresh.got, [{ type: 'machine', machine: wire(n), rev: 4 }]);
  for (const s of [plain, atBase, behind, fresh]) assert.equal(s.revs.get('laptop'), 4);
  // a delta without a base (first emit of a machine) is never sent as a delta
  const first = machineDelta(null, n, 0, 5).delta;
  const zero = mk(true); zero.revs.set('laptop', 0);
  sendMachine([zero], n, first);
  assert.deepEqual(zero.got, [{ type: 'machine', machine: wire(n), rev: 5 }]);
});
