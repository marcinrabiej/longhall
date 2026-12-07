import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentRestarts, sessionNaming, sessionTakeover, sessionWaiting, waitingItems } from '../src/sessionPresentation.ts';
import type { MachineNode, SessionNode } from '../src/types.ts';

for (const tool of ['claude', 'codex', 'antigravity'] as const) {
  test(`${tool}: naming and waiting follow the same session state`, () => {
    const s = { tool, sessionId: 'test', state: 'idle', managed: false, writable: false, pid: 1, tmux: { session: 'external' }, openFormIds: ['form'] } as SessionNode;
    const m = { name: 'box', status: 'online', info: { features: ['session-takeover', 'takeover', 'codex-rename'] }, permissions: [], dirs: [{ sessions: [s] }] } as unknown as MachineNode;
    assert.equal(sessionNaming(m, s), 'label');
    assert.ok(sessionTakeover(m, s));
    assert.equal(sessionNaming(m, { ...s, managed: true, writable: true }), 'native');
    assert.equal(sessionWaiting(s).count, 1);
    assert.equal(waitingItems([m])[0]?.asyncForm, true);
    assert.equal(sessionWaiting({ ...s, pending: 1, dialog: {}, openFormIds: [] }).count, 1);
    assert.equal(sessionWaiting({ ...s, state: 'ended' }).count, 0);
    assert.deepEqual(waitingItems([{ ...m, status: 'offline' }]), []);
  });
}

test('a restart takes precedence over working and native and async questions for that thread only', () => {
  const session = { sessionId: 'one', tool: 'codex', state: 'working', pending: 1, openFormIds: ['form'], codex: { restarting: false } } as SessionNode;
  const other = { ...session, sessionId: 'two' };
  const machine = { name: 'mac', status: 'online', permissions: [{ sessionId: 'one' }, { sessionId: 'two' }], dirs: [{ sessions: [session, other] }] } as MachineNode;
  const projected = presentRestarts(machine, new Set(['mac/one']));
  assert.equal(projected.dirs[0].sessions[0].state, 'restarting');
  assert.equal(projected.dirs[0].sessions[1], other);
  assert.deepEqual(waitingItems([projected]).map(i => i.sessionId), ['two', 'two']);
  assert.equal(presentRestarts(machine, new Set(['other/one'])), machine);
  assert.equal(machine.dirs[0].sessions[0].state, 'working');
  assert.equal(machine.permissions.length, 2);
  session.codex!.restarting = true;
  assert.equal(presentRestarts(machine).dirs[0].sessions[0].state, 'restarting');
  const offline = { ...machine, status: 'offline', stale: true };
  assert.equal(presentRestarts(offline), offline);
});
