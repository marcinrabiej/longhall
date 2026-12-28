// The count on "Routines" in the sidebar footer (0.26.23: moved out of RoutinesPage, which loads on first use).
import { useEffect, useState } from 'react';
import { api } from './api';
import { onEvent } from './store';
import type { RoutineView } from './types';
import { awaitingApproval } from './routines';
import { sharedPoll } from './sharedPoll';

// 0.29.8: the hub answers the count itself (GET /api/routines/awaiting, the same rule as awaitingApproval); a hub
// without that endpoint (an app newer than its hub) is asked for the whole list from then on
let legacy = false;
const loadCount = async (): Promise<number> => {
  if (!legacy) {
    try { const r = await api<{ awaiting: number }>('/api/routines/awaiting'); if (typeof r?.awaiting === 'number') return r.awaiting; }
    catch (e: any) { if (e?.status === 401 || e?.status >= 500 || e?.status === undefined) throw e; }
    legacy = true;
  }
  const r = await api<{ routines: RoutineView[] }>('/api/routines');
  return awaitingApproval(r.routines || []);
};

/** 0.29.8: one fetch and one timer for every mounted useRoutinesAwaiting (the sidebar and the waiting page). */
const awaiting = sharedPoll<number>({
  initial: 0, load: loadCount, intervalMs: 120e3, debounceMs: 1500,
  events: poke => onEvent(ev => { if (ev.type === 'routine' || ev.type === 'routine.removed' || ev.type === 'notify') poke(); }),
});

/**
 * 0.16.27: the number of routines with the dispatcher's changes awaiting the user's approval - the count on "Routines"
 * in the sidebar footer. Refreshed on routine and notification events (an approval request comes with a notification)
 * and every 2 min.
 */
export function useRoutinesAwaiting(): number {
  const [n, setN] = useState(awaiting.get());
  useEffect(() => awaiting.subscribe(setN), []);
  return n;
}
