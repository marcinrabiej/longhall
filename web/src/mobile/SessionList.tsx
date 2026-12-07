// Sessions tab: one standardized row per session (Claude, Codex, Antigravity). 0.25.3: like the panel - Jarl on top,
// then pinned, then recent (working first), ended folded; filters All / Working / Needs you above the list.
import { Fragment, useState } from 'react';
import type { MachineNode } from '../types';
import { sessionRoleName, type NameStyle } from '../naming';
import { allSessions, sectionsOf, type Row } from './present';
import { Section, StateChip, ToolMark } from './ui';

export function SessionRow({ row, role, onOpen }: { row: Row; role: string; onOpen: () => void }) {
  return <button type="button" className="m-row" data-chip={row.chip} data-tool={row.tool} onClick={onOpen}>
    <ToolMark tool={row.tool} />
    <span className="m-row-main">
      <span className="m-row-line">{row.unseen && <span className="m-unseen" data-testid="row-unseen" title="Finished, not opened yet" aria-label="Finished, not opened yet" />}<span className="m-row-name">{row.name}</span>{row.time && <time className="m-row-time">{row.time}</time>}</span>
      <span className="m-row-line"><span className="m-row-meta">{row.meta.map((m, i) => <Fragment key={i}>{i > 0 && ' · '}<span className="m-meta-part" {...(m === role && role ? { 'data-testid': 'mobile-role' } : {})}>{m}</span></Fragment>)}</span><StateChip chip={row.chip} count={row.waiting} /></span>
    </span>
  </button>;
}

type View = 'all' | 'unread' | 'working' | 'needs';
const FOLD_KEY = 'longhall.mobile.folded';
export function SessionList({ tree, nameStyle, pins = [], jarl = null, onOpen }: { tree: MachineNode[]; nameStyle: NameStyle; pins?: string[]; jarl?: string | null; onOpen: (machine: string, id: string) => void }) {
  const [machine, setMachine] = useState<string | null>(null);
  const [view, setView] = useState<View>('all');
  const [endedOpen, setEndedOpen] = useState(false);
  // 0.26.14 (owner, 6.12): Pinned and Recent fold too; the choice stays on this phone
  const [folded, setFolded] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch { return {}; } });
  const fold = (k: string) => setFolded(f => { const n = { ...f, [k]: !f[k] }; try { localStorage.setItem(FOLD_KEY, JSON.stringify(n)); } catch { /* storage off */ } return n; });
  const machines = tree.map(m => m.name);
  const filter = machine && machines.includes(machine) ? machine : null;
  const sec = sectionsOf(tree, nameStyle, filter, Date.now(), pins, jarl);
  const total = sec.jarl.length + sec.pinned.length + sec.recent.length + sec.ended.length;
  const sessions = allSessions(tree);
  const roleOf = (r: Row) => { const x = sessions.find(s => s.machine === r.machine && s.session.sessionId === r.sessionId); return x ? sessionRoleName(x.session, nameStyle).text : ''; };
  const rows = (list: Row[]) => list.map(r => <SessionRow key={r.key} row={r} role={roleOf(r)} onOpen={() => onOpen(r.machine, r.sessionId)} />);
  return <div className="m-page">
    <h1 className="m-title">Sessions <span className="m-count">{total}</span></h1>
    {machines.length > 1 && <div className="m-filter" role="group" aria-label="Machine">
      <button type="button" className={`m-pill${!filter ? ' on' : ''}`} aria-pressed={!filter} onClick={() => setMachine(null)}>All machines</button>
      {machines.map(m => <button type="button" key={m} className={`m-pill${filter === m ? ' on' : ''}`} aria-pressed={filter === m} onClick={() => setMachine(m)}>{m}</button>)}
    </div>}
    <div className="m-filter m-views" role="group" aria-label="Show">
      {([['all', 'All', 0], ['unread', 'Unread', sec.unread.length], ['working', 'Working', sec.working.length], ['needs', 'Needs you', sec.needs.length]] as [View, string, number][]).map(([v, label, n]) =>
        <button type="button" key={v} className={`m-pill${view === v ? ' on' : ''}${v === 'needs' && n ? ' m-pill-needs' : ''}`} aria-pressed={view === v} onClick={() => setView(v)}>{v === 'unread' && <span className="m-unseen" aria-hidden="true" />}{label}{v !== 'all' && <span className="m-pill-n">{n}</span>}</button>)}
    </div>
    {!total && <p className="m-empty">No sessions on this hub yet.</p>}
    {view === 'all' ? <>
      <Section title={sec.jarl.length ? roleOf(sec.jarl[0]) || 'Coordinator' : 'Coordinator'} count={sec.jarl.length}>{rows(sec.jarl)}</Section>
      <Section title="Pinned" count={sec.pinned.length} collapsed={!!folded.pinned} onToggle={() => fold('pinned')}>{rows(sec.pinned)}</Section>
      <Section title="Recent" count={sec.recent.length} collapsed={!!folded.recent} onToggle={() => fold('recent')}>{rows(sec.recent)}</Section>
      <Section title="Ended" count={sec.ended.length} collapsed={!endedOpen} onToggle={() => setEndedOpen(!endedOpen)}>{rows(sec.ended)}</Section>
    </> : <>
      {view === 'unread' && (sec.unread.length ? <Section title="Unread" count={sec.unread.length}>{rows(sec.unread)}</Section> : <p className="m-empty">No finished session waits to be read.</p>)}
      {view === 'working' && (sec.working.length ? <Section title="Working" count={sec.working.length}>{rows(sec.working)}</Section> : <p className="m-empty">No session is working now.</p>)}
      {view === 'needs' && (sec.needs.length ? <Section title="Needs you" count={sec.needs.length}>{rows(sec.needs)}</Section> : <p className="m-empty">Nothing waits for you.</p>)}
    </>}
  </div>;
}
