// Session inbox (0.16.3): messages waiting for a session to finish a turn or close a dialog. The hub keeps them and
// delivers them automatically once the dialog is closed, in order and once; the user can cancel a waiting one.
import { useEffect, useState } from 'react';
import { Inbox, X } from 'lucide-react';
import { api, sessPath } from '../api';
import { onEvent, toast } from '../store';
import { fmtTime } from '../util';

interface InboxMessage { id: number; text: string; images?: string[]; force: boolean; actor: string; reason: string | null; status: 'queued' | 'delivering' | 'delivered' | 'failed' | 'uncertain' | 'cancelled'; error: string | null; createdAt: string; updatedAt: string; deliveredAt: string | null; kind?: string | null; batch?: string | null }

const RECENT_MS = 10 * 60e3;
const LABEL: Record<string, string> = { queued: 'waiting', delivering: 'delivering…', delivered: 'delivered', failed: 'not delivered', uncertain: 'outcome unknown', cancelled: 'cancelled' };

/** Who sent it: "service:dispatcher" -> dispatcher; the inbox suffix is internal. */
const sender = (actor: string) => actor.replace(/^service:/, '').replace(/^web:/, '').replace(/ \(inbox #\d+\)$/, '');

export function SessionInbox({ machine, sessionId }: { machine: string; sessionId: string }) {
  const [rows, setRows] = useState<InboxMessage[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    let alive = true;
    setRows([]);
    const load = () => api<{ messages: InboxMessage[] }>(sessPath(machine, sessionId, '/inbox')).then(r => { if (alive) setRows(r.messages || []); }, () => {});
    void load();
    const off = onEvent((ev: any) => { if (ev.type === 'inbox' && ev.machine === machine && ev.sessionId === sessionId) void load(); });
    const t = setInterval(() => { tick(x => x + 1); void load(); }, 30e3);
    return () => { alive = false; off(); clearInterval(t); };
  }, [machine, sessionId]);
  const now = Date.now();
  // 0.16.11: delivered and cancelled messages leave the bar (they are in the conversation, folded); waiting ones stay,
  // and ones that failed or whose outcome is unknown stay for a while so they can be checked
  const shown = rows.filter(r => r.status === 'queued' || r.status === 'delivering' || ((r.status === 'failed' || r.status === 'uncertain') && now - Date.parse(r.updatedAt) < RECENT_MS));
  if (!shown.length) return null;
  const waiting = shown.filter(r => r.status === 'queued' || r.status === 'delivering').length;
  const cancel = async (id: number) => {
    try { await api(`/api/inbox/${id}/cancel`, { body: {} }); toast('Queued message cancelled', 'ok', 2500); }
    catch (e: any) { toast(`Not cancelled: ${e.message}`, 'error'); }
  };
  return (
    <div className="session-inbox" data-testid="session-inbox" data-waiting={waiting}>
      <div className="si-head"><Inbox size={14} /><b>{waiting ? `${waiting} message${waiting === 1 ? '' : 's'} waiting for this session` : 'Messages queued for this session'}</b><span className="faint">{waiting ? 'delivered automatically when the session is ready (in order, once)' : 'last 10 minutes'}</span></div>
      {shown.map(r => (
        <div key={r.id} className={`si-row si-${r.status}`} data-testid="inbox-row" data-status={r.status}>
          <span className="si-status" title={r.reason || undefined}>{LABEL[r.status] || r.status}</span>
          <span className="si-from">{sender(r.actor)} · {fmtTime(r.createdAt)}{r.kind ? ` · ${r.kind}` : ''}{r.force ? ' · force' : ''}</span>
          <button type="button" className="si-text" onClick={() => setOpen(open === r.id ? null : r.id)} title="Show the whole message">{open === r.id ? <pre>{r.text}</pre> : r.text.replace(/\s+/g, ' ').slice(0, 160)}</button>
          {!!r.images?.length && <span className="faint">{r.images.length} image{r.images.length === 1 ? '' : 's'}</span>}
          {r.error && r.status !== 'queued' && <span className="si-err">{r.error}</span>}
          {r.status === 'queued' && <button className="btn ghost icon sm" onClick={() => cancel(r.id)} title="Cancel this message" data-testid="inbox-cancel"><X size={13} /></button>}
        </div>
      ))}
    </div>
  );
}
