// Max plan limit periods: the limit week (resets every exactly 7 x 24 h from the anchor, in epoch time - DST
// shifts nothing) and 5-hour windows (start at the first API message after the previous window ended).
// Pure functions; used by longhall-server (usage page, session panel) and tests.
import { weekStartOf } from './weights.mjs';
import { localParts, MONTHS, WEEKDAYS } from './cron.mjs';

export const WEEK_MS = 7 * 86400e3;
export const FIVE_HOURS_MS = 5 * 3600e3;

/** Period [start, end): the `end` instant (reset) already belongs to the next period. */
export interface Period { start: number; end: number }

/**
 * Weekly reset anchor: the latest `seven_day_resets_at` (epoch seconds) from the statusline log, or without readings
 * the fallback anchor (e.g. weekly.resetAnchorUtc from weights.json). NaN when there is none.
 */
export function weeklyAnchor(readings: { seven_day_resets_at?: number | null }[], fallbackIso?: string | null): number {
  let best = -Infinity;
  for (const r of readings) if (typeof r.seven_day_resets_at === 'number' && Number.isFinite(r.seven_day_resets_at)) best = Math.max(best, r.seven_day_resets_at * 1000);
  if (Number.isFinite(best)) return best;
  return fallbackIso ? Date.parse(fallbackIso) : NaN;
}

/** Limit week containing instant t (epoch arithmetic from the anchor, no local time). */
export function periodOf(anchorMs: number, t: number): Period {
  const start = weekStartOf(anchorMs, t);
  return { start, end: start + WEEK_MS };
}

/** All limit weeks that overlap [fromMs, toMs]; newest first. */
export function periodsBetween(anchorMs: number, fromMs: number, toMs: number): Period[] {
  if (!Number.isFinite(anchorMs) || !(toMs >= fromMs)) return [];
  const out: Period[] = [];
  for (let p = periodOf(anchorMs, toMs); p.end > fromMs; p = { start: p.start - WEEK_MS, end: p.start }) out.push(p);
  return out;
}

/** Buckets items into limit weeks: key = week start (ms). */
export function bucketByPeriod<T>(items: Iterable<T>, tsOf: (x: T) => number, anchorMs: number): Map<number, T[]> {
  const out = new Map<number, T[]>();
  if (!Number.isFinite(anchorMs)) return out;
  for (const x of items) {
    const t = tsOf(x);
    if (!Number.isFinite(t)) continue;
    const s = weekStartOf(anchorMs, t);
    let arr = out.get(s);
    if (!arr) { arr = []; out.set(s, arr); }
    arr.push(x);
  }
  return out;
}

export interface FiveHourWindow<T = unknown> {
  start: number; end: number;
  /** window taken from a real statusline `five_hour_resets_at` (window end), not reconstructed */
  anchored: boolean;
  /** reconstructed window cut short because a window known from the statusline starts right after it */
  truncated: boolean;
  first: number; last: number; items: T[];
}

/**
 * Reconstructs 5-hour windows from API message times across all machines: a window starts at the first message
 * after the previous one ended and lasts 5 h (a message exactly at the end opens a new window). Real resets from
 * the statusline (`five_hour_resets_at`, ms) define windows [reset - 5 h, reset) that take precedence: a message in
 * their range always belongs to them, and a reconstructed window before them is cut to their start.
 */
export function fiveHourWindows<T>(items: Iterable<T>, tsOf: (x: T) => number, anchorsMs: number[] = [], durMs = FIVE_HOURS_MS): FiveHourWindow<T>[] {
  const sorted = [...items].map(x => ({ x, t: tsOf(x) })).filter(e => Number.isFinite(e.t)).sort((a, b) => a.t - b.t);
  const anchors = [...new Set(anchorsMs.filter(a => Number.isFinite(a)))].sort((a, b) => a - b);
  const out: FiveHourWindow<T>[] = [];
  for (const { x, t } of sorted) {
    const last = out[out.length - 1];
    const a = anchors.find(A => A - durMs <= t && t < A);
    if (a !== undefined) {
      if (last && last.anchored && last.end === a) { last.items.push(x); last.last = t; continue; }
      if (last && !last.anchored && last.end > a - durMs) { last.end = a - durMs; last.truncated = true; }
      out.push({ start: a - durMs, end: a, anchored: true, truncated: false, first: t, last: t, items: [x] });
      continue;
    }
    if (last && t < last.end && t >= last.start) { last.items.push(x); last.last = t; continue; }
    const nextAnchorStart = anchors.map(A => A - durMs).find(s => s > t);
    const end = nextAnchorStart !== undefined ? Math.min(t + durMs, nextAnchorStart) : t + durMs;
    out.push({ start: t, end, anchored: false, truncated: end < t + durMs, first: t, last: t, items: [x] });
  }
  return out;
}

/** Current 5-hour window (active at `now`) or null. */
export function currentWindow<W extends { start: number; end: number }>(windows: W[], now: number): W | null {
  const w = windows[windows.length - 1];
  return w && w.start <= now && now < w.end ? w : null;
}

const z = (n: number) => String(n).padStart(2, '0');

/** Synthetic example (2024): "Sat 02 Nov 11:00" in zone tz (wall clock, so across a DST change the same UTC instant gives a different hour). */
export function fmtLocalShort(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${WEEKDAYS[p.dow]} ${z(p.day)} ${MONTHS[p.month - 1]} ${z(p.hour)}:${z(p.minute)}`;
}

/** Synthetic period example (2024): "Sat 02 Nov 11:00 - Sat 09 Nov 11:00". */
export function periodLabel(p: Period, tz: string): string {
  return `${fmtLocalShort(p.start, tz)} - ${fmtLocalShort(p.end, tz)}`;
}

/** "5 d 12 h", "4 h 20 min", "12 min" - time left until the end of a period. */
export function fmtRemaining(ms: number): string {
  if (!(ms > 0)) return '0 min';
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}
