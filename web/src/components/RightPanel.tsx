// The right side of a session (0.23.43): the session panel and a file preview share it. With both open they are two
// tabs; the preview has two widths (normal, wide - the button, or a double click on the edge) and the edge can be
// dragged (the width is remembered per stage). Below 1100 px it lies over the conversation, on a phone it fills the screen.
import { useLayoutEffect, useRef, type ReactNode, type PointerEvent as RPointerEvent } from 'react';
import { FileText, SlidersHorizontal, X } from 'lucide-react';
import { cls } from '../util';
import { FilePreview } from './FilePreview';
import { showTab, setStage, closeFile, filePreviewState } from '../filePreview';
import type { useFilePreview } from '../filePreview';

const wKey = (stage: string) => `longhall.filePreview.w.${stage}`;

export function RightPanel({ fp, panel, session, platform }: { fp: ReturnType<typeof useFilePreview>; panel: boolean; session: ReactNode; platform?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const file = fp.file!;
  const showFile = !panel || fp.tab === 'file';
  // the width dragged for this stage (none: the stage's default); set here, not in style={}, because a drag sets it too
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const w = showFile ? Number(localStorage.getItem(wKey(fp.stage))) || 0 : 0;
    if (w) el.style.setProperty('--rp-w', `${w}px`); else el.style.removeProperty('--rp-w');
  }, [fp.stage, showFile]);
  const drag = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !ref.current) return;
    e.preventDefault();
    const el = ref.current, right = el.getBoundingClientRect().right, main = el.parentElement?.getBoundingClientRect().width || window.innerWidth;
    const target = e.currentTarget; target.setPointerCapture(e.pointerId);
    document.body.classList.add('rp-dragging');
    const move = (ev: PointerEvent) => { const w = Math.round(Math.min(Math.max(right - ev.clientX, 340), main - 360)); el.style.setProperty('--rp-w', `${w}px`); };
    const up = () => {
      document.body.classList.remove('rp-dragging');
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up);
      const w = parseInt(el.style.getPropertyValue('--rp-w'), 10);
      if (w) localStorage.setItem(wKey(filePreviewState().stage), String(w));
    };
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up);
  };
  const reset = () => { localStorage.removeItem(wKey(fp.stage)); ref.current?.style.removeProperty('--rp-w'); setStage(fp.stage === 'wide' ? 'normal' : 'wide'); };
  const name = file.path.split('/').pop() || file.path;
  return (
    <div ref={ref} className={cls('rp', showFile && 'rp-file', showFile && fp.stage === 'wide' && 'wide')} data-testid="right-panel" data-stage={showFile ? fp.stage : 'session'}>
      {showFile && <div className="rp-resize" onPointerDown={drag} onDoubleClick={reset} title="Drag to resize · double click: wider / narrower" role="separator" aria-orientation="vertical" data-testid="rp-resize" />}
      {panel && <div className="rp-tabs" role="tablist">
        <button role="tab" aria-selected={!showFile} className={cls('rp-tab', !showFile && 'on')} onClick={() => showTab('session')} data-testid="rp-tab-session"><SlidersHorizontal size={13} /> Session</button>
        <button role="tab" aria-selected={showFile} className={cls('rp-tab', showFile && 'on')} onClick={() => showTab('file')} title={file.path} data-testid="rp-tab-file"><FileText size={13} /><span>{name}</span>
          <span className="rp-tab-x" role="button" aria-label="Close preview" onClick={e => { e.stopPropagation(); closeFile(); }}><X size={12} /></span></button>
      </div>}
      {showFile ? <FilePreview file={file} stage={fp.stage} v={fp.v} platform={platform} onBack={closeFile} /> : session}
    </div>
  );
}
