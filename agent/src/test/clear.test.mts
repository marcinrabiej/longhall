// /clear in a managed session (0.7.0): the recipe moves to the new sessionId of the same process (pid sessionId change).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-clear-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [] }));
const { Agent } = await import('../server.mjs');

test('followClear: the recipe moves only on a sessionId change of the same process; sessions without a recipe and superseded ones unchanged', () => {
  const a = new Agent();
  a.log = () => {};
  a.saveRecipe({ cwd: '/home/t/longhall-test', name: 'test-clear', model: 'haiku', sessionId: 'old-1', tmux: { session: 'longhall-test-clear', window: 0, pane: '%205' } });
  // first read of the process (no previous sessionId) or the same sessionId - nothing
  a.followClear('old-1', undefined);
  a.followClear('old-1', 'old-1');
  assert.equal(a.loadRecipe('old-1')?.supersededBy, undefined);
  // /clear: same pid, new sessionId
  a.followClear('new-1', 'old-1');
  const n = a.loadRecipe('new-1');
  assert.equal(n?.clearedFrom, 'old-1');
  assert.equal(n?.model, 'haiku');
  assert.equal(n?.tmux?.pane, '%205');
  assert.equal(a.loadRecipe('old-1')?.supersededBy, 'new-1');
  // a second /clear moves on
  a.followClear('new-2', 'new-1');
  assert.equal(a.loadRecipe('new-2')?.clearedFrom, 'new-1');
  // a superseded recipe does not move twice; a process without a recipe (unmanaged session) - nothing
  a.followClear('zz', 'old-1');
  assert.equal(a.loadRecipe('zz'), null);
  a.followClear('u2', 'unmanaged-1');
  assert.equal(a.loadRecipe('u2'), null);
});
