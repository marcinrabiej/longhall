// Synthetic account timeline: weekly reset on 9 Nov 2024 at 10:00 UTC.
// Plan limits (0.13.0): the Claude Code and agy /usage parsers on sanitized layouts with synthetic account readings (agent/test-fixtures/limits) and
// synthetic variants, reset texts, the generic statusline log, Codex mapping (rollout and app-server shapes), the probe
// drivers against scripted TUIs (only /usage and /exit are ever submitted), probe guards and cleanup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseResetText, statuslineReadings, compactReadings, zonedToUtc, LimitReading, displayLabel, reconcile, windowSegment, markRepeats } from '../limits/model.mjs';
import { parseClaudeUsage, claudeSectionId, probeClaude } from '../limits/claude.mjs';
import { parseAgyUsage, mergeScroll, scrollInfo, probeAntigravity } from '../limits/antigravity.mjs';
import { codexSnapshotReadings, codexAppServerReadings } from '../limits/codex.mjs';
import { cleanupProbeSessions, Tty, ProbeEnv } from '../limits/tui.mjs';
import { LimitsAgent } from '../limits/service.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIX = join(here, '..', '..', 'test-fixtures', 'limits');
const STATUSLINE = join(here, '..', '..', '..', 'hooks', 'statusline', 'statusline.mjs');
const TZ = 'Europe/Warsaw';
const NOW = Date.parse('2024-11-05T10:30:00Z'); // Synthetic now: Tue 5 Nov 2024 11:30 in Warsaw

// ---------- reset texts ----------

test('parseResetText: month/day with am/pm and minutes, time only, year rollover, relative, ISO, junk', () => {
  assert.equal(parseResetText('Resets Nov 9, 11am (Europe/Warsaw)', NOW, 'UTC'), '2024-11-09T10:00:00.000Z');
  assert.equal(parseResetText('Resets Nov 9, 11:30am (Europe/Warsaw)', NOW, 'UTC'), '2024-11-09T10:30:00.000Z');
  // a time only: today when still ahead, else tomorrow
  assert.equal(parseResetText('Resets 9:30pm (Europe/Warsaw)', NOW, 'UTC'), '2024-11-05T20:30:00.000Z');
  assert.equal(parseResetText('Resets 9:30am (Europe/Warsaw)', NOW, 'UTC'), '2024-11-06T08:30:00.000Z');
  assert.equal(parseResetText('Resets 12am (Europe/Warsaw)', NOW, 'UTC'), '2024-11-05T23:00:00.000Z');
  assert.equal(parseResetText('Resets 12pm (UTC)', NOW, TZ), '2024-11-05T12:00:00.000Z');
  // no year shown, date in early January seen at the end of December = next year
  assert.equal(parseResetText('Resets Jan 2, 9pm (Europe/Warsaw)', Date.parse('2026-12-30T12:00:00Z'), 'UTC'), '2027-01-02T20:00:00.000Z');
  // DST: Warsaw is UTC+2 in summer
  assert.equal(parseResetText('Resets Jul 1, 21:00', NOW, TZ), '2025-07-01T19:00:00.000Z');
  assert.equal(parseResetText('Resets 9 Nov, 11:00', NOW, TZ), '2024-11-09T10:00:00.000Z');
  assert.equal(parseResetText('resets in 2h 15m', NOW, TZ), '2024-11-05T12:45:00.000Z');
  assert.equal(parseResetText('Refreshes in 3 days', NOW, TZ), '2024-11-08T10:30:00.000Z');
  assert.equal(parseResetText('Resets at 2024-11-07T14:00:00Z', NOW, TZ), '2024-11-07T14:00:00.000Z');
  assert.equal(parseResetText('Quota available', NOW, TZ), null);
  assert.equal(parseResetText('Resets 13pm', NOW, TZ), null);
  assert.equal(parseResetText('', NOW, TZ), null);
  // default time zone when the text has none; an unknown zone in parentheses falls back to the default
  assert.equal(parseResetText('Resets Nov 9, 11am', NOW, 'UTC'), '2024-11-09T11:00:00.000Z');
  assert.equal(parseResetText('Resets Nov 9, 11am (Mars/Olympus)', NOW, TZ), '2024-11-09T10:00:00.000Z');
  assert.equal(new Date(zonedToUtc(2026, 3, 29, 2, 30, TZ)).toISOString(), '2026-03-29T01:30:00.000Z');
});

// ---------- Claude Code /usage ----------

test('parseClaudeUsage: synthetic reading -> weekly all models 20% and Fable 10%, resets Dec 1 at noon UTC', () => {
  const rs = parseClaudeUsage(readFileSync(join(FIX, 'claude-usage.txt'), 'utf8'), NOW, 'UTC', 'hub');
  assert.deepEqual(rs.map(r => [r.limitId, r.label, r.usedPct, r.resetsAt, r.window.kind, r.window.minutes, r.models.join(',')]), [
    ['anthropic:week:all', 'Current week (all models)', 20, '2024-12-01T12:00:00.000Z', 'week', 10080, ''],
    ['anthropic:week:fable', 'Current week (Fable)', 10, '2024-12-01T12:00:00.000Z', 'week', 10080, 'Fable'],
  ]);
  assert.ok(rs.every(r => r.provider === 'anthropic' && r.tool === 'claude' && r.source.kind === 'probe' && r.source.machine === 'hub' && r.at === new Date(NOW).toISOString()));
});

