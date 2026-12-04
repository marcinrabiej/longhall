// Settings > Accounts (0.24.0): account profiles of each machine - who is signed in to Claude, Codex and Antigravity,
// which profile new sessions use, adding, renaming and removing profiles, and opening a sign-in.
import { useEffect, useState } from 'react';
import { Check, CircleAlert, CircleHelp, LogIn, Plus, RefreshCw, Trash2, Pencil, UserRound } from 'lucide-react';
import { api } from '../api';
import { toast, useStore } from '../store';
import { cls } from '../util';
import { confirmDialog } from './Dialog';
import { SetSection } from './SetSection';
import { loadProfiles, setActive, useProfiles, type Profile, type ProfileLogin } from '../profiles';

const TOOL_LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

function LoginCell({ machine, p, l, onOpened }: { machine: string; p: Profile; l: ProfileLogin; onOpened: () => void }) {
  const [busy, setBusy] = useState(false);
  const login = async () => {
    setBusy(true);
    try {
      const r = await api<{ opened: boolean; command: string }>(`/api/machines/${encodeURIComponent(machine)}/profiles/${encodeURIComponent(p.id)}/login`, { body: { tool: l.tool } });
      if (r.opened) toast(`A Terminal window with the ${TOOL_LABEL[l.tool]} sign-in opened on ${machine}. Sign in there, then press “Check again”.`, 'ok', 9000);
      else await confirmDialog({ title: `Sign in to ${TOOL_LABEL[l.tool]}`, body: <>Run this in a terminal on {machine}:<pre className="run-cmd">{r.command}</pre></>, confirmLabel: 'Done', cancelLabel: 'Close' });
      onOpened();
    } catch (e: any) { toast(`Not opened: ${e.message}`, 'error', 7000); } finally { setBusy(false); }
  };
  const state = !l.installed ? 'none' : l.signedIn === true ? 'ok' : l.signedIn === false ? 'out' : 'unknown';
  return (
    <div className={cls('pf-login', `pf-${state}`)} data-testid={`pf-login-${p.id}-${l.tool}`} title={l.detail || ''}>
      <span className="pf-tool">{TOOL_LABEL[l.tool]}</span>
      <span className="pf-who">
        {state === 'ok' ? <><Check size={13} /> {l.account || 'signed in'}{l.plan ? <span className="faint"> · {l.plan}</span> : null}</>
          : state === 'out' ? <><CircleAlert size={13} /> not signed in</>
          : state === 'none' ? <span className="faint">not installed</span>
          : <><CircleHelp size={13} /> unknown</>}
      </span>
      {l.installed && state !== 'ok' && <button className="btn sm" onClick={login} disabled={busy} data-testid={`pf-signin-${p.id}-${l.tool}`}><LogIn size={13} /> {busy ? 'Opening…' : 'Sign in'}</button>}
      {l.installed && state === 'ok' && !p.isDefault && <button className="btn ghost sm" onClick={login} disabled={busy} title="Sign in again (another account)"><LogIn size={13} /></button>}
    </div>
  );
}

