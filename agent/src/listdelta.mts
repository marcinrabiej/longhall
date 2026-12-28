// 0.29.8: answers with changes only for the hub's periodic calls (sessions.list every 3 s, usage.report raw every 10 min).
// The hub sends `delta: true` and the token of the last answer it applied (`since`); the agent remembers what it sent
// under each token (session JSON per key; for raw usage only a short hash per record) and answers the difference.
// Unknown token (agent restart, evicted, other params) = a full answer. Callers without `delta` get the old shape.
import { createHash, randomBytes } from 'node:crypto';

const newToken = () => randomBytes(9).toString('base64url');
/** bounded memory: the last `keep` tokens per kind (a second delta caller does not evict the first one's token at once) */
function remember<T>(map: Map<string, T>, token: string, v: T, keep: number) { map.set(token, v); while (map.size > keep) map.delete(map.keys().next().value!); }

/**
 * A session's key in a delta list: tool and sessionId (ids of different tools are different strings, but nothing makes
 * them unique across tools); a key seen again in the same list gets `#2`, `#3`, ... so every entry has its own key.
 */
export function sessionKeys(list: { sessionId: string; tool?: string }[]): string[] {
  const seen = new Map<string, number>();
  return list.map(s => {
    const k = `${s.tool || 'claude'}:${s.sessionId}`;
    const n = (seen.get(k) || 0) + 1; seen.set(k, n);
    return n === 1 ? k : `${k}#${n}`;
  });
}

export interface SessionsDelta { delta: true; token: string; ids: string[]; changed: Record<string, any> }

/** sessions.list {delta}: every key in list order and the full objects that are new or differ from the `since` answer. */
export class SessionsDeltaState {
  private sent = new Map<string, { scope: string; json: Map<string, string> }>();
  answer(list: any[], scope: string, since?: unknown): SessionsDelta {
    const prev = typeof since === 'string' ? this.sent.get(since) : undefined;
    const base = prev && prev.scope === scope ? prev.json : null;
    const ids = sessionKeys(list);
    const json = new Map<string, string>();
    const changed: Record<string, any> = {};
    list.forEach((s, i) => { const j = JSON.stringify(s); json.set(ids[i], j); if (base?.get(ids[i]) !== j) changed[ids[i]] = s; });
    const token = newToken();
    remember(this.sent, token, { scope, json }, 4);
    return { delta: true, token, ids, changed };
  }
}

/** A raw record's key: truncated sha1 of its JSON; the n-th identical record gets `#n`, so duplicates keep their count. */
export function recordKeys(list: any[]): string[] {
  const seen = new Map<string, number>();
  return list.map(x => {
    const h = createHash('sha1').update(JSON.stringify(x) ?? 'undefined').digest('base64url').slice(0, 16);
    const n = (seen.get(h) || 0) + 1; seen.set(h, n);
    return n === 1 ? h : `${h}#${n}`;
  });
}

/**
 * The new list as steps over the previous one, in the new list's order: `[from, n]` = n records of the previous answer
 * starting at index `from`, `[record]` = a new record. Records that are not copied are gone. The order is kept
 * because the hub's report sums floats and keeps the last session record per session in list order.
 */
export type Seq = ([number, number] | [any])[];
export function encodeSeq(prevKeys: string[] | null, keys: string[], list: any[]): Seq {
  const at = new Map<string, number>();
  if (prevKeys) prevKeys.forEach((k, i) => at.set(k, i));
  const out: Seq = [];
  let run: [number, number] | null = null;
  keys.forEach((k, i) => {
    const j = at.get(k);
    if (j === undefined) { run = null; out.push([list[i]]); return; }
    if (run && run[0] + run[1] === j) { run[1]++; return; }
    run = [j, 1]; out.push(run);
  });
  return out;
}

/** The inverse of encodeSeq (the hub has its own copy in server/src/usagesvc.mts); null when a step is out of range. */
export function applySeq(prev: any[], seq: Seq): any[] | null {
  const out: any[] = [];
  for (const s of seq) {
    if (!Array.isArray(s)) return null;
    if (s.length === 1) { out.push(s[0]); continue; }
    const [from, n] = s;
    if (!Number.isInteger(from) || !Number.isInteger(n) || from < 0 || n < 1 || from + n > prev.length) return null;
    for (let i = from; i < from + n; i++) out.push(prev[i]);
  }
  return out;
}

export interface RawFull { days: number; records: any[]; rateLimits: any[]; token: string }
export interface RawDelta { days: number; delta: true; token: string; since: string; recordSteps: Seq; rateLimitSteps: Seq }

/**
 * usage.report {raw, delta}: remembers only record keys per token. A known `since` of the same `days` -> steps over that
 * answer (`recordSteps`, `rateLimitSteps`, `delta: true`); otherwise the full `records` / `rateLimits` with a token.
 */
export class RawDeltaState {
  private sent = new Map<string, { days: number; records: string[]; rateLimits: string[] }>();
  answer(days: number, records: any[], rateLimits: any[], since?: unknown): RawFull | RawDelta {
    const prev = typeof since === 'string' ? this.sent.get(since) : undefined;
    const rk = recordKeys(records), lk = recordKeys(rateLimits);
    const token = newToken();
    remember(this.sent, token, { days, records: rk, rateLimits: lk }, 2); // ~100k short strings per token
    if (!prev || prev.days !== days) return { days, records, rateLimits, token };
    return { days, delta: true, token, since: since as string, recordSteps: encodeSeq(prev.records, rk, records), rateLimitSteps: encodeSeq(prev.rateLimits, lk, rateLimits) };
  }
}