test('parseClaudeUsage: session section with 9:30am, unknown extra sections, label on the bar line; failures throw', () => {
  const screen = [
    '   Current session',
    '   ████▌                                   9% used',
    '   Resets 9:30am (Europe/Warsaw)',
    '   Current week (all models)  ██████  40.5% used',
    '   Resets Nov 9, 11am (Europe/Warsaw)',
    '   Current week (Sonnet only)',
    '   █                                        2% used',
    '   Resets Nov 9, 11am (Europe/Warsaw)',
    '   Daily extra (beta)',
    '   ██                                       7% used',
    '   51%  Trim ~/dev/x/CLAUDE.md · 12k tokens per request',
  ].join('\n');
  const rs = parseClaudeUsage(screen, NOW, 'UTC', 'mac');
  assert.deepEqual(rs.map(r => [r.limitId, r.usedPct, r.resetsAt, r.window.kind]), [
    ['anthropic:5h', 9, '2024-11-06T08:30:00.000Z', '5h'],
    ['anthropic:week:all', 40.5, '2024-11-09T10:00:00.000Z', 'week'],
    ['anthropic:week:sonnet-only', 2, '2024-11-09T10:00:00.000Z', 'week'],
    ['anthropic:daily-extra-beta', 7, null, 'other'],
  ]);
  assert.deepEqual(rs[2].models, ['Sonnet']);
  assert.deepEqual(claudeSectionId('Current session (Opus)'), { limitId: 'anthropic:5h:opus', kind: '5h', minutes: 300, models: ['Opus'] });
  assert.throws(() => parseClaudeUsage('Loading usage…', NOW, 'UTC', 'mac'), /Current week/);
  assert.throws(() => parseClaudeUsage('Current week (all models)\n███ 140% used', NOW, 'UTC', 'mac'), /implausible/);
});

// ---------- agy /usage ----------

test('parseAgyUsage: synthetic account -> groups, models, remaining 100% = 0% used, account, ids from labels', () => {
  const p = parseAgyUsage(readFileSync(join(FIX, 'agy-usage.txt'), 'utf8'), NOW, TZ, 'hub');
  assert.equal(p.account, 'tester@example.com');
  assert.deepEqual(p.readings.map(r => [r.limitId, r.group, r.label, r.usedPct, r.resetsAt, r.window.kind, r.models.join(',')]), [
    ['google:gemini-models:week', 'GEMINI MODELS', 'Weekly Limit', 0, null, 'week', 'Gemini Flash,Gemini Pro'],
    ['google:gemini-models:5h', 'GEMINI MODELS', 'Five Hour Limit', 0, null, '5h', 'Gemini Flash,Gemini Pro'],
    ['google:claude-and-gpt-models:week', 'CLAUDE AND GPT MODELS', 'Weekly Limit', 0, null, 'week', 'Claude Opus,Claude Sonnet,GPT-OSS'],
    ['google:claude-and-gpt-models:5h', 'CLAUDE AND GPT MODELS', 'Five Hour Limit', 0, null, '5h', 'Claude Opus,Claude Sonnet,GPT-OSS'],
    ['google:gemini-4-argon:week', 'GEMINI 4 ARGON', 'Gemini 4 Argon Weekly Limit', 0, null, 'week', ''],
  ]);
  assert.ok(p.readings.every(r => r.provider === 'google' && r.tool === 'antigravity' && r.account === 'tester@example.com' && r.source.kind === 'probe'));
});

test('parseAgyUsage: a group that is not full (reset text), a new group, plan from the header; nothing -> throws', () => {
  const screen = [
    '      ▄▀▀▄        Antigravity CLI 1.4.12',
    '     ▀▀▀▀▀▀       tester@example.com (Google AI Pro)',
    '└ Models & Quota',
    '  Account: tester@example.com',
    'GEMINI MODELS',
    '  Models within this group: Gemini Flash, Gemini Pro',
    '  Weekly Limit Remaining',
    '    [██████████████████████████░░░░░░░░░░░░░░░░░░░░░░░░] 62.50%',
    '    Resets Nov 9, 11am (Europe/Warsaw)',
    '  Five Hour Limit Remaining',
    '    [██████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░] 12.00%',
    '    Quota resets in 2h 15m',
    'IMAGE MODELS',
    '  Models within this group: Imagen',
    '  Daily Limit Remaining',
    '    [██████████████████████████████████████████████████] 100.00%',
    '    Quota available',
    '  │Within each group, models share a weekly limit and a 5-hour limit. Quota is',
    '  (1–17 of 17 lines)',
  ].join('\n');
  const p = parseAgyUsage(screen, NOW, TZ, 'hub');
  assert.equal(p.plan, 'Google AI Pro');
  assert.deepEqual(p.readings.map(r => [r.limitId, r.usedPct, r.resetsAt, r.window.kind]), [
    ['google:gemini-models:week', 37.5, '2024-11-09T10:00:00.000Z', 'week'],
    ['google:gemini-models:5h', 88, '2024-11-05T12:45:00.000Z', '5h'],
    ['google:image-models:daily', 0, null, 'other'],
  ]);
  assert.throws(() => parseAgyUsage('└ Models & Quota\n  Account: x@y.z\n  loading…', NOW, TZ, 'hub'), /no limit/);
});

test('mergeScroll: pages of a scrolled view joined by the "(a–b of N lines)" indicator', () => {
  const view = (from: number, to: number, total: number, rows: string[]) => ['> ', '└ Models & Quota', ...rows, `  (${from}–${to} of ${total} lines)`, '  ↑/↓ Scroll'].join('\n');
  const content = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  const p1 = view(1, 8, 12, content.slice(0, 8));
  const p2 = view(5, 12, 12, content.slice(4, 12));
  assert.deepEqual(scrollInfo(p2)!.from, 5);
  const merged = mergeScroll([p1, p2]).split('\n');
  assert.deepEqual(merged.slice(2), content);
  assert.equal(mergeScroll(['no indicator']), 'no indicator');
});

// ---------- statusline ----------

