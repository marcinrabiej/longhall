// Collapse state of the tree (machines, directories, "Ended" groups, "show all") remembered in the browser and shared
// by all views: one localStorage key `longhall-tree` (JSON {node: 0|1}).
// Every localStorage access is wrapped in try/catch (private window, blocked site data). Pure functions with an
// injected store (tests: web/test/treeState.test.ts).

export interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void; key?(i: number): string | null; length?: number }

export const TREE_KEY = 'longhall-tree';

export function readTree(store: KV | null | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!store) return out;
  try {
    const raw = store.getItem(TREE_KEY);
    if (raw) { const o = JSON.parse(raw); if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'boolean' || v === 0 || v === 1) out[k] = !!v; }
  } catch { /* broken JSON or no access */ }
  return out;
}

export function writeTree(store: KV | null | undefined, state: Record<string, boolean>): boolean {
  if (!store) return false;
  try { store.setItem(TREE_KEY, JSON.stringify(state)); return true; } catch { return false; }
}

/** Collapsed? A node without a saved value gets the default (e.g. a directory without sessions or "Ended" is collapsed). */
export function isCollapsed(state: Record<string, boolean>, node: string, def: boolean): boolean {
  return node in state ? state[node] : def;
}

/** New state after toggling a node (saved explicitly even when equal to the default - defaults may change). */
export function toggled(state: Record<string, boolean>, node: string, def: boolean): Record<string, boolean> {
  return { ...state, [node]: !isCollapsed(state, node, def) };
}

// ---------- shared in-memory store + subscriptions (all tree rows see the same value) ----------

const ls = (): KV | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
let state: Record<string, boolean> | null = null;
const subs = new Set<() => void>();
function cur(): Record<string, boolean> { if (!state) state = readTree(ls()); return state; }

export function getTreeState(): Record<string, boolean> { return cur(); }
export function subscribeTree(fn: () => void): () => void { subs.add(fn); return () => { subs.delete(fn); }; }
export function setCollapsed(node: string, value: boolean) {
  state = { ...cur(), [node]: value };
  writeTree(ls(), state);
  for (const f of subs) f();
}
export function toggleNode(node: string, def: boolean) { setCollapsed(node, !isCollapsed(cur(), node, def)); }
