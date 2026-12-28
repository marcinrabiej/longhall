// Global panel state (machine tree, WebSocket status, login, toasts) + WebSocket with reconnect.
import { useSyncExternalStore } from 'react';
import type { MachineNode, Entry, Order, Notice } from './types';
import { api, sessPath } from './api';
import { presentRestarts } from './sessionPresentation';
import { machineWire, wireDelta, wireFull, wireHello, wireRemoved, wireRevs } from './machineWire';

export interface Toast { id: number; kind: 'info' | 'error' | 'ok'; text: string }

interface State {
  tree: MachineNode[];
  ws: 'connecting' | 'open' | 'closed';
  auth: 'unknown' | 'ok' | 'needed';
  toasts: Toast[];
  wsEpoch: number; // grows on every (re)connect - views fetch the entries they missed
  /** order board: active + closed in the last 7 days (updated by "order" WebSocket events) */
  orders: Order[];
  ordersLoaded: boolean;
  /** notifications: recent ones from the server + new ones from "notify" events; newest first */
  notices: Notice[];
  noticeSinks: string[];
  /** highest read id (localStorage longhall-notices-seen) */
  noticesSeen: number;
  /** 0.18.5: what is wrong while there is no live connection (null = connected, or not diagnosed yet) */
  link: LinkInfo | null;
}

/** 0.18.5: the diagnosis of a lost connection shown by the banner and the "Connecting" screen. */
export interface LinkInfo {
  kind: 'offline' | 'tunnel' | 'hub-down' | 'hub-silent' | 'unreachable' | 'reconnecting';
  title: string;
  detail?: string;
  /** the tunnel's last ssh error */
  error?: string;
  /** when the trouble started (ms): the tunnel's own time when it knows it, else when this tab lost the connection */
  since: number;
  /** the tunnel's next attempt (ms), when it waits */
  nextAt?: number | null;
  /** the tunnel state (auth, refused, unreachable, lost, ...) */
  tunnelState?: string;
}

const SEEN_KEY = 'longhall-notices-seen';
const NOTIFY_KEY = 'longhall-notify';
function lsGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k: string, v: string | null) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private window */ } }

let state: State = {
  tree: [], ws: 'connecting', auth: 'unknown', toasts: [], wsEpoch: 0, orders: [], ordersLoaded: false,
  notices: [], noticeSinks: [], noticesSeen: Number(lsGet(SEEN_KEY)) || 0, link: null,
};
const listeners = new Set<() => void>();
// 0.16.1: optimistic session names - a rename shows at once (as a pending name with " *") while the agent types
// /rename and confirms it (a few seconds); snapshots meanwhile keep the overlay until the real name arrives or 20 s pass
const localNames = new Map<string, { name: string; until: number }>();
let receivedTree: MachineNode[] = [];
// 0.29.8: revisions and bases of the machine nodes for deltas on the WebSocket
const wire = machineWire();
const pendingRestarts = new Set<string>();

export async function restartCodexThread(machine: string, sessionId: string) {
  const key = `${machine}/${sessionId}`;
  if (pendingRestarts.has(key)) throw new Error('The thread is already restarting');
  pendingRestarts.add(key);
  set({ tree: receivedTree });
  try {
    await api(sessPath(machine, sessionId, '/restart'), { body: { changes: {}, confirm: true } });
  } finally {
    pendingRestarts.delete(key);
    set({ tree: receivedTree });
  }
}

function overlayNames(tree: MachineNode[]): MachineNode[] {
  if (!localNames.size) return tree;
  const now = Date.now();
  for (const [k, v] of localNames) if (v.until < now) localNames.delete(k);
  return tree.map(m => ({ ...m, dirs: m.dirs.map(d => ({ ...d, sessions: d.sessions.map(s => {
    const v = localNames.get(`${m.name}/${s.sessionId}`);
    if (!v) return s;
    if ((s.name || '').trim() === v.name) { localNames.delete(`${m.name}/${s.sessionId}`); return s; }
    return { ...s, pendingSet: { ...(s.pendingSet || { at: new Date().toISOString() }), changes: { ...(s.pendingSet?.changes || {}), name: v.name } } as any };
  }) })) }));
}
export function setLocalName(machine: string, sessionId: string, name: string | null) {
  if (name) localNames.set(`${machine}/${sessionId}`, { name, until: Date.now() + 20e3 });
  else localNames.delete(`${machine}/${sessionId}`);
  set({ tree: receivedTree });
}
function set(patch: Partial<State>) {
  if (patch.tree) {
    receivedTree = patch.tree;
    patch = { ...patch, tree: overlayNames(receivedTree.map(m => presentRestarts(m, pendingRestarts))) };
  }
  state = { ...state, ...patch };
  if ('notices' in patch || 'noticesSeen' in patch) applyTitle();
  for (const l of listeners) l();
}
export const getState = () => state;
/** Plain subscription outside React (0.14.3: App looks for a new bundle after the WebSocket reconnects). */
export function subscribe(fn: (s: State) => void): () => void { const l = () => fn(state); listeners.add(l); return () => { listeners.delete(l); }; }

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(cb => { listeners.add(cb); return () => listeners.delete(cb); }, () => sel(state));
}

