import { imageMessage } from '../imageMessage';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { storeDraft, giveBack, withGivenBack, draftWriter } from '../composerDraft';
import { agentHas } from './NamePrompt';
import { addPending, markSent, removePending } from '../pending';
import { ArrowUp, Square, Lock, MonitorDot, FileText, Snowflake, Flame, Eraser, X, ImagePlus } from 'lucide-react';
import type { SessionNode } from '../types';
import { api, ApiError, sessPath } from '../api';
import { toast, getState, useStore } from '../store';
import { confirmDialog } from './Dialog';
import { Tip } from './Tip';
import { fmtPct } from '../util';
import { href, replaceRoute } from '../router';
import { isCodex, isAgy, codexReadOnly } from '../codex';
import { dialogAnswered } from '../dialogAnswered';
import { contextView, coordinatorContextWarn, COORDINATOR_CONTEXT_WARN, backgroundSummary, backgroundCount, durShort, canStopBackground, type ContextView } from '../meta';
import { attStore, draftAtts, type Att } from '../attachments';
import { imagePayload as sendableImage } from '../imagePayload';

/** What the session view puts in the row under the composer (0.15.3): where the session runs and its settings. */
export interface ComposerFootProps { where?: ReactNode; settings?: ReactNode; extra?: ReactNode; knownSize?: number | null }

// ---------- prompt cache state (0.7.0) ----------

export interface CacheInfo {
  status: 'none' | 'warm' | 'expired'; lastAt: string | null; ttl: '1h' | '5m' | null; ttlMs: number | null; expiresAt: string | null;
  idleMs: number | null; remainingMs: number | null; model: string | null; contextTokens: number | null;
  compactedIdle: { at: string; preTokens: number | null; postTokens: number | null } | null;
  rewrite: { tokens: number; lu: number; pct: number } | null; suggestClear: boolean; thresholdPct: number; at: string;
}

