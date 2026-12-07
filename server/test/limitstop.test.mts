// A session stopped on a limit or credits (0.18.34): reset time and whether the stop still holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readingAfterStop, resolveLimitStop, limitsOfAccount, type SessionStop } from '../src/limitstop.mjs';

const NOW = Date.parse('2026-11-21T17:15:00Z');
const stop: SessionStop = { kind: 'credits', message: 'Your AI credits balance is too low to continue.', at: '2026-11-21T17:04:49Z', provider: 'google' };
const L = (models: string[], usedPct: number, fresh: string, resetsAt = '2026-11-21T21:40:00Z', state = 'ok', last: any = null) => ({ provider: 'google', models, usedPct, resetsAt, state, fresh: { at: fresh }, last });
const claude = ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'GPT-OSS 120B'], gemini = ['Gemini 4 Neon', 'Gemini 3.8 Flash'];

test('the full window of the session model gives the reset; the free Gemini group does not matter', () => {
  const r = resolveLimitStop(stop, 'Claude Opus 5.5', [L(gemini, 24, '2026-11-21T17:10:16Z'), L(claude, 100, '2026-11-21T17:10:16Z')], NOW);
  assert.equal(r?.resetsAt, '2026-11-21T21:40:00Z');
});

test('of several full windows the session waits for the latest', () => {
  const r = resolveLimitStop(stop, 'Claude Opus 5.5', [L(claude, 100, '2026-11-21T17:10:16Z'), L(claude, 100, '2026-11-21T17:10:16Z', '2026-11-28T16:40:00Z')], NOW);
  assert.equal(r?.resetsAt, '2026-11-28T16:40:00Z');
});

test('a reading from before the stop decides nothing: the stop stays and a fresh reading is wanted', () => {
  const ls = [L(claude, 73.46, '2026-11-21T16:54:46Z')];
  assert.equal(resolveLimitStop(stop, 'Claude Opus 5.5', ls, NOW)?.resetsAt, null);
  assert.equal(readingAfterStop(stop, 'Claude Opus 5.5', ls), false);
  assert.equal(readingAfterStop(stop, 'Claude Opus 5.5', [L(claude, 100, '2026-11-21T17:10:16Z')]), true);
});

test('a newer reading with room again, or a window that ended after the stop, clears it', () => {
  assert.equal(resolveLimitStop(stop, 'Claude Opus 5.5', [L(claude, 3, '2026-11-21T21:45:00Z', '2026-11-22T02:40:00Z')], Date.parse('2026-11-21T21:46:00Z')), null);
  assert.equal(resolveLimitStop(stop, 'Claude Opus 5.5', [{ ...L(claude, 0, '2026-11-21T17:10:16Z', null as any, 'expired', { resetsAt: '2026-11-21T21:40:00Z' }), usedPct: null }], Date.parse('2026-11-21T21:46:00Z')), null);
});

test('a limit of one model family counts for a session on a full model id', () => {
  const f = { ...stop, kind: 'limit', provider: 'anthropic' };
  const fable = { provider: 'anthropic', models: ['Fable'], usedPct: 100, resetsAt: '2026-11-21T20:00:00Z', state: 'ok', fresh: { at: '2026-11-21T17:10:00Z' } };
  const all = { provider: 'anthropic', models: [], usedPct: 40, resetsAt: '2026-11-21T20:00:00Z', state: 'ok', fresh: { at: '2026-11-21T17:10:00Z' } };
  assert.equal(resolveLimitStop(f, 'claude-fable-5-2', [fable, all], NOW)?.resetsAt, '2026-11-21T20:00:00Z');
});

test('no limits known for the provider: the stop stays, without a reset time', () => {
  assert.deepEqual(resolveLimitStop(stop, 'Claude Opus 5.5', [], NOW), { ...stop, resetsAt: null });
});

test('Claude and Codex limits have no model list: the provider-wide window counts', () => {
  const c = { ...stop, kind: 'limit', provider: 'anthropic', at: '2026-11-18T16:12:34Z' };
  const l = { provider: 'anthropic', models: [], usedPct: 100, resetsAt: '2026-11-21T20:00:00Z', state: 'ok', fresh: { at: '2026-11-18T16:18:00Z' } };
  assert.equal(resolveLimitStop(c, 'claude-opus-5-5', [l], Date.parse('2026-11-19T00:00:00Z'))?.resetsAt, '2026-11-21T20:00:00Z');
});

test('limitsOfAccount (0.24.3): a fresh free reading of a profile account does not free the owner\'s stopped session', () => {
  const wk = { kind: 'limit', message: 'weekly limit', at: '2026-11-21T17:04:49Z', provider: 'anthropic' } as SessionStop;
  const own = { provider: 'anthropic', account: null, models: [], usedPct: 100, resetsAt: '2026-11-23T20:00:00Z', state: 'ok', fresh: { at: '2026-11-21T17:00:00Z' }, last: null };
  const prof = { provider: 'anthropic', account: 'profile:second', models: [], usedPct: 0, resetsAt: '2026-11-27T01:00:00Z', state: 'ok', fresh: { at: '2026-11-21T17:10:00Z' }, last: null };
  // mixed (before 0.24.3) the profile's 0% would count; per account the owner's stop holds and the profile's is free
  assert.equal(resolveLimitStop(wk, null, limitsOfAccount([own, prof], null), NOW)?.resetsAt, '2026-11-23T20:00:00Z');
  assert.equal(resolveLimitStop(wk, null, limitsOfAccount([own, prof], 'default'), NOW)?.resetsAt, '2026-11-23T20:00:00Z');
  assert.equal(resolveLimitStop(wk, null, limitsOfAccount([own, prof], 'second'), NOW), null);
  assert.equal(readingAfterStop(wk, null, limitsOfAccount([own, prof], null)), false);
});