let toastSeq = 0;
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 5000) {
  const t = { id: ++toastSeq, kind, text };
  set({ toasts: [...state.toasts, t] });
  setTimeout(() => set({ toasts: state.toasts.filter(x => x.id !== t.id) }), ms);
}
export function dismissToast(id: number) { set({ toasts: state.toasts.filter(x => x.id !== id) }); }
export function setAuth(a: State['auth']) { set({ auth: a }); }

// ---------- WebSocket ----------

type EntryListener = (e: Entry) => void;
type EventListener = (ev: any) => void;
const entryListeners = new Map<string, Set<EntryListener>>(); // "machine\0sid"
const eventListeners = new Set<EventListener>();
let sock: WebSocket | null = null;
let retry = 1000;
let started = false;

const key = (m: string, s: string) => `${m}\0${s}`;

export function startWs() {
  if (started) return;
  started = true;
  connect();
  // A socket can die without a close event (the Mac slept, Wi-Fi changed): the tree then silently stops updating.
  // Ping every 10 s; no message for 25 s = dead, reconnect (hello brings a fresh tree). Probe at once when the tab
  // comes back or the network returns.
  setInterval(() => { const ws = sock; if (!ws || ws.readyState !== WebSocket.OPEN) return; if (Date.now() - lastMsgAt > 25e3) return drop(ws); ping(ws); }, 10e3);
  // 0.29.8: the probe waits 10 s (was 5): on a link that loses packets an answer takes a few seconds, and a dropped
  // socket costs a new handshake, the whole tree and the lists again
  const probe = () => { const ws = sock; if (!ws || ws.readyState !== WebSocket.OPEN) { if (!ws) retryNow(false); return; } const t = Date.now(); ping(ws); setTimeout(() => { if (sock === ws && lastMsgAt < t) drop(ws); }, 10e3); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) probe(); });
  window.addEventListener('online', probe);
  // the computer lost its network: say so at once (a socket to a local tunnel stays "open" until the tunnel notices)
  window.addEventListener('offline', () => { if (sock && sock.readyState === WebSocket.OPEN) drop(sock); else void diagnose(); });
}

let lastMsgAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
function ping(ws: WebSocket) { try { ws.send(JSON.stringify({ type: 'ping' })); } catch { drop(ws); } }
/** Gives up a socket that stopped answering and connects again. */
function drop(ws: WebSocket) {
  if (sock !== ws) return;
  ws.onclose = null; ws.onmessage = null; ws.onopen = null;
  try { ws.close(); } catch { /* already gone */ }
  sock = null;
  lost();
  // offline: the 'online' event reconnects at once; until then a slow try (navigator.onLine can be wrong)
  scheduleConnect(navigator.onLine === false ? 5000 : 0);
}

function scheduleConnect(ms: number) {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { retryTimer = null; connect(); }, ms);
}

