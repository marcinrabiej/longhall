// Next cron tick (Europe/Warsaw, DST changes), English schedule descriptions, model alias with a context window
// suffix, statusline reading ties (earliest wins), two calibrations (Fable counted / separate pool),
// routine runs blocked by the limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseCron, nextCronTick, describeCron, localKey } from '../lib/cron.mjs';
import { canonicalModel, modelFactor, countsTowardWeekly, withSeparatePool, type Weights } from '../lib/weights.mjs';
import { calibration, pickBestReading } from '../lib/calibration.mjs';
import { aggregate } from '../lib/aggregate.mjs';
import type { AnyRecord } from '../collect.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const weights: Weights = JSON.parse(readFileSync(join(here, '..', '..', 'weights.json'), 'utf8'));
const TZ = 'Europe/Warsaw';
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const next = (cron: string, from: string) => iso(nextCronTick(parseCron(cron), Date.parse(from), TZ));

test('nextCronTick: common schedules in Europe/Warsaw (winter and summer time)', () => {
  assert.equal(next('* * * * *', '2026-11-02T10:00:30Z'), '2026-11-02T10:01:00.000Z');
  assert.equal(next('* * * * *', '2026-11-02T10:01:00Z'), '2026-11-02T10:02:00.000Z', 'strictly after fromMs');
  // 7,37 every hour, CET = UTC+1
  assert.equal(next('7,37 * * * *', '2026-11-02T10:10:00Z'), '2026-11-02T10:37:00.000Z');
  // Mon-Fri 08:30: from Friday after 08:30 -> Monday 08:30 CET = 07:30 UTC
  assert.equal(next('30 8 * * 1-5', '2026-11-06T08:00:00Z'), '2026-11-09T07:30:00.000Z');
  // day 1 of the month at 08:00
  assert.equal(next('0 8 1 * *', '2026-11-02T00:00:00Z'), '2026-12-01T07:00:00.000Z');
  // summer: CEST = UTC+2
  assert.equal(next('0 8 * * *', '2026-07-01T07:00:00Z'), '2026-07-02T06:00:00.000Z');
  assert.equal(nextCronTick(parseCron('0 0 31 2 *'), Date.parse('2026-01-01T00:00:00Z'), TZ), null, '31 February does not exist');
});

test('nextCronTick: DST - missing 02:30 in spring, repeated 02:30 in autumn fires once, hourly fires in both', () => {
  // 2026-03-29: 02:00 CET -> 03:00 CEST, 02:30 does not exist -> next 02:30 a day later (CEST, 00:30 UTC)
  assert.equal(next('30 2 * * *', '2026-03-28T23:00:00Z'), '2026-03-30T00:30:00.000Z');
  // 2026-10-25: 03:00 CEST -> 02:00 CET; 02:30 occurs twice (00:30 UTC and 01:30 UTC) - fires once
  assert.equal(next('30 2 * * *', '2026-10-24T22:00:00Z'), '2026-10-25T00:30:00.000Z');
  assert.equal(next('30 2 * * *', '2026-10-25T00:30:00Z'), '2026-10-26T01:30:00.000Z', 'repeated 02:30 skipped');
  // hourly: both 02:00 (00:00 UTC CEST and 01:00 UTC CET)
  assert.equal(next('0 * * * *', '2026-10-24T23:30:00Z'), '2026-10-25T00:00:00.000Z');
  assert.equal(next('0 * * * *', '2026-10-25T00:00:00Z'), '2026-10-25T01:00:00.000Z');
  assert.equal(localKey(Date.parse('2026-10-25T00:30:00Z'), TZ), localKey(Date.parse('2026-10-25T01:30:00Z'), TZ));
});

