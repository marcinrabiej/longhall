// Folding the conversation for display (0.7.0): adjacent assistant messages = one turn, and a run of tool calls with no
// assistant text in between (thinking may sit in the middle and joins the group) = one collapsed group "7 tool calls: ...".
// Pure functions without React (tests: web/test/fold.test.ts, node --test).
import type { Block } from './types';

type ToolUseB = Extract<Block, { kind: 'tool_use' }>;
export interface Part { b: Block; line: number }

/** Minimal shape of a conversation item needed for folding (Item from Conversation.tsx satisfies it). */
export interface FoldItem { kind: string; key: string; messageId?: string; model?: string | null; time?: string | null; parts?: Part[] }

export type Seg =
  | { kind: 'part'; key: string; part: Part }
  /** run of tool calls (at least 1); `entries` in order: the calls and the thinking between them */
  | { kind: 'tools'; key: string; calls: { b: ToolUseB; line: number }[]; entries: Part[] };

export type Row<I extends FoldItem = FoldItem> =
  | { kind: 'item'; key: string; it: I }
  | { kind: 'turn'; key: string; messageIds: string[]; model: string | null; time: string | null; segs: Seg[] };

/**
 * Tool runs in a list of parts: a maximal run of tool_use / thinking with at least one tool_use; thinking at the end of
 * the run (after the last tool, before text) stays outside the group because it belongs to the following text.
 */
/**
 * 0.16.21: parts that stand on their own, as in the terminal: a question to the user (AskUserQuestion: the question,
 * its options and the answer) and a thinking update the terminal shows as text. In a group they disappeared from view
 * once the card was answered or denied.
 */
export const standalone = (b: Block) => (b.kind === 'tool_use' && (b.name === 'AskUserQuestion' || b.name === SEND_FILE)) || (b.kind === 'thinking' && !!b.shown);
/** 0.18.24: files Claude sends to the user (images shown in the conversation, not in a collapsed tool group) */
export const SEND_FILE = 'SendUserFile';
const inRun = (b: Block) => (b.kind === 'tool_use' || b.kind === 'thinking') && !standalone(b);

export function foldParts(parts: Part[]): Seg[] {
  const out: Seg[] = [];
  let i = 0;
  while (i < parts.length) {
    const p = parts[i];
    if (!inRun(p.b)) { out.push({ kind: 'part', key: `p${p.line}:${i}`, part: p }); i++; continue; }
    // run of tool_use / thinking
    let j = i;
    while (j < parts.length && inRun(parts[j].b)) j++;
    let lastTool = -1;
    for (let k = i; k < j; k++) if (parts[k].b.kind === 'tool_use') lastTool = k;
    if (lastTool < 0) { for (let k = i; k < j; k++) out.push({ kind: 'part', key: `p${parts[k].line}:${k}`, part: parts[k] }); i = j; continue; }
    const entries = parts.slice(i, lastTool + 1);
    const calls = entries.filter(e => e.b.kind === 'tool_use') as { b: ToolUseB; line: number }[];
    out.push({ kind: 'tools', key: `g:${calls[0].b.id || calls[0].line}`, calls, entries });
    for (let k = lastTool + 1; k < j; k++) out.push({ kind: 'part', key: `p${parts[k].line}:${k}`, part: parts[k] });
    i = j;
  }
  return out;
}

/** Adjacent assistant items merged into one turn (meta: model and time of the last message), parts folded into groups. */
export function foldItems<I extends FoldItem>(items: I[]): Row<I>[] {
  const out: Row<I>[] = [];
  let run: I[] = [];
  const flush = () => {
    if (!run.length) return;
    const parts = run.flatMap(it => it.parts || []);
    const last = run[run.length - 1];
    out.push({ kind: 'turn', key: run[0].key, messageIds: run.map(it => it.messageId || it.key), model: last.model ?? null, time: last.time ?? null, segs: foldParts(parts) });
    run = [];
  };
  for (const it of items) {
    if (it.kind === 'assistant') { run.push(it); continue; }
    flush();
    out.push({ kind: 'item', key: it.key, it });
  }
  flush();
  return out;
}

const DISPLAY: Record<string, string> = {};
/** Tool name for the group summary: MCP as "server · tool". */
export function toolDisplayName(name: string): string {
  if (DISPLAY[name]) return DISPLAY[name];
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return (DISPLAY[name] = m ? `${m[1]} · ${m[2]}` : name);
}

/** Simple English pluralization: plural(1, 'run') = '1 run', plural(3, 'run') = '3 runs', plural(2, 'entry', 'entries'). */
export function plural(n: number, one: string, many = one + 's'): string { return `${n} ${n === 1 ? one : many}`; }

/** "7 tool calls: Bash ×5, Read ×2" (most frequent first, ties in order of first appearance). */
export function groupSummary(calls: { b: { name: string } }[]): string {
  const counts = new Map<string, number>();
  for (const c of calls) { const n = toolDisplayName(c.b.name); counts.set(n, (counts.get(n) || 0) + 1); }
  const list = [...counts.entries()].map(([n, c], i) => ({ n, c, i })).sort((a, b) => b.c - a.c || a.i - b.i).map(x => (x.c > 1 ? `${x.n} ×${x.c}` : x.n));
  return `${plural(calls.length, 'tool call')}: ${list.join(', ')}`;
}

/** Group state from tool results: number of errors and calls still waiting for a result. */
export function groupStatus(calls: { b: { id: string } }[], results: Map<string, { b: { isError: boolean } }>): { errors: number; pending: number } {
  let errors = 0, pending = 0;
  for (const c of calls) { const r = results.get(c.b.id); if (!r) pending++; else if (r.b.isError) errors++; }
  return { errors, pending };
}

export const errorsLabel = (n: number) => plural(n, 'error');

/**
 * Stable React keys for folded rows (0.11.0): when older history is prepended, a turn or a tool group can gain items in
 * front, which would change its key (first message / first call) and remount it - an expanded group would collapse.
 * `memo` remembers which key each message id and call id got; a row reuses the key of any member it already had, so
 * keys survive both prepends (older entries) and appends (live entries). Keys stay unique within one render.
 */
export function stabilizeKeys<I extends FoldItem>(rows: Row<I>[], memo: Map<string, string>): Row<I>[] {
  const used = new Set<string>();
  const pick = (ids: string[], fallback: string): string => {
    let key = fallback;
    for (const id of ids) { const k = memo.get(id); if (k && !used.has(k)) { key = k; break; } }
    if (used.has(key)) key = fallback;
    for (let n = 2; used.has(key); n++) key = `${fallback}~${n}`;
    used.add(key);
    for (const id of ids) if (!memo.has(id)) memo.set(id, key);
    return key;
  };
  return rows.map(r => {
    if (r.kind !== 'turn') return r;
    const key = pick(r.messageIds.map(m => `t:${m}`), r.key);
    const segs = r.segs.map(s => (s.kind === 'tools' ? { ...s, key: pick(s.calls.map(c => `c:${c.b.id || c.line}`), s.key) } : s));
    return { ...r, key, segs };
  });
}