test('statusline: every rate_limits window is logged under limits, old fields kept; readings from new and old lines', () => {
  const st = mkdtempSync(join(tmpdir(), 'lh-sl-'));
  const input = { session_id: 's1', model: { id: 'claude-opus-5-5', display_name: 'Opus' }, rate_limits: { five_hour: { used_percentage: 12, resets_at: 1730818800 }, seven_day: { used_percentage: 31, resets_at: 1731146400 }, spend_limit: { used_percentage: 4.5, resets_at: null }, other: { foo: 1 } } };
  const r = spawnSync(process.execPath, [STATUSLINE], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, LONGHALL_STATE_DIR: st } });
  assert.match(r.stdout, /5h 12% · week 31%/);
  // the same windows again: no new line; a change: a new line
  spawnSync(process.execPath, [STATUSLINE], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, LONGHALL_STATE_DIR: st } });
  input.rate_limits.spend_limit.used_percentage = 5;
  spawnSync(process.execPath, [STATUSLINE], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, LONGHALL_STATE_DIR: st } });
  const lines = readFileSync(join(st, 'rate-limits.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[0].five_hour_pct, lines[0].seven_day_pct, lines[0].seven_day_resets_at], [12, 31, 1731146400]);
  assert.deepEqual(Object.keys(lines[0].limits), ['five_hour', 'seven_day', 'spend_limit']);
  const rs = statuslineReadings(lines[1], 'mac');
  assert.deepEqual(rs.map(x => [x.limitId, x.usedPct, x.resetsAt, x.window.kind]), [
    ['anthropic:5h', 12, '2024-11-05T15:00:00.000Z', '5h'],
    ['anthropic:week:all', 31, '2024-11-09T10:00:00.000Z', 'week'],
    ['anthropic:spend-limit', 5, null, 'other'],
  ]);
  assert.equal(rs[0].source.sessionId, 's1');
  // a 0.12 line (no limits map)
  const old = statuslineReadings({ ts: '2024-11-05T09:58:11.997Z', session_id: 'x', five_hour_pct: null, five_hour_resets_at: null, seven_day_pct: 31, seven_day_resets_at: 1731146400 }, 'hub');
  assert.deepEqual(old.map(x => [x.limitId, x.usedPct, x.source.kind, x.source.machine]), [['anthropic:week:all', 31, 'statusline', 'hub']]);
  assert.deepEqual(statuslineReadings({ ts: 'bad' }, 'hub'), []);
  // a scoped weekly key from a future Claude Code
  assert.equal(statuslineReadings({ ts: '2024-11-05T09:00:00Z', limits: { seven_day_fable: { used_percentage: 5, resets_at: 1731146400 } } }, 'hub')[0].limitId, 'anthropic:week:fable');
});

