// Synthetic usage timeline; all account readings and limit events are invented.
// Usage: session summary, calibration, weekly report, limit periods, history store, 5-hour windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWeights, sessionUsageSummary, buildUsageReport, priorCalib, calibFromPoints } from '../src/usage.mjs';

const collectorDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'collector');
const w = loadWeights(collectorDir);
const TZ = 'Europe/Warsaw'; // fixture time zone (DST change on 27 Oct 2024)

test('sessionUsageSummary: main thread + subagents, model factors, unknown model without a price', () => {
  const t = (o: any) => ({ msgs: 1, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, ...o });
  const s = sessionUsageSummary({ main: { 'claude-opus-5-5': t({ out: 1000 }), 'model-x': t({ in: 10 }) }, subagents: { 'claude-sonnet-5-5': t({ cw5: 100 }) }, messages: 3 }, w, priorCalib(w));
  // opus 5.5: 0.6 * 1000 * 5 = 3000; model-x: default factor 1 * 10 = 10; sonnet 5.5: 0.4 * 100 = 40
  assert.ok(Math.abs(s.lu - 3050) < 1e-9);
  assert.ok(Math.abs(s.main.lu - 3010) < 1e-9);
  assert.ok(Math.abs(s.subagents.lu - 40) < 1e-9);
  assert.equal(s.usdUnknown, true);
  assert.ok(Math.abs(s.usd - (1000 * 20 + 100 * 2.5) / 1e6) < 1e-12);
  assert.equal(s.tokens.msgs, 3);
  assert.ok(Math.abs(s.luBy.output - 3000) < 1e-9);
});

test('calibFromPoints: a measurement wins over the priors', () => {
  assert.equal(calibFromPoints(w, [], 'x').source, 'prior');
  const c = calibFromPoints(w, [{ label: 'limit', luPer: 2e6, usdPer: 25 }], 'x');
  assert.deepEqual([c.source, c.luPerPercent, c.usdPerPercent], ['measured', 2e6, 25]);
});

test('buildUsageReport: totals, machines, sessions, calibration from the limit message', () => {
  const until = Date.parse('2024-11-04T12:00:00Z');
  const msg = (machine: string, sid: string, id: string, ts: string, o: any) => ({ t: 'msg', machine, sid, agentId: null, file: 'main', id, iter: 0, ts, model: 'claude-opus-5', entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, gapSec: null, ...o });
  const sess = (machine: string, sid: string) => ({ t: 'session', machine, sid, agentId: null, file: 'main', projectDir: '-p', cwd: '/home/dev/webshop', entrypoint: 'cli', version: null, title: `S ${sid}`, firstPrompt: null, agentType: null, agentDesc: null, start: '2024-11-03T00:00:00Z', end: null, msgsInWindow: 1 });
  const records: any[] = [
    sess('laptop', 's1'), sess('hub', 's2'),
    msg('laptop', 's1', 'm1', '2024-11-03T10:00:00Z', { in: 1000, out: 100 }),
    msg('hub', 's2', 'm2', '2024-11-03T11:00:00Z', { cw1h: 5000 }),
    msg('laptop', 's1', 'old', '2024-10-03T11:00:00Z', { in: 99999 }), // outside the window
  ];
  const r = buildUsageReport({ records, rateLimits: [], machines: ['hub', 'laptop'], errors: {}, days: 7, untilMs: until, tz: TZ }, w, []);
  assert.equal(r.total.msgs, 2);
  assert.equal(r.total.lu, 1000 + 500 + 5000);
  assert.deepEqual(r.byMachine.map((m: any) => m.machine), ['hub', 'laptop']);
  assert.equal(r.topSessions[0].sessionId, 's2');
  assert.equal(r.calibration.inUse.source, 'prior');
  assert.ok(Math.abs(r.total.pctLu - 6500 / w.weekly.luPerPercent) < 1e-12);
});

