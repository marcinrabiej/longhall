// Session inbox (0.16.3): a message for a session with an open dialog is queued on the hub and delivered once the
// dialog is closed - in order, once, never into the dialog; the sender gets `queued` instead of DIALOG_OPEN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, SCOPE_PRESETS } from '../src/http.mjs';
import { InboxService } from '../src/inboxsvc.mjs';
import type { ServerConfig } from '../src/config.mjs';

const wait = async (cond: () => boolean, ms = 5000) => { const t0 = Date.now(); while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 20)); } };

test('inbox: queued while a dialog is open, delivered in order once after it closes; panel opt-in; cancel; uncertain never resent', async () => {
  const fa = new FakeAgent('node-a');
  await fa.start();
  const db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: 'admin-fixture', publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'node-a', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: fa.dir, dataDir: fileURLToPath(new URL('../../../../collector', import.meta.url)), pollMs: 60000 };
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen(); cfg.port = (srv.http.address() as any).port;
  hub.start();
  const base = `http://127.0.0.1:${cfg.port}`;
  const call = async (token: string, path: string, body?: any) => {
    const res = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  try {
    for (let n = 0; hub.get('node-a').conn.status !== 'online' && n < 100; n++) await new Promise(r => setTimeout(r, 20));
    const target: any = fa.sessions[0];
    const sid = target.sessionId;
    const delivered: string[] = [];
    let mode: 'ok' | 'timeout' = 'ok';
    fa.handlers['sessions.send'] = (p: any) => {
      if (target.dialog) throw Object.assign(new Error('The session terminal has an open question'), { code: -32011 });
      if (target.state === 'working' && !p.force) throw Object.assign(new Error('session is working'), { code: -32001 });
      if (mode === 'timeout') { delivered.push(p.text); throw Object.assign(new Error('timeout'), { code: -32008 }); }
      delivered.push(p.text);
      return { ok: true, sessionId: p.sessionId };
    };
    const dispatcher = db.createServiceToken('dispatcher', SCOPE_PRESETS.dispatcher);
    const path = `/api/machines/node-a/sessions/${sid}/send`;
    // no dialog: sent right away, nothing queued
    const direct = await call(dispatcher, path, { text: 'first, direct' });
    assert.equal(direct.status, 200);
    assert.equal(direct.body.queued, undefined);
    assert.deepEqual(delivered, ['first, direct']);
    // a dialog opens: two reports are queued (FIFO), the sender gets queued + position
    target.dialog = { kind: 'question', question: 'Where to host?' }; target.state = 'permission';
    const q1 = await call(dispatcher, path, { text: 'report one' });
    assert.equal(q1.status, 200, JSON.stringify(q1.body));
    assert.deepEqual([q1.body.queued, q1.body.position, q1.body.reason], [true, 1, 'the session has an open dialog']);
    assert.equal(q1.body.dialog.question, 'Where to host?');
    const q2 = await call(dispatcher, path, { text: 'report two', force: true });
    assert.deepEqual([q2.body.queued, q2.body.position], [true, 2]);
    // the panel without queue: true still gets the dialog error (it shows the card itself)
    const panel = await call(cfg.token, `${path}?x=1`, { text: 'panel message' });
    assert.equal(panel.status, 200, 'admin token counts as a token caller');
    const web = await srv.inbox.send({ kind: 'web', id: 'user' }, { actor: 'web:user', service: false }, 'node-a', sid, { text: 'from the panel' }, async () => { throw Object.assign(new Error('x'), { status: 409, code: 'DIALOG_OPEN' }); }).catch(e => e);
    assert.equal(web.code, 'DIALOG_OPEN');
    assert.equal(InboxService.wantsQueue({ kind: 'web', id: 'u' }, { queue: true }), true);
    assert.equal(InboxService.wantsQueue({ kind: 'service', id: 'd' }, { queue: false }), false);
    // nothing reaches the dialog while it is open
    await srv.inbox.sweep();
    assert.deepEqual(delivered, ['first, direct']);
    const listed = await call(dispatcher, `/api/machines/node-a/sessions/${sid}/inbox`);
    assert.deepEqual(listed.body.messages.filter((m: any) => m.status === 'queued').map((m: any) => m.text), ['report one', 'report two', 'panel message']);
    // cancel: user only (admin), only a queued one
    const panelId = listed.body.messages.find((m: any) => m.text === 'panel message').id;
    assert.equal((await call(dispatcher, `/api/inbox/${panelId}/cancel`, {})).status, 403);
    assert.equal((await call(cfg.token, `/api/inbox/${panelId}/cancel`, {})).body.message.status, 'cancelled');
    // the dialog closes, the session continues the turn: the forced message goes only after the unforced one, which
    // waits for idle - order is kept, so nothing goes yet
    delete target.dialog; target.state = 'working';
    await srv.inbox.sweep();
    assert.deepEqual(delivered, ['first, direct']);
    // idle: delivered one per sweep, in order, once
    target.state = 'idle';
    await srv.inbox.sweep(); await srv.inbox.sweep(); await srv.inbox.sweep();
    assert.deepEqual(delivered, ['first, direct', 'report one', 'report two']);
    await srv.inbox.sweep();
    assert.equal(delivered.length, 3, 'no duplicate');
    const after = (await call(dispatcher, `/api/machines/node-a/sessions/${sid}/inbox`)).body.messages;
    assert.deepEqual(after.map((m: any) => m.status), ['delivered', 'delivered', 'cancelled']);
    // a new message while nothing waits: direct again
    assert.equal((await call(dispatcher, path, { text: 'direct again' })).body.queued, undefined);
    // the automatic sweep runs after the dialog closes (event driven, no manual sweep)
    target.dialog = { kind: 'permission' }; target.state = 'permission';
    assert.equal((await call(dispatcher, path, { text: 'auto' })).body.queued, true);
    delete target.dialog; target.state = 'idle';
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: sid, state: 'idle' });
    await wait(() => delivered.includes('auto'));
    // an unknown outcome (timeout) is marked uncertain and never resent
    target.dialog = { kind: 'question' }; target.state = 'permission';
    const q3 = await call(dispatcher, path, { text: 'maybe' });
    assert.equal(q3.body.queued, true);
    delete target.dialog; target.state = 'idle'; mode = 'timeout';
    await srv.inbox.sweep(); await srv.inbox.sweep();
    assert.equal(delivered.filter(x => x === 'maybe').length, 1);
    assert.equal(db.inboxGet(q3.body.inboxId).status, 'uncertain');
    mode = 'ok';
    // a hub restart in the middle of a delivery: uncertain, not resent
    const id = db.inboxAdd({ machine: 'node-a', sessionId: sid, text: 'mid', force: false, submit: true, confirm: false, actor: 'service:dispatcher', service: true, reason: 'x' });
    db.inboxSet(id, { status: 'delivering' });
    assert.equal(db.inboxRecover(), 1);
    assert.equal(db.inboxGet(id).status, 'uncertain');
    // the user's own session: a service token can not queue to it either
    const own = fa.sessions[1];
    (own as any).dialog = { kind: 'question' };
    assert.equal((await call(dispatcher, `/api/machines/node-a/sessions/${own.sessionId}/send`, { text: 'x' })).status, 403);
    assert.ok(db.auditList(200).some(x => x.method === 'sessions.send.queued'));
    // Codex's normal follow-ups steer; dialogs still hold them in FIFO order.
    target.tool = 'codex'; target.state = 'working';
    const cx = await call(dispatcher, path, { text: 'codex follow-up' });
    assert.equal(cx.status, 200); assert.equal(cx.body.queued, undefined);
    assert.equal(delivered.at(-1), 'codex follow-up');
    target.dialog = { kind: 'question' }; target.state = 'permission';
    const cq = await call(dispatcher, path, { text: 'codex after decision' });
    await call(cfg.token, path, { text: 'codex panel follow-up', force: true, queue: true });
    assert.equal(cq.body.queued, true);
    delete target.dialog; target.state = 'working';
    await srv.inbox.sweep(); await srv.inbox.sweep();
    assert.deepEqual(delivered.slice(-2), ['codex after decision', 'codex panel follow-up']);
    // A due coordinator report is delivered into Codex's running turn.
    srv.inbox.collect({ actor: 'worker', service: true }, 'node-a', sid, 'codex coordinator question', 'question');
    await srv.inbox.sweep();
    assert.equal(delivered.at(-1), 'codex coordinator question');
    target.state = 'idle';
    const passive = await call(dispatcher, path, { text: 'information without an action', kind: 'fyi' });
    assert.equal(passive.body.queued, true);
    const countBeforeFyi = delivered.length;
    await srv.inbox.sweep();
    assert.equal(delivered.length, countBeforeFyi, 'an fyi waits for its hold window');
    target.state = 'working'; await hub.refresh('node-a'); await srv.inbox.sweep();
    assert.equal(delivered.at(-1), 'information without an action', 'fyi joins the next active turn');
    const oversized = await call(dispatcher, path, { text: 'x'.repeat(801), kind: 'result' });
    assert.equal(oversized.status, 400);
    assert.match(oversized.body.error.message, /at most 800/);
    // Turn notifications are deduplicated; no notice from a plain idle/restart event.
    srv.startServices();
    const beforeNotices = db.notifications().length;
    hub.emit('event', { type: 'session.state', machine: 'node-a', sessionId: sid, state: 'idle', tool: 'codex' });
    assert.equal(db.notifications().length, beforeNotices);
    const ready = { type: 'session.ready', machine: 'node-a', sessionId: sid, tool: 'codex', turnId: 'synthetic-turn' };
    hub.emit('event', ready); hub.emit('event', ready);
    assert.equal(db.notifications().length, beforeNotices + 1);

  } finally { srv.close(); hub.stop(); await fa.stop(); }
});

