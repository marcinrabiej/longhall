// Prompt cache state of a session (since 0.7.0), from the transcript: time of the last main-thread API message, cache
// write TTL of that message (ephemeral_1h / ephemeral_5m; main sessions usually 1 h), context size (input + cache read +
// cache write) and idle compaction (compact_boundary after the last message: context after compaction).
// After expiry the next message rewrites the whole context: estimate in tokens, LU and % of the week (calibration as
// on the usage page). Pure function (tests: test/cache.test.mts).
import { type Weights, modelFactor } from '../../collector/src/lib/weights.mjs';

export interface CacheEntry {
  type: string; subtype?: string | null; timestamp: string | null; isSidechain?: boolean; model?: string | null; usage?: any; text?: string | null;
  compact?: { trigger: string | null; preTokens: number | null; postTokens: number | null } | null;
}

export interface CacheState {
  status: 'none' | 'warm' | 'expired';
  lastAt: string | null; ttl: '1h' | '5m' | null; ttlMs: number | null; expiresAt: string | null;
  idleMs: number | null; remainingMs: number | null;
  model: string | null; contextTokens: number | null;
  /** compaction after the last message (while idle): the next message writes only the compacted context */
  compactedIdle: { at: string; preTokens: number | null; postTokens: number | null } | null;
  /** estimated write on the next message after expiry */
  rewrite: { tokens: number; lu: number; pct: number } | null;
  /** whether to suggest /clear: expired cache and a significant rewrite (after compaction only above the threshold) */
  suggestClear: boolean;
  thresholdPct: number;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const H = 3600e3;

export function cacheState(entries: CacheEntry[], nowMs: number, w: Weights, cal: { luPerPercent: number }, opts: { suggestClearPct?: number } = {}): CacheState {
  const thresholdPct = opts.suggestClearPct ?? 0.3;
  const none: CacheState = { status: 'none', lastAt: null, ttl: null, ttlMs: null, expiresAt: null, idleMs: null, remainingMs: null, model: null, contextTokens: null, compactedIdle: null, rewrite: null, suggestClear: false, thresholdPct };
  const isApi = (e: CacheEntry) => e.type === 'assistant' && !e.isSidechain && e.model !== '<synthetic>' && e.usage && typeof e.timestamp === 'string';
  let li = -1;
  for (let i = entries.length - 1; i >= 0; i--) if (isApi(entries[i])) { li = i; break; }
  if (li < 0) return none;
  const last = entries[li];
  const u = last.usage || {};
  const lastMs = Date.parse(last.timestamp!);
  if (!Number.isFinite(lastMs)) return none;
  // TTL: from this message's cache write; when it wrote nothing (read only) - from the last earlier one with a write; default 1 h
  let ttl: '1h' | '5m' = '1h';
  for (let i = li; i >= 0; i--) {
    const e = entries[i];
    if (!isApi(e)) continue;
    const cc = e.usage?.cache_creation || {};
    if (num(cc.ephemeral_1h_input_tokens) > 0) { ttl = '1h'; break; }
    if (num(cc.ephemeral_5m_input_tokens) > 0) { ttl = '5m'; break; }
    if (num(e.usage?.cache_creation_input_tokens) > 0) { ttl = '5m'; break; } // write without a breakdown = 5 min (as in the collector)
  }
  const ttlMs = ttl === '1h' ? H : 5 * 60e3;
  const contextTokens = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
  // compaction after the last API message (compact_boundary with the size after, or a "Compacted while idle" notice)
  let compactedIdle: CacheState['compactedIdle'] = null;
  for (let i = li + 1; i < entries.length; i++) {
    const e = entries[i];
    if (e.type !== 'system' || e.isSidechain) continue;
    const t = e.timestamp ? Date.parse(e.timestamp) : NaN;
    if (e.subtype === 'compact_boundary') compactedIdle = { at: e.timestamp || last.timestamp!, preTokens: e.compact?.preTokens ?? null, postTokens: e.compact?.postTokens ?? null };
    else if (/compacted while idle/i.test(e.text || '') && !compactedIdle && Number.isFinite(t)) compactedIdle = { at: e.timestamp!, preTokens: null, postTokens: null };
  }
  const idleMs = Math.max(0, nowMs - lastMs);
  const expired = idleMs >= ttlMs;
  const tokens = compactedIdle ? (compactedIdle.postTokens ?? contextTokens) : contextTokens;
  const tw = w.lu.tokenWeights;
  const lu = tokens * (ttl === '1h' ? tw.cacheWrite1h : tw.cacheWrite5m) * modelFactor(last.model || '', w).factor;
  const pct = cal.luPerPercent > 0 ? lu / cal.luPerPercent : 0;
  return {
    status: expired ? 'expired' : 'warm',
    lastAt: last.timestamp, ttl, ttlMs, expiresAt: new Date(lastMs + ttlMs).toISOString(),
    idleMs, remainingMs: expired ? 0 : lastMs + ttlMs - nowMs,
    model: last.model ?? null, contextTokens, compactedIdle,
    rewrite: { tokens, lu, pct },
    suggestClear: expired && tokens > 0 && (!compactedIdle || pct >= thresholdPct),
    thresholdPct,
  };
}
