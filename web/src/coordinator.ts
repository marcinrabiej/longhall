import { useEffect, useSyncExternalStore } from 'react';
import { api } from './api';
import { onEvent, useStore } from './store';
import type { CoordinatorSelection } from './coordinatorView';
export { COORDINATOR_AUTO_RESTART, type CoordinatorSelection } from './coordinatorView';
interface State { selection: CoordinatorSelection | null; canChoose: boolean; loaded: boolean; error: string }
let state: State = { selection: null, canChoose: false, loaded: false, error: '' };
const listeners = new Set<() => void>();
const set = (next: State) => { state = next; listeners.forEach(fn => fn()); };
let loading: Promise<void> | null = null;
export function loadCoordinator(): Promise<void> {
  if (loading) return loading;
  loading = api<{ selection: CoordinatorSelection | null; canChoose: boolean }>('/api/settings/coordinator').then(r => {
    const selection = (r.selection?.revision ?? 0) >= (state.selection?.revision ?? 0) ? r.selection : state.selection;
    set({ ...r, selection, loaded: true, error: '' });
  }, e => set({ ...state, loaded: true, error: e.message })).finally(() => { loading = null; });
  return loading;
}
onEvent(ev => { if (ev.type === 'settings' && ev.key === 'coordinator' && ev.selection?.revision > (state.selection?.revision ?? 0)) set({ ...state, selection: ev.selection, error: '' }); });
/** The coordinator state outside React (after closing a session). */
export const coordinatorState = () => state;
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function useCoordinator() {
  const epoch = useStore(s => s.wsEpoch);
  useEffect(() => { void loadCoordinator(); }, [epoch]);
  return useSyncExternalStore(subscribe, () => state);
}
export async function chooseCoordinator(machine: string, sessionId: string, expectedRevision: number) {
  try {
    const r = await api<{ selection: CoordinatorSelection; canChoose: boolean }>('/api/settings/coordinator', { body: { machine, sessionId, expectedRevision, confirm: true } });
    if (r.selection.revision >= (state.selection?.revision ?? 0)) set({ ...r, loaded: true, error: '' });
  } catch (e) { await loadCoordinator(); throw e; }
}
export { eligibleJarl, coordinatorView } from './coordinatorView';
