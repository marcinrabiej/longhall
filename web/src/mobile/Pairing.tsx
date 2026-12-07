// Pairing: the PWA /pair page and the unpaired Android app. Clear steps; the app scans the panel's QR code.
import { useState } from 'react';
import { QrCode, ClipboardPaste } from 'lucide-react';
import { isNative, NativeDevice, optional } from './native';
import { nativePairing, pairingCode } from './model';
import { linkHost } from './present';

export function Pairing({ code, setCode, hubUrl, setHubUrl, name, setName, busy, onPair, apkUrl, onError }: {
  code: string; setCode: (v: string) => void; hubUrl: string; setHubUrl: (v: string) => void; name: string; setName: (v: string) => void;
  busy: boolean; onPair: () => void; apkUrl: string | null; onError: (m: string) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [scanMissing, setScanMissing] = useState(false);
  const hub = isNative ? (() => { try { return nativePairing(code, hubUrl).hubUrl.replace(/^https:\/\//, ''); } catch { return linkHost(code) || ''; } })() : location.host;
  const needsHub = isNative && !!code.trim() && !/^(longhall:|https:)/.test(code.trim());
  const scan = async () => {
    setScanning(true);
    try {
      const r = await optional(() => NativeDevice.scanPairingCode());
      if (!r) { setScanMissing(true); return; }
      if (r.text) setCode(r.text.trim());
    } catch (e: any) { if (!/cancel/i.test(e.message || '')) onError(e.message); }
    finally { setScanning(false); }
  };
  const paste = async () => { try { const t = await navigator.clipboard.readText(); if (t) setCode(t.trim()); } catch { onError('Paste the link into the field below.'); } };
  const appLink = (() => { if (isNative) return null; try { return `longhall://pair?${new URLSearchParams({ url: location.origin, code: pairingCode(code, location.origin) })}`; } catch { return null; } })();
  return <div className="m-page m-pair">
    <div className="m-eyebrow">Pair with your hub</div>
    <h1 className="m-title m-title-big">Take your sessions with you.</h1>
    <ol className="m-steps">
      <li><b>On your computer</b> open <b>Phone</b> in the Longhall panel.</li>
      <li>Tap <b>Create pairing code</b>.</li>
      <li>{isNative ? <>Scan the QR code, or paste the pairing link.</> : <>Open the link from the QR code on this phone, or paste it below.</>}</li>
    </ol>
    {isNative && <div className="m-pair-actions">
      {!scanMissing && <button type="button" className="m-btn m-btn-primary m-btn-wide" disabled={scanning || busy} onClick={scan}><QrCode size={18} aria-hidden="true" />{scanning ? 'Opening camera…' : 'Scan QR code'}</button>}
      <button type="button" className="m-btn m-btn-ghost m-btn-wide" onClick={paste}><ClipboardPaste size={18} aria-hidden="true" />Paste link</button>
      {scanMissing && <p className="m-set-hint">This app version cannot scan. Update the app or paste the link.</p>}
    </div>}
    <form className="m-form" onSubmit={e => { e.preventDefault(); onPair(); }}>
      <label className="m-label">Pairing link or code<textarea className="m-input" rows={3} value={code} onChange={e => setCode(e.target.value)} required autoComplete="off" spellCheck={false} placeholder="https://your-hub/pair#code=…" /></label>
      {needsHub && <label className="m-label">Hub HTTPS address (for a raw code)<input className="m-input" type="url" placeholder="https://hub.example.com" value={hubUrl} onChange={e => setHubUrl(e.target.value)} /></label>}
      <label className="m-label">Device name<input className="m-input" value={name} maxLength={80} onChange={e => setName(e.target.value)} required /></label>
      <p className="m-set-hint">Hub: {hub || 'from the pairing link'}</p>
      <button className="m-btn m-btn-primary m-btn-wide" disabled={busy}>{busy ? 'Pairing…' : 'Pair this device'}</button>
    </form>
    {!isNative && <div className="m-set m-pair-app">
      <h2>Using the Android app?</h2>
      <p className="m-set-hint">The app alerts you when a session needs you, even in the background.</p>
      <div className="m-set-actions">{apkUrl && <a className="m-btn m-btn-ghost" href={apkUrl}>Download APK</a>}{appLink && <a className="m-btn m-btn-ghost" href={appLink}>Open Android app</a>}</div>
    </div>}
    <p className="m-foot">Private connection: the phone talks only to your own hub.</p>
  </div>;
}
