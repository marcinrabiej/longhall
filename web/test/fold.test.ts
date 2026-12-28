// Folding tool calls into groups (0.7.0). Run: npm test (node --test, Node 23.6+ strips the types).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldItems, foldParts, groupSummary, groupStatus, plural, errorsLabel, runningCall, fmtElapsed } from '../src/fold.ts';

let line = 0;
const text = (t: string) => ({ b: { kind: 'text', text: t }, line: ++line });
const think = (t = 'hmm') => ({ b: { kind: 'thinking', text: t }, line: ++line });
const tool = (name: string, id = `t${line + 1}`) => ({ b: { kind: 'tool_use', id, name, input: {} }, line: ++line });
const asst = (key: string, ...parts: any[]) => ({ kind: 'assistant', key, messageId: key, model: 'claude-opus-5-5', time: `2026-11-02T10:00:${key.padStart(2, '0')}Z`, parts });
const user = (key: string) => ({ kind: 'user', key });

test('a run of tool calls across several messages (with thinking in between) = one group; text breaks the group', () => {
  const items = [
    user('u1'),
    asst('1', text('Let me check.'), tool('Bash')),
    asst('2', think(), tool('Bash')),
    asst('3', tool('Read')),
    asst('4', think('before text'), text('Done.')),
    asst('5', tool('Bash')),
    user('u2'),
    asst('6', tool('Edit')),
  ];
  const rows = foldItems(items as any);
  assert.deepEqual(rows.map(r => r.kind), ['item', 'turn', 'item', 'turn']);
  const turn = rows[1] as any;
  assert.deepEqual(turn.messageIds, ['1', '2', '3', '4', '5']);
  assert.equal(turn.time, items[5].time, 'turn meta from the last message');
  assert.deepEqual(turn.segs.map((s: any) => s.kind === 'tools' ? `tools:${s.calls.length}:${s.entries.length}` : s.part.b.kind), ['text', 'tools:3:4', 'thinking', 'text', 'tools:1:1']);
  // thinking after the last tool (before text) stays outside the group
  assert.equal(turn.segs[2].part.b.text, 'before text');
  // a single call after a user message
  assert.equal((rows[3] as any).segs[0].calls.length, 1);
});

test('group key stays stable while more calls arrive live (expanded state is kept)', () => {
  const a = [asst('1', tool('Bash', 'x1'))];
  const k1 = (foldItems(a as any)[0] as any).segs[0].key;
  const k2 = (foldItems([...a, asst('2', tool('Read', 'x2'))] as any)[0] as any).segs[0].key;
  assert.equal(k1, 'g:x1');
  assert.equal(k2, 'g:x1');
  assert.equal((foldItems([...a, asst('2', tool('Read', 'x2'))] as any)[0] as any).segs[0].calls.length, 2);
});

test('thinking alone does not form a group; thinking before the first tool joins the group', () => {
  const s = foldParts([think('a'), text('b'), think('c'), tool('Grep'), tool('Glob')] as any);
  assert.deepEqual(s.map((x: any) => x.kind === 'tools' ? `tools:${x.entries.map((e: any) => e.b.kind).join('+')}` : x.part.b.kind), ['thinking', 'text', 'tools:thinking+tool_use+tool_use']);
});

test('group summary in English, error and pending counts', () => {
  const calls = ['Bash', 'Read', 'Bash', 'Bash', 'Read', 'Bash', 'Bash'].map((n, i) => ({ b: { name: n, id: `c${i}` } }));
  assert.equal(groupSummary(calls), '7 tool calls: Bash ×5, Read ×2');
  assert.equal(groupSummary(calls.slice(0, 2)), '2 tool calls: Bash, Read');
  assert.equal(groupSummary([{ b: { name: 'mcp__tracker__search' } }]), '1 tool call: tracker · search');
  assert.equal(groupSummary(Array.from({ length: 12 }, () => ({ b: { name: 'Read' } }))), '12 tool calls: Read ×12');
  const results = new Map<string, any>([['c0', { b: { isError: true } }], ['c1', { b: { isError: false } }]]);
  assert.deepEqual(groupStatus(calls.slice(0, 3), results), { errors: 1, pending: 1 });
  assert.equal(errorsLabel(1), '1 error');
  assert.equal(errorsLabel(3), '3 errors');
  assert.equal(plural(1, 'run'), '1 run');
  assert.equal(plural(0, 'run'), '0 runs');
  assert.equal(plural(2, 'entry', 'entries'), '2 entries');
});