test('current limit week (since the reset) next to the rolling window, and session usage in the current week', () => {
  const until = Date.parse('2024-11-04T12:00:00Z');
  const msg = (id: string, ts: string, o: any) => ({ t: 'msg', machine: 'laptop', sid: 's1', agentId: null, file: 'main', id, iter: 0, ts, model: 'claude-opus-5', entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, gapSec: null, ...o });
  // synthetic reset 2 Nov 10:00 UTC: a message from 1 Nov belongs to the 7-day rolling window but not to the current week
  const records: any[] = [msg('a', '2024-11-01T10:00:00Z', { in: 4000 }), msg('b', '2024-11-03T10:00:00Z', { in: 1000 })];
  const reset = Date.parse('2024-11-09T10:00:00Z') / 1000;
  const rate = [{ ts: '2024-11-04T11:00:00Z', machine: 'laptop', seven_day_pct: 3, seven_day_resets_at: reset }] as any;
  const r = buildUsageReport({ records, rateLimits: rate, machines: ['laptop'], errors: {}, days: 7, untilMs: until, tz: TZ }, w, []);
  assert.equal(r.total.lu, 5000, '7-day rolling window');
  assert.equal(r.currentWeek!.weekStart, '2024-11-02T10:00:00.000Z');
  assert.equal(r.currentWeek!.lu, 1000, 'current week since the reset');
  assert.ok(Math.abs(r.currentWeek!.pctLuEst - 1000 / r.calibration.inUse.luPerPercent) < 1e-12);
  assert.deepEqual(r.currentWeek!.statusline, { pct: 3, at: '2024-11-04T11:00:00Z', machine: 'laptop' });
  // session: the whole history and separately the window since the reset
  const t = (o: any) => ({ msgs: 1, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, ...o });
  const s = sessionUsageSummary({ main: { 'claude-opus-5': t({ in: 5000 }) }, subagents: {}, messages: 2, window: { sinceMs: Date.parse('2024-11-02T10:00:00Z'), main: { 'claude-opus-5': t({ in: 1000 }) }, subagents: {}, messages: 1 } }, w, priorCalib(w));
  assert.equal(s.lu, 5000);
  assert.equal(s.week!.lu, 1000);
  assert.equal(s.week!.messages, 1);
  assert.ok(Math.abs(s.week!.pctWeekLu - 1000 / w.weekly.luPerPercent) < 1e-12);
  assert.equal(sessionUsageSummary({ main: {}, subagents: {}, messages: 0 }, w, priorCalib(w)).week, null);
});

// ---------- limit periods (since 0.7.0) ----------
import { buildPeriods, buildFiveHour, mergePeriodStore, periodsView, windowLabel } from '../src/periods.mjs';
import { windowSummary } from '../src/usage.mjs';

const pmsg = (machine: string, sid: string, id: string, ts: string, o: any = {}) => ({ t: 'msg', machine, sid, agentId: null, file: 'main', id, iter: 0, ts, model: 'claude-opus-5', entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: 0, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, gapSec: null, ...o });
const psess = (machine: string, sid: string, title: string, cwd = '/home/dev/webshop') => ({ t: 'session', machine, sid, agentId: null, file: 'main', projectDir: '-p', cwd, entrypoint: 'cli', version: null, title, firstPrompt: null, agentType: null, agentDesc: null, start: '2024-10-22T00:00:00Z', end: null, msgsInWindow: 1 });
const RESET = 1731146400; // Synthetic reset: Sat 9 Nov 2024 10:00 UTC