test('statusline 0.27.3: a line per change of the session, an idle session repeating its own value is not logged again', () => {
  const st = mkdtempSync(join(tmpdir(), 'lh-sl-'));
  // the format of 0.27.2 (a bare windows key) is read as no state
  writeFileSync(join(st, 'rate-limits.last'), JSON.stringify({ seven_day: { used_percentage: 1, resets_at: 1731146400 } }));
  const run = (sid: string, pct: number) => spawnSync(process.execPath, [STATUSLINE], { input: JSON.stringify({ session_id: sid, rate_limits: { seven_day: { used_percentage: pct, resets_at: 1731146400 } } }), encoding: 'utf8', env: { ...process.env, LONGHALL_STATE_DIR: st, CLAUDE_CONFIG_DIR: '' } });
  run('idle', 19); run('busy', 77); run('idle', 19); run('busy', 77); run('busy', 78); run('idle', 19); run('other', 78);
  const lines = readFileSync(join(st, 'rate-limits.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lines.map(l => [l.session_id, l.seven_day_pct]), [['idle', 19], ['busy', 77], ['busy', 78], ['other', 78]]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(st, 'rate-limits.last'), 'utf8')).sessions).sort(), ['busy', 'idle', 'other']);
});

test('0.27.3: idle sessions repeating their stale 19-37% (older statusline lines) are no reset in the middle of the week', () => {
  // the sequence of 9 Dec 2026 with dates moved to November 2024: idle sessions i1-i3 on the hub repeat the values of
  // their last request while the owner works at 75-81% on the Mac
  const W = '2024-11-09T10:00:00.000Z';
  const mk = (at: string, sid: string, pct: number, machine: string): LimitReading => ({ provider: 'anthropic', account: null, tool: 'claude', limitId: 'anthropic:week:all', label: 'w', models: [], window: { minutes: 10080, kind: 'week' }, usedPct: pct, resetsAt: W, source: { kind: 'statusline', machine, sessionId: sid }, at: `2024-11-05T${at}.000Z` });
  const seq = [
    mk('03:53:24', 'i1', 27, 'hub'), mk('04:06:17', 'i2', 37, 'hub'), mk('04:31:59', 'i3', 19, 'hub'), mk('05:11:00', 'a', 75, 'mac'),
    mk('05:33:42', 'i3', 19, 'hub'), mk('05:48:38', 'i1', 27, 'hub'), mk('06:01:48', 'i2', 37, 'hub'), mk('07:04:59', 'h1', 76, 'hub'), mk('07:23:00', 'b', 77, 'mac'), mk('07:30:52', 'h2', 77, 'hub'),
    mk('07:45:44', 'i3', 19, 'hub'), mk('07:46:05', 'i1', 27, 'hub'), mk('07:56:00', 'c', 79, 'mac'), mk('08:00:56', 'i2', 37, 'hub'), mk('08:04:11', 'b', 80, 'mac'),
  ];
  const marked = markRepeats(seq);
  assert.deepEqual(marked.filter(r => r.repeat).map(r => [r.source.sessionId, r.at.slice(11, 19)]), [['i3', '05:33:42'], ['i1', '05:48:38'], ['i2', '06:01:48'], ['i3', '07:45:44'], ['i1', '07:46:05'], ['i2', '08:00:56']]);
  for (const until of ['07:47:00', '08:01:00', '08:05:00']) {
    const upTo = (rs: LimitReading[]) => rs.filter(r => r.at <= `2024-11-05T${until}.000Z`);
    const byMachine = ['hub', 'mac'].flatMap(m => compactReadings(upTo(marked).filter(r => r.source.machine === m)));
    const l = reconcile(byMachine, Date.parse(`2024-11-05T${until}.000Z`))[0];
    assert.ok(l.usedPct! >= 77, `${until}: ${l.usedPct}`);
    assert.equal(l.midReset, undefined);
    // before 0.27.3 (no repeat marks) the same readings showed 27% and 37%
    const old = reconcile(['hub', 'mac'].flatMap(m => compactReadings(upTo(seq).filter(r => r.source.machine === m))), Date.parse(`2024-11-05T${until}.000Z`))[0];
    if (until !== '08:05:00') assert.ok(old.usedPct! < 40, `${until} old: ${old.usedPct}`);
  }
});

test('compactReadings: per limit and window only the highest (earliest on a tie) and the newest reading', () => {
  const mk = (pct: number, at: string): LimitReading => ({ provider: 'anthropic', account: null, tool: 'claude', limitId: 'anthropic:week:all', label: 'w', models: [], window: { minutes: 10080, kind: 'week' }, usedPct: pct, resetsAt: '2024-11-09T10:00:00.000Z', source: { kind: 'statusline', machine: 'm' }, at });
  const c = compactReadings([mk(10, '2024-11-05T08:00:00Z'), mk(12, '2024-11-05T09:00:00Z'), mk(12, '2024-11-05T09:30:00Z'), mk(11, '2024-11-05T10:00:00Z')]);
  assert.deepEqual(c.map(r => [r.usedPct, r.at]), [[12, '2024-11-05T09:00:00Z'], [11, '2024-11-05T10:00:00Z']]);
});

// ---------- a reset in the middle of the window (0.18.13) ----------

// The sequence of a real statusline log around an early weekly reset (Claude Code keeps resets_at, the % drops),
// with session ids replaced and the dates moved to November 2024: the day before, sessions show 91-100% (one idle
// session shows a stale 47% once); after the reset a new session shows 0%, and for about 12 minutes every older
// session first shows its stale 86-100% once and 2 s later its own 0-2%.
const RESET_SEQ: [string, string, number][] = [
  ['06 14:12:10', 's1', 99], ['06 14:37:37', 's2', 91], ['06 14:37:38', 's3', 99], ['06 14:42:53', 's4', 92], ['06 14:43:06', 's4', 99],
  ['06 15:21:11', 's5', 47], ['06 15:21:12', 's6', 99], ['06 15:21:13', 's7', 93], ['06 15:21:13', 's8', 99], ['06 16:07:26', 's9', 100],
  ['06 16:22:51', 's5', 99], ['06 16:31:56', 's6', 100], ['07 05:48:04', 's10', 0], ['07 05:57:31', 's9', 100], ['07 05:57:33', 's9', 0],
  ['07 05:58:02', 's2', 99], ['07 05:58:02', 's10', 1], ['07 05:58:04', 's2', 0], ['07 05:58:04', 's10', 1], ['07 05:58:07', 's2', 0],
  ['07 05:58:07', 's10', 1], ['07 05:58:09', 's5', 99], ['07 05:58:11', 's5', 1], ['07 05:58:14', 's7', 99], ['07 05:58:16', 's7', 1],
  ['07 05:59:16', 's6', 100], ['07 05:59:17', 's10', 1], ['07 05:59:18', 's6', 100], ['07 05:59:18', 's10', 1], ['07 05:59:53', 's11', 89],
  ['07 05:59:53', 's10', 1], ['07 05:59:54', 's11', 89], ['07 05:59:54', 's10', 1], ['07 06:00:06', 's12', 86], ['07 06:00:07', 's8', 99],
  ['07 06:00:07', 's5', 1], ['07 06:00:07', 's12', 86], ['07 06:00:07', 's8', 1], ['07 06:00:19', 's10', 2], ['07 06:00:22', 's8', 1],
  ['07 06:00:26', 's8', 2], ['07 06:00:29', 's6', 1], ['07 06:00:30', 's6', 2], ['07 06:00:30', 's11', 1], ['07 06:00:30', 's10', 2],
  ['07 06:00:32', 's12', 1], ['07 06:00:33', 's6', 2],
];
const weekReading = (day: string, session: string | null, pct: number, machine = 'mac', kind: LimitReading['source']['kind'] = 'statusline'): LimitReading => ({
  provider: 'anthropic', account: null, tool: 'claude', limitId: 'anthropic:week:all', label: 'Current week (all models)', models: [], window: { minutes: 10080, kind: 'week' },
  usedPct: pct, resetsAt: '2024-11-09T20:00:00.000Z', source: { kind, machine, sessionId: session }, at: `2024-11-${day.slice(0, 2)}T${day.slice(3)}.000Z`,
});
const weekOf = (rs: LimitReading[], at: string) => reconcile(rs, Date.parse(at)).find(l => l.limitId === 'anthropic:week:all')!;

test('reconcile: an early weekly reset with the same resets_at counts from the drop; stale old-session readings do not bring 100% back', () => {
  const rs = RESET_SEQ.map(([t, s, p]) => weekReading(t, s, p));
  // after every reading, as the hub would see it then (full log and the agent's compacted readings)
  const seen: [string, number, number][] = [];
  for (let i = 1; i <= rs.length; i++) {
    const at = rs[i - 1].at;
    seen.push([at, weekOf(rs.slice(0, i), at).usedPct!, weekOf(compactReadings(rs.slice(0, i)), at).usedPct!]);
  }
  const val = (at: string) => seen.filter(x => x[0] === `2024-11-${at}.000Z`).pop()!;
  // the day before: 100%; the stale 47% of an idle session changes nothing
  assert.deepEqual(val('06T15:21:11').slice(1), [99, 99]);
  assert.deepEqual(val('06T16:31:56').slice(1), [100, 100]);
  // one low reading after the reset is not enough (it could be a stale session)
  assert.deepEqual(val('07T05:48:04').slice(1), [100, 100]);
  // confirmed when an old session drops from its own 100% to 0%
  assert.deepEqual(val('07T05:57:33').slice(1), [0, 0]);
  // from the last stale reading on, the value stays at the new level
  for (const [at, full, compact] of seen.filter(x => x[0] >= '2024-11-07T06:00:08')) {
    assert.ok(full <= 2 && compact <= 2, `${at}: ${full}% / ${compact}%`);
  }
  // the state at 06:05 (the routine decision): 2%, current window, the drop noted
  const now = '2024-11-07T06:05:00.000Z';
  const l = weekOf(rs, now);
  assert.equal(l.usedPct, 2);
  assert.equal(l.state, 'ok');
  assert.equal(l.resetsAt, '2024-11-09T20:00:00.000Z');
  assert.equal(l.value!.at, '2024-11-07T06:00:19.000Z');
  assert.ok(l.midReset && l.midReset >= '2024-11-07T05:48:04.000Z', l.midReset);
  assert.equal(weekOf(compactReadings(rs), now).usedPct, 2);
  // the compacted readings keep both parts; the part after the drop is marked for the hub
  const c = compactReadings(rs);
  assert.deepEqual(c.filter(r => !r.since).map(r => r.usedPct).sort((a, b) => b - a)[0], 100);
  assert.ok(c.some(r => r.since && r.usedPct === 2));
  // a second machine that only saw the old week (older agent, nothing compacted with since) does not bring 100% back
  const other = [weekReading('06 16:40:00', 'x1', 100, 'hub'), weekReading('06 17:00:00', 'x2', 100, 'hub')];
  assert.equal(weekOf([...compactReadings(rs), ...other], now).usedPct, 2);
  // without the reset the old behaviour holds: the highest reading of the window
  assert.equal(weekOf(rs.filter(r => r.at < '2024-11-07'), '2024-11-06T17:00:00.000Z').usedPct, 100);
});

test('windowSegment: what does and does not count as a reset in the middle of a window', () => {
  const R = (t: string, s: string | null, p: number, kind: LimitReading['source']['kind'] = 'statusline') => weekReading(t, s, p, 'mac', kind);
  const cur = (rs: LimitReading[]) => { const w = windowSegment(rs); return [Math.max(...w.current.map(r => r.usedPct)), w.since]; };
  // no drop: everything
  assert.deepEqual(cur([R('06 10:00:00', 'a', 40), R('06 11:00:00', 'b', 50)]), [50, null]);
  // a drop of less than 20 points (rounding, stale by a few points) is not a reset
  assert.deepEqual(cur([R('06 10:00:00', 'a', 60), R('06 11:00:00', 'b', 45), R('06 11:01:00', 'c', 44)]), [60, null]);
  // two low readings in a row (one session or two): confirmed, counted from the first low one
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'b', 5), R('06 11:01:00', 'b', 6)]), [6, '2024-11-06T11:00:00.000Z']);
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'b', 5), R('06 11:01:00', 'c', 6)]), [6, '2024-11-06T11:00:00.000Z']);
  // low readings of resumed idle sessions with fresh higher ones in between (a real log, 50 minutes apart): no reset
  assert.deepEqual(cur([R('06 07:32:14', 'a', 62), R('06 07:39:37', 'b', 37), R('06 07:39:41', 'c', 57), R('06 08:10:40', 'a', 63), R('06 08:30:45', 'd', 48), R('06 08:31:15', 'e', 35), R('06 08:31:21', 'e', 63)]), [63, null]);
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'b', 5), R('06 11:01:00', 'a', 90), R('06 11:02:00', 'c', 6)]), [90, null]);
  // one session's own drop: confirmed by one reading
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'a', 3)]), [3, '2024-11-06T11:00:00.000Z']);
  // a probe (never stale) confirms alone; a single statusline reading of another session does not
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', null, 4, 'probe')]), [4, '2024-11-06T11:00:00.000Z']);
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'b', 4)]), [90, null]);
  // a false drop lasts only until the next real reading: a higher one joins the new part
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'b', 30), R('06 11:01:00', 'c', 31), R('06 11:02:00', 'a', 91)]), [91, '2024-11-06T11:00:00.000Z']);
  // an unconfirmed low reading at the end stays pending and is not marked for the hub
  const tail = [R('06 10:00:00', 'a', 90), R('06 11:00:00', 'a', 3), R('06 11:01:00', 'b', 95), R('06 11:02:00', 'c', 4)];
  assert.deepEqual(windowSegment(tail).pending.map(r => r.usedPct), [4]);
  assert.deepEqual(compactReadings(tail).map(r => [r.usedPct, r.since ?? null]), [[90, null], [4, null], [95, '2024-11-06T11:00:00.000Z']]);
  assert.equal(reconcile(compactReadings(tail), Date.parse('2024-11-06T11:05:00Z'))[0].usedPct, 95);
  // after a confirmed reset, real usage grows again past 20 points: no new reset, the value follows
  assert.deepEqual(cur([R('06 10:00:00', 'a', 90), R('06 11:00:00', 'a', 3), R('07 11:00:00', 'b', 40), R('08 11:00:00', 'b', 70)]), [70, '2024-11-06T11:00:00.000Z']);
});

