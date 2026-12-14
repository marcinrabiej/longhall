// 0.26.23: a long conversation renders a window of its newest rows, keeps row objects that did not change, and the
// tab cache keeps only the newest entries. Run: npm test (node --test, Node 23.6+ strips the types).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowStart, revealEarlier, newWindow } from '../src/convWindow.ts';
import { same, reuseRows, foldItems, stabilizeKeys } from '../src/fold.ts';
import { buildItems } from '../src/items.ts';
import { getConv, putConv, KEEP_ENTRIES } from '../src/convCache.ts';

const rowsOf = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ key: `r${from + i}` }));

test('window: the newest rows of a long conversation, appends keep the first row while reading', () => {
  const st = newWindow();
  assert.equal(windowStart([], st, true), 0, 'nothing loaded yet');
  let rows = rowsOf(1000);
  assert.equal(windowStart(rows, st, true, 300, 100), 700);
  // scrolled up: new rows at the end, the first mounted row stays (no content removed above the reader)
  rows = rowsOf(1200);
  assert.equal(windowStart(rows, st, false, 300, 100), 700);
  // following at the bottom: shrinks back to the window size
  assert.equal(windowStart(rows, st, true, 300, 100), 900);
  // within the slack it does not shrink on every row
  rows = rowsOf(1250);
  assert.equal(windowStart(rows, st, true, 300, 100), 900);
});

test('window: revealing earlier rows, older pages prepended while the window starts at the first row', () => {
  const st = newWindow();
  let rows = rowsOf(500, 100);
  assert.equal(windowStart(rows, st, true, 300, 100), 200);
  assert.equal(revealEarlier(rows, st, 150), 50);
  assert.equal(windowStart(rows, st, false, 300, 100), 50);
  assert.equal(revealEarlier(rows, st, 150), 0);
  assert.equal(windowStart(rows, st, false, 300, 100), 0);
  // an older page came in: the window starts at the first loaded row again, so the fetched rows are shown
  rows = [...rowsOf(40, 60), ...rows];
  assert.equal(windowStart(rows, st, false, 300, 100), 0);
  // rows before the window that are not at the top: a prepend keeps the window on its first row
  const st2 = newWindow();
  let r2 = rowsOf(600, 100);
  windowStart(r2, st2, true, 300, 100);
  r2 = [...rowsOf(50, 50), ...r2];
  assert.equal(r2[windowStart(r2, st2, false, 300, 100)].key, 'r400');
});

test('window: a vanished first row keeps the count of shown rows; a restored count is used once', () => {
  const st = newWindow(120);
  const rows = rowsOf(1000);
  assert.equal(windowStart(rows, st, false, 300, 100), 880, 'restored from the tab cache');
  const renamed = rows.map((r, i) => (i === 880 ? { key: 'other' } : r));
  assert.equal(windowStart(renamed, st, false, 300, 100), 880);
});

// ---------- stable row objects ----------

let uid = 0;
const ts = (i: number) => new Date(Date.UTC(2026, 11, 7, 10, 0, i)).toISOString();
function randomEntries(n: number, seed: number, from = 1): any[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: any[] = [];
  let msg = `m${seed}-0`, lastTool: string | null = null;
  for (let i = 0; i < n; i++) {
    const line = from + i, base = { uuid: `e${line}`, parentUuid: line > 1 ? `e${line - 1}` : null, rawType: null, timestamp: ts(line), isSidechain: false, line };
    const k = rnd();
    if (k < 0.15) out.push({ ...base, type: 'user', blocks: [{ kind: 'text', text: `prompt ${line}` }] });
    else if (k < 0.3 && lastTool) { out.push({ ...base, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: lastTool, content: `ok ${line}`, isError: rnd() < 0.2 }] }); lastTool = null; }
    else if (k < 0.35) out.push({ ...base, type: 'system', subtype: 'informational', text: `note ${line}`, blocks: [] });
    else {
      if (rnd() < 0.4) msg = `m${seed}-${line}`;
      const r = rnd();
      const b = r < 0.4 ? { kind: 'tool_use', id: (lastTool = `t${++uid}`), name: rnd() < 0.5 ? 'Bash' : 'Read', input: { n: line } }
        : r < 0.55 ? { kind: 'thinking', text: `thinking ${line}` }
        : { kind: 'text', text: `answer ${line}` };
      out.push({ ...base, type: 'assistant', messageId: msg, model: 'claude-opus-5-5', blocks: [b] });
    }
  }
  return out;
}
const build = (entries: any[], memo: Map<string, string>) => stabilizeKeys(foldItems(buildItems(entries).items), memo);

