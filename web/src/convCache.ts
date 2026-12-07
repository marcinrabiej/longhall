// Conversations already seen in this tab (0.15.6): switching back to a session shows its history at once, where it was
// scrolled, and only fetches the entries written since (afterLine) - instead of "Loading the conversation…" and the
// whole first screen again. In memory only (a reload starts fresh), the last MAX sessions.
export interface ConvSnap<E> { entries: Map<number, E>; first: number | null; hasMore: boolean; scrollTop: number; atBottom: boolean }

const MAX = 15;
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
  cache.set(key, snap);
  while (cache.size > MAX) cache.delete(cache.keys().next().value as string);
}

export function dropConv(key: string) { cache.delete(key); }
