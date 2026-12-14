import { Bell, CalendarClock, Inbox, Menu } from 'lucide-react';
import { useRoutinesAwaiting } from '../routinesAwaiting';
import { useOpenProposals } from './armory/Proposals';
import { useStore } from '../store';
import { waitingItems } from '../sessionPresentation';
import { PermissionCard } from './PermissionCard';
import { DialogBanner } from './DialogBanner';
import { go, href } from '../router';
import { sessionTitle } from '../util';

export function WaitingPage({ onMenu }: { onMenu: () => void }) {
  const tree = useStore(s => s.tree);
  const items = waitingItems(tree);
  const perms = items.flatMap(i => i.perm ? [{ ...i, perm: i.perm }] : []);
  const dialogs = items.filter(i => i.dialog && i.session);
  // 0.27.1: decisions outside the sessions - armory proposals and routines awaiting approval (both have Approve all)
  const proposals = useOpenProposals();
  const routines = useRoutinesAwaiting();
  return (
    <div className="page" data-testid="waiting-page"><div className="page-inner" style={{ maxWidth: 820 }}>
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1><Bell size={18} style={{ verticalAlign: -3 }} /> Waiting for you</h1></div>
      <p className="lead">Sessions waiting for your decision: permission requests and questions, TUI dialogs open in a session's terminal (e.g. after a Longhall request expired). Idle sessions are not listed; orders to review are on the board.</p>
      {perms.map(i => <PermissionCard key={i.machine + i.perm.id} machine={i.machine} req={i.perm} sessionName={i.session ? sessionTitle(i.session) : undefined} onOpen={() => go(href.session(i.machine, i.sessionId))} leadInCard />)}
      {items.filter(i => i.asyncForm && i.session).map(i => <p key={i.machine + i.sessionId}><a href={href.session(i.machine, i.sessionId)}>{sessionTitle(i.session!)} · Open form</a></p>)}
      {dialogs.map(i => <DialogBanner key={i.machine + i.sessionId} machine={i.machine} session={i.session!} sessionName={sessionTitle(i.session!)} onOpen={() => go(href.session(i.machine, i.sessionId))} />)}
      {(proposals > 0 || routines > 0) && <div className="waiting-also" data-testid="waiting-also">
        {proposals > 0 && <a className="aa-item" href="#/armory/proposals" data-testid="waiting-proposals"><Inbox size={15} /><span className="grow"><b>{proposals} armory proposal{proposals === 1 ? '' : 's'}</b> waiting for your decision</span><span className="btn sm">Review or approve all</span></a>}
        {routines > 0 && <a className="aa-item" href="#/routines" data-testid="waiting-routines"><CalendarClock size={15} /><span className="grow"><b>{routines} routine{routines === 1 ? '' : 's'}</b> awaiting your approval (skipped until then)</span><span className="btn sm">Review or approve all</span></a>}
      </div>}
      {!items.length && !proposals && !routines && <div className="empty"><h2>Nothing waiting</h2><div>When a session asks for permission, asks a question, leaves a TUI dialog open it shows up here.</div></div>}
    </div></div>
  );
}
