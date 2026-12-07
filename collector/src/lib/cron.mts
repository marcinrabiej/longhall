// Minimal cron parser (5 fields: minute hour day-of-month month day-of-week) and matching of a session start
// time to the nearest earlier schedule tick in the machine's time zone.

export interface CronSpec {
  minute: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  month: Set<number>;
  dow: Set<number>;
  domStar: boolean;
  dowStar: boolean;
}

function parseField(f: string, min: number, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of f.split(',')) {
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step < 1) throw new Error(`Invalid cron step: ${part}`);
    let lo: number, hi: number;
    if (rangePart === '*') { lo = min; hi = max; }
    else if (rangePart.includes('-')) { const [a, b] = rangePart.split('-').map(x => parseInt(x, 10)); lo = a; hi = b; }
    else { lo = parseInt(rangePart, 10); hi = stepPart ? max : lo; }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < min || hi > max || lo > hi) throw new Error(`Invalid cron range: ${part}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): CronSpec {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error(`Cron expression must have 5 fields: ${expr}`);
  const dow = parseField(f[4], 0, 7);
  if (dow.has(7)) { dow.delete(7); dow.add(0); }
  return {
    minute: parseField(f[0], 0, 59),
    hour: parseField(f[1], 0, 23),
    dom: parseField(f[2], 1, 31),
    month: parseField(f[3], 1, 12),
    dow,
    domStar: f[2] === '*',
    dowStar: f[4] === '*',
  };
}

export interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; dow: number; }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
export function localParts(ms: number, tz: string): LocalParts {
  let fmt = fmtCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
    fmtCache.set(tz, fmt);
  }
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  const dows: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, dow: dows[p.weekday] };
}

export function cronMatchesParts(c: CronSpec, p: LocalParts): boolean {
  if (!c.minute.has(p.minute) || !c.hour.has(p.hour) || !c.month.has(p.month)) return false;
  // Cron semantics: when both day fields are restricted, matching either one is enough.
  if (c.domStar && c.dowStar) return true;
  if (c.domStar) return c.dow.has(p.dow);
  if (c.dowStar) return c.dom.has(p.day);
  return c.dom.has(p.day) || c.dow.has(p.dow);
}

/**
 * Looks for a cron tick in the window [start - toleranceMin, start]. Returns the tick time (ms) or null.
 * A headless session starts shortly after its tick (lock, due check, data gathering), never before it.
 */
export function findCronTick(c: CronSpec, startMs: number, tz: string, toleranceMin: number): number | null {
  const startMin = Math.floor(startMs / 60000) * 60000;
  for (let k = 0; k <= toleranceMin; k++) {
    const t = startMin - k * 60000;
    if (cronMatchesParts(c, localParts(t, tz))) return t;
  }
  return null;
}

export function localDate(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Synthetic date example (2024): "02 Nov 11:00" in tz (24 h clock). */
export function localTime(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${String(p.day).padStart(2, '0')} ${MONTHS[p.month - 1]} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** Time zone of this process (default for machines and reports without an explicit tz). */
export function systemTz(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Local wall-clock key "YYYY-MM-DD HH:MM" (dedupes ticks in the repeated hour when DST ends). */
export function localKey(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  const z = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${z(p.month)}-${z(p.day)} ${z(p.hour)}:${z(p.minute)}`;
}

/**
 * Next cron tick STRICTLY after fromMs (minutes, zone tz). Iterates over UTC minutes, skipping whole hours,
 * so DST changes are handled naturally: a missing hour (spring, e.g. 02:00-02:59 in Central Europe) does not fire;
 * in the repeated hour (autumn, 02:00-02:59) a schedule with fixed hours (hour field is not `*`) fires once -
 * the second occurrence of the same wall-clock time is skipped - while hourly / every-minute schedules fire in both
 * (like Vixie cron).
 * null when there is no tick within maxDays (e.g. 31 February).
 */
export function nextCronTick(c: CronSpec, fromMs: number, tz: string, maxDays = 400): number | null {
  let t = Math.floor(fromMs / 60000) * 60000 + 60000;
  const end = fromMs + maxDays * 86400e3;
  while (t <= end) {
    const p = localParts(t, tz);
    const dayOk = c.month.has(p.month) && (c.domStar && c.dowStar ? true : c.domStar ? c.dow.has(p.dow) : c.dowStar ? c.dom.has(p.day) : (c.dom.has(p.day) || c.dow.has(p.dow)));
    if (!dayOk || !c.hour.has(p.hour)) { t += (60 - p.minute) * 60000; continue; }
    if (c.minute.has(p.minute)) {
      if (c.hour.size === 24 || localKey(t - 3600e3, tz) !== localKey(t, tz)) return t;
    }
    t += 60000;
  }
  return null;
}

const DOW_NAMES = WEEKDAYS;

/** Human-readable English description of common schedules; anything else returns the raw expression. */
export function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [mi, h, dom, mon, dow] = f;
  const z = (n: string | number) => String(n).padStart(2, '0');
  const isNum = (s: string) => /^\d+$/.test(s);
  const list = (s: string) => /^\d+(,\d+)+$/.test(s) ? s.split(',') : null;
  // prefix: used before "at HH:MM"; suffix: appended to minute-level schedules ("every 30 min, Mon-Fri")
  let days: { prefix: string; suffix: string };
  if (dom === '*' && mon === '*') {
    if (dow === '*') days = { prefix: 'daily', suffix: '' };
    else if (dow === '1-5') days = { prefix: 'Mon-Fri', suffix: ', Mon-Fri' };
    else if (dow === '0,6' || dow === '6,0' || dow === '6-7') days = { prefix: 'weekends', suffix: ', weekends' };
    else if (isNum(dow)) { const d = DOW_NAMES[Number(dow) % 7]; days = { prefix: `weekly on ${d}`, suffix: `, on ${d}` }; }
    else if (list(dow)) { const d = list(dow)!.map(x => DOW_NAMES[Number(x) % 7]).join(', '); days = { prefix: `on ${d}`, suffix: `, on ${d}` }; }
    else return expr;
  } else if (isNum(dom) && mon === '*' && dow === '*') days = { prefix: `monthly on day ${dom}`, suffix: `, on day ${dom} of the month` };
  else return expr;
  const minList = list(mi);
  if (mi === '*' && h === '*') return `every minute${days.suffix}`;
  const step = /^\*\/(\d+)$/.exec(mi);
  if (step && h === '*') return `every ${step[1]} min${days.suffix}`;
  if ((isNum(mi) || minList) && h === '*') {
    const ms = (minList || [mi]).map(x => `:${z(x)}`).join(', ');
    return `hourly at ${ms}${days.suffix}`;
  }
  const hstep = /^\*\/(\d+)$/.exec(h);
  if (isNum(mi) && hstep) return `every ${hstep[1]} h at :${z(mi)}${days.suffix}`;
  const hours = isNum(h) ? [h] : list(h);
  if (isNum(mi) && hours) return `${days.prefix} at ${hours.map(x => `${z(x)}:${z(mi)}`).join(' and ')}`;
  return expr;
}