/** "2 h 15 min", "23 min", "3 d 4 h" */
export function fmtDur(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}
/** "≈ 0.3%", and for very small values "< 0.1%" (no double sign) */
const approxPct = (x: number | undefined) => { const t = fmtPct(x); return t.startsWith('<') ? t : `≈ ${t}`; };
const fmtKTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000).toLocaleString('en-US')}k tokens` : `${Math.round(n)} tokens`);

/**
 * Session cache state from the server (transcript): on session state / activity change and every 2 min; local countdown
 * every 15 s. Claude Code only (`enabled` false for Codex threads: nothing is fetched).
 */
function useCacheInfo(machine: string, s: SessionNode, enabled = true): [CacheInfo | null, number] {
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [now, setNow] = useState(Date.now());
  const sid = s.sessionId;
  useEffect(() => { setInfo(null); }, [machine, sid]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => api<CacheInfo>(sessPath(machine, sid, '/cache')).then(r => { if (alive) { setInfo(r); setNow(Date.now()); } }, () => {});
    const t0 = setTimeout(load, s.state === 'working' ? 1500 : 200);
    const t = setInterval(load, 120e3);
    return () => { alive = false; clearTimeout(t0); clearInterval(t); };
    // 0.26.23: read when the session changes state (a turn ends) and every 2 minutes, not on every lastActivity change:
    // each read makes the agent read 400 history entries, and a working session changes its activity every few seconds
  }, [machine, sid, s.state, enabled]);
  useEffect(() => { if (!enabled) return; const t = setInterval(() => setNow(Date.now()), 15e3); return () => clearInterval(t); }, [enabled]);
  if (!enabled) return [null, now];
  // locally: a warm cache past its TTL is already expired (until the next server read)
  if (info && info.status === 'warm' && info.expiresAt && now >= Date.parse(info.expiresAt)) {
    return [{ ...info, status: 'expired', remainingMs: 0, idleMs: info.lastAt ? now - Date.parse(info.lastAt) : info.idleMs, suggestClear: !info.compactedIdle || (info.rewrite?.pct ?? 0) >= info.thresholdPct }, now];
  }
  return [info, now];
}

/**
 * After /clear Claude Code starts a new conversation (new sessionId in the same process) - follow it in the panel.
 * Agents 0.14.0+ return the new sessionId from sessions.clear; older ones only got "/clear" typed, so the tree is polled.
 */
/**
 * /clear from the session panel's Clear button (0.14.1): no extra confirmation - clicking is the decision (an unmanaged
 * session still gets its one-time question). The session view then asks for the new name or ending the session.
 */
export async function clearSession(machine: string, s: SessionNode): Promise<boolean> {
  if (s.state === 'working' || s.state === 'permission') { toast('The session is working - /clear only when idle.', 'error'); return false; }
  if (!(await confirmUnmanaged(machine, s, 'The /clear command'))) return false;
  try {
    let r: any;
    try { r = await api(sessPath(machine, s.sessionId, '/clear'), { body: { confirm: !s.managed } }); }
    catch (e: any) {
      if (!(e instanceof ApiError && e.code === 'UNSUPPORTED')) throw e;
      r = await api(sessPath(machine, s.sessionId, '/send'), { body: { text: '/clear', confirm: !s.managed } });
    }
    if (r?.draft) toast('The terminal input had a draft - saved and cleared before /clear.', 'info', 6000);
    await followClear(machine, s, r?.newSessionId);
    return true;
  } catch (e: any) {
    toast(e instanceof ApiError && e.code === 'DIALOG_OPEN' ? '/clear not sent: a TUI dialog is open in the terminal - answer it first.' : `/clear not sent: ${e.message}`, 'error', 8000);
    return false;
  }
}

async function followClear(machine: string, s: SessionNode, newSessionId?: string | null) {
  // 0.14.3: no toast - moving to the new conversation is the feedback (less flashing; the focus stays in the box)
  if (newSessionId) { replaceRoute(href.session(machine, newSessionId)); return; }
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    await new Promise(r => setTimeout(r, 1000));
    const m = getState().tree.find(x => x.name === machine);
    const n = m?.dirs.flatMap(d => d.sessions).find(x => x.sessionId !== s.sessionId && x.state !== 'ended' && ((s.pid && x.pid === s.pid) || (s.tmux && x.tmux && x.tmux.pane === s.tmux.pane && x.tmux.session === s.tmux.session)));
    if (n) { replaceRoute(href.session(machine, n.sessionId)); return; }
  }
  toast('Sent /clear; the new conversation appears in the tree after the first message or in a moment.', 'info', 6000);
}

function CacheBanner({ machine, s, info, now, onClear, busy }: { machine: string; s: SessionNode; info: CacheInfo; now: number; onClear: () => void; busy: boolean }) {
  void machine; void now;
  const idle = info.idleMs ?? 0;
  const r = info.rewrite;
  const ttlTxt = info.ttl === '5m' ? '5 min' : '1 h';
  const why = <><p>Claude Code keeps the conversation context in the prompt cache for {ttlTxt} after the last message. After a break longer than {ttlTxt} the cache expires and the next message writes the whole context to the cache again - that costs limit like regular input.</p><p>"Clear" (/clear) starts from an empty context; the conversation so far stays in the history, and Longhall asks what the session will work on next. Estimate: context tokens x cache write weight x model factor, % from the calibration on the Usage page.</p></>;
  // 0.14.0: Clear is always offered on an expired cache (primary when the rewrite is significant)
  const clearBtn = <button className={`btn sm${info.suggestClear ? ' primary' : ''}`} disabled={busy || s.state === 'working' || s.state === 'permission'} onClick={onClear} data-testid="cache-clear" title="Send /clear (only when idle; the input box is checked first)"><Eraser size={13} /> Clear</button>;
  if (info.compactedIdle) {
    return (
      <div className="cache-banner compacted" data-testid="cache-banner" data-cache="compacted">
        <Snowflake size={14} />
        <span className="t">Cache expired (break {fmtDur(idle)}), but the session was <b>compacted while idle</b>: resuming costs about {r ? fmtKTokens(r.tokens) : '?'} {r ? `${approxPct(r.pct)} of week` : ''}{info.compactedIdle.preTokens ? <span className="faint"> (instead of {fmtKTokens(info.compactedIdle.preTokens)})</span> : null}.</span>
        <Tip text={why} wide testId="cache-tip" />
        {clearBtn}
      </div>
    );
  }
  return (
    <div className="cache-banner" data-testid="cache-banner" data-cache="expired">
      <Snowflake size={14} />
      <span className="t">Cache expired (break {fmtDur(idle)}). The next message writes the context again: about {r ? fmtKTokens(r.tokens) : '?'} {r ? `${approxPct(r.pct)} of week` : ''}.</span>
      <Tip text={why} wide testId="cache-tip" />
      {clearBtn}
    </div>
  );
}

// unmanaged sessions where the user ticked "don't ask again" (until page reload)
const trusted = new Set<string>();

export async function confirmUnmanaged(machine: string, s: SessionNode, what: string): Promise<boolean> {
  const k = `${machine}/${s.sessionId}`;
  if (s.managed || trusted.has(k)) return true;
  const r = await confirmDialog({
    title: 'Unmanaged session',
    warn: true,
    body: <>Session <b>{s.name || s.sessionId.slice(0, 8)}</b> on machine <b>{machine}</b> was not started by Longhall. {what} will go to your terminal session{s.tmux ? <> (tmux <code>{s.tmux.session}</code>)</> : null} - as if you typed it on the keyboard. It may be in use right now, e.g. from your phone.</>,
    confirmLabel: 'Yes, send',
    optionCheck: "Don't ask again for this session (until page reload)",
  });
  if (r.ok && r.option) trusted.add(k);
  return r.ok;
}

/**
 * Input text kept in the DOM, not forced from React state: dictation tools (Wispr Flow) and some pastes write into the
 * textarea without the input event React listens to, and a controlled textarea puts its old value back on the next
 * render (the tree refreshes every few seconds) - the text vanished and had to be pasted again. The DOM is the source:
 * input events and a short poll copy it into state; setText writes the DOM too.
 */
function useComposerText(ta: RefObject<HTMLTextAreaElement>) {
  const [text, setState] = useState('');
  const cur = useRef('');
  const setText = useCallback((v: string | ((t: string) => string)) => {
    const next = typeof v === 'function' ? v(ta.current ? ta.current.value : cur.current) : v;
    cur.current = next;
    if (ta.current && ta.current.value !== next) ta.current.value = next;
    setState(next);
  }, [ta]);
  const sync = useCallback(() => { const el = ta.current; if (el && el.value !== cur.current) { cur.current = el.value; setState(el.value); } }, [ta]);
  useEffect(() => { const t = setInterval(sync, 400); return () => clearInterval(t); }, [sync]);
  // a textarea mounted again (composer locked by a dialog and back) gets the current text
  const last = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => { const el = ta.current; if (el && el !== last.current) { last.current = el; if (el.value !== cur.current) el.value = cur.current; } });
  return { text, setText, sync, latest: useCallback(() => cur.current, []) };
}

/**
 * Pasting (Cmd+V, dictation) while the focus is not in any input - e.g. right after clicking a session in the tree -
 * goes into the composer instead of nowhere; opening a session focuses the composer on desktop.
 */
// Image attached in the composer (0.14.1): pasted or dropped; uploaded to the session's machine on send. 0.15.4: kept
// per session in the attachment store (../attachments), so they survive switching sessions or pages and a reload.
export type { Att };
const imagesOf = (dt: DataTransfer | null) => [...(dt?.files || [])].filter(f => f.type.startsWith('image/'));

/** Base64 of an image; large or unusual formats are re-encoded as JPEG (longest side 2400 px). */
const imagePayload = (a: Att) => sendableImage(a.blob, a.mediaType);

function useComposerFocus(ta: RefObject<HTMLTextAreaElement>, key: string, setText: (v: (t: string) => string) => void, addImages?: (files: File[]) => void) {
  useEffect(() => {
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    const a = document.activeElement as HTMLElement | null;
    const editing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
    if (!editing) ta.current?.focus({ preventScroll: true });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const el = ta.current;
      // 0.16.5: hidden while the answer form stands in the dock - a paste does not go into an invisible box
      if (!el || el.disabled || !el.offsetParent) return;
      const t = e.target as HTMLElement | null;
      if (document.querySelector('.modal, [role=dialog]') && t !== el) return;
      const imgs = imagesOf(e.clipboardData);
      if (imgs.length && addImages && (t === el || !(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)))) { e.preventDefault(); addImages(imgs); el.focus(); return; }
      if (t === el) {
        // Wispr Flow puts the dictation on the clipboard, presses Cmd+V and restores the old clipboard right away; Chrome
        // reads the clipboard again when it inserts and finds the restored (non-text) content - the second dictation
        // inserted nothing (seen in the input log: paste with 13 chars, beforeinput without data, no input). The text
        // of the paste event is inserted here instead, without a second clipboard read.
        const txt = e.clipboardData?.getData('text/plain');
        if (!txt || (e.clipboardData?.files.length ?? 0) > 0) return;
        e.preventDefault();
        // execCommand keeps the undo history and fires input; setRangeText as the fallback
        if (!document.execCommand?.('insertText', false, txt)) { el.setRangeText(txt, el.selectionStart, el.selectionEnd, 'end'); el.dispatchEvent(new Event('input', { bubbles: true })); }
        return;
      }
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('.modal, [role=dialog]')) return;
      const txt = e.clipboardData?.getData('text/plain');
      if (!txt) return;
      e.preventDefault();
      setText(v => v + txt);
      el.focus();
      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = el.value.length; });
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [ta, setText, addImages]);
}

const SENT_QUIET_MS = 8000;

/**
 * 0.18.1: messages this panel sent, per session (module level - a remount keeps them). Escape right after a send
 * (the Stop button) makes Claude Code put the unanswered message back into the terminal input box; the panel then
 * showed it as a "terminal draft" while the conversation showed it as sent (16.11.2026). A draft equal to a message
 * sent from here in the last 30 minutes is that interrupted message and is named so.
 */
const recentSent = new Map<string, { text: string; at: number }[]>();
const normMsg = (t: string) => t.replace(/\s+/g, ' ').trim();
function rememberSent(key: string, text: string) {
  const now = Date.now();
  const list = (recentSent.get(key) || []).filter(x => now - x.at < 30 * 60e3).slice(-9);
  list.push({ text: normMsg(text), at: now });
  recentSent.set(key, list);
}
export function interruptedMessage(key: string, draft: string | null | undefined): boolean {
  const d = normMsg(draft || '');
  if (!d) return false;
  const now = Date.now();
  return (recentSent.get(key) || []).some(x => now - x.at < 30 * 60e3 && x.text === d);
}
/** test hook */
export function _resetRecentSent() { recentSent.clear(); }

export function Composer({ machine, session, foot }: { machine: string; session: SessionNode; foot?: ComposerFootProps }) {
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [force, setForce] = useState(false);
  /** terminal draft saved by the agent before the last send (the input was not empty) */
  const [savedDraft, setSavedDraft] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const { text, setText, sync, latest } = useComposerText(ta);
  // our own message is pasted into the terminal before Enter: a tree refresh in that moment reports it as a terminal
  // draft - not shown while sending and for a few seconds after
  const [sentAt, setSentAt] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => { if (!sentAt) return; const t = setTimeout(() => tick(x => x + 1), SENT_QUIET_MS + 50); return () => clearTimeout(t); }, [sentAt]);
  const codex = isCodex(session);
  const agy = isAgy(session);
  const [cache, now] = useCacheInfo(machine, session, !codex && !agy);
  const k = `longhall-draft:${machine}/${session.sessionId}`;
  useEffect(() => { try { setText(localStorage.getItem(k) || ''); } catch { setText(''); } setForce(false); setSavedDraft(null); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  // 0.23.40: closing the view stores what the box holds now - the effect below may not have run yet after a send
  // 0.26.23: a draft write waiting for the typing pause is dropped first - the box's current text is newer
  const [drafts] = useState(draftWriter);
  useEffect(() => () => { drafts.cancel(); storeDraft(k, latest()); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  // 0.15.4: the images belong to the session (key k), not to this component - switching away and back keeps them;
  // their object URLs are revoked only when an image is removed or sent. Images of a message on its way are not in
  // the box: they show in the pending message
  const store = attStore();
  const stored = useSyncExternalStore(store.subscribe, () => store.get(k));
  const atts = useMemo(() => draftAtts(stored), [stored]);
  useEffect(() => { store.hydrate(k).catch(() => {}); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const addImages = useCallback((files: File[]) => { store.add(k, files.map(f => ({ blob: f as Blob, mediaType: f.type }))); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const dropAtt = (id: number) => { store.remove(k, id); };
  useComposerFocus(ta, k, setText, addImages);
  // 0.26.23: written 400 ms after the last key (was every key), an empty box at once; leaving the box or the page writes
  // what waits
  useEffect(() => { drafts.put(k, text); }, [k, text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const f = () => drafts.flush();
    document.addEventListener('focusout', f); window.addEventListener('pagehide', f); window.addEventListener('beforeunload', f);
    return () => { document.removeEventListener('focusout', f); window.removeEventListener('pagehide', f); window.removeEventListener('beforeunload', f); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 0.18.12: text handed over by another part of the panel (a Deny reason Claude Code did not take) - added, never replacing
  useEffect(() => {
    const on = (e: Event) => { const x = (e as CustomEvent).detail; if (x?.machine === machine && x?.sessionId === session.sessionId && typeof x.text === 'string') { x.taken = true; setText(t => (x.front ? withGivenBack(t, x.text) : t.trim() ? `${t}\n\n${x.text}` : x.text)); } };
    window.addEventListener('longhall:compose', on);
    return () => window.removeEventListener('longhall:compose', on);
  }, [machine, session.sessionId]);
  // auto height up to 240 px; resizing resets the inner scroll, so the end of the text is kept in view when the caret
  // is at the end (dictating line after line) and the previous position otherwise
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    const prev = el.scrollTop;
    const atEnd = el.selectionEnd >= el.value.length - 1;
    el.style.height = 'auto';
    el.style.height = Math.min(240, el.scrollHeight) + 'px';
    el.scrollTop = atEnd ? el.scrollHeight : prev;
  }, [text]);

  // 0.14.3: the composer is locked by a terminal dialog only when the panel shows no card for it (a pending permission
  // or question card is answered there) and the dialog was not just answered here
  const hasCard = useStore(st => !!st.tree.find(m => m.name === machine)?.permissions.some(p => p.sessionId === session.sessionId));
  // a hook must never come after the early returns below (0.14.3: it did - a TUI dialog or a read-only moment, e.g.
  // during a restart, crashed the panel with React error #300)
  const [dropped, setDropped] = useState<string | null>(null);
  // 0.27.5: the Stop background hooks sit here, above the early returns (0.27.4 put them below: closing a session
  // crashed the panel with React error #300)
  const features = useStore(st => st.tree.find(m => m.name === machine)?.info?.features ?? null);
  const [bgStopping, setBgStopping] = useState(false);
  const footRow = (hint: ReactNode = null) => <ComposerFoot session={session} foot={foot} cache={cache} now={now} hint={hint} />;
  if (codex) return <CodexComposer machine={machine} session={session} text={text} setText={setText} sync={sync} ta={ta} footRow={footRow} atts={atts} addImages={addImages} dropAtt={dropAtt} />;
  if (!session.writable) {
    const why = session.stale ? 'Machine is offline - showing the last known state only.' : session.state === 'ended' ? 'Session ended.' : !session.tmux ? (agy ? 'Antigravity conversation outside tmux - view only.' : 'Session in Terminal.app (outside tmux) - view only; to control it, run it in tmux.') : `No running ${agy ? 'agy' : 'claude'} process - read-only.`;
    return <div className="composer-wrap"><div className="composer-dock"><div className="readonly-note" data-testid="readonly-note"><Lock size={12} style={{ verticalAlign: -1 }} /> {why}</div>{footRow()}</div></div>;
  }
  // TUI dialog open: pasting with Enter would answer it - composer locked, choose in the banner above
  if (session.dialog && !hasCard && !dialogAnswered(machine, session)) {
    return <div className="composer-wrap"><div className="composer-dock"><div className="readonly-note" data-testid="composer-dialog-lock"><MonitorDot size={12} style={{ verticalAlign: -1 }} /> Session is waiting for a decision in the terminal - pick an option in the banner above or answer in the terminal. Typing is back once the dialog closes.</div>{footRow()}</div></div>;
  }
  // Claude Code queues a message typed while it works and reads it during the turn - sending is allowed (force for the
  // agent's mid-turn guard). Antigravity messages wait in the hub inbox until idle.
  const queued = session.state === 'working' && !agy;
  const agyQueue = agy && session.managed && !session.adopted;
  // 0.18.33: agy takes a message during a turn (after its current step), as Claude Code does
  const agySteer = agyQueue && session.state === 'working' && agentHas(session, 'agy-steer');
  const busyState = session.state === 'permission' || (agy && !agyQueue && session.state === 'working');
  const canSend = (text.trim().length > 0 || atts.length > 0) && !busy && (!busyState || force);

  const send = async () => {
    // the DOM value: dictated text may be newer than the last state sync
    const msg = ta.current?.value ?? text;
    const key = k;
    if ((!msg.trim() && !draftAtts(store.get(key)).length) || busy || sending.current || (busyState && !force)) return;
    sending.current = true;
    // 0.16.14: "/clear" typed in the box goes the Clear button's way - the agent waits for the new conversation's id
    // and the view moves to it (sent as a plain message the view stayed on the old id, which left the tree)
    if (/^\/clear\s*$/.test(msg.trim()) && !draftAtts(store.get(key)).length) {
      setBusy(true);
      try { if (await clearSession(machine, session)) setText(''); }
      finally { sending.current = false; setBusy(false); }
      return;
    }
    if (!(await confirmUnmanaged(machine, session, 'The message'))) { sending.current = false; return; }
    // The image blobs stay in the attachment store until acknowledgement, including across reloads.
    const images = draftAtts(store.get(key)).slice();
    const imageIds = images.map(a => a.id);
    const pid = addPending(`${machine}/${session.sessionId}`, msg, images.map(a => a.blob));
    // 0.18.21: the box empties at once - the message already stands in the conversation as pending; the hub's answer
    // (the agent pastes it and waits for Claude Code to take it) took 0.7-2 s, and the text sat in both places. A
    // refused send puts it back, before anything typed meanwhile. 0.29.9: the images leave the box with the text (on
    // a slow link they sat there for as long as the send took, a minute and more); a refused send shows them again.
    if (ta.current?.dataset.sessionKey === key && ta.current.value === msg) setText('');
    store.mark(key, imageIds, true);
    setBusy(true); setSentAt(Date.now());
    let ok = false;
    try {
      // images go to a file on the session's machine first; Claude reads an image from a path in the message
      const paths: string[] = [];
      for (const a of images) { const up: any = await api(sessPath(machine, session.sessionId, '/upload'), { body: await imagePayload(a) }); paths.push(up.path); }
      const full = imageMessage(msg, paths, agy);
      rememberSent(key, full);
      const r: any = await api(sessPath(machine, session.sessionId, '/send'), { body: { text: full, force: agySteer || (!agyQueue && (queued || (busyState && force))), ...(agyQueue && !agySteer ? { queue: true, queueUntilIdle: true } : {}), confirm: !session.managed } });
      for (const image of images) store.remove(key, image.id);
      ok = true;
      if (r.queued) { removePending(pid); toast(`Queued on the hub (#${r.inboxId}) - delivered after the turn and any decision finish. Do not resend.`, 'info', 7000); }
      else if (agySteer) markSent(pid, r.steered ? 'steered' : 'sent', 15 * 60e3); // it shows in the transcript after the current step
      else markSent(pid);
      setForce(false);
      if (r?.draft) {
        setSavedDraft(r.draft);
        toast(interruptedMessage(key, r.draft)
          ? 'Your interrupted message was still in the terminal input - removed before sending; Claude did not get it (Insert puts it back).'
          : 'The terminal input had a draft - saved and cleared before sending (not merged into your message).', 'info', 7000);
      }
    } catch (e: any) {
      if (e instanceof ApiError && e.code === 'DIALOG_OPEN') toast('Not sent: a TUI dialog is open in the terminal - answer it in the banner or in the terminal.', 'error', 8000);
      else if (e instanceof ApiError && e.code === 'INPUT') toast(`Not sent: ${e.message}`, 'error', 8000);
      else if (e instanceof ApiError && e.code === 'STATE') toast(`Not sent: ${e.message.includes('working') ? 'the session is working - tick "send anyway" to inject the message during the turn.' : e.message}`, 'error', 7000);
      else toast(agyQueue ? `Delivery not confirmed: ${e.message}. Text kept; check the conversation before resending.` : `Not sent: ${e.message}`, 'error');
    } finally {
      if (!ok) { removePending(pid); giveBack(machine, session.sessionId, msg); store.mark(key, imageIds, false); }
      sending.current = false; setBusy(false); setSentAt(Date.now()); ta.current?.focus();
    }
  };

  /** /clear from the expired-cache banner: same guards as sending (unmanaged session, TUI dialog, terminal draft). */
  const clearContext = async () => {
    if (busyState || queued) { toast('The session is working - /clear only when idle.', 'error'); return; }
    // no extra confirmation (0.14.3): clicking Clear is the decision, as in the session panel (an unmanaged session
    // still asks below)
    if (!(await confirmUnmanaged(machine, session, 'The /clear command'))) return;
    setBusy(true);
    try {
      let r: any;
      try { r = await api(sessPath(machine, session.sessionId, '/clear'), { body: { confirm: !session.managed } }); }
      catch (e: any) {
        // agents older than 0.14.0: /clear typed through the send path, the new conversation found by polling the tree
        if (!(e instanceof ApiError && e.code === 'UNSUPPORTED')) throw e;
        r = await api(sessPath(machine, session.sessionId, '/send'), { body: { text: '/clear', confirm: !session.managed } });
      }
      if (r?.draft) { setSavedDraft(r.draft); toast('The terminal input had a draft - saved and cleared before /clear.', 'info', 6000); }
      followClear(machine, session, r?.newSessionId);
    } catch (e: any) {
      if (e instanceof ApiError && e.code === 'DIALOG_OPEN') toast('/clear not sent: a TUI dialog is open in the terminal - answer it first.', 'error', 8000);
      else if (e instanceof ApiError && e.code === 'INPUT') toast(`/clear not sent: ${e.message}`, 'error', 8000);
      else toast(`/clear not sent: ${e.message}`, 'error');
    } finally { setBusy(false); }
  };

  // 0.27.4: stop the background shells, tasks and agents of a session between turns
  const showBgStop = canStopBackground(session, features);
  const stopBackground = async () => {
    const bg = session.background ?? [];
    const agents = bg.filter(b => b.kind === 'agent').length;
    const r = await confirmDialog({
      title: 'Stop background work?',
      danger: true,
      body: <>
        <p style={{ marginTop: 0 }}>Session <b>{session.name || session.sessionId.slice(0, 8)}</b> still runs in the background:</p>
        <ul>{bg.map((b, i) => <li key={i}><b>{b.name}</b>{b.label ? `: ${b.label}` : ''}{b.elapsedSec != null ? ` · ${durShort(b.elapsedSec)}` : ''}</li>)}</ul>
        <p>Longhall stops all of it through the session's own task list in the terminal (as the <code>x</code> key there). What they were doing is not finished and not saved by them.{agents ? ' Claude is told that its agents were stopped and may answer with a short message.' : ''}{session.managed ? '' : ' This session was not started by Longhall: the keys go to your terminal session.'}</p>
      </>,
      confirmLabel: 'Stop all',
    });
    if (!r.ok) return;
    setBgStopping(true);
    try {
      const res = await api<{ ok: boolean; stopped: { kind: string; name: string }[]; remaining: unknown[]; error: string | null }>(sessPath(machine, session.sessionId, '/stop-background'), { body: { confirm: true } });
      const names = res.stopped.map(x => x.name).join(', ');
      if (res.ok) toast(res.stopped.length ? `Stopped ${res.stopped.length}: ${names}` : 'Nothing was running any more', 'info', 4000);
      else toast(`${res.stopped.length ? `Stopped ${res.stopped.length} (${names}); ` : ''}not all: ${res.error}${res.remaining.length ? ` - ${res.remaining.length} still shown` : ''}. The terminal's task list (↓ to manage) has the rest.`, 'error');
    } catch (e: any) { toast(`Background work not stopped: ${e.message}`, 'error'); }
    finally { setBgStopping(false); }
  };

  const interrupt = async () => {
    if (!(await confirmUnmanaged(machine, session, 'The interrupt (Escape)'))) return;
    // the message Claude Code puts back into the input box after an early Escape shows at once (no quiet period)
    try { await api(sessPath(machine, session.sessionId, '/interrupt'), { body: { confirm: !session.managed } }); setSentAt(0); toast('Sent Escape', 'info', 2000); }
    catch (e: any) { toast(`Not interrupted: ${e.message}`, 'error'); }
  };

  // × / Insert on the terminal draft (0.14.2): the box in the terminal is cleared; the note hides right away
  const clearTermDraft = async (d: string) => {
    setDropped(d);
    if (!(await confirmUnmanaged(machine, session, 'Clearing the terminal input box'))) { setDropped(null); return; }
    try { await api(sessPath(machine, session.sessionId, '/clear-draft'), { body: { confirm: !session.managed } }); }
    catch (e: any) { setDropped(null); toast(e instanceof ApiError && e.code === 'UNSUPPORTED' ? `The agent on ${machine} is too old to clear the terminal box - clear it in the terminal.` : `Terminal box not cleared: ${e.message}`, 'error', 7000); }
  };
  const termDraft = session.draft && session.draft !== dropped && !savedDraft && !busy && Date.now() - sentAt > SENT_QUIET_MS ? session.draft : null;
  const termInterrupted = !!termDraft && interruptedMessage(k, termDraft);
  const savedInterrupted = !!savedDraft && interruptedMessage(k, savedDraft);
  return (
    <div className="composer-wrap">
      <div className="composer-dock">
      {/* notes above the input float over the end of the conversation instead of taking its height */}
      <div className="composer-extras">
      {termDraft && <div className={`draft-note${termInterrupted ? ' interrupted' : ''}`} data-testid="terminal-draft" title={termInterrupted ? 'The turn was interrupted before Claude answered - Claude Code put this message back into the terminal input box. Claude did not get it.' : 'Text typed in the terminal input box - saved and cleared before the next send'}><FileText size={13} /> <span>{termInterrupted ? 'interrupted - Claude did not get it:' : 'draft in terminal:'}</span> <span className="t" title={termDraft}>{termDraft}</span> <button className="btn ghost sm" onClick={() => { setText(t => (t ? t + '\n' : '') + termDraft); clearTermDraft(termDraft); }} title="Move into the input below (removed from the terminal)" data-testid="draft-insert">Insert</button> <button className="btn ghost icon sm" onClick={() => clearTermDraft(termDraft)} aria-label="Remove from the terminal" title="Remove from the terminal input box" data-testid="draft-drop"><X size={14} /></button></div>}
      {savedDraft && <div className={`draft-note${savedInterrupted ? ' interrupted' : ''}`} data-testid="saved-draft" title={savedInterrupted ? 'This message was interrupted before Claude answered and stayed in the terminal input box; it was removed before your next message. Claude did not get it.' : 'Text that was in the terminal input box - removed before your message was sent'}><FileText size={13} /> <span>{savedInterrupted ? 'interrupted - Claude did not get it:' : 'terminal draft (saved):'}</span> <span className="t" title={savedDraft}>{savedDraft}</span> <button className="btn ghost sm" onClick={() => { setText(t => (t ? t + '\n' : '') + savedDraft); setSavedDraft(null); }} data-testid="saved-insert">Insert</button> <button className="btn ghost icon sm" onClick={() => setSavedDraft(null)} aria-label="Hide" title="Hide" data-testid="saved-drop"><X size={14} /></button></div>}
      {cache && cache.status === 'expired' && !busyState && !queued && <CacheBanner machine={machine} s={session} info={cache} now={now} onClear={clearContext} busy={busy} />}
      </div>
      <div className={`composer${dragging ? ' dragover' : ''}`}
        onDragOver={e => { if (!codex && [...e.dataTransfer.items].some(i => i.kind === 'file' && i.type.startsWith('image/'))) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => { const f = imagesOf(e.dataTransfer); setDragging(false); if (f.length && !codex) { e.preventDefault(); addImages(f); ta.current?.focus(); } }}>
        {atts.length > 0 && <div className="att-row" data-testid="attachments">
          {atts.map(a => <span key={a.id} className="att"><img src={a.url} alt="Attached image" /><button className="att-x" onClick={() => dropAtt(a.id)} aria-label="Remove image"><X size={11} /></button></span>)}
          <span className="faint att-note"><ImagePlus size={12} /> Images attached</span>
        </div>}
        <div className="composer-row">
        <textarea ref={ta} data-session-key={k} rows={1} defaultValue={text} placeholder={queued ? `${agy ? 'Antigravity' : 'Claude'} is working - queue a message for this turn…` : `Message ${agy ? 'Antigravity' : 'Claude'}${session.managed ? '' : ' (unmanaged session - you will be asked to confirm)'}…`}
          onInput={sync}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sync(); send(); } }} />
        <div className="bar">
          {session.state === 'working' && <button className="stop-btn" title="Interrupt (Escape)" onClick={interrupt}><Square size={13} fill="currentColor" /></button>}
          {showBgStop && <button className="stop-btn bg-stop" title={`Stop background work (${backgroundCount(session.background)})`} aria-label="Stop background work" disabled={bgStopping} onClick={stopBackground} data-testid="stop-background">{bgStopping ? <span className="spinner" /> : <Square size={13} fill="currentColor" />}</button>}
          <SendButton busy={busy} working={session.state === 'working'} disabled={!canSend} onClick={send} who={agy ? 'Antigravity' : 'Claude'} bg={session.state !== 'ended' ? backgroundCount(session.background) : ''} />
        </div>
        </div>
      </div>
      {footRow(<>
        {!session.managed && <span className="meta-tag" title="unmanaged session - every write asks for a confirmation"><Lock size={10} /> unmanaged</span>}
        {agySteer ? <span className="meta-hint" data-testid="queued-hint">working - your message joins the turn after the current step</span> : agyQueue && session.state === 'working' ? <span className="meta-hint" data-testid="queued-hint">working - messages wait on the hub until idle</span> : queued ? <span className="meta-hint" data-testid="queued-hint" title="Claude Code queues a message typed while it works and reads it during this turn">working - a message you send now joins this turn</span>
          : busyState ? <label className="meta-hint row" style={{ gap: 5, cursor: 'pointer' }}><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> send anyway ({session.state === 'working' ? `${agy ? 'Antigravity' : 'Claude'} is working` : 'waiting for permission'})</label>
          : <span className="meta-hint only-desktop">Enter sends, Shift+Enter adds a line</span>}
      </>)}
      </div>
    </div>
  );
}

