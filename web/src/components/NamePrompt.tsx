// Naming a session (0.14.0). After a /clear (from the panel or typed in the terminal - the agent follows it through the
// recipe or the SessionStart hook) the session view asks what the session will work on now: a name field prefilled
// with a suggestion (the first message after the clear, else the current name), "Keep name", or ending the session
// instead. The same form names an untitled session on demand. Naming types Claude Code's `/rename <name>` (only when
// idle, through the send path's checks) and updates the recipe; Antigravity sessions get a new Longhall name.
import { useEffect, useRef, useState } from 'react';
import { Tag, Trash2, X } from 'lucide-react';
import type { SessionNode } from '../types';
import { api, ApiError, sessPath } from '../api';
import { toast, getState, useStore, setLocalName, upsertOrder } from '../store';
import { canQueueRename } from '../meta';
import { sessionNaming } from '../sessionPresentation';
import { confirmDialog } from './Dialog';
import { confirmUnmanaged } from './Composer';
import { shownName, nameFromText } from '../names';
import { isAgy, isCodex } from '../codex';
import { coordinatorState, coordinatorView, loadCoordinator } from '../coordinator';
import { afterCloseHref, go, parseRoute } from '../router';
import { countdownKey, expire, secondsLeft, startCountdown, stopCountdown } from '../nameCountdown';

/** Whether Longhall can end this session (only its own longhall-* tmux sessions). */
export const canEnd =(s: SessionNode) => s.state !== 'restarting' && s.managed && !s.adopted && s.state !== 'ended' && ((s.tmux?.session || '').startsWith('longhall-') || (isCodex(s) && codexControl(s)));
/** 0.16.1: the machine's agent can close, restart and clear Longhall Codex threads */
/** Whether the agent of the machine holding this session has a feature (agent FEATURES, e.g. codex-control, agy-clear). */
export const agentHas = (s: SessionNode, feature: string) => getState().tree.some(m => m.dirs.some(d => d.sessions.some(x => x.sessionId === s.sessionId)) && (m.info?.features || []).includes(feature));
export const codexControl = (s: SessionNode) => agentHas(s, 'codex-control');

/** The kill flow of the session panel: confirmation, then POST .../kill. */
export async function endSession(machine: string, s: SessionNode): Promise<boolean> {
  const closed = await closeSession(machine, s);
  if (closed) await leaveClosedSession(machine, s.sessionId);
  return closed;
}

/** 0.18.29: the closed session was on the screen (any tool): go to the active Jarl; closing another one from the list stays put. */
async function leaveClosedSession(machine: string, sessionId: string) {
  const here = () => { const r = parseRoute(); return r.name === 'session' && r.machine === machine && r.sessionId === sessionId; };
  if (!here()) return;
  if (!coordinatorState().loaded) await loadCoordinator();
  if (!here()) return;
  const jarl = coordinatorView(getState().tree, coordinatorState().selection).active;
  go(afterCloseHref(jarl ? { machine: jarl.m.name, sessionId: jarl.s.sessionId } : null, machine, sessionId));
}

