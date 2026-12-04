import { useRef, useState } from 'react';
import { useCoordinator, chooseCoordinator, coordinatorView, eligibleJarl } from '../coordinator';
import { useStore, toast } from '../store';
import { confirmDialog } from './Dialog';
import type { SessionNode } from '../types';
function useChooseJarl() {
  const current = useCoordinator();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const choose = async (machine: string, sessionId: string, name: string) => {
    if (inFlight.current || !current.loaded || !current.canChoose || current.error) return;
    const previous = current.selection;
    inFlight.current = true; setBusy(true);
    try {
      const choice = await confirmDialog({ title: 'Choose active Jarl', confirmLabel: 'Make active Jarl', body: <>
        <p><b>{name}</b> on <b>{machine}</b> will be the main coordinator and appear above pinned sessions on every device.</p>
        <p>{previous ? `This replaces ${previous.name} on ${previous.machine} as coordinator. ` : ''}New messages to the jarl alias on this machine and team coordinator reports will go here. Already queued messages keep their original recipient.</p>
        <p>Other sessions keep their roles and conversations. Nothing is restarted or closed. Token permissions and decision approvals are not transferred.</p>
      </> });
      if (!choice.ok) return;
      await chooseCoordinator(machine, sessionId, previous?.revision ?? 0);
      toast(`${name} is now the active Jarl`, 'ok');
    } catch (e: any) { toast(`Could not confirm active Jarl: ${e.message}. Check the current selection before trying again.`, 'error'); }
    finally { inFlight.current = false; setBusy(false); }
  };
  return { ...current, choose, busy };
}
export function MakeActiveJarl({ machine, session }: { machine: string; session: SessionNode }) {
  const c = useChooseJarl();
  const selected = c.selection?.machine === machine && c.selection.sessionId === session.sessionId;
  if (!eligibleJarl(session)) return null;
  return <div className="coordinator-setting" data-testid="coordinator-setting">
    <p className="hint">{selected ? 'This session is the selected active Jarl.' : 'The Jarl role does not replace the selected coordinator. Choose this session to move that function here.'}</p>
    <button className="btn sm" data-testid="make-active-jarl" disabled={selected || c.busy || !c.loaded || !c.canChoose || !!c.error} onClick={() => c.choose(machine, session.sessionId, session.name || session.sessionId)}>{selected ? 'Active Jarl' : c.busy ? 'Saving…' : 'Make active Jarl…'}</button>
    {c.error && <p className="hint err">{c.error}</p>}
  </div>;
}
export function CoordinatorPicker() {
  const c = useChooseJarl();
  const tree = useStore(s => s.tree);
  const { candidates } = coordinatorView(tree, c.selection);
  const [expanded, setExpanded] = useState(false);
  const [value, setValue] = useState('');
  const target = candidates.find(x => `${x.m.name}/${x.s.sessionId}` === value);
  return <div className="coordinator-picker">
    <button className="btn ghost sm" data-testid="choose-jarl" aria-expanded={expanded} onClick={() => setExpanded(v => !v)} disabled={!c.loaded || !c.canChoose || !!c.error}>{expanded ? 'Cancel' : c.selection ? 'Change…' : 'Choose…'}</button>
    {expanded && <div className="coordinator-options">
      <label htmlFor="active-jarl-choice">Main coordinator</label>
      <select id="active-jarl-choice" className="input" value={value} onChange={e => setValue(e.target.value)} disabled={c.busy}>
        <option value="">Choose a session with role Jarl</option>
        {candidates.map(({m,s}) => <option key={`${m.name}/${s.sessionId}`} value={`${m.name}/${s.sessionId}`}>{s.name || s.sessionId} · {m.name}</option>)}
      </select>
      {!candidates.length && <p className="hint">First assign the Jarl role in the settings of a managed Claude or Codex session.</p>}
      <button className="btn sm" data-testid="confirm-jarl-choice" disabled={!target || c.busy || (c.selection?.machine === target.m.name && c.selection.sessionId === target.s.sessionId)} onClick={async () => { if (target) await c.choose(target.m.name, target.s.sessionId, target.s.name || target.s.sessionId); }}>{c.busy ? 'Saving…' : 'Make active Jarl…'}</button>
    </div>}
    {c.error && <p className="hint err">Coordinator unavailable: {c.error}</p>}
  </div>;
}
