// One session on the phone: header, transcript (auto-scroll, "Load earlier"), waiting cards pinned above the composer.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown, ChevronUp, ImagePlus, X } from 'lucide-react';
import { imagePayload } from '../imagePayload';
import { imageMessage } from '../imageMessage';
import { addPending, markSent, removePending, setSessionBusy, usePending } from '../pending';
import { sessPath } from '../api';
import type { AsyncQuestion } from '../asyncQuestions';
import type { Entry, MachineNode } from '../types';
import { sessionRoleName, type NameStyle } from '../naming';
import { Transcript } from './Transcript';
import { LinkedText } from '../components/LinkedText';
import { AsyncFormCard, WaitCard, type CardEnv } from './WaitCards';
import { EARLIER_PAGE, HISTORY_PAGE, SENT_GRACE_MS, baseName, historyQuery, mergeHistory, rowOf, sendBlock, sendHint, sentLabel, waitGroups, waitingInbox, type InboxRow, type MobileSession } from './present';
import { StateChip, ToolMark, WorkingRow, type Confirm } from './ui';
import { getSnap, putSnap } from './sessionCache';

type Api = <T>(path: string, opts?: { method?: string; body?: any }) => Promise<T>;

export function SessionView({ x, machine, sessionId, deviceId, tree, nameStyle, api, connected, canRespond, canMessage, busy, ask, respond, act, post, onBack, onError, onStatus }: {
  x: MobileSession | null; machine: string; sessionId: string; deviceId?: string; tree: MachineNode[]; nameStyle: NameStyle; api: Api; connected: boolean;
  canRespond: boolean; canMessage: boolean; busy: boolean; ask: (c: Confirm) => void; respond: (c: Confirm) => void; act: (fn: () => Promise<void>) => void; post: (path: string, body: any) => Promise<any>;
  onBack: () => void; onError: (m: string) => void; onStatus: (m: string) => void;
}) {
  const [latest, setLatest] = useState<Entry[]>([]);
  const [earlier, setEarlier] = useState<Entry[]>([]);
  const [noMore, setNoMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [forms, setForms] = useState<AsyncQuestion[]>([]);
  // 0.25.8: messages waiting in the hub's session inbox (sent while the session could not take them)
  const [inbox, setInbox] = useState<InboxRow[]>([]);
  const [text, setText] = useState('');
  // 0.25.4: screenshots pasted or picked in the composer, uploaded to the session's machine on send (as in the panel)
  const [images, setImages] = useState<{ id: string; blob: Blob; type: string; url: string }[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // 0.25.8: a message just sent shows "… is working" at once, before the hub reports the turn (cleared when it does)
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [dockOpen, setDockOpen] = useState(true);
  // 0.26.1: a message sent while the session works waits in Claude Code's own queue and is in the transcript only once
  // Claude takes it: shown at once as pending (as in the panel) instead of disappearing until then
  const pendingKey = `${machine}/${sessionId}`;
  const pending = usePending(pendingKey);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const keep = useRef<number | null>(null);
  const firstPaint = useRef(true);
  const activityRef = useRef<string | null>(null);
  activityRef.current = x?.session.lastActivity ?? null;

  const read = useCallback(async () => {
    const r = await api<{ entries: Entry[]; openQuestions?: AsyncQuestion[] }>(sessPath(machine, sessionId, '/history') + historyQuery(HISTORY_PAGE));
    setLatest(r.entries); setForms(r.openQuestions ?? []); setLoaded(true);
    putSnap(`${machine}/${sessionId}`, { latest: r.entries, forms: r.openQuestions ?? [], activity: activityRef.current });
    // older hubs do not give devices the inbox: nothing waits there then
    const q = await api<{ messages: InboxRow[] }>(sessPath(machine, sessionId, '/inbox')).catch(() => ({ messages: [] as InboxRow[] }));
    const waiting = waitingInbox(q.messages);
    setInbox(waiting); putSnap(`${machine}/${sessionId}`, { inbox: waiting });
  }, [machine, sessionId]);
  useEffect(() => {
    // 0.26.6: a session seen before (or prefetched by the list) shows at once; the read below brings it up to date
    const snap = getSnap(`${machine}/${sessionId}`);
    setLatest(snap?.latest ?? []); setEarlier(snap?.earlier ?? []); setNoMore(snap?.noMore ?? false); setLoaded(!!snap?.latest.length); setForms(snap?.forms ?? []); setInbox(snap?.inbox ?? []); setText(''); setImages(old => { old.forEach(i => URL.revokeObjectURL(i.url)); return []; }); firstPaint.current = true; atBottom.current = true;
    let alive = true;
    const tick = () => { if (document.visibilityState !== 'hidden') read().catch(e => { if (alive) onError(e.message); }); };
    tick(); const t = setInterval(tick, 5000);
    // back in the app (or the screen on again): read now, not at the next tick
    window.addEventListener('longhall:resume', tick);
    return () => { alive = false; clearInterval(t); window.removeEventListener('longhall:resume', tick); };
  }, [read]);

  const entries = mergeHistory(earlier, latest);
  const loadEarlier = async () => {
    const first = entries[0]?.line;
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const r = await api<{ entries: Entry[] }>(sessPath(machine, sessionId, '/history') + historyQuery(EARLIER_PAGE, first));
      const older = r.entries.filter(e => e.line < first);
      const key = `${machine}/${sessionId}`;
      if (older.length < EARLIER_PAGE) { setNoMore(true); putSnap(key, { noMore: true }); }
      if (older.length) { keep.current = (scroller.current?.scrollHeight ?? 0) - (scroller.current?.scrollTop ?? 0); setEarlier(prev => { const next = [...older, ...prev.filter(e => e.line >= first)]; putSnap(key, { earlier: next }); return next; }); }
    } catch (e: any) { onError(e.message); } finally { setLoadingEarlier(false); }
  };

  const s = x?.session;
  const row = x ? rowOf(x, tree, nameStyle) : null;
  // the composer grows with the text; once the text is cleared (sent), it shrinks back to one line
  useLayoutEffect(() => { const el = input.current; if (!el) return; el.style.height = 'auto'; if (text) el.style.height = `${Math.min(el.scrollHeight, 140)}px`; }, [text]);
  const working = s?.state === 'working';
  useEffect(() => { if (s) setSessionBusy(pendingKey, ['working', 'waiting', 'permission'].includes(s.state)); }, [pendingKey, s?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (working) setSentAt(null); }, [working]);
  useEffect(() => { if (sentAt === null) return; const t = setTimeout(() => setSentAt(null), SENT_GRACE_MS); return () => clearTimeout(t); }, [sentAt]);
  const group = waitGroups(tree).find(g => g.machine === machine && g.sessionId === sessionId);
  const items = (group?.items ?? []).filter(i => !(i.kind === 'form' && forms.length));
  const cards = items.length + (s?.state !== 'restarting' ? forms.length : 0);
  const showWorking = loaded && (working || sentAt !== null) && cards === 0 && !pending.length;
  // 0.26.1: a new request (a second form right after the first, as in a release session) opens the folded dock again -
  // before, a dock folded earlier stayed folded and the form looked missing until the session was opened again
  const cardKeys = [...items.map(i => i.key), ...(s?.state !== 'restarting' ? forms.map(f => f.id) : [])].join(',');
  useEffect(() => { if (cardKeys) setDockOpen(true); }, [cardKeys]);
  // open at the end; follow new entries only when already at the bottom; keep the view still after "Load earlier"
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !entries.length) return;
    if (keep.current !== null) { el.scrollTop = el.scrollHeight - keep.current; keep.current = null; return; }
    if (firstPaint.current || atBottom.current) { el.scrollTop = el.scrollHeight; firstPaint.current = false; }
  }, [entries, showWorking, inbox.length, pending.length]);
  const label = row?.name || 'Session';
  const send = async (m: string, id: string, body: string) => { await api(sessPath(m, id, '/send'), { body: { text: body, confirm: true } }); onStatus('Message sent.'); await read().catch(() => {}); };
  const upload = async (m: string, id: string, blob: Blob, type: string) => (await api<{ path: string }>(sessPath(m, id, '/upload'), { body: await imagePayload(blob, type) })).path;
  const env: CardEnv = { enabled: canRespond && !!x?.online && !busy, canMessage, ask: respond, post: async (p, b) => { const r = await post(p, b); await read().catch(() => {}); return r; }, send, sessionLabel: label,
    ...(canMessage ? { upload } : {}), onError };
  const blocked = sendBlock(x, connected);
  const tool = row?.tool;
  const canAttach = !!s && (tool !== 'codex' || (s.managed && !!x?.online));
  const addImages = (files: File[]) => {
    const picked = files.filter(f => f.type.startsWith('image/'));
    if (!picked.length) return false;
    setImages(old => [...old, ...picked.map(f => ({ id: Math.random().toString(36).slice(2), blob: f as Blob, type: f.type, url: URL.createObjectURL(f) }))].slice(0, 6));
    return true;
  };
  const dropImage = (id: string) => setImages(old => old.filter(i => { if (i.id === id) URL.revokeObjectURL(i.url); return i.id !== id; }));
  const ready = !!text.trim() || (images.length > 0 && tool !== 'codex');
  const submit = () => {
    const body = text, attached = images.slice();
    const run = async () => {
      // 0.25.8: the box empties at once (as in the panel), so the next message can be typed while this one goes;
      // a refused send puts the text back when nothing new was typed meanwhile
      setText(''); setImages([]);
      const pendingId = addPending(pendingKey, body, attached.map(a => a.blob));
      atBottom.current = true;
      try {
        const paths: string[] = [];
        for (const a of attached) paths.push((await api<{ path: string }>(sessPath(machine, sessionId, '/upload'), { body: await imagePayload(a.blob, a.type) })).path);
        // Claude and Antigravity read an image from its path in the message; Codex gets the images natively
        const payload = tool === 'codex' ? { text: body, ...(paths.length ? { images: paths } : {}) } : { text: imageMessage(body, paths, tool === 'antigravity') };
        const r = await api<any>(sessPath(machine, sessionId, '/send'), { body: { ...payload, confirm: true } });
        attached.forEach(i => URL.revokeObjectURL(i.url));
        // queued on the hub: the inbox row shows it; otherwise pending until the transcript has it
        if (r?.queued) removePending(pendingId); else markSent(pendingId, r?.steered ? 'steered' : 'sent');
        if (!r?.queued) setSentAt(Date.now());
        onStatus(sentLabel(r, paths.length)); atBottom.current = true; await read().catch(() => {});
      } catch (e) {
        removePending(pendingId);
        setText(t => t || body); setImages(old => old.length ? old : attached);
        throw e;
      }
    };
    if (s && !s.managed) ask({ title: 'Send to this session?', detail: `This session was started outside Longhall:\n${label} · ${machine}\n\n${body.length > 400 ? `${body.slice(0, 400)}…` : body}`, run });
    else act(run);
  };
  const cancelQueued = (id: number) => act(async () => { await api(`/api/inbox/${id}/cancel`, { body: {} }); onStatus('Queued message withdrawn.'); await read().catch(() => {}); });
  const steer = !!tree.find(m => m.name === machine)?.info?.features?.includes?.('agy-steer');
  const role = s ? sessionRoleName(s, nameStyle).text : '';
  return <div className="m-screen m-session" data-testid="mobile-session">
    <header className="m-head m-head-session">
      <button type="button" className="m-icon-btn" aria-label="Back to sessions" onClick={onBack}><ArrowLeft size={22} /></button>
      {row && <ToolMark tool={row.tool} />}
      <div className="m-head-title">
        <h1 title={label}>{label}</h1>
        <div className="m-head-sub">{[baseName(s?.groupCwd || s?.cwd), machine, role].filter(Boolean).join(' · ')}</div>
      </div>
      {row ? <StateChip chip={row.chip} /> : <span className="m-chip m-chip-offline">Unavailable</span>}
    </header>
    <div className="m-scroll" ref={scroller} onScroll={e => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {!noMore && entries.length > 0 && entries[0].line > 1 && <button type="button" className="m-btn m-btn-ghost m-earlier" disabled={loadingEarlier} onClick={loadEarlier}>{loadingEarlier ? 'Loading…' : 'Load earlier'}</button>}
      {!loaded ? <p className="m-empty">Loading the conversation…</p> : !entries.length && !pending.length ? <p className="m-empty">No messages yet.</p> : <Transcript entries={entries} working={working} pending={pending} />}
      {loaded && inbox.length > 0 && <div className="m-inbox" data-testid="mobile-inbox">{inbox.map(r => <div key={r.id} className="m-msg-user queued" data-testid="inbox-row">
        <div className="m-bubble"><LinkedText text={r.text} /><div className="m-inbox-meta"><span>{r.status === 'delivering' ? 'Delivering…' : 'Waiting for the session'}</span>
          {r.status === 'queued' && r.actor === `device:${deviceId}` && <button type="button" className="m-link-btn" disabled={busy || !connected} onClick={() => cancelQueued(r.id)}>Withdraw</button>}</div></div>
      </div>)}</div>}
      {showWorking && <WorkingRow tool={tool} starting={!working} />}
    </div>
    <div className="m-dock">
      {cards > 0 && <div className="m-pinned" data-testid="pinned-cards">
        <button type="button" className="m-pinned-bar" aria-expanded={dockOpen} onClick={() => setDockOpen(!dockOpen)}><span className="m-dot-needs" aria-hidden="true" />{cards === 1 ? '1 item needs you' : `${cards} items need you`}{dockOpen ? <ChevronDown size={16} /> : <ChevronUp size={16} />}</button>
        {dockOpen && <div className="m-pinned-list">
          {!canRespond && <p className="m-muted m-pad">Read-only device: answer these in the panel.</p>}
          {items.map(i => <WaitCard key={i.key} item={i} env={env} />)}
          {s?.state !== 'restarting' && forms.map(f => <AsyncFormCard key={f.id} machine={machine} sessionId={sessionId} form={f} env={env} />)}
        </div>}
      </div>}
      {canMessage && images.length > 0 && <div className="m-attachments" data-testid="attachments">{images.map(i => <span key={i.id} className="m-thumb"><img src={i.url} alt="Attached image" /><button type="button" className="m-thumb-x" aria-label="Remove image" onClick={() => dropImage(i.id)}><X size={14} /></button></span>)}</div>}
      {canMessage ? <form className="m-composer" onSubmit={e => { e.preventDefault(); if (!blocked && ready && !busy) submit(); }}>
        {/* 0.26.1: the text takes the whole width; the image and send buttons sit in a slim row under it, inside the box */}
        <div className="m-compose-box" onClick={e => { if (e.target === e.currentTarget) input.current?.focus(); }}>
          <textarea ref={input} className="m-compose-input" aria-label="Message" rows={1} value={text} maxLength={32000} placeholder={blocked || sendHint(x, label, steer)} disabled={!connected} onPaste={e => { if (canAttach && addImages([...e.clipboardData.files])) e.preventDefault(); }} onChange={e => setText(e.target.value)} />
          <div className="m-compose-bar">
            {canAttach && <><button type="button" className="m-attach" aria-label="Attach an image" disabled={!connected || images.length >= 6} onClick={() => picker.current?.click()}><ImagePlus size={19} /></button>
              <input ref={picker} type="file" accept="image/*" multiple hidden data-testid="image-picker" onChange={e => { addImages([...(e.target.files || [])]); e.target.value = ''; }} /></>}
            <span className="m-compose-hint">{images.length ? `${images.length === 1 ? '1 image' : `${images.length} images`} attached` : ''}</span>
            <button className="m-send" aria-label="Send message" disabled={busy || !!blocked || !ready}><ArrowUp size={18} /></button>
          </div>
        </div>
      </form> : <p className="m-readonly">This device has read-only access.</p>}
    </div>
  </div>;
}
