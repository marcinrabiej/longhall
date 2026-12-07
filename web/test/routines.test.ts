// Session routines in the panel (0.15.0): rule lists, run durations, the LU chart scale, the unsaved-prompt guard.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRules, rulesText, badRules, runDurationMs, fmtDuration, luBars, shortSha, promptDirty, defaultPromptPath, RUN_RESULT_LABEL, RUN_RESULT_CLS, parseEnv, envText, stepLabel, approvalChanges, awaitingApproval } from '../src/routines.ts';
import { parseRoute } from '../src/router.ts';
import type { RoutineRun } from '../src/types.ts';

const R = (o: Partial<RoutineRun>): RoutineRun => ({ id: 1, at: '2026-11-04T07:30:00Z', trigger: 'cron', result: 'ok', resultLabel: 'ok', reason: null, orderId: null, outcome: null, outcomeAt: null, ...o });

test('rule lists: one per line, blanks and comments ignored, duplicates dropped, bad rules found', () => {
  assert.deepEqual(parseRules('Read\n\n  Bash(gh:*)  \n# comment\nRead\r\nmcp__helpdesk__*'), ['Read', 'Bash(gh:*)', 'mcp__helpdesk__*']);
  assert.equal(rulesText(['Read', 'Edit']), 'Read\nEdit');
  assert.equal(rulesText(null), '');
  assert.deepEqual(badRules(['Read', 'Bash(npm run test:*)', 'WebFetch(domain:x.com)', '--dangerously-skip-permissions', 'rm -rf', 'x'.repeat(301)]), ['--dangerously-skip-permissions', 'rm -rf', 'x'.repeat(301)]);
});

test('run duration, formatting, short sha, default prompt path, labels', () => {
  assert.equal(runDurationMs(R({ startedAt: '2026-11-04T07:30:00Z', endedAt: '2026-11-04T07:34:05Z' })), 245e3);
  assert.equal(runDurationMs(R({ endedAt: null })), null);
  assert.equal(runDurationMs(R({ startedAt: '2026-11-04T07:35:00Z', endedAt: '2026-11-04T07:34:00Z' })), null);
  assert.equal(fmtDuration(42e3), '42 s');
  assert.equal(fmtDuration(245e3), '4 min 05 s');
  assert.equal(fmtDuration(2 * 3600e3 + 5 * 60e3), '2 h 05 min');
  assert.equal(fmtDuration(null), '-');
  assert.equal(shortSha('abcdef1234'), 'abcdef1');
  assert.equal(shortSha(null), '-');
  assert.equal(defaultPromptPath('support-round'), 'routines/support-round.md');
  for (const k of ['running', 'ok', 'timeout', 'start_failed', 'skipped_offline', 'skipped_limit', 'skipped_running', 'ended']) assert.ok(RUN_RESULT_LABEL[k] && RUN_RESULT_CLS[k], k);
});

test('LU bars: newest runs with usage, oldest first, scaled to the largest, min 2 px', () => {
  const u = (lu: number) => ({ lu, usd: 0, pctWeekLu: 0, model: null, at: '' });
  const runs = [R({ id: 4, usage: u(50) }), R({ id: 3, usage: null }), R({ id: 2, usage: u(200), result: 'timeout' }), R({ id: 1, usage: u(1) })];
  const { bars, maxLu } = luBars(runs, 60);
  assert.equal(maxLu, 200);
  assert.deepEqual(bars.map(b => [b.id, b.h, b.result]), [[1, 2, 'ok'], [2, 60, 'timeout'], [4, 15, 'ok']]);
  assert.deepEqual(luBars(runs, 60, 1).bars.map(b => b.id), [4]);
  assert.deepEqual(luBars([], 60), { bars: [], maxLu: 0 });
});