test('periods: current and previous weeks from the anchor, a message exactly at the reset in the new one, synthetic limit hit on 1 Nov in 26 Oct-2 Nov, top lists', () => {
  const now = Date.parse('2024-11-04T12:00:00Z');
  const records: any[] = [
    psess('laptop', 's1', 'Docs site', '/Users/dev/docs-site'), psess('hub', 's2', 'Webshop review'),
    pmsg('laptop', 's1', 'a', '2024-11-02T09:59:59.999Z', { in: 7000 }), // last ms of the old period
    pmsg('laptop', 's1', 'b', '2024-11-02T10:00:00.000Z', { in: 1000 }), // reset instant = new period
    pmsg('hub', 's2', 'c', '2024-11-03T09:00:00Z', { in: 3000, gapSec: 4000, cw1h: 500 }),
    pmsg('hub', 's2', 'd', '2024-10-27T01:30:00Z', { in: 2000 }), // on the DST change night
    { t: 'limit', machine: 'laptop', sid: 's1', ts: '2024-11-01T12:00:00Z', text: "You've hit your weekly limit · resets Nov 2 at 11am" },
  ];
  const rate = [{ ts: '2024-11-04T11:00:00Z', machine: 'laptop', seven_day_pct: 12, seven_day_resets_at: RESET }] as any;
  const { anchorMs, periods } = buildPeriods({ records, rateLimits: rate, machines: ['hub', 'laptop'], errors: {}, dataFromMs: Date.parse('2024-10-21T00:00:00Z'), untilMs: now, tz: TZ }, w, []);
  assert.equal(anchorMs, RESET * 1000);
  assert.deepEqual(periods.map(p => p.label), ['Sat 02 Nov 11:00 - Sat 09 Nov 11:00', 'Sat 26 Oct 12:00 - Sat 02 Nov 11:00']);
  const [cur, prev] = periods;
  assert.equal(cur.lu, 1000 + 3000 + 500);
  assert.equal(prev.lu, 7000 + 2000);
  assert.equal(prev.limitHit!.at, '2024-11-01T12:00:00.000Z');
  assert.equal(cur.limitHit, null);
  assert.deepEqual(cur.statusline, { pct: 12, at: '2024-11-04T11:00:00Z', machine: 'laptop' });
  assert.equal(prev.statusline, null);
  assert.equal(cur.complete, true);
  assert.deepEqual(cur.sessions.map(s => [s.label, s.machine, s.lu]), [['Webshop review', 'hub', 3500], ['Docs site', 'laptop', 1000]]);
  assert.deepEqual(cur.machines.map(m => m.machine), ['hub', 'laptop']);
  assert.equal(cur.projects[0].project, '~/webshop');
  // suspects only in the current period, attributed to sessions
  assert.equal(cur.suspects!.idle1h.sessions[0].label, 'Webshop review');
  assert.equal(cur.suspects!.idle1h.sessions[0].lu, 500);
  assert.equal(prev.suspects, undefined);
  // data starting in the middle of a period -> incomplete period
  const late = buildPeriods({ records, rateLimits: rate, machines: ['laptop'], errors: {}, dataFromMs: Date.parse('2024-10-30T00:00:00Z'), untilMs: now, tz: TZ }, w, []);
  assert.equal(late.periods[1].complete, false);
  assert.equal(buildPeriods({ records, rateLimits: rate, machines: ['laptop', 'x'], errors: { x: 'offline' }, dataFromMs: 0, untilMs: now, tz: TZ }, w, []).periods[0].complete, false);
});

test('period history: complete replaces incomplete, incomplete does not overwrite complete, current stays out of the store; % by calibration on output', () => {
  const now = Date.parse('2024-11-04T12:00:00Z');
  const mk = (start: string, lu: number, complete: boolean): any => ({ start: Date.parse(start), end: Date.parse(start) + 7 * 86400e3, label: start, complete, dataFromMs: 0, missing: [], msgs: 1, lu, luWeekly: lu, usd: 1, usdWeekly: 1, limitHit: null, statusline: null, sessions: [{ machine: 'laptop', sessionId: 's', label: 'x', project: '~', routine: null, kind: 'interactive', subLu: 0, last: start, msgs: 1, lu, luWeekly: lu, usd: 1, usdWeekly: 1 }], routines: [], projects: [], machines: [], kinds: [], computedAt: start });
  let st = mergePeriodStore({}, [mk('2024-10-26T10:00:00Z', 100, false), mk('2024-11-02T10:00:00Z', 5, true)], now);
  assert.deepEqual(Object.keys(st), [String(Date.parse('2024-10-26T10:00:00Z'))], 'current period stays out of the store');
  st = mergePeriodStore(st, [mk('2024-10-26T10:00:00Z', 300, true)], now);
  assert.equal(Object.values(st)[0].lu, 300);
  st = mergePeriodStore(st, [mk('2024-10-26T10:00:00Z', 50, false)], now);
  assert.equal(Object.values(st)[0].lu, 300, 'incomplete does not overwrite complete');
  const v = periodsView([mk('2024-11-02T10:00:00Z', 2e6, true)], st, { luPerPercent: 1e6, usdPerPercent: 10 }, now);
  assert.equal(v.current!.pctLu, 2);
  assert.equal(v.current!.current, true);
  assert.equal(v.current!.remainingMs, 4 * 86400e3 + 22 * 3600e3);
  assert.equal(v.previous.length, 1);
  assert.equal(v.previous[0].pctLu, 300 / 1e6);
  assert.equal(v.previous[0].sessions[0].pctLu, 300 / 1e6);
});

