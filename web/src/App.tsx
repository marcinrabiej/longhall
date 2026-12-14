import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Menu } from 'lucide-react';
import { useStore, startWs, setAuth, dismissToast, setTitle, getState, subscribe, retryNow, noteUnreachable, noteReachable, ago } from './store';
import type { LinkInfo } from './store';
import { useRoute, replaceRoute, href } from './router';
import { Sidebar } from './components/Sidebar';
import { SessionView } from './components/SessionView';
import { ConfirmHost } from './components/Dialog';
import { Overview } from './components/Overview';
import { useOnboarding, loadOnboarding } from './onboardingState';
import { shouldRedirect } from './onboarding';
import { findSuccessor } from './fluid';
import { startProfiles } from './profiles';
import { installDeskActivity } from './deskActivity';
import { HallMark } from './components/HallMark';
import { sessionSlice, type SessionSlice } from './memo';

// 0.26.23: the pages other than a session and the overview load on first use (the App chunk was 900 kB)
const NewSessionDialog = lazy(() => import('./components/NewSessionDialog').then(m => ({ default: m.NewSessionDialog })));
const McpPanel = lazy(() => import('./components/McpPanel').then(m => ({ default: m.McpPanel })));
const UsagePage = lazy(() => import('./components/UsagePage').then(m => ({ default: m.UsagePage })));
const SettingsPage = lazy(() => import('./components/SettingsPage').then(m => ({ default: m.SettingsPage })));
const WaitingPage = lazy(() => import('./components/WaitingPage').then(m => ({ default: m.WaitingPage })));
const BoardPage = lazy(() => import('./components/BoardPage').then(m => ({ default: m.BoardPage })));
const OrderPage = lazy(() => import('./components/OrderPage').then(m => ({ default: m.OrderPage })));
const RoutinesPage = lazy(() => import('./components/RoutinesPage').then(m => ({ default: m.RoutinesPage })));
const RoutinePage = lazy(() => import('./components/RoutinePage').then(m => ({ default: m.RoutinePage })));
const NoticesPage = lazy(() => import('./components/NoticesPage').then(m => ({ default: m.NoticesPage })));
const ArmoryPage = lazy(() => import('./components/armory/ArmoryPage').then(m => ({ default: m.ArmoryPage })));
const ProjectsPage = lazy(() => import('./components/ProjectsPage').then(m => ({ default: m.ProjectsPage })));
const PhonePage = lazy(() => import('./components/PhonePage').then(m => ({ default: m.PhonePage })));
const WelcomePage = lazy(() => import('./components/WelcomePage').then(m => ({ default: m.WelcomePage })));

/** Shown while a page's code loads: nothing for the first 300 ms (a local hub answers sooner), then a spinner. */
function PageLoading() {
  const [show, setShow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShow(true), 300); return () => clearTimeout(t); }, []);
  return show ? <div className="empty" data-testid="page-loading"><span className="spinner" /></div> : null;
}

/** 0.26.23: the open session's part of the tree - the same object while hub events touch only other sessions. */
function useSessionSlice(machine: string | null, sid: string | null): SessionSlice | null {
  const last = useRef<SessionSlice | null>(null);
  return useStore(s => {
    const next = machine && sid ? sessionSlice(s.tree, machine, sid, last.current) : null;
    if (next) last.current = next;
    return next;
  });
}