test('stabilizeKeys: prepending older calls keeps the turn and group keys; appends too', async () => {
  const { stabilizeKeys } = await import('../src/fold.ts');
  const call = (id: string, line: number) => ({ b: { kind: 'tool_use', id, name: 'Bash', input: {} }, line });
  const row = (key: string, ids: string[], calls: any[]) => ({ kind: 'turn', key, messageIds: ids, model: null, time: null, segs: [{ kind: 'tools', key: `g:${calls[0].b.id}`, calls, entries: calls }] }) as any;
  const memo = new Map<string, string>();
  const a = stabilizeKeys([row('am3', ['m3', 'm4'], [call('c3', 3), call('c4', 4)])], memo);
  // older entries loaded: the run now starts at m1 / c1
  const b = stabilizeKeys([row('am1', ['m1', 'm2', 'm3', 'm4'], [call('c1', 1), call('c2', 2), call('c3', 3), call('c4', 4)])], memo);
  assert.equal(b[0].key, a[0].key);
  assert.equal((b[0] as any).segs[0].key, (a[0] as any).segs[0].key);
  // a live call appended
  const c = stabilizeKeys([row('am1', ['m1', 'm2', 'm3', 'm4', 'm5'], [call('c1', 1), call('c2', 2), call('c3', 3), call('c4', 4), call('c5', 5)])], memo);
  assert.equal((c[0] as any).segs[0].key, (a[0] as any).segs[0].key);
  // two rows never share a key
  const d = stabilizeKeys([row('am1', ['m1'], [call('c1', 1)]), row('am3', ['m3'], [call('c3', 3)])], memo);
  assert.notEqual(d[0].key, d[1].key);
});

test('0.16.21: a question and a thinking update stand on their own, as in the terminal', () => {
  const parts: Part[] = [
    { b: { kind: 'tool_use', id: 'a', name: 'Bash', input: {} }, line: 1 },
    { b: { kind: 'thinking', text: 'Polecam PRO Vertical z Windą.', shown: true }, line: 2 },
    { b: { kind: 'thinking', text: '' }, line: 3 },
    { b: { kind: 'tool_use', id: 'b', name: 'AskUserQuestion', input: { questions: [] } }, line: 3 },
  ];
  const segs = foldParts(parts);
  assert.deepEqual(segs.map(s => s.kind === 'tools' ? `tools:${s.calls.length}` : (s.part.b as any).name || s.part.b.kind), ['tools:1', 'thinking', 'thinking', 'AskUserQuestion']);
});

test('0.18.24: SendUserFile stands on its own (caption and images), not in the tool group', () => {
  const parts: any[] = [
    { b: { kind: 'tool_use', id: 'a', name: 'Bash', input: {} }, line: 1 },
    { b: { kind: 'tool_use', id: 'b', name: 'ToolSearch', input: {} }, line: 2 },
    { b: { kind: 'tool_use', id: 'c', name: 'SendUserFile', input: { files: ['/x/a.jpg'], caption: 'Look' } }, line: 3 },
    { b: { kind: 'tool_use', id: 'd', name: 'Bash', input: {} }, line: 4 },
  ];
  const segs = foldParts(parts);
  assert.deepEqual(segs.map(s => s.kind === 'tools' ? `tools:${s.calls.length}` : (s.part.b as any).name), ['tools:2', 'SendUserFile', 'tools:1']);
});

test('0.29.6: the call still running in a group and its running time', () => {
  const calls = [{ b: { id: 'a' } }, { b: { id: 'b' } }, { b: { id: 'c' } }];
  assert.equal(runningCall(calls, new Map([['a', 1], ['b', 1]]))?.b.id, 'c');
  assert.equal(runningCall(calls, new Map([['a', 1], ['c', 1]]))?.b.id, 'b');
  assert.equal(runningCall(calls, new Map([['a', 1], ['b', 1], ['c', 1]])), null);
  assert.equal(fmtElapsed(8400), '8 s');
  assert.equal(fmtElapsed(125_000), '2:05');
  assert.equal(fmtElapsed(3_725_000), '1:02:05');
  assert.equal(fmtElapsed(-50), '0 s');
});
