// 0.26.23: the conversation rebuilt from its last cut when entries are appended must equal a build of everything.
// Run: npm test (node --test, Node 23.6+ strips the types).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConversation } from '../src/convBuild.ts';
import { same } from '../src/fold.ts';
import { buildItems, withdrawnPrompts } from '../src/items.ts';

/** Random transcripts with what crosses entries: messages continued across prompts, interrupted prompts (siblings and
 *  chains), commands and their output, settings replacing the command chip, notes, compactions, queued messages. */
function transcript(n: number, seed: number): any[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: any[] = [];
  let msg = `m${seed}-0`, tool = 0;
  const open: string[] = [];
  for (let i = 0; i < n; i++) {
    const line = i + 1;
    const parent = !out.length ? null : rnd() < 0.85 ? out[out.length - 1].uuid : out[Math.floor(rnd() * out.length)].uuid;
    const base = { uuid: `e${seed}-${line}`, parentUuid: parent, rawType: null, timestamp: new Date(Date.UTC(2026, 11, 7, 9, 0, line)).toISOString(), isSidechain: rnd() < 0.02, line };
    const k = rnd();
    const user = (text: string) => out.push({ ...base, type: 'user', blocks: [{ kind: 'text', text }] });
    if (k < 0.14) user(`prompt ${line}`);
    else if (k < 0.2 && open.length) out.push({ ...base, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: open.splice(Math.floor(rnd() * open.length), 1)[0], content: `ok ${line}`, isError: rnd() < 0.2 }] });
    else if (k < 0.22) user('<command-name>/model</command-name><command-args>opus</command-args>');
    else if (k < 0.24) user('<local-command-stdout>Set model to opus</local-command-stdout>');
    else if (k < 0.26) user(`<bash-input>ls ${line}</bash-input>`);
    else if (k < 0.28) user(`<bash-stdout>out ${line}</bash-stdout><bash-stderr></bash-stderr>`);
    else if (k < 0.29) user('[Request interrupted by user]');
    else if (k < 0.3) user(`<task-notification><summary>task ${line} done</summary></task-notification>`);
    else if (k < 0.31) out.push({ ...base, type: 'system', subtype: 'compact_boundary', text: '', blocks: [] });
    else if (k < 0.33) out.push({ ...base, type: 'system', subtype: 'informational', text: `note ${line}`, blocks: [] });
    else if (k < 0.34) out.push({ ...base, type: 'attachment', subtype: 'queued_command', text: `queued ${line}`, blocks: [] });
    else if (k < 0.35) out.push({ ...base, type: 'user', isMeta: true, blocks: [{ kind: 'text', text: 'meta' }] });
    else if (k < 0.36) out.push({ ...base, type: 'assistant', model: '<synthetic>', blocks: [{ kind: 'text', text: `API error ${line}` }] });
    else {
      // a new message most of the time; sometimes one continued after a prompt (Claude Code writes one entry per block)
      const r0 = rnd();
      if (r0 < 0.5) msg = `m${seed}-${line}`;
      else if (r0 < 0.53) msg = `m${seed}-${Math.max(1, line - 1 - Math.floor(rnd() * 30))}`;
      const r = rnd();
      const b = r < 0.4 ? { kind: 'tool_use', id: `t${seed}-${++tool}`, name: rnd() < 0.5 ? 'Bash' : 'Read', input: { n: line } }
        : r < 0.5 ? { kind: 'thinking', text: `thinking ${line}` }
        : r < 0.53 ? { kind: 'tool_use', id: `t${seed}-${++tool}`, name: 'AskUserQuestion', input: { questions: [] } }
        : { kind: 'text', text: `answer ${line}` };
      if (b.kind === 'tool_use') open.push((b as any).id);
      out.push({ ...base, type: 'assistant', messageId: rnd() < 0.03 ? undefined : msg, model: 'claude-opus-5-5', blocks: [b] });
    }
  }
  return out;
}

const sameResults = (a: Map<string, any>, b: Map<string, any>) => a.size === b.size && [...a].every(([k, v]) => same(v, b.get(k)));

test('incremental build equals a full build for random appended sequences', () => {
  let incremental = 0, total = 0;
  for (let seed = 1; seed <= 12; seed++) {
    for (const showTech of [false, true]) {
      const all = transcript(260, seed);
      const memoA = new Map<string, string>(), memoB = new Map<string, string>();
      let a: any = null;
      for (let n = 1; n <= all.length;) {
        const entries = all.slice(0, n);
        a = buildConversation(entries, showTech, memoA, a);
        const b = buildConversation(entries, showTech, memoB, null);
        assert.ok(same(a.items, b.items), `seed ${seed} n ${n}: items`);
        assert.ok(same(a.rows, b.rows), `seed ${seed} n ${n}: rows`);
        assert.ok(sameResults(a.results, b.results), `seed ${seed} n ${n}: results`);
        if (a.incremental) incremental++;
        total++;
        n += 1 + (seed % 3 === 0 ? Math.floor(n % 4) : 0); // one entry at a time, or a few (a catch-up)
      }
    }
  }
  assert.ok(incremental > total / 2, `most builds start from the cut (${incremental} of ${total})`);
});

test('incremental build: unchanged rows are the same objects, a prepend or a replaced entry builds everything', () => {
  const all = transcript(400, 99);
  const memo = new Map<string, string>();
  let b = buildConversation(all.slice(100, 380), false, memo, null);
  const before = b.rows;
  b = buildConversation(all.slice(100, 381), false, memo, b);
  const old = new Map(before.map(r => [r.key, r]));
  const kept = b.rows.filter(r => old.get(r.key) === r).length;
  assert.ok(kept >= before.length - 2, `${kept} of ${before.length} rows kept`);
  // older entries in front
  const p = buildConversation(all.slice(50, 381), false, memo, b);
  assert.equal(p.incremental, false);
  assert.ok(same(p.items, buildItems(all.slice(50, 381)).items));
  // an entry replaced by an equal copy of different content
  const swapped = p.entries.slice(); swapped[10] = { ...swapped[10], blocks: [{ kind: 'text', text: 'changed' }] };
  const q = buildConversation(swapped, false, memo, p);
  assert.equal(q.incremental, false);
});

test('withdrawnPrompts through the index equals the rules on the whole transcript', () => {
  // two prompts with the same parent, the first without an answer hanging off it: withdrawn
  const e = (line: number, uuid: string, parentUuid: string | null, type = 'user', text = `p${line}`) => ({ uuid, parentUuid, line, type, isSidechain: false, timestamp: null, rawType: null, blocks: [{ kind: 'text', text }] });
  const t = [e(1, 'a', null, 'assistant'), e(2, 'b', 'a'), e(3, 'c', 'a'), e(4, 'd', 'c', 'assistant')];
  assert.deepEqual([...withdrawnPrompts(t as any)], [2]);
});
