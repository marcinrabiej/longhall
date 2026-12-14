// 0.26.6: conversations on the phone open at once. What a session view last showed (and what the list prefetched for
// the sessions most likely to be opened next) is kept in memory, keyed machine/sessionId; opening a session shows it
// immediately and the usual read brings it up to date. Memory only, the last MAX sessions; cleared when the device
// loses access or the app locks.
import type { AsyncQuestion } from '../asyncQuestions';
import type { Entry } from '../types';
import { afterUsable, appendAfter } from './present.ts';
import type { InboxRow } from './present';

export interface SessionSnap { latest: Entry[]; earlier: Entry[]; noMore: boolean; forms: AsyncQuestion[]; inbox: InboxRow[]; activity: string | null }
const MAX = 20;
const cache = new Map<string, SessionSnap>();
const EMPTY: SessionSnap = { latest: [], earlier: [], noMore: false, forms: [], inbox: [], activity: null };

export function getSnap(key: string): SessionSnap | null { return cache.get(key) ?? null; }
export function putSnap(key: string, patch: Partial<SessionSnap>) {
  const next = { ...(cache.get(key) ?? EMPTY), ...patch };
  cache.delete(key); cache.set(key, next);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}
export function clearSnaps() { cache.clear(); fetchedAt.clear(); }

/** 0.26.23: a session the list prefetched is not fetched again sooner than this (a working session changes its
 *  activity every few seconds; a third of all history reads went to sessions nobody was looking at). */
export const PREFETCH_GAP_MS = 20_000;
const fetchedAt = new Map<string, number>();
/** Which sessions to prefetch: those waiting for an answer or working first, then the most recently active, up to `n`,
 *  skipping the ones whose cached copy is from the same activity or was fetched a moment ago. Pure, for tests. */
export function prefetchPlan(list: { key: string; activity: string | null; hot: boolean }[], n = 6, now = Date.now()): string[] {
  const ranked = [...list].sort((a, b) => Number(b.hot) - Number(a.hot) || String(b.activity ?? '').localeCompare(String(a.activity ?? '')));
  return ranked.slice(0, n).filter(s => { const c = cache.get(s.key); return (!c || c.activity !== s.activity) && now - (fetchedAt.get(s.key) ?? -PREFETCH_GAP_MS) >= PREFETCH_GAP_MS; }).map(s => s.key);
}

const inflight = new Set<string>();
type Page = { entries: Entry[]; openQuestions?: AsyncQuestion[]; totalLines?: number };
/** Fetches the plan one session at a time (light on the hub); a failure only skips that session. 0.26.23: a session
 *  already in the cache is brought up to date with the entries after its newest line; `load(key)` reads the last page,
 *  `load(key, afterLine)` what came after that line. */
export async function prefetch(plan: string[], activityOf: (key: string) => string | null, load: (key: string, afterLine?: number) => Promise<Page>, now = Date.now()) {
  for (const key of plan) {
    if (inflight.has(key)) continue;
    inflight.add(key); fetchedAt.set(key, now);
    while (fetchedAt.size > 200) fetchedAt.delete(fetchedAt.keys().next().value as string);
    try {
      const activity = activityOf(key);
      const before = cache.get(key);
      const last = before?.latest.length ? before.latest[before.latest.length - 1].line : 0;
      let r = last ? await load(key, last) : await load(key);
      let latest = r.entries;
      if (last && afterUsable(last, r)) latest = appendAfter(before!.latest, r.entries);
      else if (last) { r = await load(key); latest = r.entries; }
      const had = cache.get(key);
      // keep earlier pages a view loaded; they stay valid (older lines do not change)
      putSnap(key, { latest, forms: r.openQuestions ?? [], activity, earlier: had?.earlier ?? [], noMore: had?.noMore ?? false });
    } catch { /* the view reads it when opened */ } finally { inflight.delete(key); }
  }
}
