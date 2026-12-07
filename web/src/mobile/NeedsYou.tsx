// Needs you tab: every waiting card, grouped by session; the group head opens the session.
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { MachineNode } from '../types';
import { sessionRoleName, type NameStyle } from '../naming';
import { sessionTool } from '../codex';
import { baseName, markUpdatesSeen, noticeTarget, recentUpdates, sessionName, updatesSeen, type Notice, type WaitGroup } from './present';
import { WaitCard, type CardEnv } from './WaitCards';
import { ToolMark } from './ui';

const KIND: Record<string, string> = { done: 'Finished', review: 'Ready for review', failure: 'Failed', limit: 'Usage limit', proposal: 'New proposal' };

export function NeedsYou({ groups, tree, nameStyle, canRespond, env, onOpen, notices = [] }: {
  groups: WaitGroup[]; tree: MachineNode[]; nameStyle: NameStyle; canRespond: boolean;
  env: Omit<CardEnv, 'enabled' | 'sessionLabel' | 'onOpen'>; onOpen: (machine: string, id: string) => void; notices?: Notice[];
}) {
  // 0.26.1: the hub's notices (finished, ready for review, failures, limits, proposals) under the waiting cards - before,
  // they were only in Settings, so a tapped alert opened this tab without the thing it announced. "New" = arrived since
  // this tab was last open; the mark stays for this visit.
  const updates = recentUpdates(notices);
  const [seen] = useState(updatesSeen);
  useEffect(() => { if (updates.length) markUpdatesSeen(updates[0].id); }, [updates[0]?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="m-page">
    <h1 className="m-title">Needs you</h1>
    {!groups.length && <div className="m-allclear"><p>All clear. Nothing needs your answer.</p><p className="m-muted">Requests, questions, plans and forms from every session show here.</p></div>}
    {groups.length > 0 && !canRespond && <p className="m-banner">This device has read-only access.</p>}
    {groups.map(g => {
      const s = g.session;
      const name = s ? sessionName(s) : g.sessionId ? g.sessionId.slice(0, 8) : 'Unknown session';
      const online = tree.find(m => m.name === g.machine)?.status === 'online';
      const sub = [s ? baseName(s.groupCwd || s.cwd) : '', g.machine, s ? sessionRoleName(s, nameStyle).text : ''].filter(Boolean).join(' · ');
      const open = s ? () => onOpen(g.machine, g.sessionId) : undefined;
      return <section key={g.key} className="m-group" aria-label={name}>
        <button type="button" className="m-group-head" disabled={!open} onClick={open}>
          <ToolMark tool={sessionTool(s)} size="sm" />
          <span className="m-row-main"><span className="m-row-name">{name}</span><span className="m-row-meta">{sub}{!online ? ' · offline' : ''}</span></span>
          {open && <ChevronRight size={18} aria-hidden="true" />}
        </button>
        {g.items.map(i => <WaitCard key={i.key} item={i} env={{ ...env, enabled: canRespond && i.online, sessionLabel: name, onOpen: open }} />)}
      </section>;
    })}
    {updates.length > 0 && <section className="m-updates" aria-label="Updates" data-testid="updates">
      <h2 className="m-updates-title">Updates</h2>
      {updates.map(n => {
        const target = noticeTarget(n.url);
        const fresh = n.id > seen;
        const inner = <><span className="m-update-head"><span className="m-update-kind">{KIND[n.kind || ''] || 'Update'}</span>{fresh && <span className="m-update-new">New</span>}
          <time>{new Date(n.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time></span>
          <b>{n.title}</b>{n.body && n.kind !== 'done' && <span className="m-update-body">{n.body}</span>}</>;
        return target ? <button type="button" key={n.id} className={`m-update${fresh ? ' fresh' : ''}`} data-testid="update" onClick={() => onOpen(target.machine, target.sessionId)}>{inner}</button>
          : <div key={n.id} className={`m-update${fresh ? ' fresh' : ''}`} data-testid="update">{inner}</div>;
      })}
    </section>}
  </div>;
}