test('reconcile: usage after a reset in the middle of the week grows back to within 20 points of the old 100% (0.18.26)', () => {
  // the user's week of 2026-11-18: 100% on Wednesday, reset early on Thursday, 85% on Friday; the hub sees only the
  // compacted readings of two machines (the part before the reset unmarked, the part after it marked `since`) and a probe
  const full = (machine: string, t0: string, s: string) => [
    weekReading('06 12:00:00', `${s}1`, 95, machine), weekReading('06 16:18:00', `${s}1`, 100, machine),
    weekReading(`07 ${t0}`, `${s}2`, 1, machine), weekReading('07 06:10:00', `${s}2`, 2, machine),
    weekReading('08 08:00:00', `${s}3`, 50, machine), weekReading('08 15:47:00', `${s}3`, 85, machine),
  ];
  const mac = compactReadings(full('mac', '05:00:00', 'm')), hub = compactReadings(full('hub', '06:00:00', 'h'));
  assert.ok(mac.some(r => r.since && r.usedPct === 85) && mac.some(r => !r.since && r.usedPct === 100));
  const probe = weekReading('08 16:35:00', null, 85, 'hub', 'probe');
  const now = '2024-11-08T16:50:00.000Z';
  const l = weekOf([...mac, ...hub, probe], now);
  assert.equal(l.usedPct, 85);
  assert.equal(l.midReset, '2024-11-07T05:00:00.000Z');
  // and at 81% (the first value within 20 points of 100) as well, from one machine alone
  const at81 = compactReadings([...full('mac', '05:00:00', 'm').slice(0, 4), weekReading('08 14:00:00', 'm3', 81, 'mac')]);
  assert.equal(weekOf(at81, now).usedPct, 81);
});

