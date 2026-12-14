// 0.25.0: what needs the user now, for the Android app's live connection (a long-poll that answers as soon as
// something changes). Same rules as the panel's Waiting: permission requests, terminal dialogs and open forms of
// live sessions on online machines. Notices (done, review, failure, limit...) come from the notifier's table.
import { createHash } from 'node:crypto';
import { sessionWaiting } from '../../shared/session.mjs';

export type AttentionKind = 'permission' | 'question' | 'plan' | 'dialog' | 'form';
export interface AttentionItem {
  key: string; kind: AttentionKind; machine: string; sessionId: string; session: string;
  tool: string; title: string; since: string;
  /** 0.25.5: the decision as one clear question, for the notification (and a watch): "Allow Bash: npm test?" */
  text: string;
  /** 0.25.5: up to three answers the phone can send from the notification (a device respond endpoint, confirm: true) */
  actions: AttentionAction[];
}
export interface AttentionAction { label: string; path: string; body: Record<string, unknown> }
export interface AttentionMachine { name: string; sessions: any[]; perms: any[] }

const enc = encodeURIComponent;
const clip = (s: string, n = 90) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** One line saying what a permission request is about (command, file, URL...), never the whole input. */
export function requestTitle(p: { toolName?: string | null; event?: string; toolInput?: any }): string {
  const tool = p.toolName || p.event || 'Permission';
  const i = p.toolInput || {};
  if (tool === 'AskUserQuestion' && Array.isArray(i.questions) && i.questions[0]?.question) return clip(String(i.questions[0].question));
  if (tool === 'ExitPlanMode') return 'Approve the plan';
  const target = i.command ?? i.file_path ?? i.path ?? i.url ?? i.pattern ?? i.description ?? i.prompt ?? null;
  return clip(typeof target === 'string' && target.trim() ? `${tool}: ${target}` : tool);
}