/**
 * Send button (0.15.3): while the session works it carries a spinning ring - and shows only the spinner while there is
 * nothing to send - so the panel always shows that the session is busy; sending (a queued message) still works.
 */
function SendButton({ busy, working, disabled, onClick, who, bg = '' }: { busy: boolean; working: boolean; disabled: boolean; onClick: () => void; who: string; bg?: string }) {
  // 0.15.4: background agents of an idle session spin the same ring (the session itself accepts messages normally)
  const title = working ? `${who} is working${disabled ? '' : ' - send queues the message for this turn'}` : bg ? `in the background: ${bg} - ${who} itself is idle, messages go in normally` : 'Send';
  working = working || !!bg;
  return (
    <button className={`send-btn${working ? ' working' : ''}`} title={title} disabled={disabled} onClick={onClick} data-testid="send-btn" data-working={working ? '1' : undefined} aria-busy={working || busy}>
      {busy ? <span className="spinner" /> : working && disabled ? <span className="spinner send-spin" data-testid="working-spinner" /> : <ArrowUp size={17} />}
    </button>
  );
}

/** Small ring with the share of the context window in use (like Claude Desktop); tooltip with the numbers and the source. */
function ContextRing({ c }: { c: ContextView }) {
  const r = 6.5, len = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, c.pct / 100));
  const level = c.pct >= 85 ? 'high' : c.pct >= 60 ? 'mid' : 'low';
  return (
    <span className={`ctx-ring ${level}`} data-testid="context-ring" data-pct={Math.round(c.pct)}>
      <Tip text={<><p style={{ margin: 0 }}>{c.title}.</p>{!c.exact && <p style={{ marginBottom: 0 }}>Claude Code reports the exact numbers to the Longhall status line; this session has no reading yet.</p>}</>} icon={false}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-label={`context ${Math.round(c.pct)}%`}><circle cx="8" cy="8" r={r} className="track" /><circle cx="8" cy="8" r={r} className="fill" strokeDasharray={`${len * frac} ${len}`} transform="rotate(-90 8 8)" /></svg>
        <span className="ctx-pct">{Math.round(c.pct)}%</span>
      </Tip>
    </span>
  );
}