// ---------- Codex ----------

test('codex: rollout token_count rate_limits and app-server rateLimitsByLimitId -> one reading per window', () => {
  const roll = { limit_id: 'codex', limit_name: null, primary: { used_percent: 94.0, window_minutes: 10080, resets_at: 1731146400 }, secondary: null, credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'prolite' };
  const a = codexSnapshotReadings(roll, null, { kind: 'codex-rollout', machine: 'mac', at: '2024-11-05T10:00:00.000Z', sessionId: 'th-1' });
  assert.deepEqual(a.map(r => [r.limitId, r.label, r.usedPct, r.resetsAt, r.window.minutes, r.window.kind, r.plan, r.source.sessionId]), [
    ['openai:codex:primary', 'Codex weekly limit', 94, new Date(1731146400 * 1000).toISOString(), 10080, 'week', 'prolite', 'th-1'],
  ]);
  const resp = {
    rateLimits: { limitId: 'codex', primary: { usedPercent: 94, windowDurationMins: 10080, resetsAt: 1731146400 }, secondary: null, planType: 'prolite' },
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', limitName: null, primary: { usedPercent: 94, windowDurationMins: 10080, resetsAt: 1731146400 }, secondary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1730818800 }, planType: 'prolite' },
      'gpt-6-codex-max': { limitId: 'gpt-6-codex-max', limitName: 'GPT-6 Codex Max', primary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1731146400 }, secondary: null, planType: 'prolite' },
    },
  };
  const b = codexAppServerReadings(resp, { machine: 'hub', at: '2024-11-05T10:05:00.000Z', account: 'abc123' });
  assert.deepEqual(b.map(r => [r.limitId, r.label, r.usedPct, r.window.kind, r.account, r.source.kind]), [
    ['openai:codex:primary', 'Codex weekly limit', 94, 'week', 'abc123', 'codex-appserver'],
    ['openai:codex:secondary', 'Codex 5-hour limit', 20, '5h', 'abc123', 'codex-appserver'],
    ['openai:gpt-6-codex-max:primary', 'GPT-6 Codex Max weekly limit', 3, 'week', 'abc123', 'codex-appserver'],
  ]);
  // no map: the main snapshot
  assert.deepEqual(codexAppServerReadings({ rateLimits: resp.rateLimits, rateLimitsByLimitId: null }, { machine: 'hub', at: '2024-11-05T10:05:00.000Z' }).map(r => r.limitId), ['openai:codex:primary']);
  assert.deepEqual(codexSnapshotReadings(null, null, { kind: 'codex-rollout', machine: 'm', at: 'x' }), []);
});

// ---------- probe drivers against scripted TUIs ----------

