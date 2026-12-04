// 0.16.17: the team MCP of sessions Longhall starts - a session-bound worker token: peers, messages, relays, nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { followLinks } from '../src/workersvc.mjs';
import type { ServerConfig } from '../src/config.mjs';

const sess = (sessionId: string, name: string, recipe: any, extra: any = {}) => ({ sessionId, name, cwd: '/home/dev/acme-app', kind: 'interactive', managed: true, recipe: { cwd: '/home/dev/acme-app', name, sessionId, ...recipe }, tmux: { session: `longhall-${name}`, window: 0, pane: '%1' }, pid: 4000 + name.length, state: 'idle', stateSource: 'hook', lastActivity: '2026-11-09T07:00:00Z', ...extra });

test('worker token: minted on create, bound to the session, peers / send / relay only; links; follows /clear', async () => {
  const fa = new FakeAgent('node-a');
  fa.info = { name: 'node-a', host: 'fakehost', platform: 'linux', claudeVersion: '2.1.319', agentVersion: '0.16.17', protocol: 7, features: ['worker-mcp'] };
  fa.sessions = [
    sess('aaaaaaaa-0000-0000-0000-000000000001', 'JARL', { role: 'jarl' }),
    sess('bbbbbbbb-0000-0000-0000-000000000002', 'Order 62 - helper', { orderId: '62' }),
    sess('dddddddd-0000-0000-0000-000000000004', 'Other order', { orderId: '70' }),
  ];
  const got: any[] = [];
  fa.handlers['sessions.create'] = (p: any) => {
    got.push(p);
    const sid = `cccccccc-0000-0000-0000-00000000000${got.length}`;
    fa.sessions.push(sess(sid, p.recipe.name, { ...p.recipe, workerMcp: p.workerMcp ? '/state/worker-mcp/x.json' : undefined }));
    return { sessionId: sid, started: true, workerMcp: !!p.workerMcp };
  };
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
  try {
    for (let n = 0; hub.get('node-a').conn.status !== 'online' && n < 100; n++) await new Promise(r => setTimeout(r, 20));
    await hub.refresh('node-a');
    // a caller can never bring its own MCP config (it names a command to run)
    const created = await call(cfg.token, 'POST', '/api/machines/node-a/sessions', { recipe: { cwd: '/home/dev/acme-app', name: 'W1', orderId: '62', permissionMode: 'default', workerMcp: '/evil.json' }, workerMcp: { url: 'http://evil', token: 'lhs_evil' } });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const w = got[0].workerMcp;
    assert.equal(w.url, 'http://localhost:8740');
    assert.match(w.token, /^lhs_/);
    assert.notEqual(w.token, 'lhs_evil');
    assert.equal(got[0].recipe.workerMcp, undefined);
    assert.ok(!JSON.stringify(db.auditList(50)).includes(w.token), 'the token never reaches the audit');
    const me = created.body.sessionId;
    await hub.refresh('node-a');

    const peers = await call(w.token, 'GET', '/api/worker/peers');
    assert.equal(peers.status, 200);
    assert.deepEqual(peers.body.peers.map((p: any) => [p.name, p.why]).sort(), [['JARL', 'coordinator'], ['Order 62 - helper', 'same order']]);

    // only peers; nothing outside the worker routes
    assert.equal((await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'dddddddd-0000-0000-0000-000000000004', text: 'hi' })).status, 403);
    assert.equal((await call(w.token, 'GET', '/api/tree')).status, 403);
    assert.equal((await call(w.token, 'POST', '/api/machines/node-a/sessions', { recipe: { cwd: '/x', name: 'y' } })).status, 403);
    assert.equal((await call(w.token, 'POST', '/api/peers/link', { machine: 'node-a', sessionId: me, peerMachine: 'node-a', peerSessionId: 'dddddddd-0000-0000-0000-000000000004' })).status, 403);

    const sent = await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'bbbbbbbb', text: 'Tests pass on my side' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const msg = fa.calls.filter(c => c.method === 'sessions.send').pop()!.params;
    assert.equal(msg.sessionId, 'bbbbbbbb-0000-0000-0000-000000000002');
    assert.match(msg.text, /^\[Longhall message from session "W1" \(node-a\/cccccccc-0000-0000-0000-000000000001, order #62\)/);
    assert.match(msg.text, /Tests pass on my side$/);

    // the coordinator links two orders' sessions
    const linked = await call(cfg.token, 'POST', '/api/peers/link', { machine: 'node-a', sessionId: me, peerMachine: 'node-a', peerSessionId: 'dddddddd-0000-0000-0000-000000000004' });
    assert.equal(linked.status, 200);
    assert.equal((await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'dddddddd-0000-0000-0000-000000000004', text: 'hi' })).status, 200);
    // 0.24.5: a linked session that ended is refused as ended (409), not as "not a peer"
    const dd = fa.sessions.find(s => s.sessionId === 'dddddddd-0000-0000-0000-000000000004')!;
    dd.state = 'ended'; dd.pid = null;
    await hub.refresh('node-a');
    const gone = await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'dddddddd-0000-0000-0000-000000000004', text: 'hi' });
    assert.equal(gone.status, 409, JSON.stringify(gone.body));
    assert.match(JSON.stringify(gone.body), /is a peer of this session \(linked\), but its session has ended/);
    dd.state = 'idle'; dd.pid = 4242;
    await hub.refresh('node-a');
    await call(cfg.token, 'POST', '/api/peers/unlink', { machine: 'node-a', sessionId: me, peerMachine: 'node-a', peerSessionId: 'dddddddd-0000-0000-0000-000000000004' });
    assert.equal((await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'dddddddd-0000-0000-0000-000000000004', text: 'hi' })).status, 403);

    // relays addressed to this session only
    const base = { actor: 'service:coordinator-relay', source: { machine: 'node-a', sessionId: 'aaaaaaaa-0000-0000-0000-000000000001' }, machine: 'node-a', quote: 'Go', subject: 'Deploy', decidedAt: '2026-11-09T07:00:00Z', recordedAt: '2026-11-09T07:00:01Z' };
    db.createRelay({ ...base, id: 'r-mine', requestId: 'q1', sessionId: me }); db.relayDelivery('r-mine', 'delivered');
    db.createRelay({ ...base, id: 'r-other', requestId: 'q2', sessionId: 'bbbbbbbb-0000-0000-0000-000000000002' }); db.relayDelivery('r-other', 'delivered');
    const mine = await call(w.token, 'GET', '/api/worker/relays/r-mine');
    assert.equal(mine.body.valid, true); assert.equal(mine.body.relay.quote, 'Go');
    assert.equal((await call(w.token, 'GET', '/api/worker/relays/r-other')).status, 404);

    // /clear: a new conversation in the same process keeps the token, and (0.25.5) its links
    await call(cfg.token, 'POST', '/api/peers/link', { machine: 'node-a', sessionId: me, peerMachine: 'node-a', peerSessionId: 'dddddddd-0000-0000-0000-000000000004' });
    const old = fa.sessions.find(s => s.sessionId === me)!;
    old.state = 'ended'; old.pid = null;
    fa.sessions.push(sess('eeeeeeee-0000-0000-0000-000000000005', 'W1', { orderId: '62' }, { cleared: { from: me, at: '2026-11-09T07:10:00Z', pending: false } }));
    await hub.refresh('node-a');
    const after = await call(w.token, 'GET', '/api/worker/peers');
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.ok(after.body.peers.some((p: any) => p.sessionId === 'dddddddd-0000-0000-0000-000000000004' && p.why === 'linked'), JSON.stringify(after.body));
    assert.equal((await call(w.token, 'POST', '/api/worker/send', { machine: 'node-a', sessionId: 'dddddddd-0000-0000-0000-000000000004', text: 'after clear' })).status, 200);
    assert.deepEqual(srv.worker.links().map(l => [l.a, l.b]), [['node-a/eeeeeeee-0000-0000-0000-000000000005', 'node-a/dddddddd-0000-0000-0000-000000000004']]);

    // 0.23.9: a coordinator session gets its session token too (it is what lets the active coordinator relay); the
    // token alone relays nothing while that session is not the one chosen in the panel, and a worker never can
    await call(cfg.token, 'POST', '/api/machines/node-a/sessions', { recipe: { cwd: '/home/dev/acme-app', name: 'J2', role: 'jarl', permissionMode: 'default' } });
    assert.match(got[1].workerMcp.token, /^lhs_/);
    const decision = { machine: 'node-a', sessionId: 'bbbbbbbb-0000-0000-0000-000000000002', quote: 'Go ahead.', subject: 'Fixture', decidedAt: '2026-01-01T10:00:00Z', requestId: 'k1' };
    const recorded = db.relays().length;
    for (const t of [got[1].workerMcp.token, w.token]) assert.equal((await call(t, 'POST', '/api/worker/relay', decision)).status, 403);
    assert.equal(db.relays().length, recorded);
    // an unbound token (the agent did not take it) is revoked
    fa.handlers['sessions.create'] = (p: any) => { got.push(p); return { sessionId: 'ffffffff-0000-0000-0000-000000000006', started: true }; };
    await call(cfg.token, 'POST', '/api/machines/node-a/sessions', { recipe: { cwd: '/home/dev/acme-app', name: 'W3', permissionMode: 'default' } });
    assert.equal((await call(got[2].workerMcp.token, 'GET', '/api/worker/peers')).status, 401);
  } finally { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); }
});

test('0.25.5: links follow /clear on either side, through chains, without self-links or duplicates', () => {
  const l = (a: string, b: string) => ({ a, b, by: 'jarl', at: '2026-12-03T05:00:00Z' });
  const links = [l('m/A', 'm/X'), l('m/Y', 'm/B'), l('m/A', 'm/C'), l('m/C', 'm/X'), l('other/A', 'm/Z')];
  const sessions = [{ sessionId: 'A2', cleared: { from: 'A' } }, { sessionId: 'A3', cleared: { from: 'A2' } }, { sessionId: 'X', cleared: { from: 'C' } }, { sessionId: 'Z', cleared: null }];
  assert.deepEqual(followLinks(links, 'm', sessions).map(x => [x.a, x.b]), [['m/A3', 'm/X'], ['m/Y', 'm/B'], ['other/A', 'm/Z']]);
  assert.equal(followLinks(links, 'm', [{ sessionId: 'Z', cleared: null }]), links);
});
