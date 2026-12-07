// Home view when no session is selected: what needs you, where the sessions are, how much of the plan is left.
// Read-only: plan limits are read without starting probes (GET /api/limits/all, no probe=auto).
import { useEffect, useState } from 'react';
import { Menu, Plus, Server, Laptop, CheckCircle2, ArrowRight, Bell, KanbanSquare, KeyRound } from 'lucide-react';
import type { PlanLimitsView } from '../types';
import { useStore } from '../store';
import { href } from '../router';
import { api } from '../api';
import { waitingItems } from '../sessionPresentation';
import { SeenDot, ToolBadge } from './Badges';
import { toolSummary, mcpName } from './ToolCall';
import { machineSummaries, recentSessions, topLimits } from '../overview';
import { accountGroups } from './PlanLimits';
import { resetText, limitLabel } from '../limits';
import { shownName } from '../names';
import { sessionTool } from '../codex';
import { ago, cls, plural, sessionTitle } from '../util';

function useLimits() {
  const [data, setData] = useState<PlanLimitsView | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () => api<PlanLimitsView>('/api/limits/all').then(d => { if (alive) setData(d); }, () => {});
    load();
    const t = setInterval(load, 60e3);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return data;
}

export function Overview({ onMenu, onNew }: { onMenu: () => void; onNew: () => void }) {
  const tree = useStore(s => s.tree);
  const orders = useStore(s => s.orders);
  const limits = useLimits();
  const machines = machineSummaries(tree);
  const recent = recentSessions(tree, 8);
  const waiting = waitingItems(tree);
  const live = machines.reduce((a, m) => a + m.live, 0);
  const working = machines.reduce((a, m) => a + m.working, 0);
  const online = machines.filter(m => m.status === 'online').length;
  const activeOrders = orders.filter(o => o.status === 'in_progress' || o.status === 'waiting' || o.status === 'review' || o.status === 'new').length;
  // 0.25.6: per account profile: the most used limits of each account, under its name when there are several
  const providers = (limits?.providers || []).map(p => ({ p, accounts: accountGroups(p.limits).map(g => ({ ...g, ls: topLimits({ ...p, limits: g.limits }, 2) })).filter(g => g.ls.length) })).filter(x => x.accounts.length);
  return (
    <div className="page overview" data-testid="overview"><div className="page-inner">
      <div className="ov-head">
        <button className="btn ghost icon only-mobile" onClick={onMenu} aria-label="Menu"><Menu size={18} /></button>
        <h1 className="grow">Overview</h1>
        <button className="btn primary" onClick={onNew} data-testid="home-new"><Plus size={15} /> New session</button>
      </div>
      <p className="lead ov-lead">{tree.length ? <>{plural(live, 'live session')} on {online === machines.length ? plural(machines.length, 'machine') : `${online} of ${plural(machines.length, 'machine')} online`}{working ? ` · ${working} working now` : ''}</> : 'Connecting to the server…'}</p>

      <div className="ov-grid">
        <section className="ov-card ov-recent">
          <div className="ov-card-h"><span>Recently active</span></div>
          {recent.map(r => (
            <a key={r.machine + r.session.sessionId} className="ov-row" href={href.session(r.machine, r.session.sessionId)}>
              <SeenDot state={r.state} bg={!!r.session.background?.length} unseen={r.session.unseen} />
              <span className="ov-main">
                <span className={cls('ov-title', shownName(r.session, r.aliases).untitled && 'untitled')} title={r.session.name || undefined}>{shownName(r.session, r.aliases).text}<ToolBadge tool={sessionTool(r.session)} /></span>
                <span className="ov-sub">{r.machine} · {r.dir}</span>
              </span>
              <span className="ov-age">{r.state === 'restarting' ? 'Restarting' : ago(r.session.lastActivity)}</span>
            </a>
          ))}
          {!recent.length && <div className="ov-empty">{tree.length ? 'No live sessions.' : <span className="wait-dot" />}</div>}
        </section>

        <div className="ov-col">
          <section className="ov-card">
            <div className="ov-card-h"><span>Waiting for you</span>{waiting.length > 0 && <a href="#/waiting" className="ov-link">all <ArrowRight size={12} /></a>}</div>
            {waiting.slice(0, 4).map((w, i) => (
              <a key={i} className="ov-row" href={href.session(w.machine, w.sessionId)}>
                <Bell size={14} className="ov-ic ov-warn" />
                <span className="ov-main">
                  <span className="ov-title">{w.session ? sessionTitle(w.session) : w.sessionId.slice(0, 8)}</span>
                  <span className="ov-sub mono">{w.perm ? `${mcpName(w.perm.toolName || '') || w.perm.toolName}: ${toolSummary(w.perm.toolName || '', w.perm.toolInput)}` : w.dialog ? `TUI dialog: ${w.session?.dialog?.question || 'choice'}` : w.asyncForm ? 'Form awaiting your answer' : 'order to review'}</span>
                </span>
                <span className="ov-age">{w.machine}</span>
              </a>
            ))}
            {!waiting.length && <div className="ov-calm"><CheckCircle2 size={16} /> Nothing needs you right now.</div>}
          </section>

          <section className="ov-card">
            <div className="ov-card-h"><span>Machines</span></div>
            {machines.map(m => {
              const Icon = m.platform === 'darwin' ? Laptop : Server;
              return (
                <div key={m.name} className={cls('ov-row static', m.status !== 'online' && 'off')} data-machine-summary={m.name}>
                  <Icon size={15} className="ov-ic" />
                  <span className="ov-main">
                    <span className="ov-title">{m.name} <span className={`conn-dot ${m.status}`} /></span>
                    <span className="ov-sub">{m.status === 'online' ? `${plural(m.live, 'session')}${m.working ? ` · ${m.working} working` : ''}${m.attention ? ` · ${m.attention} need you` : ''}` : m.status === 'connecting' ? 'connecting…' : 'offline'}</span>
                    {m.auth && <span className={`auth-note is-${m.auth.tone}`} title={m.auth.long} data-testid="machine-auth"><KeyRound size={11} />{m.auth.short}<span className="auth-how">· claude, then /login</span></span>}
                  </span>
                  {m.agentVersion && <span className="ov-age">agent {m.agentVersion}</span>}
                </div>
              );
            })}
            {activeOrders > 0 && <a className="ov-row" href="#/board"><KanbanSquare size={15} className="ov-ic" /><span className="ov-main"><span className="ov-title">Board</span><span className="ov-sub">{plural(activeOrders, 'active order')}</span></span><ArrowRight size={13} className="ov-ic" /></a>}
          </section>

          <section className="ov-card">
            <div className="ov-card-h"><span>Plan limits</span><a href="#/usage" className="ov-link">usage <ArrowRight size={12} /></a></div>
            {providers.map(({ p, accounts }) => (
              <div key={p.provider} className="ov-limit-group">
                <div className="ov-provider">{p.label}</div>
                {accounts.map(({ key, label, ls }) => <div key={key} className="ov-limit-acc" data-testid={label ? `ov-limit-account-${key}` : undefined}>
                {label && <div className="ov-limit-acc-h">{label}</div>}
                {ls.map(l => {
                  const pct = l.usedPct ?? 0;
                  return (
                    <div key={`${l.account}|${l.limitId}`} className="ov-limit" title={l.resetsAt ? `resets ${resetText(l.resetsAt)}` : undefined}>
                      <div className="ov-limit-top"><span className="ov-limit-l">{limitLabel(l)}</span><span className="ov-limit-v">{Math.round(pct)}%</span></div>
                      <div className="pbar-track"><div className={cls('pbar-fill', pct >= 80 && 'ahead')} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>
                    </div>
                  );
                })}
                </div>)}
              </div>
            ))}
            {limits && !providers.length && <div className="ov-empty">No current readings.</div>}
            {!limits && <div className="ov-empty"><span className="wait-dot" /></div>}
          </section>
        </div>
      </div>
    </div></div>
  );
}
