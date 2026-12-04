// Notifications: list from the server and from "notify" events, mark as read, opt-in to browser notifications
// (Notification API). Phone notifications (ntfy) are configured on the server.
import { useEffect, useState } from 'react';
import { Bell, Menu, Lock, CheckCircle2, AlertTriangle, Gauge } from 'lucide-react';
import { useStore, getState, markNoticesRead, browserNotifyState, enableBrowserNotify, disableBrowserNotify, BrowserNotifyState } from '../store';
import type { NoticeKind } from '../types';
import { ago, cls, fmtTime } from '../util';

const KIND_ICON: Record<NoticeKind, typeof Lock> = { permission: Lock, review: CheckCircle2, failure: AlertTriangle, limit: Gauge };
const KIND_LABEL: Record<NoticeKind, string> = { permission: 'permission request', review: 'to review', failure: 'failure', limit: 'limit' };

const STATE_TEXT: Record<BrowserNotifyState, string> = {
  on: 'on', blocked: 'blocked in the browser (change it in site settings)', off: 'off', unsupported: 'not available in this browser',
};

function BrowserNotify() {
  const [st, setSt] = useState<BrowserNotifyState>(() => browserNotifyState());
  const [busy, setBusy] = useState(false);
  return (
    <div className="box notice-opt" data-testid="notify-state" data-state={st}>
      <div className="grow">Browser notifications: <b>{STATE_TEXT[st]}</b>
        <div className="faint" style={{ fontSize: 12 }}>They work while the panel tab is open (also in the background). Clicking a notification opens the item.</div>
      </div>
      {st === 'off' && <button className="btn primary sm" disabled={busy} data-testid="notify-enable" onClick={async () => { setBusy(true); setSt(await enableBrowserNotify()); setBusy(false); }}>{busy ? <span className="spinner" /> : null} Enable browser notifications</button>}
      {st === 'on' && <button className="btn sm" data-testid="notify-disable" onClick={() => { disableBrowserNotify(); setSt(browserNotifyState()); }}>Disable</button>}
    </div>
  );
}

export function NoticesPage({ onMenu }: { onMenu: () => void }) {
  const notices = useStore(s => s.notices);
  const sinks = useStore(s => s.noticeSinks);
  // "read up to" at the moment the page opened - new items stay highlighted until the next visit
  const [seenAtOpen] = useState(() => getState().noticesSeen);
  // opening the page marks everything as read (including what arrives while it is open)
  useEffect(() => { markNoticesRead(); }, [notices]);
  return (
    <div className="page" data-testid="notices-page"><div className="page-inner">
      <div className="row">
        <button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button>
        <h1 className="grow"><Bell size={18} style={{ verticalAlign: -3 }} /> Notifications</h1>
        <button className="btn sm" onClick={markNoticesRead} data-testid="notices-read">Mark all as read</button>
      </div>
      <p className="lead">Longhall creates a notification when a permission request waits longer than 30 s, an order is ready for review, an order or routine fails, or the weekly limit goes above 80%. New ones are marked when you open this page.</p>
      <BrowserNotify />
      <div className="faint" style={{ fontSize: 12.5, margin: '8px 0 14px' }}>
        {sinks.length ? `External notifications: ${sinks.join(', ')} (configured in server.json).` : 'Phone notifications (ntfy) are off - configure them in server.json, see server/README.md.'}
      </div>
      <div className="notice-list">
        {notices.map(n => {
          const Icon = KIND_ICON[n.kind] || Bell;
          const body = <>
            <span className={`notice-ic k-${n.kind}`}><Icon size={16} /></span>
            <div className="grow">
              <div className="notice-t">{n.title}</div>
              {n.body && <div className="notice-b">{n.body}</div>}
            </div>
            <div className="notice-when" title={fmtTime(n.at)}>{ago(n.at)}<div className="faint">{KIND_LABEL[n.kind] || n.kind}</div></div>
          </>;
          const c = cls('notice', n.id > seenAtOpen && 'unread');
          return n.url
            ? <a key={n.id} className={c} href={n.url.startsWith('#') ? n.url : `#${n.url}`} data-testid="notice" data-kind={n.kind}>{body}</a>
            : <div key={n.id} className={c} data-testid="notice" data-kind={n.kind}>{body}</div>;
        })}
        {!notices.length && <div className="faint">No notifications.</div>}
      </div>
    </div></div>
  );
}
