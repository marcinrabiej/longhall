// Prompt cache state of a session (since 0.7.0): warm, expired 1 h, 5-minute TTL, idle compaction, no data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWeights } from '../src/usage.mjs';
import { cacheState } from '../src/cachestate.mjs';

const w = loadWeights(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'collector'));
const cal = { luPerPercent: 2_000_000 };
const T = Date.parse('2026-11-02T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const asst = (ms: number, u: any, model = 'claude-opus-5-5', side = false) => ({ type: 'assistant', timestamp: iso(ms), isSidechain: side, model, usage: u });
const u1h = (ctx: number, write = 3000) => ({ input_tokens: 2, cache_read_input_tokens: ctx - write - 2, cache_creation_input_tokens: write, cache_creation: { ephemeral_1h_input_tokens: write, ephemeral_5m_input_tokens: 0 } });

test('no data: no API messages (or only synthetic / subagent ones) -> none', () => {
  assert.equal(cacheState([], T, w, cal).status, 'none');
  assert.equal(cacheState([{ type: 'user', timestamp: iso(T) }, asst(T, u1h(1000), '<synthetic>'), asst(T, u1h(1000), 'claude-opus-5-5', true)], T, w, cal).status, 'none');
});

test('warm 1 h cache: 23 min left, context size, no /clear suggestion', () => {
  const s = cacheState([asst(T - 37 * 60e3, u1h(340_000))], T, w, cal);
  assert.equal(s.status, 'warm');
  assert.equal(s.ttl, '1h');
  assert.equal(s.remainingMs, 23 * 60e3);
  assert.equal(s.contextTokens, 340_000);
  assert.equal(s.suggestClear, false);
});

test('expired 1 h cache (2 h 15 min break): full context rewrite in LU and % of the week, /clear suggested', () => {
  const s = cacheState([asst(T - 3 * 3600e3, u1h(100_000)), { type: 'system', subtype: 'turn_duration', timestamp: iso(T - 3 * 3600e3) }, asst(T - 135 * 60e3, u1h(340_000)), { type: 'system', subtype: 'away_summary', timestamp: iso(T - 130 * 60e3) }], T, w, cal);
  assert.equal(s.status, 'expired');
  assert.equal(s.idleMs, 135 * 60e3);
  assert.equal(s.remainingMs, 0);
  assert.equal(s.rewrite!.tokens, 340_000);
  // Opus 5.5: factor 0.6, 1 h cache write weight 1.0
  assert.ok(Math.abs(s.rewrite!.lu - 340_000 * 0.6) < 1e-6);
  assert.ok(Math.abs(s.rewrite!.pct - 340_000 * 0.6 / 2e6) < 1e-12);
  assert.equal(s.suggestClear, true);
  // exactly at the TTL boundary the cache has expired
  assert.equal(cacheState([asst(T - 3600e3, u1h(1000))], T, w, cal).status, 'expired');
});

test('5-minute TTL: message with an ephemeral_5m write; a read-only message inherits the TTL of the last write', () => {
  const u5 = { input_tokens: 1, cache_read_input_tokens: 9000, cache_creation_input_tokens: 999, cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 999 } };
  const s = cacheState([asst(T - 4 * 60e3, u5)], T, w, cal);
  assert.deepEqual([s.status, s.ttl, s.remainingMs], ['warm', '5m', 60e3]);
  const s2 = cacheState([asst(T - 20 * 60e3, u5), asst(T - 6 * 60e3, { input_tokens: 1, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 })], T, w, cal);
  assert.deepEqual([s2.status, s2.ttl, s2.contextTokens], ['expired', '5m', 10_001]);
});

test('compacted while idle after the last message: estimate from the compacted context, /clear only above the threshold', () => {
  const entries = [
    asst(T - 3 * 3600e3, u1h(224_516)),
    { type: 'system', subtype: 'compact_boundary', timestamp: iso(T - 2.1 * 3600e3), compact: { trigger: 'auto', preTokens: 224_516, postTokens: 40_000 } },
    { type: 'user', timestamp: iso(T - 2.1 * 3600e3) },
    { type: 'system', subtype: 'informational', timestamp: iso(T - 2.1 * 3600e3), text: 'Compacted while idle, before the prompt cache expired' },
  ];
  const s = cacheState(entries, T, w, cal);
  assert.equal(s.status, 'expired');
  assert.equal(s.compactedIdle!.postTokens, 40_000);
  assert.equal(s.rewrite!.tokens, 40_000);
  assert.equal(s.contextTokens, 224_516);
  assert.equal(s.suggestClear, false, '40k tokens * 0.6 / 2M = 0.012% < 0.3%');
  // threshold from server.json
  assert.equal(cacheState(entries, T, w, cal, { suggestClearPct: 0.01 }).suggestClear, true);
  // compaction BEFORE the last message does not count as idle
  const before = cacheState([entries[1], asst(T - 2 * 3600e3, u1h(50_000))], T, w, cal);
  assert.equal(before.compactedIdle, null);
  assert.equal(before.rewrite!.tokens, 50_000);
});