async function closeSession(machine: string, s: SessionNode): Promise<boolean> {
  // 0.16.1: a session of an active order asks whether to close the order on the board as done too (the reverse of
  // closing an order, which ends its session); ticked by default, one call: the order close ends the session
  const oid = s.orderId ? Number(s.orderId) : null;
  const order = oid ? getState().orders.find(o => o.id === oid) : null;
  const orderActive = !!oid && (!order || !['done', 'cancelled'].includes(order.status));
  const r = await confirmDialog({ title: 'Close session?', body: <>{isCodex(s) ? <>The Codex thread is unloaded from Longhall's app-server and shown as ended; a running turn is interrupted. The thread stays (Codex Desktop is not touched) and Restart opens it again.</> : <>The {isAgy(s) ? 'agy' : 'claude'} process and tmux session <code>{s.tmux?.session}</code> will be closed. The conversation stays in its transcript and can be resumed with a restart.</>}{orderActive ? <> The session works on order #{oid}{order?.title ? <> <b>{order.title}</b></> : null}.</> : null}</>, confirmLabel: 'Close session', danger: true, optionCheck: orderActive ? `Also close order #${oid} on the board as done` : undefined, optionInitial: orderActive });
  if (!r.ok) return false;
  try {
    if (orderActive && r.option) {
      try {
        const res: any = await api(`/api/orders/${oid}/close`, { body: { killSession: true } });
        if (res?.order) upsertOrder(res.order);
        toast(`Session closed, order #${oid} done`, 'ok');
        return true;
      } catch (e: any) {
        // the order was already closed (the board was not loaded here): just close the session
        if (!(e instanceof ApiError && (e.code === 'STATE' || e.status === 409))) throw e;
      }
    }
    await api(sessPath(machine, s.sessionId, '/kill'), { body: {} }); toast('Session closed', 'ok'); return true;
  }
  catch (e: any) { toast(`Error: ${e.message}`, 'error'); return false; }
}

/** Toast after a rename: done, sent but not confirmed yet, or queued for the end of the turn (0.15.7). */
function renamedToast(res: any, name: string) {
  if (res?.queued) toast(`"${res.name || name}" - renames when ${res.note === 'applies when the dialog in the terminal is closed' ? 'the dialog in the terminal is closed' : 'the current turn ends'}`, 'info', 4000);
  else toast(res?.verified === false ? `Sent /rename ${name} - not confirmed on the screen yet` : `Session named "${res?.name || name}"`, res?.verified === false ? 'info' : 'ok', 4000);
}

/** Rename from outside the session view (context menu in the tree): asks for the name, then /rename. */
export async function renameSession(machine: string, s: SessionNode, current: string): Promise<boolean> {
  const node = getState().tree.find(m => m.name === machine);
  const mode = node && sessionNaming(node, s);
  if (!mode) return false;
  const label = mode === 'label';
  const queueing = canQueueRename(node.info);
  const r = await confirmDialog({ title: 'Rename session', body: <>What does this session work on? {label ? 'This name is shown in Longhall. The original client keeps its name.' : isAgy(s) ? 'Changes its Longhall name.' : isCodex(s) ? 'Renames the Codex thread (Codex Desktop shows the new name too).' : <>Longhall types <code>/rename &lt;name&gt;</code> in the session{queueing ? ' (while it works: when the current turn ends - the new name shows with * until then)' : ' (it must be idle)'}.</>}</>, input: { placeholder: 'e.g. checkout manual tests', initial: current }, confirmLabel: 'Rename' });
  const name = (r.value || '').trim();
  if (!r.ok || !name || name === current) return false;
  if (!label && !(await confirmUnmanaged(machine, s, `The /rename ${name} command`))) return false;
  // 0.16.1: the new name shows at once (pending " *"); the agent needs a few seconds to type /rename and confirm it
  setLocalName(machine, s.sessionId, name);
  void api<any>(sessPath(machine, s.sessionId, label ? '/label' : '/rename'), { body: label ? { name } : { name, confirm: !s.managed } }).then(res => { if (res?.queued || res?.verified === false) renamedToast(res, name); }, (e: any) => {
    setLocalName(machine, s.sessionId, null);
    toast(e instanceof ApiError && e.code === 'UNSUPPORTED' ? `The agent on ${machine} is older than 0.14.0 - rename with /rename in the terminal.` : `Not renamed: ${e.message}`, 'error', 7000);
  });
  return true;
}

/**
 * Suggestion: the first user message after the /clear (a fresh conversation has none yet), else the current name (the
 * queued one while a rename waits for the end of the turn). Only an untitled session named on demand gets the first
 * user message of the recent history (0.15.8: before, it replaced an existing name too).
 */
function useSuggestion(machine: string, s: SessionNode, aliases?: string[]): string {
  const [sug, setSug] = useState('');
  const shown = shownName(s, aliases);
  useEffect(() => {
    let alive = true;
    setSug(shown.untitled ? '' : shown.name || shown.text);
    // a named session renamed on demand keeps its name (or the queued one) as the prefill - a message from the history
    // would replace a good name with a random sentence; the history suggests only after a /clear or for untitled ones
    if (!s.cleared?.pending && !shown.untitled) return () => { alive = false; };
    api<any>(sessPath(machine, s.sessionId, '/history?limit=30')).then(h => {
      if (!alive) return;
      const since = s.cleared?.pending && s.cleared.at ? Date.parse(s.cleared.at) : 0;
      const u = (h.entries || []).find((e: any) => e.type === 'user' && !e.isMeta && (!since || (e.timestamp && Date.parse(e.timestamp) >= since)) && (e.blocks || []).some((b: any) => b.kind === 'text' && b.text.trim() && !/^<(command|local-command)/.test(b.text)));
      const t = u?.blocks.find((b: any) => b.kind === 'text')?.text;
      if (t && nameFromText(t)) setSug(nameFromText(t));
    }, () => {});
    return () => { alive = false; };
  }, [machine, s.sessionId]); // eslint-disable-line react-hooks/exhaustive-deps
  return sug;
}

export function NamePrompt({ machine, session: s, aliases, cleared, onClose }: { machine: string; session: SessionNode; aliases?: string[]; cleared: boolean; onClose?: () => void }) {
  const sug = useSuggestion(machine, s, aliases);
  const [name, setName] = useState('');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // the suggestion after a /clear disappears by itself 9 s after it first showed (0.14.3, 0.29.1: a wall-clock deadline
  // kept outside the view - leaving the session or the window does not restart it, and the "keep" goes out even when
  // the prompt is not on the screen then) = "Keep name", without any dialog; typing or clicking a button stops it
  const [ckey] = useState(() => countdownKey(machine, s.sessionId, s.cleared?.at));
  const [cd] = useState(() => cleared ? startCountdown(ckey, () => { if (s.managed) api(sessPath(machine, s.sessionId, '/rename'), { body: { dismiss: true, confirm: false } }).catch(() => {}); }) : null);
  const [stopped, setStopped] = useState(!cd || cd.stopped);
  const takeOver = () => { if (stopped) return; stopCountdown(ckey); setStopped(true); };
  useEffect(() => { if (!touched) setName(sug); }, [sug, touched]);
  // 0.15.7: an agent with `rename-queue` takes the name while the session works (applied when the turn ends)
  const queueing = useStore(st => canQueueRename(st.tree.find(m => m.name === machine)?.info));
  const label = useStore(st => { const node = st.tree.find(m => m.name === machine); return node && sessionNaming(node, s) === 'label'; });
  const working = !label && (s.state === 'working' || s.state === 'permission') && !queueing;
  // focus the name field when naming on demand (0.14.2); only an empty composer (or no text field) gives the focus away
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // 0.14.3: after a /clear the focus stays in the message box (keep working right away); only naming on demand
    // (the pencil) takes the focus - always (0.15.4: the user asked to rename, so the cursor goes to the name field)
    if (cleared) return;
    inp.current?.focus({ preventScroll: true });
    inp.current?.select();
  }, []);

  const post = async (body: any, what: string | null) => {
    if (what !== null && !(await confirmUnmanaged(machine, s, what))) return false;
    try { return await api<any>(sessPath(machine, s.sessionId, label ? '/label' : '/rename'), { body: label ? body : { ...body, confirm: !s.managed } }); }
    catch (e: any) {
      if (e instanceof ApiError && e.code === 'UNSUPPORTED') toast(`The agent on ${machine} is older than 0.14.0 - name the session with /rename in the terminal.`, 'error', 8000);
      else if (e instanceof ApiError && e.code === 'STATE') toast(`Not renamed: ${e.message}`, 'error', 7000);
      else toast(`Not renamed: ${e.message}`, 'error');
      return false;
    }
  };
  const apply = async () => {
    takeOver();
    const n = name.trim();
    if (!n) return keep();
    // 0.16.1: the prompt closes and the name shows at once (pending " *"); a failure brings a toast and the old name back
    if (!label && !(await confirmUnmanaged(machine, s, `The /rename ${n} command`))) return;
    setLocalName(machine, s.sessionId, n);
    onClose?.();
    const r = await post({ name: n }, null);
    if (!r) setLocalName(machine, s.sessionId, null);
    else if (r.queued || r.verified === false) renamedToast(r, n);
  };
  const keep = async () => {
    takeOver();
    if (!cleared) { onClose?.(); return; }
    setBusy('keep');
    const r = await post({ dismiss: true }, 'Keeping the name');
    setBusy(null);
    if (r) onClose?.();
  };
  const end = async () => { takeOver(); setBusy('end'); const ok = await endSession(machine, s); setBusy(null); if (ok) onClose?.(); };

  const [now, setNow] = useState(() => Date.now());
  const auto = cleared && !!cd && !stopped && !touched && !busy;
  const left = cd ? secondsLeft(cd.deadline, now) : 0;
  useEffect(() => {
    if (!auto) return;
    if (left <= 0) { expire(ckey); onClose?.(); return; }
    // the clock, not a count of ticks: timers of a hidden window are throttled or paused
    const tick = () => setNow(Date.now());
    const t = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', tick); };
  }, [auto, left]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="name-prompt" data-testid="name-prompt" data-cleared={cleared ? '1' : '0'}>
      <Tag size={14} />
      <div className="np-body">
        <div className="np-q">{cleared ? 'Context cleared. What will this session work on now?' : label ? 'Name this session in Longhall' : 'Name this session'}</div>
        <div className="np-row">
          <input className="input sm" value={name} onChange={e => { setName(e.target.value); setTouched(true); takeOver(); }} placeholder={cleared ? 'e.g. checkout manual tests (optional)' : 'what this session works on'} data-testid="name-input"
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) apply(); } if (e.key === 'Escape') { e.preventDefault(); if (cleared) { if (!busy) keep(); } else onClose?.(); } }} ref={inp} />
          <button className="btn sm primary" disabled={!!busy || !name.trim() || (!label && working && !isAgy(s) && !isCodex(s))} onClick={apply} data-testid="name-apply" title={label ? 'Changes the name shown in Longhall' : working && !isAgy(s) && !isCodex(s) ? 'Naming works when the session is idle' : isAgy(s) ? 'Changes the Longhall name of this session' : isCodex(s) ? 'Renames the Codex thread' : 'Types /rename <name> in the session'}>{busy === 'name' ? <span className="spinner" /> : null} Name session</button>
          {cleared ? <button className="btn sm" disabled={!!busy} onClick={keep} data-testid="name-keep">Keep name{auto ? <span className="faint" data-testid="name-countdown"> ({left}s)</span> : null}</button>
            : <button className="btn ghost icon sm" onClick={onClose} aria-label="Close" data-testid="name-close"><X size={14} /></button>}
          {cleared && canEnd(s) && <button className="btn sm danger" disabled={!!busy} onClick={end} data-testid="name-end"><Trash2 size={13} /> End session instead</button>}
        </div>
        {working && !isAgy(s) && !isCodex(s) && <div className="faint np-note">The session is working - naming waits until it is idle.</div>}
      </div>
    </div>
  );
}
