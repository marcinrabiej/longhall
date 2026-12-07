import { Bell, Menu } from 'lucide-react';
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
  return (
    <div className="page" data-testid="waiting-page"><div className="page-inner" style={{ maxWidth: 820 }}>
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1><Bell size={18} style={{ verticalAlign: -3 }} /> Waiting for you</h1></div>
      <p className="lead">Sessions waiting for your decision: permission requests and questions, TUI dialogs open in a session's terminal (e.g. after a Longhall request expired). Idle sessions are not listed; orders to review are on the board.</p>
      {perms.map(i => <PermissionCard key={i.machine + i.perm.id} machine={i.machine} req={i.perm} sessionName={i.session ? sessionTitle(i.session) : undefined} onOpen={() => go(href.session(i.machine, i.sessionId))} leadInCard />)}
      {items.filter(i => i.asyncForm && i.session).map(i => <p key={i.machine + i.sessionId}><a href={href.session(i.machine, i.sessionId)}>{sessionTitle(i.session!)} · Open form</a></p>)}
      {dialogs.map(i => <DialogBanner key={i.machine + i.sessionId} machine={i.machine} session={i.session!} sessionName={sessionTitle(i.session!)} onOpen={() => go(href.session(i.machine, i.sessionId))} />)}
      {!items.length && <div className="empty"><h2>Nothing waiting</h2><div>When a session asks for permission, asks a question, leaves a TUI dialog open it shows up here.</div></div>}
    </div></div>
  );
}
