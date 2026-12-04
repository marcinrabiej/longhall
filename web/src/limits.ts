// Plan limits in the panel (0.13.0): texts and grouping for the usage page cards (one card per provider, a bar per
// limit). Pure functions without React and without value imports (tests: web/test/limits.test.ts, node --test).
import type { PlanLimit, LimitSource, ProbeStatus } from './types';

/** Readings older than this are shown faded. */
export const FADE_AFTER_MS = 30 * 60e3;
/** The viewer's own IANA time zone (from the browser), 'UTC' when it cannot be read. */
export function viewerTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === 'string' && tz) { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return tz; }
  } catch { /* no Intl time zone support: fall back */ }
  return 'UTC';
}
/** Reset times are shown in the viewer's own time zone. */
export const LIMITS_TZ = viewerTimeZone();

/** "now", "3 min ago", "2 h ago", "4 d ago" */
export function ageText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** "Sat 09 Nov 11:00" in the given zone (default: the viewer's own); "" for null. */
export function resetText(iso: string | null | undefined, tz = LIMITS_TZ): string {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map(x => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.hour}:${p.minute}`;
}

const KIND: Record<string, string> = { statusline: 'statusline', probe: 'probe', 'codex-rollout': 'Codex rollout', 'codex-appserver': 'Codex account read' };

/** Synthetic examples: "probe · hub", "statusline · mac · session 11111111" */
export function sourceText(s: LimitSource | null | undefined): string {
  if (!s) return '';
  return [KIND[s.kind] || s.kind, s.machine, s.sessionId ? `session ${s.sessionId.slice(0, 8)}` : null].filter(Boolean).join(' · ');
}

export const windowText = (w: PlanLimit['window']) => (w.kind === '5h' ? '5 h' : w.kind === 'week' ? 'week' : w.minutes ? `${w.minutes} min` : '');

/** Faded: no current value, or the newest reading is older than 30 minutes. */
export const isFaded = (l: PlanLimit, now = Date.now()) => !l.fresh || now - Date.parse(l.fresh.at) > FADE_AFTER_MS;

/** Limits of one provider in display order, grouped by the provider's own groups (null group first). */
export function groupLimits(ls: PlanLimit[]): { group: string | null; models: string[]; limits: PlanLimit[] }[] {
  const out: { group: string | null; models: string[]; limits: PlanLimit[] }[] = [];
  for (const l of ls) {
    let g = out.find(x => x.group === (l.group || null));
    if (!g) { g = { group: l.group || null, models: [], limits: [] }; out.push(g); }
    g.limits.push(l);
    for (const m of l.models) if (l.group && !g.models.includes(m)) g.models.push(m);
  }
  return out;
}

/** "GEMINI 4 ARGON" -> "Gemini 4 Argon" (provider headers are all caps) */
export const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase()).replace(/\b(Gpt|Oss|Ai)\b/g, x => x.toUpperCase()) : s);

const PROPER = new Set(['gemini', 'claude', 'argon', 'carbon', 'neon', 'hydrogen', 'flash', 'pro', 'opus', 'sonnet', 'haiku', 'fable', 'imagen', 'veo', 'nano', 'banana', 'lite', 'codex', 'spark']);
const ACRONYM = new Set(['gpt', 'oss', 'ai', 'gpt-oss']);

/**
 * A provider's group header in sentence case without a trailing "models" when more than one word remains:
 * "GEMINI MODELS" -> "Gemini models", "CLAUDE AND GPT MODELS" -> "Claude and GPT", "GEMINI 4 ARGON" -> "Gemini 4 Argon".
 */
export function groupName(group: string): string {
  if (group !== group.toUpperCase()) return group.trim();
  let w = group.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (w.length > 2 && /^models?$/.test(w[w.length - 1])) w = w.slice(0, -1);
  return w.map((x, i) => ACRONYM.has(x) ? x.toUpperCase() : (i === 0 || PROPER.has(x)) ? x.charAt(0).toUpperCase() + x.slice(1) : x).join(' ');
}

/**
 * Display label of a limit (0.14.0): a limit of a provider group names the group and its window - "Gemini models ·
 * 5 h", "Claude and GPT · week", "Gemini 4 Argon · week" - instead of the bare "Five Hour Limit"; limits without a
 * group keep the provider's label.
 */
export function limitLabel(l: Pick<PlanLimit, 'label' | 'group' | 'window'>): string {
  if (!l.group) return l.label;
  const g = groupName(l.group);
  if (l.window.kind === '5h') return `${g} · 5 h`;
  if (l.window.kind === 'week') return `${g} · week`;
  const gw = new Set(l.group.toLowerCase().split(/\s+/));
  const rest = l.label.split(/\s+/).filter(x => !gw.has(x.toLowerCase()) && !/^(limit|remaining)$/i.test(x)).join(' ').toLowerCase();
  return `${g} · ${rest || windowText(l.window) || l.label}`;
}

/** Short probe line: "probe failed 12 min ago: ...", "probing…", "probed 3 min ago on hub". */
export function probeText(p: ProbeStatus | null | undefined, now = Date.now()): { text: string; warn: boolean } {
  if (!p) return { text: '', warn: false };
  if (!p.enabled) return { text: 'no probe machine', warn: false };
  if (p.running) return { text: `probing on ${p.machine}…`, warn: false };
  if (!p.lastRunAt) return { text: `probes run on ${p.machine}`, warn: false };
  if (p.status === 'ok') return { text: `probed ${ageText(p.lastRunAt, now)} on ${p.machine}`, warn: false };
  if (p.status === 'unavailable') return { text: `probe unavailable on ${p.machine}: ${p.error || ''}`.trim(), warn: false };
  return { text: `probe ${p.status || 'failed'} ${ageText(p.lastRunAt, now)} on ${p.machine}: ${p.error || ''}${p.lastOkAt ? ` - showing the last good reading (${ageText(p.lastOkAt, now)})` : ''}`, warn: true };
}

/** Options for a routine's limit selector: every known limit, the default (Anthropic weekly) first. */
export function limitOptions(providers: { label: string; limits: PlanLimit[] }[], defaultId: string): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  for (const p of providers) for (const l of p.limits) out.push({ id: l.limitId, label: `${p.label}: ${limitLabel(l)}` });
  out.sort((a, b) => (a.id === defaultId ? -1 : b.id === defaultId ? 1 : 0));
  return out;
}

/**
 * 0.24.3: the limits of the account a session runs on. A session of an account profile sees only that profile's
 * readings (account "profile:<id>"); a session on the machine's own logins (profile missing or "default") sees all
 * readings except those of profiles. Before, the session panel showed every account's limits, so a session of a
 * profile showed the machine owner's usage.
 */
export function limitsOfSessionAccount(limits: PlanLimit[], profile: string | null | undefined): PlanLimit[] {
  const own = profile && profile !== 'default' ? `profile:${profile}` : null;
  return limits.filter(l => (own ? l.account === own : !/^profile:/.test(l.account || '')));
}