// 0.18.15: a service or token caller without force gets QUEUED for a working session instead of 409;
// delivered once after the turn ends. force still types into the turn; the panel (web) still gets the refusal.
test('inbox: a working session queues an unforced service message and delivers it after the turn', async () => {
  const fa = new FakeAgent('node-a');
  await fa.start();
  const db = new Db(':memory:');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: 'admin-fixture', publicUrl: 'http://localhost', allowedHosts: [], machines: [{ name: 'node-a', type: 'local', socket: fa.sock }], dbPath: ':memory:', webDir: fa.dir, dataDir: fileURLToPath(new URL('../../../../collector', import.meta.url)), pollMs: 60000 };
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen(); cfg.port = (srv.http.address() as any).port;
  hub.start();
  const base = `http://127.0.0.1:${cfg.port}`;
  const call = async (token: string, path: string, body?: any) => {
    const res = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  try {
    for (let n = 0; hub.get('node-a').conn.status !== 'online' && n < 100; n++) await new Promise(r => setTimeout(r, 20));
    const target: any = fa.sessions[0];
    const sid = target.sessionId;
    const delivered: string[] = [];
    fa.handlers['sessions.send'] = (p: any) => {
      if (target.state === 'working' && !p.force) throw Object.assign(new Error('session is working - not injecting mid-turn (use force)'), { code: -32001, data: { state: 'working' } });
      delivered.push(p.text);
      return { ok: true, sessionId: p.sessionId };
    };
    const dispatcher = db.createServiceToken('dispatcher', SCOPE_PRESETS.dispatcher);
    const path = `/api/machines/node-a/sessions/${sid}/send`;
    target.state = 'working';
    const q = await call(dispatcher, path, { text: 'report after the turn' });
    assert.equal(q.status, 200, JSON.stringify(q.body));
    assert.deepEqual([q.body.queued, q.body.position, q.body.reason], [true, 1, 'the session is working; delivered when the turn ends']);
    // the admin token (CLI) too
    assert.equal((await call(cfg.token, path, { text: 'cli message' })).body.queued, true);
    // force types into the running turn: not queued... but earlier messages wait, so it goes behind them (FIFO)
    const forced = await call(dispatcher, path, { text: 'forced', force: true });
    assert.equal(forced.body.queued, true);
    // the panel (web) without queue still gets the refusal
    const web = await srv.inbox.send({ kind: 'web', id: 'user' }, { actor: 'web:user', service: false }, 'node-a', sid, { text: 'from the panel' }, async () => { throw Object.assign(new Error('session is working'), { status: 409, code: 'STATE' }); }).catch(e => e);
    assert.equal(web.code, 'STATE');
    // still working: nothing delivered
    await srv.inbox.sweep();
    assert.deepEqual(delivered, []);
    // the turn ends: one per sweep, in order, once
    target.state = 'idle';
    await srv.inbox.sweep(); await srv.inbox.sweep(); await srv.inbox.sweep(); await srv.inbox.sweep();
    assert.deepEqual(delivered, ['report after the turn', 'cli message', 'forced']);
    // a forced message with nothing waiting goes into the turn at once
    target.state = 'working';
    const now = await call(dispatcher, path, { text: 'steer now', force: true });
    assert.equal(now.body.queued, undefined);
    assert.equal(delivered.at(-1), 'steer now');
  } finally { srv.close(); hub.stop(); await fa.stop(); }
});

