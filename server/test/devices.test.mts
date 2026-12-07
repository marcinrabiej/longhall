import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { request as httpRequest } from 'node:http';
import { Db } from '../src/db.mjs';
import { Devices, PAIR_TTL, DEVICE_TTL, deviceScope, pairingLinks } from '../src/devices.mjs';
import { mobileFixture, MOBILE_TEST_TOKEN } from './mobile-fixture.mjs';
import { displaySettingsOf } from '../src/hub.mjs';

test('purpose-bound codes expire, consume once, and never expose plaintext in storage', () => {
  const db = new Db(':memory:'); const d = new Devices(db);
  try {
    const g = d.codes.issue('host', { host: 'test' }, 1000);
    assert.equal(d.codes.consume('device', g.code, 1001), null);
    assert.deepEqual(d.codes.consume('host', g.code, 1001), { host: 'test' });
    assert.equal(d.codes.consume('host', g.code, 1001), null);
    const expired = d.codes.issue('device', {}, 1000);
    assert.equal(d.codes.consume('device', expired.code, 1000 + PAIR_TTL), null);
    assert.ok(!JSON.stringify(db.db.prepare('select * from pairing_codes').all()).includes(expired.code));
  } finally { db.close(); }
});

test('device grants cannot escalate; expiry and revocation survive a new service instance', () => {
  const db = new Db(':memory:'); const d = new Devices(db);
  try {
    const g = d.issue(true, 'test');
    const paired = d.exchange({ code: g.code, name: 'Test phone', scopes: ['admin', 'respond'] });
    assert.deepEqual(paired.device.scopes, ['read']);
    assert.deepEqual(d.authenticate(paired.token)?.id, paired.device.id);
    assert.equal(d.authenticate(paired.token, paired.device.createdAt + DEVICE_TTL), null);
    assert.throws(() => d.exchange({ code: g.code, name: 'Replay' }), /invalid, expired or already used/);
    assert.ok(!JSON.stringify(db.db.prepare('select * from devices').all()).includes(paired.token));
    assert.ok(!JSON.stringify(db.auditList(100)).includes(g.code));
    assert.ok(!JSON.stringify(db.auditList(100)).includes(paired.token));
    d.revoke(paired.device.id, 'test');
    assert.equal(new Devices(db).authenticate(paired.token), null);
  } finally { db.close(); }
});

