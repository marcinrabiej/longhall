// One session on the phone: header, transcript (auto-scroll, "Load earlier"), waiting cards pinned above the composer.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown, ChevronUp, ImagePlus, MoreHorizontal, X } from 'lucide-react';
import { SessionMenu, menuActions } from './SessionMenu';
import { imagePayload } from '../imagePayload';
import { imageMessage } from '../imageMessage';
import { addPending, markFailed, markSending, markSent, removePending, setSessionBusy, usePending, type PendingMsg } from '../pending';
import { ApiError, sessPath } from '../api';
import type { AsyncQuestion } from '../asyncQuestions';
import type { Entry, MachineNode } from '../types';
import { sessionRoleName, type NameStyle } from '../naming';
import { Transcript, UploadLoader } from './Transcript';
import { LinkedText } from '../components/LinkedText';
import { AsyncFormCard, WaitCard, type CardEnv } from './WaitCards';
import { AFTER_PAGE, EARLIER_PAGE, HISTORY_PAGE, SENT_GRACE_MS, SHOW_ENTRIES, afterUsable, appendAfter, baseName, extendLatest, historyGap, showFrom, historyQuery, keepIfSame, mergeHistory, rowOf, sendBlock, sendHint, waitGroups, waitingInbox, type InboxRow, type MobileSession } from './present';
import { StateChip, ToolMark, WorkingRow, type Confirm } from './ui';
import { getSnap, putSnap } from './sessionCache';

type Api = <T>(path: string, opts?: { method?: string; body?: any }) => Promise<T>;

const uploadCache = new Map<string, Promise<string>>();

/** 0.26.14: how long a send waits out a hub or machine that is away for a moment before it is shown as not sent. */
const RETRY_FOR_MS = 45e3;
/** A failure worth retrying: no answer at all, the hub away (502-504) or the machine offline (an agent restart). */
export function transientSend(e: any): boolean {
  if (!(e instanceof ApiError)) return true;
  return e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504 || e.code === 'OFFLINE';
}

