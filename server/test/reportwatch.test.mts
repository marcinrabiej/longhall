// 0.18.17: an order session that ends its turn without a report to the coordinator - the hub tells
// Jarl once (collected, after its turn), instead of Jarl polling histories.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';

const sess = (sessionId: string, name: string, recipe: any, extra: any = {}) => ({ sessionId, name, cwd: '/home/dev/acme-app', kind: 'interactive', managed: true, recipe: { cwd: '/home/dev/acme-app', name, sessionId, ...recipe }, tmux: { session: `longhall-${name}`, window: 0, pane: '%1' }, pid: 4000 + name.length, state: 'idle', stateSource: 'hook', lastActivity: '2026-11-19T07:00:00Z', ...extra });
const JARL = 'aaaaaaaa-0000-0000-0000-000000000001';
const W1 = 'bbbbbbbb-0000-0000-0000-000000000002';
const W2 = 'cccccccc-0000-0000-0000-000000000003';
const U = 'dddddddd-0000-0000-0000-000000000004';
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

test('report watch: a turn ended without a report tells the coordinator once; a team send or an order result counts as a report', async () => {
  const fa = new FakeAgent('node-a');
  fa.sessions = [sess(JARL, 'JARL', { role: 'jarl' }), sess(W1, 'Order 62 - api', { orderId: '62' }), sess(W2, 'Order 63 - web', { orderId: '63' }), sess(U, 'Own work', {})];
  const db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: 'admin-fixture', publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'node-a', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: fa.dir, dataDir: fileURLToPath(new URL('../../../../collector', import.meta.url)), pollMs: 60000 };
  await fa.start();
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen(); cfg.port = (srv.http.address() as any).port;
  hub.start();
  const w = srv.reportWatch;
  w.graceMs = 20;
  w.start();
  const turn = async (sid: string, during?: () => Promise<void> | void) => {
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: sid, state: 'working' });
    await during?.();
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: sid, state: 'idle' });
    await wait(60);
  };
  const age = () => db.db.prepare(`update session_inbox set status = 'delivered', delivered_at = '2026-11-01T00:00:00Z' where status = 'queued'`).run();
  const notices = () => db.inboxList('node-a', JARL).filter(r => r.actor === 'longhall:watchdog');
  try {
    for (let n = 0; hub.get('node-a').conn.status !== 'online' && n < 100; n++) await wait(20);
    await hub.refresh('node-a');

    // an order session ends its turn silently: one collected notice for Jarl
    await turn(W1);
    assert.equal(notices().length, 1);
    const n1 = notices()[0];
    assert.deepEqual([n1.kind, n1.batch, n1.status], ['result', 'coordinator', 'queued']);
    assert.match(n1.text, /session "Order 62 - api" \(node-a\/bbbbbbbb-0000-0000-0000-000000000002, order #62\) ended its turn without a report to the coordinator/);
    // once per session: the next silent turn says nothing
    await turn(W1);
    assert.equal(notices().length, 1);
    // waiting for the user (a question) is not the end of the work; a session without an order is not watched
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'working' });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'permission' });
    await wait(60);
    await turn(U);
    assert.equal(notices().length, 1);

    // a team send to the coordinator during the turn is a report - and it re-arms the watch for that session
    const tok = srv.worker.mint('node-a'); srv.worker.bind(tok.name, 'node-a', W1);
    const send = () => fetch(`http://127.0.0.1:${cfg.port}/api/worker/send`, { method: 'POST', headers: { authorization: `Bearer ${tok.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'node-a', sessionId: 'JARL', text: 'API done' }) }).then(r => r.json());
    await turn(W1, async () => { assert.equal((await send()).collected, true); });
    assert.equal(notices().length, 1);
    age(); // the first notice was delivered long ago (an identical waiting or fresh one is not repeated)
    await turn(W1);
    assert.equal(notices().length, 2, 're-armed after the report');

    // an order result written during the turn (or in the grace period) is a report too
    await turn(W2, () => { hub.emit('event', { type: 'order', order: { id: 63, resultAt: new Date().toISOString() } }); });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'working' });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'idle' });
    hub.emit('event', { type: 'order', order: { id: 63, resultAt: new Date(Date.now() + 1).toISOString() } });
    await wait(60);
    // ...but an old result (an unrelated update of the order) is not
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'working' });
    await wait(5);
    hub.emit('event', { type: 'order', order: { id: 63, resultAt: '2026-11-01T00:00:00Z' } });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: W2, state: 'idle' });
    await wait(60);
    assert.equal(notices().length, 3);
    assert.match(notices()[2].text, /order #63/);
    // 0.18.18: Claude Code shows "waiting" (idle prompt) a minute after the turn - still the end of the work
    const w3 = fa.sessions.find(x => x.sessionId === W2)!;
    (w3 as any).state = 'waiting';
    age();
    srv.reportWatch.reported('node-a', W2); // it reported since its last notice
    await hub.refresh('node-a');
    await turn(W2);
    assert.equal(notices().length, 4, 'waiting (idle prompt) counts as at rest');
    // ...but not with a dialog open, and not for Codex (there waiting = a question in a running turn)
    (w3 as any).dialog = { kind: 'question' };
    srv.reportWatch.reported('node-a', W2);
    await hub.refresh('node-a');
    await turn(W2);
    assert.equal(notices().length, 4);
    delete (w3 as any).dialog; (w3 as any).tool = 'codex';
    srv.reportWatch.reported('node-a', W2);
    await hub.refresh('node-a');
    await turn(W2);
    assert.equal(notices().length, 4);
    (w3 as any).state = 'idle';
    await hub.refresh('node-a');
    await turn(W2); await turn(W2);
    assert.equal(notices().length, 4, 'Codex partial turns never demand interim reports');
    delete (w3 as any).tool;
    // a session that starts a new turn within the grace period is not reported for the previous one
    w.graceMs = 200;
    const fresh = sess('eeeeeeee-0000-0000-0000-000000000005', 'Order 64', { orderId: '64' });
    fa.sessions.push(fresh); await hub.refresh('node-a');
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: fresh.sessionId, state: 'working' });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: fresh.sessionId, state: 'idle' });
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: fresh.sessionId, state: 'working' });
    await wait(260);
    assert.equal(notices().length, 4);
  } finally { w.stop(); hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); }
});
