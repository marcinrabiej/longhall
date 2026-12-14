// The count on "Routines" in the sidebar footer (0.26.23: moved out of RoutinesPage, which loads on first use).
import { useEffect, useState } from 'react';
import { api } from './api';
import { onEvent } from './store';
import type { RoutineView } from './types';
import { awaitingApproval } from './routines';

/**
 * 0.16.27: the number of routines with the dispatcher's changes awaiting the user's approval - the count on "Routines"
 * in the sidebar footer (two routines waited and nothing showed it, 13.11.2026). Refreshed on routine and notification
 * events (an approval request comes with a notification) and every 2 min.
 */
export function useRoutinesAwaiting(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => api<{ routines: RoutineView[] }>('/api/routines').then(r => { if (alive) setN(awaitingApproval(r.routines || [])); }, () => {});
    load();
    const off = onEvent(ev => { if (ev.type === 'routine' || ev.type === 'routine.removed' || ev.type === 'notify') load(); });
    const t = setInterval(load, 120e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, []);
  return n;
}
