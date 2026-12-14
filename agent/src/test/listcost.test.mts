// 0.26.23: session list cost - reads share the hub's list, cached recipes, a transcript index, an async process list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-listcost-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
mkdirSync(join(dir, 'claude', 'projects'), { recursive: true });
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], codex: { enabled: false }, antigravity: { enabled: false } }));
const { Agent } = await import('../server.mjs');
const { findTranscript } = await import('../transcript.mjs');
const { listProcesses, listProcessesAsync } = await import('../proc.mjs');

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const HUB = { tools: ['claude', 'codex', 'antigravity'] };
const X = '11111111-1111-4111-8111-111111111111';
const Y = '22222222-2222-4222-8222-222222222222';

/** An agent whose inventory is a fake that counts its builds (no tmux, processes or real transcripts). */
function fakeAgent() {
  const a: any = new Agent();
  a.log = () => {};
  const t = join(dir, `${X}.jsonl`);
  writeFileSync(t, JSON.stringify({ type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'hello' } }) + '\n');
  const info = (sessionId: string) => ({ sessionId, name: null, cwd: dir, kind: 'interactive', managed: false, tmux: null, pid: null, state: 'idle', stateSource: 'transcript', model: null, effort: null, permissionMode: null, lastActivity: null, transcriptPath: t, recipe: null, tool: 'claude' });
  const builds: any[] = [];
  // the hub's list (no `all`) holds X only; the all:true list also the old session Y
  a.listSessions = async (p: any = {}) => { builds.push(p); return p.all ? [info(X), info(Y)] : [info(X)]; };
  return { a, builds };
}

test('resolveRead: a history read is served by the hub-key list (older than 1 s) without a second build', async () => {
  const { a, builds } = fakeAgent();
  await a.listShared(HUB);
  assert.equal(builds.length, 1);
  for (const e of a.sharedLists.values()) e.at -= 1500; // the phone reads 1.5 s after the hub's poll
  const h = await a.dispatch(null, 'sessions.history', { sessionId: X, limit: 120 });
  assert.equal(h.sessionId, X);
  assert.equal(h.entries.length, 1);
  await a.dispatch(null, 'sessions.usage', { sessionId: X });
  assert.equal(builds.length, 1, 'no inventory built for history / usage');
  // the copy handed out is not the shared list's object
  const s = await a.resolveRead(X, 3000);
  s.name = 'changed';
  assert.equal((await a.resolveRead(X, 3000)).name, null);
  // older than READ_SHARE_MS: built again
  for (const e of a.sharedLists.values()) e.at -= 2000;
  await a.dispatch(null, 'sessions.history', { sessionId: X });
  assert.equal(builds.length, 2);
  assert.deepEqual(builds[1], { all: true });
});

test('resolveRead: live-state reads (get, dialog) accept any list key but keep the 1 s freshness', async () => {
  const { a, builds } = fakeAgent();
  await a.listShared(HUB);
  assert.equal((await a.dispatch(null, 'sessions.get', { sessionId: X })).sessionId, X);
  assert.equal(builds.length, 1, 'a hub list younger than 1 s serves sessions.get');
  for (const e of a.sharedLists.values()) e.at -= 1500;
  await a.dispatch(null, 'sessions.get', { sessionId: X });
  assert.equal(builds.length, 2, 'older than 1 s: a fresh all:true list, as before');
  assert.deepEqual(builds[1], { all: true });
});

test('resolveRead: a session missing from the hub list still resolves (all:true list)', async () => {
  const { a, builds } = fakeAgent();
  await a.listShared(HUB);
  const h = await a.dispatch(null, 'sessions.history', { sessionId: Y });
  assert.equal(h.sessionId, Y);
  assert.deepEqual(builds, [HUB, { all: true }]);
  // only the exact id comes from another key's list: a prefix goes the old way (all:true list, here shared now)
  assert.equal((await a.resolveRead(Y.slice(0, 8), 3000)).sessionId, Y);
  assert.equal(builds.length, 2);
});

