// 0.29.8: machine snapshots as changes over the panel WebSocket. The hub computes one delta per machine emit (the small
// non-dirs part whole, the directories that are new or different, the key order when it changed); a client that opted
// in applies it to the node of the revision it holds. Pure functions shared by the hub (server) and the panel (web).

/** A directory as the delta sees it: only `path` matters for its identity. */
export interface DirLike { path: string }
export interface NodeLike<D extends DirLike = DirLike> { name: string; dirs: D[] }

/** Wire frame for a client that opted in: applies only to the node of revision `base`. */
export interface MachineDelta<D extends DirLike = DirLike> {
  type: 'machine.delta'; name: string; base: number; rev: number;
  /** the node without `dirs`, whole */
  node: Record<string, unknown>;
  /** directory keys in the order of the full node; absent = the same keys in the same order as the base */
  order?: string[];
  /** directories that are new or differ from the base, by key */
  dirs: Record<string, D>;
}

/** What the hub keeps per machine to compute the next delta: dir keys in order, each dir's JSON, the non-dirs JSON. */
export interface WireBase { keys: string[]; json: Map<string, string>; rest: string }

/**
 * Directory identity within a machine: the path. buildDirs keeps paths unique in practice (configured dirs, sub-projects
 * by root, ad-hoc dirs by cwd), but a configuration can list one path twice: the n-th repeat gets the key `path\0n`.
 */
export function dirKeys(dirs: DirLike[]): string[] {
  const seen = new Map<string, number>();
  return dirs.map(d => { const n = seen.get(d.path) || 0; seen.set(d.path, n + 1); return n ? `${d.path}\0${n}` : d.path; });
}

function restOf(node: NodeLike): Record<string, unknown> { const { dirs: _dirs, ...rest } = node as any; return rest; }

/** The base for the next delta, from a node as it went on the wire. */
export function wireBase(node: NodeLike): WireBase {
  const keys = dirKeys(node.dirs);
  const json = new Map<string, string>();
  node.dirs.forEach((d, i) => json.set(keys[i], JSON.stringify(d)));
  return { keys, json, rest: JSON.stringify(restOf(node)) };
}

/** Same directories (by JSON) in the same order: a client holding `a` holds `b` as far as a delta is concerned. */
export function sameDirs(a: WireBase, b: WireBase): boolean {
  return a.keys.length === b.keys.length && a.keys.every((k, i) => k === b.keys[i] && a.json.get(k) === b.json.get(k));
}

/** The delta from `prev` (null: no base, every directory is sent) to `node`, and the base for the next one. */
export function machineDelta<D extends DirLike>(prev: WireBase | null, node: NodeLike<D>, base: number, rev: number): { delta: MachineDelta<D>; next: WireBase } {
  const next = wireBase(node);
  const dirs: Record<string, D> = {};
  node.dirs.forEach((d, i) => { const k = next.keys[i]; if (!prev || prev.json.get(k) !== next.json.get(k)) dirs[k] = d; });
  const sameOrder = !!prev && prev.keys.length === next.keys.length && prev.keys.every((k, i) => k === next.keys[i]);
  const delta: MachineDelta<D> = { type: 'machine.delta', name: node.name, base, rev, node: restOf(node), ...(sameOrder ? {} : { order: next.keys }), dirs };
  return { delta, next };
}

/** A node rebuilt from a base (resync after a missed frame: the client gets the node of the hub's current revision). */
export function nodeOfBase(b: WireBase): any {
  return { ...JSON.parse(b.rest), dirs: b.keys.map(k => JSON.parse(b.json.get(k)!)) };
}

/**
 * The node after `delta`, given the node of its base revision (the caller checks the revision). Unchanged directories
 * keep their objects from `prev`. Null when the delta cannot be applied (a key neither sent nor in `prev`, another machine).
 */
export function applyMachineDelta<N extends NodeLike>(prev: N, delta: MachineDelta): N | null {
  if (!prev || delta.name !== prev.name || !Array.isArray(prev.dirs)) return null;
  const prevKeys = dirKeys(prev.dirs);
  const byKey = new Map<string, DirLike>();
  prev.dirs.forEach((d, i) => byKey.set(prevKeys[i], d));
  const keys = delta.order ?? prevKeys;
  const dirs: DirLike[] = [];
  for (const k of keys) {
    const d = Object.prototype.hasOwnProperty.call(delta.dirs, k) ? delta.dirs[k] : byKey.get(k);
    if (!d) return null;
    dirs.push(d);
  }
  const inOrder = new Set(keys);
  for (const k of Object.keys(delta.dirs)) if (!inOrder.has(k)) return null;
  return { ...delta.node, dirs } as unknown as N;
}
