// 0.18.16: messages for the coordinator are collected on the hub and delivered as one turn after
// its turn ends; `kind` result / blocker / question / fyi decides when; fyi waits for its hold window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, SCOPE_PRESETS } from '../src/http.mjs';
import { InboxService } from '../src/inboxsvc.mjs';
import type { ServerConfig } from '../src/config.mjs';

const sess = (sessionId: string, name: string, recipe: any, extra: any = {}) => ({ sessionId, name, cwd: '/home/dev/acme-app', kind: 'interactive', managed: true, recipe: { cwd: '/home/dev/acme-app', name, sessionId, ...recipe }, tmux: { session: `longhall-${name}`, window: 0, pane: '%1' }, pid: 4000 + name.length, state: 'idle', stateSource: 'hook', lastActivity: '2026-11-19T07:00:00Z', ...extra });
const JARL = 'aaaaaaaa-0000-0000-0000-000000000001';
const W1 = 'bbbbbbbb-0000-0000-0000-000000000002';
const W2 = 'cccccccc-0000-0000-0000-000000000003';

test('coordinator inbox: collected, one delivery after the turn, kinds, fyi rides along, overdue typed in, dispatcher too', async () => {
  const fa = new FakeAgent('node-a');
  fa.sessions = [sess(JARL, 'JARL', { role: 'jarl' }), sess(W1, 'Order 62 - api', { orderId: '62' }), sess(W2, 'Order 62 - web', { orderId: '62' })];
  const db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: 'admin-fixture', publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'node-a', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: fa.dir, dataDir: fileURLToPath(new URL('../../../../collector', import.meta.url)), pollMs: 60000 };
  await fa.start();
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen(); cfg.port = (srv.http.address() as any).port;
  hub.start();
  const call = async (token: string, method: string, path: string, body?: any) => {
    const res = await fetch(`http://127.0.0.1:${cfg.port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  const delivered: any[] = [];
  fa.handlers['sessions.send'] = (p: any) => {
    const x = fa.sessions.find(s => s.sessionId === p.sessionId)!;
    if (x.state === 'working' && !p.force) throw Object.assign(new Error('session is working - not injecting mid-turn (use force)'), { code: -32001, data: { state: 'working' } });
    delivered.push(p);
    return { ok: true, sessionId: p.sessionId };
  };
  const jarl: any = fa.sessions[0];
  const gets = () => fa.calls.filter(c => c.method === 'sessions.get' && c.params.sessionId === JARL).length;
  const toJarl = (token: string, text: string, kind?: string) => call(token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'JARL', text, ...(kind ? { kind } : {}) });
  const pastDue = () => db.db.prepare(`update session_inbox set not_before = '2000-01-01T00:00:00.000Z' where kind = 'result' and status = 'queued'`).run();
  try {
    for (let n = 0; hub.get('node-a').conn.status !== 'online' && n < 100; n++) await new Promise(r => setTimeout(r, 20));
    await hub.refresh('node-a');
    srv.inbox.stop(); // sweeps by hand
    const w1 = srv.worker.mint('node-a'); srv.worker.bind(w1.name, 'node-a', W1);
    const w2 = srv.worker.mint('node-a'); srv.worker.bind(w2.name, 'node-a', W2);

    // Jarl is working: nothing is typed into its turn, whatever the kind
    jarl.state = 'working';
    const r1 = await toJarl(w1.token, 'API done, tests green');
    assert.equal(r1.status, 200, JSON.stringify(r1.body));
    assert.deepEqual([r1.body.queued, r1.body.collected, r1.body.kind], [true, true, 'result']);
    assert.equal((await toJarl(w2.token, 'Web build is slow today', 'fyi')).body.kind, 'fyi');
    assert.equal((await toJarl(w2.token, 'Which port for staging?', 'question')).body.kind, 'question');
    assert.equal((await toJarl(w1.token, 'x', 'urgent')).status, 400);
    // the same report again: not queued twice
    const again = await toJarl(w1.token, 'API done, tests green');
    assert.deepEqual([again.body.duplicate, again.body.inboxId], [true, r1.body.inboxId]);
    await srv.inbox.sweep();
    assert.equal(delivered.length, 0);

    // the turn ends: ONE message with all three, the question first, the fyi last
    jarl.state = 'idle';
    await srv.inbox.sweep();
    assert.equal(delivered.length, 1);
    const one = delivered[0];
    assert.equal(one.force, false);
    assert.match(one.text, /^\[Longhall: 3 messages from other sessions, collected by the hub and delivered together - handle them in this one turn; 1 marked fyi need no action\]/);
    const order = ['Which port for staging?', 'API done, tests green', 'Web build is slow today'].map(t => one.text.indexOf(t));
    assert.ok(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), one.text);
    assert.match(one.text, /--- 1\/3 \(question\) ---\n\[Longhall message from session "Order 62 - web" \(node-a\/cccccccc-0000-0000-0000-000000000003, order #62\); type: question;/);
    assert.ok(db.inboxList('node-a', JARL).every(r => r.status === 'delivered' && r.batch === 'coordinator'));
    await srv.inbox.sweep();
    assert.equal(delivered.length, 1, 'once');
    const late = await toJarl(w1.token, 'API done, tests green');
    assert.equal(late.body.duplicate, true);
    assert.match(late.body.reason, /already delivered/);

    // idle Jarl, a result: waits for the window (no look at the session either), then goes alone and unwrapped
    await toJarl(w1.token, 'Second report');
    const g0 = gets();
    await srv.inbox.sweep();
    assert.equal(delivered.length, 1);
    assert.equal(gets(), g0, 'held messages cost no agent call');
    pastDue();
    await srv.inbox.sweep();
    assert.equal(delivered.length, 2);
    assert.match(delivered[1].text, /type: result;[^\n]*\nSecond report$/);

    // an fyi waits for its hold window; a blocker takes it along at once
    await toJarl(w2.token, 'FYI only', 'fyi');
    await srv.inbox.sweep(); await srv.inbox.sweep();
    assert.equal(delivered.length, 2);
    await toJarl(w1.token, 'Cannot reach the database', 'blocker');
    await srv.inbox.sweep();
    assert.equal(delivered.length, 3);
    assert.match(delivered[2].text, /^\[Longhall: 2 messages/);
    assert.ok(delivered[2].text.indexOf('Cannot reach the database') < delivered[2].text.indexOf('FYI only'));

    // a turn that does not end: a due batch older than forceAfterMs is typed into it (a stuck state loses nothing)
    jarl.state = 'working';
    await toJarl(w1.token, 'Need a decision', 'question');
    await srv.inbox.sweep();
    assert.equal(delivered.length, 3);
    srv.inbox.forceAfterMs = 0;
    await srv.inbox.sweep();
    assert.equal(delivered.length, 4);
    assert.equal(delivered[3].force, true);
    srv.inbox.forceAfterMs = 15 * 60e3;

    // the dispatcher (MCP sessions send) to the coordinator without force: collected too; with force: straight in
    const dispatcher = db.createServiceToken('dispatcher', SCOPE_PRESETS.dispatcher);
    const d1 = await call(dispatcher, 'POST', `/api/machines/node-a/sessions/${JARL}/send`, { text: 'from an older session', kind: 'question' });
    assert.equal(d1.status, 200, JSON.stringify(d1.body));
    assert.deepEqual([d1.body.collected, d1.body.kind], [true, 'question']);
    const d2 = await call(dispatcher, 'POST', `/api/machines/node-a/sessions/${JARL}/send`, { text: 'steer now', force: true });
    assert.equal(d2.body.collected, undefined);
    assert.equal(delivered.at(-1).text, 'steer now');
    // a held collected message does not make plain sends wait behind it
    jarl.state = 'idle';
    db.db.prepare(`update session_inbox set not_before = '2999-01-01T00:00:00.000Z' where status = 'queued'`).run();
    const d3 = await call(cfg.token, 'POST', `/api/machines/node-a/sessions/${JARL}/send`, { text: 'admin direct' });
    assert.equal(d3.body.queued, undefined, JSON.stringify(d3.body));
    assert.equal(delivered.at(-1).text, 'admin direct');

    // a peer fyi is held too; an actionable message takes it along once
    fa.sessions[2].state = 'idle';
    const peerBefore = delivered.length;
    const peer = await call(w1.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: W2, text: 'rebase complete', kind: 'fyi' });
    assert.equal(peer.body.collected, true);
    await srv.inbox.sweep(); assert.equal(delivered.length, peerBefore);
    await call(w1.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: W2, text: 'Please verify the rebase', kind: 'question' });
    await srv.inbox.sweep();
    assert.equal(delivered.length, peerBefore + 1);
    assert.match(delivered.at(-1).text, /Please verify the rebase[\s\S]*rebase complete/);

    await call(w1.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: W2, text: 'background detail', kind: 'fyi' });
    const formReply = 'Answer to Codex question "call_test"\n\nAnswer: Done';
    await call(cfg.token, 'POST', `/api/machines/node-a/sessions/${W2}/send`, { text: formReply, queue: true, force: true });
    await srv.inbox.sweep();
    assert.equal(delivered.at(-1).text, formReply, 'a human reply keeps its form marker at the start');

    // 0.23.26: an fyi alone reaches an idle session once its hold window has passed, never a running Claude turn,
    // and one for a session that has ended is marked failed instead of waiting forever
    const holdOver = () => db.db.prepare(`update session_inbox set not_before = '2000-01-01T00:00:00.000Z' where kind = 'fyi' and status = 'queued'`).run();
    fa.sessions[2].state = 'working'; await hub.refresh('node-a');
    holdOver(); srv.inbox.forceAfterMs = 0;
    const n0 = delivered.length;
    await srv.inbox.sweep();
    assert.equal(delivered.length, n0, 'an fyi is not typed into a running Claude turn, even after forceAfterMs');
    srv.inbox.forceAfterMs = 15 * 60e3;
    fa.sessions[2].state = 'idle'; await hub.refresh('node-a');
    await srv.inbox.sweep();
    assert.equal(delivered.length, n0 + 1);
    assert.equal(delivered.at(-1).sessionId, W2);
    assert.match(delivered.at(-1).text, /background detail/);
    const toEnded = db.inboxAdd({ machine: 'node-a', sessionId: W1, text: 'for a closed session', force: false, submit: true, confirm: false, actor: 'service:x', service: true, reason: 'x', kind: 'fyi', batch: 'passive-fyi', notBefore: '2000-01-01T00:00:00.000Z' });
    fa.sessions[1].state = 'ended'; await hub.refresh('node-a');
    await srv.inbox.sweep();
    assert.equal(db.inboxList('node-a', W1).find(r => r.id === toEnded)?.status, 'failed');
    fa.sessions[1].state = 'idle'; await hub.refresh('node-a');

    // an old held fyi does not make a fresh report overdue: Jarl is working, the result waits for the turn
    jarl.state = 'working';
    db.db.prepare(`update session_inbox set status = 'cancelled' where status = 'queued'`).run();
    const oldFyi = db.inboxAdd({ machine: 'node-a', sessionId: JARL, text: 'old fyi', force: false, submit: true, confirm: false, actor: 'service:x', service: true, reason: 'x', kind: 'fyi', batch: 'coordinator', notBefore: '2999-01-01T00:00:00.000Z' });
    db.db.prepare(`update session_inbox set created_at = '2000-01-01T00:00:00.000Z' where id = ?`).run(oldFyi);
    await toJarl(w1.token, 'Fresh result', 'question');
    const before = delivered.length;
    await srv.inbox.sweep();
    assert.equal(delivered.length, before, 'not forced into the turn');

    // Jarl is replaced (restart, /clear): the collected reports follow the new coordinator, nothing is lost
    jarl.state = 'ended'; jarl.pid = null;
    const NEW = 'eeeeeeee-0000-0000-0000-000000000005';
    fa.sessions.push(sess(NEW, 'JARL', { role: 'jarl' }));
    await hub.refresh('node-a');
    await srv.inbox.sweep(); // moved
    for (let i = 0; i < 50 && delivered.at(-1)?.sessionId !== NEW; i++) {
      await srv.inbox.sweep();
      await new Promise(r => setTimeout(r, 20));
    } // includes an event-driven sweep already in flight
    const last = delivered.at(-1);
    assert.equal(last.sessionId, NEW);
    assert.match(last.text, /Fresh result/);
    assert.match(last.text, /old fyi/);

    // the merged text keeps under the size cap: the rest goes in the next delivery
    assert.equal(InboxService.batchText([{ text: 'only', kind: 'result' }]), 'only');
  } finally { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); }
});
