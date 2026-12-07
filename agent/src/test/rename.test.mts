// 0.14.0: /clear from the panel (sessions.clear) follows the process into its new conversation, the "name this
// session" prompt state (clearedInfo), naming with Claude Code's /rename (sessions.rename) through the send path on a
// fake tmux, sub-project detection and directory aliases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'longhall-rename-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
const REG = join(dir, 'claude', 'sessions');
mkdirSync(REG, { recursive: true });
const PID = process.pid;

// fake tmux: the screen is an input box with the pasted text; Enter after "/clear" gives the process a new sessionId
// in the registry, Enter after "/rename X" writes the name to the registry and shows Claude Code's confirmation
const fake = join(dir, 'tmux.mjs');
writeFileSync(fake, `#!${process.execPath}
import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
const D = ${JSON.stringify(dir)};
const a = process.argv.slice(2);
const rd = f => existsSync(D + '/' + f) ? readFileSync(D + '/' + f, 'utf8') : '';
appendFileSync(D + '/log', JSON.stringify(a) + '\\n');
const rule = '─'.repeat(60);
const box = t => 'history\\n' + rule + ' session ─\\n❯\\u00a0' + t + '\\n' + rule + '\\n  ⏸ manual mode on';
if (a[0] === 'capture-pane') { process.stdout.write(rd('screen')); process.exit(0); }
if (a[0] === 'list-panes') process.exit(0);
if (a[0] === 'load-buffer') { writeFileSync(D + '/buf', readFileSync(0, 'utf8')); process.exit(0); }
if (a[0] === 'paste-buffer') { writeFileSync(D + '/screen', box(rd('buf'))); process.exit(0); }
if (a[0] === 'send-keys') {
  const k = a[a.length - 1];
  if (k === 'C-k' || k === 'C-u') writeFileSync(D + '/screen', box(''));
  if (k === 'Enter') {
    const b = rd('buf');
    const reg = ${JSON.stringify(REG)} + '/' + ${PID} + '.json';
    if (b === '/clear') writeFileSync(reg, JSON.stringify({ pid: ${PID}, sessionId: 'new-1', cwd: '/w/app' }));
    const m = /^\\/rename (.+)$/.exec(b);
    if (m) writeFileSync(reg, JSON.stringify({ pid: ${PID}, sessionId: 's-1', name: m[1] }));
    writeFileSync(D + '/screen', (m ? '⎿  Session renamed to: ' + m[1] + '\\n' : '') + box(''));
  }
  process.exit(0);
}
process.exit(0);
`);
chmodSync(fake, 0o755);
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: fake }));
const rule = '─'.repeat(60);
const box = (t: string) => `history\n${rule} session ─\n❯ ${t}\n${rule}\n  ⏸ manual mode on`;

const { Agent, clearedInfo, sanitizeName } = await import('../server.mjs');
const { ProjectMarkers, dirAliases } = await import('../projects.mjs');

function setup(state = 'idle', recipe: any = { cwd: '/w/app', name: 'EA - old work', sessionId: 's-1', tmux: { session: 'longhall-ea-old-work', window: 0, pane: '%1' } }) {
  for (const f of ['log', 'buf']) writeFileSync(join(dir, f), '');
  writeFileSync(join(dir, 'screen'), box(''));
  writeFileSync(join(REG, `${PID}.json`), JSON.stringify({ pid: PID, sessionId: 's-1', cwd: '/w/app' }));
  const a = new Agent();
  a.log = () => {};
  if (recipe) a.saveRecipe(recipe);
  const sess = { sessionId: 's-1', name: recipe?.name ?? 'x', cwd: '/w/app', kind: 'interactive', managed: !!recipe, tmux: { session: 'longhall-ea-old-work', window: 0, pane: '%1' }, pid: PID, state, stateSource: 'hook', model: null, effort: null, permissionMode: 'default', lastActivity: null, transcriptPath: null, recipe: recipe ? a.loadRecipe('s-1') : null, tool: 'claude' };
  (a as any).resolve = async () => sess;
  return a;
}
const log = () => readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));

