// 0.26.25: the hub counts what each agent sends through its connection (per answered method and per notification).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentConnection } from '../src/agentconn.mjs';

test('0.26.25 agent traffic: answers count under their method, notifications under "event <method>", taking resets', () => {
  const c = new AgentConnection({ name: 'mac', type: 'local', socket: '/nonexistent.sock' } as any, { reconnectMinMs: 60_000, reconnectMaxMs: 60_000 });
  const any = c as any;
  // two pending calls answered, one unknown id (not counted), one notification
  for (const [id, method] of [[1, 'sessions.list'], [2, 'limits.probe']] as const) any.pending.set(id, { resolve: () => {}, reject: () => {}, timer: setTimeout(() => {}, 0), method });
  const big = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { x: 'a'.repeat(5000) } });
  any.onLine(big);
  any.onLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: {} }));
  any.onLine(JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} }));
  any.onLine(JSON.stringify({ jsonrpc: '2.0', method: 'session.update', params: { a: 1 } }));
  const t = c.takeTraffic(Date.now());
  assert.deepEqual(t.top.map(x => [x.key, x.n]), [['sessions.list', 1], ['event session.update', 1], ['limits.probe', 1]]);
  assert.equal(t.top[0].bytes, Buffer.byteLength(big) + 1);
  assert.equal(t.total, t.top.reduce((s, x) => s + x.bytes, 0));
  assert.deepEqual(c.takeTraffic().top, []);
  c.stop();
});
