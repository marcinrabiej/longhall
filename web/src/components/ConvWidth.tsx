import { useEffect, useRef, useState } from 'react';
import { MoveHorizontal } from 'lucide-react';
import { useConvWidth, setConvWidth, autoWidth, CONV_MIN, CONV_MAX, CONV_STEP } from '../convWidth';

/** Header control (0.15.4): the conversation column width - a slider and "Auto" (grows with the screen). */
export function ConvWidthControl() {
  const w = useConvWidth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  const shown = w ?? autoWidth();
  return (
    <div className="convw only-desktop" ref={box}>
      <button className={`btn ghost icon${open ? ' active' : ''}`} onClick={() => setOpen(o => !o)} title={`Conversation width: ${w ? `${w}px` : 'auto'}`} data-testid="conv-width"><MoveHorizontal size={17} /></button>
      {open && <div className="convw-pop" data-testid="conv-width-pop">
        <div className="convw-head"><span>Conversation width</span><b>{w ? `${w}px` : `auto (${shown}px)`}</b></div>
        <input type="range" min={CONV_MIN} max={CONV_MAX} step={CONV_STEP} value={shown} onChange={e => setConvWidth(Number(e.target.value))} data-testid="conv-width-range" />
        <div className="convw-row">
          <button className="btn sm" onClick={() => setConvWidth(Math.max(CONV_MIN, shown - 160))}>Narrower</button>
          <button className="btn sm" onClick={() => setConvWidth(Math.min(CONV_MAX, shown + 160))}>Wider</button>
          <button className={`btn sm${w ? '' : ' primary'}`} onClick={() => setConvWidth(null)} title="Grows with the screen, up to 1100px">Auto</button>
        </div>
      </div>}
    </div>
  );
}
