// 0.29.8: machine deltas on the panel WebSocket (client side). After the hello the panel sends {type:'deltas'}; the hub
// answers with the revision of each machine node it has sent this socket and from then on sends `machine.delta` frames
// against the revision the socket holds (else the full node with `rev`). The base of each machine is kept here apart
// from the shown tree (session.state frames patch the shown tree, never the base), so an applied delta is deep-equal to
// the full node of the same revision. A delta for another revision asks for a resync (the full node).
import { applyMachineDelta, dirKeys, type MachineDelta } from '../../shared/treedelta.mts';
import { shareEqual } from './fluid.ts';
import type { MachineNode } from './types.ts';

export interface MachineWire { revs: Map<string, number>; bases: Map<string, MachineNode>; resyncing: Set<string> }
export const machineWire = (): MachineWire => ({ revs: new Map(), bases: new Map(), resyncing: new Set() });

/** hello: the whole tree, no revisions yet (they come with the reply to {type:'deltas'}). */
export function wireHello(w: MachineWire, tree: MachineNode[]) {
  w.revs.clear(); w.bases.clear(); w.resyncing.clear();
  for (const m of tree) w.bases.set(m.name, m);
}

/** The reply to {type:'deltas'}: the revisions of the nodes received so far. */
export function wireRevs(w: MachineWire, revs: Record<string, number> | null | undefined) {
  for (const [name, rev] of Object.entries(revs || {})) if (w.bases.has(name) && typeof rev === 'number') w.revs.set(name, rev);
}

/** shareEqual for a machine with its directories matched by key, not by index (a moved directory keeps its object). */
export function shareMachine(cur: MachineNode, next: MachineNode): MachineNode {
  const ck = dirKeys(cur.dirs), byKey = new Map(ck.map((k, j) => [k, cur.dirs[j]]));
  const nk = dirKeys(next.dirs);
  const dirs = next.dirs.map((d, j) => { const p = byKey.get(nk[j]); return p ? shareEqual(p, d) : d; });
  const sameDirs = dirs.length === cur.dirs.length && dirs.every((d, j) => d === cur.dirs[j]);
  const { dirs: _c, ...cr } = cur, { dirs: _n, ...nr } = next;
  const rest = shareEqual(cr, nr);
  return rest === cr && sameDirs ? cur : { ...rest, dirs: sameDirs ? cur.dirs : dirs } as MachineNode;
}

function put(w: MachineWire, tree: MachineNode[], node: MachineNode): MachineNode[] {
  const i = tree.findIndex(x => x.name === node.name);
  const shared = i >= 0 ? shareMachine(tree[i], node) : node;
  w.bases.set(node.name, shared);
  if (i >= 0 && shared === tree[i]) return tree;
  const out = [...tree];
  if (i >= 0) out[i] = shared; else out.push(shared);
  return out;
}

/** A full `machine` frame (with `rev` when the socket opted in): the tree after it (the same array when nothing changed). */
export function wireFull(w: MachineWire, tree: MachineNode[], node: MachineNode, rev?: unknown): MachineNode[] {
  if (typeof rev === 'number') w.revs.set(node.name, rev); else w.revs.delete(node.name);
  w.resyncing.delete(node.name);
  return put(w, tree, node);
}

/**
 * A `machine.delta` frame: the tree after it, or `resync` (send {type:'resync', machine}) when the delta is not for the
 * revision held; null while a resync is already on its way (later deltas are dropped until the full node arrives).
 */
export function wireDelta(w: MachineWire, tree: MachineNode[], delta: MachineDelta): { tree: MachineNode[] } | { resync: string } | null {
  const base = w.bases.get(delta.name);
  const next = base && w.revs.get(delta.name) === delta.base ? applyMachineDelta(base, delta) : null;
  if (!next) {
    w.revs.delete(delta.name);
    if (w.resyncing.has(delta.name)) return null;
    w.resyncing.add(delta.name);
    return { resync: delta.name };
  }
  w.revs.set(delta.name, delta.rev);
  return { tree: put(w, tree, next) };
}

export function wireRemoved(w: MachineWire, name: string) { w.revs.delete(name); w.bases.delete(name); w.resyncing.delete(name); }
