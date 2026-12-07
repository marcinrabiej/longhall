// Small building blocks of the phone UI: tool mark, state chip, bottom sheet for confirmations.
import { useEffect, useRef, type ReactNode } from 'react';
import type { SessionTool } from '../types';
import { CHIP_LABEL, TOOL_MARK, workingLabel, type Chip } from './present';

export function ToolMark({ tool, size = 'md' }: { tool: SessionTool; size?: 'sm' | 'md' }) {
  const m = TOOL_MARK[tool];
  return <span className={`m-mark m-mark-${tool} m-mark-${size}`} role="img" aria-label={m.label} title={m.label}>{m.letter}</span>;
}

export function StateChip({ chip, count }: { chip: Chip; count?: number }) {
  return <span className={`m-chip m-chip-${chip}`} data-chip={chip}>{chip === 'working' && <span className="m-pulse" aria-hidden="true" />}{CHIP_LABEL[chip]}{chip === 'needs' && count && count > 1 ? ` · ${count}` : ''}</span>;
}

/** 0.25.8: the "Claude is working…" row under the transcript (the panel has the same row). */
export function WorkingRow({ tool, starting }: { tool: SessionTool | undefined; starting: boolean }) {
  return <div className="m-working" role="status" data-testid="working-row"><span className="m-working-dots" aria-hidden="true"><i /><i /><i /></span>{workingLabel(tool, starting)}</div>;
}

export interface Confirm { title: string; detail: string; confirmLabel?: string; danger?: boolean; run: () => Promise<void>;
  /** 0.26.12: the one line an answered card collapses to (the title without its question mark when absent) */ summary?: string }

/** Bottom sheet: every response from the phone is confirmed here (security rule); Escape / Cancel close it. */
/**
 * The confirmation text (0.25.3): first line = "session · machine" (small), then short blocks; "→ answer" lines stand out,
 * long questions are clamped to three lines instead of a raw monospace dump.
 */
export function SheetDetail({ text }: { text: string }) {
  const [meta, ...rest] = text.split('\n');
  const blocks = rest.join('\n').split(/\n{2,}/).map(b => b.split('\n').filter(l => l.trim())).filter(b => b.length);
  return <div className="m-sheet-detail" data-testid="sheet-detail">
    <div className="m-sheet-meta">{meta}</div>
    {blocks.map((b, i) => <div key={i} className="m-sheet-block">{b.map((l, j) => l.startsWith('→ ')
      ? <div key={j} className="m-sheet-answer">{l.slice(2)}</div>
      : l.startsWith('$ ') ? <code key={j} className="m-sheet-code">{l}</code>
      : <div key={j} className="m-sheet-line">{l}</div>)}</div>)}
  </div>;
}

export function Sheet({ confirm, busy, disabled, onCancel, onConfirm }: { confirm: Confirm; busy: boolean; disabled?: boolean; onCancel: () => void; onConfirm: () => void }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  return <div className="m-sheet-backdrop" onClick={e => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
    <section ref={ref} className="m-sheet" role="dialog" aria-modal="true" aria-labelledby="m-sheet-title" onKeyDown={e => {
      if (e.key === 'Escape' && !busy) onCancel();
      if (e.key === 'Tab') {
        const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
        const first = buttons[0], last = buttons.at(-1);
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    }}>
      <div className="m-sheet-grip" aria-hidden="true" />
      <h2 id="m-sheet-title">{confirm.title}</h2>
      <SheetDetail text={confirm.detail} />
      <div className="m-sheet-actions">
        <button type="button" className="m-btn" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className={`m-btn ${confirm.danger ? 'm-btn-danger' : 'm-btn-primary'}`} disabled={busy || disabled} onClick={onConfirm}>{busy ? 'Sending…' : confirm.confirmLabel || 'Confirm'}</button>
      </div>
    </section>
  </div>;
}

export function Section({ title, count, children, collapsed, onToggle }: { title: string; count: number; children: ReactNode; collapsed?: boolean; onToggle?: () => void }) {
  if (!count) return null;
  return <section className="m-section" aria-label={title}>
    {onToggle ? <button type="button" className="m-section-head m-section-toggle" aria-expanded={!collapsed} onClick={onToggle}><span>{title}</span><span className="m-count">{count}</span><span className="m-caret" aria-hidden="true">{collapsed ? '▸' : '▾'}</span></button>
      : <div className="m-section-head"><span>{title}</span><span className="m-count">{count}</span></div>}
    {!collapsed && children}
  </section>;
}