test('describeCron: English descriptions', () => {
  assert.equal(describeCron('* * * * *'), 'every minute');
  assert.equal(describeCron('*/30 * * * *'), 'every 30 min');
  assert.equal(describeCron('7,37 * * * *'), 'hourly at :07, :37');
  assert.equal(describeCron('0 8 * * *'), 'daily at 08:00');
  assert.equal(describeCron('30 8 * * 1-5'), 'Mon-Fri at 08:30');
  assert.equal(describeCron('0 11 * * 1'), 'weekly on Mon at 11:00');
  assert.equal(describeCron('0 15 * * 2'), 'weekly on Tue at 15:00');
  assert.equal(describeCron('0 13 * * 5'), 'weekly on Fri at 13:00');
  assert.equal(describeCron('0 9 * * 7'), 'weekly on Sun at 09:00');
  assert.equal(describeCron('0 9 * * 1,3'), 'on Mon, Wed at 09:00');
  assert.equal(describeCron('0 10 * * 6,0'), 'weekends at 10:00');
  assert.equal(describeCron('0 8 1 * *'), 'monthly on day 1 at 08:00');
  assert.equal(describeCron('23 */6 * * *'), 'every 6 h at :23');
  assert.equal(describeCron('30 8,18 * * *'), 'daily at 08:30 and 18:30');
  assert.equal(describeCron('* * * * 1-5'), 'every minute, Mon-Fri');
  assert.equal(describeCron('*/15 * * * 6,0'), 'every 15 min, weekends');
  assert.equal(describeCron('5 * * * 1'), 'hourly at :05, on Mon');
  assert.equal(describeCron('0 */2 1 * *'), 'every 2 h at :00, on day 1 of the month');
  assert.equal(describeCron('5 4 1-7 * 1'), '5 4 1-7 * 1', 'unusual: raw expression');
  assert.equal(describeCron('bad'), 'bad');
});

test('model alias with a context window suffix: claude-opus-5[1m] = claude-opus-5', () => {
  assert.equal(canonicalModel('claude-opus-5[1m]', weights), 'claude-opus-5');
  assert.equal(canonicalModel('claude-opus-5-5[1m]', weights), 'claude-opus-5-5');
  assert.equal(canonicalModel('claude-haiku-4-5-20251001', weights), 'claude-haiku-4-5');
  assert.deepEqual(modelFactor('claude-opus-5-5[1m]', weights), { factor: 0.6, known: true });
});

test('statusline: with the same percentage the EARLIEST reading wins', () => {
  const r = (ts: string, pct: number) => ({ ts, seven_day_pct: pct });
  assert.equal(pickBestReading([r('2026-11-02T10:00:00Z', 7), r('2026-11-02T09:00:00Z', 8), r('2026-11-02T12:00:00Z', 8), r('2026-11-02T11:00:00Z', 8)]).ts, '2026-11-02T09:00:00Z');
  assert.equal(pickBestReading([r('2026-11-02T10:00:00Z', 7), r('2026-11-02T13:00:00Z', 9)]).ts, '2026-11-02T13:00:00Z');
});

const msg = (id: string, ts: string, model: string, out: number, sid = 's1', machine = 'm'): AnyRecord => ({ t: 'msg', machine, sid, agentId: null, file: 'main', id, iter: 0, ts, model, entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: 0, cw5: 0, cw1h: 0, cr: 0, out, think: 0, gapSec: null });