test('unsaved prompt guard and the routine route', () => {
  assert.equal(promptDirty('a', 'a'), false);
  assert.equal(promptDirty('a ', 'a'), true);
  assert.equal(promptDirty('', null), false);
  assert.equal(promptDirty('x', null), true);
  assert.deepEqual(parseRoute('#/routines/12'), { name: 'routine', id: 12 });
  assert.deepEqual(parseRoute('#/routines/new'), { name: 'routine', id: 'new' });
  assert.deepEqual(parseRoute('#/routines'), { name: 'routines' });
  assert.deepEqual(parseRoute('#/routines/abc'), { name: 'routines' });
});

test('environment editor (0.15.1): KEY=VALUE per line, value exactly as typed, the server checks mirrored', () => {
  const p = parseEnv('EXAMPLEAPP_SCHEDULER_HOST=0\n\n# comment\nNOTE=a = b \'q\' $HOME\r\nEMPTY=');
  assert.deepEqual(p.env, { EXAMPLEAPP_SCHEDULER_HOST: '0', NOTE: "a = b 'q' $HOME", EMPTY: '' });
  assert.deepEqual(p.errors, []);
  assert.equal(envText(p.env), "EXAMPLEAPP_SCHEDULER_HOST=0\nNOTE=a = b 'q' $HOME\nEMPTY=");
  assert.equal(envText(null), '');
  const bad = parseEnv('novalue\nlower=1\nPATH=/x\nLD_PRELOAD=x\nLONGHALL_DATE=x\nA=1\nA=2\nB=' + 'x'.repeat(2001));
  assert.deepEqual(bad.errors, ['line 1: KEY=VALUE', 'line 2: lower is not a variable name (A-Z, 0-9, _)', 'line 3: PATH cannot be set by a routine', 'line 4: LD_PRELOAD cannot be set by a routine', 'line 5: LONGHALL_* variables are set by Longhall', 'line 7: A is set twice', 'line 8: B - up to 2000 characters']);
  assert.deepEqual(bad.env, { A: '1' });
  assert.deepEqual(parseEnv(Array.from({ length: 31 }, (_, i) => `K${i}=1`).join('\n')).errors, ['up to 30 variables']);
});

test('step labels and the new run results (0.15.1)', () => {
  assert.equal(stepLabel(null), null);
  assert.deepEqual(stepLabel({ exitCode: 0, ms: 3000, endedAt: 'x' }), { text: 'exit 0 · 3 s', cls: 'good' });
  assert.deepEqual(stepLabel({ exitCode: 3, ms: 20, endedAt: 'x' }), { text: 'exit 3 · 0 s', cls: 'meh' });
  assert.deepEqual(stepLabel({ exitCode: 1, endedAt: 'x' }), { text: 'exit 1', cls: 'bad' });
  assert.deepEqual(stepLabel({ timedOut: true, ms: 900000, endedAt: 'x' }), { text: 'timed out · 15 min 00 s', cls: 'bad' });
  assert.deepEqual(stepLabel({ error: 'OFFLINE', endedAt: 'x' }), { text: 'error', cls: 'bad' });
  assert.deepEqual(stepLabel({ endedAt: null }), { text: 'running', cls: 'run' });
  for (const k of ['skipped_pre', 'pre_failed', 'post_failed']) assert.ok(RUN_RESULT_LABEL[k] && RUN_RESULT_CLS[k], k);
  assert.equal(RUN_RESULT_CLS.skipped_pre, 'meh');
});

// 0.15.4: summaries of the collapsed sections
import { generalSummary, policiesSummary, permissionsSummary, envSummary, stepsSummary, joinSummary } from '../src/routines.ts';