test('5-hour windows from all machines: current window, top sessions, windows from 7 days, labels', () => {
  const now = Date.parse('2024-11-04T10:00:00Z');
  const records: any[] = [
    psess('laptop', 's1', 'Docs site'), psess('hub', 's2', 'Webshop review'),
    pmsg('laptop', 's1', 'a', '2024-11-03T08:00:00Z', { in: 100 }),
    pmsg('hub', 's2', 'b', '2024-11-03T12:59:00Z', { in: 200 }),
    pmsg('laptop', 's1', 'c', '2024-11-03T13:00:00Z', { in: 300 }), // end of the first window = new window
    pmsg('hub', 's2', 'd', '2024-11-04T08:30:00Z', { in: 1000 }),
    pmsg('laptop', 's1', 'e', '2024-11-04T09:00:00Z', { in: 50, model: 'claude-haiku-5-5' }),
    pmsg('laptop', 's1', 'old', '2024-10-22T09:00:00Z', { in: 1 }),
  ];
  const fh = buildFiveHour({ records, rateLimits: [], untilMs: now, sinceMs: now - 7 * 86400e3, tz: TZ }, w);
  assert.equal(fh.windows.length, 3, 'window from 22 Oct is outside 7 days');
  assert.equal(fh.current!.start, Date.parse('2024-11-04T08:30:00Z'));
  assert.equal(fh.current!.end, Date.parse('2024-11-04T13:30:00Z'));
  assert.equal(fh.current!.label, 'Mon 04 Nov 09:30 - 14:30');
  assert.deepEqual(fh.current!.sessions.map(s => s.label), ['Webshop review', 'Docs site']);
  assert.ok(Math.abs(fh.current!.lu - (1000 + 50 * 0.02)) < 1e-9);
  assert.deepEqual(fh.windows.slice(1).map(x => x.lu), [300, 300]);
  assert.equal(fh.windows[2].label, 'Sun 03 Nov 09:00 - 14:00');
  assert.equal(windowLabel(Date.parse('2024-11-03T21:00:00Z'), Date.parse('2024-11-04T02:00:00Z'), TZ), 'Sun 03 Nov 22:00 - 04 Nov 03:00');
  // a real reset from the status line anchors the window
  const fa = buildFiveHour({ records, rateLimits: [{ ts: 'x', seven_day_pct: null, seven_day_resets_at: null, five_hour_pct: 5, five_hour_resets_at: Date.parse('2024-11-04T12:00:00Z') / 1000 }] as any, untilMs: now, sinceMs: now - 7 * 86400e3, tz: TZ }, w);
  assert.equal(fa.current!.start, Date.parse('2024-11-04T07:00:00Z'));
  assert.equal(fa.current!.anchored, true);
  // the report contains periods and windows
  const r = buildUsageReport({ records, rateLimits: [], machines: ['hub', 'laptop'], errors: {}, days: 7, untilMs: now, tz: TZ }, w, []);
  assert.ok(r.periods.periods.length >= 1);
  assert.equal(r.fiveHour.current!.start, fh.current!.start);
  assert.equal(windowSummary({ sinceMs: 0, main: { 'claude-opus-5': { msgs: 1, in: 10, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0 } }, subagents: {}, messages: 1 }, w, priorCalib(w)).lu, 10);
});

