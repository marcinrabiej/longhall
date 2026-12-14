// 0.26.11: the phone's session menu - which actions a session offers and the rows of its sheet; 0.26.12: the panel's
// whole Info section, its usage tiles and Close
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contextText, menuActions, providerOf, sessionRows, usageTiles } from '../src/mobile/menuModel.ts';

const base: any = { sessionId: 'abcdef12-3456', tool: 'claude', state: 'idle', tmux: { session: 'longhall-x', window: 0, pane: '%1' }, stateSource: 'hook', adopted: false, claudeVersion: '2.9.1', remoteControl: false, writable: true, managed: true, pid: 1,
  model: 'claude-opus-5-5', effort: 'high', permissionMode: 'acceptEdits', cwd: '/home/u/dev/x', lastActivity: null, role: null, context: { used: 41000, size: 200000, pct: 20.5, source: 'statusline', at: null } };

test('menu actions follow the panel: Claude in tmux, Antigravity started by Longhall, never Codex, never without respond', () => {
  assert.deepEqual(menuActions(base, [], true, true), { restart: true, clear: true, clearWhy: null, close: true });
  assert.deepEqual(menuActions({ ...base, state: 'working' }, [], true, true), { restart: true, clear: true, clearWhy: 'Clear works when the session is idle.', close: true });
  assert.deepEqual(menuActions(base, [], false, true), { restart: false, clear: false, clearWhy: null, close: false });
  assert.deepEqual(menuActions(base, [], true, false), { restart: false, clear: false, clearWhy: null, close: false });
  assert.deepEqual(menuActions({ ...base, tmux: null }, [], true, true), { restart: false, clear: false, clearWhy: null, close: false });
  // Close like the panel: Longhall's own tmux, never adopted, unmanaged or ended; Codex threads with codex-control
  assert.equal(menuActions({ ...base, tmux: { session: 'work', window: 0, pane: '%1' } }, [], true, true).close, false);
  assert.equal(menuActions({ ...base, adopted: true }, [], true, true).close, false);
  assert.equal(menuActions({ ...base, managed: false }, [], true, true).close, false);
  assert.equal(menuActions({ ...base, state: 'ended' }, [], true, true).close, false);
  assert.equal(menuActions({ ...base, tool: 'codex', tmux: null }, ['codex-control'], true, true).close, true);
  assert.equal(menuActions({ ...base, tool: 'codex', tmux: null }, [], true, true).close, false);
  assert.equal(menuActions({ ...base, tool: 'codex' }, [], true, true).restart, false);
  assert.equal(menuActions({ ...base, tool: 'antigravity' }, ['agy-clear'], true, true).clear, true);
  assert.equal(menuActions({ ...base, tool: 'antigravity' }, [], true, true).clear, false);
});

test('session rows: model, mode, context, account', () => {
  const rows = Object.fromEntries(sessionRows(base, 'mac', 'Builder'));
  assert.equal(rows.Model, 'claude-opus-5-5');
  assert.equal(rows.Mode, 'Accept edits');
  assert.equal(rows.Context, '21% (41k of 200k)');
  assert.equal(rows.Account, 'machine login');
  assert.equal(rows.Role, 'Builder');
  assert.equal(rows['Session id'], 'abcdef12-3456');
  // the panel's Info rows
  assert.equal(rows.Folder, '~/dev/x');
  assert.equal(rows.tmux, 'longhall-x:0 %1');
  assert.equal(rows.Managed, 'yes (Longhall)');
  assert.equal(rows['State from'], 'Longhall hooks');
  assert.equal(rows['Claude Code'], '2.9.1');
  const codex = Object.fromEntries(sessionRows({ ...base, tool: 'codex', codex: { owner: 'longhall', sandbox: 'workspace-write', approvalPolicy: 'on-request', loaded: true } }, 'mac', ''));
  assert.equal(codex.Sandbox, 'workspace write');
  assert.equal(codex.Approval, 'on-request');
  assert.equal(codex.Owner, 'Longhall');
  assert.equal(contextText(null), '-');
  assert.equal(Object.fromEntries(sessionRows({ ...base, tool: 'codex' }, 'mac', '')).Mode, undefined);
});

