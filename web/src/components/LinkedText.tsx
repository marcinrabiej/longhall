import type { ButtonHTMLAttributes, MouseEvent, ReactNode } from 'react';
import { linkParts } from '../linkify';

// 0.23.43: Longhall.app opens every address but the panel in the default browser, so local addresses are links too
const OPTS = {};

export const hasLinks = (text?: string | null) => !!text && linkParts(text, OPTS).some(p => p.href);

/** Plain text with its http(s) addresses and Markdown links clickable; a click on a link never reaches the form around it. */
export function LinkedText({ text }: { text: string }) {
  return <>{linkParts(text, OPTS).map((p, i) => p.href
    ? <a key={i} className="form-link" href={p.href} target="_blank" rel="noopener noreferrer" title={p.href} data-testid="form-link" onClick={e => e.stopPropagation()}>{p.text}</a>
    : <span key={i}>{p.text}</span>)}</>;
}

/**
 * One option of a form. A link inside a <button> is invalid HTML and browsers differ on what its click does, so an option
 * with links is a box with a transparent button over it (keyboard, screen readers, clicks) and the links above that button.
 */
export function OptButton({ linked, label, className = '', onPick, children, ...button }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  linked: boolean; label: string; onPick: (button: HTMLButtonElement) => void; children: ReactNode;
}) {
  const cn = `${className}${button.disabled ? ' locked' : ''}`; // 0.23.34: a locked option does not react to the mouse
  if (!linked) return <button type="button" className={`opt ${cn}`.trim()} onClick={e => onPick(e.currentTarget)} {...button}>{children}</button>;
  const click = (e: MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest('a')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return; // selecting text of the preview to copy it
    const b = e.currentTarget.querySelector<HTMLButtonElement>('.opt-hit');
    if (b && !b.disabled) onPick(b);
  };
  return <div className={`opt opt-linked ${cn}`.trim()} onClick={click}>
    <button type="button" className="opt-hit" aria-label={label} {...button} />
    {children}
  </div>;
}
