// Registry of the node-side tool adapters, in TOOL_META order.
import { claude } from './claude.mjs';
import { codex } from './codex.mjs';
import { antigravity } from './antigravity.mjs';
import type { NodeToolAdapter } from './adapter.mjs';

export const ADAPTERS: NodeToolAdapter[] = [claude, codex, antigravity];
export function adapter(id: string): NodeToolAdapter {
  const a = ADAPTERS.find(x => x.id === id);
  if (!a) throw new Error(`unknown tool ${id}`);
  return a;
}
export type { NodeToolAdapter };