test('profile session usage (0.24.4): the account profile\'s own week and 5-hour window, never the owner\'s reset, and no % without that account\'s calibration', async (tc) => {
  const { UsageService, profileWindows } = await import('../src/usagesvc.mjs');
  const NOW = Date.parse('2026-12-02T17:00:00Z');
  // the service reads the clock: pin it inside the profile's 5-hour window (the test failed after 19:00 UTC that day)
  tc.mock.timers.enable({ apis: ['Date'], now: NOW });
  const lim = [
    { provider: 'anthropic', limitId: 'anthropic:week:all', resetsAt: '2026-12-08T01:00:00.000Z' },
    { provider: 'anthropic', limitId: 'anthropic:5h', resetsAt: '2026-12-02T19:00:00.000Z' },
  ];
  assert.deepEqual(profileWindows(lim, NOW), { weekStartMs: Date.parse('2026-12-01T01:00:00Z'), weekEndMs: Date.parse('2026-12-08T01:00:00Z'), fiveHour: { start: Date.parse('2026-12-02T14:00:00Z'), end: Date.parse('2026-12-02T19:00:00Z') } });
  // past resets and a 5-hour window that has not started yet: nothing known
  assert.deepEqual(profileWindows(lim, Date.parse('2026-12-09T00:00:00Z')), { weekStartMs: null, weekEndMs: null, fiveHour: null });
  assert.equal(profileWindows(lim, Date.parse('2026-12-02T13:00:00Z')).fiveHour, null);

  const calls: any[] = [];
  const t = { msgs: 1, in: 0, cw5: 0, cw1h: 0, cr: 0, out: 1000, think: 0 };
  const hub: any = {
    machines: new Map([['mac', { sessions: [{ sessionId: 'p1', profile: 'second' }, { sessionId: 'o1' }] }]]),
    call: async (_a: any, _m: string, method: string, p: any) => { calls.push([method, p]); return { sessionId: p.sessionId, main: { 'claude-opus-5-5': t }, subagents: {}, messages: 1, window: p.sinceMs != null ? { sinceMs: p.sinceMs, main: { 'claude-opus-5-5': t }, subagents: {}, messages: 1 } : null }; },
  };
  const saved: any[] = [];
  const db: any = { kvGet: (k: string) => (k === 'week-reset-anchor' ? Date.parse('2026-11-28T20:00:00Z') : null), saveUsage: (...a: any[]) => saved.push(a) };
  const svc = new UsageService({ dataDir: collectorDir, timezone: 'UTC' } as any, db, hub);
  svc.profileLimits = p => (p === 'second' ? lim : []);
  const r: any = await svc.session('mac', 'p1', 'test');
  assert.equal(r.profile, 'second');
  assert.equal(r.week.since, '2026-12-01T01:00:00.000Z', 'the week of the profile account, not the owner\'s anchor');
  assert.equal(r.weekEnd, '2026-12-08T01:00:00.000Z');
  assert.deepEqual([r.week.pctWeekLu, r.pctWeekLu, r.fiveHour.pctWeekLu], [null, null, null]);
  assert.ok(r.week.lu > 0 && r.fiveHour.lu > 0);
  assert.equal(r.fiveHour.start, '2026-12-02T14:00:00.000Z');
  // without the profile's limit readings: no week at all (the owner's window is dropped)
  svc.profileLimits = () => [];
  const r2: any = await svc.session('mac', 'p1', 'test');
  assert.deepEqual([r2.week, r2.weekEnd, r2.fiveHour], [null, null, null]);
  // the owner's session keeps the owner's week and %
  calls.length = 0;
  const o: any = await svc.session('mac', 'o1', 'test');
  assert.equal(o.profile, undefined);
  assert.equal(typeof o.week.pctWeekLu, 'number');
  assert.equal(calls[0][1].sinceMs != null, true);
});

// ---------- account profiles (0.28.5) ----------
import { profileCalibration, buildProfileUsage, isOwnerRecord, PROFILE_CALIB_MIN_PCT } from '../src/usage.mjs';

const prMsg = (sid: string, id: string, ts: string, inTok: number, profile?: string) => ({ t: 'msg', machine: 'mac', sid, agentId: null, file: 'main', id, iter: 0, ts, model: 'claude-opus-5', entrypoint: 'cli', sidechain: false, speed: 'standard', tier: 'standard', in: inTok, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0, gapSec: null, ...(profile ? { profile } : {}) });
const prSess = (sid: string, title: string, profile?: string) => ({ t: 'session', machine: 'mac', sid, agentId: null, file: 'main', projectDir: '-p', cwd: '/home/dev/shop', entrypoint: 'cli', version: null, title, firstPrompt: null, agentType: null, agentDesc: null, start: null, end: null, msgsInWindow: 1, ...(profile ? { profile } : {}) });
// the work account's week: reset 8 Dec 01:00 UTC, so the week started 1 Dec 01:00
const PNOW = Date.parse('2026-12-03T12:00:00Z');
const plim = (usedPct: number | null, at = '2026-12-03T10:00:00.000Z', extra: any = {}) => [{ provider: 'anthropic', limitId: 'anthropic:week:all', resetsAt: '2026-12-08T01:00:00.000Z', usedPct, state: 'ok', value: usedPct == null ? null : { usedPct, at }, fresh: { at }, ...extra }];

