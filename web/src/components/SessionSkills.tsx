import { useEffect, useState } from 'react';
import { api, sessPath } from '../api';
import { fmtTime } from '../util';
import type { SessionSkillSnapshot, SkillRead } from '../../../agent/src/sessionSkillTypes.mts';

interface LaunchView { snapshot: SessionSkillSnapshot | null; evidence: SkillRead[]; inspected?: number }

export function SessionSkills({ machine, sessionId }: { machine: string; sessionId: string }) {
  const [view, setView] = useState<LaunchView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await api<LaunchView>(sessPath(machine, sessionId, '?skills=1'), { signal: abort.signal });
        if (!abort.signal.aborted) { setView(result); setError(''); }
      } catch (e: any) { if (!abort.signal.aborted) setError(e.message); }
      finally { pending = false; }
    };
    setView(null); setError(''); void load();
    const timer = setInterval(load, 10000);
    return () => { abort.abort(); clearInterval(timer); };
  }, [machine, sessionId]);
  if (error) return <p role="alert" className="err">{error}</p>;
  if (!view) return <span role="status">Loading session skills…</span>;
  const s = view.snapshot;
  if (!s) return <p className="hint">No skill snapshot was recorded for this session.</p>;
  return <div className="session-skills">
    <p className="hint">{s.phase === 'start' ? 'Start' : 'Resume'} · {fmtTime(s.at)} · {s.skills.length} skills</p>
    {s.skills.map(skill => <details key={skill.scope + '/' + skill.directory + '/' + skill.name}>
      <summary>{skill.id || skill.name} · {skill.delivery}{skill.skipped.length ? ' · see notes' : ''}</summary>
      <p>{skill.scope} · {skill.invocation ? 'Skill(' + skill.invocation + ')' : 'SKILL.md'}{!skill.id && ' · no library ID'}</p>
      <code>{skill.directory}/SKILL.md</code>
      <p>SHA-256 <code>{skill.hash || 'unverified'}</code></p>
      {skill.files.filter(f => f !== 'SKILL.md').map(f => <div key={f}><code>{f}</code></div>)}
      {skill.skipped.map((note, i) => <p key={i}>{note}</p>)}
      {view.evidence.filter(e => e.directory === skill.directory).map(e => <div key={e.callId + e.line}>Trace line {e.line} · <code>{e.file}</code></div>)}
    </details>)}
    {s.notes.map(n => <p key={n}>{n}</p>)}
    <p className="hint">Read and invocation evidence comes from matching tool results in the latest {view.inspected || 0} transcript entries.</p>
  </div>;
}
