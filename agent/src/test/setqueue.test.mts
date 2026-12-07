// 0.15.3: queued live changes (sessions.set while the session works), context usage from the status line and the
// background agents listed below the input box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'longhall-setqueue-'));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'test', directories: [], tmuxPath: '/nonexistent/tmux' }));
const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-fixtures', 'screens');

const { Agent, parseStatuslineContext, FEATURES, AGENT_VERSION } = await import('../server.mjs');
const { parseBackground, parseScreen } = await import('../screen.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

type Screen = { input: { present: boolean; draft: string | null; lines: number; shell?: boolean }; dialog: any };
const IDLE: Screen = { input: { present: true, draft: null, lines: 1 }, dialog: null };

/** An agent whose session lookup, screen and TUI actions are stubs; `calls` records the keyboard actions in order. */
function setup(sid: string, opts: { state?: string; effort?: string; model?: string; mode?: string; modelResult?: any } = {}) {
  const a: any = new Agent();
  const sess: any = { sessionId: sid, name: 't', cwd: '/tmp', kind: 'interactive', managed: true, tmux: { session: 'longhall-t', window: 0, pane: '%1' }, pid: process.pid, state: opts.state || 'working', stateSource: 'hook', model: opts.model || 'claude-opus-5-5', configuredModel: 'opus', effort: opts.effort || 'medium', permissionMode: opts.mode || 'default', lastActivity: null, transcriptPath: null, recipe: null };
  const calls: string[] = [];
  let screen: Screen = IDLE;
  a.resolve = async () => sess;
  a.screenOf = async () => screen;
  a.setEffortSessionOnly = async (_s: any, _p: string, level: string) => { calls.push(`effort:${level}`); sess.effort = level; return { requested: level, observed: level, verified: true, sessionOnly: true }; };
  a.setModelSessionOnly = async (_s: any, _p: string, model: string) => { calls.push(`model:${model}`); return opts.modelResult || { requested: model, verified: true, sessionOnly: true }; };
  a.cyclePermissionMode = async (_s: any, _p: string, mode: string) => { calls.push(`mode:${mode}`); sess.permissionMode = mode; return { requested: mode, observed: mode, verified: true }; };
  return { a, sess, calls, setScreen: (s: Screen) => { screen = s; } };
}

test('set while working: queued as pendingSet, no keys sent', async () => {
  const { a, calls } = setup('q-1');
  const r = await a.sessionsSet({ sessionId: 'q-1', effort: 'high' });
  assert.equal(r.queued, true);
  assert.deepEqual(r.pendingSet.changes, { effort: 'high' });
  assert.match(r.note, /current turn ends/);
  assert.deepEqual(calls, []);
  assert.deepEqual(a.states.get('q-1').pendingSet.changes, { effort: 'high' });
});

test('latest pick wins per field; picking the current value cancels that field', async () => {
  const { a } = setup('q-2');
  await a.sessionsSet({ sessionId: 'q-2', effort: 'high' });
  await a.sessionsSet({ sessionId: 'q-2', effort: 'max' });
  await a.sessionsSet({ sessionId: 'q-2', permissionMode: 'plan' });
  assert.deepEqual(a.states.get('q-2').pendingSet.changes, { effort: 'max', permissionMode: 'plan' });
  await a.sessionsSet({ sessionId: 'q-2', effort: 'medium' }); // the live value
  assert.deepEqual(a.states.get('q-2').pendingSet.changes, { permissionMode: 'plan' });
  await a.sessionsSet({ sessionId: 'q-2', clearPending: true });
  assert.equal(a.states.get('q-2').pendingSet, undefined);
});

test('invalid values are refused before they are queued', async () => {
  const { a } = setup('q-3');
  await assert.rejects(a.sessionsSet({ sessionId: 'q-3', effort: 'huge' }), /effort/);
  await assert.rejects(a.sessionsSet({ sessionId: 'q-3', permissionMode: 'bypassPermissions' }), /forbidden/);
  assert.equal(a.states.get('q-3')?.pendingSet ?? null, null);
});

test('applied live on the Stop hook, in the order model, effort, mode; nothing left afterwards', async () => {
  const { a, sess, calls } = setup('q-4');
  await a.sessionsSet({ sessionId: 'q-4', permissionMode: 'plan' });
  await a.sessionsSet({ sessionId: 'q-4', effort: 'high' });
  await a.sessionsSet({ sessionId: 'q-4', model: 'sonnet' });
  sess.state = 'idle';
  await a.onHookEvent(null, { event: 'Stop', payload: { session_id: 'q-4' } });
  assert.deepEqual(calls, [], 'not right at the Stop - the TUI gets a moment');
  await sleep(1800);
  assert.deepEqual(calls, ['model:sonnet', 'effort:high', 'mode:plan']);
  assert.equal(a.states.get('q-4').pendingSet, undefined);
});

test('an open dialog or a terminal draft keeps the change queued (no keys); applied once the screen is clear', async () => {
  const { a, sess, calls, setScreen } = setup('q-5');
  await a.sessionsSet({ sessionId: 'q-5', effort: 'low' });
  sess.state = 'idle';
  setScreen({ input: { present: false, draft: null, lines: 0 }, dialog: { kind: 'permission', id: 'x', options: [] } });
  let r = await a.applyPending('q-5');
  assert.equal(r.applied, false);
  assert.match(a.states.get('q-5').pendingSet.waiting, /dialog/);
  setScreen({ input: { present: true, draft: 'half typed', lines: 1 }, dialog: null });
  r = await a.applyPending('q-5');
  assert.match(r.waiting, /draft/);
  sess.state = 'working';
  setScreen(IDLE);
  r = await a.applyPending('q-5');
  assert.match(r.waiting, /working/);
  assert.deepEqual(calls, []);
  sess.state = 'idle';
  r = await a.applyPending('q-5');
  assert.equal(r.applied, true);
  assert.deepEqual(calls, ['effort:low']);
});

test('a model outside the /model menu is reported as needing a restart, never retried or restarted silently', async () => {
  const { a, sess, calls } = setup('q-6', { modelResult: { requested: 'claude-x-9', verified: false, needsRestart: true, reason: 'model claude-x-9 is not in the menu' } });
  await a.sessionsSet({ sessionId: 'q-6', model: 'claude-x-9', effort: 'high' });
  sess.state = 'idle';
  const r = await a.applyPending('q-6');
  assert.equal(r.applied, true);
  const ps = a.states.get('q-6').pendingSet;
  assert.deepEqual(ps.changes, {});
  assert.deepEqual(ps.failed.changes, { model: 'claude-x-9' });
  assert.equal(ps.failed.needsRestart, true);
  assert.match(ps.failed.reason, /not in the menu/);
  assert.equal(await a.applyPending('q-6'), null, 'nothing left to apply');
  assert.deepEqual(calls, ['model:claude-x-9', 'effort:high']);
});

test('a message sent to an idle session waits for the queued change and goes after it', async () => {
  const { a, sess, calls } = setup('q-7');
  await a.sessionsSet({ sessionId: 'q-7', effort: 'xhigh' });
  sess.state = 'idle';
  a.sessionsSendNow = async (p: any) => { calls.push(`send:${p.text}`); return { ok: true }; };
  const r = await a.sessionsSend({ sessionId: 'q-7', text: 'next prompt' });
  assert.deepEqual(calls, ['effort:xhigh', 'send:next prompt']);
  assert.equal(r.pendingApplied.applied, true);
});

test('a queued change survives an agent restart (state file) and the sweep applies it', async () => {
  const one = setup('q-8');
  await one.a.sessionsSet({ sessionId: 'q-8', effort: 'max' });
  await sleep(700); // the state file is written with a 500 ms debounce
  const saved = JSON.parse(readFileSync(join(dir, 'sessions-state.json'), 'utf8')).find((x: any) => x.sessionId === 'q-8');
  assert.deepEqual(saved.pendingSet.changes, { effort: 'max' });
  const two = setup('q-8', { state: 'idle' });
  two.a.states.load();
  assert.deepEqual(two.a.states.get('q-8').pendingSet.changes, { effort: 'max' });
  await two.a.sweepPending();
  assert.deepEqual(two.calls, ['effort:max']);
  assert.equal(two.a.states.get('q-8').pendingSet, undefined);
});

test('an ended Longhall session keeps the queued change in its recipe', async () => {
  const { a, sess, calls } = setup('q-9');
  await a.sessionsSet({ sessionId: 'q-9', effort: 'high' });
  const saved: any[] = [];
  sess.recipe = { sessionId: 'q-9', cwd: '/tmp', effort: 'medium' };
  a.saveRecipe = (r: any) => saved.push({ ...r });
  sess.state = 'ended'; sess.pid = null;
  const r = await a.applyPending('q-9');
  assert.equal(r.dropped, 'session ended');
  assert.equal(saved[0].effort, 'high');
  assert.deepEqual(calls, []);
});

test('status line context_window -> context usage', () => {
  const c = parseStatuslineContext({ total_input_tokens: 123554, context_window_size: 1000000, current_usage: { input_tokens: 2, output_tokens: 628, cache_creation_input_tokens: 370, cache_read_input_tokens: 123182 }, used_percentage: 12, remaining_percentage: 88 });
  assert.deepEqual(c, { used: 123554, size: 1000000, pct: 12 });
  // a fresh session: no usage yet, the window size is still known
  assert.deepEqual(parseStatuslineContext({ context_window_size: 200000, current_usage: null, used_percentage: null }), { used: null, size: 200000, pct: null });
  assert.equal(parseStatuslineContext(undefined), null);
  // no percentage from Claude Code: computed
  assert.deepEqual(parseStatuslineContext({ context_window_size: 200000, current_usage: { input_tokens: 50000 } }), { used: 50000, size: 200000, pct: 25 });
});

test('background agents from the synthetic TUI footer below the input box', () => {
  const screen = readFileSync(join(FIX, 'shell-mode-draft.ansi'), 'utf8');
  assert.deepEqual(parseBackground(screen), [{ kind: 'agent', name: 'general-purpose', label: 'Reviewing the sample project test cases', elapsed: '00m 5s', elapsedSec: 5, tokens: '001.0k tokens' }]);
  assert.equal(parseScreen(screen).background!.length, 1);
  const rule = '─'.repeat(60);
  // conversation tool lines above the input box never count; several agents, hours
  const s2 = `⏺ Bash(ls)\n  ⎿ ok\n${rule}\n❯ \n${rule}\n  ? for shortcuts\n\n  ⏺ main\n  ◯ Explore  Finding the hook code    45s · ↓ 1.2k tokens\n  ◯ general-purpose  Long build    1h 2m 3s · ↓ 2.0m tokens`;
  assert.deepEqual(parseBackground(s2).map(b => [b.name, b.label, b.elapsedSec]), [['Explore', 'Finding the hook code', 45], ['general-purpose', 'Long build', 3723]]);
  assert.deepEqual(parseBackground(`${rule}\n❯ \n${rule}\n  ⏵⏵ accept edits on`), []);
  for (const f of ['permission-dialog.ansi']) {
    try { assert.deepEqual(parseBackground(readFileSync(join(FIX, f), 'utf8')), []); } catch (e: any) { if (e.code !== 'ENOENT') throw e; }
  }
});

test('0.23.35: shells, monitors and tasks from the counter in the footer', () => {
  const rule = '─'.repeat(60);
  const kinds = (foot: string, above = '') => parseBackground(`${above}\n${rule}\n❯ \n${rule}\n${foot}`).map(b => b.kind);
  // the footer of Claude Code 2.1.332, with its colors
  assert.deepEqual(kinds('  Opus 5.5 · high · context 25% · week 21%\n  \x1b[38;5;220m⏵⏵ auto mode on\x1b[38;5;246m · \x1b[38;5;44m1 shell\x1b[38;5;246m · ← 2 agents · ↓ to manage\x1b[39m'), ['shell']);
  assert.deepEqual(kinds('  ⏵⏵ auto mode on · 2 shells · ← 2 agents · ↓ to manage'), ['shell', 'shell']);
  assert.deepEqual(kinds('  1 shell, 1 monitor · ? for shortcuts'), ['shell', 'monitor']);
  assert.deepEqual(kinds('  ⏵⏵ auto mode on · 1 background dynamic workflow · ↓ to manage'), ['workflow']);
  // agents with a row of their own are not counted twice
  assert.deepEqual(kinds('  ⏵⏵ auto mode on · 2 background tasks\n  ⏺ main\n  ◯ Explore  Reading    45s'), ['agent', 'task']);
  assert.deepEqual(kinds('  ⏵⏵ auto mode on · 1 background agent\n  ⏺ main\n  ◯ Explore  Reading    45s'), ['agent']);
  // nothing runs: other agents, drafts, schedules, comment watchers, and the conversation above the input box
  for (const f of ['← 2 agents', '1 feedback draft', '1 scheduled task', '1 Artifact comment monitor', '1 cloud session', '⧉ deck', '1 shell command']) assert.deepEqual(kinds(`  ⏵⏵ auto mode on (shift+tab to cycle) · ${f}`), [], f);
  assert.deepEqual(kinds('  ⏵⏵ auto mode on · ← 2 agents', '✻ Brewed for 2m 16s · done 12:06 PM · 1 shell still running\nfoo · 1 shell · bar'), []);
});

test('an idle session with a TUI dialog on screen queues the change instead of sending keys', async () => {
  const { a, calls, setScreen } = setup('q-10', { state: 'idle' });
  setScreen({ input: { present: false, draft: null, lines: 0 }, dialog: { kind: 'menu', id: 'm', options: [] } });
  const r = await a.sessionsSet({ sessionId: 'q-10', effort: 'high' });
  assert.equal(r.queued, true);
  assert.match(r.note, /dialog/);
  assert.deepEqual(calls, []);
  setScreen(IDLE);
  await a.sweepPending();
  assert.deepEqual(calls, ['effort:high']);
});

test('an idle session without a dialog changes live right away and drops an older queued value', async () => {
  const { a, sess, calls } = setup('q-11');
  await a.sessionsSet({ sessionId: 'q-11', effort: 'max' });
  sess.state = 'idle';
  const r = await a.sessionsSet({ sessionId: 'q-11', effort: 'low' });
  assert.equal(r.effort.verified, true);
  assert.deepEqual(calls, ['effort:low']);
  assert.equal(a.states.get('q-11').pendingSet, undefined);
});

test('feature set-queue and version 0.15.4', () => {
  assert.ok(FEATURES.includes('set-queue'));
  assert.equal(AGENT_VERSION, '0.26.20');
});
