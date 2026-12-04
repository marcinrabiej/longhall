import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Menu } from 'lucide-react';
import { useStore, startWs, setAuth, dismissToast, setTitle, getState, subscribe, retryNow, noteUnreachable, noteReachable, ago } from './store';
import type { LinkInfo } from './store';
import { useRoute, replaceRoute, href } from './router';
import { Sidebar } from './components/Sidebar';
import { SessionView } from './components/SessionView';
import { NewSessionDialog } from './components/NewSessionDialog';
import { McpPanel } from './components/McpPanel';
import { UsagePage } from './components/UsagePage';
import { SettingsPage } from './components/SettingsPage';
import { WaitingPage } from './components/WaitingPage';
import { BoardPage } from './components/BoardPage';
import { OrderPage } from './components/OrderPage';
import { RoutinesPage } from './components/RoutinesPage';
import { RoutinePage } from './components/RoutinePage';
import { NoticesPage } from './components/NoticesPage';
import { ArmoryPage } from './components/armory/ArmoryPage';
import { ProjectsPage } from './components/ProjectsPage';
import { ConfirmHost } from './components/Dialog';
import { PhonePage } from './components/PhonePage';
import { Overview } from './components/Overview';
import { WelcomePage, useOnboarding, loadOnboarding } from './components/WelcomePage';
import { shouldRedirect } from './onboarding';
import { findSession } from './util';
import { findSuccessor } from './fluid';
import { startProfiles } from './profiles';
import { installDeskActivity } from './deskActivity';
import { HallMark } from './components/HallMark';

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
  const tree = useStore(s => s.tree);
  const ws = useStore(s => s.ws);
  const toasts = useStore(s => s.toasts);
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
  const found = route.name === 'session' ? findSession(tree, route.machine, route.sessionId) : null;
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
  const lastSeen = useRef<{ key: string; found: NonNullable<typeof found>; at: number } | null>(null);
  if (found && sessKey) lastSeen.current = { key: sessKey, found, at: Date.now() };
  // when the route got this id: a session just started or followed after a /clear reaches the tree with the next list
  const routeAt = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  if (routeAt.current.key !== sessKey) routeAt.current = { key: sessKey, at: Date.now() };
  const [, rerender] = useState(0);
  useEffect(() => { if (!sessKey) return; const t = setTimeout(() => rerender(x => x + 1), 8100); return () => clearTimeout(t); }, [sessKey]);
  useEffect(() => {
    if (route.name !== 'session' || found || !tree.length) return;
    const last = lastSeen.current?.key === sessKey ? lastSeen.current.found.session : null;
    const next = findSuccessor(tree, route.machine, route.sessionId, last);
    if (next) replaceRoute(href.session(route.machine, next.sessionId));
  }, [tree, sessKey, !!found]);

  if (auth === 'needed') return <Login />;
  if (auth === 'unknown') return <Connecting />;

  const openMenu = () => setNav(true);
  let main: JSX.Element;
  if (route.name === 'session') {
    // the session just left the tree (a /clear: its new id shows up with the next list): the last view stays for a moment
    // instead of a blank "not found" flash
    const recent = !found && lastSeen.current?.key === sessKey && Date.now() - lastSeen.current.at < 15000 ? lastSeen.current.found : null;
    const f = found || recent;
    const arriving = !f && Date.now() - routeAt.current.at < 8000;
    main = f ? <SessionView key={route.machine + route.sessionId} machine={f.machine} session={f.session} onMenu={openMenu} />
      : <div className="empty"><button className="btn ghost icon only-mobile" onClick={openMenu}><Menu size={18} /></button>{tree.length && !arriving ? <><h2>Session not found</h2><div>It may have ended long ago, or machine {route.machine} is offline.</div></> : <span className="spinner" />}</div>;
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
      <Sidebar route={route} onNew={(machine, dir) => { setNewDlg({ machine, dir }); setNav(false); }} onNavigate={() => setNav(false)} />
      <main className="main">
        {/* status notices float over the page (reserved overlay, no layout shift of the conversation below) */}
        {(ws === 'closed' || newBuild) && <div className="top-float">
          {ws === 'closed' && <LinkBanner />}
          {newBuild && <div className="update-banner" data-testid="update-banner">New version of the panel deployed <button className="btn sm primary" onClick={() => location.reload()}>Reload</button></div>}
        </div>}
        {main}
      </main>
      {newDlg && <NewSessionDialog machine={newDlg.machine} dir={newDlg.dir} onClose={() => setNewDlg(null)} />}
      <ConfirmHost />
      <div className="toasts">{toasts.map(t => <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismissToast(t.id)}>{t.text}</div>)}</div>
    </div>
  );
}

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
