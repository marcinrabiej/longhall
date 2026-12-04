// Limit unit calibration: statusline log of limit % + messages about hitting the weekly limit.
// Shared by the report (report.mts) and longhall-server (usage page).
import type { AnyRecord } from '../collect.mjs';
import { type Weights, computeLU, computeUSD, countsTowardWeekly, withSeparatePool, weekStartOf as weekStartFrom } from './weights.mjs';
import { fmtTok, fmtUsd } from './render.mjs';
import { localTime } from './cron.mjs';

export interface RateRec { ts: string; host?: string; seven_day_pct: number | null; seven_day_resets_at: number | null; machine?: string; }

/** Sum of LU / USD of messages in a window; only models counting toward the weekly limit (countsTowardWeekly). */
export function sumWindow(records: AnyRecord[], weights: Weights, from: number, to: number) {
  let lu = 0, usd = 0, n = 0;
  for (const r of records) {
    if (r.t !== 'msg') continue;
    const t = Date.parse(r.ts);
    if (t < from || t > to || (weights.ignoreModels || []).includes(r.model) || !countsTowardWeekly(r.model, weights)) continue;
    lu += computeLU(r, weights); usd += computeUSD(r, weights) ?? 0; n++;
  }
  return { lu, usd, n };
}

/**
 * Calibration from two sources: (A) the Longhall statusline log of limit %, (B) "You've hit your weekly limit" messages
 * in transcripts (= 100% of the week at the time of the message). The limit week is derived from the reset anchor.
 */
export interface CalPoint { label: string; luPer: number; usdPer: number; }
/** Highest weekly % reading in the current limit week (statusline) and LU/USD sums from the week start to the reading. */
export interface LatestReading { pct: number; at: string; machine: string | null; weekStartMs: number; resetMs: number; lu: number; usd: number; msgs: number; }
/** Highest weekly % reading; ties -> the earliest. */
export function pickBestReading<T extends { seven_day_pct: number | null; ts: string }>(rs: T[]): T {
  return rs.reduce((a, b) => (b.seven_day_pct! > a.seven_day_pct! || (b.seven_day_pct === a.seven_day_pct && b.ts < a.ts)) ? b : a);
}

export interface CalibrationResult {
  md: string; pts: CalPoint[]; latest: LatestReading | null;
  /** both calibrations: Fable (models in weekly.separatePoolModels) counted toward the limit or not; pts = the variant selected by the switch */
  variants: { separateCounts: { pts: CalPoint[]; latest: LatestReading | null }; separateExcluded: { pts: CalPoint[]; latest: LatestReading | null } } | null;
  separateCounts: boolean;
}

/**
 * Calibration in two variants (Fable 5.1 counted toward the weekly limit or billed from a separate pool). The switch
 * weekly.separatePoolCounts (default true) selects the variant in use; the markdown shows both.
 */
export function calibration(rate: RateRec[], records: AnyRecord[], weights: Weights, dataFromMs: number, tz: string, missing: string[] = []): CalibrationResult {
  const counts = weights.weekly.separatePoolCounts !== false;
  const sep = weights.weekly.separatePoolModels || [];
  const a = calibrationOne(rate, records, withSeparatePool(weights, true), dataFromMs, tz, missing);
  if (!sep.length) return { ...a, variants: null, separateCounts: true };
  const b = calibrationOne(rate, records, withSeparatePool(weights, false), dataFromMs, tz, missing);
  const inUse = counts ? a : b;
  const fmt = (r: typeof a) => r.pts.length ? r.pts.map(p => `${p.label}: 1% = ${fmtTok(p.luPer)} LU / ${fmtUsd(p.usdPer)}`).join('; ') : 'no reliable measurements';
  const md = inUse.md + '\n\n' + [
    `**Pool ${sep.join(', ')}** (switch weekly.separatePoolCounts = ${counts ? 'true' : 'false'}; variant in use: "${counts ? 'counted' : 'separate pool'}"):`,
    '',
    `- Counted toward the weekly limit: ${fmt(a)}.`,
    `- From a separate pool (without ${sep.join(', ')}): ${fmt(b)}.`,
    '',
    'Messages "You\'re out of usage credits ... Fable 5.1" suggest a separate credit pool; until that is confirmed, the report shows both variants.',
  ].join('\n');
  return { md, pts: inUse.pts, latest: inUse.latest, variants: { separateCounts: { pts: a.pts, latest: a.latest }, separateExcluded: { pts: b.pts, latest: b.latest } }, separateCounts: counts };
}

