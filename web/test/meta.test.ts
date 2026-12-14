// Background task metadata below is a synthetic fixture.
// 0.15.3: composer footer helpers - queued settings, context ring, background agents. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canQueueSet, settingView, pendingTitle, contextView, knownWindows, backgroundSummary, backgroundCount, durShort, kTok, canStopBackground } from '../src/meta.ts';

test('queued settings: the queued pick is shown (marked) before the live value; a failure is flagged', () => {
  assert.equal(canQueueSet({ features: ['codex-set', 'set-queue'] }), true);
  assert.equal(canQueueSet({ features: ['codex-set'] }), false);
  assert.equal(canQueueSet(null), false);
  const s = { pendingSet: { changes: { effort: 'high' }, at: 'x', waiting: 'session is working', failed: { changes: { model: 'claude-x' }, reason: 'not in the menu', needsRestart: true, at: 'y' } } };
  assert.deepEqual(settingView(s, 'effort', 'medium'), { value: 'high', pending: true, failed: false });
  assert.deepEqual(settingView(s, 'model', 'opus'), { value: 'opus', pending: false, failed: true });
  assert.deepEqual(settingView({ pendingSet: null }, 'effort', 'low'), { value: 'low', pending: false, failed: false });
  assert.equal(pendingTitle('Effort high', 'session is working'), 'Effort high - applies when the current turn ends');
  assert.equal(pendingTitle('Effort high', 'a dialog is open in the terminal'), 'Effort high - applies when the current turn ends (waiting: a dialog is open in the terminal)');
});

test('context: exact from the status line or Codex; estimated from the cache reading with an assumed window; hidden when unknown', () => {
  const exact = contextView({ tool: 'claude', model: 'claude-opus-5-5', configuredModel: 'opus', context: { used: 182000, size: 1000000, pct: 18, source: 'statusline', at: null } }, 5000);
  assert.equal(exact!.title, 'Context 182k / 1M (18%) - from the Claude Code status line');
  assert.equal(exact!.exact, true);
  const cx = contextView({ tool: 'codex', model: 'gpt-5.5', configuredModel: null, context: { used: 64580, size: 258400, pct: 25, source: 'codex', at: null } }, null);
  assert.match(cx!.title, /65k \/ 258k \(25%\) - from the Codex token count/);
  assert.equal(contextView({ tool: 'codex', model: null, configuredModel: null, context: null }, 1000), null);
  // no status line: the cache reading against 200k, or 1M for a [1m] model, a size known from another session, or > 200k
  const est = contextView({ tool: 'claude', model: 'claude-sonnet-5-5', configuredModel: null, context: null }, 50000);
  assert.equal(est!.size, 200000);
  assert.match(est!.title, /window assumed \(200k\)/);
  assert.equal(contextView({ tool: 'claude', model: 'claude-sonnet-5-5[1m]', configuredModel: null, context: null }, 50000)!.size, 1000000);
  assert.equal(contextView({ tool: 'claude', model: 'x', configuredModel: null, context: null }, 300000)!.size, 1000000);
  const known = contextView({ tool: 'claude', model: 'claude-opus-5-5', configuredModel: null, context: null }, 100000, 1000000);
  assert.equal(known!.size, 1000000);
  assert.doesNotMatch(known!.title, /assumed/);
  // a status line reading without usage yet still gives the window
  assert.equal(contextView({ tool: 'claude', model: 'x', configuredModel: null, context: { used: null, size: 1000000, pct: null, source: 'statusline', at: null } }, 20000)!.size, 1000000);
  assert.equal(contextView({ tool: 'claude', model: 'x', configuredModel: null, context: null }, null), null);
  const w = knownWindows([{ model: 'claude-opus-5-5', context: { used: 1, size: 1000000, pct: 0, source: 'statusline', at: null } }, { model: 'b', context: null }]);
  assert.equal(w.get('claude-opus-5-5'), 1000000);
  assert.equal(kTok(1_500_000), '1.5M');
});

test('background agents: one line for the footer', () => {
  assert.equal(backgroundSummary([]), null);
  assert.equal(backgroundSummary([{ kind: 'agent', name: 'general-purpose', label: 'Reviewing fixture output', elapsed: '2m 10s', elapsedSec: 130, tokens: '1.0k tokens' }], 20), '1 agent working · general-purpose: Reviewing fixture o… · 2m');
  assert.equal(backgroundSummary([{ kind: 'agent', name: 'a', label: '', elapsed: null, elapsedSec: null, tokens: null }, { kind: 'agent', name: 'b', label: 'x', elapsed: '1m', elapsedSec: 60, tokens: null }]), '2 agents working · a');
  // 0.23.35: shells and other background work
  const t = (kind: string) => ({ kind, name: kind, label: '', elapsed: null, elapsedSec: null, tokens: null });
  assert.equal(backgroundSummary([t('shell')]), '1 shell in the background');
  assert.equal(backgroundSummary([t('shell'), t('shell'), t('monitor')]), '2 shells, 1 monitor in the background');
  assert.equal(backgroundSummary([{ ...t('agent'), name: 'Explore', label: 'Reading', elapsedSec: 45 }, t('shell')]), '1 agent, 1 shell in the background · Explore: Reading · 45s');
  assert.equal(backgroundCount(undefined), '');
  assert.deepEqual([durShort(40), durShort(130), durShort(3723)], ['40s', '2m', '1h 2m']);
});

test('coordinator context warning (0.18.17, L7): only Jarl, only above 250k', async () => {
  const { coordinatorContextWarn, COORDINATOR_CONTEXT_WARN } = await import('../src/meta.ts');
  const c = (used: number) => ({ used, size: 1_000_000, pct: used / 10_000, exact: true, source: 'statusline', title: '' } as any);
  assert.equal(COORDINATOR_CONTEXT_WARN, 250_000);
  assert.equal(coordinatorContextWarn({ role: 'jarl' }, c(260_000)), true);
  assert.equal(coordinatorContextWarn({ role: 'jarl' }, c(250_000)), false);
  assert.equal(coordinatorContextWarn({ role: 'builder' }, c(600_000)), false);
  assert.equal(coordinatorContextWarn({ role: 'jarl' }, null), false);
});

test('canStopBackground (0.27.4): a Claude Code session between turns with background work, on an agent that can stop it', () => {
  const bg = [{ kind: 'shell' as const, name: 'shell', label: '', elapsed: null, elapsedSec: null, tokens: null }];
  const f = ['limits', 'stop-background'];
  assert.equal(canStopBackground({ tool: 'claude', state: 'idle', background: bg }, f), true);
  assert.equal(canStopBackground({ state: 'waiting', background: bg }, f), true);
  for (const state of ['working', 'permission', 'ended']) assert.equal(canStopBackground({ tool: 'claude', state, background: bg }, f), false, state);
  assert.equal(canStopBackground({ tool: 'claude', state: 'idle', background: [] }, f), false);
  assert.equal(canStopBackground({ tool: 'claude', state: 'idle', background: bg }, ['limits']), false);
  assert.equal(canStopBackground({ tool: 'codex', state: 'idle', background: bg }, f), false);
  assert.equal(canStopBackground({ tool: 'antigravity', state: 'idle', background: bg }, f), false);
});
