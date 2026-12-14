import { useRef, useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import { DictInput } from './DictInput';
import { LinkedText, OptButton, hasLinks } from './LinkedText';
import { MessageQuote } from './MessageQuote';
import { parseMessage, quotedPreview } from '../messageQuote';
import { imageFiles, joinImageRefs, splitImageRefs } from '../formFold';
import { toast } from '../store';
import { api, sessPath } from '../api';
import { imagePayload } from '../imagePayload';

/** 0.26.1: images in the free-text answer - uploaded to the session's machine, the answer names the file. */
export type FormAttach = { upload: (blob: Blob, mediaType: string) => Promise<string> };
export const formAttach = (machine: string, sessionId: string): FormAttach => ({
  upload: async (blob, mediaType) => (await api<{ path: string }>(sessPath(machine, sessionId, '/upload'), { body: await imagePayload(blob, mediaType) })).path,
});

export interface PanelQuestion {
  question: string; header?: string; multiSelect?: boolean;
  options: { label: string; description?: string; preview?: string }[];
}

/**
 * 0.23.10: the option (index) whose preview this option repeats, or -1. A form that asks to accept one text often
 * carries it in the preview of every option that sends it (in the terminal only the focused option's preview shows);
 * here all options are visible at once, so the text is shown once and the later options refer to it.
 */
export function samePreviewAs(options: { preview?: string }[], i: number): number {
  const p = options[i]?.preview?.trim();
  if (!p) return -1;
  for (let j = 0; j < i; j++) if (options[j]?.preview?.trim() === p) return j;
  return -1;
}

/** An option's preview, or a one-line reference to the earlier option that shows the same text. 0.28.0: the message
 * quoted above the options (`quoted`) is referred to; another message-shaped preview is a quote of its own. */
export function OptPreview({ options, i, quoted }: { options: { preview?: string }[]; i: number; quoted?: string | null }) {
  const preview = options[i]?.preview;
  if (!preview) return null;
  if (quoted && preview.trim() === quoted) return <span className="d opt-same" data-testid="opt-preview-quoted">Sends the message quoted above.</span>;
  const same = samePreviewAs(options, i);
  if (same >= 0) return <span className="d opt-same" data-testid="opt-preview-same">Same content as option {same + 1}.</span>;
  const msg = parseMessage(preview);
  if (msg) return <MessageQuote msg={msg} testId="opt-preview-msg" />;
  return <pre className="opt-preview" data-testid="opt-preview"><LinkedText text={preview} /></pre>;
}

/** The same choices, previews and free-text input for every provider's question. */
export function QuestionFields({ questions, answers, other, disabled, onPick, onOther, attach }: {
  questions: PanelQuestion[]; answers: string[][]; other: string[]; disabled?: boolean;
  onPick: (question: number, label: string, multi: boolean) => void;
  onOther: (question: number, value: string) => void;
  attach?: FormAttach;
}) {
  // the latest answers for an upload that finishes after more typing
  const latest = useRef(other);
  latest.current = other;
  const [thumbs, setThumbs] = useState<Record<number, { path: string; url: string }[]>>({});
  const [uploading, setUploading] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const pickFor = useRef(0);
  const add = async (qi: number, files: File[]) => {
    if (!attach || !files.length) return;
    setUploading(n => n + files.length);
    for (const f of files) {
      try {
        const path = await attach.upload(f, f.type);
        const cur = splitImageRefs(latest.current[qi] || '');
        onOther(qi, joinImageRefs(cur.text, [...cur.paths, path]));
        setThumbs(t => ({ ...t, [qi]: [...(t[qi] || []), { path, url: URL.createObjectURL(f) }] }));
      } catch (e: any) { toast(`Image not attached: ${e.message}`, 'error', 8000); }
      finally { setUploading(n => n - 1); }
    }
  };
  const drop = (qi: number, path: string) => {
    const cur = splitImageRefs(latest.current[qi] || '');
    onOther(qi, joinImageRefs(cur.text, cur.paths.filter(p => p !== path)));
    setThumbs(t => ({ ...t, [qi]: (t[qi] || []).filter(x => { if (x.path === path) URL.revokeObjectURL(x.url); return x.path !== path; }) }));
  };
  return <>{questions.map((q, qi) => { const quote = quotedPreview(q.options); return <div key={qi} className="q">
    {q.header && <div className="q-head">{q.header}</div>}
    <div className="q-title"><LinkedText text={q.question} />{q.multiSelect && <span className="muted"> (multiple choice)</span>}</div>
    {quote && <MessageQuote msg={quote.msg} />}
    <div className="opts">
      {q.options.map((o, oi) => <OptButton key={oi} linked={hasLinks(o.description) || (samePreviewAs(q.options, oi) < 0 && o.preview?.trim() !== quote?.text && hasLinks(o.preview))} label={o.label} className={answers[qi]?.includes(o.label) ? 'sel' : ''}
        disabled={disabled} aria-pressed={!!answers[qi]?.includes(o.label)}
        onPick={b => { b.focus({ preventScroll: true }); onPick(qi, o.label, !!q.multiSelect); }}>
        <span className="n">{oi + 1}</span>
        <span className="opt-main"><span className="opt-label">{o.label}</span>{o.description && <span className="d"><LinkedText text={o.description} /></span>}<OptPreview options={q.options} i={oi} quoted={quote?.text} /></span>
      </OptButton>)}
      <div className={attach ? 'other-wrap with-img' : 'other-wrap'} onPaste={e => { if (!attach || disabled) return; const files = imageFiles(e.clipboardData?.files); if (files.length) { e.preventDefault(); void add(qi, files); } }}>
        <DictInput multiline className="input other-ans" data-other-answer="1" disabled={disabled}
          placeholder={q.options.length ? attach ? 'Or answer in your own words (Enter sends; paste an image too)' : 'Or answer in your own words (Enter sends)' : attach ? 'Your answer (Enter sends; paste an image too)' : 'Your answer (Enter sends)'} aria-label={q.options.length ? 'Answer in your own words' : 'Your answer'}
          value={attach ? splitImageRefs(other[qi] || '').text : other[qi] || ''}
          onValue={value => onOther(qi, attach ? joinImageRefs(value, splitImageRefs(latest.current[qi] || '').paths) : value)} />
        {attach && !disabled && <button type="button" className="other-img" data-testid="other-image" aria-label="Attach an image to this answer" title="Attach an image (or paste one into the field)"
          onClick={() => { pickFor.current = qi; picker.current?.click(); }}>{uploading ? <span className="spinner" style={{ width: 12, height: 12 }} /> : <ImagePlus size={14} />}</button>}
      </div>
      {!!thumbs[qi]?.length && <div className="other-thumbs" data-testid="other-thumbs">{thumbs[qi].map(t => <span key={t.path} className="other-thumb"><img src={t.url} alt="Attached image" />
        {!disabled && <button type="button" aria-label="Remove image" onClick={() => drop(qi, t.path)}><X size={11} /></button>}</span>)}</div>}
    </div>
  </div>; })}
  {attach && <input ref={picker} type="file" accept="image/*" multiple hidden onChange={e => { void add(pickFor.current, imageFiles(e.target.files)); e.target.value = ''; }} />}
  </>;
}
