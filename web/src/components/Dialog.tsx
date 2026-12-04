import { ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X, AlertTriangle } from 'lucide-react';

/** Open modals, newest last: Escape and the focus trap act on the top one only. */
const stack: HTMLElement[] = [];
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A dialog over the page. `size="xl"` (0.23.4) is the large viewer / editor: about min(1280px, 96vw) wide and as tall as
 * the window allows, the body scrolls inside; full screen on a phone. The focus stays inside the top dialog (Tab wraps)
 * and goes back to the element that had it when the dialog closes; Escape calls onClose of the top dialog only (an
 * editor with unsaved changes asks there).
 */
export function Modal({ title, onClose, children, footer, wide, cls, size, testid }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; cls?: string; size?: 'xl'; testid?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    stack.push(el);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === 'Escape') { e.preventDefault(); close.current(); return; }
      if (e.key !== 'Tab') return;
      const xs = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(x => x.offsetParent !== null || x === document.activeElement);
      if (!xs.length) { e.preventDefault(); el.focus(); return; }
      const first = xs[0], last = xs[xs.length - 1];
      const a = document.activeElement;
      if (e.shiftKey && (a === first || a === el || !el.contains(a))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (a === last || !el.contains(a))) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      const i = stack.indexOf(el);
      if (i >= 0) stack.splice(i, 1);
      if (opener && document.contains(opener) && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className={`modal-bg${size === 'xl' ? ' xl' : ''}`} onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} className={`modal${wide ? ' wide' : ''}${size === 'xl' ? ' modal-xl' : ''}${cls ? ` ${cls}` : ''}`} role="dialog" aria-modal="true" data-testid={testid}>
        <div className="modal-head"><h2>{title}</h2><button className="btn ghost icon sm" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// ---------- confirmation as a promise: await confirmDialog({...}) ----------

export interface ConfirmOpts {
  title: string; body: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean; warn?: boolean;
  /** checkbox that must be ticked before confirming (e.g. explicit consent for an unmanaged session) */
  requireCheck?: string;
  /** optional checkbox returned in the result (e.g. "don't ask again") */
  optionCheck?: string;
  /** 0.16.1: the optional checkbox starts ticked */
  optionInitial?: boolean;
  /** text field returned in the result as `value` (e.g. a full model name) */
  input?: { placeholder?: string; initial?: string };
}
export interface ConfirmResult { ok: boolean; option: boolean; value?: string }
interface Pending extends ConfirmOpts { resolve: (r: ConfirmResult) => void }
let pending: Pending | null = null;
const ls = new Set<() => void>();
const emit = () => ls.forEach(l => l());

export function confirmDialog(o: ConfirmOpts): Promise<ConfirmResult> {
  return new Promise(resolve => { pending = { ...o, resolve }; emit(); });
}

export function ConfirmHost() {
  const p = useSyncExternalStore(cb => { ls.add(cb); return () => ls.delete(cb); }, () => pending);
  const [req, setReq] = useState(false);
  const [opt, setOpt] = useState(false);
  const [val, setVal] = useState('');
  useEffect(() => { setReq(false); setOpt(!!p?.optionInitial); setVal(p?.input?.initial || ''); }, [p]);
  // 0.15.4: the initial value arrives with the effect above, after autoFocus already ran and selected the old (empty)
  // value - select it once it is rendered, once per dialog, so typing replaces it
  const inRef = useRef<HTMLInputElement>(null);
  const selectedFor = useRef<unknown>(null);
  useLayoutEffect(() => {
    const el = inRef.current;
    if (!p?.input || !el || selectedFor.current === p || el.value !== (p.input.initial || '')) return;
    selectedFor.current = p;
    el.focus(); el.select();
  }, [p, val]);
  if (!p) return null;
  const done = (ok: boolean) => { p.resolve({ ok, option: opt, value: p.input ? val : undefined }); pending = null; emit(); };
  return (
    <Modal title={p.title} onClose={() => done(false)} footer={<>
      <button className="btn" onClick={() => done(false)}>{p.cancelLabel || 'Cancel'}</button>
      <button className={`btn ${p.danger ? 'danger' : 'primary'}`} autoFocus={!p.input} disabled={!!p.requireCheck && !req} onClick={() => done(true)}>{p.confirmLabel || 'Confirm'}</button>
    </>}>
      {p.warn ? <div className="warn"><AlertTriangle size={16} /><div>{p.body}</div></div> : <div style={{ marginBottom: 10 }}>{p.body}</div>}
      {p.requireCheck && <label className="check"><input type="checkbox" checked={req} onChange={e => setReq(e.target.checked)} /> <span>{p.requireCheck}</span></label>}
      {p.optionCheck && <label className="check"><input type="checkbox" checked={opt} onChange={e => setOpt(e.target.checked)} /> <span>{p.optionCheck}</span></label>}
      {p.input && <input ref={inRef} className="input" autoFocus onFocus={e => e.currentTarget.select()} placeholder={p.input.placeholder} value={val} onChange={e => setVal(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (!p.requireCheck || req) done(true); } }} data-testid="confirm-input" />}
    </Modal>
  );
}