/** 0.25.5: the question and the one-tap answers of a permission request (hook or Codex approval). */
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
export function requestDecision(machine: string, p: { id: string; toolName?: string | null; event?: string; toolInput?: any }): { text: string; actions: AttentionAction[] } {
  const path = `/api/machines/${enc(machine)}/permissions/${enc(p.id)}/respond`;
  const i = p.toolInput || {};
  if (p.toolName === 'AskUserQuestion') {
    const qs: any[] = Array.isArray(i.questions) ? i.questions : [];
    const q = qs[0] || {};
    const labels = (x: any): string[] => (Array.isArray(x?.options) ? x.options : []).map((o: any) => String(o?.label ?? '')).filter(Boolean);
    const options = labels(q);
    // 0.26.1: the one option marked "(Recommended)" of a single-choice question, if there is exactly one
    const recommended = (x: any): string | null => { const r = x?.multiSelect ? [] : labels(x).filter(l => RECOMMENDED.test(l)); return r.length === 1 ? r[0] : null; };
    const short = (l: string) => l.replace(RECOMMENDED, '').trim() || l;
    const more = qs.length > 1 ? ` (+${qs.length - 1} more)` : '';
    // one question, one choice, at most three options: each option is a button
    if (qs.length === 1 && !q.multiSelect && options.length > 0 && options.length <= 3)
      return { text: clip(String(q.question || 'Question'), 240), actions: options.map(o => ({ label: clip(o, 40), path, body: { decision: 'allow', answers: [o], confirm: true } })) };
    // 0.26.1: one question with more options: its recommended option is the button (the rest in the app)
    const one = qs.length === 1 ? recommended(q) : null;
    if (one) return { text: clip(`${String(q.question || 'Question')} (${options.length} options)`, 240), actions: [{ label: clip(short(one), 40), path, body: { decision: 'allow', answers: [one], confirm: true } }] };
    // 0.26.1: several questions, each with one recommended option: one button accepts all of them, and the text
    // names every answer it gives (a watch shows only the notification: what it approves must be readable there)
    const recs = qs.length > 1 ? qs.map(recommended) : [];
    if (recs.length && recs.every(Boolean)) {
      const list = qs.map((x, n) => `${clip(String(x.header || x.question || `Question ${n + 1}`), 40)}: ${short(recs[n]!)}`).join(' · ');
      return { text: clip(`Accept the recommended answers? ${list}`, 300), actions: [{ label: 'Accept recommended', path, body: { decision: 'allow', answers: recs as string[], confirm: true } }] };
    }
    return { text: clip(`${String(q.question || 'Question')}${more}`, 240), actions: [] };
  }
  if (p.toolName === 'ExitPlanMode') {
    const head = String(i.plan || '').split('\n').find((l: string) => l.trim())?.replace(/^#+\s*/, '').trim();
    return { text: clip(head ? `Approve the plan: ${head}?` : 'Approve the plan?', 240),
      actions: [{ label: 'Approve', path, body: { decision: 'allow', confirm: true } }, { label: 'Keep planning', path, body: { decision: 'deny', confirm: true } }] };
  }
  return { text: clip(`Allow ${requestTitle(p).replace(/^Permission$/, 'this request')}?`, 240),
    actions: [{ label: 'Allow', path, body: { decision: 'allow', confirm: true } }, { label: 'Deny', path, body: { decision: 'deny', confirm: true } }] };
}

/** 0.25.5: a terminal dialog: Antigravity permission choices (agy-decision) or up to three plain terminal options. */
export function dialogDecision(machine: string, s: any): { text: string; actions: AttentionAction[] } {
  const d = s.dialog;
  const first = d.text && d.text !== d.question ? String(d.text).split('\n').find((l: string) => l.trim())?.trim() : '';
  const text = clip([d.question || (d.kind === 'plan' ? 'Approve the plan?' : 'Answer the dialog'), first].filter(Boolean).join(' · '), 240);
  const base = `/api/machines/${enc(machine)}/sessions/${enc(s.sessionId)}`;
  const agy: any[] = Array.isArray(s.agy?.permissionChoices) ? s.agy.permissionChoices : [];
  if (agy.length) {
    const label: Record<string, string> = { yes: 'Allow once', session: 'Allow in chat', no: 'Deny' };
    const actions = ['yes', 'session', 'no'].filter(dec => agy.some(c => c?.decision === dec))
      .map(decision => ({ label: label[decision], path: `${base}/agy-decision`, body: { dialogId: d.id, decision, confirm: true } }));
    return { text, actions };
  }
  const options: any[] = Array.isArray(d.options) ? d.options : [];
  const usable = ['question', 'permission', 'plan'].includes(d.kind) && options.length > 0 && options.length <= 3 && options.every(o => !o.needsText && o.key);
  return { text, actions: usable ? options.map(o => ({ label: clip(String(o.label || o.key), 40), path: `${base}/dialog`, body: { dialogId: d.id, key: String(o.key), confirm: true } })) : [] };
}

/** Items in a stable order (oldest first). firstSeen keeps the time a dialog or form was first seen (they carry no time). */
export function attentionItems(machines: AttentionMachine[], firstSeen: Map<string, number>, now = Date.now()): AttentionItem[] {
  const items: AttentionItem[] = [];
  const seen = (key: string) => { if (!firstSeen.has(key)) firstSeen.set(key, now); return new Date(firstSeen.get(key)!).toISOString(); };
  for (const m of machines) {
    const byId = new Map(m.sessions.map((s: any) => [s.sessionId, s]));
    const label = (s: any, sid: string) => (s?.name || sid.slice(0, 8)) as string;
    const withRequest = new Set<string>();
    for (const p of m.perms) {
      const s = p.sessionId ? byId.get(p.sessionId) : null;
      if (p.sessionId) withRequest.add(p.sessionId);
      const kind: AttentionKind = p.toolName === 'AskUserQuestion' ? 'question' : p.toolName === 'ExitPlanMode' ? 'plan' : 'permission';
      items.push({ key: `perm:${m.name}:${p.id}`, kind, machine: m.name, sessionId: p.sessionId || '', session: label(s, p.sessionId || p.id),
        tool: s?.tool || 'claude', title: requestTitle(p), since: p.createdAt || seen(`perm:${m.name}:${p.id}`), ...requestDecision(m.name, p) });
    }
    for (const s of m.sessions) {
      const wait = sessionWaiting({ ...s, pending: Number(withRequest.has(s.sessionId)) });
      if (wait.dialog && s.dialog && ['question', 'permission', 'plan', 'trust'].includes(s.dialog.kind)) {
        const key = `dialog:${m.name}:${s.sessionId}:${s.dialog.baseId || s.dialog.id}`;
        const kind: AttentionKind = s.dialog.kind === 'trust' ? 'dialog' : s.dialog.kind;
        items.push({ key, kind, machine: m.name, sessionId: s.sessionId, session: label(s, s.sessionId), tool: s.tool || 'claude',
          title: clip(s.dialog.question || (s.dialog.kind === 'plan' ? 'Approve the plan' : 'Answer in the terminal dialog')), since: seen(key), ...dialogDecision(m.name, s) });
      }
      if (wait.forms > 0) {
        const ids: string[] = s.openFormIds?.length ? s.openFormIds : ['codex'];
        for (const id of ids) {
          const key = `form:${m.name}:${s.sessionId}:${id}`;
          items.push({ key, kind: 'form', machine: m.name, sessionId: s.sessionId, session: label(s, s.sessionId), tool: s.tool || 'claude',
            title: s.tool === 'codex' && !s.openFormIds?.length ? 'Codex is asking you a question' : 'Fill in the form', since: seen(key),
            text: s.tool === 'codex' && !s.openFormIds?.length ? 'Codex is asking you a question' : 'A form waits for your answer', actions: [] });
        }
      }
    }
  }
  const live = new Set(items.map(i => i.key));
  for (const k of firstSeen.keys()) if (!live.has(k)) firstSeen.delete(k);
  return items.sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
}

/** Short fingerprint of the set of waiting items (keys only: a new or resolved item changes it, a title edit does not). */
export function attentionState(items: AttentionItem[]): string {
  return createHash('sha1').update(items.map(i => i.key).sort().join('\n')).digest('hex').slice(0, 12);
}

/** A session that worked for a while and is now idle: one "done" notice per finished turn (Claude and Antigravity;
 * Codex reports its own turn end). Same notion of work as the sidebar's unseen marks (unseen.mts): a running turn or
 * background agents; a permission prompt or an unknown state in between keeps the turn going. */
export class TurnWatch {
  private working = new Map<string, number>();
  constructor(private minMs = 30_000) {}
  /**
   * Returns the sessions whose turn ended now; call with every machine snapshot. 0.26.1: `asking` - sessions with an
   * open permission request or question form (and sessions showing a terminal dialog) are still in their turn: a form
   * is not "finished, waiting for your next message" (a release session's two confirmations sent that notice twice).
   */
  update(machine: string, sessions: any[], now = Date.now(), asking: Set<string> = new Set()): any[] {
    const done: any[] = [];
    const present = new Set<string>();
    for (const s of sessions) {
      if ((s.tool || 'claude') === 'codex' || s.parentId) continue;
      const key = `${machine}\n${s.sessionId}`;
      present.add(key);
      const started = this.working.get(key);
      const busy = s.state === 'working' || (Array.isArray(s.background) && s.background.length > 0) || asking.has(s.sessionId) || !!s.dialog;
      if (busy) { if (started === undefined) this.working.set(key, now); continue; }
      if (started === undefined) continue;
      if (s.state === 'idle' || s.state === 'waiting') {
        this.working.delete(key);
        if (!s.stale && now - started >= this.minMs) done.push(s);
      } else if (s.state === 'ended') this.working.delete(key);
    }
    for (const k of [...this.working.keys()]) if (k.startsWith(machine + '\n') && !present.has(k)) this.working.delete(k);
    return done;
  }
}

type Waiter = () => void;
/** Long-poll plumbing: waiters are woken by hub events and re-check whether the answer changed. */
export class AttentionWaiters {
  private waiters = new Set<Waiter>();
  wake() { const w = [...this.waiters]; this.waiters.clear(); for (const f of w) f(); }
  /** Resolves on the next wake, after ms, or when aborted (whichever is first). */
  wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      const done = () => { clearTimeout(t); this.waiters.delete(done); signal?.removeEventListener('abort', done); resolve(); };
      const t = setTimeout(done, ms);
      this.waiters.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }
  get size() { return this.waiters.size; }
}

