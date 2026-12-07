import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api';
import { SetSection } from './SetSection';
import { DecisionRelays } from './DecisionRelays';
import { fmtTime } from '../util';

const LABEL: Record<string, string> = {
  'sessions.send': 'message', 'sessions.interrupt': 'interrupt', 'sessions.set': 'settings change', 'sessions.restart': 'restart', 'sessions.kill': 'end session',
  'sessions.create': 'new session', 'permissions.respond': 'permission decision', 'mcp.add': 'MCP: add', 'mcp.remove': 'MCP: remove', login: 'login',
  'orders.create': 'order: new', 'orders.start': 'order: start', 'orders.restart': 'order: restart', 'orders.update': 'order: update', 'orders.move': 'order: move',
  'orders.close': 'order: close', 'orders.cancel': 'order: cancel', 'worktree.remove': 'worktree: remove', api: 'API (service token)', 'service-token.create': 'service token',
};

/** 0.16.27: the audit log lives in Settings (tab Audit); #/audit opens that tab. */
export function AuditLog() {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const load = () => { setLoading(true); api('/api/audit?limit=200').then((r: any) => setRows(r.rows)).finally(() => setLoading(false)); };
  useEffect(load, []);
  const desc = (r: any) => { try { const p = JSON.parse(r.params || '{}'); return r.method === 'api' ? `${p.verb} ${p.path} (${p.status})` : p.orderId && !p.recipe ? `#${p.orderId}${p.title ? ` ${p.title}` : ''}${p.to ? ` -> ${p.to}` : ''}` : p.text ? `"${String(p.text).slice(0, 80)}"` : p.decision ? `${p.decision}${p.message ? `: ${p.message}` : ''}` : p.recipe ? `${p.recipe.name} (${p.recipe.model}, ${p.recipe.effort})` : p.changes ? JSON.stringify(p.changes) : Object.entries(p).filter(([k]) => !['sessionId', 'confirm', 'id'].includes(k)).map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' '); } catch { return ''; } };
  return (
    <div data-testid="audit-log">
      <SetSection title="Audit log" note={rows.length ? `Last ${rows.length} actions` : undefined}
        aside={<button className="btn" onClick={load}>{loading ? <span className="spinner" /> : <RefreshCw size={14} />} Refresh</button>}
        intro="Every write action performed by Longhall: who, what, when and with what result.">
      <DecisionRelays />
      <div className="box">
        <table className="t audit-t">
          <thead><tr><th>when</th><th>who</th><th>machine</th><th>action</th><th>session</th><th>details</th><th>result</th></tr></thead>
          <tbody>{rows.map(r => <tr key={r.id}><td style={{ whiteSpace: 'nowrap' }}>{fmtTime(r.at)}</td><td className="mono">{r.actor}</td><td>{r.machine || ''}</td><td>{LABEL[r.method] || r.method}</td><td className="mono">{(r.session_id || '').slice(0, 8)}</td><td style={{ maxWidth: 360, overflowWrap: 'anywhere' }}>{desc(r)}</td><td>{r.ok ? <span style={{ color: 'var(--green)' }}>OK</span> : <span className="err" title={r.error}>{(r.error || 'error').slice(0, 80)}</span>}</td></tr>)}
            {!rows.length && <tr><td colSpan={7} className="muted">Empty.</td></tr>}</tbody>
        </table>
      </div>
      </SetSection>
    </div>
  );
}
