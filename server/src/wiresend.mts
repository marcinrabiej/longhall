// 0.29.8: machine changes on the panel WebSocket, per socket. A socket that did not send {type:'deltas'} gets today's
// full frame {type:'machine', machine}; an opted-in socket holding the delta's base revision gets the delta, any other
// opted-in socket (no revision yet, a different one) the full node with its revision. Each form is serialised at most
// once per emit; every socket's revision moves to the emitted one.
import type { MachineDelta } from '../../shared/treedelta.mjs';

export interface WireSocket { deltas?: boolean; revs: Map<string, number>; send(text: string): void }

export function sendMachine(sockets: Iterable<WireSocket>, node: { name: string }, delta: MachineDelta) {
  let plain: string | undefined, full: string | undefined, diff: string | undefined;
  for (const ws of sockets) {
    if (!ws.deltas) ws.send(plain ??= JSON.stringify({ type: 'machine', machine: node }));
    else if (delta.base && ws.revs.get(node.name) === delta.base) ws.send(diff ??= JSON.stringify(delta));
    else ws.send(full ??= JSON.stringify({ type: 'machine', machine: node, rev: delta.rev }));
    ws.revs.set(node.name, delta.rev);
  }
}
