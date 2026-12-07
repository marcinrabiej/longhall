// Add machine: ssh details and directories -> POST /api/machines -> bootstrap job; steps polled every 1 s and taken
// from "bootstrap" WebSocket events. Missing prerequisites (node, tmux, claude) come with install hints.
import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, Circle } from 'lucide-react';
import { Modal } from './Dialog';
import { api } from '../api';
import { onEvent, toast } from '../store';
import type { BootstrapJob, BootstrapStep } from '../types';
import { cls, fmtTime } from '../util';

const STEP_LABEL: Record<string, string> = {
  bundle: 'Agent bundle on the server', probe: 'Machine check (node, tmux, claude)', upload: 'Agent bundle upload', install: 'Agent install (install.sh)', connect: 'Agent connection',
};
const STEP_ORDER = ['bundle', 'probe', 'upload', 'install', 'connect'];

function StepIcon({ s }: { s: BootstrapStep['status'] }) {
  if (s === 'ok') return <CheckCircle2 size={15} className="ok-ic" />;
  if (s === 'failed') return <XCircle size={15} className="err-ic" />;
  if (s === 'running') return <span className="spinner" />;
  return <Circle size={15} className="faint" />;
}

function JobView({ job }: { job: BootstrapJob }) {
  // steps the server has not reported yet are shown as pending (bundle is reported only on error)
  const known = new Map(job.steps.map(s => [s.step, s]));
  const names = [...STEP_ORDER.filter(n => n !== 'bundle' || known.has('bundle')), ...job.steps.map(s => s.step).filter(n => !STEP_ORDER.includes(n))];
  return (
    <>
      <ol className="am-steps" data-testid="am-steps" data-status={job.status}>
        {names.map(name => ({ name, s: known.get(name) || null })).map(({ s, name }) => (
          <li key={name} data-step={name} data-status={s?.status || (job.status === 'running' ? 'pending' : 'skipped')} className={cls(s?.status === 'failed' && 'failed')}>
            <StepIcon s={s?.status || 'skipped'} />
            <div className="grow">
              <div className="am-step-t">{STEP_LABEL[name] || name}{s?.at && <span className="faint"> · {fmtTime(s.at)}</span>}</div>
              {s?.message && <div className="am-step-m">{s.message}</div>}
            </div>
          </li>
        ))}
      </ol>
      {job.status === 'failed' && <div className="warn"><XCircle size={16} /><div>{job.error || 'Bootstrap failed.'}</div></div>}
      {job.status === 'failed' && job.missing && job.missing.length > 0 && <div className="am-missing" data-testid="am-missing">
        <div>Install on the machine (Longhall does not install system packages) and try again:</div>
        <ul>{job.missing.map(m => <li key={m.what}><b>{m.what}</b>: <code>{m.hint}</code></li>)}</ul>
      </div>}
      {job.status === 'ok' && <div className="info-box am-done" data-testid="am-done">Machine <b>{job.machine}</b> is online and visible in the tree. <b>Next:</b> {location.hash.startsWith('#/projects') ? <>close this window and use <b>Clone missing</b> in its column to bring your projects there.</> : <a href="#/projects" data-testid="am-projects">put your projects on it in Projects →</a>}</div>}
    </>
  );
}

