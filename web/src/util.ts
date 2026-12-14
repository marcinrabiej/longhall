import type { SessionState, SessionNode, MachineNode } from './types';
export { fmtTok, fmtUsd, fmtPct, fmtWindowShare, homeShort } from './format';

/** Locale for dates and times in the panel: 24 h clock, day-month order, short English weekday/month names. */
export const LOCALE = 'en-GB';

export { plural } from './fold';

export const STATE_LABEL: Record<SessionState, string> = {
  restarting: 'Restarting', working: 'working', waiting: 'waiting for you', permission: 'permission request', idle: 'idle', ended: 'ended', unknown: 'unknown state',
};

export const MODE_LABEL: Record<string, string> = {
  default: 'ask for everything (manual)', manual: 'ask for everything (manual)', acceptEdits: 'accept edits', plan: 'plan mode', auto: 'auto', dontAsk: "don't ask",
};

export function shortModel(m: string | null | undefined): string {
  if (!m) return '?';
  return m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1').replace(/\[1m\]$/, ' 1M');
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  const hm = d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === today.toDateString() ? hm : `${d.toLocaleDateString(LOCALE, { day: '2-digit', month: 'short' })} ${hm}`;
}





export function sessionTitle(s: Pick<SessionNode, 'name' | 'sessionId'>): string { return s.name || s.sessionId.slice(0, 8); }

export function findSession(tree: MachineNode[], machine: string, sid: string): { machine: MachineNode; session: SessionNode; dir: string } | null {
  const m = tree.find(x => x.name === machine);
  if (!m) return null;
  for (const d of m.dirs) { const s = d.sessions.find(x => x.sessionId === sid); if (s) return { machine: m, session: s, dir: d.path }; }
  return null;
}

export function cls(...xs: (string | false | null | undefined)[]) { return xs.filter(Boolean).join(' '); }

export function copy(text: string) { navigator.clipboard?.writeText(text).catch(() => {}); }

/** "5 d 12 h", "4 h 20 min", "12 min" - remaining time (same as fmtRemaining in collector/src/lib/periods.mts). */
export function fmtRemaining(ms: number): string {
  if (!(ms > 0)) return '0 min';
  const min = Math.floor(ms / 60000);
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}
