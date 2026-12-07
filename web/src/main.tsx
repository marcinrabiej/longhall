import { Component, ReactNode, StrictMode, lazy, Suspense } from 'react';
import { isNative } from './mobile/native';
const NativeGate = lazy(() => import('./mobile/NativeGate').then(m => ({ default: m.NativeGate })));
import { createRoot } from 'react-dom/client';
const App = lazy(() => import('./App').then(m => ({ default: m.App })));
const MobileApp = lazy(() => import('./mobile/MobileApp').then(m => ({ default: m.MobileApp })));
const mobile = isNative || location.pathname === '/pair' || location.pathname.startsWith('/mobile');
import './styles.css';
import './theme';
import { installInputLog } from './inputlog';
import { installPasteFix } from './pasteFix';
import { pruneDrafts } from './cardDraft';

// 0.16.6: rotations (spinners) start only once the page has settled - see .spinner in styles.css
setTimeout(() => document.documentElement.classList.add('anim-ok'), 700);
if (!mobile) installInputLog();
pruneDrafts(); // 0.18.12: card drafts older than 48 h
installPasteFix();

/**
 * 0.14.3: an error while rendering shows what broke and a Reload button instead of a blank white window (React
 * unmounts the whole tree on an uncaught render error).
 */
class Crash extends Component<{ children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error) { console.error('[longhall] render error', err); }
  render() {
    const e = this.state.err;
    if (!e) return this.props.children;
    return (
      <div className="connecting crash" data-testid="crash">
        <b>The panel hit an error</b>
        <pre className="pre">{String(e.stack || e.message || e).slice(0, 1200)}</pre>
        <button className="btn primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(<StrictMode><Crash><Suspense fallback={<div className="connecting">Connecting to Longhall…</div>}>{isNative ? <NativeGate>{state => <MobileApp nativeState={state} />}</NativeGate> : mobile ? <MobileApp /> : <App />}</Suspense></Crash></StrictMode>);
