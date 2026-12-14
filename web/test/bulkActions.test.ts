// 0.27.1: Deploy all, Approve all (proposals and routines). Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acceptFailure, approveAllSummary, awaitingFirst, deployAllPlan, deployAllText, routineApprovalLine, approvePlan, leftLine, newerOf } from '../src/bulkActions.ts';
import type { Pending } from '../src/libedit.ts';

const P = (o: Partial<Pending> = {}): Pending => ({ at: '', count: 0, hash: 'h', items: [], keys: [], nodes: [], branches: [], notes: [], source: 'bindings', blocked: null, ...o });
const item = (node: string, item: string, action = 'create') => ({ key: `${node}|${item}`, node, item, kind: null, tool: 'codex', action, path: `~/${item}`, libraryKey: null } as any);

test('deploy line: count and machines; nothing waits = null', () => {
  assert.equal(deployAllText(null), null);
  assert.equal(deployAllText(P()), null);
  const p = P({ count: 3, items: [item('mac', 'codex-agent:a'), item('mac', 'skill:b'), item('claude-remote', 'skill:b')] });
  assert.equal(deployAllText(p), '3 changes waiting for deploy on mac, claude-remote');
  assert.equal(deployAllText(P({ count: 1, items: [item('mac', 'skill:b')] })), '1 change waiting for deploy on mac');
});

test('deploy plan: per machine, long lists cut, skipped machines and the block', () => {
  const items = Array.from({ length: 11 }, (_, i) => item('mac', `skill:s${i}`));
  const p = P({ count: 11, items, nodes: [{ node: 'mac', state: 'ok', count: 11, reason: null, notes: [] }, { node: 'pc', state: 'offline', count: 0, reason: 'pc is offline', notes: [] }] as any });
  const d = deployAllPlan(p, 8);
  assert.equal(d.canDeploy, true);
  assert.equal(d.machines.length, 1);
  assert.equal(d.machines[0].lines.length, 8);
  assert.equal(d.machines[0].more, 3);
  assert.match(d.skipped[0], /^pc: /);
  assert.equal(deployAllPlan(P({ count: 1, items: [item('mac', 'skill:x')], blocked: 'bindings.json is invalid' })).canDeploy, false);
});

test('accept failures: conflict, unreachable armory, anything else', () => {
  assert.equal(acceptFailure({ code: 'CONFLICT', status: 409 }), 'conflict');
  assert.equal(acceptFailure({ status: 503, message: 'x' }), 'unavailable');
  assert.equal(acceptFailure({ message: 'the armory is not reachable now' }), 'unavailable');
  assert.equal(acceptFailure({ status: 400, message: 'invalid file' }), 'error');
});

test('approve all summary: all ok, some left, none ok, nothing to do', () => {
  assert.deepEqual(approveAllSummary([{ id: 1, title: 'a', ok: true }, { id: 2, title: 'b', ok: true }]), { text: '2 proposals approved', tone: 'ok', left: [] });
  const mixed = approveAllSummary([{ id: 1, title: 'a', ok: true }, { id: 2, title: 'b', ok: false, reason: 'conflict' }]);
  assert.equal(mixed.text, '1 proposal approved, 1 left for you');
  assert.equal(mixed.tone, 'info');
  assert.match(mixed.left[0], /^#2 b: changed in the armory since it was proposed/);
  const bad = approveAllSummary([{ id: 3, title: 'r', ok: false, reason: 'error', message: 'stale' }], 'routine');
  assert.equal(bad.text, '0 routines approved, 1 left for you');
  assert.equal(bad.tone, 'error');
  assert.equal(bad.left[0], '#3 r: failed (stale)');
  assert.equal(approveAllSummary([]).tone, 'info');
});

test('routines: awaiting approval first, order kept; the dialog line', () => {
  const a = { name: 'a', approval: null }, b = { name: 'b', approval: { pending: true, changedAt: 't', changedBy: 'jarl', fields: ['steps'] } }, c = { name: 'c' };
  const s = awaitingFirst([a, b, c] as any[]);
  assert.deepEqual(s.awaiting.map(x => x.name), ['b']);
  assert.deepEqual(s.rest.map(x => x.name), ['a', 'c']);
  assert.equal(routineApprovalLine({ ...b, session: { machine: 'mac' } } as any), 'b on mac: steps (changed by jarl)');
  assert.equal(routineApprovalLine({ name: 'x', approval: null, session: null } as any), 'x');
});

test('0.27.2 approve plan: of proposals of one file only the newest is accepted, older ones replaced, partial overlap left', () => {
  const P = (id: number, paths: string[], armory = 'acme') => ({ id, title: `p${id}`, status: 'open', armory, files: paths.map(path => ({ path, action: 'change' })) });
  // the case of 8.12.2026: #63 replaces #62 (same procedura.md), #61 and #60 other files
  const plan = approvePlan([P(63, ['skills/rp/procedura.md']), P(62, ['skills/rp/procedura.md']), P(61, ['routines/a.md'], 'marcin'), P(60, ['routines/b.md', 'skills/c.md'], 'marcin')]);
  assert.deepEqual(plan.accept.map(p => p.id), [60, 61, 63]);
  assert.deepEqual(plan.replaced.map(r => [r.row.id, r.by.id]), [[62, 63]]);
  assert.deepEqual(plan.overlap, []);
  // three versions of one file: both older ones replaced by the newest
  assert.deepEqual(approvePlan([P(1, ['a']), P(2, ['a']), P(3, ['a'])]).replaced.map(r => [r.row.id, r.by.id]), [[1, 3], [2, 3]]);
  // a newer proposal covers only part of an older one: the older one is left for the user
  const part = approvePlan([P(1, ['a', 'b']), P(2, ['a'])]);
  assert.deepEqual(part.accept.map(p => p.id), [2]);
  assert.deepEqual(part.overlap.map(o => [o.row.id, o.with.id]), [[1, 2]]);
  // the same path in two armories is two different files
  assert.deepEqual(approvePlan([P(1, ['a'], 'x'), P(2, ['a'], 'y')]).accept.map(p => p.id), [1, 2]);
  assert.deepEqual(newerOf(P(62, ['skills/rp/procedura.md']), [P(63, ['skills/rp/procedura.md']), P(62, ['skills/rp/procedura.md'])]).map(p => p.id), [63]);
});

test('0.27.2 left lines: a conflict names the proposal it would undo; replaced ones are counted, not left', () => {
  const undo = leftLine({ id: 62, title: 'old', ok: false, reason: 'conflict', changedBy: [{ path: 'p.md', id: 63, title: 'new' }] });
  assert.match(undo, /^#62 old: #63 already changed the same file after it was made - accepting #62 would undo #63/);
  assert.match(leftLine({ id: 5, title: 'x', ok: false, reason: 'overlap', with: 7 }), /newer proposal #7 changes part of the same files/);
  const s = approveAllSummary([{ id: 63, title: 'a', ok: true }, { id: 62, title: 'b', ok: true, replacedBy: 63 }, { id: 1, title: 'c', ok: false, reason: 'overlap', with: 2 }]);
  assert.equal(s.text, '1 proposal approved, 1 closed as replaced by a newer one, 1 left for you');
  assert.equal(s.left.length, 1);
});