test('device credentials and revocation persist across database reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-devices-'));
  let db = new Db(join(dir, 'test.db'));
  try {
    let d = new Devices(db);
    const grant = d.issue(false, 'test');
    const paired = d.exchange({ code: grant.code, name: 'Persistent device' });
    db.close(); db = new Db(join(dir, 'test.db')); d = new Devices(db);
    assert.equal(d.authenticate(paired.token)?.id, paired.device.id);
    d.revoke(paired.device.id, 'test');
    db.close(); db = new Db(join(dir, 'test.db'));
    assert.equal(new Devices(db).authenticate(paired.token), null);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('pairing is throttled and scopes fail closed', () => {
  const db = new Db(':memory:'); const d = new Devices(db);
  try {
    for (let i = 0; i < 20; i++) d.limit('test', 1);
    assert.throws(() => d.limit('test', 1), /Too many/);
    d.limit('test', 60002);
    assert.equal(deviceScope('POST', '/api/machines/:m/sessions/:sid/restart'), 'respond');
    assert.equal(deviceScope('POST', '/api/machines/:m/sessions/:sid/kill'), 'respond');
    assert.equal(deviceScope('POST', '/api/machines/:m/sessions/:sid/set'), null);
    assert.equal(deviceScope('GET', '/api/limits/all'), 'read');
    assert.equal(deviceScope('POST', '/api/machines/:m/sessions/:sid/agy-decision'), 'respond');
    assert.equal(deviceScope('GET', '/api/pins'), 'read', '0.25.3: pinned sessions on the phone');
    assert.equal(deviceScope('POST', '/api/pins'), null);
    assert.equal(deviceScope('POST', '/api/machines/:m/sessions/:sid/upload'), 'message', '0.25.4: phone screenshots');
    assert.equal(deviceScope('POST', '/api/seen'), 'read', '0.25.3: opening a session on the phone clears its unseen mark');
    assert.equal(deviceScope('GET', '/api/new-admin-feature'), null);
    assert.equal(deviceScope('GET', '/api/machines/:m/sessions/:sid/inbox'), 'read', '0.25.8: messages waiting for the session');
    assert.equal(deviceScope('POST', '/api/inbox/:id/cancel'), 'message', '0.25.8: withdraw a waiting phone message');
    const links = pairingLinks('https://hub.example.com', 'fake');
    assert.equal(new URL(links.appUrl).searchParams.get('url'), 'https://hub.example.com');
    assert.equal(new URL(links.webUrl).search, '');
    assert.throws(() => pairingLinks('https://user:pass@hub.example.com', 'fake'));
  } finally { db.close(); }
});

test('real HTTP pairing: replay race, scopes, cookie, audit, confirmation, revocation and service isolation', async () => {
  const f = await mobileFixture();
  const request = (path: string, token?: string, body?: unknown, extra: Record<string, string> = {}) => fetch(f.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  const admin = (path: string, body?: unknown) => request(path, MOBILE_TEST_TOKEN, body);
  const issue = async (readonly = false) => (await admin('/api/devices/pairing', { readonly })).json();
  try {
    assert.equal((await request('/api/devices')).status, 401);
    assert.deepEqual(await (await request('/api/mobile/install')).json(), { apkUrl: null, version: null, versionCode: null, sha256: null, size: null });
    assert.equal((await request('/downloads/longhall.apk')).status, 404);
    f.cfg.mobileApkPath = join(dirname(f.cfg.dbPath), 'test.apk');
    writeFileSync(f.cfg.mobileApkPath, 'synthetic-apk-fixture');
    const info = await (await request('/api/mobile/install')).json();
    assert.equal(info.apkUrl, f.base + '/downloads/longhall.apk');
    assert.equal(info.size, 'synthetic-apk-fixture'.length);
    assert.match(info.sha256, /^[a-f0-9]{64}$/);
    assert.equal(info.versionCode, null, 'a hand-copied APK without longhall-apk.json has no version');
    writeFileSync(join(dirname(f.cfg.mobileApkPath), 'longhall-apk.json'), JSON.stringify({ version: '0.25.0', versionCode: 25000, sha256: info.sha256, size: info.size }));
    assert.deepEqual(await (await request('/api/mobile/install')).json(), { ...info, version: '0.25.0', versionCode: 25000 });
    const apk = await request('/downloads/longhall.apk');
    assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(await apk.text(), 'synthetic-apk-fixture');
    assert.equal((await request('/downloads/longhall.apk', undefined, {})).status, 404);
    const service = f.db.createServiceToken('fixture-reader', ['read', 'sessions']);
    assert.equal((await request('/api/devices', service)).status, 403);
    assert.equal((await request('/api/devices/pairing', service, { readonly: false })).status, 403);
    const g = await issue();
    assert.equal((await request('/api/devices/exchange', undefined, { code: g.code, name: 'Browser' }, { origin: 'https://evil.example' })).status, 403);
    const exchanges = await Promise.all([1, 2].map(() => request('/api/devices/exchange', undefined, { code: g.code, name: 'Test phone' })));
    assert.deepEqual(exchanges.map(r => r.status).sort(), [200, 400]);
    const p = await exchanges.find(r => r.status === 200)!.json();
    assert.equal((await request('/api/tree', p.token)).status, 200);
    const wsStatus = await new Promise<number>(resolve => {
      const r = httpRequest(f.base + '/api/ws', { headers: { authorization: `Bearer ${p.token}`, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } });
      r.on('response', res => { res.resume(); resolve(res.statusCode!); });
      r.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
      r.end();
    });
    assert.equal(wsStatus, 403, 'devices cannot access unrestricted live events');
    for (const path of ['/api/devices', '/api/armory', '/api/audit', '/api/routines', '/api/machines']) assert.equal((await request(path, p.token)).status, 403, path);
    for (const path of ['/api/devices/pairing', '/api/armory/deploy', '/api/machines/test-node/rpc', `/api/machines/test-node/sessions/${f.sid}/set`]) assert.equal((await request(path, p.token, {})).status, 403, path);
    // 0.26.11: restart and /clear from the phone's session menu - confirmed only, never with changes; close stays panel-only
    for (const a of ['restart', 'clear']) {
      const path = `/api/machines/test-node/sessions/${f.sid}/${a}`;
      assert.equal((await request(path, p.token, {})).status, 409, `${a} needs the device's confirmation`);
      const before = f.fa.calls.length;
      const r = await request(path, p.token, { confirm: true, changes: { model: 'opus' }, takeover: true });
      assert.ok(![401, 403, 409].includes(r.status), `${a} allowed once confirmed (${r.status})`);
      // the fixture agent has no protocol 6, so /clear stops at the hub (501); restart reaches it, without changes
      const c = f.fa.calls.slice(before).find(x => x.method === `sessions.${a}`);
      if (a === 'restart') { assert.ok(c); assert.deepEqual(c!.params.changes, {}); assert.equal(c!.params.takeover, undefined); }
    }
    // 0.26.12: the session menu's usage tiles and Settings' plan limits (read what the hub has, never a refresh)
    assert.equal((await request(`/api/machines/test-node/sessions/${f.sid}/usage`, p.token)).status, 200);
    assert.equal((await request('/api/limits/all?refresh=1&probe=auto', p.token)).status, 200);
    // 0.26.12 (owner, 6.12): Close from the phone too, confirmed; checked on a second session so this one keeps running
    const other = { ...f.fa.sessions[0], sessionId: 'eeeeeeee-0000-0000-0000-00000000000e', name: 'close-me' };
    f.fa.sessions.push(other);
    {
      const kill = `/api/machines/test-node/sessions/${other.sessionId}/kill`;
      assert.equal((await request(kill, p.token, {})).status, 409, 'close needs the device confirmation');
      const before = f.fa.calls.length;
      assert.equal((await request(kill, p.token, { confirm: true, keepWorktree: false })).status, 200);
      const k = f.fa.calls.slice(before).find(x => x.method === 'sessions.kill');
      assert.ok(k); assert.deepEqual(Object.keys(k!.params), ['sessionId']);
    }
    const send = `/api/machines/test-node/sessions/${f.sid}/send`;
    assert.equal((await request(send, p.token, { text: '/clear' })).status, 400);
    assert.equal((await request(send, p.token, { text: 'Hello from phone', force: true, keys: ['Escape'] })).status, 200);
    const sent = f.fa.calls.filter(x => x.method === 'sessions.send').at(-1)!;
    assert.equal(sent.params.force, undefined);
    // 0.25.4: a screenshot from the phone - upload to the session's machine, then send (images forwarded as given)
    const upload = `/api/machines/test-node/sessions/${f.sid}/upload`;
    assert.notEqual((await request(upload, p.token, { mediaType: 'image/png', data: 'iVBORw0KGgo=' })).status, 403);
    assert.equal((await request(send, p.token, { text: '', images: [] })).status, 400, 'empty text without images');
    // 0.26.10: thumbnails - a phone reads images uploaded to this session only (name carries the session id prefix)
    const image = (name: string) => `/api/machines/test-node/sessions/${f.sid}/image?upload=${encodeURIComponent(name)}&json=1`;
    assert.notEqual((await request(image(`2026-12-05T11-14-38-337Z-${f.sid.slice(0, 8)}-ccd82f.jpg`), p.token)).status, 403);
    assert.equal((await request(image('2026-12-05T11-14-38-337Z-otherses-ccd82f.jpg'), p.token)).status, 403);
    assert.equal((await request(`/api/machines/test-node/sessions/${f.sid}/image?line=3&n=0&json=1`, p.token)).status, 403);
    const before = f.fa.calls.length;
    await request(send, p.token, { text: '', images: ['/tmp/uploads/a.png'] });
    const withImages = f.fa.calls.slice(before).find(x => x.method === 'sessions.send');
    if (withImages) assert.deepEqual(withImages.params.images, ['/tmp/uploads/a.png']);
    const respond = '/api/machines/test-node/permissions/approval-test/respond';
    assert.equal((await request(respond, p.token, { decision: 'allow' })).status, 409);
    assert.equal((await request(respond, p.token, { decision: 'allow_always', confirm: true })).status, 400);
    assert.equal((await request(respond, p.token, { decision: 'allow', confirm: true })).status, 200);
    const dialog = `/api/machines/test-node/sessions/${f.sid}/dialog`;
    assert.equal((await request(dialog, p.token, { dialogId: 'old', key: '1', confirm: true })).status, 409);
    assert.equal((await request(dialog, p.token, { dialogId: 'dialog-test', key: '1', confirm: true })).status, 200);
    const ro = await issue(true);
    const browser = await request('/api/devices/exchange', undefined, { code: ro.code, name: 'Browser', transport: 'cookie' });
    assert.equal(browser.status, 200);
    const body = await browser.json(); assert.equal(body.token, undefined);
    const cookie = browser.headers.get('set-cookie')!; assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=2592000/);
    const cookieHeader = { cookie: cookie.split(';')[0] };
    const panelCookie = f.db.createWebSession('synthetic browser');
    const both = { cookie: `${cookieHeader.cookie}; longhall_sid=${panelCookie}` };
    assert.equal((await request('/api/devices', undefined, undefined, both)).status, 200, 'panel login stays independent');
    assert.equal((await request('/api/devices', undefined, undefined, { ...both, 'x-longhall-client': 'device' })).status, 403, 'PWA never inherits panel admin');
    assert.equal((await request('/api/tree', undefined, undefined, cookieHeader)).status, 200);
    assert.equal((await request(send, undefined, { text: 'Forbidden' }, cookieHeader)).status, 403);
    assert.equal((await request(respond, undefined, { decision: 'deny', confirm: true }, cookieHeader)).status, 403);
    await admin(`/api/devices/${body.device.id}/revoke`, {});
    assert.equal((await request('/api/tree', undefined, undefined, cookieHeader)).status, 401);
    await admin(`/api/devices/${p.device.id}/revoke`, {});
    assert.equal((await request('/api/tree', p.token)).status, 401);
    assert.ok(f.db.auditList(100).some(a => a.actor === `device:${p.device.id}` && a.ok === 0));
    f.cfg.publicUrl = 'https://hub.example.com';
    const secure = await issue(true);
    const secureRes = await request('/api/devices/exchange', undefined, { code: secure.code, name: 'Secure browser', transport: 'cookie' });
    assert.match(secureRes.headers.get('set-cookie')!, /; Secure/);
  } finally { await f.close(); }
});

test('display settings (0.16.30): norse by default, read by devices, changed only in the web panel, audited', async () => {
  const f = await mobileFixture();
  const request = (path: string, token?: string, body?: unknown, extra: Record<string, string> = {}) => fetch(f.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.equal(deviceScope('GET', '/api/settings/display'), 'read');
    assert.equal(deviceScope('POST', '/api/settings/display'), null);
    const g = await (await request('/api/devices/pairing', MOBILE_TEST_TOKEN, { readonly: true })).json();
    const phone = await (await request('/api/devices/exchange', undefined, { code: g.code, name: 'Test phone' })).json();
    assert.equal((await (await request('/api/settings/display', phone.token)).json()).names, 'norse', 'the default');
    const web = { cookie: `longhall_sid=${f.db.createWebSession('synthetic panel display')}` };
    assert.equal((await request('/api/settings/display', phone.token, { names: 'english' })).status, 403, 'not from a device');
    assert.equal((await request('/api/settings/display', MOBILE_TEST_TOKEN, { names: 'english' })).status, 403, 'not with the admin bearer');
    assert.equal((await request('/api/settings/display', undefined, { names: 'klingon' }, web)).status, 400);
    const r = await (await request('/api/settings/display', undefined, { names: 'english' }, web)).json();
    assert.equal(r.names, 'english');
    assert.equal((await (await request('/api/settings/display', phone.token)).json()).names, 'english', 'the phone sees the change');
    assert.ok(f.db.auditList(50).some((a: any) => a.method === 'settings.display' && JSON.parse(String(a.params)).changed?.names?.now === 'english'));
  } finally { await f.close(); }
});

test('display settings (0.18.5): recent - rows of Recent, 3-30, 10 by default, changed alone without touching names, audited', async () => {
  const f = await mobileFixture();
  const request = (path: string, body?: unknown, extra: Record<string, string> = {}) => fetch(f.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const web = { cookie: `longhall_sid=${f.db.createWebSession('synthetic panel recent')}` };
    assert.equal((await (await request('/api/settings/display', undefined, web)).json()).recent, 10, 'the default');
    for (const bad of [2, 31, 7.5, '12', null]) assert.equal((await request('/api/settings/display', { recent: bad }, web)).status, 400, `rejects ${JSON.stringify(bad)}`);
    assert.equal((await request('/api/settings/display', {}, web)).status, 400, 'names or recent required');
    assert.equal((await request('/api/settings/display', { recent: 12 }, { authorization: `Bearer ${MOBILE_TEST_TOKEN}` })).status, 403, 'not with the admin bearer');
    await request('/api/settings/display', { names: 'english' }, web);
    const r = await (await request('/api/settings/display', { recent: 25 }, web)).json();
    assert.deepEqual([r.recent, r.names], [25, 'english'], 'names kept');
    const r2 = await (await request('/api/settings/display', { names: 'norse' }, web)).json();
    assert.deepEqual([r2.recent, r2.names], [25, 'norse'], 'recent kept');
    assert.equal((await (await request('/api/settings/display', { recent: 3 }, web)).json()).recent, 3, 'the lower bound');
    assert.equal((await (await request('/api/settings/display', { recent: 30 }, web)).json()).recent, 30, 'the upper bound');
    const a = f.db.auditList(50).map((x: any) => JSON.parse(String(x.params))).find((p: any) => p.changed?.recent?.now === 25);
    assert.deepEqual(a?.changed, { recent: { was: 10, now: 25 } }, 'audited with the change only');
  } finally { await f.close(); }
});

test('display settings (0.18.5): a stored value out of range or missing reads as 10', () => {
  assert.equal(displaySettingsOf(null).recent, 10);
  assert.equal(displaySettingsOf({ names: 'english' }).recent, 10, 'stored before 0.18.5');
  assert.equal(displaySettingsOf({ recent: 99 } as any).recent, 10);
  assert.equal(displaySettingsOf({ recent: 17 }).recent, 17);
});
