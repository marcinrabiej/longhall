// The right panel's file preview (0.23.43): images, Markdown, PDF, text and tables of a file the session named.
import { useEffect, useMemo, useRef, useState } from 'react';
import { StickyNote, X, ChevronLeft, ChevronRight, Maximize2, Minimize2, RotateCw, Download, FolderOpen, ExternalLink, Copy, FileText, Lock, AlertTriangle, Code2, BookOpen, WrapText, ArrowLeft } from 'lucide-react';
import { api, ApiError, sessPath } from '../api';
import { cls, homeShort } from '../util';
import { toast, useStore } from '../store';
import { IN_MAC_APP } from '../linkify';
import { fileUrl, closeFile, stepFile, setStage, reloadFile, parseTable, type OpenFile, type Stage } from '../filePreview';
import { Markdown } from './Markdown';

interface Info { path: string; name: string; dir: string; size: number; mtime: string; kind: 'image' | 'markdown' | 'pdf' | 'office' | 'text' | 'video' | 'audio' | 'other'; mediaType: string; tooLarge: boolean; truncated?: boolean; converter?: boolean; hasNotes?: boolean }

export const fmtBytes = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`;

export function FilePreview({ file, stage, v, platform, onBack }: { file: OpenFile; stage: Stage; v: number; platform?: string; onBack?: () => void }) {
  const { machine, sessionId, path, list } = file;
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState<{ refused: boolean; message: string } | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [source, setSource] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [actual, setActual] = useState(false);
  const [dims, setDims] = useState<string | null>(null);
  // 0.24.2: office files: the converted PDF loads (conversion can take a while) and the speaker notes of a presentation
  const [pdfLoaded, setPdfLoaded] = useState(false);
  const [notesOpen, setNotesOpen] = useState(() => localStorage.getItem('longhall.filePreview.notes') === '1');
  const [notes, setNotes] = useState<{ slide: number; text: string }[] | null | 'error'>(null);
  const body = useRef<HTMLDivElement>(null);
  const url = fileUrl(machine, sessionId, path, { v });
  // 0.27.7: films and sound play here, read in parts through the hub (agents with media-stream); a format the browser
  // cannot play says so, with Open on the Mac
  const streamUrl = `${url}&stream=1`;
  const features = useStore(st => st.tree.find(m => m.name === machine)?.info?.features ?? null);
  const [mediaFailed, setMediaFailed] = useState<string | null>(null);
  // 0.26.5: an .html file is shown as a page (scripts, styles, files next to it) in a sandboxed frame; Source on demand
  const isHtml = /\.(html?|xhtml)$/i.test(path);
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  // 0.26.7: a page runs without the internet unless the user allows web resources for it (security review M1)
  const [pageWeb, setPageWeb] = useState(false);
  const allowWeb = async () => {
    if (!info) return;
    try { const p = await api<{ url: string }>(sessPath(machine, sessionId, '/page'), { body: { path: info.path, web: true } }); setPageWeb(true); setPageUrl(p.url); }
    catch (e: any) { setErr({ refused: false, message: e?.message || String(e) }); }
  };
  const loadText = async (live: () => boolean) => {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new ApiError(r.status, String(r.status), (await r.text()).slice(0, 300));
    const t = await r.text();
    if (live()) setText(t);
  };

  useEffect(() => {
    let live = true;
    setInfo(null); setErr(null); setText(null); setDims(null); setActual(false); setPdfLoaded(false); setNotes(null); setPageUrl(null); setPageWeb(false);
    body.current?.scrollTo(0, 0);
    api<Info>(fileUrl(machine, sessionId, path, { info: true, v })).then(async i => {
      if (!live) return;
      setInfo(i);
      // office: the agent converts first (a small answer), then the frame loads the PDF from its cache
      if (i.kind === 'office' && i.converter && !i.tooLarge) api(`${fileUrl(machine, sessionId, path, { info: true, v })}&prepare=1`).then(() => { if (live) setPdfLoaded(true); }, (e: any) => { if (live) setErr({ refused: false, message: e?.message || 'LibreOffice could not convert the file' }); });
      if (i.kind === 'office' && i.hasNotes) api<{ notes: { slide: number; text: string }[] | null }>(`${fileUrl(machine, sessionId, path, { v })}&notes=1`).then(n => { if (live) setNotes(n.notes || []); }, () => { if (live) setNotes('error'); });
      if (isHtml && i.kind === 'text' && !i.tooLarge) {
        const p = await api<{ url: string }>(sessPath(machine, sessionId, '/page'), { body: { path: i.path } });
        if (live) setPageUrl(p.url);
      } else if ((i.kind === 'text' || i.kind === 'markdown') && !i.tooLarge) await loadText(() => live);
    }).catch((e: any) => {
      if (!live) return;
      const m = e instanceof ApiError ? e.message : String(e?.message || e);
      setErr({ refused: /not shown/.test(m) || (e instanceof ApiError && e.status === 403), message: e instanceof ApiError && e.status === 403 && !/not shown/.test(m) ? 'The file preview is for the panel only.' : m.replace(/^not shown: /, '') });
    });
    return () => { live = false; };
  }, [machine, sessionId, path, v]);

  // the source of a page loads only when asked for
  useEffect(() => {
    if (!isHtml || !source || !info || text !== null || err) return;
    let live = true;
    loadText(() => live).catch((e: any) => { if (live) setErr({ refused: false, message: String(e?.message || e) }); });
    return () => { live = false; };
  }, [isHtml, source, info, text]);

  // ← → flip through the files of the message, unless typing; Escape closes (a lightbox or menu handles its own first)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.lightbox, .modal-back, .ctx-menu')) { e.preventDefault(); closeFile(); }
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.metaKey && !e.altKey && !e.ctrlKey && list.length > 1) { e.preventDefault(); stepFile(e.key === 'ArrowRight' ? 1 : -1); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [list.length]);

  const kind = info?.kind;
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] || '').toLowerCase();
  const table = useMemo(() => (text !== null && (ext === 'csv' || ext === 'tsv') ? parseTable(text, ext === 'tsv') : null), [text, ext]);
  const json = useMemo(() => {
    if (text === null || ext !== 'json' || info?.truncated) return null;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return null; }
  }, [text, ext, info?.truncated]);
  const idx = list.indexOf(path);
  const onMac = platform === 'darwin';
  const reveal = async (mode: 'reveal' | 'open') => {
    try { await api(sessPath(machine, sessionId, '/reveal'), { body: { path, mode } }); toast(mode === 'open' ? 'Opened on the Mac' : 'Shown in Finder on the Mac', 'ok', 2000); }
    catch (e: any) { toast(`Not opened: ${e.message}`, 'error', 6000); }
  };
  const copy = () => { navigator.clipboard?.writeText(info?.path || path).then(() => toast('Path copied', 'ok', 1500), () => {}); };
  const name = info?.name || path.split('/').pop() || path;
  const hasRendered = kind === 'markdown' || !!table || !!json || (isHtml && !!pageUrl);

  return (
    <section className={cls('fp', `fp-k-${kind || 'loading'}`)} data-testid="file-preview" aria-label={`Preview of ${name}`}>
      <header className="fp-head">
        {onBack && <button className="btn ghost icon sm only-mobile" onClick={onBack} aria-label="Back to the conversation" title="Back"><ArrowLeft size={16} /></button>}
        <div className="fp-title">
          <div className="fp-name" title={info?.path || path}><FileText size={14} /><span>{name}</span></div>
          <button type="button" className="fp-dir" onClick={copy} title="Copy the full path" data-testid="fp-copy">{homeShort(info?.dir || path.replace(/\/[^/]*$/, ''))}<Copy size={11} /></button>
        </div>
        {list.length > 1 && <div className="fp-nav" data-testid="fp-nav">
          <button className="btn ghost icon sm" onClick={() => stepFile(-1)} aria-label="Previous file" title="Previous file (←)"><ChevronLeft size={16} /></button>
          <span className="fp-count">{idx + 1} / {list.length}</span>
          <button className="btn ghost icon sm" onClick={() => stepFile(1)} aria-label="Next file" title="Next file (→)" data-testid="fp-next"><ChevronRight size={16} /></button>
        </div>}
        <div className="fp-actions">
          {info?.kind === 'office' && info.hasNotes && <button className={cls('btn ghost icon sm', notesOpen && 'active')} onClick={() => setNotesOpen(o => { localStorage.setItem('longhall.filePreview.notes', o ? '0' : '1'); return !o; })} title={notesOpen ? 'Hide speaker notes' : 'Show speaker notes'} aria-label="Speaker notes" data-testid="fp-notes-toggle"><StickyNote size={15} /></button>}
          {hasRendered && <button className={cls('btn ghost icon sm', source && 'active')} onClick={() => setSource(s => !s)} title={source ? (isHtml ? 'Show the page' : 'Show formatted') : 'Show source'} aria-label={source ? (isHtml ? 'Show the page' : 'Show formatted') : 'Show source'} data-testid="fp-source">{source ? <BookOpen size={15} /> : <Code2 size={15} />}</button>}
          {(kind === 'text' || source) && !table && !(isHtml && pageUrl && !source) && <button className={cls('btn ghost icon sm', wrap && 'active')} onClick={() => setWrap(w => !w)} title={wrap ? 'Do not wrap lines' : 'Wrap lines'} aria-label="Wrap lines"><WrapText size={15} /></button>}
          <button className="btn ghost icon sm only-desktop" onClick={() => setStage(stage === 'wide' ? 'normal' : 'wide')} title={stage === 'wide' ? 'Narrower panel' : 'Wider panel'} aria-label={stage === 'wide' ? 'Narrower panel' : 'Wider panel'} data-testid="fp-stage">{stage === 'wide' ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
          <button className="btn ghost icon sm" onClick={reloadFile} title="Reload (the file may have changed)" aria-label="Reload"><RotateCw size={14} /></button>
          {onMac && <button className="btn ghost icon sm" onClick={() => reveal('open')} title="Open on the Mac in its default app" aria-label="Open on the Mac" data-testid="fp-open-mac"><ExternalLink size={15} /></button>}
          {onMac && <button className="btn ghost icon sm" onClick={() => reveal('reveal')} title="Show in Finder" aria-label="Show in Finder"><FolderOpen size={15} /></button>}
          {info && !info.tooLarge && !((kind === 'video' || kind === 'audio') && info.size > 25 * 1048576) && !IN_MAC_APP && <a className="btn ghost icon sm" href={fileUrl(machine, sessionId, path, { download: true })} download={name} title="Download" aria-label="Download"><Download size={15} /></a>}
          <button className="btn ghost icon sm" onClick={closeFile} title="Close (Esc)" aria-label="Close preview" data-testid="fp-close"><X size={16} /></button>
        </div>
      </header>
      <div className={cls('fp-body', (kind === 'image' || kind === 'video') && 'fp-img-body', actual && 'actual')} ref={body} data-testid="fp-body">
        {err ? <div className="fp-msg" data-testid="fp-error">{err.refused ? <Lock size={18} /> : <AlertTriangle size={18} />}<div><b>{err.refused ? 'Not shown' : 'Cannot show this file'}</b><p>{err.message}</p></div></div>
          : !info ? <div className="fp-msg faint"><span className="spinner" /> Loading…</div>
          : kind === 'video' || kind === 'audio' ? (features && !features.includes('media-stream')
              ? <div className="fp-msg" data-testid="fp-other"><FileText size={18} /><div><b>Update Longhall on {machine} to play it here</b><p>{fmtBytes(info.size)}{onMac ? ' - or open it on the Mac.' : '.'}</p></div></div>
              : mediaFailed === streamUrl
              ? <div className="fp-msg" data-testid="fp-media-error"><AlertTriangle size={18} /><div><b>This {kind === 'video' ? 'film' : 'sound file'} does not play in the panel</b><p>The browser cannot play this format ({info.mediaType}).{onMac ? ' Open it on the Mac instead:' : ''}</p>{onMac && <button className="btn sm" onClick={() => reveal('open')} data-testid="fp-media-open-mac"><ExternalLink size={13} /> Open on the Mac</button>}</div></div>
              : kind === 'video'
              ? <video key={streamUrl} className="fp-video" src={streamUrl} controls preload="metadata" playsInline data-testid="fp-video" onError={() => setMediaFailed(streamUrl)} onLoadedMetadata={e => { const t = e.currentTarget; if (t.videoWidth) setDims(`${t.videoWidth} × ${t.videoHeight}`); }} />
              : <div className="fp-audio-wrap"><audio key={streamUrl} className="fp-audio" src={streamUrl} controls preload="metadata" data-testid="fp-audio" onError={() => setMediaFailed(streamUrl)} /></div>)
          : info.tooLarge || kind === 'other' ? <div className="fp-msg" data-testid="fp-other"><FileText size={18} /><div><b>{info.tooLarge ? 'Too large to preview' : 'No preview for this file type'}</b><p>{fmtBytes(info.size)}{onMac ? ' - open it on the Mac or download it.' : ' - download it.'}</p></div></div>
          : kind === 'image' ? <img src={url} alt={name} className="fp-img" data-testid="fp-img" title={actual ? 'Fit to the panel' : 'Actual size'} onClick={() => setActual(a => !a)} onLoad={e => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} onError={() => setErr({ refused: false, message: 'The image could not be loaded.' })} />
          : kind === 'pdf' ? <iframe className="fp-pdf" src={url} title={name} data-testid="fp-pdf" />
          : kind === 'office' && !info.converter ? <div className="fp-msg" data-testid="fp-other"><FileText size={18} /><div><b>No converter on this machine</b><p>LibreOffice is needed to preview office files here{onMac ? ' - open it on the Mac instead.' : '.'}</p></div></div>
          : kind === 'office' ? <div className={cls('fp-office', notesOpen && info.hasNotes && 'with-notes')}>
              <div className="fp-office-doc">
                {!pdfLoaded ? <div className="fp-msg faint fp-converting" data-testid="fp-converting"><span className="spinner" /> Converting with LibreOffice… the first time takes a few seconds.</div>
                  : <iframe className="fp-pdf" src={url} title={name} data-testid="fp-pdf" />}
              </div>
              {notesOpen && info.hasNotes && <div className="fp-notes" data-testid="fp-notes">
                <div className="fp-notes-h"><StickyNote size={13} /> Speaker notes</div>
                {notes === null ? <div className="faint"><span className="spinner" /> Reading the notes…</div>
                  : notes === 'error' ? <div className="faint">The notes could not be read.</div>
                  : !notes.some(n => n.text) ? <div className="faint">This presentation has no speaker notes.</div>
                  : notes.map(n => <div key={n.slide} className={cls('fp-note', !n.text && 'empty')} data-testid="fp-note"><span className="fp-note-n">Slide {n.slide}</span>{n.text ? <p>{n.text}</p> : <p className="faint">no notes</p>}</div>)}
              </div>}
            </div>
          : isHtml && pageUrl && !source ? <iframe className="fp-pdf fp-page" src={pageUrl} title={name} data-testid="fp-page" sandbox={pageWeb ? 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-forms allow-downloads' : 'allow-scripts allow-modals allow-downloads'} />
          : text === null ? <div className="fp-msg faint"><span className="spinner" /> Loading…</div>
          : kind === 'markdown' && !source ? <div className="fp-md"><Markdown text={text} files={{ machine, sessionId, dir: info.dir, v }} /></div>
          : table && !source ? <div className="fp-table-wrap"><table className="fp-table" data-testid="fp-table"><thead><tr>{table[0].map((c, i) => <th key={i}>{c}</th>)}</tr></thead><tbody>{table.slice(1).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
          : <pre className={cls('fp-text', wrap && 'wrap')} data-testid="fp-text">{json && !source ? json : text}</pre>}
      </div>
      {info && !err && <footer className="fp-foot">
        <span>{fmtBytes(info.size)}{dims ? ` · ${dims}` : ''}{info.truncated && (!isHtml || source) ? ' · first 2 MB shown' : ''}</span>
        <span title={info.mtime}>changed {new Date(info.mtime).toLocaleString()}</span>
        {kind === 'pdf' && !IN_MAC_APP && <a href={url} target="_blank" rel="noreferrer">open in a tab</a>}
        {isHtml && pageUrl && !source && !pageWeb && <button type="button" className="btn ghost sm" data-testid="fp-page-web" onClick={allowWeb} title="This page runs without the internet, so it cannot send the files next to it anywhere. Allow fonts, libraries and images from the web only for a page you trust.">Allow web resources</button>}
        {isHtml && pageUrl && !source && !IN_MAC_APP && <a href={pageUrl} target="_blank" rel="noreferrer" data-testid="fp-page-tab">open in a tab</a>}
      </footer>}
    </section>
  );
}