test('profile calibration (0.28.5): the profile\'s LU in its week up to the reading / its weekly %, with a floor', () => {
  const recs: any[] = [
    prMsg('p1', 'a', '2026-12-02T10:00:00Z', 600000, 'work'),
    prMsg('p2', 'b', '2026-12-03T09:00:00Z', 400000, 'work'),
    prMsg('p2', 'late', '2026-12-03T11:00:00Z', 777777, 'work'), // after the reading: not in the calibration
    prMsg('p0', 'prev', '2026-11-30T10:00:00Z', 999999, 'work'), // previous week
    prMsg('o1', 'own', '2026-12-02T10:00:00Z', 5000000), // the owner's
    prMsg('x1', 'other', '2026-12-02T10:00:00Z', 5000000, 'home'), // another profile
  ];
  const c = profileCalibration('work', recs, plim(10) as any, w, PNOW)!;
  assert.equal(c.source, 'measured');
  assert.equal(c.luPerPercent, 1000000 / 10);
  assert.ok(c.usdPerPercent > 0);
  assert.equal(c.at, '2026-12-03T10:00:00.000Z');
  // no reading, too small a %, an expired window, an unknown week, no LU before the reading: none
  assert.equal(profileCalibration('work', recs, [], w, PNOW), null);
  assert.equal(profileCalibration('work', recs, plim(PROFILE_CALIB_MIN_PCT - 1) as any, w, PNOW), null);
  assert.equal(profileCalibration('work', recs, plim(null) as any, w, PNOW), null);
  assert.equal(profileCalibration('work', recs, plim(10, undefined, { state: 'expired' }) as any, w, PNOW), null);
  assert.equal(profileCalibration('work', recs, plim(10) as any, w, Date.parse('2026-12-09T00:00:00Z')), null);
  assert.equal(profileCalibration('work', recs, plim(10, '2026-12-01T05:00:00.000Z') as any, w, PNOW), null);
  // without a reading time: counted up to now
  assert.equal(profileCalibration('work', recs, [{ ...plim(10)[0], value: null, fresh: null }] as any, w, PNOW)!.luPerPercent, (1000000 + 777777) / 10);
});