const RULE = '─'.repeat(60);
/** A scripted Claude Code: trust dialog, input box, /usage screen, /exit. Records every submitted line. */
class FakeClaude implements Tty {
  state: 'trust' | 'ready' | 'usage' | 'exited' = 'trust';
  sel = 0; typed = ''; submitted: string[] = []; keyLog: string[] = [];
  constructor(private usage: string, trust = true) { if (!trust) this.state = 'ready'; }
  async capture() {
    if (this.state === 'exited') throw new Error('no session');
    if (this.state === 'trust') return ['Quick safety check: Is this a project you created or one you trust?', '', `${this.sel === 0 ? '❯' : ' '} 1. No, exit`, `${this.sel === 1 ? '❯' : ' '} 2. Yes, I trust this folder`, '', 'Enter to confirm · Esc to cancel'].join('\n');
    if (this.state === 'usage') return this.usage;
    return this.ready(false);
  }
  /** an empty input shows a dimmed placeholder (SGR 2), as Claude Code 2.1.317 does */
  ready(esc: boolean) {
    const input = this.typed || (esc ? '\x1b[2mTry "how do I log an error?"\x1b[0m' : 'Try "how do I log an error?"');
    return ['Claude Code v2.1.317', RULE, `❯\u00a0${input}`, RULE, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
  }
  async captureEsc() { if (this.state === 'ready') return this.ready(true); return this.capture(); }
  async keys(...ks: string[]) {
    for (const k of ks) {
      this.keyLog.push(k);
      if (this.state === 'trust') { if (k === 'Down') this.sel = 1; if (k === 'Up') this.sel = 0; if (k === 'Enter') { if (this.sel === 1) this.state = 'ready'; else this.state = 'exited'; } continue; }
      if (this.state === 'usage') { if (k === 'Escape') this.state = 'ready'; continue; }
      if (this.state === 'ready') {
        if (k === 'Escape') this.typed = '';
        if (k === 'Enter') { this.submitted.push(this.typed); if (this.typed === '/usage') this.state = 'usage'; else if (this.typed === '/exit') this.state = 'exited'; this.typed = ''; }
      }
    }
  }
  async literal(t: string) { this.keyLog.push(`literal:${t}`); if (this.state === 'ready') this.typed += t; }
  async alive() { return this.state !== 'exited'; }
  async kill() { this.state = 'exited'; }
}

function fakeEnv(): ProbeEnv { let t = NOW; return { now: () => t, sleep: async ms => { t += ms; }, tz: 'UTC', deadline: NOW + 45e3 }; }

test('probeClaude: trust dialog answered Yes for the probe dir, /usage opened and parsed, /exit; nothing else submitted', async () => {
  const tty = new FakeClaude(readFileSync(join(FIX, 'claude-usage.txt'), 'utf8'));
  const out = await probeClaude(tty, fakeEnv(), 'hub');
  assert.equal(out.status, 'ok');
  assert.deepEqual(out.readings.map(r => [r.limitId, r.usedPct]), [['anthropic:week:all', 20], ['anthropic:week:fable', 10]]);
  assert.deepEqual(tty.submitted, ['/usage', '/exit']);
  assert.deepEqual(tty.keyLog.slice(0, 2), ['Down', 'Enter']);
  assert.equal(tty.state, 'exited');
});

test('probeClaude: a section that loads 2.5 s after the first is still read (0.27.3: Fable missing on a second account)', async () => {
  const full = readFileSync(join(FIX, 'claude-usage.txt'), 'utf8');
  // the screen without the Fable section first, as /usage showed it on the second account
  const partial = full.split('\n').filter((_, i) => i < 10 || i > 12).join('\n');
  const tty = new FakeClaude(full, false);
  let shown = 0;
  const capture = tty.capture.bind(tty);
  tty.capture = async () => { const s = await capture(); if (tty.state !== 'usage') return s; return shown++ < 5 ? partial : full; };
  const out = await probeClaude(tty, fakeEnv(), 'hub');
  assert.deepEqual(out.readings.map(r => [r.limitId, r.usedPct]), [['anthropic:week:all', 20], ['anthropic:week:fable', 10]]);
  assert.deepEqual(tty.submitted, ['/usage', '/exit']);
});

test('probeClaude: a screen that never shows the limits fails without readings and submits only /usage', async () => {
  const tty = new FakeClaude('   Settings  Status   Config   Usage\n   Loading usage…', false);
  await assert.rejects(probeClaude(tty, fakeEnv(), 'hub'), (e: any) => /Current week/.test(e.message) && e.status === 'error' && /Loading usage/.test(e.raw));
  assert.deepEqual(tty.submitted, ['/usage']);
});

/** A scripted agy: trust prompt (Yes preselected), input line, a scrolled /usage view in two pages, /exit. */
class FakeAgy implements Tty {
  state: 'trust' | 'ready' | 'usage' | 'exited' = 'trust';
  typed = ''; page = 0; submitted: string[] = []; keyLog: string[] = [];
  constructor(private pages: string[]) {}
  async capture() {
    if (this.state === 'exited') throw new Error('no session');
    if (this.state === 'trust') return ['Accessing workspace:', '', 'Do you trust the contents of this project?', '', '> Yes, I trust this folder', '  No, exit', '', '  ↑/↓ Navigate · enter Confirm'].join('\n');
    if (this.state === 'usage') return this.pages[this.page];
    return [' Antigravity CLI 1.4.12', RULE, `>${this.typed ? ' ' + this.typed : ''}`, RULE, '? for shortcuts'].join('\n');
  }
  async keys(...ks: string[]) {
    for (const k of ks) {
      this.keyLog.push(k);
      if (this.state === 'trust') { if (k === 'Enter') this.state = 'ready'; continue; }
      if (this.state === 'usage') { if (k === 'Escape') this.state = 'ready'; if (k === 'NPage') this.page = Math.min(this.page + 1, this.pages.length - 1); continue; }
      if (this.state === 'ready') {
        if (k === 'Escape') this.typed = '';
        if (k === 'Enter') { this.submitted.push(this.typed); if (this.typed === '/usage') this.state = 'usage'; else if (this.typed === '/exit') this.state = 'exited'; this.typed = ''; }
      }
    }
  }
  async literal(t: string) { this.keyLog.push(`literal:${t}`); if (this.state === 'ready') this.typed += t; }
  async alive() { return this.state !== 'exited'; }
  async kill() { this.state = 'exited'; }
}

test('probeAntigravity: trust prompt, /usage with a second page merged, /exit; only slash commands submitted', async () => {
  const rows = readFileSync(join(FIX, 'agy-usage.txt'), 'utf8').split('\n').filter(l => !/lines\)|Scroll ·/.test(l) && l.trim());
  // a view of n - 8 rows: page 1 = rows 1..n-8, page 2 = rows 9..n (pgdown stops at the end), as in the real capture
  const n = rows.length;
  const page = (a: number, b: number) => [...rows.slice(a - 1, b), `  (${a}–${b} of ${n} lines)`, '  ↑/↓ Scroll · pgup/pgdown Page · esc Close'].join('\n');
  const tty = new FakeAgy([page(1, n - 8), page(9, n)]);
  const out = await probeAntigravity(tty, fakeEnv(), 'hub');
  assert.equal(out.status, 'ok');
  assert.equal(out.account, 'tester@example.com');
  assert.deepEqual(out.readings.map(r => r.limitId), ['google:gemini-models:week', 'google:gemini-models:5h', 'google:claude-and-gpt-models:week', 'google:claude-and-gpt-models:5h', 'google:gemini-4-argon:week']);
  assert.deepEqual(tty.submitted, ['/usage', '/exit']);
  assert.ok(tty.keyLog.includes('NPage'));
});

// ---------- guards ----------

test('cleanupProbeSessions: kills only lh-probe-* sessions older than 2 minutes', async () => {
  const nowS = Math.floor(NOW / 1000);
  const calls: string[][] = [];
  const tmux = async (args: string[]) => {
    calls.push(args);
    if (args[0] === 'list-sessions') return [`assistant|:|${nowS - 9999}`, `lh-probe-claude-1|:|${nowS - 300}`, `lh-probe-agy-2|:|${nowS - 30}`, `longhall-agent|:|${nowS - 9999}`, `lh-probe-x|:|${nowS - 121}`].join('\n');
    return '';
  };
  const killed = await cleanupProbeSessions(tmux, NOW);
  assert.deepEqual(killed, ['lh-probe-claude-1', 'lh-probe-x']);
  assert.deepEqual(calls.filter(c => c[0] === 'kill-session').map(c => c[2]), ['=lh-probe-claude-1', '=lh-probe-x']);
  assert.deepEqual(await cleanupProbeSessions(async () => { throw new Error('no server'); }, NOW), []);
});