export function SessionView({ x, machine, sessionId, deviceId, tree, nameStyle, api, connected, canRespond, canMessage, busy, ask, respond, act, post, onBack, onOpen, onError, onStatus, banner }: {
  x: MobileSession | null; machine: string; sessionId: string; deviceId?: string; tree: MachineNode[]; nameStyle: NameStyle; api: Api; connected: boolean;
  canRespond: boolean; canMessage: boolean; busy: boolean; ask: (c: Confirm) => void; respond: (c: Confirm) => void; act: (fn: () => Promise<void>) => void; post: (path: string, body: any) => Promise<any>;
  onBack: () => void; onOpen?: (machine: string, sessionId: string) => void; onError: (m: string) => void; onStatus: (m: string) => void;
  /** 0.26.12: the app update banner, under the header */ banner?: ReactNode;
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
  const sendChain = useRef<Promise<void>>(Promise.resolve());
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  const latestRef = useRef<Entry[]>([]);
  // 0.26.10: thumbnails of images sent to this session (hub: json=1, only this session's uploads); kept while the app runs
  const loadUpload = useCallback((name: string) => {
    const k = `${machine}/${sessionId}/${name}`;
    let p = uploadCache.get(k);
    if (!p) {
      p = api<{ mediaType: string; data: string }>(sessPath(machine, sessionId, `/image?upload=${encodeURIComponent(name)}&json=1`)).then(r => `data:${r.mediaType};base64,${r.data}`);
      p.catch(() => uploadCache.delete(k));
      uploadCache.set(k, p);
      while (uploadCache.size > 40) uploadCache.delete(uploadCache.keys().next().value!);
    }
    return p;
  }, [machine, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  const shownKey = useRef('');
  const keep = useRef<number | null>(null);
  const firstPaint = useRef(true);
  const activityRef = useRef<string | null>(null);
  activityRef.current = x?.session.lastActivity ?? null;

  const read = useCallback(async () => {
    type Page = { entries: Entry[]; openQuestions?: AsyncQuestion[]; totalLines?: number };
    const key = `${machine}/${sessionId}`;
    let latest: Entry[] | null = null, forms: AsyncQuestion[] = [];
    // 0.26.23: with a conversation on the screen, ask only for what came after its newest entry (a few hundred bytes
    // when nothing happened) instead of the whole last page every 5 s. An answer that cannot be trusted (too far
    // behind after a long pause, a transcript that restarted) falls through to the usual read below
    const last = latestRef.current.length ? latestRef.current[latestRef.current.length - 1].line : 0;
    if (last) {
      const r = await api<Page>(sessPath(machine, sessionId, '/history') + historyQuery(AFTER_PAGE, null, last));
      if (shownKey.current !== key) return; // another session opened meanwhile
      if (afterUsable(last, r)) { latest = appendAfter(latestRef.current, r.entries); forms = r.openQuestions ?? []; }
    }
    if (!latest) {
      const r = await api<Page>(sessPath(machine, sessionId, '/history') + historyQuery(HISTORY_PAGE));
      // 0.26.9: add the newest page to what was read before (a busy turn pushed the user's message out of a replaced
      // window); after a pause (screen off) older pages close the gap, at most a few, else the view starts anew
      if (shownKey.current !== key) return;
      let next = r.entries;
      const prev = latestRef.current;
      for (let i = 0, full = next.length >= HISTORY_PAGE; i < 3 && historyGap(prev, next, full); i++) {
        const older = await api<{ entries: Entry[] }>(sessPath(machine, sessionId, '/history') + historyQuery(EARLIER_PAGE, next[0].line));
        const add = older.entries.filter(e => e.line < next[0].line);
        if (!add.length) break;
        next = [...add, ...next]; full = older.entries.length >= EARLIER_PAGE;
      }
      if (shownKey.current !== key) return;
      latest = keepIfSame(latestRef.current, extendLatest(latestRef.current, next), next.length); forms = r.openQuestions ?? [];
    }
    latestRef.current = latest;
    setLatest(latest); setForms(old => (JSON.stringify(old) === JSON.stringify(forms) ? old : forms)); setLoaded(true);
    putSnap(`${machine}/${sessionId}`, { latest, forms, activity: activityRef.current });
    // older hubs do not give devices the inbox: nothing waits there then
    const q = await api<{ messages: InboxRow[] }>(sessPath(machine, sessionId, '/inbox')).catch(() => ({ messages: [] as InboxRow[] }));
    const waiting = waitingInbox(q.messages);
    setInbox(old => (JSON.stringify(old) === JSON.stringify(waiting) ? old : waiting)); putSnap(`${machine}/${sessionId}`, { inbox: waiting });
  }, [machine, sessionId]);
  useEffect(() => {
    // 0.26.6: a session seen before (or prefetched by the list) shows at once; the read below brings it up to date
    const snap = getSnap(`${machine}/${sessionId}`);
    latestRef.current = snap?.latest ?? []; shownKey.current = `${machine}/${sessionId}`;
    setLatest(snap?.latest ?? []); setEarlier(snap?.earlier ?? []); setNoMore(snap?.noMore ?? false); setLoaded(!!snap?.latest.length); setForms(snap?.forms ?? []); setInbox(snap?.inbox ?? []); setText(''); setImages(old => { old.forEach(i => URL.revokeObjectURL(i.url)); return []; }); firstPaint.current = true; atBottom.current = true; from.current = null;
    let alive = true;
    const tick = () => { if (document.visibilityState !== 'hidden') read().catch(e => { if (alive) onError(e.message); }); };
    tick(); const t = setInterval(tick, 5000);
    // back in the app (or the screen on again): read now, not at the next tick
    window.addEventListener('longhall:resume', tick);
    return () => { alive = false; clearInterval(t); window.removeEventListener('longhall:resume', tick); };
  }, [read]);

  // 0.26.21: one list for as long as the history is the same. Before, every render made a new one, so the whole
  // conversation was built and rendered again on each key press, each tap and three times per 5 s poll
  const entries = useMemo(() => mergeHistory(earlier, latest), [earlier, latest]);
  // 0.26.23: only the newest SHOW_ENTRIES entries are on the screen; "Load earlier" first shows more of what the phone
  // already has, then asks the hub. Before, a long turn kept up to 1500 entries mounted and every poll that brought
  // something laid the whole conversation out again (seconds of work on a phone). The window follows the end only
  // while the view is at the bottom; scrolled up, what is on the screen stays where it is.
  const from = useRef<number | null>(null);
  const [reveal, setReveal] = useState(0);
  const shown = useMemo(() => {
    const i = showFrom(entries, from.current, atBottom.current);
    from.current = i > 0 ? entries[i].line : null;
    return i > 0 ? entries.slice(i) : entries;
  }, [entries, reveal]); // eslint-disable-line react-hooks/exhaustive-deps
  const hidden = entries.length - shown.length;
  const loadEarlier = async () => {
    if (hidden > 0) {
      keep.current = (scroller.current?.scrollHeight ?? 0) - (scroller.current?.scrollTop ?? 0); atBottom.current = false;
      from.current = entries[Math.max(0, hidden - SHOW_ENTRIES)].line; setReveal(n => n + 1);
      return;
    }
    const first = entries[0]?.line;
    if (!first) return;
    setLoadingEarlier(true);
    try {
      const r = await api<{ entries: Entry[] }>(sessPath(machine, sessionId, '/history') + historyQuery(EARLIER_PAGE, first));
      const older = r.entries.filter(e => e.line < first);
      const key = `${machine}/${sessionId}`;
      if (older.length < EARLIER_PAGE) { setNoMore(true); putSnap(key, { noMore: true }); }
      if (older.length) { keep.current = (scroller.current?.scrollHeight ?? 0) - (scroller.current?.scrollTop ?? 0); atBottom.current = false; from.current = older[0].line; setEarlier(prev => { const next = [...older, ...prev.filter(e => e.line >= first)]; putSnap(key, { earlier: next }); return next; }); }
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
    if (!el || !shown.length) return;
    if (keep.current !== null) { el.scrollTop = el.scrollHeight - keep.current; keep.current = null; return; }
    if (firstPaint.current || atBottom.current) { el.scrollTop = el.scrollHeight; firstPaint.current = false; }
  }, [shown, showWorking, inbox.length, pending.length]);
  const label = row?.name || 'Session';
  const send = async (m: string, id: string, body: string) => { await api(sessPath(m, id, '/send'), { body: { text: body, confirm: true } }); await read().catch(() => {}); };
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
  // 0.26.14: what a message needs to be sent again (Retry) - its text, images and the paths already uploaded
  const outbox = useRef(new Map<number, { body: string; attached: typeof images; paths: string[] }>());
  const deliver = async (pendingId: number) => {
    const job = outbox.current.get(pendingId);
    if (!job) return;
    const { body, attached } = job;
    atBottom.current = true;
    // a hub or machine that is away for a moment (agent restart, Wi-Fi, Tailscale waking up) is waited out: the message
    // stays in the conversation as "Waiting for the machine…" and goes as soon as it can, up to RETRY_FOR_MS
    const started = Date.now();
    for (;;) {
      try {
        for (const a of attached.slice(job.paths.length)) job.paths.push((await api<{ path: string }>(sessPath(machine, sessionId, '/upload'), { body: await imagePayload(a.blob, a.type) })).path);
        // Claude and Antigravity read an image from its path in the message; Codex gets the images natively
        const payload = tool === 'codex' ? { text: body, ...(job.paths.length ? { images: job.paths } : {}) } : { text: imageMessage(body, job.paths, tool === 'antigravity') };
        const r = await api<any>(sessPath(machine, sessionId, '/send'), { body: { ...payload, confirm: true } });
        outbox.current.delete(pendingId);
        attached.forEach(i => URL.revokeObjectURL(i.url));
        // queued on the hub: the inbox row shows it; otherwise pending until the transcript has it
        if (r?.queued) removePending(pendingId); else markSent(pendingId, r?.steered ? 'steered' : 'sent');
        if (!r?.queued) setSentAt(Date.now());
        atBottom.current = true; await read().catch(() => {});
        return;
      } catch (e: any) {
        if (transientSend(e) && Date.now() - started < RETRY_FOR_MS) { markSending(pendingId, 'Waiting for the machine…'); await new Promise(res => setTimeout(res, 2000)); continue; }
        // 0.26.14: the message stays in the conversation with Retry and Edit; the box and the keyboard are left alone
        markFailed(pendingId, e?.message || String(e));
        return;
      }
    }
  };
  const submit = () => {
    const body = text, attached = images.slice();
    const start = () => {
      // 0.25.8: the box empties at once (as in the panel), so the next message can be typed while this one goes
      setText(''); setImages([]);
      const pendingId = addPending(pendingKey, body, attached.map(a => a.blob));
      outbox.current.set(pendingId, { body, attached, paths: [] });
      return pendingId;
    };
    if (s && !s.managed) ask({ title: 'Send to this session?', detail: `This session was started outside Longhall:\n${label} · ${machine}\n\n${body.length > 400 ? `${body.slice(0, 400)}…` : body}`, run: async () => { const id = start(); await deliver(id); } });
    // 0.26.9: the message leaves the box at once and goes in the background (in order, one after another), so the
    // screen never waits for the hub
    else { const id = start(); sendChain.current = sendChain.current.then(() => deliver(id)).catch((e: any) => onError(e?.message || String(e))); }
  };
  const onPending = useCallback((m: PendingMsg, action: 'retry' | 'edit') => {
    if (action === 'retry') { markSending(m.id); sendChain.current = sendChain.current.then(() => deliver(m.id)).catch((e: any) => onError(e?.message || String(e))); return; }
    // Edit: the text (and images) back in the box when it is empty; the failed bubble goes
    const job = outbox.current.get(m.id);
    outbox.current.delete(m.id);
    removePending(m.id);
    if (job) { setText(t => t || job.body); setImages(old => old.length ? old : job.attached); }
    input.current?.focus();
  }, [machine, sessionId, tool]); // eslint-disable-line react-hooks/exhaustive-deps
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
      {s && <button type="button" className="m-icon-btn" aria-label="Session menu" data-testid="session-menu-open" onClick={() => setMenu(true)}><MoreHorizontal size={22} /></button>}
    </header>
    {menu && s && <SessionMenu s={s} machine={machine} role={role} api={api} actions={menuActions(s, tree.find(m => m.name === machine)?.info?.features || [], canRespond, !!x?.online)} onClose={closeMenu}
      onRestart={() => { setMenu(false); ask({ title: 'Restart this session?', detail: `${label} · ${machine}\nThe session stops and starts again with the same conversation and settings. A running turn is interrupted.`, confirmLabel: 'Restart',
        run: async () => { await api(sessPath(machine, sessionId, '/restart'), { body: { confirm: true } }); onStatus('Session restarted.'); } }); }}
      onResume={() => { setMenu(false); ask({ title: 'Resume this session?', detail: `${label} · ${machine}\nThe same conversation continues in a new tmux session with its settings.`, confirmLabel: 'Resume',
        run: async () => { await api(sessPath(machine, sessionId, '/restart'), { body: { confirm: true } }); onStatus('Session resumed.'); } }); }}
      onClear={() => { setMenu(false); ask({ title: 'Clear the context?', detail: `${label} · ${machine}\n/clear starts a new conversation in the same session; this one stays in the history.`, confirmLabel: 'Clear', danger: true,
        run: async () => { const r = await api<any>(sessPath(machine, sessionId, '/clear'), { body: { confirm: true } }); if (r?.newSessionId && onOpen) onOpen(machine, r.newSessionId); } }); }}
      onKill={() => { setMenu(false); ask({ title: 'Close this session?', detail: `${label} · ${machine}\n${s.tool === 'codex' ? 'The Codex thread is unloaded from Longhall and shown as ended; a running turn is interrupted. The thread stays.' : 'The session ends and its tmux window closes; a running turn is interrupted. The conversation stays in the history.'}`, confirmLabel: 'Close session', danger: true,
        run: async () => { await api(sessPath(machine, sessionId, '/kill'), { body: { confirm: true } }); onStatus('Session closed.'); onBack(); } }); }} />}
    {banner}
    <div className="m-scroll" ref={scroller} onScroll={e => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {(hidden > 0 || (!noMore && entries.length > 0 && entries[0].line > 1)) && <button type="button" className="m-btn m-btn-ghost m-earlier" disabled={loadingEarlier} onClick={loadEarlier}>{loadingEarlier ? 'Loading…' : 'Load earlier'}</button>}
      {!loaded ? <p className="m-empty">Loading the conversation…</p> : !entries.length && !pending.length ? <p className="m-empty">No messages yet.</p> : <UploadLoader.Provider value={loadUpload}><Transcript entries={shown} working={working} idle={s?.state === 'idle' || s?.state === 'ended'} onPending={onPending} pending={pending} /></UploadLoader.Provider>}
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
            {/* 0.26.14: the tap does not take the focus from the box, so the keyboard stays up for the next message */}
            <button className="m-send" aria-label="Send message" disabled={busy || !!blocked || !ready} onPointerDown={e => { if (document.activeElement === input.current) e.preventDefault(); }}><ArrowUp size={18} /></button>
          </div>
        </div>
      </form> : <p className="m-readonly">This device has read-only access.</p>}
    </div>
  </div>;
}