/**
 * 0.26.24 (owner, 7.12: "the phone alerts although I work on the Mac"): "quiet while at the computer" holds the phones'
 * alerts for as long as the panel reports input - no cap. 0.26.19 capped the hold at 60 s per waiting item, taking the
 * missed alerts of 7.12 for a panel that stayed "active"; they came from the phone app refusing its own background link
 * (fixed in 0.26.23), and with the link working the cap rang the phone 3-22 s after the user's last input. A hold longer
 * than this is only logged (which panel kept the desk active), the phones still stay quiet.
 */
export const DESK_HOLD_LOG_MS = 10 * 60_000;

/** Whether the desk holds alerts now, until when (ms; Infinity = not held) and whether a held item is older than DESK_HOLD_LOG_MS. */
export function deskHold(deskActiveAt: number, quietMs: number, items: { since: string }[], now = Date.now()): { quiet: boolean; until: number; overdue: boolean } {
  if (quietMs <= 0 || now - deskActiveAt >= quietMs) return { quiet: false, until: Infinity, overdue: false };
  const oldest = Math.min(...items.map(i => Date.parse(i.since)).filter(Number.isFinite));
  return { quiet: true, until: deskActiveAt + quietMs, overdue: Number.isFinite(oldest) && oldest + DESK_HOLD_LOG_MS <= now };
}

/** "Longhall.app", "Chrome", "Safari", "Firefox" or "browser" - which panel reported input (for the log, no details). */
export function panelKind(ua: string): string {
  if (/Longhall/i.test(ua)) return 'Longhall.app';
  if (/Edg\//.test(ua)) return 'Edge';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Safari\//.test(ua)) return 'Safari';
  if (/AppleWebKit/.test(ua)) return 'WebKit view (Longhall.app?)';
  return 'browser';
}
