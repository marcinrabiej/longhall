// The panel's waiting-request dock: how it folds and opens while the conversation scrolls (0.25.5: pure, unit-tested).

/**
 * The dock's reaction to a scroll step (pure, unit-tested): `collapse` true folds it, false opens it, undefined keeps it.
 * Folded by hand (`byHand`) it stays folded at the bottom: only a tap or a new request opens it.
 */
export function foldOnScroll(st: { up: number; byHand: boolean; pinned: boolean }, delta: number, atBottom: boolean): { up: number; collapse?: boolean } {
  if (delta < 0 && !atBottom) { const up = st.up - delta; return up > 40 && !st.pinned ? { up, collapse: true } : { up }; }
  if (delta > 0) return atBottom && !st.byHand ? { up: 0, collapse: false } : { up: 0 };
  return { up: st.up };
}

