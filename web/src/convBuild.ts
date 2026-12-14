// 0.26.23: the conversation's rows, rebuilt from its end when entries are only appended (the common case: a session
// working live). Before, every new entry ran buildItems, foldItems and stabilizeKeys over every loaded entry - with
// 3,000 entries about 60 ms of script per entry before React even started. Anything else (an older page prepended,
// an entry replaced, a message continued across the cut, a withdrawn mark moving in front of it, "show technical"
// toggled) builds everything again. Pure functions without React (tests: web/test/convBuild.test.ts, node --test).
import type { Entry } from './types';
import { buildItems, PromptIndex, type Item } from './items.ts';
import { foldItems, stabilizeKeys, reuseRows, type Row } from './fold.ts';

type Results = ReturnType<typeof buildItems>['results'];
export interface ConvBuild {
  entries: Entry[]; showTech: boolean; items: Item[]; results: Results; rows: Row<Item>[];
  /** the cut: entries[cutEntry] makes items[cutItem], which is the first item of rows[cutRow]; what is in front of it
   *  does not change when entries are appended (it is rebuilt from the cut on) */
  cutEntry: number; cutItem: number; cutRow: number;
  /** message ids of the assistant items in front of the cut; keys of the turns and tool groups in front of it */
  msgIds: Set<string>; taken: Set<string>;
  index: PromptIndex; withdrawn: Set<number>;
  /** for tests: whether this build started from the cut */
  incremental: boolean;
}

/**
 * Items that can start the rebuilt end: made from one entry, without looking at the item before them (a /model or
 * /effort result replaces the command chip in front of it, a "!" command's output fills the command's note) and never
 * changed by a later entry (an assistant item gets the parts of later entries of its message).
 */
const startsAlone = (it: Item) => it.kind === 'user' || it.kind === 'divider' || it.kind === 'summary' || it.kind === 'subagent' || (it.kind === 'note' && (it.style === 'system' || it.style === 'error' || it.style === 'tech'));
const lineOf = (it: Item) => (it.kind === 'user' ? it.line : Number(/\d+$/.exec(it.key)?.[0] ?? NaN));
const keyed = (rows: Row<Item>[], from = 0) => { const m = new Map<string, Row<Item>>(); for (let i = from; i < rows.length; i++) m.set(rows[i].key, rows[i]); return m; };

export function buildConversation(entries: Entry[], showTech: boolean, memo: Map<string, string>, prev: ConvBuild | null): ConvBuild {
  return (prev && extend(prev, entries, showTech, memo)) || full(entries, showTech, memo, prev);
}

function full(entries: Entry[], showTech: boolean, memo: Map<string, string>, prev: ConvBuild | null): ConvBuild {
  const index = new PromptIndex();
  index.sync(entries);
  const withdrawn = index.withdrawn();
  const { items, results } = buildItems(entries, { showTech, withdrawn });
  const rows = reuseRows(stabilizeKeys(foldItems(items), memo), prev ? keyed(prev.rows) : new Map());
  return advance({ entries, showTech, items, results, rows, cutEntry: 0, cutItem: 0, cutRow: 0, msgIds: new Set(), taken: new Set(), index, withdrawn, incremental: false });
}

function extend(prev: ConvBuild, entries: Entry[], showTech: boolean, memo: Map<string, string>): ConvBuild | null {
  const m = prev.entries.length;
  if (prev.showTech !== showTech || entries.length < m || !prev.cutItem) return null;
  for (let i = 0; i < m; i++) if (entries[i] !== prev.entries[i]) return null;
  if (entries.length === m) return prev;
  // a later entry of a message whose item is in front of the cut: that item changes
  for (let i = m; i < entries.length; i++) { const e = entries[i]; if (e.type === 'assistant' && e.messageId && prev.msgIds.has(e.messageId)) return null; }
  const index = prev.index;
  index.sync(entries);
  const withdrawn = index.withdrawn();
  const cutLine = entries[prev.cutEntry].line;
  for (const l of withdrawn) if (l < cutLine && !prev.withdrawn.has(l)) return null;
  for (const l of prev.withdrawn) if (l < cutLine && !withdrawn.has(l)) return null;
  const tail = buildItems(entries.slice(prev.cutEntry), { showTech, withdrawn });
  const items = prev.items.slice(0, prev.cutItem).concat(tail.items);
  const results: Results = new Map(prev.results);
  for (const [id, r] of tail.results) results.set(id, r);
  const rows = prev.rows.slice(0, prev.cutRow).concat(reuseRows(stabilizeKeys(foldItems(tail.items), memo, prev.taken), keyed(prev.rows, prev.cutRow)));
  return advance({ ...prev, entries, items, results, rows, index, withdrawn, incremental: true });
}

/** Moves the cut to the last item that can start the rebuilt end, when nothing behind it belongs to a message in front. */
function advance(b: ConvBuild): ConvBuild {
  let k = b.items.length - 1;
  while (k > b.cutItem && !startsAlone(b.items[k])) k--;
  if (k <= b.cutItem) return b;
  const line = lineOf(b.items[k]);
  let lo = b.cutEntry, hi = b.entries.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (b.entries[mid].line < line) lo = mid + 1; else hi = mid; }
  if (b.entries[lo]?.line !== line) return b;
  let r = b.rows.length - 1;
  while (r > b.cutRow && !(b.rows[r].kind === 'item' && (b.rows[r] as Extract<Row<Item>, { kind: 'item' }>).it === b.items[k])) r--;
  if (r <= b.cutRow) return b;
  const ids = new Set<string>();
  for (let i = b.cutItem; i < k; i++) { const it = b.items[i]; if (it.kind === 'assistant') ids.add(it.messageId); }
  for (let i = lo; i < b.entries.length; i++) { const e = b.entries[i]; if (e.type === 'assistant' && e.messageId && (ids.has(e.messageId) || b.msgIds.has(e.messageId))) return b; }
  // new sets: the build this one extends may be extended again (React may run a memo twice)
  const msgIds = new Set(b.msgIds), taken = new Set(b.taken);
  for (const id of ids) msgIds.add(id);
  for (let i = b.cutRow; i < r; i++) {
    const row = b.rows[i];
    if (row.kind !== 'turn') continue;
    taken.add(row.key);
    for (const s of row.segs) if (s.kind === 'tools') taken.add(s.key);
  }
  return { ...b, cutEntry: lo, cutItem: k, cutRow: r, msgIds, taken };
}
