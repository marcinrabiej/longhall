// Settings tab: this device, the hub, live alerts (Android app), app version and update. 0.26.3: the hub's notices
// moved to "Needs you" (Updates); a second list here only cluttered the page.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BatteryCharging, ChevronRight, Download, Smartphone, Server, Bell, Info, Gauge } from 'lucide-react';
import { UsageScreen } from './Limits';
import { isNative, listen, NativeDevice, optional, type LinkState, type LockMode, type NativeState, type UpdateInfo } from './native';

const LOCK_MODES: [LockMode, string][] = [['always', 'Every time'], ['grace', 'After 5 min'], ['never', 'Never']];
import { DELAYS, DESK_QUIET, delayLabel } from './present';
import type { Device } from './model';
import type { Confirm } from './ui';


function Row({ label, value, children }: { label: string; value?: string; children?: ReactNode }) {
  return <div className="m-set-row"><span className="m-set-label">{label}</span>{value !== undefined && <span className="m-set-value">{value}</span>}{children}</div>;
}

export function Settings({ api, focusUpdate = 0, device, connected, nativeState, sinks, apkUrl, install, onInstalled, ask, onError, onStatus, onDisconnect }: {
  /** 0.26.12: plan limits are read through the device's API */ api: <T = any>(path: string, opts?: any) => Promise<T>;
  /** 0.26.6: grows when Settings should scroll to the update (notice or banner tapped) */ focusUpdate?: number;
  device: Device; connected: boolean; nativeState?: NativeState; sinks: string[]; apkUrl: string | null;
  install: any; onInstalled: () => void; ask: (c: Confirm) => void; onError: (m: string) => void; onStatus: (m: string) => void; onDisconnect: () => Promise<void>;
}) {
  const [link, setLink] = useState<LinkState | null>(nativeState?.link ?? null);
  const [legacy, setLegacy] = useState({ enabled: !!nativeState?.notificationsEnabled, background: !!nativeState?.backgroundEnabled });
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState('');
  const [busy, setBusy] = useState(false);
  const updateRef = useRef<HTMLDivElement>(null);
  // scroll to Install once the update check has answered (the row only exists then)
  useEffect(() => {
    if (!focusUpdate || !update) return;
    const el = updateRef.current;
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash'); const t = setTimeout(() => el.classList.remove('flash'), 1600);
    return () => clearTimeout(t);
  }, [focusUpdate, update]);
  useEffect(() => {
    if (!isNative) return;
    const stop = listen('link', (l: LinkState) => setLink(l));
    check(false);
    return stop;
  }, []);
  const check = async (manual: boolean) => {
    setChecking(true);
    try { const u = await optional(() => NativeDevice.checkUpdate()); setUpdate(u); if (manual && u && !u.available) onStatus('Longhall is up to date.'); }
    catch (e: any) { if (manual) onError(`Update check failed: ${e.message}`); }
    finally { setChecking(false); }
  };
  const configure = async (enabled: boolean, delaySec = link?.delaySec ?? 30) => {
    setBusy(true);
    try {
      const r = await optional(() => NativeDevice.configureLink({ enabled, delaySec }));
      if (r) setLink(r);
      else { const old = await NativeDevice.configureNotifications({ enabled, background: enabled }); setLegacy(old); }
    } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  const battery = async () => {
    try { const r = await optional(() => NativeDevice.requestBatteryExemption()); if (r && link) setLink({ ...link, batteryExempt: r.batteryExempt }); }
    catch (e: any) { onError(e.message); }
  };
  const [lockMode, setLockModeState] = useState<LockMode | undefined>(nativeState?.lockMode);
  const setLock = async (mode: LockMode) => {
    try { const r = await optional(() => NativeDevice.setLockMode({ mode })); if (r) setLockModeState(r.lockMode); }
    catch (e: any) { onError(e.message); }
  };
  const [secure, setSecureState] = useState<boolean>(!!nativeState?.secureScreen);
  const setSecure = async (enabled: boolean) => {
    try { const r = await optional(() => NativeDevice.setSecureScreen({ enabled })); if (r) setSecureState(r.secureScreen); }
    catch (e: any) { onError(e.message); }
  };
  const doInstall = async () => {
    setInstalling('Downloading…');
    try {
      const r = await optional(() => NativeDevice.installUpdate());
      setInstalling(r?.status === 'permission' ? 'Allow "Install unknown apps" for Longhall, come back and tap Install again.' : r ? 'Confirm the installation in the Android dialog.' : '');
    } catch (e: any) { setInstalling(''); onError(`Update failed: ${e.message}`); }
  };
  const [usage, setUsage] = useState(false);
  const closeUsage = useCallback(() => setUsage(false), []);
  const enabled = link ? link.enabled : legacy.enabled;
  const version = isNative ? nativeState?.version || update?.current.version || null : null;
  const hub = isNative ? nativeState?.hubUrl : location.origin;
  const readOnly = !device.scopes.includes('message');
  if (usage) return <UsageScreen api={api} onBack={closeUsage} />;
  return <div className="m-page m-settings">
    <h1 className="m-title">Settings</h1>

    {/* 0.26.12 (owner, 6.12): what every model has used of its plan limits - its own screen */}
    <button type="button" className="m-set m-nav-row" data-testid="open-usage" onClick={() => setUsage(true)}>
      <Gauge size={18} aria-hidden="true" /><span><span className="m-set-label">Usage</span><span className="m-set-hint">Plan limits of every model and account</span></span><ChevronRight size={18} aria-hidden="true" />
    </button>
    <section className="m-set" aria-label="This device">
      <h2><Smartphone size={16} aria-hidden="true" />This device</h2>
      <Row label="Name" value={device.name} />
      <Row label="Access" value={readOnly ? 'Read-only' : device.scopes.includes('respond') ? 'Messages and answers' : 'Messages'} />
      <Row label="Access expires" value={new Date(device.expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} />
      <div className="m-set-actions">
        <button type="button" className="m-btn m-btn-danger-outline" onClick={() => ask({ title: 'Disconnect this device?', detail: 'The hub revokes this device at once. You will need a new pairing code to reconnect.', confirmLabel: 'Disconnect', danger: true, run: onDisconnect })}>Disconnect</button>
        {isNative && <button type="button" className="m-btn m-btn-ghost" onClick={() => ask({ title: 'Forget the hub on this phone?', detail: 'Removes the stored credential from this phone only. Revoke the device in the panel (Phone) as well.', confirmLabel: 'Forget', danger: true, run: async () => { await NativeDevice.forget(); location.reload(); } })}>Forget on this phone</button>}
      </div>
    </section>

    <section className="m-set" aria-label="Hub">
      <h2><Server size={16} aria-hidden="true" />Hub</h2>
      <Row label="Address" value={hub ? hub.replace(/^https?:\/\//, '') : 'Paired private hub'} />
      <Row label="Connection" value={connected ? 'Connected' : 'Offline'} />
    </section>

    <section className="m-set" aria-label="Live alerts">
      <h2><Bell size={16} aria-hidden="true" />Live alerts</h2>
      {isNative ? <>
        <label className="m-switch-row">
          <span><span className="m-set-label">Alert me when a session needs me</span><span className="m-set-hint">{link ? link.enabled ? link.connected ? 'Connected to the hub' : `Reconnecting${link.lastError ? `: ${link.lastError}` : '…'}` : 'Off' : enabled ? 'On' : 'Off'}</span></span>
          <input type="checkbox" role="switch" className="m-switch" checked={enabled} disabled={busy} onChange={e => configure(e.target.checked)} />
        </label>
        {link && <div className="m-set-row m-set-col"><span className="m-set-label">Alert after waiting</span>
          <div className="m-segment" role="radiogroup" aria-label="Alert delay">{DELAYS.map(d => <button type="button" key={d} role="radio" aria-checked={link.delaySec === d} className={link.delaySec === d ? 'on' : ''} disabled={busy || !link.enabled} onClick={() => configure(true, d)}>{delayLabel(d)}</button>)}</div>
          <span className="m-set-hint">Items answered sooner (for example in the panel) never ring the phone.</span>
        </div>}
        {link && link.deskQuietSec !== undefined && <div className="m-set-row m-set-col" data-testid="desk-quiet"><span className="m-set-label">Quiet while at the computer</span>
          <div className="m-segment" role="radiogroup" aria-label="Quiet while at the computer">{DESK_QUIET.map(d => <button type="button" key={d} role="radio" aria-checked={link.deskQuietSec === d} className={link.deskQuietSec === d ? 'on' : ''} disabled={busy || !link.enabled} onClick={async () => {
            try { const r = await optional(() => NativeDevice.configureLink({ enabled: link.enabled, deskQuietSec: d })); if (r) setLink(r); } catch (err: any) { onError(err.message); }
          }}>{d === 0 ? 'Off' : delayLabel(d)}</button>)}</div>
          <span className="m-set-hint">{link.deskQuietSec ? `No ringing while the web panel was used in the last ${delayLabel(link.deskQuietSec)}. A decision still waiting when you leave rings then.` : 'The phone rings even while you use the web panel.'}</span>
        </div>}
        {link && link.doneNotices !== undefined && <label className="m-set-row"><span><span className="m-set-label">Finished turns</span><span className="m-set-hint">Also alert when a session finishes its turn. Off: only decisions alert, with answer buttons.</span></span>
          <input type="checkbox" role="switch" className="m-switch" checked={!!link.doneNotices} disabled={busy} onChange={async e => {
            const on = e.target.checked;
            try { const r = await optional(() => NativeDevice.configureLink({ enabled: link.enabled, doneNotices: on })); if (r) setLink(r); } catch (err: any) { onError(err.message); }
          }} /></label>}
        {link && <div className="m-set-row"><span className="m-set-label"><BatteryCharging size={15} aria-hidden="true" /> Battery</span>{link.batteryExempt ? <span className="m-set-value">Unrestricted</span> : <button type="button" className="m-btn m-btn-sm" onClick={battery}>Allow background</button>}</div>}
        <p className="m-set-hint">Notification text stays hidden on the lock screen.</p>
      </> : <>
        <p className="m-set-hint">Live alerts need the Android app. {sinks.includes('ntfy') ? 'This hub also sends alerts through ntfy.' : ''}</p>
        {apkUrl && <a className="m-btn m-btn-ghost" href={apkUrl}><Download size={16} aria-hidden="true" />Download the Android app</a>}
      </>}
    </section>

    <section className="m-set" aria-label="App">
      <h2><Info size={16} aria-hidden="true" />App</h2>
      <Row label="Version" value={version || (isNative ? 'Unknown' : 'Web app')} />
      {isNative && nativeState?.lockMode && <>
        <div className="m-set-row m-set-col"><span className="m-set-label" id="m-lock-label">App lock</span>
        <div className="m-segment" role="radiogroup" aria-labelledby="m-lock-label">{LOCK_MODES.map(([m, label]) => <button type="button" key={m} role="radio" aria-checked={lockMode === m} className={lockMode === m ? 'on' : ''} onClick={() => setLock(m)}>{label}</button>)}</div>
        <span className="m-set-hint">{lockMode === 'never' ? 'Longhall opens without unlocking; your phone screen lock protects it. Every answer is still confirmed.' : lockMode === 'grace' ? 'Unlock again after 5 minutes away from Longhall.' : 'Unlock every time you come back to Longhall.'}</span></div>
        <label className="m-set-row"><span><span className="m-set-label">Block screenshots</span><span className="m-set-hint">Hide Longhall from screenshots and the recent apps view.</span></span>
          <input type="checkbox" role="switch" className="m-switch" checked={secure} onChange={e => setSecure(e.target.checked)} /></label>
      </>}
      {isNative && <div ref={updateRef} className="m-update-zone" data-testid="update-zone">
        {update?.available ? <div className="m-update" data-testid="update-available"><span>Update available: <b>{update.available.version}</b></span><button type="button" className="m-btn m-btn-primary m-btn-sm" onClick={doInstall}>Install</button></div>
          : <button type="button" className="m-btn m-btn-ghost m-btn-sm" disabled={checking} onClick={() => check(true)}>{checking ? 'Checking…' : 'Check for updates'}</button>}
        {installing && <p className="m-set-hint" role="status">{installing}</p>}
      </div>}
      {!isNative && install && <button type="button" className="m-btn m-btn-ghost" onClick={async () => { await install.prompt(); onInstalled(); }}>Add Longhall to the home screen</button>}
      {!isNative && !window.isSecureContext && <p className="m-set-hint">Installation requires HTTPS. Open your private HTTPS hub address to install this app.</p>}
    </section>
  </div>;
}