test('0.28.6: waiting messages follow /clear to the new session id (chains end on the last one)', async () => {
  const db = new Db(':memory:');
  const events: any[] = [];
  const hub: any = { emit: (_t: string, e: any) => events.push(e), machines: new Map() };
  const inbox = new InboxService(db, hub);
  const add = (sessionId: string, text: string) => db.inboxAdd({ machine: 'node-a', sessionId, text, force: false, submit: true, confirm: false, actor: 'service:x', service: true, reason: 'x', kind: 'fyi', batch: 'passive-fyi', notBefore: '2999-01-01T00:00:00.000Z' } as any);
  const a = add('A', 'one'), b = add('A', 'two'), other = add('Q', 'stays');
  db.inboxSet(add('A', 'done'), { status: 'delivered' } as any);
  inbox.followClear('node-a', [{ sessionId: 'A2', cleared: { from: 'A' } }, { sessionId: 'A3', cleared: { from: 'A2' } }, { sessionId: 'Z', cleared: null }]);
  assert.deepEqual([a, b].map(id => db.inboxGet(id).sessionId), ['A3', 'A3']);
  assert.equal(db.inboxGet(other).sessionId, 'Q');
  assert.deepEqual(db.inboxOpen('node-a', 'A3').map((r: any) => r.text), ['one', 'two']);
  assert.equal(db.inboxOpen('node-a', 'A').length, 0);
  assert.ok(events.some(e => e.type === 'inbox' && e.sessionId === 'A3'));
  inbox.stop?.();
  db.close?.();
});