test('usage report (0.28.5): the owner\'s tables, periods and calibration ignore profile records; profiles get their own box', () => {
  const owner: any[] = [prSess('o1', 'Owner'), prMsg('o1', 'm1', '2026-12-02T10:00:00Z', 1000), prMsg('o1', 'm2', '2026-12-03T09:00:00Z', 3000)];
  const prof: any[] = [prSess('p1', 'Work A', 'work'), prSess('p2', 'Work B', 'work'), prMsg('p1', 'w1', '2026-12-02T10:00:00Z', 600000, 'work'), prMsg('p2', 'w2', '2026-12-03T09:00:00Z', 400000, 'work'), prMsg('p2', 'w3', '2026-12-03T11:00:00Z', 100000, 'work'),
    { t: 'limit', machine: 'mac', sid: 'p1', ts: '2026-12-03T09:30:00Z', text: 'You\'ve hit your weekly limit', profile: 'work' }];
  const reset = Date.parse('2026-12-07T10:00:00Z') / 1000;
  const rate = [{ ts: '2026-12-03T11:00:00Z', machine: 'mac', seven_day_pct: 7, seven_day_resets_at: reset }] as any;
  const base = { rateLimits: rate, machines: ['mac'], errors: {}, days: 7, untilMs: PNOW, tz: 'UTC' };
  const r0 = buildUsageReport({ ...base, records: owner }, w, []);
  const r1 = buildUsageReport({ ...base, records: [...owner, ...prof], profileLimits: p => (p === 'work' ? plim(10) as any : []) }, w, []);
  // computedAt is the wall clock of each build: the two reports may differ by a millisecond
  const strip = (r: any) => JSON.stringify({ ...r, profiles: undefined }, (k, v) => (k === 'computedAt' ? undefined : v));
  assert.equal(strip(r1), strip(r0), 'every owner number is the same with and without profile records');
  assert.equal(r1.total.lu, 4000);
  assert.deepEqual(r0.profiles, []);
  assert.equal(r1.profiles.length, 1);
  const p = r1.profiles[0];
  assert.deepEqual([p.profile, p.weekStart, p.weekEnd, p.usedPct, p.measured], ['work', '2026-12-01T01:00:00.000Z', '2026-12-08T01:00:00.000Z', 10, true]);
  assert.equal(p.calibration!.luPerPercent, 100000);
  assert.deepEqual(p.sessions.map((s: any) => [s.sessionId, s.label, s.lu]), [['p1', 'Work A', 600000], ['p2', 'Work B', 500000]]);
  assert.ok(Math.abs(p.sessions[0].pctLu! - 6) < 1e-9 && Math.abs(p.sessions[1].pctLu! - 5) < 1e-9);
  assert.ok(Math.abs(p.pctLu! - 11) < 1e-9);
  assert.equal(isOwnerRecord(prof[2]), false);
  assert.equal(isOwnerRecord(owner[1]), true);
  // no reading of the account: the stored calibration stays in use; without one there is no %
  const stored = { work: { luPerPercent: 200000, usdPerPercent: 1, source: 'measured', label: 'x', at: null } };
  const q = buildProfileUsage([...owner, ...prof], () => [], stored, w, PNOW - 7 * 86400e3, PNOW)[0];
  assert.deepEqual([q.weekStart, q.measured, q.calibration?.luPerPercent, q.sessions[0].pctLu], [null, false, 200000, 3]);
  assert.equal(buildProfileUsage(prof, () => [], {}, w, PNOW - 7 * 86400e3, PNOW)[0].sessions[0].pctLu, null);
});

test('profile session usage (0.28.5): % of the account\'s own week by its calibration, for the week, the 5-hour window and the lifetime', async (tc) => {
  const { UsageService } = await import('../src/usagesvc.mjs');
  const NOW = Date.parse('2026-12-02T17:00:00Z');
  tc.mock.timers.enable({ apis: ['Date'], now: NOW });
  const lim = [
    { provider: 'anthropic', limitId: 'anthropic:week:all', resetsAt: '2026-12-08T01:00:00.000Z' },
    { provider: 'anthropic', limitId: 'anthropic:5h', resetsAt: '2026-12-02T19:00:00.000Z' },
  ];
  const t = { msgs: 1, in: 50000, cw5: 0, cw1h: 0, cr: 0, out: 0, think: 0 };
  const hub: any = {
    machines: new Map([['mac', { sessions: [{ sessionId: 'p1', profile: 'second' }] }]]),
    call: async (_a: any, _m: string, _method: string, p: any) => ({ sessionId: p.sessionId, main: { 'claude-opus-5': t }, subagents: {}, messages: 1, window: p.sinceMs != null ? { sinceMs: p.sinceMs, main: { 'claude-opus-5': t }, subagents: {}, messages: 1 } : null }),
  };
  const cal = { luPerPercent: 100000, usdPerPercent: 2, source: 'measured', label: 'second account: 10%', at: '2026-12-02T16:00:00.000Z' };
  const db: any = { kvGet: (k: string) => (k === 'profile-calibration' ? { second: cal } : null), saveUsage: () => {} };
  const svc = new UsageService({ dataDir: collectorDir, timezone: 'UTC' } as any, db, hub);
  svc.profileLimits = () => lim as any;
  const r: any = await svc.session('mac', 'p1', 'test');
  assert.equal(r.profile, 'second');
  assert.deepEqual([r.week.pctWeekLu, r.fiveHour.pctWeekLu, r.pctWeekLu], [0.5, 0.5, 0.5]);
  assert.equal(r.calibration.label, 'second account: 10%');
  assert.equal(svc.profileCalib('nobody'), null);
});
