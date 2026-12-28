// 0.26.23: the phone's polling load on the hub - gzipped JSON, one authentication per request, last_used_at once a
// minute, no audit row per successful device read, the relayedSends index and the tree's long-poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { Db } from '../src/db.mjs';
import { Devices, LAST_USED_EVERY_MS } from '../src/devices.mjs';
import { acceptsGzip, sendJson } from '../src/http.mjs';
import { treeVersion } from '../src/tree.mjs';
import { mobileFixture, MOBILE_TEST_TOKEN } from './mobile-fixture.mjs';

type Fixture = Awaited<ReturnType<typeof mobileFixture>>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** raw HTTP (fetch would decompress and hide the encoding) */
function raw(base: string, path: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, any>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const r = httpRequest(base + path, { headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });
}

async function pairDevice(f: Fixture, readonly = false): Promise<{ token: string; id: string }> {
  const g = await (await fetch(f.base + '/api/devices/pairing', { method: 'POST', headers: { authorization: `Bearer ${MOBILE_TEST_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ readonly }) })).json();
  const p = await (await fetch(f.base + '/api/devices/exchange', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: g.code, name: 'Perf phone' }) })).json();
  return { token: p.token, id: p.device.id };
}
const get = (f: Fixture, path: string, token: string) => fetch(f.base + path, { headers: { authorization: `Bearer ${token}` } });
const deviceRows = (f: Fixture, id: string) => f.db.auditList(1000).filter(a => a.actor === `device:${id}`);
const sessionOf = (f: Fixture, i = 0) => f.fa.sessions[i];

test('acceptsGzip reads names and q-values', () => {
  assert.equal(acceptsGzip('gzip, deflate, br'), true);
  assert.equal(acceptsGzip('br;q=1, GZIP;q=0.5'), true);
  assert.equal(acceptsGzip('gzip;q=0'), false);
  assert.equal(acceptsGzip('*'), true);
  assert.equal(acceptsGzip('deflate'), false);
  assert.equal(acceptsGzip(undefined), false);
  assert.equal(acceptsGzip('x-gzip-like'), false);
});

test('0.29.8: an unchanged GET answer is not sent again to a client that names the one it holds (ETag, 304)', async () => {
  const { createServer } = await import('node:http');
  let body: any = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, title: `Order ${i}` })) };
  const srv = createServer((req, res) => { void sendJson(req, res, req.url === '/missing' ? 404 : 200, req.url === '/small' ? { ok: true } : body); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const first = await raw(base, '/list', { 'accept-encoding': 'gzip' });
    assert.equal(first.status, 200);
    assert.match(String(first.headers.etag), /^"[\w-]{22}"$/);
    assert.equal(first.headers['cache-control'], 'no-store');
    const again = await raw(base, '/list', { 'accept-encoding': 'gzip', 'if-none-match': String(first.headers.etag) });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
    assert.equal(again.headers.etag, first.headers.etag);
    // the tag is of the JSON, not of its encoding: the same with and without gzip
    assert.equal((await raw(base, '/list', {})).headers.etag, first.headers.etag);
    assert.equal((await raw(base, '/list', { 'if-none-match': '"another"' })).status, 200);
    // a changed answer is sent whole, with a new tag
    body = { rows: [...body.rows, { id: 200, title: 'Order 200' }] };
    const changed = await raw(base, '/list', { 'if-none-match': String(first.headers.etag) });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.etag, first.headers.etag);
    // tiny answers and errors carry no tag
    assert.equal((await raw(base, '/small', {})).headers.etag, undefined);
    assert.equal((await raw(base, '/missing', {})).headers.etag, undefined);
  } finally { srv.close(); }
});

test('JSON answers: gzipped by header and size, identical after gunzip', async () => {
  const f = await mobileFixture();
  try {
    const auth = { authorization: `Bearer ${MOBILE_TEST_TOKEN}` };
    const plain = await raw(f.base, '/api/tree', auth);
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined, 'no accept-encoding: no compression');
    assert.ok(plain.body.length > 1024, `the fixture tree is above the threshold (${plain.body.length})`);
    const gz = await raw(f.base, '/api/tree', { ...auth, 'accept-encoding': 'gzip, deflate' });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gz.headers.vary, 'accept-encoding');
    assert.equal(gz.headers['cache-control'], 'no-store');
    assert.equal(gz.headers['content-type'], 'application/json');
    assert.equal(Number(gz.headers['content-length']), gz.body.length);
    assert.ok(gz.body.length < plain.body.length);
    const atless = (b: Buffer) => b.toString('utf8').replace(/"at":"[^"]+"/, '"at":"-"').replace(/"sessionsAt":\d+/, '"sessionsAt":0');
    assert.equal(atless(gunzipSync(gz.body)), atless(plain.body), 'same bytes apart from the answer time');
    const refused = await raw(f.base, '/api/tree', { ...auth, 'accept-encoding': 'gzip;q=0' });
    assert.equal(refused.headers['content-encoding'], undefined);
    // small answers stay plain
    const me = await raw(f.base, '/api/me', { ...auth, 'accept-encoding': 'gzip' });
    assert.equal(me.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(me.body.toString()).ok, true);
    // fetch (the phone, the MCP client) decompresses transparently
    assert.ok(Array.isArray((await (await get(f, '/api/tree', MOBILE_TEST_TOKEN)).json()).machines));
    // errors keep their plain shape
    const nf = await raw(f.base, '/api/no-such-route', { ...auth, 'accept-encoding': 'gzip' });
    assert.equal(nf.status, 404);
    assert.equal(JSON.parse(nf.body.toString()).error.code, 'NOT_FOUND');
  } finally { await f.close(); }
});

test('device reads leave no audit row; device writes, refusals and service reads still do; one authentication', async () => {
  const f = await mobileFixture();
  try {
    const d = await pairDevice(f);
    const before = deviceRows(f, d.id).length;
    for (const path of ['/api/tree', '/api/permissions', '/api/me', '/api/notifications']) assert.equal((await get(f, path, d.token)).status, 200, path);
    assert.equal(deviceRows(f, d.id).length, before, 'successful device GETs are not audited');
    const seen = await fetch(f.base + '/api/seen', { method: 'POST', headers: { authorization: `Bearer ${d.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'test-node', sessionId: f.sid }) });
    assert.equal(seen.status, 200);
    const w = deviceRows(f, d.id).find(a => JSON.parse(String(a.params)).path === '/api/seen');
    assert.ok(w && w.ok === 1, 'a device write is audited');
    assert.equal((await get(f, '/api/devices', d.token)).status, 403);
    const refused = deviceRows(f, d.id).find(a => JSON.parse(String(a.params)).path === '/api/devices');
    assert.ok(refused && refused.ok === 0 && /FORBIDDEN/.test(String(refused.error)), 'a refused device read is audited');
    assert.equal((await get(f, '/api/machines/no-such-node/sessions/x', d.token)).status >= 400, true);
    assert.ok(deviceRows(f, d.id).some(a => JSON.parse(String(a.params)).path === '/api/machines/no-such-node/sessions/x' && a.ok === 0), 'a failed device read is audited');
    const st = f.db.createServiceToken('perf-reader', ['read']);
    assert.equal((await get(f, '/api/tree', st)).status, 200);
    assert.ok(f.db.auditList(50).some(a => a.actor === 'service:perf-reader' && JSON.parse(String(a.params)).path === '/api/tree' && a.ok === 1), 'service reads stay audited');
    // one authentication per request (it was two for a device: a SELECT and a last_used_at write each)
    const sqls: string[] = [];
    const orig = f.db.db.prepare.bind(f.db.db);
    (f.db.db as any).prepare = (sql: string) => { if (/devices/.test(sql)) sqls.push(sql); return orig(sql); };
    try {
      for (let i = 0; i < 5; i++) assert.equal((await get(f, '/api/tree', d.token)).status, 200);
      assert.equal(sqls.filter(x => /token_hash = \?/.test(x)).length, 5, 'one lookup per GET');
      assert.equal(sqls.filter(x => /update devices set last_used_at/.test(x)).length, 0, 'last_used_at already written within the minute');
      sqls.length = 0;
      await fetch(f.base + '/api/seen', { method: 'POST', headers: { authorization: `Bearer ${d.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ machine: 'test-node', sessionId: f.sid }) });
      assert.equal(sqls.filter(x => /token_hash = \?/.test(x)).length, 1, 'one authentication for a write');
      assert.equal(sqls.filter(x => /where id = \? and revoked_at is null/.test(x)).length, 1, 'plus a read-only re-check after its body');
    } finally { (f.db.db as any).prepare = orig; }
    // revoked: refused at once, also a write after its body was read
    await fetch(f.base + `/api/devices/${d.id}/revoke`, { method: 'POST', headers: { authorization: `Bearer ${MOBILE_TEST_TOKEN}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await get(f, '/api/tree', d.token)).status, 401);
  } finally { await f.close(); }
});

test('last_used_at is written at most once a minute per device, the first use always', () => {
  const db = new Db(':memory:'); const d = new Devices(db);
  try {
    const g = d.issue(false, 'test');
    const p = d.exchange({ code: g.code, name: 'Phone' });
    const used = () => (db.db.prepare('select last_used_at from devices where id = ?').get(p.device.id) as any).last_used_at;
    const t = p.device.createdAt + 1000;
    assert.equal(used(), null);
    assert.equal(d.authenticate(p.token, t)?.id, p.device.id);
    assert.equal(used(), t, 'first use after start writes');
    d.authenticate(p.token, t + 30_000);
    assert.equal(used(), t, 'within a minute: no write');
    d.authenticate(p.token, t + LAST_USED_EVERY_MS);
    assert.equal(used(), t + LAST_USED_EVERY_MS, 'a minute later: written');
    // a new process (restart) writes on its first use again
    const d2 = new Devices(db);
    d2.authenticate(p.token, t + LAST_USED_EVERY_MS + 5);
    assert.equal(used(), t + LAST_USED_EVERY_MS + 5);
    assert.equal(d.stillValid(p.device.id), true);
    d.revoke(p.device.id, 'test');
    assert.equal(d.stillValid(p.device.id), false);
    assert.equal(d.authenticate(p.token, t + 2 * LAST_USED_EVERY_MS), null, 'revocation still applies on every request');
  } finally { db.close(); }
});

test('relayedSends uses its own index', () => {
  const db = new Db(':memory:');
  try {
    for (let i = 0; i < 50; i++) db.audit({ actor: i % 2 ? 'service:d' : 'web:abc', machine: 'm', sessionId: `s${i % 5}`, method: i % 3 ? 'api' : 'sessions.send', params: { text: `t${i}` }, ok: true });
    const plan = (db.db.prepare("explain query plan select at, actor, params from audit where machine = ? and session_id = ? and method = 'sessions.send' and ok = 1 and actor not like 'web:%' and at >= ? order by id desc limit ?").all('m', 's0', '2000', 10) as any[]).map(r => r.detail).join(' | ');
    assert.match(plan, /USING INDEX audit_sends/, plan);
    assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
    const sends = db.relayedSends('m', 's0', '2000-01-01', 10);
    assert.ok(sends.length > 0 && sends.every(s => s.actor === 'service:d'));
  } finally { db.close(); }
});

test('tree version: stable when only a volatile field changes, changes with state, dialog or a request', () => {
  const s = { sessionId: 'a', name: 'x', state: 'working', dialog: null, lastActivity: '2026-12-07T10:00:00Z', eventAt: '2026-12-07T10:00:00Z', lastEvent: 'PreToolUse', context: { used: 1, size: 2, pct: 1, source: 'x', at: null }, background: [{ kind: 'agent', name: 'b', label: 'B', elapsed: '1s', elapsedSec: 1, tokens: '1k' }] } as any;
  const t = (sessions: any[], permissions: any[] = [], extra: any = {}) => [{ name: 'm', status: 'online', since: 1, lastError: null, info: {}, stale: false, sessionsAt: 1, permissions, claudeAuth: { state: 'ok', checkedAt: 'a', daysLeft: 3.2 }, dirs: [{ path: '/p', name: 'p', configured: true, aliases: [], sessions }], ...extra }] as any;
  const b = { ...s, sessionId: 'b', lastActivity: '2026-12-07T09:00:00Z' };
  const v0 = treeVersion(t([s, b]));
  assert.match(v0.version, /^[0-9a-f]{12}-[0-9a-f]{12}$/);
  const volatile = treeVersion(t([b, { ...s, lastActivity: '2026-12-07T11:00:00Z', eventAt: 'z', lastEvent: 'PostToolUse', context: { ...s.context, used: 9 }, draft: 'typed in the terminal', stateSource: 'screen', background: [{ ...s.background[0], label: 'another label', elapsed: '9s', elapsedSec: 9, tokens: '9k' }] }], [], { sessionsAt: 2, claudeAuth: { state: 'ok', checkedAt: 'b', daysLeft: 3.1 } }));
  assert.equal(volatile.sig, v0.sig, 'volatile fields and session order do not change sig');
  assert.notEqual(volatile.full, v0.full);
  assert.equal(treeVersion(t([s, b], [], { sessionsAt: 99 })).version, v0.version, 'a new agent list with nothing new is no change');
  for (const [what, tree] of [
    ['state', t([{ ...s, state: 'waiting' }, b])],
    ['dialog', t([{ ...s, dialog: { id: 'd1', kind: 'question' } }, b])],
    ['request', t([s, b], [{ id: 'r1', sessionId: 'a' }])],
    ['name', t([{ ...s, name: 'y' }, b])],
    ['background ended', t([{ ...s, background: undefined }, b])],
    ['machine status', t([s, b], [], { status: 'offline' })],
    ['login state', t([s, b], [], { claudeAuth: { state: 'expired', checkedAt: 'a', daysLeft: 3.2 } })],
  ] as const) assert.notEqual(treeVersion(tree).sig, v0.sig, what);
});

test('tree long-poll: at once on a significant change, held for a volatile one, unchanged at the deadline, 400 on a bad query', async () => {
  const f = await mobileFixture();
  f.srv.treeHoldMs = 400;
  f.srv.treeRecheckMs = 150;
  try {
    const d = await pairDevice(f, true);
    const rowsBefore = deviceRows(f, d.id).length;
    const tree = async () => (await get(f, '/api/tree', d.token)).json();
    const t0 = await tree();
    assert.match(t0.version, /^[0-9a-f]{12}-[0-9a-f]{12}$/);
    assert.ok(Array.isArray(t0.machines) && t0.at);
    const poll = (v: string, wait = 10) => { const at = Date.now(); return get(f, `/api/tree?version=${v}&wait=${wait}`, d.token).then(async r => ({ status: r.status, body: await r.json(), ms: Date.now() - at })); };

    // bad queries
    for (const q of ['version=abc&wait=5', `version=${t0.version}&wait=0`, `version=${t0.version}&wait=26`, `version=${t0.version}&wait=x`, `version=${t0.version}`, 'wait=5', `version=${t0.version.toUpperCase()}&wait=5`]) assert.equal((await get(f, `/api/tree?${q}`, d.token)).status, 400, q);

    // an outdated version from another tree answers at once
    const stale = await poll('aaaaaa-bbbbbb');
    assert.ok(stale.body.machines && stale.ms < 1000, `answered at once (${stale.ms} ms)`);

    // nothing changes: unchanged at the deadline
    const same = await poll(t0.version, 1);
    assert.deepEqual(Object.keys(same.body).sort(), ['at', 'unchanged', 'version']);
    assert.equal(same.body.unchanged, true);
    assert.equal(same.body.version, t0.version);
    assert.ok(same.ms >= 900, `held to the deadline (${same.ms} ms)`);

    // a held request does not block the client's other requests
    const held = poll(t0.version, 3);
    await sleep(100);
    const t = Date.now();
    assert.equal((await get(f, '/api/me', d.token)).status, 200);
    assert.ok(Date.now() - t < 1000);
    assert.equal((await held).body.unchanged, true);

    // volatile-only change: answered with the tree after the hold, not at once and not at the deadline
    const vol = poll(t0.version, 10);
    await sleep(50);
    sessionOf(f).lastActivity = '2026-12-07T12:00:00Z';
    await f.hub.refresh('test-node');
    const v = await vol;
    assert.ok(v.body.machines, 'the full tree');
    assert.ok(v.ms >= 350 && v.ms < 5000, `held about treeHoldMs (${v.ms} ms)`);
    const [sig0, full0] = t0.version.split('-');
    assert.equal(v.body.version.split('-')[0], sig0);
    assert.notEqual(v.body.version.split('-')[1], full0);

    // significant change (state): at once, before the hold time
    const sig = poll(v.body.version, 10);
    await sleep(50);
    sessionOf(f).state = 'waiting';
    await f.hub.refresh('test-node');
    const s = await sig;
    assert.ok(s.body.machines);
    assert.ok(s.ms < 380, `woken at once (${s.ms} ms)`);
    assert.notEqual(s.body.version.split('-')[0], sig0);

    // dialog: significant too
    const dlg = poll(s.body.version, 10);
    await sleep(50);
    sessionOf(f).dialog = { id: 'dlg-1', kind: 'question', question: 'Go?', options: [] };
    await f.hub.refresh('test-node');
    const g = await dlg;
    assert.ok(g.body.machines && g.ms < 380, `dialog woke it (${g.ms} ms)`);

    // a change that arrives without any wake is found by the periodic re-check
    const emit = f.hub.emit;
    (f.hub as any).emit = (name: string, ev: any) => (ev?.type === 'machine' ? true : emit.call(f.hub, name, ev));
    try {
      const quiet = poll(g.body.version, 10);
      await sleep(50);
      const name = f.hub.tree()[0].dirs.flatMap(x => x.sessions).find(x => x.sessionId === f.sid)!.name;
      f.db.kvSet('session-labels:test-node', { [f.sid]: { name: 'renamed silently', original: name } });
      var q = await quiet;
    } finally { (f.hub as any).emit = emit; }
    assert.ok(q.body.machines && q.ms < 1500, `re-check found it (${q.ms} ms)`);

    // a closed client stops the wait (no leaked waiter)
    const ac = new AbortController();
    const gone = fetch(f.base + `/api/tree?version=${q.body.version}&wait=20`, { headers: { authorization: `Bearer ${d.token}` }, signal: ac.signal }).catch(() => null);
    await sleep(100);
    assert.equal((f.srv as any).treeWaiters.size, 1);
    ac.abort();
    await gone;
    await sleep(100);
    assert.equal((f.srv as any).treeWaiters.size, 0);

    // gzip path and no audit rows from the long-polls
    const r = await raw(f.base, `/api/tree?version=aaaaaa-bbbbbb&wait=5`, { authorization: `Bearer ${d.token}`, 'accept-encoding': 'gzip' });
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.ok(JSON.parse(gunzipSync(r.body).toString()).machines);
    assert.equal(deviceRows(f, d.id).filter(a => JSON.parse(String(a.params)).status === 200).length, 0, 'held tree requests are not audited');
    assert.equal(deviceRows(f, d.id).length - rowsBefore, 7, 'only the seven refused queries');

    // a device disconnected during the hold gets 401
    const cut = poll(q.body.version, 20);
    await sleep(100);
    const cutAt = Date.now();
    await fetch(f.base + `/api/devices/${d.id}/revoke`, { method: 'POST', headers: { authorization: `Bearer ${MOBILE_TEST_TOKEN}`, 'content-type': 'application/json' }, body: '{}' });
    assert.equal((await cut).status, 401);
    assert.ok(Date.now() - cutAt < 1500, 'at once, not when the wait runs out');
  } finally { await f.close(); }
});
