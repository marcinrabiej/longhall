// Account profiles in the panel (0.24.0): the profiles of each machine (agent `profiles.list`) and the active one
// (hub kv, GET /api/profiles/active, event {type: 'settings', key: 'profiles.active'}). Machines whose agent does not
// know profiles have none (only their own logins).
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { getState, onEvent, subscribe } from './store';

export interface ProfileLogin { tool: 'claude' | 'codex' | 'antigravity'; installed: boolean; signedIn: boolean | null; account: string | null; detail: string | null; expiresAt?: string | null; plan?: string | null }
export interface Profile { id: string; name: string; createdAt: string | null; isDefault: boolean; drift?: string[]; logins?: ProfileLogin[] }
interface State { byMachine: Record<string, Profile[]>; active: Record<string, string>; at: number }

let state: State = { byMachine: {}, active: {}, at: 0 };
const listeners = new Set<() => void>();
const set = (s: Partial<State>) => { state = { ...state, ...s, at: Date.now() }; listeners.forEach(l => l()); };
export const useProfiles = () => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => state);
export const profilesState = () => state;

export const DEFAULT_PROFILE = 'default';
const supports = (m: any) => !!m?.info?.features?.includes('profiles') && m.status === 'online';

/** Profiles of a machine, the active one and whether there is a choice (more than the default profile). */
export function machineProfiles(machine: string) {
  const list = state.byMachine[machine] || [];
  const active = state.active[machine] || DEFAULT_PROFILE;
  return { list, active, choice: list.length > 1 };
}
export function profileName(machine: string, id: string | null | undefined): string {
  const p = (state.byMachine[machine] || []).find(x => x.id === (id || DEFAULT_PROFILE));
  return p?.name || (id && id !== DEFAULT_PROFILE ? id : 'Default');
}
/** "profile:<id>" accounts of limit readings (0.24.0) by the profile's name on any machine. */
export function accountLabel(account: string | null | undefined): string | null {
  const m = /^profile:(.+)$/.exec(account || '');
  if (!m) return null;
  for (const list of Object.values(state.byMachine)) { const p = list.find(x => x.id === m[1]); if (p) return p.name; }
  return m[1];
}

let loading: Promise<void> | null = null;
export function loadProfiles(withLogins = false, machines?: string[]): Promise<void> {
  if (loading && !withLogins) return loading;
  const tree = getState().tree.filter(supports).filter(m => !machines || machines.includes(m.name));
  const p = (async () => {
    const active = await api<{ active: Record<string, string> }>('/api/profiles/active').then(r => r.active, () => state.active);
    const byMachine = { ...state.byMachine };
    await Promise.all(tree.map(async m => {
      try { byMachine[m.name] = (await api<{ profiles: Profile[] }>(`/api/machines/${encodeURIComponent(m.name)}/profiles${withLogins ? '?logins=1' : ''}`)).profiles; }
      catch { /* offline or no access: keep what is known */ }
    }));
    set({ byMachine, active });
  })();
  if (!withLogins) loading = p.finally(() => { loading = null; });
  return p;
}

export async function setActive(machine: string, id: string) {
  await api(`/api/machines/${encodeURIComponent(machine)}/profiles/active`, { body: { id } });
  set({ active: { ...state.active, [machine]: id } });
}

let started = false;
/** Loads once the tree is there and follows the active profile and new machines. */
export function startProfiles() {
  if (started) return;
  started = true;
  let known = '';
  const check = () => {
    const key = getState().tree.filter(supports).map(m => m.name).join(',');
    if (key && key !== known) { known = key; void loadProfiles(); }
  };
  subscribe(check);
  check();
  onEvent((m: any) => {
    if (m?.type === 'settings' && m.key === 'profiles.active' && typeof m.machine === 'string') set({ active: { ...state.active, [m.machine]: m.id } });
  });
}
