// 0.26.0: Settings > Hub - where the hub runs, and moving it to another computer (an always-on server) from the panel.
// The hub runs the installer's check (`longhall hub move <target> --check --json`): an unknown server shows its host
// key fingerprint to compare, a server without key login shows the line to add there, a passing check shows the plan.
// Starting the move stops this hub; the page waits, reconnects by itself and says where the hub runs then.
import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, Check, Server, ShieldCheck, KeyRound, AlertTriangle, Loader2 } from 'lucide-react';
import { api } from '../api';
import { toast } from '../store';
import { SetSection } from './SetSection';
import { CopyBtn } from './WelcomePage';
import { checkView, moveOutcome, rehomeCommand, validMoveTarget, type CheckAnswer, type CheckView, type Placement } from '../hubMove';

function Cmd({ text, testId }: { text: string; testId?: string }) {
  return <div className="wl-cmd" data-testid={testId}><code>{text}</code><CopyBtn text={text} /></div>;
}

function Where({ pl }: { pl: Placement }) {
  return <div className="set-card hub-where" data-testid="hub-where">
    <div className="hub-where-row"><Server size={16} aria-hidden /><div>
      <b>{pl.machine || pl.host}</b> <span className="faint">({pl.host}, {pl.platform === 'darwin' ? 'macOS' : pl.platform === 'linux' ? 'Linux' : pl.platform})</span>
      <div className="faint">Longhall {pl.version}{pl.service ? ` · runs as a ${pl.platform === 'darwin' ? 'launchd' : 'systemd'} service` : ''}</div>
      {pl.importedFrom && <div className="hub-moved" data-testid="hub-moved"><Check size={13} aria-hidden /> Moved here from {pl.importedFrom.name}{pl.importedFrom.at ? ` on ${pl.importedFrom.at.slice(0, 10)}` : ''}.</div>}
    </div></div>
  </div>;
}

function waitHealth(signal: { stop: boolean }, onDown: () => void): Promise<boolean> {
  // the hub goes down (the move stopped it) and comes back (the new hub through the tunnel, or this one after a failure)
  return new Promise(resolve => {
    let down = false; const t0 = Date.now();
    const tick = async () => {
      if (signal.stop) return resolve(false);
      let up = false;
      try { const r = await fetch('/api/health', { cache: 'no-store' }); up = r.ok; } catch {}
      if (!up && !down) { down = true; onDown(); }
      if (up && (down || Date.now() - t0 > 60_000)) return resolve(true);
      if (Date.now() - t0 > 30 * 60_000) return resolve(false);
      setTimeout(tick, 3000);
    };
    setTimeout(tick, 2000);
  });
}

