import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleTool } from '../src/tools.mjs';
import { LonghallApiError } from '../src/client.mjs';

test('relay MCP uses dedicated HTTP action and preserves literal quote and retry key', async () => {
  const calls: any[] = [];
  const c = { request: async (...args: any[]) => { calls.push(args); return { relay: { id: 'audit-001', delivery: 'delivered' } }; } };
  const a = { action: 'relay', machine: 'node-a', sessionId: 'worker-001', quote: '  Proceed with "fixture".\nOnly version 2.  ', subject: 'Release fixture version 2', decidedAt: '2026-01-01T12:00:00Z', requestId: 'request-001' };
  const r = await handleTool('sessions', a, c);
  assert.ok(!r.isError);
  assert.deepEqual(calls, [['POST', '/api/machines/node-a/sessions/worker-001/relay', { quote: a.quote, subject: a.subject, decidedAt: a.decidedAt, requestId: a.requestId }]]);
  calls.length = 0;
  assert.equal((await handleTool('sessions', { ...a, requestId: undefined }, c)).isError, true);
  assert.equal(calls.length, 0);
  const denied = { request: async () => { throw new LonghallApiError(403, 'FORBIDDEN', 'relay requires a bound coordinator token'); } };
  assert.equal((await handleTool('sessions', a, denied)).isError, true);
});

test('relay_get is read-only, requires expected target and preserves verification result', async () => {
  const calls: any[] = [];
  const c = { request: async (...args: any[]) => { calls.push(args); return { valid: false, relay: { id: 'audit-001', revokedAt: '2026-01-01T12:01:00Z', quote: 'Proceed' } }; } };
  const a = { action: 'relay_get', machine: 'node-a', sessionId: 'worker-001', relayId: 'audit-001' };
  const r = await handleTool('sessions', a, c);
  assert.ok(!r.isError);
  assert.deepEqual(calls, [['GET', '/api/relays/audit-001?machine=node-a&sessionId=worker-001']]);
  assert.match(JSON.stringify(r), /false/);
  assert.equal((await handleTool('sessions', { action: 'relay_get', relayId: 'audit-001' }, c)).isError, true);
});

test('relay_get returns the complete escaped quote beyond the ordinary tool output cap', async () => {
  const quote = '\n"\\'.repeat(5000);
  const record = { valid: true, relay: { quote, subject: 'Fixture only', revokedAt: null } };
  const c = { request: async () => record };
  const result = await handleTool('sessions', { action: 'relay_get', machine: 'node-a', sessionId: 'worker-001', relayId: 'audit-001' }, c);
  const text = result.content[0].text;
  assert.ok(text.length > 20000);
  assert.deepEqual(JSON.parse(text.slice(text.indexOf('\n\n') + 2)), record);
});