test('section summaries: general, policies, permissions, environment, steps', () => {
  assert.equal(joinSummary(['a', null, false, '', 'b']), 'a · b');
  assert.equal(generalSummary({ schedule: 'At 08:00 on Tuesday', cron: '0 8 * * 2', machine: 'hub', dir: '~/dev/exampleapp', model: 'opus', effort: 'high' }), 'At 08:00 on Tuesday · hub · ~/dev/exampleapp · opus/high');
  assert.equal(generalSummary({ schedule: null, cron: ' 0 8 * * 2 ', machine: '', dir: '', model: '', effort: '' }), '0 8 * * 2 · no machine · no directory · default model');
  assert.equal(generalSummary({ cron: '', machine: 'm', dir: '/x', model: 'opus', effort: '' }), 'no schedule · m · /x · opus/default effort');
  assert.equal(policiesSummary({ enabled: true, maxRuntime: '30', maxAge: '200', limits: 'limit 85%', maxConc: '1', skipRunning: true, closeSession: true }), 'max 30 min · limit 85% · 1 at a time · skips while running · alarm after 200 h · ends the session');
  assert.equal(policiesSummary({ enabled: false, maxRuntime: '', maxAge: '', limits: 'no limit threshold', maxConc: '', skipRunning: false, closeSession: false }), 'not on schedule · no time limit · no limit threshold · 1 at a time · keeps the session');
  assert.equal(permissionsSummary({ modeLabel: 'auto', skip: false, allowed: 12, denied: 5 }), 'auto · 12 allowed · 5 denied');
  assert.equal(permissionsSummary({ modeLabel: 'auto', skip: true, allowed: 0, denied: 2 }), 'skips all permission checks · 0 allowed · 2 denied');
  assert.equal(envSummary([]), 'none');
  assert.equal(envSummary(['A']), '1 variable: A');
  assert.equal(envSummary(['A', 'B', 'C', 'D', 'E']), '5 variables: A, B, C, +2');
  assert.equal(stepsSummary({ pre: '', post: ' ', postAlways: true, timeoutMin: '15' }), 'none');
  assert.equal(stepsSummary({ pre: 'x', post: 'y', postAlways: false, timeoutMin: '15' }), 'pre · post · 15 min per step');
  assert.equal(stepsSummary({ pre: '', post: 'y', postAlways: true, timeoutMin: '' }), 'post after every result · 15 min per step');
});

test('0.16.26 approval card: what the dispatcher changed since the last approval', () => {
  const s: any = { machine: 'remote', cwd: '/home/dev/acme', model: 'opus', effort: null, permissionMode: 'auto', skipPermissions: false, allowedTools: ['Read', 'Bash(curl:*)'], disallowedTools: [], prompt: { armory: 'a', path: 'routines/x.md' }, env: { A: '1', B: '2' }, pre: 'due.sh || exit 3', post: 'send.sh', postAlways: true, stepTimeoutMin: 5 };
  const fresh = approvalChanges(null, s);
  assert.deepEqual(fresh.map(c => c.key), ['pre', 'post', 'postAlways', 'allow', 'env'], 'never approved: everything is new');
  assert.deepEqual(fresh.find(c => c.key === 'allow'), { key: 'allow', label: 'Allowed tools', was: null, now: 'Read\nBash(curl:*)', block: true });
  assert.equal(fresh.find(c => c.key === 'env')!.now, 'A=1\nB=2');
  const before = { machine: 'remote', cwd: '/home/dev/acme', pre: 'due.sh || exit 3', post: 'send.sh', postAlways: true, allowedTools: ['Read', 'Bash(ls:*)'], env: { A: '1', C: '3' } };
  const ch = approvalChanges(before, s);
  assert.deepEqual(ch.map(c => c.key), ['allow', 'env']);
  assert.deepEqual([ch[0].was, ch[0].now], ['Bash(ls:*)', 'Bash(curl:*)']);
  assert.deepEqual([ch[1].was, ch[1].now], ['C=3', 'B=2']);
  assert.deepEqual(approvalChanges({ ...before, allowedTools: s.allowedTools, env: s.env, cwd: '/x' }, s).map(c => [c.key, c.was, c.now]), [['where', 'remote:/x', 'remote:/home/dev/acme']]);
  assert.equal(RUN_RESULT_LABEL.skipped_unapproved, 'skipped (awaiting your approval)');
  assert.equal(RUN_RESULT_CLS.skipped_unapproved, 'meh');
});

test('0.16.27: awaitingApproval counts routines with pending dispatcher changes (the Routines badge)', () => {
  assert.equal(awaitingApproval([{ approval: null }, { approval: { pending: true } as any }, {}, { approval: { pending: true } as any }]), 2);
  assert.equal(awaitingApproval([]), 0);
});
