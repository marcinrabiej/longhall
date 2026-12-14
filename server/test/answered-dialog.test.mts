// 0.26.21: an answered request's terminal dialog stayed in the hub's cached session until the next list: the tree had
// no request but a dialog for a moment and the phone showed the answered question again. A decision clears the
// session's dialog at once; a resolution that is not a decision (timeout, cancelled) leaves it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 5000, what = 'condition') {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (pred()) return; await sleep(20); }
  throw new Error(`${what}: not met in time`);
}

let fa: FakeAgent, db: Db, hub: Hub;
const DIALOG = { kind: 'question', id: 'd1', baseId: 'd1', question: 'Send the mail?', text: '', options: [{ key: '1', label: 'Send' }], rows: [], keys: [], footer: null };
before(async () => {
  fa = new FakeAgent();
  await fa.start();
  db = new Db(':memory:');
  hub = new Hub({ machines: [{ name: 'fake', type: 'local', socket: fa.sock }], pollMs: 1e9 } as any, db, { reconnectMinMs: 50 });
  hub.start();
  await until(() => hub.get('fake').conn.status === 'online' && hub.get('fake').sessionsAt !== null);
});
after(async () => { hub.stop(); await fa.stop(); fa.cleanup(); db.close(); });

const sid = () => fa.sessions[0].sessionId;
const node = (machine: any) => machine.dirs.flatMap((d: any) => d.sessions).find((s: any) => s.sessionId === sid());

/** a pending request whose dialog is on the session's screen; then `resolved` is delivered; the first machine snapshot after it */
async function resolve(resolved: any) {
  const req = { id: 'p-' + Math.random().toString(36).slice(2), sessionId: sid(), event: 'PermissionRequest', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Send the mail?', options: [{ label: 'Send' }] }] }, suggestions: [], createdAt: 'x', expiresAt: 'y' };
  fa.sessions[0] = { ...fa.sessions[0], state: 'permission', dialog: DIALOG, expiredRequest: null, dialogLead: null };
  fa.perms = [req];
  await hub.refresh('fake');
  const before = hub.tree()[0];
  assert.equal(before.permissions.length, 1);
  assert.equal(node(before).dialog?.id, 'd1');
  const events: any[] = [];
  const on = (e: any) => events.push(e);
  hub.on('event', on);
  fa.perms = [];
  fa.notify('permission.resolved', { id: req.id, sessionId: sid(), ...resolved });
  await until(() => events.some(e => e.type === 'machine'), 5000, 'machine snapshot');
  hub.off('event', on);
  const i = events.findIndex(e => e.type === 'permission.resolved');
  assert.ok(i >= 0 && events.findIndex(e => e.type === 'machine') > i);
  return { snapshot: events.find(e => e.type === 'machine').machine, tree: hub.tree()[0] };
}

test('a decision: the tree has neither the request nor the session dialog from the first snapshot', async () => {
  const { snapshot, tree } = await resolve({ decision: 'allow', by: 'cli' });
  for (const m of [snapshot, tree]) {
    assert.equal(m.permissions.length, 0);
    assert.equal(node(m).dialog, null);
    assert.equal(node(m).expiredRequest, null);
  }
  // the agent's next list wins: a dialog that really stays comes back
  await hub.refresh('fake');
  assert.equal(node(hub.tree()[0]).dialog?.id, 'd1');
});

test('not a decision (timeout): the dialog stays', async () => {
  const { snapshot, tree } = await resolve({ decision: 'timeout', by: 'timeout' });
  for (const m of [snapshot, tree]) {
    assert.equal(m.permissions.length, 0);
    assert.equal(node(m).dialog?.id, 'd1');
  }
});
