// Synthetic usage timeline; all account readings and limit events are invented.
// Limit periods: limit week from the anchor (epoch, DST change on 2024-10-27), 5-hour windows, suspects per session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { periodOf, periodsBetween, bucketByPeriod, weeklyAnchor, fiveHourWindows, currentWindow, periodLabel, fmtLocalShort, fmtRemaining, WEEK_MS, FIVE_HOURS_MS } from '../lib/periods.mjs';
import { aggregate } from '../lib/aggregate.mjs';
import type { Weights } from '../lib/weights.mjs';
import type { AnyRecord, MsgRecord } from '../collect.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const weights: Weights = JSON.parse(readFileSync(join(here, '..', '..', 'weights.json'), 'utf8'));
const TZ = 'Europe/Warsaw';
// Synthetic seven_day_resets_at: Sat 9 Nov 2024 11:00 CET = 10:00 UTC.
const ANCHOR = 1731146400 * 1000;
const H = 3600e3;

test('anchor: latest seven_day_resets_at, fallback anchor without readings, NaN without anything', () => {
  assert.equal(weeklyAnchor([{ seven_day_resets_at: 1730541600 }, { seven_day_resets_at: 1731146400 }, { seven_day_resets_at: null }]), ANCHOR);
  assert.equal(weeklyAnchor([], '2024-11-02T10:00:00Z'), Date.parse('2024-11-02T10:00:00Z'));
  assert.ok(Number.isNaN(weeklyAnchor([{ seven_day_resets_at: null }])));
});

test('limit week: current period Sat 02 Nov 11:00 - Sat 09 Nov 11:00 (CET)', () => {
  const now = Date.parse('2024-11-04T08:00:00Z');
  const p = periodOf(ANCHOR, now);
  assert.equal(p.start, Date.parse('2024-11-02T10:00:00Z'));
  assert.equal(p.end, ANCHOR);
  assert.equal(periodLabel(p, TZ), 'Sat 02 Nov 11:00 - Sat 09 Nov 11:00');
});

test('boundary: a message exactly at the reset belongs to the new period, 1 ms earlier to the old one', () => {
  const reset = Date.parse('2024-11-02T10:00:00Z');
  assert.equal(periodOf(ANCHOR, reset).start, reset);
  assert.equal(periodOf(ANCHOR, reset - 1).start, reset - WEEK_MS);
  assert.equal(periodOf(ANCHOR, reset - 1).end, reset);
  // an anchor in the future and in the past gives the same grid
  assert.equal(periodOf(ANCHOR - 5 * WEEK_MS, reset).start, reset);
  assert.equal(periodOf(ANCHOR + 3 * WEEK_MS, reset + 1).start, reset);
});

test('DST change on 2024-10-27 (CEST -> CET): a period is exactly 7 x 24 h, in local time it starts at 12:00 and ends at 11:00', () => {
  // 2024-10-27 01:00 UTC = DST change; the period containing that instant
  const p = periodOf(ANCHOR, Date.parse('2024-10-27T01:30:00Z'));
  assert.equal(p.end - p.start, WEEK_MS);
  assert.equal(new Date(p.start).toISOString(), '2024-10-26T10:00:00.000Z');
  assert.equal(new Date(p.end).toISOString(), '2024-11-02T10:00:00.000Z');
  assert.equal(periodLabel(p, TZ), 'Sat 26 Oct 12:00 - Sat 02 Nov 11:00');
  // a synthetic limit hit on 1 Nov 13:00 belongs to this period
  const hit = Date.parse('2024-11-01T12:00:00Z');
  assert.equal(periodOf(ANCHOR, hit).start, p.start);
  assert.equal(fmtLocalShort(hit, TZ), 'Fri 01 Nov 13:00');
});

test('periodsBetween: newest first, all overlapping the range; bucketByPeriod', () => {
  const from = Date.parse('2024-10-22T00:00:00Z'), to = Date.parse('2024-11-04T08:00:00Z');
  const ps = periodsBetween(ANCHOR, from, to);
  assert.deepEqual(ps.map(p => new Date(p.start).toISOString().slice(0, 10)), ['2024-11-02', '2024-10-26', '2024-10-19']);
  assert.deepEqual(periodsBetween(NaN, from, to), []);
  const b = bucketByPeriod([Date.parse('2024-11-02T09:59:59.999Z'), Date.parse('2024-11-02T10:00:00Z'), Date.parse('2024-11-03T10:00:00Z')], t => t, ANCHOR);
  assert.deepEqual([...b.entries()].map(([k, v]) => [new Date(k).toISOString().slice(0, 10), v.length]), [['2024-10-26', 1], ['2024-11-02', 2]]);
});