function MachineProfiles({ machine }: { machine: string }) {
  const pr = useProfiles();
  const list = pr.byMachine[machine] || [];
  const active = pr.active[machine] || 'default';
  const [checking, setChecking] = useState(false);
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const check = async () => { setChecking(true); try { await loadProfiles(true, [machine]); } finally { setChecking(false); } };
  useEffect(() => { void check(); }, [machine]);
  const add = async () => {
    if (!name.trim()) return;
    setAdding(true);
    try {
      await api(`/api/machines/${encodeURIComponent(machine)}/profiles`, { body: { name: name.trim() } });
      setName(''); toast('Profile added - sign it in to each tool below', 'ok', 5000); await check();
    } catch (e: any) { toast(`Not added: ${e.message}`, 'error', 7000); } finally { setAdding(false); }
  };
  const rename = async (p: Profile) => {
    const r = await confirmDialog({ title: `Rename “${p.name}”`, body: 'The name shows in the panel only; the logins stay.', confirmLabel: 'Rename', input: { placeholder: 'Name', initial: p.name } });
    const v = r.value?.trim();
    if (!r.ok || !v || v === p.name) return;
    try { await api(`/api/machines/${encodeURIComponent(machine)}/profiles/${encodeURIComponent(p.id)}/rename`, { body: { name: v } }); await loadProfiles(false, [machine]); } catch (e: any) { toast(`Not renamed: ${e.message}`, 'error', 7000); }
  };
  const remove = async (p: Profile) => {
    const r = await confirmDialog({ title: `Remove the profile “${p.name}”?`, danger: true, confirmLabel: 'Remove',
      body: <>Its Claude, Codex and Antigravity logins on {machine} are deleted (the accounts themselves stay). Skills, settings, projects and conversation history are shared and stay. Sessions running on it must be ended first.</> });
    if (!r.ok) return;
    try { await api(`/api/machines/${encodeURIComponent(machine)}/profiles/${encodeURIComponent(p.id)}/remove`, { body: { confirm: true } }); toast('Profile removed', 'ok', 3000); await loadProfiles(false, [machine]); }
    catch (e: any) { toast(`Not removed: ${e.message}`, 'error', 8000); }
  };
  const activate = async (p: Profile) => {
    try { await setActive(machine, p.id); toast(`New sessions on ${machine} start as ${p.name}`, 'ok', 4000); } catch (e: any) { toast(`Not switched: ${e.message}`, 'error', 7000); }
  };
  return (
    <div className="pf-machine" data-testid={`pf-machine-${machine}`}>
      <div className="pf-mhead"><b>{machine}</b><button className="btn ghost sm" onClick={check} disabled={checking} title="Check the sign-ins again"><RefreshCw size={13} className={checking ? 'spin' : undefined} /> Check again</button></div>
      <div className="pf-list" role="radiogroup" aria-label={`Active profile on ${machine}`}>
        {list.map(p => (
          <div key={p.id} className={cls('pf-card', active === p.id && 'cur')} data-testid={`pf-card-${p.id}`}>
            <label className="pf-top">
              <input type="radio" name={`pf-active-${machine}`} checked={active === p.id} onChange={() => activate(p)} data-testid={`pf-activate-${p.id}`} />
              <UserRound size={15} />
              <span className="pf-name">{p.name}{p.isDefault && <span className="set-default">this machine's own logins</span>}{active === p.id && <span className="pf-active">active</span>}</span>
              <span className="pf-actions">
                <button type="button" className="btn ghost icon sm" onClick={e => { e.preventDefault(); void rename(p); }} title="Rename" aria-label="Rename"><Pencil size={13} /></button>
                {!p.isDefault && <button type="button" className="btn ghost icon sm" onClick={e => { e.preventDefault(); void remove(p); }} title="Remove" aria-label="Remove" data-testid={`pf-remove-${p.id}`}><Trash2 size={13} /></button>}
              </span>
            </label>
            <div className="pf-logins">
              {(p.logins || []).map(l => <LoginCell key={l.tool} machine={machine} p={p} l={l} onOpened={() => { /* the person signs in; "Check again" reads it */ }} />)}
              {!p.logins && <span className="faint"><span className="spinner" /> checking the sign-ins…</span>}
            </div>
            {!!p.drift?.length && <div className="pf-drift faint">Not shared with the main profile: {p.drift.join(', ')}</div>}
          </div>
        ))}
      </div>
      <div className="pf-add">
        <input className="input" placeholder="New profile, e.g. the person's name" value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void add(); }} maxLength={40} data-testid="pf-new-name" />
        <button className="btn" onClick={add} disabled={adding || !name.trim()} data-testid="pf-add"><Plus size={14} /> Add profile</button>
      </div>
    </div>
  );
}

export function ProfilesSettings() {
  const tree = useStore(s => s.tree);
  const machines = tree.filter((m: any) => m.status === 'online' && m.info?.features?.includes('profiles')).map(m => m.name);
  return (
    <SetSection title="Accounts" testId="profiles-settings"
      intro={<>Several people on one computer, each with their own Claude, Codex and Antigravity accounts. A new session starts on the <b>active</b> profile (the field “Account” in New session can change it); a running session stays on the account it started on, also after a restart. Skills, rules, settings, MCP servers, projects and conversation history are shared. Routines and the coordinator use the machine's own logins unless a routine names a profile.</>}>
      {!machines.length && <p className="faint" data-testid="pf-none">No online machine with account profiles (agent 0.24.0 or newer).</p>}
      {machines.map(m => <MachineProfiles key={m} machine={m} />)}
    </SetSection>
  );
}