/**
 * 0.23.4: the status line alone, under a form docked in place of the input box (a question, a permission prompt, a
 * terminal dialog): machine, directory and the settings menus stay reachable while the decision waits.
 */
export function DockedFoot({ machine, session, foot }: { machine: string; session: SessionNode; foot?: ComposerFootProps }) {
  const [cache, now] = useCacheInfo(machine, session, !isCodex(session) && !isAgy(session));
  return <div className="composer-wrap"><div className="composer-dock"><ComposerFoot session={session} foot={foot} cache={cache} now={now} hint={null} /></div></div>;
}

/**
 * The quiet row under the input box (0.15.3, Claude Desktop style): machine and directory with the hints on the left;
 * model, effort, mode (dropdowns from the session view), Remote Control, the cache countdown and the context ring on
 * the right; background agents still running. Wraps on narrow screens instead of scrolling.
 */
function ComposerFoot({ session, foot, cache, now, hint }: { session: SessionNode; foot?: ComposerFootProps; cache: CacheInfo | null; now: number; hint: ReactNode }) {
  const ctx = contextView(session, cache?.contextTokens ?? null, foot?.knownSize ?? null);
  const bg = session.state !== 'ended' ? session.background : undefined;
  const bgText = backgroundSummary(bg);
  return (
    <div className="composer-foot" data-testid="composer-foot">
      <div className="foot-left">{foot?.where}
{bgText && <span className="meta-bg" data-testid="background-work"><Tip text={<>{bg!.map((b, i) => <div key={i}><b>{b.name}</b>{b.label ? `: ${b.label}` : ''}{b.elapsedSec != null ? ` · ${durShort(b.elapsedSec)}` : b.elapsed ? ` · ${b.elapsed}` : ''}{b.tokens ? ` · ${b.tokens}` : ''}</div>)}<p style={{ marginBottom: 0 }}>Background work of this session (from the terminal footer) - it goes on after the main turn ends and reports back to it.</p></>} icon={false}><span className="spinner bg-spin" /> {bgText}</Tip></span>}
        {!bgText && hint}</div>
      <div className="foot-right">
        {foot?.settings}
        {foot?.extra}
        {cache && cache.status === 'warm' && cache.remainingMs !== null && cache.expiresAt && <span className="cache-warm" data-testid="cache-warm"><Tip text={<><p>This session's context ({cache.contextTokens ? fmtKTokens(cache.contextTokens) : '?'}) is in the prompt cache (TTL {cache.ttl === '5m' ? '5 min' : '1 h'}). Replying before it expires is cheap: cache reads barely count toward the limit.</p><p>After it expires, the next message writes the context again: about {cache.rewrite ? `${fmtKTokens(cache.rewrite.tokens)}, ${approxPct(cache.rewrite.pct)} of week` : '?'}.</p></>} icon={false}><Flame size={11} /> {fmtDur(Date.parse(cache.expiresAt) - now)}</Tip></span>}
        {ctx && coordinatorContextWarn(session, ctx) && <span className="ctx-warn" data-testid="coordinator-context-warn"><Tip text={<><p style={{ marginTop: 0 }}>The coordinator's context is {fmtKTokens(ctx.used)}, above {fmtKTokens(COORDINATOR_CONTEXT_WARN)}. Every turn re-reads all of it, so each message to Jarl costs more.</p><p style={{ marginBottom: 0 }}>Type /compact in this session, or restart it (the Jarl role compacts at {fmtKTokens(COORDINATOR_CONTEXT_WARN)} after a restart).</p></>} icon={false}>{fmtKTokens(ctx.used)} - compact</Tip></span>}
        {ctx && <ContextRing c={ctx} />}
      </div>
    </div>
  );
}


/**
 * Composer of a Codex thread (0.11.0): threads Longhall started take messages (POST .../send {text, force}) and an
 * interrupt while a turn runs; threads other clients own are read-only (the server answers 409 READ_ONLY anyway).
 */
function CodexComposer({ machine, session, text, setText, sync, ta, footRow, atts, addImages, dropAtt }: { atts: Att[]; addImages: (files: File[]) => void; dropAtt: (id: number) => void; machine: string; session: SessionNode; text: string; setText: (t: string | ((current: string) => string)) => void; sync: () => void; ta: RefObject<HTMLTextAreaElement>; footRow: (hint?: ReactNode) => ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const sending = useRef(false);
  const imagesSupported = useStore(st => !!st.tree.find(m => m.name === machine)?.info?.features?.includes('codex-images'));
  if (!session.writable || !session.managed || session.adopted || session.stale || session.state === 'ended') {
    const ro = codexReadOnly(session);
    const why = session.stale ? 'Machine is offline - showing the last known state only.' : ro ? 'Read-only Codex thread: it belongs to another client - continue it there.' : 'Codex is not available on this machine right now - read-only.';
    return <div className="composer-wrap"><div className="composer-dock"><div className="readonly-note" data-testid="readonly-note" title={ro || undefined}><Lock size={12} style={{ verticalAlign: -1 }} /> {why}</div>{footRow()}</div></div>;
  }
  const busyState = session.state === 'working' || session.state === 'permission';
  const canSend = (text.trim().length > 0 || atts.length > 0) && !busy && (!atts.length || imagesSupported);
  const send = async () => {
    const msg = ta.current?.value ?? text;
    const key = `longhall-draft:${machine}/${session.sessionId}`;
    const attached = draftAtts(attStore().get(key)).slice();
    if ((!msg.trim() && !attached.length) || sending.current || (attached.length && !imagesSupported)) return;
    sending.current = true; setBusy(true);
    // 0.18.11: the message shows as pending at once and the box clears; 0.18.9/0.18.10: images are uploaded first and
    // stay in the attachment store until the agent acknowledges the send. 0.29.9: they leave the box with the text.
    const attachedIds = attached.map(a => a.id);
    const pendingId = addPending(`${machine}/${session.sessionId}`, msg, attached.map(a => a.blob));
    setText('');
    attStore().mark(key, attachedIds, true);
    let sendStarted = false;
    try {
      const images: string[] = [];
      for (const a of attached) {
        const up: any = await api(sessPath(machine, session.sessionId, '/upload'), { body: await imagePayload(a) });
        images.push(up.path);
      }
      sendStarted = true;
      const r: any = await api(sessPath(machine, session.sessionId, '/send'), { body: { text: msg, ...(images.length ? { images } : {}), force: true, queue: true } });
      if (!r.queued && !r.steered && !r.turnId) throw new Error('The agent returned no turn acknowledgement');
      for (const a of attached) attStore().remove(key, a.id);
      if (r.queued) removePending(pendingId);
      else markSent(pendingId, r.steered ? 'steered' : 'accepted');
      toast(r.queued ? `Queued on the hub (#${r.inboxId}) - waiting for the decision or earlier messages. Do not resend.` : r.steered ? 'Added to the running Codex turn' : 'Accepted as a new Codex turn', 'info', 6000);
    } catch (e: any) {
      removePending(pendingId);
      // text typed during the send stays after the restored message; the images show in the box again
      giveBack(machine, session.sessionId, msg);
      attStore().mark(key, attachedIds, false);
      const kept = attached.length ? 'Your message and images are kept' : 'Your text is kept';
      if (!sendStarted || (e instanceof ApiError && ['READ_ONLY', 'STATE', 'PARAMS', 'UNSUPPORTED', 'FORBIDDEN'].includes(e.code))) toast(`Not sent: ${e.message}. ${kept}.`, 'error', 9000);
      else toast(`Delivery not confirmed: ${e.message}. ${attached.length ? 'Message and images' : 'Text'} kept; check the conversation before resending.`, 'error', 9000);
    } finally { sending.current = false; setBusy(false); ta.current?.focus(); }
  };
  const interrupt = async () => {
    setStopping(true);
    try { await api(sessPath(machine, session.sessionId, '/interrupt'), { body: {} }); toast('Interrupt sent', 'info', 2000); }
    catch (e: any) { toast(`Not interrupted: ${e.message}`, 'error'); } finally { setStopping(false); }
  };
  return (
    <div className="composer-wrap">
      <div className="composer-dock">
      <div className="composer" data-testid="codex-composer"
        onDragOver={e => { if ([...e.dataTransfer.items].some(i => i.kind === 'file' && i.type.startsWith('image/'))) e.preventDefault(); }}
        onDrop={e => { const files = imagesOf(e.dataTransfer); if (files.length) { e.preventDefault(); addImages(files); ta.current?.focus(); } }}>
        {atts.length > 0 && <div className="att-row" data-testid="attachments">
          {atts.map(a => <span key={a.id} className="att"><img src={a.url} alt="Attached image" /><button className="att-x" onClick={() => dropAtt(a.id)} aria-label="Remove image"><X size={11} /></button></span>)}
          <span className="faint att-note">{imagesSupported ? 'Images attached' : 'Update the agent to send images to Codex'}</span>
        </div>}
        <div className="composer-row">
        <textarea ref={ta} data-session-key={`longhall-draft:${machine}/${session.sessionId}`} rows={1} defaultValue={text} placeholder="Message Codex…"
          onInput={sync}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sync(); send(); } }} />
        <div className="bar">
          {busyState && <button className="stop-btn" title="Interrupt the running Codex turn" onClick={interrupt} disabled={stopping} data-testid="codex-interrupt">{stopping ? <span className="spinner" /> : <Square size={13} fill="currentColor" />}</button>}
          <SendButton busy={busy} working={session.state === 'working'} disabled={!canSend} onClick={send} who="Codex" />
        </div>
        </div>
      </div>
      {footRow(<span className="meta-hint" data-testid="codex-send-hint">{session.state === 'permission' || session.dialog ? 'Messages wait on the hub; answer the decision separately.' : busyState ? 'working - add a message to this turn' : 'Enter sends, Shift+Enter adds a line'}</span>)}
      </div>
    </div>
  );
}