export function AddMachineDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [user, setUser] = useState('');
  const [key, setKey] = useState('');
  const [port, setPort] = useState('');
  const [jump, setJump] = useState('');
  const [dirs, setDirs] = useState('');
  const [prefix, setPrefix] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [job, setJob] = useState<BootstrapJob | null>(null);

  // job state: polling every 1 s + WebSocket events
  const jobId = job?.id;
  const running = job?.status === 'running';
  useEffect(() => {
    if (!jobId || !running) return;
    const off = onEvent(ev => { if (ev.type === 'bootstrap' && ev.job?.id === jobId) setJob(ev.job); });
    const t = setInterval(() => { api<{ job: BootstrapJob }>(`/api/bootstrap/${jobId}`).then(r => setJob(r.job), () => {}); }, 1000);
    return () => { off(); clearInterval(t); };
  }, [jobId, running]);
  useEffect(() => { if (job?.status === 'ok') toast(`Machine ${job.machine} added`, 'ok'); }, [job?.status]); // eslint-disable-line

  const portN = port.trim() ? Number(port.trim()) : null;
  const ok = /^[a-z0-9][a-z0-9-]{1,39}$/.test(name.trim()) && host.trim() && user.trim() && (portN === null || (Number.isInteger(portN) && portN > 0 && portN < 65536)) && !busy;

  const submit = async () => {
    if (!ok) return;
    setBusy(true); setErr(null);
    try {
      const body = {
        name: name.trim(), host: host.trim(), user: user.trim(), keyPath: key.trim() || null, port: portN, jump: jump.trim() || null,
        directories: dirs.split('\n').map(d => d.trim()).filter(Boolean), prefix: prefix.trim() || null,
      };
      const r = await api<{ job: BootstrapJob }>('/api/machines', { body });
      setJob(r.job);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const retry = () => { setJob(null); setErr(null); };

  return (
    <Modal title={job ? `Adding machine ${job.machine}` : 'Add machine'} onClose={onClose} wide footer={job ? <>
      {job.status === 'failed' && <button className="btn" onClick={retry}>Edit details</button>}
      <button className={cls('btn', job.status !== 'running' && 'primary')} onClick={onClose} data-testid="am-close">{job.status === 'running' ? 'Close (keeps running)' : 'Close'}</button>
    </> : <>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={!ok} onClick={submit} data-testid="am-submit">{busy ? <span className="spinner" /> : null} Add and install agent</button>
    </>}>
      {job ? <JobView job={job} /> : <>
        <div className="hint" style={{ marginBottom: 12 }}>The server connects over ssh from the hub (the key path is on the hub), checks node &gt;= 22, tmux and claude, uploads the agent bundle and runs install.sh. It does not install system packages - anything missing is shown with a hint.</div>
        <div className="split" style={{ gap: 12 }}>
          <label className="field"><span>Machine name</span>
            <input className="input" value={name} onChange={e => setName(e.target.value.toLowerCase())} placeholder="e.g. laptop" autoFocus data-testid="am-name" />
            <span className="hint">2-40 characters: lowercase letters, digits, hyphen</span>
          </label>
          <label className="field"><span>ssh host</span>
            <input className="input" value={host} onChange={e => setHost(e.target.value)} placeholder="address or name" data-testid="am-host" />
          </label>
        </div>
        <div className="split am-ssh">
          <label className="field"><span>User</span>
            <input className="input" value={user} onChange={e => setUser(e.target.value)} placeholder="dev" data-testid="am-user" />
          </label>
          <label className="field"><span>ssh key (on the hub)</span>
            <input className="input" value={key} onChange={e => setKey(e.target.value)} placeholder="~/.ssh/id_ed25519" data-testid="am-key" />
          </label>
          <label className="field"><span>Port</span>
            <input className="input" value={port} onChange={e => setPort(e.target.value.replace(/[^0-9]/g, ''))} placeholder="22" inputMode="numeric" data-testid="am-port" />
          </label>
        </div>
        <label className="field"><span>Jump host (optional)</span>
          <input className="input" value={jump} onChange={e => setJump(e.target.value)} placeholder="user@host" data-testid="am-jump" />
        </label>
        <label className="field"><span>Directories (one path per line)</span>
          <textarea className="input" rows={4} value={dirs} onChange={e => setDirs(e.target.value)} placeholder={'~/dev/acme-app\n/home/dev/webshop'} data-testid="am-dirs" />
        </label>
        <label className="field"><span>Isolated install (prefix)</span>
          <input className="input" value={prefix} onChange={e => setPrefix(e.target.value)} placeholder="~/.longhall-test" data-testid="am-prefix" />
          <span className="hint">for testing only: separate install directory, leaves the default install alone</span>
        </label>
        {err && <div className="warn"><div>{err}</div></div>}
      </>}
    </Modal>
  );
}
