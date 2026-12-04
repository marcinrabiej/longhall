// Roles from the machine's agent (GET /api/machines/:m/roles), cached for a minute.
import { useEffect, useState } from 'react';
import { api } from './api';
import type { RoleInfo } from './types';
import { nameOf, type NameStyle, type NameView } from './naming';
import { useNameStyle } from './display';

const cache = new Map<string, { at: number; roles: RoleInfo[]; roleMode: string }>();

export function useRoles(machine: string | null | undefined): { roles: RoleInfo[]; roleMode: string | null; loading: boolean; error: string | null } {
  const [st, setSt] = useState<{ roles: RoleInfo[]; roleMode: string | null; loading: boolean; error: string | null }>({ roles: [], roleMode: null, loading: false, error: null });
  useEffect(() => {
    if (!machine) { setSt({ roles: [], roleMode: null, loading: false, error: null }); return; }
    const c = cache.get(machine);
    if (c && Date.now() - c.at < 60e3) { setSt({ roles: c.roles, roleMode: c.roleMode, loading: false, error: null }); return; }
    let alive = true;
    setSt(s => ({ ...s, loading: true, error: null }));
    api<{ roles: RoleInfo[]; roleMode: string }>(`/api/machines/${encodeURIComponent(machine)}/roles`).then(r => {
      cache.set(machine, { at: Date.now(), roles: r.roles || [], roleMode: r.roleMode });
      if (alive) setSt({ roles: r.roles || [], roleMode: r.roleMode, loading: false, error: null });
    }, e => { if (alive) setSt({ roles: [], roleMode: null, loading: false, error: e.message }); });
    return () => { alive = false; };
  }, [machine]);
  return st;
}

/** 0.16.30: how a role is shown in a picker or a heading: per the names setting (naming.ts), otherwise as before. */
export function roleName(r: RoleInfo, style: NameStyle): string {
  return nameOf({ id: r.name, persona: r.persona, title: r.title, fallback: r.displayName }, style).text;
}

type RoleNames = Map<string, { persona: string | null; title: string | null }>;
const allCache: { at: number; names: RoleNames | null; p: Promise<RoleNames> | null } = { at: 0, names: null, p: null };
const nameKey = (machine: string, role: string) => `${machine}\u0000${role}`;
function loadNames(): Promise<RoleNames> {
  if (allCache.p) return allCache.p;
  allCache.p = api<{ machines: Record<string, { roles?: RoleInfo[] }> }>('/api/roles').then(r => {
    const m: RoleNames = new Map();
    for (const [machine, v] of Object.entries(r.machines || {})) for (const x of v.roles || []) if (x.persona || x.title) m.set(nameKey(machine, x.name), { persona: x.persona ?? null, title: x.title ?? null });
    allCache.names = m; allCache.at = Date.now(); return m;
  }).finally(() => { allCache.p = null; });
  return allCache.p;
}

/**
 * 0.16.30: role names of every machine (GET /api/roles, cached for a minute) for chips of orders and routines, per the
 * names setting; a role the agents do not describe (offline machine) shows its id.
 */
export function useRoleNames(): (machine: string | null | undefined, role: string, compact?: boolean) => NameView {
  const style = useNameStyle();
  const [names, setNames] = useState<RoleNames | null>(allCache.names);
  useEffect(() => {
    let alive = true;
    if (allCache.names && Date.now() - allCache.at < 60e3) { setNames(allCache.names); return; }
    loadNames().then(m => { if (alive) setNames(m); }, () => {});
    return () => { alive = false; };
  }, []);
  return (machine, role, compact = false) => nameOf({ id: role, ...(machine ? names?.get(nameKey(machine, role)) : null) }, style, compact);
}

/** 0.16.29: where a role comes from, for the role info line: armory, extends chain, its own permission rules. */
export function roleOrigin(r: RoleInfo): string {
  const parts: string[] = [];
  if (r.source === 'armory') parts.push(`from the armory${r.armory ? ` ${r.armory}` : ''}`);
  if (r.chain && r.chain.length > 1) parts.push(`extends ${r.chain.slice(0, -1).map(c => c.replace(':', ' ')).join(' + ')}`);
  const p = r.permissions;
  if (p && (p.allow.length || p.deny.length)) parts.push(`permission rules: ${p.allow.length} allow, ${p.deny.length} deny`);
  return parts.length ? `; ${parts.join('; ')}` : '';
}
