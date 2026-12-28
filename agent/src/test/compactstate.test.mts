import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'longhall-compact-state-'));
process.env.LONGHALL_STATE_DIR = join(root, 'state');
process.env.LONGHALL_CONFIG_DIR = join(root, 'config');
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
const { Agent } = await import('../server.mjs');
const agent = new Agent({ name: 'sample', directories: [root], claudePath: '/bin/echo', tmuxPath: join(root, 'no-tmux'), nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/stub', rolesDir: join(root, 'builtins'), roleMode: 'append' } as any);

const sid = 'b7d1c0de-0000-4000-8000-000000000001';
const hook = (event: string, payload: Record<string, unknown> = {}) => agent.dispatch(null, 'hook.event', { event, payload: { session_id: sid, cwd: root, ...payload } });
const state = () => (agent as any).states.get(sid);

test('a compaction keeps the state of the session: working inside a turn, idle between turns', async () => {
  await hook('SessionStart', { source: 'startup' });
  const startedAt = state().startedAt;
  assert.equal(state().state, 'idle');
  await hook('UserPromptSubmit', { prompt: 'Run the checks' });
  assert.equal(state().state, 'working');
  await hook('SessionStart', { source: 'compact' });
  assert.equal(state().state, 'working');
  assert.equal(state().startedAt, startedAt);
  await hook('Stop');
  assert.equal(state().state, 'idle');
  await hook('SessionStart', { source: 'compact' });
  assert.equal(state().state, 'idle');
  await hook('UserPromptSubmit', { prompt: 'Next' });
  await hook('SessionStart', { source: 'clear' });
  assert.equal(state().state, 'idle');
});
