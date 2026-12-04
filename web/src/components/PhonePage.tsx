import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Menu, Smartphone } from 'lucide-react';
import QRCode from 'qrcode';
import { api } from '../api';
import type { Device } from '../mobile/model';
import '../mobile/mobile.css';

interface Grant { webUrl: string; appUrl: string; hubUrl: string; expiresAt: number; scopes: string[] }
/** GET /api/phone/access (0.25.0; `phones` since 0.25.2): Tailscale on the hub, the phone origin and the APK this hub serves. */
interface Access {
  tailscale: { installed: boolean; version: string | null; backendState: string | null; running: boolean; authUrl: string | null; dnsName: string | null; user: string | null; https: boolean; serve: { origin: string } | null; phones?: { name: string; os: string; online: boolean }[]; error: string | null };
  origin: string | null; deviceOrigin: string; platform: string;
  app: { version: string | null; versionCode: number | null; size: number; url: string } | null;
}
type EnableResult = { ok: boolean; origin: string | null; consentUrl: string | null; message: string | null };
const TAILSCALE_PLAY = 'https://play.google.com/store/apps/details?id=com.tailscale.ipn';
const qrOf = (text: string, width = 240) => QRCode.toDataURL(text, { width, margin: 3, errorCorrectionLevel: 'M' });
/** After the owner opens Tailscale's "enable HTTPS" page, the page retries by itself for this long. */
const CONSENT_RETRY_MS = 6000, CONSENT_RETRY_FOR = 10 * 60_000;

type StepState = 'done' | 'current' | 'next';
function Step({ n, state, title, summary, testId, children }: { n: number; state: StepState; title: string; summary?: ReactNode; testId: string; children?: ReactNode }) {
  return <section className={`phone-step is-${state}`} data-testid={testId} data-state={state} aria-current={state === 'current' ? 'step' : undefined}>
    <div className="phone-step-mark" aria-hidden="true">{state === 'done' ? <Check size={16} /> : n}</div>
    <div className="phone-step-main">
      <h2>{title}</h2>
      {state === 'done' && summary && <div className="phone-step-summary">{summary}</div>}
      {children && <div className="phone-step-body">{children}</div>}
    </div>
  </section>;
}

/**
 * Phone (0.25.2): one ordered checklist, in the order the person does it. The hub detects every step it can
 * (hub in Tailscale, HTTPS address on, phone in the tailnet, phone paired) and opens the next one by itself.
 */
