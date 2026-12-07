// Text field that also takes dictated text (0.14.3). Dictation tools (Wispr Flow, macOS dictation) put text into the
// focused field without the input event React listens to, so a controlled <input value=...> put the old value back on
// the next render and dictating into dialog fields did nothing. This field is uncontrolled: the DOM keeps what was
// typed or dictated, an input event or a 400 ms poll reports it, and a value changed from outside is written back.
// 0.16.10: `multiline` makes it a one-row textarea that grows with the text (the "Other answer" field: Shift+Enter
// starts a new line, Enter is the card's).
// 0.18.12 (19.11.2026): dictation is a composition (marked text) until it is committed. Safari and the
// Mac app's WebKit kept the placeholder drawn under it and the field's value empty meanwhile, so "Send answer" stayed
// off, and moving the focus elsewhere (Deny opened its reason field) could drop the uncommitted text. Now:
// - the composed text counts at once: it is reported with the committed value (`compose` below) and hides the
//   placeholder; the field grows on every input, composition step, poll and width change;
// - a composition that ends because the field lost the focus and left nothing behind puts the dictated text back
//   (the field is the only copy of it).
import { InputHTMLAttributes, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { composedValue } from '../dictation';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onInput'> & { value: string; onValue: (v: string) => void; multiline?: boolean };

export function DictInput({ value, onValue, multiline, placeholder, ...rest }: Props) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const last = useRef(value);
  const cb = useRef(onValue);
  cb.current = onValue;
  // the composition in progress: the value before it started and the text composed so far
  const comp = useRef<{ base: string; data: string } | null>(null);
  const ph = useRef(placeholder);
  ph.current = placeholder;
  // 0.23.8: measuring needs height: auto, which makes the field one row for a moment. A scrolling ancestor (the body of
  // a docked form) then lost its position and jumped up on every keystroke and poll, so the end of a long answer went
  // out of view under the buttons. The ancestors' positions are put back, and when the field got taller while the
  // caret is at its end, the end of the field is scrolled into view.
  const grow = () => {
    const el = ref.current;
    if (!multiline || !el) return;
    const kept: [HTMLElement, number][] = [];
    for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollTop > 0) kept.push([p, p.scrollTop]);
    const before = el.offsetHeight;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
    for (const [p, t] of kept) if (p.scrollTop !== t) p.scrollTop = t;
    if (el.offsetHeight > before && document.activeElement === el && el.selectionEnd >= el.value.length - 1) el.scrollIntoView({ block: 'nearest' });
  };
  /** the placeholder only on an empty field with nothing being composed (WebKit drew it under dictated text) */
  const showPh = () => { const el = ref.current; if (!el) return; const want = !el.value && !comp.current?.data ? (ph.current ?? '') : ''; if (el.placeholder !== want) el.placeholder = want; };
  const report = () => {
    const el = ref.current;
    if (!el) return;
    const v = composedValue(el.value, comp.current);
    if (v !== last.current) { last.current = v; cb.current(v); }
    showPh(); grow();
  };
  // a value set from outside (e.g. cleared after sending, a restored draft) goes into the field
  useEffect(() => { const el = ref.current; if (el && value !== last.current) { last.current = value; el.value = value; showPh(); grow(); } }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { showPh(); }, [placeholder]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current!;
    const t = setInterval(report, 400);
    const start = () => { comp.current = { base: el.value, data: '' }; el.dataset.composing = '1'; showPh(); };
    const update = (e: Event) => { if (comp.current) comp.current.data = (e as CompositionEvent).data || ''; report(); };
    const end = (e: Event) => {
      const c = comp.current;
      comp.current = null;
      delete el.dataset.composing;
      const data = (e as CompositionEvent).data || c?.data || '';
      report();
      // focus moved away: once the engine is done committing, the composed text must be in the field - if it was
      // dropped, it is put back (never lose dictated text)
      if (c && data && document.activeElement !== el) setTimeout(() => { if (!comp.current && document.activeElement !== el && !el.value.includes(data)) { el.value = c.base + data; report(); } }, 80);
    };
    // a blur during a composition: an engine that does not end it is given a moment, then it is ended here
    const blur = () => { if (comp.current) setTimeout(() => { if (comp.current && document.activeElement !== el) end(new CompositionEvent('compositionend', { data: comp.current.data })); }, 120); else report(); };
    // width changes re-wrap the text: grow again
    const ro = typeof ResizeObserver !== 'undefined' && multiline ? new ResizeObserver(() => grow()) : null;
    ro?.observe(el);
    el.addEventListener('compositionstart', start);
    el.addEventListener('compositionupdate', update);
    el.addEventListener('compositionend', end);
    el.addEventListener('blur', blur);
    for (const ev of ['keyup', 'change', 'paste', 'cut', 'drop']) el.addEventListener(ev, report);
    return () => {
      clearInterval(t); ro?.disconnect();
      el.removeEventListener('compositionstart', start);
      el.removeEventListener('compositionupdate', update);
      el.removeEventListener('compositionend', end);
      el.removeEventListener('blur', blur);
      for (const ev of ['keyup', 'change', 'paste', 'cut', 'drop']) el.removeEventListener(ev, report);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { showPh(); grow(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const onInput = () => report();
  // the first value only: React writes a changed defaultValue into a field the user has not edited yet - in the middle
  // of a composition that doubled the composed text (Chromium); later values go in through the effect above
  const [init] = useState(value);
  if (multiline) return <textarea ref={ref} rows={1} defaultValue={init} onInput={onInput} placeholder={placeholder} {...(rest as any)} />;
  return <input ref={ref} defaultValue={init} onInput={onInput} placeholder={placeholder} {...rest} />;
}
