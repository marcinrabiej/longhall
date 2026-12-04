import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, SCOPE_PRESETS } from '../src/http.mjs';
import { relayEnvelope } from '../src/relaysvc.mjs';
import type { ServerConfig } from '../src/config.mjs';

test('relay HTTP: bound Jarl only, full durable audit, idempotency, verification, revocation and failure', async () => {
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
    const target = fa.sessions[0];
    const coordinator = { ...target, sessionId: 'coordinator-001', recipe: { role: 'jarl' } };
    fa.sessions.push(coordinator);
    const binding = { machine: 'node-a', sessionId: coordinator.sessionId };
    const dispatcher = db.createServiceToken('dispatcher', SCOPE_PRESETS.dispatcher);
    const reader = db.createServiceToken('reader', ['read']);
    const token = db.createServiceToken('coordinator', ['read', 'relay'], binding);
    const path = `/api/machines/node-a/sessions/${target.sessionId}/relay`;
    const decision = { quote: 'Approve the release of fixture version 2.\n' + 'Exact quoted text. '.repeat(300), subject: 'Release fixture version 2 to the test environment', decidedAt: '2026-01-01T10:00:00Z', requestId: 'decision-001' };
    assert.equal(SCOPE_PRESETS.dispatcher.includes('relay'), false);
    assert.throws(() => db.createServiceToken('unbound', ['relay']), /binding/);
    assert.throws(() => db.addServiceTokenScopes('dispatcher', ['relay']), /dedicated/);
    for (const denied of [dispatcher, reader, cfg.token]) assert.equal((await call(denied, path, decision)).status, 403);
    coordinator.recipe.role = 'builder';
    assert.equal((await call(token, path, decision)).status, 403);
    coordinator.recipe.role = 'jarl'; coordinator.state = 'ended';
    assert.equal((await call(token, path, decision)).status, 403);
    coordinator.state = 'idle';
    assert.equal((await call(token, path, { ...decision, quote: '\u001b[31m' })).status, 400);
    assert.equal((await call(token, path, { ...decision, decidedAt: 'tomorrow' })).status, 400);
    assert.equal((await call(token, `/api/machines/node-a/sessions/${fa.sessions[1].sessionId}/relay`, decision)).status, 403);
    assert.equal(db.relays().length, 0);
    const sent = await call(token, path, decision);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    const r = sent.body.relay;
    assert.equal(r.delivery, 'delivered'); assert.equal(r.quote, decision.quote); assert.deepEqual(r.source, binding);
    const messages = () => fa.calls.filter(c => c.method === 'sessions.send');
    assert.equal(messages().length, 1);
    assert.equal(messages()[0].params.text, relayEnvelope(r));
    const verified = await call(reader, `/api/relays/${r.id}?machine=node-a&sessionId=${target.sessionId}`);
    assert.equal(verified.body.valid, true); assert.equal(verified.body.relay.quote, decision.quote);
    assert.equal((await call(reader, `/api/relays/${r.id}?machine=node-b&sessionId=${target.sessionId}`)).body.valid, false);
    assert.equal((await call(reader, `/api/relays/${r.id}`)).body.valid, false);
    assert.equal((await call(reader, '/api/relays/forged-id')).status, 404);
    const retries = await Promise.all([call(token, path, decision), call(token, path, decision)]);
    assert.ok(retries.every(x => x.body.duplicate)); assert.equal(messages().length, 1);
    assert.equal((await call(token, path, { ...decision, subject: 'Different scope' })).status, 409);
    assert.ok(db.auditList(100).some(x => x.method === 'sessions.relay' && JSON.parse(x.params || '{}').relayId === r.id));
    assert.equal((await call(reader, `/api/machines/node-a/sessions/${target.sessionId}/relays`)).body.relays[0].id, r.id);
    for (const denied of [token, dispatcher]) assert.equal((await call(denied, `/api/relays/${r.id}/revoke`, { reason: 'Scope changed' })).status, 403);
    const revoked = await call(cfg.token, `/api/relays/${r.id}/revoke`, { reason: 'Scope changed' });
    assert.equal(revoked.body.notified, true);
    assert.ok(revoked.body.relay.revokedAt);
    assert.equal((await call(reader, `/api/relays/${r.id}?machine=node-a&sessionId=${target.sessionId}`)).body.valid, false);
    assert.equal((await call(token, path, decision)).body.relay.revokedAt, revoked.body.relay.revokedAt);
    assert.equal(messages().length, 2, 'retry cannot resurrect or resend a revoked relay');
    // 0.16.16: a refusal before pasting (open dialog) is definite - not valid, and a retry with the same requestId
    // delivers the same record (same audit ID) once the dialog is gone; a retry of a delivered relay does not resend
    let sends = 0;
    fa.handlers['sessions.send'] = () => { sends++; throw Object.assign(new Error('Dialog open'), { code: -32011 }); };
    const refused = await call(token, path, { ...decision, requestId: 'decision-002' });
    assert.equal(refused.body.relay.delivery, 'refused');
    assert.equal((await call(reader, `/api/relays/${refused.body.relay.id}?machine=node-a&sessionId=${target.sessionId}`)).body.valid, false);
    fa.handlers['sessions.send'] = () => { sends++; return { ok: true }; };
    const retried = await call(token, path, { ...decision, requestId: 'decision-002' });
    assert.equal(retried.body.relay.id, refused.body.relay.id);
    assert.equal(retried.body.relay.delivery, 'delivered');
    assert.equal(sends, 2);
    assert.equal((await call(reader, `/api/relays/${refused.body.relay.id}?machine=node-a&sessionId=${target.sessionId}`)).body.valid, true);
    assert.equal((await call(token, path, { ...decision, requestId: 'decision-002' })).body.duplicate, true);
    assert.equal(sends, 2, 'a delivered relay is never sent again');
    assert.ok(db.auditList(100).some(x => x.method === 'sessions.relay.retry'));
    // a transport error may come after the input was submitted: uncertain, never retried
    fa.handlers['sessions.send'] = () => { sends++; throw Object.assign(new Error('socket closed'), { code: -32603 }); };
    const failed = await call(token, path, { ...decision, requestId: 'decision-002b' });
    assert.equal(failed.body.relay.delivery, 'uncertain');
    assert.equal((await call(reader, `/api/relays/${failed.body.relay.id}?machine=node-a&sessionId=${target.sessionId}`)).body.valid, false);
    const count = sends;
    await call(token, path, { ...decision, requestId: 'decision-002b' });
    assert.equal(sends, count, 'uncertain delivery never auto-retries');
    // Revocation during an in-flight send must win over its eventual delivery acknowledgement.
    let release!: () => void;
    fa.handlers['sessions.send'] = async () => { await new Promise<void>(r => { release = r; }); return { ok: true }; };
    const inflight = call(token, path, { ...decision, requestId: 'decision-003' });
    for (let n = 0; !release && n < 100; n++) await new Promise(r => setTimeout(r, 10));
    assert.ok(release);
    const pending = db.relays()[0]; assert.equal(pending.delivery, 'pending');
    fa.handlers['sessions.send'] = () => ({ ok: true });
    await call(cfg.token, `/api/relays/${pending.id}/revoke`, { reason: 'Stop' });
    release(); await inflight;
    const final = await call(reader, `/api/relays/${pending.id}?machine=node-a&sessionId=${target.sessionId}`);
    assert.equal(final.body.valid, false); assert.equal(final.body.relay.delivery, 'delivered'); assert.ok(final.body.relay.revokedAt);
    db.revokeServiceToken('coordinator');
    assert.equal((await call(token, path, decision)).status, 401);
  } finally { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); db.close(); }
});

test('relay payload and revoked state survive database reopening; token rotation clears binding', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-db-')); const path = join(dir, 'db.sqlite');
  try {
    let db = new Db(path);
    const r = { id: 'audit-1', actor: 'service:coordinator', requestId: 'r1', machine: 'node-a', sessionId: 'worker-001', quote: 'Approved', subject: 'Fixture', recordedAt: new Date().toISOString() };
    db.createRelay(r); db.relayDelivery(r.id, 'delivered'); db.revokeRelay(r.id, 'web:test', 'Changed');
    db.createServiceToken('coordinator', ['relay'], { machine: 'node-a', sessionId: 'coordinator-001' });
    const rotated = db.createServiceToken('coordinator', ['read']);
    assert.equal(db.serviceToken(rotated)?.relayBinding, undefined);
    db.close(); db = new Db(path);
    assert.equal(db.relay(r.id).quote, 'Approved'); assert.ok(db.relay(r.id).revokedAt);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
