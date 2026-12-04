// Queue of requests from blocking hooks (PermissionRequest, PreToolUse AskUserQuestion/ExitPlanMode, Elicitation).
// The hook waits for a decision; without one it gets null after waitMs and exits without output (the normal dialog).
import { randomBytes } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { buildHookOutput, Decision, RespondOpts } from './hookout.mjs';

export interface PendingRequest {
  id: string;
  event: string;               // PermissionRequest | PreToolUse | Elicitation
  sessionId: string | null;
  cwd: string | null;
  toolName: string | null;
  toolInput: any;
  suggestions: any[] | null;   // permission_suggestions
  permissionMode: string | null;
  createdAt: string;
  expiresAt: string;
  lead?: string | null;        // 0.16.1: Claude's text of the turn before the request, read from the screen
  raw?: any;                   // for Elicitation: the whole hook input
}

export interface Resolution { id: string; decision: string; by: string; sessionId: string | null }

interface Entry { req: PendingRequest; resolve: (out: any | null) => void; timer: NodeJS.Timeout }

/**
 * 0.18.12: a decision the panel sent, delivered to the hook, that Claude Code did not take - its terminal
 * dialog still waited a few seconds later (seen 19.11.2026: a Deny with a reason was lost and only a bare
 * "rejected" reached Claude after Esc). Kept with the request so the panel can show what the user sent.
 */
export interface UnappliedDecision { decision: string; message: string | null; answers: string[] | null; at: string }

export interface ExpiredRequest extends PendingRequest { expiredAt: string; by: string; unapplied?: UnappliedDecision | null }

/** 0.16.10: how long an expired request is kept (on disk too) - the terminal dialog may wait for the user that long. */
export const EXPIRED_KEEP_MS = 48 * 3600_000;

/** What kind of terminal dialog a request asks with (the screen parser's kinds: question, plan, permission). */
export function dialogKindOf(toolName: string | null): string {
  return toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : 'permission';
}

