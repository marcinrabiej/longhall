// 0.26.11 (owner decision 5.12.2026): the session menu on the phone - "..." next to the state chip opens a sheet.
// 0.26.12 (owner, 6.12): everything the panel's session panel shows - Usage (its tiles and the account's plan limits)
// and the whole Info section - and its actions: Restart (same conversation, no changes), Clear (/clear) and Close.
// Each action is confirmed in the confirmation sheet; the hub allows them only to devices that may respond.
import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Eraser, Trash2, X, Play } from 'lucide-react';
import type { SessionNode } from '../types';
import { sessPath } from '../api';
import { providerOf, sessionRows, usageTiles, type MenuActions } from './menuModel';
import { SessionLimits } from './Limits';
export { menuActions } from './menuModel';

type Api = <T = any>(path: string, opts?: any) => Promise<T>;

function useUsage(api: Api, machine: string, s: SessionNode) {
  const [u, setU] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true;
    api(sessPath(machine, s.sessionId, '/usage')).then(r => { if (alive) { setU(r); setErr(''); } }, e => { if (alive) setErr(e?.message || String(e)); });
    return () => { alive = false; };
  }, [machine, s.sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  return { u, err };
}

export function SessionMenu({ s, machine, role, api, actions, onClose, onRestart, onClear, onKill, onResume }: {
  s: SessionNode; machine: string; role: string; api: Api; actions: MenuActions; onClose: () => void; onRestart: () => void; onClear: () => void; onKill: () => void; onResume?: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const { u, err } = useUsage(api, machine, s);
  const tiles = usageTiles(s, u);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    // Android Back closes the sheet first (MobileApp asks this before leaving the session)
    (window as any).__longhallSheet = () => { onClose(); return true; };
    return () => { delete (window as any).__longhallSheet; };
  }, [onClose]);
  const any = actions.restart || actions.clear || actions.close || actions.resume;
  return <div className="m-sheet-backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <section ref={ref} className="m-sheet m-sheet-tall" role="dialog" aria-modal="true" aria-labelledby="m-menu-title" data-testid="session-menu" onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <div className="m-sheet-grip" aria-hidden="true" />
      <div className="m-menu-head"><h2 id="m-menu-title">Session</h2><button type="button" className="m-icon-btn" aria-label="Close menu" onClick={onClose}><X size={20} /></button></div>
      <div className="m-menu-body">
        {any && <div className="m-menu-actions">
          {actions.resume && onResume && <button type="button" className="m-btn" data-testid="menu-resume" onClick={onResume}><Play size={17} />Resume</button>}
          {actions.restart && <button type="button" className="m-btn" data-testid="menu-restart" onClick={onRestart}><RotateCcw size={17} />Restart</button>}
          {actions.clear && <button type="button" className="m-btn" data-testid="menu-clear" disabled={!!actions.clearWhy} onClick={onClear}><Eraser size={17} />Clear</button>}
          {actions.close && <button type="button" className="m-btn m-btn-danger-outline" data-testid="menu-kill" onClick={onKill}><Trash2 size={17} />Close</button>}
        </div>}
        {actions.clearWhy && <p className="m-muted m-menu-note">{actions.clearWhy}</p>}
        <div className="m-menu-sub">Usage</div>
        {err ? <p className="m-muted m-menu-note">{err}</p> : !u ? <p className="m-muted m-menu-note">Reading the usage…</p> : !tiles ? <p className="m-muted m-menu-note">No token counts in this session yet.</p>
          : <div className="m-tiles" data-testid="usage-tiles">{tiles.map(([k, v]) => <div key={k} className="m-tile"><b>{v}</b><span>{k}</span></div>)}</div>}
        <SessionLimits api={api} provider={providerOf(s)} profile={s.profile} />
        <div className="m-menu-sub">Info</div>
        <dl className="m-kv">{sessionRows(s, machine, role).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </div>
    </section>
  </div>;
}
