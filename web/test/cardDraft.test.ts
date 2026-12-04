import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDraft, saveDraft, clearDraft, pruneDrafts, draftEmpty, DRAFT_KEEP_MS } from '../src/cardDraft.ts';

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; }, m };
}

test('a typed "Other answer" and a reason survive (per machine and request)', () => {
  const s = mem();
  saveDraft('mac', 'r1', { answers: [[]], other: ['Może my przeczytajmy co on chciał'], msg: '', denyOpen: false }, s, 1000);
  saveDraft('mac', 'r2', { answers: [['Tak']], other: [], msg: 'Najpierw wyjaśnij', denyOpen: true }, s, 1000);
  assert.deepEqual(loadDraft('mac', 'r1', s, 2000), { answers: [[]], other: ['Może my przeczytajmy co on chciał'], msg: '', denyOpen: false, at: 1000 });
  assert.equal(loadDraft('mac', 'r2', s, 2000)?.msg, 'Najpierw wyjaśnij');
  assert.equal(loadDraft('remote', 'r1', s, 2000), null);
});

test('nothing picked or typed: no draft kept; clear after the hub confirmed', () => {
  const s = mem();
  saveDraft('mac', 'r1', { answers: [['A']], other: [], msg: '', denyOpen: false }, s);
  saveDraft('mac', 'r1', { answers: [[]], other: ['  '], msg: '', denyOpen: true }, s);
  assert.equal(s.m.size, 0);
  saveDraft('mac', 'r1', { answers: [['A']], other: [], msg: '', denyOpen: false }, s);
  clearDraft('mac', 'r1', s);
  assert.equal(s.m.size, 0);
  assert.equal(draftEmpty({ answers: [], other: [''], msg: ' ' }), true);
});

test('older than 48 h: dropped on load and by prune; garbage ignored', () => {
  const s = mem();
  saveDraft('mac', 'old', { answers: [], other: ['x'], msg: '', denyOpen: false }, s, 0);
  saveDraft('mac', 'new', { answers: [], other: ['y'], msg: '', denyOpen: false }, s, DRAFT_KEEP_MS);
  s.setItem('longhall-card-draft:mac/bad', '{');
  s.setItem('other-key', 'kept');
  pruneDrafts(s, DRAFT_KEEP_MS + 10);
  assert.deepEqual([...s.m.keys()].sort(), ['longhall-card-draft:mac/new', 'other-key']);
  assert.equal(loadDraft('mac', 'old', s, DRAFT_KEEP_MS + 10), null);
});