test('LimitsAgent: one probe per provider at a time, minimum interval, failure keeps the last good readings and the raw screen', async () => {
  const st = mkdtempSync(join(tmpdir(), 'lh-limits-'));
  let t = NOW;
  let runs = 0;
  let mode: 'ok' | 'fail' = 'ok';
  let release: () => void = () => {};
  const opened: string[] = [];
  const agent = new LimitsAgent({
    machine: 'hub', stateDir: st, tmux: async () => '', claudePath: 'claude', agyPath: () => null, tz: 'UTC',
    codex: { readings: () => [], probe: async () => ({ readings: [], error: 'codex not installed', installed: false }) },
    now: () => t, sleep: async () => {},
    openTty: async (name, cwd) => { opened.push(`${name}@${cwd}`); return new FakeClaude('', false); },
    drivers: {
      anthropic: async () => {
        runs++;
        await new Promise<void>(r => { release = r; });
        if (mode === 'fail') { const { ProbeError } = await import('../limits/tui.mjs'); throw new ProbeError('parse: no "Current week"', 'error', 'SCREEN TEXT'); }
        return { status: 'ok', readings: parseClaudeUsage(readFileSync(join(FIX, 'claude-usage.txt'), 'utf8'), t, 'UTC', 'hub') };
      },
    },
  });
  const p1 = agent.probe('anthropic');
  const p2 = agent.probe('anthropic');
  await new Promise(r => setTimeout(r, 10));
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(runs, 1, 'never two probes of one provider at once');
  assert.deepEqual([r1.status, r1.ran, r2.status, r2.ran], ['ok', true, 'ok', false]);
  assert.match(opened[0], /^lh-probe-claude-\d+-\d+@.*\/probe\/claude$/);
  // too soon
  t += 60e3;
  const r3 = await agent.probe('anthropic');
  assert.deepEqual([r3.status, r3.ran, runs], ['too-soon', false, 1]);
  assert.equal(r3.readings.length, 2, 'the last good readings come back');
  // after the interval a failing probe: last good readings kept, error and raw capture stored
  t += 61e3;
  mode = 'fail';
  const p4 = agent.probe('anthropic');
  await new Promise(r => setTimeout(r, 10));
  release();
  const r4 = await p4;
  assert.deepEqual([r4.status, r4.ran, r4.readings.length], ['error', true, 2]);
  assert.match(r4.error!, /Current week/);
  assert.match(readFileSync(agent.failedPath('anthropic'), 'utf8'), /SCREEN TEXT/);
  const rd = agent.readings();
  assert.equal(rd.probes.anthropic.status, 'error');
  assert.deepEqual(rd.readings.filter(r => r.source.kind === 'probe').map(r => r.limitId).sort(), ['anthropic:week:all', 'anthropic:week:fable']);
  // agy missing / codex missing: unavailable, no tmux session at all
  const g = await agent.probe('google');
  assert.deepEqual([g.status, /not installed/.test(g.error!)], ['unavailable', true]);
  const o = await agent.probe('openai');
  assert.equal(o.status, 'unavailable');
  assert.equal(opened.length, 2);
  assert.equal((await agent.probe('nope')).status, 'unavailable');
  assert.ok(!existsSync(agent.failedPath('google')));
});

test('LimitsAgent (0.24.4): the Claude probe runs with its own no-op statusline, so the user-level one never logs its limits untagged', async () => {
  const st = mkdtempSync(join(tmpdir(), 'lh-limits-'));
  let argv: string[] = [];
  const agent = new LimitsAgent({
    machine: 'mac', stateDir: st, tmux: async () => '', claudePath: 'claude', agyPath: () => null, tz: 'UTC',
    codex: { readings: () => [], probe: async () => ({ readings: [], error: 'codex not installed', installed: false }) },
    now: () => NOW, sleep: async () => {},
    openTty: async (_n, _c, a) => { argv = a; return new FakeClaude('', false); },
    drivers: { anthropic: async () => ({ status: 'ok', readings: [] }) },
  });
  await agent.probe('anthropic');
  const i = argv.indexOf('--settings');
  assert.ok(i > argv.indexOf('claude'), 'flag passed to claude, after the binary');
  assert.deepEqual(JSON.parse(argv[i + 1]), { statusLine: { type: 'command', command: 'true' } });
});

test('displayLabel (0.14.0): provider groups name the limit with its window; ungrouped labels stay', () => {
  assert.equal(displayLabel({ label: 'Five Hour Limit', group: 'GEMINI MODELS', window: { kind: '5h' } }), 'Gemini models · 5 h');
  assert.equal(displayLabel({ label: 'Weekly Limit', group: 'CLAUDE AND GPT MODELS', window: { kind: 'week' } }), 'Claude and GPT · week');
  assert.equal(displayLabel({ label: 'Gemini 4 Argon Weekly Limit', group: 'GEMINI 4 ARGON', window: { kind: 'week' } }), 'Gemini 4 Argon · week');
  assert.equal(displayLabel({ label: 'Current week (Fable)', group: null, window: { kind: 'week' } }), 'Current week (Fable)');
});

test('reconcile (0.24.3): readings without an account never join an account profile - the owner keeps their own week', () => {
  const own = weekReading('06 10:00:00', 'a1', 98);
  const prof: LimitReading = { ...weekReading('06 11:00:00', 'p1', 0), account: 'profile:second', resetsAt: '2024-11-12T01:00:00.000Z' };
  const all = reconcile([own, prof], Date.parse('2024-11-06T11:05:00Z')).filter(l => l.limitId === 'anthropic:week:all');
  assert.deepEqual(all.map(l => [l.account, l.usedPct]).sort(), [[null, 98], ['profile:second', 0]]);
  // a real (non-profile) account still takes in readings without one, as before
  const named: LimitReading = { ...weekReading('06 11:00:00', 'b1', 40), account: 'me@x' };
  const two = reconcile([own, named], Date.parse('2024-11-06T11:05:00Z')).filter(l => l.limitId === 'anthropic:week:all');
  assert.deepEqual(two.map(l => [l.account, l.usedPct]), [['me@x', 98]]);
});