test('5-hour windows: start at the first message after the previous end, a message exactly at the end opens a new one', () => {
  const t0 = Date.parse('2024-11-03T08:00:00Z');
  const ts = [t0, t0 + 1 * H, t0 + 4.9 * H, t0 + 5 * H, t0 + 6 * H, t0 + 20 * H];
  const ws = fiveHourWindows(ts, t => t);
  assert.deepEqual(ws.map(w => [w.start - t0, w.end - t0, w.items.length].map(x => (typeof x === 'number' && x > 100 ? x / H : x))), [[0, 5, 3], [5, 10, 2], [20, 25, 1]]);
  assert.equal(ws.every(w => !w.anchored && !w.truncated), true);
  assert.equal(currentWindow(ws, t0 + 21 * H), ws[2]);
  assert.equal(currentWindow(ws, t0 + 25 * H), null, 'the window end does not belong to the window');
  // input order does not matter
  assert.deepEqual(fiveHourWindows([...ts].reverse(), t => t).map(w => w.start), ws.map(w => w.start));
});

test('5-hour windows: a real five_hour_resets_at takes precedence, the reconstructed window before it is cut short', () => {
  const t0 = Date.parse('2024-11-03T08:00:00Z');
  // real window [t0+3h, t0+8h) - the message at t0+3.5h belongs to it, although reconstruction would give [t0, t0+5h)
  const anchor = t0 + 8 * H;
  const ws = fiveHourWindows([t0, t0 + 1 * H, t0 + 3.5 * H, t0 + 7.9 * H, t0 + 8 * H], t => t, [anchor, anchor, NaN]);
  assert.equal(ws.length, 3);
  assert.deepEqual([ws[0].start, ws[0].end, ws[0].truncated, ws[0].items.length], [t0, t0 + 3 * H, true, 2]);
  assert.deepEqual([ws[1].start, ws[1].end, ws[1].anchored, ws[1].items.length], [t0 + 3 * H, anchor, true, 2]);
  assert.deepEqual([ws[2].start, ws[2].end, ws[2].anchored], [anchor, anchor + FIVE_HOURS_MS, false]);
});

test('fmtRemaining: English short units', () => {
  assert.equal(fmtRemaining(5 * 86400e3 + 12 * H + 5 * 60e3), '5 d 12 h');
  assert.equal(fmtRemaining(2 * 86400e3 + 5 * H), '2 d 5 h');
  assert.equal(fmtRemaining(86400e3 + 3 * H), '1 d 3 h');
  assert.equal(fmtRemaining(3 * H + 10 * 60e3), '3 h 10 min');
  assert.equal(fmtRemaining(25 * 60e3), '25 min');
  assert.equal(fmtRemaining(-5), '0 min');
});

test('periodLabel / fmtLocalShort: English weekday and month, 24 h clock, other time zones', () => {
  const p = periodOf(ANCHOR, Date.parse('2024-11-04T08:00:00Z'));
  assert.equal(periodLabel(p, 'UTC'), 'Sat 02 Nov 10:00 - Sat 09 Nov 10:00');
  assert.equal(fmtLocalShort(Date.parse('2024-01-07T23:05:00Z'), 'America/New_York'), 'Sun 07 Jan 18:05');
  assert.equal(fmtLocalShort(Date.parse('2025-01-02T13:00:00Z'), 'UTC'), 'Thu 02 Jan 13:00');
});

test('suspects: cache writes after a gap attributed to sessions (messages, tokens, LU, subagents)', () => {
  const msg = (o: Partial<MsgRecord>): MsgRecord => ({ t: 'msg', machine: 'laptop', sid: 's1', agentId: null, file: 'main', id: Math.random().toString(36), iter: 0, ts: '2024-11-03T10:00:00Z', model: 'claude-opus-5', entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, gapSec: null, ...o });
  const recs: AnyRecord[] = [
    msg({ sid: 's1', gapSec: 4000, cw1h: 1000 }),
    msg({ sid: 's1', gapSec: 7200, cw1h: 500 }),
    msg({ sid: 's2', gapSec: 3601, cw5: 200 }),
    msg({ sid: 's2', gapSec: 600, cw5: 300, file: 'subagent', agentId: 'a1' }),
    msg({ sid: 's3', gapSec: 600, cw1h: 300 }), // 5-60 min gap, but a 1 h write - does not count toward idle5m
    msg({ sid: 's3', gapSec: 30, cw5: 100 }),
  ];
  const a = aggregate(recs, { weights, routines: [], machines: [{ name: 'laptop', type: 'local', tz: TZ }], sinceMs: 0, untilMs: Date.parse('2024-12-03T00:00:00Z'), days: 30 });
  assert.equal(a.idle1h.msgs, 3);
  assert.deepEqual(a.idle1h.bySession.get('laptop|s1'), { msgs: 2, tokens: 1500, lu: 1500, subMsgs: 0 });
  assert.deepEqual(a.idle1h.bySession.get('laptop|s2'), { msgs: 1, tokens: 200, lu: 200, subMsgs: 0 });
  assert.equal(a.idle5m.msgs, 1);
  assert.deepEqual(a.idle5m.bySession.get('laptop|s2'), { msgs: 1, tokens: 300, lu: 300, subMsgs: 1 });
  assert.equal(a.idle5m.bySession.has('laptop|s3'), false);
});