const norm = (t: string) => t.replace(/[│╌─]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * 0.16.10: whether an expired request is the one the terminal dialog asks (the full form is shown above the screen's
 * options only then; a later dialog of the same session must not get an old request's content). Same kind; a question
 * on the screen must be one of the request's questions; a permission dialog must show the start of the command or the
 * file path. A dialog the panel could not read (no text) does not match.
 */
export function expiredMatches(e: Pick<ExpiredRequest, 'toolName' | 'toolInput'>, d: { kind: string; question?: string | null; text?: string | null } | null): boolean {
  if (!d) return false;
  const kind = dialogKindOf(e.toolName);
  if (d.kind !== kind) return false;
  const screen = norm(`${d.question || ''} ${d.text || ''}`);
  if (!screen) return false;
  const i = e.toolInput || {};
  if (kind === 'question') {
    const qs: any[] = Array.isArray(i.questions) ? i.questions : [];
    return qs.some(q => { const t = norm(String(q?.question || '')); return !!t && (screen.includes(t.slice(0, 60)) || t.includes(norm(d.question || '') || '\u0000')); });
  }
  if (kind === 'plan') return true;
  const probe = typeof i.command === 'string' ? i.command : typeof i.file_path === 'string' ? i.file_path : typeof i.url === 'string' ? i.url : null;
  if (probe === null) return true; // MCP tools and others: the kind is all there is to compare
  const first = norm(probe.split('\n')[0]).slice(0, 40);
  return !!first && screen.includes(first);
}

export class PermissionQueue {
  private pending = new Map<string, Entry>();
  /** Requests that expired (timeout, hook killed by Claude Code) - the TUI dialog stays; the last one per session. */
  private expired = new Map<string, ExpiredRequest>();
  /**
   * file: 0.16.10 - the expired requests are kept on disk, so the full form (questions, option descriptions, previews)
   * survives an agent restart while the terminal dialog still waits.
   */
  constructor(private onEvent: (kind: 'request' | 'resolved', data: any) => void, private file: string | null = null) {
    if (!file) return;
    try {
      const xs = JSON.parse(readFileSync(file, 'utf8'));
      const min = Date.now() - EXPIRED_KEEP_MS;
      for (const e of Array.isArray(xs) ? xs : []) if (e?.sessionId && Date.parse(e.expiredAt) >= min) this.expired.set(e.sessionId, e);
    } catch { /* no file yet, or unreadable: start empty */ }
  }

  private saveExpired() {
    if (!this.file) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.expiredList()), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch { /* best effort: the in-memory copy still works */ }
  }
  private dropExpired(sessionId: string) { if (this.expired.delete(sessionId)) this.saveExpired(); }

  /** Adds a request; returns a promise with the hook output (object) or null (no decision). */
  add(fields: Omit<PendingRequest, 'id' | 'createdAt' | 'expiresAt'>, waitMs: number, o: { id?: string | null; createdAt?: number | null } = {}): { id: string; result: Promise<any | null> } {
    // 0.16.9: a hook that reconnected after an agent restart brings its key - the request keeps its id (the same card)
    const id = o.id && /^[0-9a-f]{8,32}$/.test(o.id) && !this.pending.has(o.id) ? o.id : randomBytes(4).toString('hex');
    const now = Date.now();
    const req: PendingRequest = { ...fields, id, createdAt: new Date(o.createdAt && o.createdAt <= now ? o.createdAt : now).toISOString(), expiresAt: new Date(now + waitMs).toISOString() };
    let resolve!: (v: any | null) => void;
    const result = new Promise<any | null>(r => { resolve = r; });
    const timer = setTimeout(() => this.finish(id, null, 'timeout', 'timeout'), waitMs);
    timer.unref?.();
    this.pending.set(id, { req, resolve, timer });
    if (req.sessionId) this.dropExpired(req.sessionId);
    this.onEvent('request', { id, sessionId: req.sessionId, event: req.event, toolName: req.toolName, toolInput: req.toolInput, suggestions: req.suggestions, createdAt: req.createdAt, expiresAt: req.expiresAt, lead: req.lead ?? null });
    return { id, result };
  }

  /** 0.16.1: adds the lead text (read from the screen a moment after the hook) and announces the request again. */
  setLead(id: string, lead: string) {
    const e = this.pending.get(id);
    if (!e || e.req.lead === lead) return;
    e.req.lead = lead;
    const r = e.req;
    this.onEvent('request', { id, sessionId: r.sessionId, event: r.event, toolName: r.toolName, toolInput: r.toolInput, suggestions: r.suggestions, createdAt: r.createdAt, expiresAt: r.expiresAt, lead });
  }
  list(): PendingRequest[] {
    return [...this.pending.values()].map(e => { const { raw, ...r } = e.req; return r; });
  }

  get(id: string): PendingRequest | undefined { return this.pending.get(id)?.req; }

  /** Last expired request of a session (shown as "expired - answer in the terminal or here"); older than 48 h: none. */
  expiredFor(sessionId: string): ExpiredRequest | null {
    const e = this.expired.get(sessionId);
    if (e && Date.parse(e.expiredAt) < Date.now() - EXPIRED_KEEP_MS) { this.dropExpired(sessionId); return null; }
    if (!e) return null;
    const { raw, ...r } = e as any;
    return r;
  }
  /** 0.16.10: the expired request only when the terminal dialog is the one it asked (see expiredMatches). */
  expiredForDialog(sessionId: string, d: { kind: string; question?: string | null; text?: string | null } | null): ExpiredRequest | null {
    const e = this.expiredFor(sessionId);
    return e && expiredMatches(e, d) ? e : null;
  }
  clearExpired(sessionId: string) { this.dropExpired(sessionId); }
  /**
   * 0.18.12: the decision on `req` reached the hook but its terminal dialog stayed: the request is kept like an expired
   * one (by "unapplied"), with the decision, so the dialog banner warns and shows the user's text. Not when the session
   * already has a newer request or record (that one is the dialog's).
   */
  markUnapplied(req: PendingRequest, u: Omit<UnappliedDecision, 'at'>): boolean {
    const sid = req.sessionId;
    if (!sid || this.list().some(r => r.sessionId === sid)) return false;
    const cur = this.expired.get(sid);
    if (cur && cur.id !== req.id && Date.parse(cur.createdAt) > Date.parse(req.createdAt)) return false;
    const { raw, ...r } = req as any;
    const at = new Date().toISOString();
    this.expired.set(sid, { ...r, expiredAt: at, by: 'unapplied', unapplied: { ...u, at } });
    this.saveExpired();
    return true;
  }
  expiredList(): ExpiredRequest[] { return [...this.expired.values()].map(e => { const { raw, ...r } = e as any; return r; }); }

  /** Explicit decision. Returns the hook output sent to Claude Code. */
  respond(id: string, decision: Decision, o: RespondOpts = {}, by = 'cli'): any {
    const e = this.pending.get(id);
    if (!e) throw new Error(`no pending request ${id}`);
    const out = buildHookOutput(e.req.event, decision, { ...o, suggestions: e.req.suggestions, toolName: e.req.toolName, toolInput: e.req.toolInput });
    this.finish(id, out, decision, by);
    return out;
  }

  /**
   * Records a decision delivered by another channel than a hook (Codex app-server approvals: the agent answers the
   * app-server request itself and then settles the queue entry).
   */
  settle(id: string, decision: string, by: string, out: any = null) {
    if (!this.pending.has(id)) throw new Error(`no pending request ${id}`);
    this.finish(id, out, decision, by);
  }

  /** Drops a request without a decision (the hook disconnected, the session moved on). */
  cancel(id: string, by: string) { this.finish(id, null, 'cancelled', by); }

  cancelForSession(sessionId: string, by: string) {
    this.dropExpired(sessionId);
    for (const [id, e] of this.pending) if (e.req.sessionId === sessionId) this.finish(id, null, 'cancelled', by);
  }

  private finish(id: string, out: any | null, decision: string, by: string) {
    const e = this.pending.get(id);
    if (!e) return;
    clearTimeout(e.timer);
    this.pending.delete(id);
    const sid = e.req.sessionId;
    if (sid) {
      // timeout or killed hook = the TUI dialog stays without a card; any other end (decision, Stop, new prompt,
      // new request, session end) means the dialog is gone
      if (decision === 'timeout' || (decision === 'cancelled' && by === 'hook-closed')) { const { raw, ...r } = e.req; this.expired.set(sid, { ...r, expiredAt: new Date().toISOString(), by }); this.saveExpired(); }
      else this.dropExpired(sid);
    }
    e.resolve(out);
    this.onEvent('resolved', { id, decision, by, sessionId: e.req.sessionId } satisfies Resolution);
  }
}