test('reuseRows: unchanged rows keep their object across rebuilds, only the rows an entry changed are new', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const all = randomEntries(300, seed);
    const memo = new Map<string, string>();
    const byKey = (rows: any[]) => new Map(rows.map(r => [r.key, r]));
    let before = build(all.slice(0, 150), memo);
    for (let n = 151; n <= 300; n++) {
      const fresh = build(all.slice(0, n), memo);
      const after = reuseRows(fresh, byKey(before));
      assert.ok(same(after, fresh), 'reused rows are deep-equal to a fresh build');
      // a row whose content did not change is the same object as before; one that changed is a new one (an entry
      // changes the row it joins: the last one, or an earlier turn of the same message id, and adds at most one)
      const old = new Map(before.map(r => [r.key, r]));
      let changed = 0;
      for (const r of after) {
        const o = old.get(r.key);
        if (o && same(o, r)) assert.equal(r, o, `seed ${seed} entry ${n}: row ${r.key} kept`);
        else { assert.notEqual(r, o); changed++; }
      }
      assert.ok(changed <= 2, `seed ${seed} entry ${n}: ${changed} rows changed`);
      before = after;
    }
  }
});

test('reuseRows: a changed row is new, its unchanged tool groups keep their objects', () => {
  const call = (id: string, line: number) => ({ b: { kind: 'tool_use', id, name: 'Bash', input: {} }, line });
  const c1 = call('c1', 1), c2 = call('c2', 2), t = { b: { kind: 'text', text: 'done' }, line: 3 };
  const a = reuseRows([{ kind: 'turn', key: 'am1', messageIds: ['m1'], model: null, time: null, segs: [{ kind: 'tools', key: 'g:c1', calls: [c1, c2], entries: [c1, c2] }] }] as any, new Map());
  const b = reuseRows([{ kind: 'turn', key: 'am1', messageIds: ['m1', 'm2'], model: null, time: null, segs: [{ kind: 'tools', key: 'g:c1', calls: [c1, c2], entries: [c1, c2] }, { kind: 'part', key: 'p3:2', part: t }] }] as any, new Map(a.map(r => [r.key, r])));
  assert.notEqual(b[0], a[0]);
  assert.equal((b[0] as any).segs[0], (a[0] as any).segs[0]);
  assert.equal(same({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] }), true);
  assert.equal(same({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] }), false);
  assert.equal(same({ a: 1 }, { a: 1, b: undefined }), false);
});

// ---------- tab cache ----------

test('convCache: a conversation left at the bottom keeps its newest entries, the paging cursor matches the kept set', () => {
  const entries = new Map(randomEntries(2000, 7).map(e => [e.line, e]));
  putConv('m/s-trim', { entries, first: 1, hasMore: false, scrollTop: 0, atBottom: true, shown: 300 });
  const c = getConv<any>('m/s-trim')!;
  assert.equal(c.entries.size, KEEP_ENTRIES);
  const lines = [...c.entries.keys()].sort((a, b) => a - b);
  assert.equal(c.first, lines[0]);
  assert.equal(lines[lines.length - 1], 2000, 'the newest entries stay');
  assert.equal(c.hasMore, true, 'older entries can be loaded again');
  assert.equal(c.shown, null, 'the window starts again from its default size');
  assert.equal(entries.size, 2000, 'the live store is not changed');
  // scrolled up: kept whole, it comes back where it was
  putConv('m/s-up', { entries, first: 1, hasMore: false, scrollTop: 500, atBottom: false, shown: 450 });
  const u = getConv<any>('m/s-up')!;
  assert.equal(u.entries.size, 2000);
  assert.equal(u.first, 1);
  assert.equal(u.hasMore, false);
  assert.equal(u.shown, 450);
  // short conversations are stored as they are
  const short = new Map(randomEntries(100, 8).map(e => [e.line, e]));
  putConv('m/s-short', { entries: short, first: 1, hasMore: false, scrollTop: 0, atBottom: true, shown: 50 });
  assert.equal(getConv<any>('m/s-short')!.entries, short);
});
