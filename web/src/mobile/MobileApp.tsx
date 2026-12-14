// Longhall on the phone (0.25.0): PWA and Android app. Tabs Sessions / Needs you / Settings, a session view modelled
// on the Claude Code app, and the pairing screens. Data: /api/tree, /api/notifications, session history; every answer
// goes through the confirmation sheet (`confirm: true`, enforced by the hub for devices).
import { useEffect, useRef, useState } from 'react';
import { Download, MessagesSquare, BellRing, Settings as SettingsIcon } from 'lucide-react';
import { api as panelApi, ApiError, sessPath } from '../api';
import { presentRestarts } from '../sessionPresentation';
import { coordinatorView, type CoordinatorSelection } from '../coordinatorView';
import type { MachineNode } from '../types';
import { nameStyleOf, type NameStyle } from '../naming';
import { HallMark } from '../components/HallMark';
import { isNative, listen, nativeApi, NativeDevice, optional, type NativeState, type OpenTarget, type UpdateInfo } from './native';
import { pairingCode, type Device } from './model';
import { imagePayload } from '../imagePayload';
import { AFTER_PAGE, AGY_STILL_OPEN, HISTORY_PAGE, SLOW_READS_MS, STALLED_READ_MS, clearAnswered, historyQuery, nextReadIn, offlineNow, allSessions, recentUpdates, treeVersionOf, treeWait, updatesSeen, waitCount, waitGroups, type Notice, type TreeAnswer } from './present';
import { SessionList } from './SessionList';
import { SessionView } from './SessionView';
import { clearSnaps, prefetch, prefetchPlan } from './sessionCache';
import { NeedsYou } from './NeedsYou';
import { Settings } from './Settings';
import { Pairing } from './Pairing';
import { Sheet, type Confirm } from './ui';
import './mobile.css';

// Keep the credential in memory only and remove it before any further navigation or fetch.
const initialCode = location.pathname === '/pair' ? new URLSearchParams(location.hash.slice(1)).get('code') || '' : '';
if (location.pathname === '/pair' && location.hash) history.replaceState(null, '', '/pair');
const api: typeof panelApi = (path, opts = {}) => isNative ? nativeApi(path, opts) : panelApi(path, { ...opts, device: true });
type Tab = 'sessions' | 'needs' | 'settings';
const AFTER_ANSWER_MS = 2500;

/** The phone UI is dark, in the panel's dark palette (the panel itself follows its own theme setting). */
function useDarkChrome() {
  useEffect(() => {
    const html = document.documentElement;
    html.classList.add('m-root');
    const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const before = metas.map(m => m.content);
    metas.forEach(m => { m.content = '#1F1E1D'; });
    return () => { html.classList.remove('m-root'); metas.forEach((m, i) => { m.content = before[i]; }); };
  }, []);
}

