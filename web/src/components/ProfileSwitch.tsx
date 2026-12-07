// The active account profile under the sidebar's head (0.24.0): who new sessions start as, switched in two clicks at the
// start and the end of a shift. Shown only when a machine has more than its own logins.
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Settings, UserRound } from 'lucide-react';
import { toast } from '../store';
import { setActive, useProfiles } from '../profiles';

export function ProfileSwitch() {
  const pr = useProfiles();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', key); };
  }, [open]);
  const machines = Object.entries(pr.byMachine).filter(([, list]) => list.length > 1);
  if (!machines.length) return null;
  const nameOf = (m: string) => { const id = pr.active[m] || 'default'; return pr.byMachine[m].find(p => p.id === id)?.name || id; };
  const label = machines.length === 1 ? nameOf(machines[0][0]) : machines.map(([m]) => `${m}: ${nameOf(m)}`).join(' · ');
  const pick = async (m: string, id: string, name: string) => {
    setOpen(false);
    try { await setActive(m, id); toast(`New sessions on ${m} start as ${name}`, 'ok', 3500); } catch (e: any) { toast(`Not switched: ${e.message}`, 'error', 6000); }
  };
  return (
    <div className="pf-switch" ref={ref}>
      <button type="button" className="pf-switch-btn" onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="profile-switch" title="Whose accounts new sessions use - click to switch">
        <UserRound size={14} /><span className="pf-switch-k">Account</span><span className="pf-switch-v">{label}</span><ChevronDown size={12} />
      </button>
      {open && <div className="ctx-menu pf-menu" role="menu">
        {machines.map(([m, list]) => <div key={m} className="pf-menu-group">
          {machines.length > 1 && <div className="pf-menu-m">{m}</div>}
          {list.map(p => <button key={p.id} role="menuitemradio" aria-checked={(pr.active[m] || 'default') === p.id} onClick={() => pick(m, p.id, p.name)} data-testid={`profile-pick-${p.id}`}>
            <span style={{ width: 14, display: 'inline-flex' }}>{(pr.active[m] || 'default') === p.id ? <Check size={13} /> : null}</span>{p.name}
          </button>)}
        </div>)}
        <a className="pf-menu-link" href="#/settings/accounts" onClick={() => setOpen(false)}><Settings size={13} /> Accounts and sign-ins</a>
      </div>}
    </div>
  );
}
