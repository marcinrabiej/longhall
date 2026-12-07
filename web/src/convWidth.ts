// Width of the conversation column (0.15.4): by default it grows with the screen up to a sensible maximum
// (CSS --conv-w in styles.css); the header control sets a fixed width for this browser (per-viewer convenience in
// localStorage, never required - a blocked storage just means "auto" after a reload).
import { useSyncExternalStore } from 'react';

const KEY = 'longhall-conv-width';
export const CONV_MIN = 640, CONV_MAX = 2400, CONV_STEP = 20;
/** what "auto" resolves to: the CSS default, used for the slider position when no width is set */
export const autoWidth = () => Math.round(Math.min(1100, Math.max(820, window.innerWidth * 0.58)));

const read = (): number | null => {
  try { const v = Number(localStorage.getItem(KEY)); return v >= CONV_MIN && v <= CONV_MAX ? v : null; } catch { return null; }
};
let width: number | null = read();
const subs = new Set<() => void>();
const apply = () => {
  if (width) document.documentElement.style.setProperty('--conv-w', `${width}px`);
  else document.documentElement.style.removeProperty('--conv-w');
};
apply();

export function setConvWidth(w: number | null) {
  width = w === null ? null : Math.max(CONV_MIN, Math.min(CONV_MAX, Math.round(w / CONV_STEP) * CONV_STEP));
  try { if (width) localStorage.setItem(KEY, String(width)); else localStorage.removeItem(KEY); } catch {}
  apply();
  for (const f of subs) f();
}

export function useConvWidth(): number | null {
  return useSyncExternalStore(cb => { subs.add(cb); return () => { subs.delete(cb); }; }, () => width);
}
