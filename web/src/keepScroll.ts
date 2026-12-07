// 0.18.19: a form keeps its scroll position. The dock builds a card again when its request drops out of one snapshot
// and comes back, and hides it (display: none) while folded - both put the scrolled body back at the top, so a form
// scrolled to its bottom jumped up and the last "Other answer" field went out of view under the buttons (Longhall.app,
// 19.11.2026). The position is kept per request for the life of the page and put back on mount and when the body is
// shown again.
import { useLayoutEffect, type RefObject } from 'react';

const pos = new Map<string, number>();
const MAX = 100;

export function useKeepScroll(ref: RefObject<HTMLElement | null>, key: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const restore = () => { const t = pos.get(key); if (t !== undefined && el.clientHeight > 0 && Math.abs(el.scrollTop - t) > 1) el.scrollTop = t; };
    restore();
    const onScroll = () => {
      if (!el.clientHeight) return; // hidden: its 0 is not the user's position
      pos.delete(key); pos.set(key, el.scrollTop);
      if (pos.size > MAX) pos.delete(pos.keys().next().value as string);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    let h = el.clientHeight;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { const nh = el.clientHeight; if (!h && nh) restore(); h = nh; }) : null;
    ro?.observe(el);
    return () => { el.removeEventListener('scroll', onScroll); ro?.disconnect(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