export function PhonePage({ onMenu }: { onMenu: () => void }) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [access, setAccess] = useState<Access | null>(null);
  const [grant, setGrant] = useState<Grant | null>(null);
  const [qr, setQr] = useState('');
  const [appQr, setAppQr] = useState('');
  const [playQr, setPlayQr] = useState('');
  const [readonly, setReadonly] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [hint, setHint] = useState<{ text: string; url?: string | null; label?: string } | null>(null);
  const [consentSince, setConsentSince] = useState<number | null>(null);
  const [phoneSkipped, setPhoneSkipped] = useState(false);
  const [now, setNow] = useState(Date.now());
  const retrying = useRef(false);
  const refresh = () => Promise.all([
    api<{ devices: Device[] }>('/api/devices').then(r => setDevices(r.devices)),
    api<Access>('/api/phone/access').then(setAccess),
  ]);
  useEffect(() => { refresh().catch(e => setError(e.message)); const t = setInterval(() => { setNow(Date.now()); refresh().catch(e => setError(e.message)); }, 5000); return () => clearInterval(t); }, []);
  useEffect(() => { qrOf(TAILSCALE_PLAY, 150).then(setPlayQr, () => {}); }, []);

  const ts = access?.tailscale;
  const hubOwnHttps = !!access && !access.origin && access.deviceOrigin.startsWith('https://');
  const phoneReady = !!access && (!!access.origin || hubOwnHttps);
  const active = devices.filter(d => !d.revokedAt && d.expiresAt > now);
  const phones = ts?.phones ?? [];
  const phoneOnline = phones.some(p => p.online);

  useEffect(() => { if (access?.app && phoneReady) qrOf(access.app.url).then(setAppQr, () => {}); else setAppQr(''); }, [access?.app?.url, phoneReady]);

  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); setError(''); try { await fn(); await refresh(); } catch (e: any) { setError(e.message); } finally { setBusy(''); } };
  const create = () => run('pair', async () => {
    setGrant(null); setQr('');
    const g = await api<Grant>('/api/devices/pairing', { body: { readonly } });
    setQr(await qrOf(g.webUrl, 300)); setGrant(g); setNow(Date.now());
  });
  const login = () => run('login', async () => {
    const r = await api<{ authUrl: string | null; message: string | null }>('/api/phone/access/login', { body: {} });
    setHint(r.authUrl ? { text: 'Sign in to Tailscale on the page that opened. This page moves on by itself when the hub is connected.', url: r.authUrl, label: 'Open the Tailscale sign-in' } : r.message ? { text: r.message } : null);
    if (r.authUrl) window.open(r.authUrl, '_blank', 'noopener');
  });
  const applyEnable = (r: EnableResult) => {
    if (r.ok) { setHint(null); setConsentSince(null); return; }
    if (r.consentUrl) { setHint({ text: 'Tailscale asks you once to allow HTTPS addresses in your tailnet. Click Enable on the page that opened. This page finishes by itself afterwards.', url: r.consentUrl, label: 'Open the Tailscale HTTPS page' }); setConsentSince(s => s ?? Date.now()); return; }
    setHint({ text: r.message || 'Could not turn on phone access.' }); setConsentSince(null);
  };
  const enable = () => run('enable', async () => {
    const r = await api<EnableResult>('/api/phone/access/enable', { body: {} });
    applyEnable(r);
    if (r.consentUrl) window.open(r.consentUrl, '_blank', 'noopener');
  });
  // After the HTTPS consent page was opened: try again quietly until Tailscale accepts (no second click needed).
  useEffect(() => {
    if (consentSince == null || access?.origin) return;
    const t = setInterval(async () => {
      if (retrying.current) return;
      if (Date.now() - consentSince > CONSENT_RETRY_FOR) { setConsentSince(null); setHint(h => h && { ...h, text: 'Still waiting for Tailscale. After you click Enable there, press Turn on phone access again.' }); return; }
      retrying.current = true;
      try { const r = await api<EnableResult>('/api/phone/access/enable', { body: {} }); if (r.ok) { applyEnable(r); await refresh(); } } catch { /* keep trying */ } finally { retrying.current = false; }
    }, CONSENT_RETRY_MS);
    return () => clearInterval(t);
  }, [consentSince, access?.origin]);
  const disable = () => run('disable', async () => { const r = await api<{ ok: boolean; message: string | null }>('/api/phone/access/disable', { body: {} }); setHint(r.ok ? null : { text: r.message || 'Could not turn off phone access.' }); });

  // Step states: the first step that is not done is current; a hub with its own HTTPS address skips the Tailscale steps.
  const done = {
    hub: !!ts?.running || hubOwnHttps,
    address: phoneReady,
    phone: phoneOnline || phoneSkipped || hubOwnHttps || active.length > 0,
    app: active.length > 0,
    pair: active.length > 0,
  };
  const order = ['hub', 'address', 'phone', 'app', 'pair'] as const;
  const firstOpen = order.find(k => !done[k]);
  const state = (k: typeof order[number]): StepState => done[k] ? 'done' : k === firstOpen || (k === 'pair' && firstOpen === 'app') ? 'current' : 'next';
  const size = access?.app ? `${(access.app.size / 1048576).toFixed(1)} MB` : '';
  const valid = grant && now < grant.expiresAt;
  const hintBox = hint && <div role="status" className="phone-hint">{hint.text}{hint.url && <p><a className="btn primary" href={hint.url} target="_blank" rel="noopener">{hint.label || 'Open'}</a></p>}{consentSince != null && <p className="muted">Checking again every few seconds…</p>}</div>;

  return <div className="page phone-page"><div className="page-inner">
    <div className="row"><button className="btn ghost icon only-mobile" aria-label="Open menu" onClick={onMenu}><Menu size={18} /></button><h1><Smartphone size={24} /> Phone</h1></div>
    <p className="lead">Your sessions, questions and alerts on an Android phone, straight from your own hub. No app store, no cloud account. Five steps, in this order; each one ticks itself off.</p>
    {error && <p role="alert" className="error">{error}</p>}
    {!access ? <p className="muted">Checking…</p> : <ol className="phone-steps">
      <Step n={1} state={state('hub')} testId="phone-step-hub" title="Connect the hub to Tailscale"
        summary={hubOwnHttps ? <>Not needed: this hub has its own HTTPS address.</> : <>The hub is in your tailnet as <code>{ts!.dnsName}</code>{ts!.user ? <> ({ts!.user})</> : null}.</>}>
        {!done.hub && <>
          <p>Tailscale is a private network between your own devices. The hub stays closed to the internet; only your devices reach it.</p>
          {!ts!.installed ? <>
            <p><strong>Install Tailscale on the hub machine</strong>, then come back here:</p>
            {access.platform === 'darwin'
              ? <p>Download the Tailscale app from <a href="https://tailscale.com/download/mac" target="_blank" rel="noopener">tailscale.com/download</a> and sign in.</p>
              : <pre className="phone-url">curl -fsSL https://tailscale.com/install.sh | sh{'\n'}sudo tailscale set --operator=$USER</pre>}
          </> : <>
            <p>Tailscale is installed on the hub{ts!.version ? ` (${ts!.version})` : ''} but not signed in{ts!.backendState ? ` (${ts!.backendState})` : ''}.</p>
            <button className="btn primary" disabled={!!busy} onClick={login}>{busy === 'login' ? 'Opening…' : 'Connect the hub to Tailscale'}</button>
          </>}
          {ts!.error && <p className="muted">Tailscale: {ts!.error}</p>}
          {state('hub') === 'current' && hintBox}
        </>}
      </Step>

      <Step n={2} state={state('address')} testId="phone-step-network" title="Turn on the phone address"
        summary={<>Phones open <code className="phone-url" data-testid="phone-origin">{access.origin || access.deviceOrigin}</code>{access.origin && <> <button className="btn ghost sm" disabled={!!busy} onClick={disable}>{busy === 'disable' ? 'Turning off…' : 'Turn off'}</button></>}</>}>
        {!done.address && done.hub && <>
          <p>The hub gets an HTTPS address that only devices in your tailnet can open, with a certificate the phone trusts.</p>
          <button className="btn primary" disabled={!!busy || consentSince != null} onClick={enable}>{busy === 'enable' ? 'Turning on…' : 'Turn on phone access'}</button>
          {hintBox}
        </>}
        {!done.address && !done.hub && <p className="muted">After step 1.</p>}
      </Step>

      <Step n={3} state={state('phone')} testId="phone-step-phone" title="Put the phone in the same tailnet"
        summary={phoneOnline ? <>In your tailnet: {phones.filter(p => p.online).map(p => p.name).join(', ')}.</> : hubOwnHttps ? <>Not needed.</> : <>Done.</>}>
        {!done.phone && <>
          <div className="phone-side">
            {playQr && <img src={playQr} alt="Tailscale on Google Play" width="96" height="96" />}
            <p>On the phone, install <a href={TAILSCALE_PLAY} target="_blank" rel="noopener">Tailscale from Google Play</a> (scan the code with the camera), sign in with the same account{ts?.user ? <> (<strong>{ts.user}</strong>)</> : null} and leave it switched on.</p>
          </div>
          {phones.length > 0
            ? <p className="muted">Seen in your tailnet but offline: {phones.map(p => p.name).join(', ')}. Open Tailscale on the phone and switch it on.</p>
            : <p className="muted">Waiting for a phone to join your tailnet…</p>}
          <button className="btn ghost sm" onClick={() => setPhoneSkipped(true)}>The phone is connected, continue</button>
        </>}
      </Step>

      <Step n={4} state={state('app')} testId="phone-step-app" title="Install the Longhall app"
        summary={<>Installed. Updates come from this hub: the app offers them after you update Longhall.</>}>
        {!done.app && (!access.app ? <p className="muted">This hub's package has no Android app yet.</p> : <>
          <p>Longhall {access.app.version || ''} for Android{size && ` · ${size}`}. Scan with the phone's camera, download and open the file. Android asks once to allow installs from your browser.</p>
          {phoneReady && appQr ? <div className="phone-qr"><img src={appQr} alt="Download the Longhall app" width="200" height="200" /><a href={access.app.url} data-testid="apk-link">{access.app.url}</a></div>
            : <p className="muted">After step 2: the phone downloads the app from the phone address.</p>}
        </>)}
      </Step>

      <Step n={5} state={state('pair')} testId="phone-step-pair" title="Pair the phone"
        summary={<>{active.map(d => d.name).join(', ')} paired. In the app open <strong>Settings → Live alerts</strong> to get notified when a session needs you.</>}>
        <p>{done.pair ? 'Another phone? ' : ''}Open the Longhall app, unlock it, tap <strong>Scan QR code</strong> and scan this code. It works once, for 5 minutes.</p>
        <label className="phone-check"><input type="checkbox" checked={readonly} disabled={!!busy} onChange={e => setReadonly(e.target.checked)} /> Read-only access</label>
        <p className="muted">{readonly ? 'View sessions and notifications.' : 'View sessions, send messages, and answer questions or allow a request once. No hub administration.'}</p>
        <button className={`btn ${done.pair ? '' : 'primary'}`} disabled={!!busy} onClick={create}>{busy === 'pair' ? 'Creating…' : grant ? 'Create a new code' : 'Create pairing code'}</button>
        {!phoneReady && <p className="muted">Without step 2 the code points at {access.deviceOrigin}, which a phone cannot open.</p>}
        {valid && <div className="phone-qr"><img src={qr} alt="Scan to pair with this hub" width="260" height="260" /><p>Expires in {Math.max(1, Math.ceil((grant.expiresAt - now) / 60000))} min · works once</p><a href={grant.webUrl} data-testid="pairing-link">Open pairing link</a><button className="btn" onClick={() => navigator.clipboard.writeText(grant.webUrl).catch(() => setError('Could not copy. Use the pairing link instead.'))}>Copy link</button><details><summary>Open in the Android app</summary><a className="phone-url" href={grant.appUrl}>{grant.appUrl}</a></details></div>}
        {grant && !valid && <p role="status">This code has expired. Create a new one.</p>}
        {!done.pair && <p className="muted">Then, in the app: <strong>Settings → Live alerts</strong>, allow notifications and battery use, so the phone rings when a session needs you.</p>}
      </Step>
    </ol>}

    <section className="phone-card"><div className="phone-eyebrow">PAIRED DEVICES</div><p>Disconnect immediately removes access. Each pairing expires after 30 days.</p>
      {!devices.length && <p className="muted">No devices paired yet.</p>}
      {devices.map(d => <div key={d.id} className="phone-device"><div><strong>{d.name}</strong><p className="muted">{d.scopes.join(' · ')}<br />{d.revokedAt ? 'Disconnected' : d.expiresAt <= now ? 'Expired' : `Expires ${new Date(d.expiresAt).toLocaleDateString()}`} · {d.lastUsedAt ? `Last used ${new Date(d.lastUsedAt).toLocaleString()}` : 'Not used yet'}</p></div>{!d.revokedAt && d.expiresAt > now && <button className="btn danger" disabled={!!busy} onClick={() => run('revoke', async () => { await api(`/api/devices/${d.id}/revoke`, { body: {} }); })}>Disconnect</button>}</div>)}
    </section>
  </div></div>;
}
