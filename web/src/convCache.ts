// Conversations already seen in this tab (0.15.6): switching back to a session shows its history at once, where it was
// scrolled, and only fetches the entries written since (afterLine) - instead of "Loading the conversation…" and the
// whole first screen again. In memory only (a reload starts fresh), the last MAX sessions.
// 0.26.23: `shown` = rows mounted from the end (the conversation's window, convWindow.ts); null = the default window.
export interface ConvSnap<E> { entries: Map<number, E>; first: number | null; hasMore: boolean; scrollTop: number; atBottom: boolean; shown?: number | null }

const MAX = 15;
/**
 * 0.26.23: a conversation left at the bottom is stored with its newest entries only (15 day-long sessions kept every
 * entry they ever loaded). Older ones are fetched from the hub again when scrolled to, as on a first open: the paging
 * cursor (`first`) is the oldest kept line. One left scrolled up is kept whole, to come back where it was.
 */
export const KEEP_ENTRIES = 600;
const cache = new Map<string, ConvSnap<any>>();

export function getConv<E>(key: string): ConvSnap<E> | null {
  const c = cache.get(key);
  if (!c) return null;
  cache.delete(key); cache.set(key, c); // most recently used last
  return c;
}

export function putConv<E>(key: string, snap: ConvSnap<E>) {
  if (snap.first === null || !snap.entries.size) return;
  cache.delete(key);
  cache.set(key, snap.atBottom && snap.entries.size > KEEP_ENTRIES ? trim(snap) : snap);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}

function trim<E>(snap: ConvSnap<E>): ConvSnap<E> {
  const lines = [...snap.entries.keys()].sort((a, b) => a - b).slice(-KEEP_ENTRIES);
  const entries = new Map<number, E>();
  for (const l of lines) entries.set(l, snap.entries.get(l)!);
  return { ...snap, entries, first: lines[0], hasMore: lines[0] > 1, shown: null };
}

export function dropConv(key: string) { cache.delete(key); }
