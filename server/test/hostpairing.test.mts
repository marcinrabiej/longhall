import test from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/db.mjs';
import { Devices, PAIR_TTL } from '../src/devices.mjs';
import { HostPairing, hostTokenName } from '../src/hostpairing.mjs';

const identity = { name: 'test-peer', installId: '11111111-1111-1111-1111-111111111111' };

test('host and device codes share storage but cannot cross purposes', () => {
  const db = new Db(':memory:'); const hosts = new HostPairing(db); const devices = new Devices(db);
  try {
    const host = hosts.issue({ ...identity, mcp: true });
    assert.throws(() => devices.exchange({ code: host.code, name: 'Phone' }), /invalid/);
    const device = devices.issue(false, 'test');
    assert.throws(() => hosts.exchange({ ...identity, code: device.code }), /invalid/);
    assert.ok(devices.exchange({ code: device.code, name: 'Phone' }).token.startsWith('lhd_'));
    const result = hosts.exchange({ ...identity, code: host.code });
    assert.ok(result.token.startsWith('lhs_'));
    assert.equal(devices.authenticate(result.token), null);
    assert.deepEqual(db.serviceToken(result.token)?.scopes, ['read', 'sessions', 'orders', 'propose']);
  } finally { db.close(); }
});

test('host grant fixes permissions and identity, replay/expiry cannot rotate a token', () => {
  const db = new Db(':memory:'); const h = new HostPairing(db);
  try {
    const grant = h.issue({ ...identity, mcp: false }, 'test', 1000);
    assert.throws(() => h.exchange({ ...identity, name: 'other-host', code: grant.code }, 'test', 1001), /another installation/);
    const result = h.exchange({ ...identity, code: grant.code, mcp: true, scopes: ['relay', 'admin'] } as any, 'test', 1002);
    assert.deepEqual(result.scopes, ['read']);
    assert.equal(result.tokenName, hostTokenName(identity.installId));
    assert.throws(() => h.exchange({ ...identity, code: grant.code }, 'test', 1003), /already used/);
    const expired = h.issue({ ...identity, mcp: true }, 'test', 2000);
    assert.throws(() => h.exchange({ ...identity, code: expired.code }, 'test', 2000 + PAIR_TTL), /expired/);
    assert.deepEqual(db.serviceToken(result.token)?.scopes, ['read']);
  } finally { db.close(); }
});

test('failed token provisioning rolls back code consumption and audit writes', () => {
  const db = new Db(':memory:'); const h = new HostPairing(db);
  try {
    const grant = h.issue({ ...identity, mcp: true });
    const create = db.createServiceToken.bind(db);
    db.createServiceToken = () => { throw new Error('test storage failure'); };
    assert.throws(() => h.exchange({ ...identity, code: grant.code }), /storage failure/);
    assert.ok(!db.auditList(100).some(r => r.method === 'host.pairing.exchange'));
    db.createServiceToken = create;
    assert.ok(h.exchange({ ...identity, code: grant.code }).token);
  } finally { db.close(); }
});

test('database and audit never store plaintext codes or service tokens', () => {
  const db = new Db(':memory:'); const h = new HostPairing(db);
  try {
    const grant = h.issue({ ...identity, mcp: true });
    assert.ok(!JSON.stringify(db.db.prepare('select * from pairing_codes').all()).includes(grant.code));
    const result = h.exchange({ ...identity, code: grant.code });
    const stored = JSON.stringify([db.db.prepare('select * from service_tokens').all(), db.auditList(100)]);
    assert.ok(!stored.includes(grant.code)); assert.ok(!stored.includes(result.token));
    db.revokeServiceToken(result.tokenName);
    assert.equal(db.serviceToken(result.token), null);
  } finally { db.close(); }
});

test('invalid grants and malformed exchanges fail before issuing credentials', () => {
  const db = new Db(':memory:'); const h = new HostPairing(db);
  try {
    for (const value of [undefined, 'true', 1]) assert.throws(() => h.issue({ ...identity, mcp: value } as any), /explicitly/);
    assert.throws(() => h.issue({ ...identity, name: '../host', mcp: false }), /Invalid/);
    assert.throws(() => h.exchange({ ...identity, code: 'invalid' }), /invalid/);
    assert.deepEqual(db.serviceTokens(), []);
  } finally { db.close(); }
});