test('sessions.clear: /clear through the send path, the recipe moves to the new conversation and asks for a name', async () => {
  const a = setup();
  const r = await a.sessionsClear({ sessionId: 's-1' });
  assert.equal(r.newSessionId, 'new-1');
  assert.equal(readFileSync(join(dir, 'buf'), 'utf8'), '/clear');
  const n = a.loadRecipe('new-1')!;
  assert.equal(n.clearedFrom, 's-1');
  assert.ok(n.clearedAt);
  assert.equal(n.clearNamedAt, null);
  assert.equal(a.loadRecipe('s-1')?.supersededBy, 'new-1');
  assert.deepEqual(clearedInfo(n, undefined, true, Date.now()), { from: 's-1', at: n.clearedAt, pending: true });
  await assert.rejects(setup('working').sessionsClear({ sessionId: 's-1' }), /only when idle/);
});

test('clearedInfo: hooks source "clear" without a recipe, answered, expired after a day, ended process', () => {
  const now = Date.parse('2026-11-03T12:00:00Z');
  const hs: any = { sessionId: 'u', source: 'clear', startedAt: '2026-11-03T11:00:00Z', stateAt: '2026-11-03T11:00:00Z', clearedAt: '2026-11-03T11:00:00Z' };
  assert.deepEqual(clearedInfo(null, hs, true, now), { from: null, at: '2026-11-03T11:00:00Z', pending: true });
  // cleared before the upgrade (no clearedAt): no prompt
  assert.equal(clearedInfo(null, { ...hs, clearedAt: undefined }, true, now), null);
  assert.deepEqual(clearedInfo({ cwd: '/w', name: 'x', clearedFrom: 'a', updatedAt: '2026-11-03T11:59:00Z' } as any, undefined, true, now), { from: 'a', at: null, pending: false });
  assert.equal(clearedInfo(null, { ...hs, clearAck: '2026-11-03T11:30:00Z' }, true, now)?.pending, false);
  assert.equal(clearedInfo(null, hs, true, now + 25 * 3600e3)?.pending, false);
  assert.equal(clearedInfo(null, hs, false, now)?.pending, false);
  assert.equal(clearedInfo(null, { ...hs, source: 'startup', clearedAt: undefined }, true, now), null);
  assert.equal(clearedInfo({ cwd: '/w', name: 'x', clearedFrom: 'a', clearedAt: '2026-11-03T11:00:00Z', clearNamedAt: '2026-11-03T11:01:00Z' } as any, undefined, true, now)?.pending, false);
});

test('sessions.rename: /rename <name> in a live session (verified in the registry), recipe name and prompt answered; dismiss keeps the name', async () => {
  const a = setup();
  const r = await a.sessionsRename({ sessionId: 's-1', name: '  Support\ttickets \n triage ' });
  assert.equal(r.name, 'Support tickets triage');
  assert.equal(r.verified, true);
  assert.equal(r.applied, 'rename');
  assert.equal(readFileSync(join(dir, 'buf'), 'utf8'), '/rename Support tickets triage');
  const rec = a.loadRecipe('s-1')!;
  assert.equal(rec.name, 'Support tickets triage');
  assert.ok(rec.clearNamedAt);
  assert.ok(log().some(x => x[0] === 'send-keys' && x[x.length - 1] === 'Enter'));
  // dismiss: nothing typed
  const b = setup();
  const d: any = await b.sessionsRename({ sessionId: 's-1', dismiss: true });
  assert.equal(d.dismissed, true);
  assert.ok(!log().some(x => x[0] === 'paste-buffer'));
  assert.equal(b.loadRecipe('s-1')?.name, 'EA - old work');
  assert.ok(b.loadRecipe('s-1')?.clearNamedAt);
  assert.ok(b.states.get('s-1')?.clearAck);
  const e = setup('ended', null);
  (e as any).resolve = async () => ({ sessionId: 's-9', name: 'x', tmux: null, pid: null, state: 'ended', recipe: null, tool: 'claude' });
  await assert.rejects(e.sessionsRename({ sessionId: 's-9', name: 'y' }), /not running/);
  assert.equal(sanitizeName('a\u0000b​c' + 'x'.repeat(200)).length, 100);
});

