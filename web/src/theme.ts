// 0.18.2: the colour theme of this browser (Settings > Display > Appearance): system (default, follows the OS),
// light or dark. A per-viewer convenience in localStorage (longhall-theme) like the conversation width: the phone and
// the desk can differ, and a blocked storage just means "system". public/theme.js applies it before the first paint;
// this module changes it later and keeps the other tabs of this browser in step (storage event).
import { useSyncExternalStore } from 'react';

export type Theme = 'system' | 'light' | 'dark';
export const THEMES: { id: Theme; label: string; hint: string }[] = [
  { id: 'system', label: 'System', hint: 'Follows the light or dark setting of this device' },
  { id: 'light', label: 'Light', hint: 'Warm paper, always' },
  { id: 'dark', label: 'Dark', hint: 'Warm charcoal, always' },
];
const KEY = 'longhall-theme';
const BAR = { light: '#FAF9F5', dark: '#262624' };

export const themeOf = (v: unknown): Theme => (v === 'light' || v === 'dark' ? v : 'system');
const read = (): Theme => { try { return themeOf(localStorage.getItem(KEY)); } catch { return 'system'; } };

let theme: Theme = read();
const subs = new Set<() => void>();

/** Puts the theme on <html data-theme> and the browser bar colour (theme-color metas); system = no attribute. */
export function applyTheme(t: Theme, doc: Document = document) {
  const root = doc.documentElement;
  if (t === 'system') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', t);
  doc.querySelectorAll('meta[name="theme-color"]').forEach(m => {
    const scheme = /dark/.test(m.getAttribute('media') || '') ? 'dark' : 'light';
    m.setAttribute('content', BAR[t === 'system' ? scheme : t]);
  });
}

const set = (t: Theme) => { if (t === theme) return; theme = t; applyTheme(t); subs.forEach(f => f()); };

if (typeof window !== 'undefined') {
  applyTheme(theme);
  window.addEventListener('storage', e => { if (e.key === KEY || e.key === null) set(read()); });
}

/** Changes the theme of this browser; the colours cross-fade for a moment (html.theme-swap, not with reduced motion). */
export function setTheme(t: Theme) {
  try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch {}
  const root = document.documentElement;
  root.classList.add('theme-swap');
  set(t);
  window.setTimeout(() => root.classList.remove('theme-swap'), 450);
}

export function useTheme(): Theme {
  return useSyncExternalStore(cb => { subs.add(cb); return () => { subs.delete(cb); }; }, () => theme);
}
