// 0.16.17: the team tool of the worker profile (session-bound token): peers, send, relay_get - nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleWorkerTool, WORKER_TOOLS } from '../src/worker.mjs';
import { LonghallApiError } from '../src/client.mjs';

const fakeClient = (answers: Record<string, any>) => {
  const reqs: any[] = [];
  return { reqs, async request(method: string, path: string, body?: any) { reqs.push({ method, path, body }); const a = answers[`${method} ${path}`]; if (a instanceof Error) throw a; return a; } };
};

test('team tool: one tool, peers / send / relay_get / relay mapped to the worker routes', async () => {
  assert.deepEqual(WORKER_TOOLS.map(t => t.name), ['team']);
  const c = fakeClient({
    'GET /api/worker/peers': { peers: [{ machine: 'mac', sessionId: 'aaaaaaaa-1', name: 'JARL', state: 'idle', orderId: null, role: 'jarl', why: 'coordinator' }] },
    'POST /api/worker/send': { queued: true, reason: 'the session has an open dialog' },
    'GET /api/worker/relays/r1': { relay: { id: 'r1' }, valid: true },
  });
  const peers = await handleWorkerTool('team', { action: 'peers' }, c);
  assert.match(peers.content[0].text, /JARL \[coordinator\] mac\/aaaaaaaa-1 - idle, role jarl/);
  const sent = await handleWorkerTool('team', { action: 'send', machine: 'mac', sessionId: 'aaaaaaaa-1', text: 'done' }, c);
  assert.match(sent.content[0].text, /^Queued for mac\/aaaaaaaa-1 .*do not resend/);
  assert.deepEqual(c.reqs[1].body, { machine: 'mac', sessionId: 'aaaaaaaa-1', text: 'done' });
  assert.match((await handleWorkerTool('team', { action: 'relay_get', relayId: 'r1' }, c)).content[0].text, /"valid":true/);
  assert.equal((await handleWorkerTool('team', { action: 'send', machine: 'mac' }, c)).isError, true);
  assert.equal((await handleWorkerTool('team', { action: 'create' }, c)).isError, true);
  assert.equal((await handleWorkerTool('sessions', { action: 'list' }, c)).isError, true);
  // 0.23.9: relay - the hub decides whether this session is the active coordinator
  const rc = fakeClient({ 'POST /api/worker/relay': { relay: { id: 'r9', delivery: 'delivered' } } });
  const fields = { machine: 'mac', sessionId: 'bbbbbbbb-2', quote: 'Go ahead.', subject: 'Fixture step', decidedAt: '2026-01-01T10:00:00Z', requestId: 'k1' };
  const relayed = await handleWorkerTool('team', { action: 'relay', ...fields }, rc);
  assert.match(relayed.content[0].text, /^Decision relay r9: delivered\. The target verifies it with relay_get/);
  assert.deepEqual(rc.reqs[0], { method: 'POST', path: '/api/worker/relay', body: fields });
  const missing = await handleWorkerTool('team', { action: 'relay', machine: 'mac', sessionId: 'bbbbbbbb-2' }, rc);
  assert.equal(missing.isError, true); assert.match(missing.content[0].text, /requires: quote, subject, decidedAt, requestId/);
  const notJarl = fakeClient({ 'POST /api/worker/relay': new LonghallApiError(403, 'FORBIDDEN', 'only the session chosen as the active Jarl in the panel can relay a user decision') });
  assert.match((await handleWorkerTool('team', { action: 'relay', ...fields }, notJarl)).content[0].text, /FORBIDDEN.*active Jarl/);
  const denied = fakeClient({ 'GET /api/worker/peers': new LonghallApiError(403, 'FORBIDDEN', 'the session of this worker token is not running') });
  const r = await handleWorkerTool('team', { action: 'peers' }, denied);
  assert.equal(r.isError, true); assert.match(r.content[0].text, /FORBIDDEN/);
});