// 0.16.32: one command on any machine with Longhall (`longhall login`) instead of a server path that exists on the hub
// only; the page checks that the address is a Longhall server at all and goes on by itself once a login in another tab
// (or the link opened by `longhall login`) set the cookie.
function Login() {
  const [server, setServer] = useState<'checking' | 'longhall' | 'other'>('checking');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    fetch('/api/health', { cache: 'no-store' }).then(r => r.json()).then(j => {
      if (alive) setServer(j && j.ok === true && typeof j.version === 'string' ? 'longhall' : 'other');
    }).catch(() => { if (alive) setServer('other'); });
    const t = setInterval(() => {
      fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' }).then(r => { if (r.ok) location.reload(); }).catch(() => {});
    }, 3000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const cmd = 'longhall login';
  const copy = () => { navigator.clipboard?.writeText(cmd).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); };
  if (server === 'other') return (
    <div className="login" data-testid="login-not-longhall">
      <div className="logo"><HallMark /> Longhall</div>
      <p><b>{location.host}</b> does not answer as a Longhall server.</p>
      <p className="muted">Another program may use this port now. Open the address the installer gave you (usually <a href="http://localhost:8740/">http://localhost:8740</a>).</p>
    </div>
  );
  return (
    <div className="login" data-testid="login">
      <div className="logo"><HallMark /> Longhall</div>
      <p>To sign in, run this in a terminal on any machine where Longhall is installed:</p>
      <div className="login-cmd">
        <code>{cmd}</code>
        <button className="btn sm" onClick={copy} data-testid="login-copy">{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <p className="muted">It opens this panel signed in. This page goes on by itself once you are signed in.</p>
      <details className="login-more">
        <summary>The command is not found</summary>
        <p className="muted">Use the full path <code>~/.local/share/longhall/longhall login</code>. On the hub itself, <code>node ~/.local/share/longhall/server/server.mjs login-link</code> prints a link to open in this browser.</p>
      </details>
    </div>
  );
}

export function App() {
  const auth = useStore(s => s.auth);
  // 0.26.23: no subscription to the whole tree (every machine event re-rendered the panel): whether there is a tree, the
  // open session's slice, the link state; toasts render in their own component
  const hasTree = useStore(s => s.tree.length > 0);
  const ws = useStore(s => s.ws);
  const route = useRoute();
  const [nav, setNav] = useState(false);
  const [newDlg, setNewDlg] = useState<{ machine?: string; dir?: string } | null>(null);
  const newBuild = useNewBuild();
  // 0.20.0: setup not finished on the hub: the home view goes to #/welcome once per page load (a hub without
  // /api/onboarding, or pending false: as before)
  const { ob, loaded: obLoaded } = useOnboarding();
  const obChecked = useRef(false);
  useEffect(() => { if (auth === 'ok' && !obLoaded) loadOnboarding(); }, [auth]);
  useEffect(() => { if (auth === 'ok') startProfiles(); }, [auth]); // 0.24.0: account profiles of the machines
  // 0.26.4: input in the panel holds phone alerts (phones with "Quiet while at the computer")
  useEffect(() => { if (auth === 'ok') return installDeskActivity(() => api('/api/desk/active', { body: {} })); }, [auth]);
  useEffect(() => {
    if (!obLoaded || obChecked.current) return;
    if (shouldRedirect(route.name, ob, obChecked.current)) replaceRoute('#/welcome');
    obChecked.current = true;
  }, [obLoaded]);

  useEffect(() => {
    // 0.14.3: only a 401 means "log in"; a server that is restarting (deploy) or a tunnel that is reconnecting is retried
    // with a "Connecting" screen instead of the login page or a blank window
    let alive = true, delay = 500;
    const check = () => fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' }).then(async r => {
      if (!alive) return;
      if (r.status === 401) setAuth('needed');
      else if (r.ok) { const me = await r.json(); if (!alive) return; noteReachable(); if (me.principal === 'device') location.replace('/mobile/'); else { setAuth('ok'); startWs(); } }
      else throw new Error(`HTTP ${r.status}`);
    }).catch(() => { if (!alive) return; noteUnreachable(); setTimeout(check, delay); delay = Math.min(3000, delay * 1.6); });
    check();
    const f = () => setAuth('needed');
    window.addEventListener('longhall:unauthorized', f);
    return () => { alive = false; window.removeEventListener('longhall:unauthorized', f); };
  }, []);
  useEffect(() => { if (route.name !== 'session' && route.name !== 'order') setTitle('Longhall'); }, [route]);

  // 0.16.14: a /clear (typed in the panel, in the terminal or on the phone) gives the session a new id and the old one
  // leaves the tree - the view follows it to the new conversation instead of "Session not found" and a click in the tree
  const sessKey = route.name === 'session' ? `${route.machine}\u0000${route.sessionId}` : null;
  const found = useSessionSlice(route.name === 'session' ? route.machine : null, route.name === 'session' ? route.sessionId : null);
  // 0.23.32: the session open in a focused, visible window counts as seen (the green dot goes away everywhere)
  const unseenOpen = route.name === 'session' && !!found?.session.unseen;
  useEffect(() => {
    if (!unseenOpen || route.name !== 'session') return;
    const { machine, sessionId } = route;
    const mark = () => { if (document.visibilityState === 'visible' && document.hasFocus()) api('/api/seen', { body: { machine, sessionId } }).catch(() => {}); };
    mark();
    window.addEventListener('focus', mark);
    document.addEventListener('visibilitychange', mark);
    return () => { window.removeEventListener('focus', mark); document.removeEventListener('visibilitychange', mark); };
  }, [unseenOpen, sessKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // the last view of the open session and when it left the tree (0.26.23: the time it was lost, not of the last render -
  // the panel no longer re-renders on every tree event)
  const lastSeen = useRef<{ key: string; found: SessionSlice; lostAt: number | null } | null>(null);
  if (found && sessKey) lastSeen.current = { key: sessKey, found, lostAt: null };
  else if (lastSeen.current && lastSeen.current.key === sessKey && lastSeen.current.lostAt === null) lastSeen.current.lostAt = Date.now();
  // when the route got this id: a session just started or followed after a /clear reaches the tree with the next list
  const routeAt = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  if (routeAt.current.key !== sessKey) routeAt.current = { key: sessKey, at: Date.now() };
  const [, rerender] = useState(0);
  useEffect(() => { if (!sessKey) return; const t = setTimeout(() => rerender(x => x + 1), 8100); return () => clearTimeout(t); }, [sessKey]);
  // the kept last view ends 15 s after the session left the tree
  useEffect(() => { if (!sessKey || found) return; const t = setTimeout(() => rerender(x => x + 1), 15100); return () => clearTimeout(t); }, [sessKey, !!found]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (route.name !== 'session' || found) return;
    const { machine, sessionId } = route;
    // follows the tree while the session is missing (the panel does not re-render on tree events any more)
    const look = () => {
      const tree = getState().tree;
      if (!tree.length) return;
      const last = lastSeen.current?.key === sessKey ? lastSeen.current.found.session : null;
      const next = findSuccessor(tree, machine, sessionId, last);
      if (next) replaceRoute(href.session(machine, next.sessionId));
    };
    look();
    return subscribe(look);
  }, [sessKey, !!found]); // eslint-disable-line react-hooks/exhaustive-deps

  const openMenu = useCallback(() => setNav(true), []);
  const onSidebarNew = useCallback((machine?: string, dir?: string) => { setNewDlg({ machine, dir }); setNav(false); }, []);
  const onNavigate = useCallback(() => setNav(false), []);

  if (auth === 'needed') return <Login />;
  if (auth === 'unknown') return <Connecting />;

  let main: JSX.Element;
  if (route.name === 'session') {
    // the session just left the tree (a /clear: its new id shows up with the next list): the last view stays for a moment
    // instead of a blank "not found" flash
    const ls = lastSeen.current;
    const recent = !found && ls?.key === sessKey && ls.lostAt !== null && Date.now() - ls.lostAt < 15000 ? ls.found : null;
    const f = found || recent;
    const arriving = !f && Date.now() - routeAt.current.at < 8000;
    main = f ? <SessionView key={route.machine + route.sessionId} machine={f.machine} session={f.session} windows={f.windows} onMenu={openMenu} />
      : <div className="empty"><button className="btn ghost icon only-mobile" onClick={openMenu}><Menu size={18} /></button>{hasTree && !arriving ? <><h2>Session not found</h2><div>It may have ended long ago, or machine {route.machine} is offline.</div></> : <span className="spinner" />}</div>;
  } else if (route.name === 'usage') main = <UsagePage onMenu={openMenu} />;
  else if (route.name === 'phone') main = <PhonePage onMenu={openMenu} />;
  else if (route.name === 'settings') main = <SettingsPage tab={route.tab} onMenu={openMenu} />;
  else if (route.name === 'waiting') main = <WaitingPage onMenu={openMenu} />;
  else if (route.name === 'board') main = <BoardPage onMenu={openMenu} />;
  else if (route.name === 'order') main = <OrderPage key={route.id} id={route.id} onMenu={openMenu} />;
  else if (route.name === 'routines') main = <RoutinesPage onMenu={openMenu} />;
  else if (route.name === 'routine') main = <RoutinePage key={String(route.id)} id={route.id} onMenu={openMenu} />;
  else if (route.name === 'notifications') main = <NoticesPage onMenu={openMenu} />;
  else if (route.name === 'armory') main = <ArmoryPage tab={route.tab} sub={route.sub} onMenu={openMenu} />;
  else if (route.name === 'projects') main = <ProjectsPage onMenu={openMenu} onNew={(machine, dir) => setNewDlg({ machine, dir })} />;
  else if (route.name === 'welcome') main = <WelcomePage onMenu={openMenu} onNew={machine => setNewDlg({ machine })} />;
  else if (route.name === 'mcp') main = <McpPanel machine={route.machine} dir={route.dir} onMenu={openMenu} />;
  else main = <Overview onMenu={openMenu} onNew={() => setNewDlg({})} />;

  return (
    <div className={`app${nav ? ' nav-open' : ''}`}>
      <div className="scrim" onClick={() => setNav(false)} />
      <Sidebar route={route} onNew={onSidebarNew} onNavigate={onNavigate} />
      <main className="main">
        {/* status notices float over the page (reserved overlay, no layout shift of the conversation below) */}
        {(ws === 'closed' || newBuild) && <div className="top-float">
          {ws === 'closed' && <LinkBanner />}
          {newBuild && <div className="update-banner" data-testid="update-banner">New version of the panel deployed <button className="btn sm primary" onClick={() => location.reload()}>Reload</button></div>}
        </div>}
        <Suspense fallback={<PageLoading />}>{main}</Suspense>
      </main>
      {newDlg && <Suspense fallback={null}><NewSessionDialog machine={newDlg.machine} dir={newDlg.dir} onClose={() => setNewDlg(null)} /></Suspense>}
      <ConfirmHost />
      <Toasts />
    </div>
  );
}

/** 0.26.23: toasts subscribe on their own (a toast re-rendered the whole panel). */
const Toasts = memo(function Toasts() {
  const toasts = useStore(s => s.toasts);
  return <div className="toasts">{toasts.map(t => <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>{t.text}</div>)}</div>;
});

/**
 * A tab opened before a deploy keeps running the old bundle (index.html is no-cache, but nobody reloads it). Every
 * minute and when the tab becomes visible: fetch index.html and compare its bundle with the one this tab loaded.
 */
function useNewBuild(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = [...document.querySelectorAll<HTMLScriptElement>('script[src]')].map(x => /\/assets\/index-[\w-]+\.js/.exec(x.src)?.[0]).find(Boolean);
    if (!mine) return; // vite dev server
    const check = () => fetch('/', { cache: 'no-store', credentials: 'same-origin' }).then(r => r.ok ? r.text() : '').then(html => {
      const live = /\/assets\/index-[\w-]+\.js/.exec(html)?.[0];
      if (!live || live === mine) return;
      // 0.14.3: reload by itself when nothing would be lost (no text typed anywhere, no dialog open); else the banner
      if (canAutoReload()) location.reload(); else setStale(true);
    }, () => {});
    const vis = () => { if (document.visibilityState === 'visible') check(); };
    const t = setInterval(check, 60e3);
    // a deploy restarts the server: right after the WebSocket reconnects, look for the new bundle
    let epoch = getState().wsEpoch;
    const unsub = subscribe(st => { if (st.wsEpoch !== epoch) { epoch = st.wsEpoch; setTimeout(check, 800); } });
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); unsub(); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return stale;
}

