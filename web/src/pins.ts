// Pinned sessions (0.16.1): one list on the hub (GET/POST /api/pins), the same on every device; keys "machine/sessionId"
// in pin order. Shared by the sidebar section "Pinned" and the session context menu; other tabs follow the `pins` event.
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { onEvent, toast } from './store';

let pins: string[] = [];
let subscribed = false;
let revision = 0;
const ls = new Set<() => void>();
const set = (p: string[]) => { revision++; pins = p; ls.forEach(l => l()); };

function ensure() {
  if (subscribed) return;
  subscribed = true;
  const refresh = () => {
    const requested = ++revision;
    api<{ pins: string[] }>('/api/pins').then(r => { if (requested === revision) set(r.pins || []); }, () => {});
  };
  onEvent(ev => {
    if (ev.type === 'hello') refresh();
    if (ev.type === 'pins' && Array.isArray(ev.pins)) set(ev.pins);
  });
  refresh();
}

export function usePins(): string[] {
  ensure();
  return useSyncExternalStore(cb => { ls.add(cb); return () => ls.delete(cb); }, () => pins);
}

export async function setPinned(key: string, pinned: boolean) {
  const before = pins;
  set(pinned ? [...pins.filter(k => k !== key), key] : pins.filter(k => k !== key));
  const requested = revision;
  try { const r = await api<{ pins: string[] }>('/api/pins', { body: { key, pinned } }); if (revision === requested) set(r.pins); }
  catch (e: any) { if (revision === requested) set(before); toast(`Not ${pinned ? 'pinned' : 'unpinned'}: ${e.message}`, 'error'); }
}
