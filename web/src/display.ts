// 0.16.30: the user's display settings from the hub (GET/POST /api/settings/display), the same on every device; other
// tabs follow the `settings` event (key display). Default before loading and on errors: norse names, 10 Recent rows.
// 0.18.5: `recent` - how many sessions the "Recent" section of the tree shows (3-30, see recent.ts).
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { onEvent } from './store';
import { nameStyleOf, type NameStyle } from './naming';
import { recentCountOf, RECENT_DEFAULT } from './recent';

interface Display { names: NameStyle; recent: number }
interface DisplayWire { names?: string; recent?: number }
let cur: Display = { names: 'norse', recent: RECENT_DEFAULT };
let loaded = false, subscribed = false;
const ls = new Set<() => void>();
const set = (r: DisplayWire) => {
  const next: Display = { names: nameStyleOf(r.names), recent: recentCountOf(r.recent) };
  if (next.names !== cur.names || next.recent !== cur.recent) { cur = next; ls.forEach(l => l()); }
};
const load = () => api<DisplayWire>('/api/settings/display').then(set, () => { loaded = false; });

function ensure() {
  if (loaded) return;
  loaded = true;
  load();
  if (subscribed) return;
  subscribed = true;
  onEvent(ev => { if (ev.type === 'settings' && ev.key === 'display') { if (ev.names && ev.recent !== undefined) set(ev); else load(); } });
}

const sub = (cb: () => void) => { ls.add(cb); return () => { ls.delete(cb); }; };

/** The current names style (norse | english). */
export function useNameStyle(): NameStyle {
  ensure();
  return useSyncExternalStore(sub, () => cur.names);
}

/** How many sessions "Recent" shows (3-30, 10 by default). */
export function useRecentCount(): number {
  ensure();
  return useSyncExternalStore(sub, () => cur.recent);
}

async function post(body: Partial<Display>): Promise<Display> {
  set(await api<DisplayWire>('/api/settings/display', { body }));
  return cur;
}

/** Change the names style (web panel only; the hub audits it and tells the other tabs). */
export async function setNameStyle(s: NameStyle): Promise<NameStyle> { return (await post({ names: s })).names; }

/** Change how many sessions "Recent" shows (web panel only; audited, the same on every device). */
export async function setRecentCount(n: number): Promise<number> { return (await post({ recent: n })).recent; }
