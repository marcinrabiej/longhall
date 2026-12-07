import { clearSnaps } from './sessionCache';
import { useEffect, useState, type ReactNode } from 'react';
import { Fingerprint } from 'lucide-react';
import { NativeDevice, listen, type NativeState } from './native';
import './mobile.css';
import { HallMark } from '../components/HallMark';

/** Unmount the entire session UI on pause, not just a translucent lock overlay. */
export function NativeGate({ children }: { children: (state: NativeState) => ReactNode }) {
  const [state, setState] = useState<NativeState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    document.documentElement.classList.add('m-root');
    NativeDevice.state().then(s => { if (alive) setState(s); }, e => { if (alive) setError(e.message); });
    const listener = NativeDevice.addListener('locked', () => { clearSnaps(); setState(null); setError(''); });
    // 0.25.3: with lock mode grace/never the shell says when the app may show the sessions without unlocking
    const stopUnlocked = listen('unlocked', () => { NativeDevice.state().then(s => { if (alive && s.unlocked) setState(p => p?.unlocked ? p : s); }, () => {}); });
    return () => { alive = false; listener.then(l => l.remove()); stopUnlocked(); };
  }, []);
  if (state?.unlocked) return <>{children(state)}</>;
  const unlock = async () => { setBusy(true); setError(''); try { await NativeDevice.unlock(); setState(await NativeDevice.state()); } catch (e: any) { setError(e.message); } finally { setBusy(false); } };
  return <div className="m-app">
    <header className="m-head"><span className="m-logo"><HallMark />Longhall</span><span className="m-conn">Locked</span></header>
    <main className="m-main"><div className="m-page m-pair">
      <h1 className="m-title m-title-big">Your hub. Your device.</h1>
      <p>Unlock with biometrics or your Android screen lock to see your sessions.</p>
      {error && <p role="alert" className="m-toast m-toast-err">{error}</p>}
      <button type="button" className="m-btn m-btn-primary m-btn-wide" disabled={busy} onClick={unlock}><Fingerprint size={18} aria-hidden="true" />{busy ? 'Authenticating…' : 'Unlock Longhall'}</button>
    </div></main>
  </div>;
}
