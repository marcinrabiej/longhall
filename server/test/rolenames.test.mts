// 0.16.30: the role's persona and function from the agent reach the tree node; no role = nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDirs } from '../src/tree.mjs';

const sess = (extra: any) => ({ sessionId: 'c-1', tool: 'claude', name: 'x', cwd: '/home/dev/app', state: 'idle', pid: 42, tmux: { session: 'longhall-x', window: 0, pane: '%1' }, managed: true, ...extra });
const node = (s: any) => buildDirs([{ path: '/home/dev/app', name: 'app' }], [sess(s)], [])[0].sessions[0];

test('role persona and function: passed with the role, null when unset, without a role or from an older agent', () => {
  const n = node({ recipe: { role: 'builder' }, rolePersona: 'Sindri', roleTitle: 'Builder' });
  assert.deepEqual([n.role, n.rolePersona, n.roleTitle], ['builder', 'Sindri', 'Builder']);
  assert.deepEqual([node({ recipe: { role: 'assistant' }, rolePersona: null, roleTitle: null }).rolePersona], [null]);
  assert.deepEqual([node({ recipe: { role: 'builder' } }).rolePersona, node({ recipe: { role: 'builder' } }).roleTitle], [null, null], 'older agent');
  assert.equal(node({ recipe: null, rolePersona: 'Sindri' }).rolePersona, null, 'no role, no persona');
});
