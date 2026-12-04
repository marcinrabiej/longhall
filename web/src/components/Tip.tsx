// Tooltip instead of explanation lines (0.7.0): hover or focus shows the bubble; on a phone tapping the "i" (or the
// underlined text) opens and closes it. The bubble lives in a portal (position: fixed), so scrolling boxes and tables
// don't clip it.
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export function Tip({ text, children, icon = true, testId, wide }: { text: ReactNode; children?: ReactNode; icon?: boolean; testId?: string; wide?: boolean }) {
  const [open, setOpen] = useState<'hover' | 'pin' | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  useLayoutEffect(() => {
    if (!open || !ref.current) { setPos(null); return; }
    const r = ref.current.getBoundingClientRect();
    const bw = Math.min(wide ? 420 : 300, window.innerWidth - 24);
    const bh = bubble.current?.offsetHeight || 80;
    const left = Math.max(12, Math.min(r.left + r.width / 2 - bw / 2, window.innerWidth - bw - 12));
    const above = r.bottom + bh + 12 > window.innerHeight && r.top - bh - 12 > 0;
    setPos({ left, top: above ? r.top - bh - 6 : r.bottom + 6, above });
  }, [open, wide]);

  useEffect(() => {
    if (open !== 'pin') return;
    const close = (e: Event) => { if (ref.current?.contains(e.target as Node) || bubble.current?.contains(e.target as Node)) return; setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(null); };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', close as any, true);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', esc); window.removeEventListener('scroll', close as any, true); };
  }, [open]);

  return (
    <span
      ref={ref}
      className={`tip${children ? ' has-text' : ''}`}
      tabIndex={0}
      role="button"
      aria-label={typeof text === 'string' ? text : 'explanation'}
      data-testid={testId}
      onMouseEnter={() => setOpen(o => o || 'hover')}
      onMouseLeave={() => setOpen(o => (o === 'hover' ? null : o))}
      onFocus={() => setOpen(o => o || 'hover')}
      onBlur={() => setOpen(o => (o === 'hover' ? null : o))}
      onClick={e => { e.stopPropagation(); e.preventDefault(); setOpen(o => (o === 'pin' ? null : 'pin')); }}
    >
      {children}
      {icon && <Info size={12} className="tip-i" aria-hidden />}
      {open && createPortal(
        <div ref={bubble} className={`tip-bubble${wide ? ' wide' : ''}`} role="tooltip" data-testid={testId ? `${testId}-bubble` : undefined} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}>{text}</div>,
        document.body,
      )}
    </span>
  );
}

/**
 * Hover card (0.14.3): content shown in a portal below the element while the mouse is over it (after a short delay),
 * only on devices with a fine pointer. Unlike Tip it wraps an existing control (e.g. a button) without adding one.
 */
/** `interactive` (0.15.6): the card stays open while the pointer is over it (links in it can be clicked), `width` its width. */
export function HoverCard({ content, children, delay = 250, testId, interactive = false, width = 320, block = false }: { content: () => ReactNode; children: ReactNode; delay?: number; testId?: string; interactive?: boolean; width?: number; block?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const fine = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;
  useLayoutEffect(() => {
    if (!open || !ref.current) { setPos(null); return; }
    const r = ref.current.getBoundingClientRect();
    const bw = Math.min(width, window.innerWidth - 24);
    // an interactive card opens at the anchor's left edge (a menu-like list), a tooltip card centred under it
    const left = interactive ? r.left : r.left + r.width / 2 - bw / 2;
    setPos({ left: Math.max(12, Math.min(left, window.innerWidth - bw - 12)), top: r.bottom + (interactive ? 2 : 6) });
  }, [open]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const enter = () => { if (!fine) return; if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(true), delay); };
  const leave = () => { if (timer.current) clearTimeout(timer.current); if (interactive) timer.current = setTimeout(() => setOpen(false), 220); else setOpen(false); };
  const keep = () => { if (timer.current) clearTimeout(timer.current); };
  return (
    <span ref={ref} className={`hover-card-anchor${block ? ' block' : ''}`} onMouseEnter={enter} onMouseLeave={leave} onMouseDown={interactive ? undefined : leave}>
      {children}
      {open && createPortal(
        <div className={`tip-bubble hover-card${interactive ? ' interactive' : ''}`} role="tooltip" data-testid={testId} style={{ ...(pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }), ...(interactive ? { maxWidth: Math.min(width, window.innerWidth - 24), width: Math.min(width, window.innerWidth - 24) } : {}) }} onMouseEnter={interactive ? keep : undefined} onMouseLeave={interactive ? leave : undefined} onClick={interactive ? () => setOpen(false) : undefined}>{content()}</div>,
        document.body,
      )}
    </span>
  );
}
