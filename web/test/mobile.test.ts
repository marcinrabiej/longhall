import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pairingCode, waitingOf } from '../src/mobile/model.ts';
const origin = 'https://hub.example.com', code = 'A'.repeat(43);
test('pairing: raw code, PWA link and native link; reject wrong hubs and malformed links', () => {
  assert.equal(pairingCode(code, origin), code);
  assert.equal(pairingCode(`${origin}/pair#code=${code}`, origin), code);
  assert.equal(pairingCode(`longhall://pair?url=${encodeURIComponent(origin)}&code=${code}`, origin), code);
  for (const input of ['bad', `https://other.example.com/pair#code=${code}`, `longhall://other?url=${origin}&code=${code}`, `longhall://pair?url=https://other.example.com&code=${code}`]) assert.throws(() => pairingCode(input, origin));
});
test('Waiting for you includes fallback dialogs without duplicating live requests, including offline state', () => {
  const tree: any = [{ name: 'test-node', status: 'offline', stale: true, permissions: [{ id: 'p', sessionId: 's1' }], dirs: [{ sessions: [{ sessionId: 's1', dialog: {} }, { sessionId: 's2', dialog: {} }, { sessionId: 's3' }] }] }];
  const result = waitingOf(tree);
  assert.equal(result.count, 2); assert.equal(result.dialogs[0].session.sessionId, 's2'); assert.equal(result.requests[0].online, false);
});

test('native pairing requires HTTPS and extracts a hub only from valid pairing links', async () => {
  const { nativePairing } = await import('../src/mobile/model.ts');
  assert.deepEqual(nativePairing(`longhall://pair?url=${encodeURIComponent(origin)}&code=${code}`, ''), { hubUrl: origin, code });
  assert.deepEqual(nativePairing(`${origin}/pair#code=${code}`, ''), { hubUrl: origin, code });
  assert.deepEqual(nativePairing(code, origin + '/'), { hubUrl: origin, code });
  for (const bad of ['http://hub.example.com', 'https://u:p@hub.example.com', 'https://hub.example.com/base', 'https://hub.example.com?token=x']) assert.throws(() => nativePairing(code, bad));
  for (const authority of ['wrong', 'pair/', 'u@pair', 'pair:443']) assert.throws(() => nativePairing(`longhall://${authority}?url=${origin}&code=${code}`, ''));
  assert.throws(() => nativePairing(`longhall://pair?url=${origin}&code=${code}#extra`, ''));
});