test('usage tiles: the panel\'s numbers for Claude, Codex and Antigravity', () => {
  assert.equal(usageTiles(base, null), null);
  assert.equal(usageTiles(base, { tokens: null }), null);
  const c = Object.fromEntries(usageTiles(base, { tokens: { in: 1000, out: 2000, cr: 500000, cw5: 0, cw1h: 0 }, usd: 1.234, lu: 42000, week: { pctWeekLu: 3.5, lu: 9000 }, fiveHour: null })!);
  assert.equal(c['Tokens total'], '503 k');
  assert.equal(c.Output, '2 k');
  assert.equal(c.USD, '$1.23');
  assert.equal(c['This session · week'], '3.5%');
  assert.equal(c['This session · 5 h'], '-');
  assert.equal(c['LU total'], '42 k');
  // 0.28.5: an account profile: % of that account's week (its own calibration), LU while it has none
  const pw = Object.fromEntries(usageTiles(base, { profile: 'work', tokens: { in: 1, out: 1, cr: 0 }, lu: 1, week: { pctWeekLu: 0.53, lu: 9000 }, fiveHour: { pctWeekLu: 0.04, lu: 20 } })!);
  assert.deepEqual([pw['This session · week'], pw['This session · 5 h']], ['0.5%', '< 0.1%']);
  assert.equal(Object.fromEntries(usageTiles(base, { profile: 'work', tokens: { in: 1, out: 1, cr: 0 }, lu: 1, week: { pctWeekLu: null, lu: 9000 } })!)['This session · week'], '9 k LU');
  const x = Object.fromEntries(usageTiles({ ...base, tool: 'codex' }, { codex: { total: { total: 12000, output: 3000, cachedInput: 8000 }, cost: { usd: 0.5 }, week: null } })!);
  assert.equal(x['Tokens total'], '12 k');
  assert.equal(x['This session · week'], '-');
  assert.equal(usageTiles({ ...base, tool: 'antigravity' }, { agy: { tokens: { total: 900, output: 100, cacheRead: 0 }, cost: { usd: null } } })!.length, 4);
  assert.equal(providerOf({ ...base, tool: 'codex' }), 'openai');
  assert.equal(providerOf(base), 'anthropic');
});

test('0.26.17: an ended Claude session Longhall started offers Resume when the agent can resume it', () => {
  const ended: any = { sessionId: 'x', tool: 'claude', state: 'ended', tmux: null, pid: null, managed: true, adopted: false, writable: false };
  assert.deepEqual(menuActions(ended, ['resume-ended'], true, true), { restart: false, clear: false, clearWhy: null, close: false, resume: true });
  assert.equal(menuActions(ended, [], true, true).resume, undefined, 'an older agent');
  assert.equal(menuActions({ ...ended, adopted: true }, ['resume-ended'], true, true).resume, undefined, 'adopted');
  assert.equal(menuActions({ ...ended, tool: 'codex' }, ['resume-ended'], true, true).resume, undefined, 'Codex');
  assert.equal(menuActions(ended, ['resume-ended'], false, true).resume, undefined, 'no respond scope');
});

test('fmtPct (0.28.5): one decimal place everywhere, "< 0.1%" below it', async () => {
  const { fmtPct, fmtWindowShare } = await import('../src/format.ts');
  assert.deepEqual([fmtPct(0), fmtPct(0.04), fmtPct(0.1), fmtPct(0.532), fmtPct(3.5), fmtPct(94), fmtPct(null), fmtPct(NaN)], ['0.0%', '< 0.1%', '0.1%', '0.5%', '3.5%', '94.0%', '-', '-']);
  assert.deepEqual([fmtWindowShare(null), fmtWindowShare({ pctWeekLu: 1.25, lu: 5 }), fmtWindowShare({ pctWeekLu: null, lu: 12000 })], ['-', '1.3%', '12 k LU']);
});
