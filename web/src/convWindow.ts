// 0.26.23: a long conversation mounts only a window of its newest rows (a day-long session had 1,500 rows and 33,000
// DOM elements, and every new entry re-rendered and laid out all of them). Older loaded rows come back a chunk at a
// time from the top; only when none are left is an older page fetched from the hub. Pure functions without React
// (tests: web/test/convWindow.test.ts, node --test).

/**
 * Rows mounted after opening a conversation and after following it at the bottom (measured: about 7,000 DOM elements
 * on the page, against 33,000 with 1,500 rows; a new entry costs about as much script as with 76 rows).
 */
export const WINDOW = 300;
/** Rows revealed at a time when scrolling up (or "Show earlier messages"). */
export const REVEAL = 200;
/** Rows a followed window may grow by before it shrinks back to WINDOW (not a re-render of the top on every entry). */
export const SLACK = 100;

/**
 * The window is kept by the key of its first row, not by an index or a count: rows appended at the end and older
 * rows prepended at the start leave it where it is. `atTop`: it starts at the first loaded row (an older page fetched
 * from the hub is shown at once). `count`: rows shown last time (from the end) - used when the first row is gone
 * (its key changed) and, once, for a window restored from the tab cache.
 */
export interface WinState { key: string | null; atTop: boolean; count: number | null }
export const newWindow = (count: number | null = null): WinState => ({ key: null, atTop: false, count });

function current(rows: { key: string }[], st: WinState, size: number): number {
  if (st.atTop) return 0;
  const i = st.key === null ? -1 : rows.findIndex(r => r.key === st.key);
  return i >= 0 ? i : Math.max(0, rows.length - (st.count ?? size));
}

/** Index of the first mounted row. `follow`: the view is stuck to the bottom (rows above the window are not read). */
export function windowStart(rows: { key: string }[], st: WinState, follow: boolean, size = WINDOW, slack = SLACK): number {
  const n = rows.length;
  if (!n) return 0;
  let start = current(rows, st, size);
  if (follow && n - start > size + slack) start = n - size;
  st.atTop = start === 0; st.key = rows[start].key; st.count = n - start;
  return start;
}

/** Reveals `by` more loaded rows above the window; returns the new start. */
export function revealEarlier(rows: { key: string }[], st: WinState, by = REVEAL): number {
  if (!rows.length) return 0;
  const start = Math.max(0, current(rows, st, WINDOW) - by);
  st.atTop = start === 0; st.key = rows[start].key; st.count = rows.length - start;
  return start;
}