export function HubSettings() {
  const [pl, setPl] = useState<Placement | null>(null);
  const [err, setErr] = useState('');
  const [target, setTarget] = useState('');
  const [port, setPort] = useState('22');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<CheckView | null>(null);
  const [checked, setChecked] = useState<{ target: string; sshPort: number } | null>(null);
  const [manual, setManual] = useState(false);
  const [sure, setSure] = useState(false);
  const [moving, setMoving] = useState<{ phase: 'starting' | 'down' | 'back'; target: string; at: number; others: string[]; before: Placement } | null>(null);
  const [outcome, setOutcome] = useState<'moved' | 'back' | 'unknown' | null>(null);
  const stopWait = useRef({ stop: false });
  const load = () => api<Placement>('/api/hub/placement').then(p => { setPl(p); return p; }, (e: any) => { setErr(e.message); return null; });
  useEffect(() => { void load(); return () => { stopWait.current.stop = true; }; }, []);

  const sshPort = Number(port) || 22;
  const okTarget = validMoveTarget(target);
  const runCheck = async (trustHost?: string) => {
    setBusy(true); setSure(false); setManual(false);
    try {
      const a = await api<CheckAnswer>('/api/hub/move/check', { body: { target: target.trim(), sshPort, ...(trustHost ? { trustHost } : {}) } });
      setView(checkView(a, target.trim()));
      setChecked(a.ok ? { target: target.trim(), sshPort } : null);
    } catch (e: any) { setView({ kind: 'error', text: e.message }); setChecked(null); }
    finally { setBusy(false); }
  };
  const start = async () => {
    if (!checked || !pl || view?.kind !== 'plan') return;
    setBusy(true);
    try {
      await api('/api/hub/move/start', { body: { target: checked.target, sshPort: checked.sshPort, acceptManualWork: manual } });
      const m = { phase: 'starting' as const, target: checked.target, at: Date.now(), others: view.plan.others || [], before: pl };
      setMoving(m); setOutcome(null);
      stopWait.current = { stop: false };
      const back = await waitHealth(stopWait.current, () => setMoving(x => x && { ...x, phase: 'down' }));
      if (!back) return;
      setMoving(x => x && { ...x, phase: 'back' });
      const after = await load();
      setOutcome(moveOutcome(m.before, after));
    } catch (e: any) { toast(`Not started: ${e.message}`, 'error', 8000); }
    finally { setBusy(false); }
  };

  if (err) return <SetSection title="Hub" testId="hub-settings"><p className="set-intro warn-t">{err}</p></SetSection>;
  if (!pl) return <SetSection title="Hub" testId="hub-settings"><p className="set-intro faint">Loading…</p></SetSection>;

  return <>
    <SetSection title="Where the hub runs" testId="hub-settings" intro="The hub keeps your orders, routines, history, sign-ins and paired phones and computers. The panel, your phone and every computer connect to it.">
      <Where pl={pl} />
    </SetSection>

    <SetSection title="Move the hub" testId="hub-move" intro={<>Start on the computer you work on and move the hub later to a server that is always on: everything it keeps moves with it, this computer stays in the panel under its name and keeps the panel at the same address. The move can be undone.</>}>
      {moving ? <div className="set-card hub-moving" data-testid="hub-moving" role="status">
        {!outcome && <p><Loader2 size={15} className="spin" aria-hidden /> {moving.phase === 'starting' ? `Starting the move to ${moving.target}…` : moving.phase === 'down' ? `Moving the hub to ${moving.target}. The panel is unavailable for a few minutes and reconnects by itself.` : 'The hub answers again; checking where it runs…'}</p>}
        {outcome === 'moved' && pl && <>
          <p className="ok-t"><Check size={15} aria-hidden /> Done. The hub runs on {pl.machine || pl.host} now.</p>
          {moving.others.length > 0 && <>
            <p>The other computers ({moving.others.join(', ')}) are offline until you run this once on each of them:</p>
            <Cmd text={rehomeCommand(moving.target, checked?.sshPort)} testId="hub-rehome" />
          </>}
          <p className="faint">To go back: run <code>longhall hub move --undo</code> on {moving.before.machine || moving.before.host}.</p>
        </>}
        {outcome === 'back' && <p className="warn-t" data-testid="hub-move-failed"><AlertTriangle size={15} aria-hidden /> The hub still runs here: the move stopped before anything changed. The log below says why.</p>}
        {outcome === 'unknown' && <p className="warn-t">The hub answers again, but the panel cannot tell where it runs. Reload the page; on the old hub's computer, <code>longhall doctor</code> shows the state of the move.</p>}
        {outcome && outcome !== 'moved' && <button type="button" className="btn sm" onClick={() => { setMoving(null); setOutcome(null); setView(null); }}>Back</button>}
      </div>
      : !pl.movable ? <p className="set-intro" data-testid="hub-not-movable"><AlertTriangle size={14} aria-hidden /> {pl.reason}</p>
      : <div className="set-card hub-form">
        <label className="wl-field"><span>New server, as this hub reaches it over SSH</span>
          <span className="hub-target">
            <input className="input mono" value={target} onChange={e => { setTarget(e.target.value); setView(null); setChecked(null); }} placeholder="user@server" spellCheck={false} autoCapitalize="off" autoCorrect="off" data-testid="hub-target" aria-invalid={!!target && !okTarget} />
            <input className="input mono hub-port" value={port} onChange={e => { setPort(e.target.value.replace(/[^0-9]/g, '')); setView(null); setChecked(null); }} aria-label="SSH port" title="SSH port" inputMode="numeric" />
            <button type="button" className="btn primary" disabled={!okTarget || busy} onClick={() => runCheck()} data-testid="hub-check">{busy ? <Loader2 size={14} className="spin" /> : <ArrowRightLeft size={14} />} Check</button>
          </span>
          {!!target && !okTarget && <span className="wl-note warn-t" role="alert">Use the form user@address, without spaces.</span>}
          <span className="wl-note">Linux or macOS, with no Longhall installed there yet. The check changes nothing.</span>
        </label>

        {view?.kind === 'host-key' && <div className="hub-step" data-testid="hub-host-key">
          <p><ShieldCheck size={15} aria-hidden /> This hub has never connected to <b>{view.host}</b>. Compare the server's key fingerprint with the one in your hosting console, or on the server: <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>. Trust it only if it matches.</p>
          <ul className="hub-fps">{view.fingerprints.map(f => <li key={f}><code>{f}</code> <button type="button" className="btn sm" disabled={busy} onClick={() => runCheck(f)} data-testid="hub-trust">It matches, trust it</button></li>)}</ul>
        </div>}
        {view?.kind === 'key-login' && <div className="hub-step" data-testid="hub-key-login">
          <p><KeyRound size={15} aria-hidden /> The hub needs to log in to {view.host} with its own SSH key. Run this once on {view.host} as {view.user} (it adds the hub's public key to <code>~/.ssh/authorized_keys</code>), then check again:</p>
          <Cmd text={view.command} testId="hub-authorize" />
          <button type="button" className="btn sm" disabled={busy} onClick={() => runCheck()}>Check again</button>
        </div>}
        {view?.kind === 'error' && <p className="warn-t hub-step" role="alert" data-testid="hub-check-error"><AlertTriangle size={14} aria-hidden /> {view.text}</p>}
        {view?.kind === 'plan' && <div className="hub-step hub-plan" data-testid="hub-plan">
          <p className="ok-t"><Check size={15} aria-hidden /> {view.plan.target} is ready{view.plan.targetOs ? ` (${view.plan.targetOs})` : ''}.</p>
          <ul>
            <li>The hub moves with everything it keeps; the new server shows in the panel as <b>{view.plan.targetName || 'its host name'}</b>, with Longhall {view.plan.version}{view.plan.versionSource === 'local' ? ' sent from this hub' : ''}.</li>
            <li>{pl.machine || 'This computer'} stays in the panel under its name; the panel stays at this address.</li>
            <li>{view.plan.others?.length ? <>Other computers ({view.plan.others.join(', ')}) are offline until you run one command on each; the panel shows it at the end.</> : 'No other computers need anything.'}</li>
            <li>The panel is unavailable for a few minutes. To go back afterwards: <code>longhall hub move --undo</code> on {pl.machine || 'this computer'}.</li>
          </ul>
          {view.plan.warnings?.map((w, i) => <p key={i} className="faint">Note: {w}</p>)}
          {view.blockers > 0 && <div className="hub-blockers" data-testid="hub-blockers">
            <p className="warn-t">These need work by hand:</p>
            <ul>{view.plan.blockers!.map((b, i) => <li key={i}>{b.text}</li>)}</ul>
            <label className="hub-accept"><input type="checkbox" checked={manual} onChange={e => setManual(e.target.checked)} data-testid="hub-accept" /> I will handle these after the move</label>
          </div>}
          {!sure ? <button type="button" className="btn primary" disabled={busy || (view.blockers > 0 && !manual)} onClick={() => setSure(true)} data-testid="hub-move-btn"><ArrowRightLeft size={14} /> Move the hub to {view.plan.target}</button>
            : <div className="hub-sure"><span>Stop the hub here and move it now?</span>
              <button type="button" className="btn primary" disabled={busy} onClick={start} data-testid="hub-move-confirm">Move now</button>
              <button type="button" className="btn" onClick={() => setSure(false)}>Cancel</button></div>}
        </div>}
      </div>}
      {pl.log.length > 0 && <details className="hub-log" data-testid="hub-log"><summary>Last move on this computer (log)</summary><pre>{pl.log.join('\n')}</pre></details>}
    </SetSection>
  </>;
}