test('sessions.rename on a working session (0.15.7): queued with the name, nothing typed; /rename when the turn ends', async () => {
  const a = setup('working');
  const r: any = await a.sessionsRename({ sessionId: 's-1', name: 'Prospects review' });
  assert.equal(r.queued, true);
  assert.equal(r.applied, 'queued');
  assert.equal(r.pendingSet?.changes.name, 'Prospects review');
  assert.ok(!log().some(x => x[0] === 'paste-buffer'), 'nothing typed into a working session');
  assert.equal(a.loadRecipe('s-1')?.name, 'EA - old work', 'the recipe keeps the old name until the rename is done');
  assert.ok(a.states.get('s-1')?.clearAck, 'the post-/clear prompt is answered at once');
  // the same name as now cancels the queued one (like model / effort / mode)
  const b = setup('working');
  const same: any = await b.sessionsRename({ sessionId: 's-1', name: 'EA - old work' });
  assert.equal(same.pendingSet, null);
  // the turn ends: the queued rename is typed and verified, the recipe follows, the queue is empty
  (await (a as any).resolve('s-1')).state = 'idle';
  const done = await a.applyPendingNow('s-1');
  assert.equal(done.applied, true);
  assert.equal(done.result.name.verified, true);
  assert.equal(readFileSync(join(dir, 'buf'), 'utf8'), '/rename Prospects review');
  assert.equal(a.loadRecipe('s-1')?.name, 'Prospects review');
  assert.equal(a.states.get('s-1')?.pendingSet ?? null, null);
  // an idle rename replaces a queued one
  const c = setup('working');
  await c.sessionsRename({ sessionId: 's-1', name: 'first' });
  (await (c as any).resolve('s-1')).state = 'idle';
  const live = await c.sessionsRename({ sessionId: 's-1', name: 'second' });
  assert.equal(live.verified, true);
  assert.equal(c.loadRecipe('s-1')?.name, 'second');
  assert.equal(c.states.get('s-1')?.pendingSet ?? null, null);
});

test('projects: nearest directory with CLAUDE.md / .claude / .mcp.json below the configured one; worktrees; aliases', () => {
  const have = new Set(['/d/exampleapp/support/CLAUDE.md', '/d/exampleapp/support/.mcp.json', '/d/exampleapp/apps/web/.claude', '/d/exampleapp/CLAUDE.md']);
  const pm = new ProjectMarkers(60e3, p => have.has(p));
  const dirs = ['/d/exampleapp', '/d/other'];
  assert.deepEqual(pm.projectOf('/d/exampleapp/support/scripts', dirs), { base: '/d/exampleapp', root: '/d/exampleapp/support', markers: ['CLAUDE.md', '.mcp.json'], rel: 'scripts' });
  assert.deepEqual(pm.projectOf('/d/exampleapp/support', dirs), { base: '/d/exampleapp', root: '/d/exampleapp/support', markers: ['CLAUDE.md', '.mcp.json'], rel: '' });
  assert.deepEqual(pm.projectOf('/d/exampleapp/apps/web/src', dirs), { base: '/d/exampleapp', root: '/d/exampleapp/apps/web', markers: ['.claude'], rel: 'src' });
  assert.deepEqual(pm.projectOf('/d/exampleapp/web', dirs), { base: '/d/exampleapp', root: null, markers: [], rel: 'web' });
  assert.deepEqual(pm.projectOf('/d/exampleapp', dirs), { base: '/d/exampleapp', root: null, markers: [], rel: '' });
  assert.equal(pm.projectOf('/d/exampleapp/.longhall-worktrees/order-7/src', dirs)?.root, null, 'a worktree counts as the repo directory');
  assert.equal(pm.projectOf('/elsewhere', dirs), null);
  assert.deepEqual(pm.markers('/d/exampleapp'), ['CLAUDE.md']);
  assert.deepEqual(dirAliases('/d/exampleapp', { exampleapp: ['EA', 'ExampleApp', 'EA'], '/d/other': ['O'] }), ['exampleapp', 'EA', 'ExampleApp']);
  assert.deepEqual(dirAliases('/d/other/', { '/d/other': ['O'] }), ['other', 'O']);
});