test('resolve: fresh and write paths do not take the hub list', async () => {
  const { a, builds } = fakeAgent();
  await a.listShared(HUB);
  await a.resolve(X, true);
  assert.deepEqual(builds, [HUB, { all: true }], 'fresh builds a list');
  await a.resolve(X, true);
  assert.equal(builds.length, 3, 'fresh builds again even with a shared all:true list');
  a.sharedLists.clear();
  await a.listShared(HUB);
  // a write (interrupt): resolve as before - the shared all:true list or a fresh one, never the hub key's
  await a.dispatch(null, 'sessions.interrupt', { sessionId: X }).catch(() => {});
  assert.deepEqual(builds.slice(4), [{ all: true }]);
});

test('recipes: parsed once while unchanged; a changed file is read again, a removed one disappears', async () => {
  const a: any = new Agent();
  a.log = () => {};
  const now = new Date().toISOString();
  a.saveRecipe({ sessionId: X, cwd: '/tmp/lh-x', name: 'one', model: 'haiku', createdAt: now });
  a.saveRecipe({ sessionId: Y, cwd: '/tmp/lh-y', name: 'old', model: 'haiku', createdAt: now });
  const list = async (): Promise<Map<string, any>> => new Map((await a.listClaudeSessions({ all: true }, { procs: new Map(), panes: [] })).map((s: any) => [s.sessionId, s]));
  assert.equal((await list()).get(X)?.name, 'one');
  // the caller's copy: changing it changes neither the cache nor the next list
  const r = a.loadRecipe(X);
  r.name = 'mutated';
  assert.equal(a.loadRecipe(X).name, 'one');
  assert.notEqual(a.loadRecipe(X), a.loadRecipe(X));
  // rewritten in place, same size (another mtime)
  const path = a.recipePath(X);
  writeFileSync(path, JSON.stringify({ ...a.loadRecipe(X), name: 'two' }, null, 2));
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  assert.equal((await list()).get(X)?.name, 'two');
  // saveRecipe (a new file renamed in place)
  a.saveRecipe({ ...a.loadRecipe(X), name: 'three' });
  assert.equal((await list()).get(X)?.name, 'three');
  assert.equal(a.loadRecipe(X).name, 'three');
  // removed
  unlinkSync(a.recipePath(Y));
  const l = await list();
  assert.equal(l.has(Y), false);
  assert.equal(a.loadRecipe(Y), null);
  assert.equal(a.recipeCache.has(Y), false);
});

test('findTranscript: a transcript outside the cwd directory is found, also one created after a miss', async () => {
  const root = join(dir, 'claude', 'projects');
  const id = '33333333-3333-4333-8333-333333333333';
  mkdirSync(join(root, '-other'), { recursive: true });
  assert.equal(findTranscript(id, '/nowhere'), null);
  writeFileSync(join(root, '-other', `${id}.jsonl`), '{}\n');
  await sleep(1100); // the index looks at the directories at most once a second
  assert.equal(findTranscript(id, '/nowhere'), join(root, '-other', `${id}.jsonl`));
  // a new project directory
  const id2 = '44444444-4444-4444-8444-444444444444';
  mkdirSync(join(root, '-new'));
  writeFileSync(join(root, '-new', `${id2}.jsonl`), '{}\n');
  await sleep(1100);
  assert.equal(findTranscript(id2), join(root, '-new', `${id2}.jsonl`));
  // removed: not returned
  unlinkSync(join(root, '-new', `${id2}.jsonl`));
  assert.equal(findTranscript(id2), null);
});

test('listProcessesAsync: the same list as ps, shared with the synchronous callers', async () => {
  const a = await listProcessesAsync(true);
  assert.ok(a.has(process.pid), 'this process is listed');
  assert.equal(listProcesses(), a, 'the synchronous call within the share window gets the same map');
  assert.equal(await listProcessesAsync(), a);
  const [b, c] = await Promise.all([listProcessesAsync(true), listProcessesAsync(true)]);
  assert.equal(b, c, 'concurrent asks share one ps');
});