export function MobileApp({ nativeState }: { nativeState?: NativeState } = {}) {
  useDarkChrome();
  const authEpoch = useRef(0);
  const [device, setDevice] = useState<Device | null>(null);
  const [loading, setLoading] = useState(true);
  const [code, setCode] = useState(nativeState?.pairingLink || initialCode);
  const [apkUrl, setApkUrl] = useState<string | null>(null);
  const [hubUrl, setHubUrl] = useState('');
  const [name, setName] = useState('My phone');
  const [tree, setTree] = useState<MachineNode[]>([]);
  // 0.25.3: the panel's pin list and the chosen coordinator (Jarl) order the session list like the panel
  const [pins, setPins] = useState<string[]>([]);
  const [jarl, setJarl] = useState<CoordinatorSelection | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [sinks, setSinks] = useState<string[]>([]);
  const [nameStyle, setNameStyle] = useState<NameStyle>('norse');
  const [tab, setTab] = useState<Tab>(nativeState?.openUpdate ? 'settings' : nativeState?.openNotifications ? 'needs' : 'sessions');
  // 0.26.6: the update notice and the banner open Settings scrolled to Install (a counter: every tap scrolls again)
  const [focusUpdate, setFocusUpdate] = useState(nativeState?.openUpdate ? 1 : 0);
  const showUpdate = () => { setSelected(null); setTab('settings'); setFocusUpdate(n => n + 1); };
  const [selected, setSelected] = useState<{ machine: string; id: string } | null>(nativeState?.openSession ? { machine: nativeState.openSession.machine, id: nativeState.openSession.sessionId } : null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirm | null>(null);
  const [install, setInstall] = useState<any>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const clearPrivate = () => { clearSnaps(); clearAnswered(); authEpoch.current++; treeVersion.current = null; treeAt.current = ''; slowAt.current = 0; setDevice(null); setTree([]); setNotices([]); setSelected(null); setConfirmation(null); setConnected(false); };
  // 0.26.23: what the app reads and how often. Before, eight requests every 5 s, each a full answer. Now:
  // - the session list waits on the hub (GET /api/tree?version=&wait=): the hub answers when a session changes state,
  //   asks or finishes, so the list is current within a second and an idle hub costs one request per 15 s;
  // - notifications follow every answer of the list;
  // - the device, the name style, pins and the coordinator change rarely: read at start, when the app comes back to
  //   the front, after an action here, and once a minute.
  // A hub without the waiting list (older than 0.26.23) gives no `version`: the list is read every 5 s as before.
  const treeVersion = useRef<string | null>(null);
  const treeAt = useRef('');
  const slowAt = useRef(0);
  const refresh = async (opts: { wait?: boolean; all?: boolean } = {}): Promise<boolean> => {
    const epoch = authEpoch.current;
    const slow = opts.all || !slowAt.current || Date.now() - slowAt.current >= SLOW_READS_MS;
    const readSlow = async () => {
      const me = await api<{ device: Device }>('/api/devices/me');
      // 0.16.30: the names setting from the panel (older hubs have none: norse)
      const [d, p, c] = await Promise.all([api<{ names: string }>('/api/settings/display').catch(() => ({ names: 'norse' })),
        api<{ pins: string[] }>('/api/pins').catch(() => ({ pins: [] as string[] })), api<{ selection: CoordinatorSelection | null }>('/api/settings/coordinator').catch(() => ({ selection: null }))]);
      if (epoch !== authEpoch.current) return;
      slowAt.current = Date.now();
      setDevice(old => (old && JSON.stringify(old) === JSON.stringify(me.device) ? old : me.device)); setNameStyle(nameStyleOf(d.names));
      setPins(old => { const next = Array.isArray(p.pins) ? p.pins : []; return JSON.stringify(old) === JSON.stringify(next) ? old : next; });
      setJarl(old => (JSON.stringify(old) === JSON.stringify(c.selection ?? null) ? old : c.selection ?? null));
    };
    const readNotices = async () => {
      const n = await api<{ notifications: Notice[]; sinks: string[] }>('/api/notifications');
      if (epoch !== authEpoch.current) return;
      setNotices(old => (JSON.stringify(old) === JSON.stringify(n.notifications) ? old : n.notifications)); setSinks(old => (JSON.stringify(old) === JSON.stringify(n.sinks) ? old : n.sinks));
    };
    const held = opts.wait && treeVersion.current ? treeVersion.current : null;
    // the device first when it is due: a revoked phone learns it before anything else is asked
    if (slow && !held) await readSlow();
    const [t] = await Promise.all([api<TreeAnswer>(`/api/tree${treeWait(held)}`), ...(held ? [] : [readNotices()])]);
    if (epoch !== authEpoch.current) return false;
    // an answer older than the list already shown (a slow request overtaken by a newer one) is dropped
    if (!t.unchanged && Array.isArray(t.machines) && (!t.at || t.at >= treeAt.current)) { treeAt.current = t.at ?? treeAt.current; treeVersion.current = treeVersionOf(t.version); setTree(t.machines.map(m => presentRestarts(m))); }
    if (held) await Promise.all([readNotices(), ...(slow ? [readSlow()] : [])]);
    if (epoch === authEpoch.current) setConnected(true);
    return !!treeVersion.current;
  };
  useEffect(() => { if (!isNative) panelApi<{ apkUrl: string | null }>('/api/mobile/install').then(r => setApkUrl(r.apkUrl), () => {}); }, []);
  useEffect(() => {
    let alive = true, failingSince = 0, turn = 0, startedAt = 0, next: ReturnType<typeof setTimeout> | undefined;
    // One reading loop. `wait`: let the hub hold the list request until something changes. A newer turn (the app back
    // in front, a stalled request) takes over from the one in flight, whose answer no longer schedules anything.
    const check = async (wait = false) => {
      clearTimeout(next);
      if (!alive) return;
      if (document.visibilityState === 'hidden') { next = setTimeout(() => check(false), 5000); return; }
      const mine = ++turn, t0 = Date.now(); startedAt = t0;
      let held = false;
      try { held = await refresh({ wait }); if (!alive || mine !== turn) return; failingSince = 0; setLoading(false); setError(e => (e.startsWith('Hub unreachable') ? '' : e)); }
      catch (e) {
        if (!alive || mine !== turn) return;
        startedAt = 0;
        if (e instanceof ApiError && [401, 403].includes(e.status)) { setConnected(false); clearPrivate(); setLoading(false); next = setTimeout(() => check(false), 5000); return; }
        // 0.25.8: a single failed poll (Wi-Fi or Tailscale waking up) is not "Offline": retry in 2 s and keep the last
        // data; Offline and the toast only after the hub has stayed unreachable for OFFLINE_AFTER_MS
        failingSince ||= Date.now();
        if (offlineNow(failingSince, Date.now())) { setConnected(false); setLoading(false); setError('Hub unreachable. Reconnect to your private network.'); }
        next = setTimeout(() => check(false), 2000);
        return;
      }
      startedAt = 0;
      next = setTimeout(() => check(held), nextReadIn(held, Date.now() - t0));
    };
    check();
    // a request that never came back (the bridge lost it while the phone slept) must not stop the loop
    const watchdog = setInterval(() => { if (startedAt && Date.now() - startedAt > STALLED_READ_MS) check(false); }, 10_000);
    const visible = () => { if (document.visibilityState === 'visible') { failingSince = 0; slowAt.current = 0; check(); window.dispatchEvent(new Event('longhall:resume')); } };
    // 0.26.6: the Android app back in front fires `unlocked` (the WebView does not always report visibility): data
    // read at once instead of up to 5 s later
    const stopResume = listen('unlocked', () => { failingSince = 0; slowAt.current = 0; check(); window.dispatchEvent(new Event('longhall:resume')); });
    document.addEventListener('visibilitychange', visible);
    const unauthorized = () => { clearPrivate(); };
    window.addEventListener('longhall:unauthorized', unauthorized);
    const prompt = (e: Event) => { e.preventDefault(); setInstall(e); };
    window.addEventListener('beforeinstallprompt', prompt);
    if (!isNative && 'serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/mobile/sw.js', { scope: '/mobile/' }).catch(() => {});
    // a notification tapped while the app runs (Contract 2, event `open`)
    const stopOpen = listen('open', (target: OpenTarget) => { if (target?.machine && target?.sessionId) open(target.machine, target.sessionId); });
    const stopUpdate = listen('openUpdate', () => showUpdate());
    return () => { alive = false; authEpoch.current++; clearInterval(watchdog); clearTimeout(next); stopOpen(); stopUpdate(); stopResume(); document.removeEventListener('visibilitychange', visible); window.removeEventListener('longhall:unauthorized', unauthorized); window.removeEventListener('beforeinstallprompt', prompt); };
  }, []);
  // Android: a newer APK on the hub shows a banner over the session list; installing happens in Settings.
  // 0.26.12 (owner, 6.12): asked again when the app comes back to the front and every 15 minutes, and the banner shows
  // in every session too - a release deployed while the app runs is offered without restarting it
  useEffect(() => {
    if (!isNative || !device) return;
    const check = () => { optional(() => NativeDevice.checkUpdate()).then(setUpdate, () => {}); };
    check(); const t = setInterval(check, 15 * 60e3);
    window.addEventListener('longhall:resume', check);
    return () => { clearInterval(t); window.removeEventListener('longhall:resume', check); };
  }, [device?.id]);
  const updateBanner = update?.available ? <UpdateBanner current={update.current?.version} next={update.available.version} onOpen={showUpdate} /> : null;
  useEffect(() => { if (!error || error.startsWith('Hub unreachable')) return; const t = setTimeout(() => setError(''), 9000); return () => clearTimeout(t); }, [error]);
  useEffect(() => { if (!status) return; const t = setTimeout(() => setStatus(''), 3500); return () => clearTimeout(t); }, [status]);

  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); setStatus(''); try { await fn(); await refresh({ all: true }).catch(() => {}); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  const pair = () => act(async () => {
    const result = await api<{ device: Device }>('/api/devices/exchange', { body: { code: isNative ? code : pairingCode(code, location.origin), name, transport: 'cookie', ...(isNative ? { hubUrl } : {}) } });
    setCode(''); setDevice(result.device); if (isNative) location.reload(); else location.replace('/mobile/');
  });
  const open = (machine: string, id: string) => {
    setTab('sessions'); setSelected({ machine, id }); setStatus('');
    // 0.25.3: opening a session on the phone clears its green "finished, not opened yet" mark, as in the panel
    const s = allSessions(tree).find(x => x.machine === machine && x.session.sessionId === id)?.session;
    if (s?.unseen) api('/api/seen', { body: { machine, sessionId: id } }).catch(() => {});
  };
  const ask = (c: Confirm) => setConfirmation(c);
  // 0.25.4 (owner decision): answers on cards go at once, without the confirmation sheet; the sheet stays for
  // disconnecting or forgetting the hub. 0.26.9: the answered card hides at once (WaitCards) and the answer goes in the
  // background, without blocking the other cards; a refused answer shows the error and brings its card back.
  // 0.26.21: the hub needs up to a few seconds to see what the answer changed (the session works, its terminal dialog
  // is gone): read once more shortly after, instead of showing the old state until the next 5 s poll
  const respond = (c: Confirm) => { setError(''); void c.run().then(() => { refresh().catch(() => {}); setTimeout(() => { refresh().catch(() => {}); }, AFTER_ANSWER_MS); }, (e: any) => setError(e?.message || String(e))); };
  // 0.25.2: returns the reply; an Antigravity decision that agy did not take (closed === false) stays as an error toast
  const post = async (path: string, body: any) => { const r: any = await api(path, { body: { ...body, confirm: true } }); if (r?.closed === false) setError(AGY_STILL_OPEN); return r; };
  const disconnect = async () => { await api('/api/devices/disconnect', { body: {} }); clearPrivate(); if (isNative) location.reload(); else location.href = '/mobile/'; };

  const groups = waitGroups(tree);
  const needs = waitCount(groups);
  // 0.26.1: a dot on "Needs you" for notices that arrived since the tab was last open (finished turns excluded)
  const freshUpdates = tab !== 'needs' && recentUpdates(notices).some(n => n.kind !== 'done' && n.id > updatesSeen());
  const sessions = allSessions(tree);
  // 0.26.6: the sessions most likely opened next are fetched in the background, so they open without waiting
  useEffect(() => {
    if (!device || !connected) return;
    const list = allSessions(tree).filter(x => x.online).map(x => ({ key: `${x.machine}/${x.session.sessionId}`, activity: x.session.lastActivity, hot: ['waiting', 'permission', 'working'].includes(x.session.state) }));
    const plan = prefetchPlan(list.filter(l => !selected || l.key !== `${selected.machine}/${selected.id}`));
    if (!plan.length) return;
    const activity = new Map(list.map(l => [l.key, l.activity]));
    const t = setTimeout(() => prefetch(plan, k => activity.get(k) ?? null, (k, after) => { const i = k.indexOf('/'); return api(sessPath(k.slice(0, i), k.slice(i + 1), '/history') + (after ? historyQuery(AFTER_PAGE, null, after) : historyQuery(HISTORY_PAGE))); }), 400);
    return () => clearTimeout(t);
  }, [tree, device?.id, connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = selected ? sessions.find(s => s.machine === selected.machine && s.session.sessionId === selected.id) ?? null : null;
  const canRespond = !!device?.scopes.includes('respond') && connected && !busy;
  const canMessage = !!device?.scopes.includes('message');
  const inSession = !!device && tab === 'sessions' && !!selected;
  // 0.26.6: Android Back (MainActivity asks this first): a session goes back to the list, another tab to Sessions
  useEffect(() => {
    (window as any).__longhallBack = () => {
      if (!device) return false;
      // 0.26.11: an open sheet (the session menu) closes first
      const sheet = (window as any).__longhallSheet;
      if (typeof sheet === 'function' && sheet()) return true;
      if (selected) { setSelected(null); return true; }
      if (tab !== 'sessions') { setTab('sessions'); return true; }
      return false;
    };
    return () => { delete (window as any).__longhallBack; };
  }, [device, selected, tab]);

  const jarlActive = coordinatorView(tree, jarl).active;
  const jarlKey = jarlActive ? `${jarlActive.m.name}/${jarlActive.s.sessionId}` : null;
  let body;
  if (loading) body = <div className="m-page"><p className="m-empty">Connecting…</p></div>;
  else if (!device && error.startsWith('Hub unreachable')) body = <div className="m-page m-pair">
    <h1 className="m-title m-title-big">Hub unreachable</h1>
    <p>Reconnect to your private network (for example Tailscale), then try again.</p>
    <button type="button" className="m-btn m-btn-primary m-btn-wide" onClick={() => location.reload()}>Retry</button>
    {isNative && <details className="m-set"><summary>Lost access to this hub?</summary><p className="m-set-hint">Forget the local credential, then disconnect this device from the hub panel when reachable.</p><button type="button" className="m-btn m-btn-danger-outline" onClick={async () => { await NativeDevice.forget(); location.reload(); }}>Forget this device locally</button></details>}
  </div>;
  else if (!device) body = <Pairing code={code} setCode={setCode} hubUrl={hubUrl} setHubUrl={setHubUrl} name={name} setName={setName} busy={busy} onPair={pair} apkUrl={apkUrl} onError={setError} />;
  else if (inSession) body = <SessionView x={current} machine={selected!.machine} sessionId={selected!.id} deviceId={device.id} tree={tree} nameStyle={nameStyle} api={api} connected={connected}
    canRespond={canRespond} canMessage={canMessage} busy={busy} ask={ask} respond={respond} act={act} post={post} onBack={() => setSelected(null)} onOpen={open} onError={setError} onStatus={setStatus} banner={updateBanner} />;
  else if (tab === 'sessions') body = <>{updateBanner}<SessionList tree={tree} nameStyle={nameStyle} pins={pins} jarl={jarlKey} onOpen={open} /></>;
  else if (tab === 'needs') body = <>{updateBanner}<NeedsYou groups={groups} tree={tree} nameStyle={nameStyle} canRespond={canRespond} onOpen={open} notices={notices}
    env={{ canMessage, ask: respond, post, send: async (m, id, text) => { await api(`/api/machines/${encodeURIComponent(m)}/sessions/${encodeURIComponent(id)}/send`, { body: { text, confirm: true } }); },
      ...(canMessage ? { upload: async (m: string, id: string, blob: Blob, type: string) => (await api<{ path: string }>(`/api/machines/${encodeURIComponent(m)}/sessions/${encodeURIComponent(id)}/upload`, { body: await imagePayload(blob, type) })).path } : {}), onError: setError }} /></>;
  else body = <Settings api={api} focusUpdate={focusUpdate} device={device} connected={connected} nativeState={nativeState} sinks={sinks} apkUrl={apkUrl} install={install} onInstalled={() => setInstall(null)} ask={ask} onError={setError} onStatus={setStatus} onDisconnect={disconnect} />;

  return <div className={`m-app${inSession ? ' m-app-session' : ''}`}>
    {!inSession && <header className="m-head">
      <a href="/mobile/" className="m-logo" onClick={e => { if (device) { e.preventDefault(); setTab('sessions'); setSelected(null); } }}><HallMark />Longhall</a>
      <span className={`m-conn${device ? connected ? ' on' : ' off' : ''}`}>{device ? connected ? 'Connected' : 'Offline' : 'Your hub'}</span>
    </header>}
    {(error || status) && <div className="m-toasts">{error && <p role="alert" className="m-toast m-toast-err" onClick={() => setError('')}>{error}</p>}{status && <p role="status" className="m-toast">{status}</p>}</div>}
    <main className={inSession ? 'm-main m-main-session' : 'm-main'}>{body}</main>
    {device && !inSession && <nav className="m-tabs" aria-label="Phone navigation">
      {([['sessions', 'Sessions', MessagesSquare], ['needs', 'Needs you', BellRing], ['settings', 'Settings', SettingsIcon]] as const).map(([id, label, Icon]) => <button type="button" key={id} className={tab === id ? 'on' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => { setTab(id); setSelected(null); }}>
        <span className="m-tab-icon"><Icon size={22} aria-hidden="true" />{id === 'needs' && needs > 0 && <span className="m-badge" aria-label={`${needs} waiting`}>{needs > 99 ? '99+' : needs}</span>}{id === 'needs' && !needs && freshUpdates && <span className="m-dot" aria-label="New updates" data-testid="updates-dot" />}</span>
        <span className="m-tab-label">{label}</span>
      </button>)}
    </nav>}
    {confirmation && <Sheet confirm={confirmation} busy={busy} disabled={!connected} onCancel={() => setConfirmation(null)} onConfirm={() => act(async () => { await confirmation.run(); setConfirmation(null); })} />}
  </div>;
}

/** 0.26.12 (owner, 6.12): a newer app on the hub - one clear banner over the list, Needs you and every session. */
function UpdateBanner({ current, next, onOpen }: { current?: string; next: string; onOpen: () => void }) {
  return <button type="button" className="m-update-banner" data-testid="update-banner" onClick={onOpen}>
    <Download size={20} aria-hidden="true" className="m-update-icon" />
    <span className="m-update-text"><b>Longhall {next} is available</b>{current && <small>You have {current}. Update to get the latest fixes.</small>}</span>
    <span className="m-update-go">Update</span>
  </button>;
}