/** Nothing typed in any text field and no dialog open - reloading loses nothing. */
function canAutoReload(): boolean {
  if (document.querySelector('[role="dialog"], .modal, dialog[open]')) return false;
  // 0.18.12: dictation in progress (not in any value yet) - a reload would drop it
  if (document.querySelector('[data-composing="1"]')) return false;
  return ![...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input[type="text"], input:not([type])')].some(x => x.value.trim());
}

/** Shown until the server answers (instead of a blank window while it restarts after a deploy). */
function Connecting() {
  const link = useStore(s => s.link);
  return <div className="connecting" data-testid="connecting"><span className="wait-dot lg" /><span>Connecting to Longhall…</span>
    {link && <div className="link-info" data-testid="link-info" data-kind={link.kind}><LinkText link={link} /></div>}
  </div>;
}

/** Re-renders every second (the "since" and "next try" counters). */
function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => { if (!on) return; const t = setInterval(() => set(x => x + 1), 1000); return () => clearInterval(t); }, [on]);
}

/**
 * 0.18.5: what is wrong and since when, instead of a bare "reconnecting": no network on this computer, the tunnel to the
 * hub down (with its reason, e.g. a refused login from a foreign network), the hub server not answering, the hub silent.
 */
function LinkBanner() {
  const link = useStore(s => s.link);
  return <div className={`ws-banner link-banner${link ? ' ' + link.kind : ''}`} data-testid="link-banner" data-kind={link?.kind || ''} role="status">
    {link ? <LinkText link={link} /> : <span className="lb-title">No live connection to the server - reconnecting…</span>}
  </div>;
}

function LinkText({ link }: { link: LinkInfo }) {
  useTick(true);
  const now = Date.now();
  const at = new Date(link.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const next = link.nextAt && link.nextAt - now > 1500 ? `Next try in ${ago(link.nextAt - now)}.` : link.kind === 'tunnel' || link.kind === 'hub-down' || link.kind === 'hub-silent' ? 'Trying now…' : 'Reconnecting…';
  return <>
    <span className="lb-title">{link.title}</span>
    <span className="lb-since" data-testid="link-since">since {at} ({ago(now - link.since)})</span>
    {link.detail && <span className="lb-detail">{link.detail}</span>}
    {link.error && <span className="lb-err" title="the tunnel's last ssh error">{link.error}</span>}
    <span className="lb-next">{next} <button className="btn sm ghost" onClick={() => retryNow()} data-testid="link-retry">Retry now</button></span>
  </>;
}
