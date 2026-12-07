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
    if (inFlight.current || !current.loaded || !current.canChoose || current.error) return false;
    const previous = current.selection;
    inFlight.current = true; setBusy(true);
    try {
      const choice = await confirmDialog({ title: 'Choose active Jarl', confirmLabel: 'Make active Jarl', body: <>
        <p><b>{name}</b> on <b>{machine}</b> will be the main coordinator and appear above pinned sessions on every device.</p>
        <p>{previous ? `This replaces ${previous.name} on ${previous.machine} as coordinator. ` : ''}New messages to the jarl alias on this machine and team coordinator reports will go here. Already queued messages keep their original recipient.</p>
        <p>Other sessions keep their roles and conversations. Nothing is restarted or closed. Token permissions and decision approvals are not transferred.</p>
      </> });
      if (!choice.ok) return false;
      await chooseCoordinator(machine, sessionId, previous?.revision ?? 0);
      toast(`${name} is now the active Jarl`, 'ok');
      return true;
    } catch (e: any) { toast(`Could not confirm active Jarl: ${e.message}. Check the current selection before trying again.`, 'error'); return false; }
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
/**
 * 0.26.14 (owner, 6.12): Change… opens the list of Jarl sessions; a click on one asks for the confirmation and the
 * picker closes by itself afterwards (chosen or cancelled) - no separate Make active step and no Cancel to press.
 */
export function CoordinatorPicker() {
  const c = useChooseJarl();
  const tree = useStore(s => s.tree);
  const { candidates } = coordinatorView(tree, c.selection);
  const [expanded, setExpanded] = useState(false);
  const pick = async (machine: string, sessionId: string, name: string) => { await c.choose(machine, sessionId, name); setExpanded(false); };
  return <div className="coordinator-picker" onKeyDown={e => { if (e.key === 'Escape') setExpanded(false); }}>
    <button className="btn ghost sm" data-testid="choose-jarl" aria-expanded={expanded} onClick={() => setExpanded(v => !v)} disabled={!c.loaded || !c.canChoose || !!c.error}>{expanded ? 'Close' : c.selection ? 'Change…' : 'Choose…'}</button>
    {expanded && <div className="coordinator-options" role="listbox" aria-label="Main coordinator">
      {candidates.map(({ m, s }) => {
        const current = c.selection?.machine === m.name && c.selection.sessionId === s.sessionId;
        return <button key={`${m.name}/${s.sessionId}`} type="button" role="option" aria-selected={current} className={`coordinator-option${current ? ' current' : ''}`} data-testid="jarl-option" data-session={s.sessionId}
          disabled={current || c.busy} onClick={() => void pick(m.name, s.sessionId, s.name || s.sessionId)}>
          <span className="co-name">{s.name || s.sessionId}</span><span className="co-machine">{m.name}</span>{current && <span className="co-current">active</span>}
        </button>;
      })}
      {!candidates.length && <p className="hint">First assign the Jarl role in the settings of a managed Claude or Codex session.</p>}
    </div>}
    {c.error && <p className="hint err">Coordinator unavailable: {c.error}</p>}
  </div>;
}