// Synthetic reset schedule: 9 Nov 2024 10:00 UTC; readings are invented.
test('two calibrations: Fable 5.1 counted toward the limit or from a separate pool; the switch selects the variant in use', () => {
  const reset = Date.parse('2024-11-09T10:00:00Z') / 1000;
  // since the week start (2 Nov 10:00 UTC): Opus 5 100k output (500k LU) and Fable 5.1 100k output (500k LU)
  const recs = [msg('a', '2024-11-03T10:00:00Z', 'claude-opus-5', 100000), msg('b', '2024-11-03T11:00:00Z', 'claude-fable-5-1', 100000)];
  const rate = [
    { ts: '2024-11-03T12:00:00Z', seven_day_pct: 10, seven_day_resets_at: reset, machine: 'm' },
    { ts: '2024-11-03T13:00:00Z', seven_day_pct: 10, seven_day_resets_at: reset, machine: 'm' },
  ];
  const c = calibration(rate, recs, weights, Date.parse('2024-10-27T00:00:00Z'), TZ);
  assert.equal(c.separateCounts, true);
  assert.equal(c.variants!.separateCounts.pts[0].luPer, 100000, '1M LU / 10%');
  assert.equal(c.variants!.separateExcluded.pts[0].luPer, 50000, 'without Fable: 500k LU / 10%');
  assert.equal(c.pts[0].luPer, 100000);
  assert.equal(c.latest!.at, '2024-11-03T12:00:00Z', '10% tie - earliest reading');
  assert.equal(c.latest!.lu, 1000000);
  assert.match(c.md, /Counted toward the weekly limit/);
  assert.match(c.md, /From a separate pool/);
  const w2 = withSeparatePool(weights, false);
  assert.equal(countsTowardWeekly('claude-fable-5-1', w2), false);
  assert.equal(countsTowardWeekly('claude-fable-5-1', weights), true, 'counted by default');
  const c2 = calibration(rate, recs, w2, Date.parse('2024-10-27T00:00:00Z'), TZ);
  assert.equal(c2.pts[0].luPer, 50000);
  const agg = aggregate(recs, { weights: w2, routines: [], machines: [{ name: 'm', type: 'local', tz: TZ }], sinceMs: Date.parse('2024-11-01T00:00:00Z'), untilMs: Date.parse('2024-11-04T00:00:00Z'), days: 3 });
  assert.equal(agg.total.lu, 1000000);
  assert.equal(agg.total.luWeekly, 500000, 'only Opus counts toward the weekly %');
});

// Invented routine timeline and account readings: 1 Nov 2024, reset 2 Nov at 11:00 Warsaw (10:00 UTC).
test('routine runs blocked by the limit: counted separately, no usage, attributed to the routine', () => {
  const sess = (sid: string, start: string, ep = 'sdk-cli'): AnyRecord => ({ t: 'session', machine: 'devbox', sid, agentId: null, file: 'main', projectDir: 'p', cwd: '/home/dev/acme-app/support', entrypoint: ep, version: '2.1.316', title: null, firstPrompt: '/nightly-review', agentType: null, agentDesc: null, start, end: start, msgsInWindow: 0 });
  const recs: AnyRecord[] = [
    // a normal run with a message
    sess('ok1', '2024-11-01T10:07:30Z'), msg('m1', '2024-11-01T10:08:00Z', 'claude-opus-5-5', 1000, 'ok1', 'devbox'),
    // two runs blocked by the limit: only the synthetic message
    sess('bl1', '2024-11-01T12:07:00Z'), { t: 'limit', machine: 'devbox', sid: 'bl1', ts: '2024-11-01T12:07:01Z', text: "You've hit your weekly limit · resets Nov 2 at 11am" },
    sess('bl2', '2024-11-01T12:37:00Z'), { t: 'limit', machine: 'devbox', sid: 'bl2', ts: '2024-11-01T12:37:01Z', text: "You've hit your weekly limit" },
    // a limit in a session that also had real messages - not "blocked"
    { t: 'limit', machine: 'devbox', sid: 'ok1', ts: '2024-11-01T10:09:00Z', text: "You've hit your weekly limit" },
  ];
  const routines = [{ name: 'nightly-review', machine: 'devbox', cwd: '/home/dev/acme-app/support', cron: '7,37 * * * *', toleranceMin: 25, prompt: '^/nightly-review' }];
  const agg = aggregate(recs, { weights, routines, machines: [{ name: 'devbox', type: 'local', tz: TZ }], sinceMs: Date.parse('2024-11-01T00:00:00Z'), untilMs: Date.parse('2024-11-02T00:00:00Z'), days: 1 });
  const r = agg.routines.get('nightly-review')!;
  assert.equal(r.runs.size, 1);
  assert.equal(r.blocked.size, 2);
  assert.deepEqual(agg.blockedSessions.map(b => [b.sid, b.routine]), [['bl1', 'nightly-review'], ['bl2', 'nightly-review']]);
});