function calibrationOne(rate: RateRec[], records: AnyRecord[], weights: Weights, dataFromMs: number, tz: string, missing: string[] = []): { md: string; pts: CalPoint[]; latest: LatestReading | null } {
  const W = 7 * 86400e3;
  const valid = rate.filter(r => typeof r.seven_day_pct === 'number' && typeof r.seven_day_resets_at === 'number');
  const anchor = valid.length ? Math.max(...valid.map(r => r.seven_day_resets_at!)) * 1000 : Date.parse(weights.weekly.resetAnchorUtc || '');
  const weekStartOf = (t: number) => weekStartFrom(anchor, t);
  const L: string[] = ['', '## Calibration', ''];
  const pts: CalPoint[] = [];
  let latest: LatestReading | null = null;
  // The limit is shared by all machines: without data from one of them LU per 1% comes out too low, so measurements
  // are then only shown, not used for the "measured" estimate.
  if (missing.length) L.push(`**WARNING: no data from machines ${missing.join(', ')} - the sums below are incomplete and are not used as a measurement.**`, '');

  // (B) weekly limit hit
  const hits = records.filter((r): r is Extract<AnyRecord, { t: 'limit' }> => r.t === 'limit' && /weekly limit/i.test(r.text)).sort((a, b) => a.ts.localeCompare(b.ts));
  const byWeek = new Map<number, typeof hits[number]>();
  for (const h of hits) { const ws = weekStartOf(Date.parse(h.ts)); if (!byWeek.has(ws)) byWeek.set(ws, h); }
  L.push('**(B) "You\'ve hit your weekly limit" messages in transcripts** (time of the message = 100% of the week):', '');
  if (!byWeek.size) L.push('- None in the data.');
  for (const [ws, h] of byWeek) {
    const hitMs = Date.parse(h.ts);
    if (Number.isNaN(ws)) { L.push(`- ${localTime(hitMs, tz)} (${h.machine}): unknown weekly reset anchor - skipped.`); continue; }
    const s = sumWindow(records, weights, ws, hitMs);
    const partial = ws < dataFromMs;
    L.push(`- Week ${localTime(ws, tz)} - ${localTime(ws + W, tz)}: limit hit ${localTime(hitMs, tz)} (${h.machine}). Up to that moment ${s.n} messages, ${fmtTok(s.lu)} LU, ${fmtUsd(s.usd)}${partial ? ' (WARNING: data from ' + localTime(dataFromMs, tz) + ', incomplete sum)' : ''}. Result: **1% ~ ${fmtTok(s.lu / 100)} LU** and **1% ~ ${fmtUsd(s.usd / 100)}**.`);
    if (!partial && !missing.length) pts.push({ label: `limit ${localTime(hitMs, tz)}`, luPer: s.lu / 100, usdPer: s.usd / 100 });
  }

  // (A) statusline log
  L.push('', '**(A) Longhall statusline log of limit %** (~/.local/state/longhall/rate-limits.jsonl):', '');
  if (!valid.length) L.push('- No readings.');
  else {
    const reset = Math.max(...valid.map(r => r.seven_day_resets_at!));
    const cur = valid.filter(r => r.seven_day_resets_at === reset);
    // highest percentage; on a tie the EARLIEST reading (the first moment the percentage reached that value - the most
    // information; later readings of the same percentage, e.g. from idle sessions, only add LU without a % increase)
    const best = pickBestReading(cur);
    const ws = reset * 1000 - W;
    const until = Date.parse(best.ts);
    const s = sumWindow(records, weights, ws, until);
    const pct = best.seven_day_pct!;
    latest = { pct, at: best.ts, machine: best.machine ?? null, weekStartMs: ws, resetMs: reset * 1000, lu: s.lu, usd: s.usd, msgs: s.n };
    L.push(`- Week ${localTime(ws, tz)} - ${localTime(reset * 1000, tz)}; highest reading **${pct}%** (${localTime(until, tz)}, ${best.machine}); since the week start ${s.n} messages, ${fmtTok(s.lu)} LU, ${fmtUsd(s.usd)}.`);
    if (pct > 0) {
      const hi = pct > 0.5 ? s.lu / (pct - 0.5) : Infinity;
      L.push(`- Result: **1% ~ ${fmtTok(s.lu / pct)} LU** (range ${fmtTok(s.lu / (pct + 0.5))}-${Number.isFinite(hi) ? fmtTok(hi) : '?'}, because the % is rounded to an integer) and **1% ~ ${fmtUsd(s.usd / pct)}**.`);
      if (pct >= 5 && !missing.length) pts.push({ label: `statusline ${pct}%`, luPer: s.lu / pct, usdPer: s.usd / pct });
    }
  }
  L.push('', `Priors in weights.json: 1% = ${fmtTok(weights.weekly.luPerPercent)} LU and $${weights.weekly.usdPerPercent}. ` +
    (pts.length ? `Measurements: ${pts.map(p => `${p.label}: ${fmtTok(p.luPer)} LU / ${fmtUsd(p.usdPer)}`).join('; ')}. Once the measurements are stable, write them to weekly.luPerPercent / usdPerPercent (in ~/.config/longhall/weights.json).` : 'No reliable measurements (statusline readings below 5% have too large a rounding error).'));
  L.push('', 'Caveat: the limit is also used by claude.ai chat and the mobile app, which the collector cannot see - so the computed LU per 1% comes out too low (the same % maps to fewer visible LU). The week anchor is computed in UTC, so across a DST change the local week start may differ by an hour.');
  return { md: L.join('\n'), pts, latest };
}
