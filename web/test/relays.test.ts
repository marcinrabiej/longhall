import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relayStatus, relayPath } from '../src/relays.ts';
import type { DecisionRelay } from '../src/relays.ts';

test('decision status never displays pending, uncertain or revoked records as delivered', () => {
  const r = { delivery: 'pending', revokedAt: null } as DecisionRelay;
  assert.match(relayStatus(r), /not authorization/);
  assert.match(relayStatus({ ...r, delivery: 'uncertain' }), /not authorization/);
  assert.equal(relayStatus({ ...r, delivery: 'delivered' }), 'Delivered');
  assert.equal(relayStatus({ ...r, delivery: 'delivered', revokedAt: '2026-01-01T10:00:00Z' }), 'Revoked');
  assert.equal(relayPath('audit/id?'), '/api/relays/audit%2Fid%3F');
});
