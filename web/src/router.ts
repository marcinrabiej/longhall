// Simple hash router: #/s/<machine>/<sessionId>, #/usage, #/audit, #/waiting, #/mcp/<machine>/<dir>, #/board, #/o/<id>,
// #/routines, #/routines/<id> (0.15.0 session routine, `new` to create), #/notifications, #/armory/<tab>,
// #/welcome (0.20.0: first-run setup), #/settings/<tab> (0.16.27: dispatcher switches and the audit log; #/audit = #/settings/audit)
import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' } | { name: 'phone' }
  | { name: 'session'; machine: string; sessionId: string }
  | { name: 'usage' } | { name: 'waiting' } | { name: 'board' } | { name: 'routines' } | { name: 'notifications' }
  | { name: 'order'; id: number }
  | { name: 'routine'; id: number | 'new' }
  | { name: 'armory'; tab: string; sub?: string }
  | { name: 'settings'; tab: string }
  | { name: 'mcp'; machine: string; dir: string }
  | { name: 'projects' } | { name: 'welcome' };

export function parseRoute(h = location.hash): Route {
  const p = h.replace(/^#\/?/, '').split('/').map(decodeURIComponent);
  if (p[0] === 's' && p[1] && p[2]) return { name: 'session', machine: p[1], sessionId: p[2] };
  if (p[0] === 'mcp' && p[1] && p[2]) return { name: 'mcp', machine: p[1], dir: p.slice(2).join('/') };
  if (p[0] === 'o' && p[1] && /^\d+$/.test(p[1])) return { name: 'order', id: Number(p[1]) };
  if (p[0] === 'routines' && p[1] && (p[1] === 'new' || /^\d+$/.test(p[1]))) return { name: 'routine', id: p[1] === 'new' ? 'new' : Number(p[1]) };
  if (p[0] === 'armory') return { name: 'armory', tab: p[1] || 'overview', sub: p[2] || undefined };
  if (p[0] === 'settings') return { name: 'settings', tab: p[1] || 'dispatcher' };
  if (p[0] === 'audit') return { name: 'settings', tab: 'audit' };
  if (p[0] === 'phone') return { name: 'phone' };
  if (p[0] === 'projects') return { name: 'projects' };
  if (p[0] === 'welcome') return { name: 'welcome' }; // 0.20.0: first-run setup
  if (p[0] === 'usage' || p[0] === 'waiting' || p[0] === 'board' || p[0] === 'routines' || p[0] === 'notifications') return { name: p[0] };
  return { name: 'home' };
}

export const href = {
  session: (m: string, s: string) => `#/s/${encodeURIComponent(m)}/${encodeURIComponent(s)}`,
  mcp: (m: string, d: string) => `#/mcp/${encodeURIComponent(m)}/${encodeURIComponent(d)}`,
  order: (id: number) => `#/o/${id}`,
  routine: (id: number | 'new') => `#/routines/${id}`,
  armory: (tab = 'overview') => `#/armory/${tab}`,
};

export function go(h: string) { location.hash = h; }

/** 0.18.29: where the panel goes after the open session is closed: the active Jarl, or the board (no Jarl, or Jarl was closed). */
export function afterCloseHref(jarl: { machine: string; sessionId: string } | null, machine: string, sessionId: string): string {
  return jarl && !(jarl.machine === machine && jarl.sessionId === sessionId) ? href.session(jarl.machine, jarl.sessionId) : '#/board';
}
/** Same as go, without a new history entry (following a session to its new id after a /clear: Back must not land on the gone one). */
export function replaceRoute(h: string) { location.replace(h); }

export function useRoute(): Route {
  const [r, setR] = useState(parseRoute());
  useEffect(() => { const f = () => setR(parseRoute()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return r;
}