function connect() {
  if (sock && sock.readyState <= WebSocket.OPEN) return;
  if (state.ws !== 'closed') set({ ws: 'connecting' });
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/api/ws`);
  sock = ws;
  // 0.18.5: a handshake through a stalled tunnel hangs for minutes - give it a limit; 0.29.8: 15 s (was 8), a slow link
  // that needs 10 s for the handshake never got connected
  const hang = setTimeout(() => { if (sock === ws && ws.readyState === WebSocket.CONNECTING) { ws.onclose = null; try { ws.close(); } catch { /* */ } closedNow(ws); } }, 15e3);
  ws.onopen = () => {
    clearTimeout(hang);
    retry = 1000;
    lastMsgAt = Date.now();
    const was = lostAt;
    lostAt = null;
    set({ ws: 'open', wsEpoch: state.wsEpoch + 1, link: null });
    if (was && Date.now() - was > 5e3) toast(`Live connection back after ${ago(Date.now() - was)}`, 'ok', 4000);
    loadOrders();
    loadNotices();
    ws.send(JSON.stringify({ type: 'deltas' })); // 0.29.8: machine changes as deltas (machineWire.ts)
    for (const k of entryListeners.keys()) { const [machine, sessionId] = k.split('\0'); ws.send(JSON.stringify({ type: 'subscribe', machine, sessionId })); }
  };
  ws.onmessage = e => {
    lastMsgAt = Date.now();
    let m: any;
    try { m = JSON.parse(String(e.data)); } catch { return; }
    onMessage(m);
  };
  ws.onclose = () => { clearTimeout(hang); closedNow(ws); };
}

function closedNow(ws: WebSocket) {
  if (sock !== ws) return;
  sock = null;
  lost();
  // a 401 during the handshake looks like a normal close - check the login separately
  fetch('/api/me', { credentials: 'same-origin' }).then(r => { if (r.status === 401) set({ auth: 'needed' }); }).catch(() => {});
  scheduleConnect(navigator.onLine === false ? Math.max(retry, 5000) : retry);
  // 0.18.5: at most 5 s between tries (was 15 s): a try against a dead tunnel is a refused local connection
  retry = Math.min(5000, retry * 1.6);
}

// ---------- 0.18.5: why there is no connection ----------

let lostAt: number | null = null;
let diagTimer: ReturnType<typeof setInterval> | null = null;
let diagRunning = false;

/** The live connection is gone: note when, diagnose now and every 3 s until it is back. */
function lost() {
  if (lostAt === null) lostAt = Date.now();
  set({ ws: 'closed' });
  void diagnose();
  if (!diagTimer) diagTimer = setInterval(() => { if (state.ws === 'open') { clearInterval(diagTimer!); diagTimer = null; return; } void diagnose(); }, 3e3);
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

const TUNNEL_TITLES: Record<string, string> = {
  auth: 'The tunnel to the hub is down: login refused from this network',
  refused: 'The tunnel to the hub is down: the hub refuses ssh from this address',
  unreachable: 'The tunnel to the hub is down: the hub does not answer from this network',
  network: 'No working network on this computer',
  offline: 'No network on this computer',
  dns: 'The tunnel to the hub is down: the hub\'s name does not resolve',
  lost: 'The connection to the hub stalled - the tunnel is reconnecting',
  connecting: 'The tunnel to the hub is reconnecting',
  hostkey: 'The tunnel to the hub is down: the hub\'s host key changed',
  forward: 'The tunnel to the hub is down: a forward failed',
  stopped: 'The tunnel on this computer is stopped',
};

const isLocal = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/**
 * Finds out what is wrong: no network on this computer (the browser knows), the local tunnel down (its panel proxy
 * answers with the tunnel state), the hub server not answering behind a working tunnel, or the hub silent (stalled link).
 */
export async function diagnose(): Promise<LinkInfo | null> {
  if (diagRunning) return state.link;
  diagRunning = true;
  if (lostAt === null) lostAt = Date.now();
  const since = lostAt;
  let link: LinkInfo;
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      link = { kind: 'offline', title: 'No network on this computer', detail: 'Longhall reconnects by itself as soon as the network is back.', since };
    } else {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 5000);
      try {
        const r = await fetch('/api/health', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
        const tun = r.headers.get('x-longhall-tunnel');
        if (r.ok) link = { kind: 'reconnecting', title: 'Reconnecting to the server…', detail: 'The server answers; the live connection is being set up again.', since };
        else if (tun === 'down') {
          const b: any = await r.json().catch(() => ({}));
          const st = b.tunnel || {};
          const tSince = Date.parse(st.since || '');
          link = { kind: st.state === 'offline' || st.state === 'network' ? 'offline' : 'tunnel', title: TUNNEL_TITLES[st.state] || 'The tunnel to the hub is down', detail: st.detail, error: st.error || undefined,
            since: Number.isFinite(tSince) ? Math.min(tSince, since) : since, nextAt: typeof st.next === 'number' ? st.next * 1000 : null, tunnelState: st.state };
        } else if (tun === 'up' || r.status >= 500) {
          link = { kind: 'hub-down', title: 'The hub server is not answering', detail: `${tun === 'up' ? 'The tunnel is up, but the' : 'The'} Longhall server on the hub refuses connections - probably a restart (deploy). Reconnecting every few seconds.`, since };
        } else link = { kind: 'reconnecting', title: 'Reconnecting to the server…', detail: `The server answered HTTP ${r.status}.`, since };
      } catch (e: any) {
        if (e?.name === 'AbortError') link = { kind: 'hub-silent', title: 'The hub does not answer', detail: 'No answer within 5 s - the connection stalled. The tunnel drops a stalled connection within about 10 s and connects again.', since };
        else if (isLocal()) link = { kind: 'unreachable', title: `Nothing answers on ${location.host}`, detail: 'The Longhall tunnel on this computer is not running or is restarting (launchd starts it again by itself).', since };
        else link = { kind: 'unreachable', title: `Cannot reach ${location.host}`, detail: 'The server, or the network between this device and it, is down.', since };
      } finally { clearTimeout(t); }
    }
  } finally { diagRunning = false; }
  if (state.ws === 'open') return null;
  set({ link });
  // the server answers: no need to wait for the backoff
  if (link.kind === 'reconnecting' && retryTimer && state.auth === 'ok') scheduleConnect(0);
  return link;
}

/** "Retry now": asks the tunnel to try at once (when it is the one down) and reconnects the live connection. */
export function retryNow(askTunnel = true) {
  if (askTunnel && state.link?.kind === 'tunnel') fetch('/__longhall/tunnel/retry', { method: 'POST', cache: 'no-store' }).catch(() => {});
  retry = 1000;
  if (state.auth === 'ok' && started) scheduleConnect(askTunnel ? 1500 : 0);
  setTimeout(() => { void diagnose(); }, askTunnel ? 2500 : 300);
}

/** The first load could not reach the server (the "Connecting" screen). */
export function noteUnreachable() { void diagnose(); }
/** The first load reached the server. */
export function noteReachable() { lostAt = null; set({ link: null }); }

function onMessage(m: any) {
  switch (m.type) {
    case 'hello': wireHello(wire, m.tree); set({ tree: m.tree, auth: 'ok' }); break;
    case 'deltas': wireRevs(wire, m.revs); break;
    case 'machine': {
      const tree = wireFull(wire, receivedTree, m.machine, m.rev);
      if (tree !== receivedTree) set({ tree });
      break;
    }
    case 'machine.delta': {
      const r = wireDelta(wire, receivedTree, m);
      if (r && 'resync' in r) { if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'resync', machine: r.resync })); }
      else if (r && r.tree !== receivedTree) set({ tree: r.tree });
      break;
    }
    case 'transcript.entry': {
      const ls = entryListeners.get(key(m.machine, m.sessionId));
      if (ls) for (const l of ls) l(m.entry);
      break;
    }
    case 'session.state': {
      // quick badge update; the full machine snapshot follows right after
      const tree = receivedTree.map(mm => mm.name !== m.machine ? mm : { ...mm, dirs: mm.dirs.map(d => ({ ...d, sessions: d.sessions.map(s => s.sessionId !== m.sessionId ? s : { ...s, state: m.state ?? s.state, ...(s.codex && typeof m.restarting === 'boolean' ? { codex: { ...s.codex, restarting: m.restarting } } : {}), model: m.model ?? s.model, effort: m.effort ?? s.effort, permissionMode: m.permissionMode ?? s.permissionMode, ...(m.event === 'pendingSet' ? { pendingSet: m.pendingSet ?? null } : {}) }) })) });
      set({ tree });
      break;
    }
    case 'error': if (m.error?.message) toast(m.error.message, 'error'); break;
    case 'order': upsertOrder(m.order); break;
    case 'machine.removed': wireRemoved(wire, m.name); set({ tree: receivedTree.filter(x => x.name !== m.name) }); break;
    case 'notify': addNotice(m.notice); break;
  }
  for (const l of eventListeners) l(m);
}

/** Subscribes to conversation entries; returns the unsubscribe function. */
export function subscribeEntries(machine: string, sessionId: string, fn: EntryListener): () => void {
  const k = key(machine, sessionId);
  let set_ = entryListeners.get(k);
  const first = !set_;
  if (!set_) { set_ = new Set(); entryListeners.set(k, set_); }
  set_.add(fn);
  if (first && sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'subscribe', machine, sessionId }));
  return () => {
    const s = entryListeners.get(k);
    if (!s) return;
    s.delete(fn);
    if (!s.size) {
      entryListeners.delete(k);
      if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'unsubscribe', machine, sessionId }));
    }
  };
}

/** 0.23.37: the stream of an open conversation stopped - the hub renews the subscription on the agent. */
export function resubscribe(machine: string, sessionId: string): void {
  if (entryListeners.has(key(machine, sessionId)) && sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'subscribe', machine, sessionId, fresh: true }));
}

// ---------- orders ----------

export function upsertOrder(o: Order) {
  const i = state.orders.findIndex(x => x.id === o.id);
  const orders = [...state.orders];
  if (i >= 0) orders[i] = o; else orders.unshift(o);
  set({ orders });
}

export function loadOrders(): Promise<void> {
  // 0.29.8: after a reconnect the list is usually the one already held - the hub then answers 304 without the body
  return api<{ orders: Order[] }>('/api/orders', { revalidate: true }).then(r => set({ orders: r.orders, ordersLoaded: true }), () => {});
}

export function onEvent(fn: EventListener): () => void { eventListeners.add(fn); return () => eventListeners.delete(fn); }

// ---------- notifications ----------

export const unreadCount = (s: Pick<State, 'notices' | 'noticesSeen'>) => s.notices.filter(n => n.id > s.noticesSeen).length;

export function loadNotices(): Promise<void> {
  return api<{ notifications: Notice[]; sinks: string[] }>('/api/notifications?limit=50').then(r => {
    // keep events that arrived while loading
    const ids = new Set(r.notifications.map(n => n.id));
    const extra = state.notices.filter(n => !ids.has(n.id));
    const notices = [...extra, ...r.notifications].sort((a, b) => b.id - a.id).slice(0, 100);
    // first visit in this browser: history does not count as unread
    let seen = state.noticesSeen;
    if (lsGet(SEEN_KEY) === null) { seen = notices.reduce((a, n) => Math.max(a, n.id), 0); lsSet(SEEN_KEY, String(seen)); }
    set({ notices, noticeSinks: r.sinks || [], noticesSeen: seen });
  }, () => {});
}

function addNotice(n: Notice) {
  if (!n || state.notices.some(x => x.id === n.id)) return;
  set({ notices: [n, ...state.notices].slice(0, 100) });
  showBrowserNotice(n);
}

export function markNoticesRead() {
  const max = state.notices.reduce((a, n) => Math.max(a, n.id), state.noticesSeen);
  if (max === state.noticesSeen) return;
  lsSet(SEEN_KEY, String(max));
  set({ noticesSeen: max });
}

/** Browser notification state: on / blocked / off / unsupported. */
export type BrowserNotifyState = 'on' | 'blocked' | 'off' | 'unsupported';
export function browserNotifyState(): BrowserNotifyState {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && lsGet(NOTIFY_KEY) === '1' ? 'on' : 'off';
}

export async function enableBrowserNotify(): Promise<BrowserNotifyState> {
  if (typeof Notification === 'undefined') return 'unsupported';
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch { /* old Safari */ } }
  if (perm === 'granted') lsSet(NOTIFY_KEY, '1');
  return browserNotifyState();
}

export function disableBrowserNotify() { lsSet(NOTIFY_KEY, null); }

function showBrowserNotice(n: Notice) {
  if (browserNotifyState() !== 'on') return;
  try {
    const bn = new Notification(n.title, { body: n.body || undefined, tag: n.key });
    bn.onclick = () => {
      window.focus();
      if (n.url) location.hash = n.url.startsWith('#') ? n.url : `#${n.url.startsWith('/') ? '' : '/'}${n.url}`;
      bn.close();
    };
  } catch { /* e.g. Chrome on Android requires a service worker */ }
}

// ---------- tab title ----------

// 0.18.15: no unread counter in the title any more ("(53) Longhall") - the user does not use it; the
// notifications page keeps the log and marks the new ones.
let titleBase = 'Longhall';
function applyTitle() {
  document.title = titleBase;
}
/** Sets the tab title. */
export function setTitle(base: string) { titleBase = base || 'Longhall'; applyTitle(); }
