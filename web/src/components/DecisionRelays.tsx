import { useEffect, useState } from 'react';
import { api, sessPath } from '../api';
import { onEvent } from '../store';
import { relayPath, relayStatus } from '../relays';
import type { DecisionRelay } from '../relays';

/** Hub records only: never infer a trusted decision from transcript text or a matching header. */
export function DecisionRelays({ machine, sessionId, bare }: { machine?: string; sessionId?: string; bare?: boolean }) {
  const [rows, setRows] = useState<DecisionRelay[]>([]);
  const [error, setError] = useState('');
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const path = machine && sessionId ? sessPath(machine, sessionId, '/relays') : '/api/relays';
  useEffect(() => {
    let active = true;
    setRows([]); setError(''); setNotice('');
    const load = () => api(path).then(r => { if (active) { setRows(r.relays); setError(''); } }).catch(e => { if (active) setError(e.message); });
    void load();
    const off = onEvent(ev => { if (ev.type === 'relay') void load(); });
    const timer = setInterval(load, 15000);
    return () => { active = false; off(); clearInterval(timer); };
  }, [path]);
  const revoke = async (r: DecisionRelay) => {
    setBusy(r.id); setError(''); setNotice('');
    try {
      const result = await api(`${relayPath(r.id)}/revoke`, { body: { reason: reason[r.id] } });
      setRows(old => old.map(x => x.id === r.id ? result.relay : x));
      setNotice(result.notified ? 'Decision revoked; the target was notified. Completed actions are not undone.' : 'Decision revoked. The target could not be notified; completed actions are not undone.');
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };
  // 0.16.15: in a session the list lives in a collapsed section of the session panel (bare), not above the conversation
  const content = <>
    {error && <p role="alert" className="err">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!rows.length && <p className="muted">No recorded decisions.</p>}
    {rows.map(r => <article key={r.id} style={{ padding: '12px', borderTop: '1px solid var(--border)', overflowWrap: 'anywhere' }}>
      <strong>{relayStatus(r)}</strong> · <code>{r.id}</code>
      <p>From {r.source.machine}/{r.source.sessionId} ({r.actor}) to <a href={`#/s/${encodeURIComponent(r.machine)}/${encodeURIComponent(r.sessionId)}`}>{r.machine}/{r.sessionId}</a></p>
      <p>User decision: <time>{r.decidedAt}</time> · Hub recorded: <time>{r.recordedAt}</time></p>
      <p><strong>Scope:</strong> {r.subject}</p>
      <blockquote style={{ whiteSpace: 'pre-wrap' }}>{r.quote}</blockquote>
      {r.error && <p className="err">{r.error}</p>}
      {r.revokedAt ? <p>Revoked {r.revokedAt} by {r.revokedBy}: {r.reason}</p> : <div className="row">
        <input className="input sm" aria-label={`Reason to revoke ${r.id}`} placeholder="Reason for revocation" maxLength={2000} value={reason[r.id] || ''} onChange={e => setReason(old => ({ ...old, [r.id]: e.target.value }))} />
        <button className="btn" disabled={!!busy || !reason[r.id]?.trim()} onClick={() => revoke(r)}>Revoke decision</button>
      </div>}
    </article>)}
  </>;
  if (bare) return <div data-testid="decision-relays">{content}</div>;
  return <details className="box" data-testid="decision-relays">
    <summary>User decision relays ({rows.length})</summary>
    {content}
  </details>;
}
