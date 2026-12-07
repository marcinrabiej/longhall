// Order service: storage in SQLite, starting sessions from a recipe (role, directory, brief as the first message),
// automatic status transitions from the session state (machine snapshots from the hub); order usage = usage of its session.
import type { Db } from './db.mjs';
import { Hub, HttpError, SERVICE_MODES } from './hub.mjs';
import type { UsageService } from './usagesvc.mjs';
import { autoTransition, checkMove, findReport, normalizeCreatedBy, normalizeStatus, orderPrompt, orderSessionName, orderView, OrderStatus, TERMINAL, TRACKED, OrderView } from './orders.mjs';
import type { MachineNode } from './tree.mjs';

export interface OrderInput {
  title: string; brief: string; role?: string | null; machine: string; cwd: string;
  model?: string | null; effort?: string | null; permissionMode?: string | null; worktree?: boolean | null;
  /** 0.24.0: account profile of the session (none = the machine's active profile when it starts) */
  profile?: string | null;
  links?: { label?: string; url: string }[]; taskUrl?: string | null; test?: boolean;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODES = ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'dontAsk'];

export class OrderService {
  private lastObs = new Map<number, string>();
  private busy = new Map<number, Promise<void>>();
  private rolesCache = new Map<string, { at: number; roles: any[] }>();
  /** orders being closed/cancelled - automatic transitions (e.g. "review" when the session ends) are suspended */
  private finishing = new Set<number>();
  /** orders whose start call is in flight (the poll must not attach their session meanwhile) */
  private starting = new Set<number>();

  constructor(private db: Db, private hub: Hub, private usage: UsageService) {}

  watch() {
    this.hub.on('event', (ev: any) => { if (ev.type === 'machine') this.onMachine(ev.machine).catch(() => {}); });
  }

  // ---------- read ----------

  list(opts: { status?: string; all?: boolean } = {}): OrderView[] {
    return this.db.orders({ ...opts, status: opts.status ? normalizeStatus(opts.status) : undefined, sinceIso: new Date(Date.now() - 7 * 86400e3).toISOString() }).map(r => orderView(r)!);
  }

  row(id: number): any {
    const r = this.db.order(Number(id));
    if (!r) throw new HttpError(404, 'NOT_FOUND', `no order #${id}`);
    return r;
  }

  get(id: number) {
    const r = this.row(id);
    const events = this.db.orderEvents(r.id).map(e => ({ id: e.id, at: e.at, type: e.type, from: e.from_status, to: e.to_status, actor: e.actor, data: e.data ? safeJson(e.data) : null }));
    let session: any = null;
    if (r.session_id) {
      const m = this.hub.machines.get(r.machine);
      session = m ? findSessionNode(this.hub.machineNode(m), r.session_id) : null;
    }
    return { ...orderView(r)!, events, session };
  }

  // ---------- write ----------

  private emit(id: number) {
    const v = orderView(this.db.order(id));
    if (v) this.hub.emit('event', { type: 'order', order: v });
  }

  private event(id: number, type: string, actor: string, data?: any, from?: string | null, to?: string | null) {
    this.db.addOrderEvent({ orderId: id, type, actor, data, from, to });
  }

  private audit(actor: string, method: string, orderId: number | null, params: any, ok: boolean, error?: string, machine?: string | null, sessionId?: string | null) {
    this.db.audit({ actor, machine: machine ?? null, method, sessionId: sessionId ?? null, params: { orderId, ...params }, ok, error });
  }

  private validate(i: Partial<OrderInput>, partial = false, actor = '') {
    const req = (k: keyof OrderInput) => { if (!partial && (i[k] === undefined || i[k] === null || String(i[k]).trim() === '')) throw new HttpError(400, 'PARAMS', `field ${k} is required`); };
    req('title'); req('brief'); req('machine'); req('cwd');
    // 0.26.7: the title becomes the session name ("Order N - title"): no control characters
    if (i.title !== undefined && (typeof i.title !== 'string' || i.title.length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(i.title))) throw new HttpError(400, 'PARAMS', 'title: text up to 200 characters');
    if (i.brief !== undefined && (typeof i.brief !== 'string' || i.brief.length > 20000)) throw new HttpError(400, 'PARAMS', 'brief: text up to 20000 characters');
    if (i.cwd !== undefined && (typeof i.cwd !== 'string' || !i.cwd.startsWith('/'))) throw new HttpError(400, 'PARAMS', 'cwd: absolute path');
    if (i.machine !== undefined) this.hub.get(String(i.machine));
    if (i.role && !/^[A-Za-z0-9_-]+$/.test(i.role)) throw new HttpError(400, 'PARAMS', 'role: role name');
    if (i.effort && !EFFORTS.includes(i.effort)) throw new HttpError(400, 'PARAMS', `effort: one of ${EFFORTS.join(', ')}`);
    if (i.permissionMode === 'bypassPermissions') throw new HttpError(400, 'FORBIDDEN', 'bypassPermissions is forbidden in Longhall');
    if (i.permissionMode && !MODES.includes(i.permissionMode)) throw new HttpError(400, 'PARAMS', `permissionMode: one of ${MODES.join(', ')}`);
    // dispatcher (service token): manual, acceptEdits, plan, auto (0.16.1) - never dontAsk
    if (actor.startsWith('service:') && i.permissionMode && !SERVICE_MODES.includes(i.permissionMode)) throw new HttpError(403, 'FORBIDDEN', `a service token may create orders only in modes ${SERVICE_MODES.filter(x => x !== 'manual').join(', ')} (mode ${i.permissionMode} approves without the user)`);
    if (i.taskUrl && !/^https:\/\//.test(i.taskUrl)) throw new HttpError(400, 'PARAMS', 'taskUrl: https URL');
    if (i.profile !== undefined && i.profile !== null && i.profile !== '' && (typeof i.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(i.profile))) throw new HttpError(400, 'PARAMS', 'profile: a profile id');
    if (i.links !== undefined && (!Array.isArray(i.links) || i.links.some(l => !l || typeof l.url !== 'string'))) throw new HttpError(400, 'PARAMS', 'links: [{label, url}]');
  }

  create(input: OrderInput, actor: string, createdBy: string, extra: { routineId?: number } = {}): OrderView {
    const i = input;
    this.validate(i, false, actor);
    const cb = normalizeCreatedBy(createdBy) ?? 'user';
    // 0.16.9: an order from the dispatcher without a mode gets the user's default for the dispatcher (Board > Dispatcher)
    const dm = !i.permissionMode && cb === 'dispatcher' ? this.hub.dispatcherSettings().defaultMode : null;
    const mode = i.permissionMode || (dm && dm !== 'default' ? dm : null);
    const id = this.db.insertOrder({
      ...(extra.routineId ? { routine_id: extra.routineId } : {}),
      title: i.title.trim(), brief: i.brief, role: i.role || null, machine: i.machine, cwd: i.cwd.replace(/\/+$/, '') || '/',
      model: i.model || null, effort: i.effort || null, permission_mode: mode,
      worktree_mode: i.worktree === undefined || i.worktree === null ? null : (i.worktree ? 1 : 0),
      profile: i.profile || null,
      status: 'new', links: JSON.stringify(i.links || []), task_url: i.taskUrl || null, created_by: cb, actor, test: i.test ? 1 : 0,
    });
    this.event(id, 'created', actor, { createdBy: cb, role: i.role || null, machine: i.machine, cwd: i.cwd, test: !!i.test }, null, 'new');
    this.audit(actor, 'orders.create', id, { title: i.title, role: i.role, machine: i.machine, cwd: i.cwd }, true, undefined, i.machine);
    this.emit(id);
    return orderView(this.db.order(id))!;
  }

  update(id: number, input: Partial<OrderInput> & { result?: string }, actor: string): OrderView {
    const patch = input;
    const r = this.row(id);
    this.validate(patch, true, actor);
    const startFields = ['role', 'machine', 'cwd', 'model', 'effort', 'permissionMode', 'worktree', 'profile'] as const;
    if (r.status !== 'new' && startFields.some(k => patch[k] !== undefined)) throw new HttpError(409, 'STATE', 'start parameters (role, machine, directory, model, effort, mode, worktree) can only be changed while the order is "new"');
    const map: Record<string, string> = { title: 'title', brief: 'brief', role: 'role', machine: 'machine', cwd: 'cwd', model: 'model', effort: 'effort', permissionMode: 'permission_mode', profile: 'profile', taskUrl: 'task_url', result: 'result' };
    const dbPatch: Record<string, any> = {};
    for (const [k, col] of Object.entries(map)) if ((patch as any)[k] !== undefined) dbPatch[col] = (patch as any)[k] === '' ? null : (patch as any)[k];
    if (patch.worktree !== undefined) dbPatch.worktree_mode = patch.worktree === null ? null : (patch.worktree ? 1 : 0);
    if (patch.links !== undefined) dbPatch.links = JSON.stringify(patch.links);
    if (patch.test !== undefined) dbPatch.test = patch.test ? 1 : 0;
    if (patch.result !== undefined) dbPatch.result_at = new Date().toISOString();
    this.db.updateOrder(r.id, dbPatch);
    this.event(r.id, 'updated', actor, { fields: Object.keys(dbPatch) });
    this.audit(actor, 'orders.update', r.id, { fields: Object.keys(dbPatch) }, true, undefined, r.machine, r.session_id);
    this.emit(r.id);
    return orderView(this.db.order(r.id))!;
  }

  private setStatus(r: any, to: OrderStatus, actor: string, type: string, data?: any, extra: Record<string, any> = {}) {
    const from = r.status;
    const patch: Record<string, any> = { status: to, ...extra };
    if (TERMINAL.includes(to)) patch.closed_at = new Date().toISOString();
    else if (TERMINAL.includes(from)) patch.closed_at = null;
    this.db.updateOrder(r.id, patch);
    this.event(r.id, type, actor, data, from, to);
    r.status = to;
    this.emit(r.id);
  }

  move(id: number, target: string, actor: string, note?: string): OrderView {
    const r = this.row(id);
    const to = normalizeStatus(target);
    const err = checkMove(r, to);
    if (err) throw new HttpError(400, 'PARAMS', err);
    if (r.status !== to) this.setStatus(r, to as OrderStatus, actor, 'moved', note ? { note } : undefined);
    this.audit(actor, 'orders.move', r.id, { to, note }, true, undefined, r.machine, r.session_id);
    return orderView(this.db.order(r.id))!;
  }

  private async roleInfo(machine: string, role: string | null, actor: string): Promise<any | null> {
    if (!role) return null;
    let c = this.rolesCache.get(machine);
    if (!c || Date.now() - c.at > 60e3) {
      const res = await this.hub.call({ actor }, machine, 'roles.list', {});
      c = { at: Date.now(), roles: res.roles || [] };
      this.rolesCache.set(machine, c);
    }
    const info = c.roles.find((x: any) => x.name === role);
    if (!info) throw new HttpError(400, 'PARAMS', `machine ${machine} has no role ${role}`);
    if (info.error) throw new HttpError(400, 'PARAMS', `role ${role} on ${machine} cannot be started: ${info.error}`);
    return info;
  }

  /** Start: a session from a recipe (role, directory, model, effort, mode, order) with the brief as the first message. */
  async start(id: number, actor: string, attempt = 1): Promise<any> {
    const r = this.row(id);
    if (attempt === 1 && r.status !== 'new') throw new HttpError(409, 'STATE', `order #${r.id} has already been started (${r.status}) - use restart`);
    const role = await this.roleInfo(r.machine, r.role, actor);
    const recipe: any = {
      cwd: r.cwd, name: orderSessionName(r, attempt), role: r.role, model: r.model, effort: r.effort,
      permissionMode: r.permission_mode || 'default', remoteControl: false, orderId: String(r.id),
    };
    if (r.worktree_mode !== null && r.worktree_mode !== undefined) recipe.worktree = !!r.worktree_mode;
    if (r.profile) recipe.profile = r.profile; // 0.24.0: none = the hub puts the machine's active profile
    // the worktree path is known only after it is created - the prompt mentions it generically when the role uses one
    const willWorktree = recipe.worktree ?? (!!role?.worktree && recipe.permissionMode !== 'plan');
    const prompt = orderPrompt(r, { reportMarker: role?.reportMarker, worktree: willWorktree });
    // 0.16.11: a start retried after an error that still reached the agent: the session is there - attach it, do not
    // start a second one
    if (attempt === 1) {
      const live = this.orderSessionOnMachine(r);
      if (live) {
        const full = await this.hub.call({ actor }, r.machine, 'sessions.get', { sessionId: live.sessionId }).catch(() => null);
        return { ...this.adoptSession(r, { ...live, recipe: full?.recipe ?? null }, actor), reused: true };
      }
    }
    let res: any;
    this.starting.add(r.id);
    try {
      res = await this.hub.call({ actor }, r.machine, 'sessions.create', { recipe, trust: true, prompt });
    } catch (e: any) {
      // a lost answer (the agent did not answer the ping in time, a timeout) does not mean the session did not start
      const maybe = e?.code === 'OFFLINE' || e?.code === 'TIMEOUT' || e?.code === 'UNCERTAIN';
      const msg = maybe ? `${e.message} - the start may still have reached the agent: if its session starts, Longhall attaches it to order #${r.id} by itself. Check the order before starting it again.` : e.message;
      this.db.updateOrder(r.id, { error: `${e.code || 'ERROR'}: ${msg}` });
      this.event(r.id, 'start_failed', actor, { error: e.message, attempt, maybeStarted: maybe });
      this.audit(actor, 'orders.start', r.id, { attempt }, false, e.message, r.machine);
      this.emit(r.id);
      if (e instanceof HttpError) throw new HttpError(e.status, e.code, msg, e.data);
      throw e;
    } finally { this.starting.delete(r.id); }
    const to: OrderStatus = res.started && res.promptSent ? 'in_progress' : 'waiting';
    const extra = {
      session_id: res.sessionId, session_cwd: res.cwd || null, worktree: res.worktree?.root || null, model: r.model || res.model || null,
      effort: r.effort || res.effort || null, started_at: new Date().toISOString(), seen_working: 0, last_state: null, error: null,
    };
    this.lastObs.delete(r.id);
    this.setStatus(r, to, actor, attempt > 1 ? 'restarted' : 'started', {
      sessionId: res.sessionId, tmux: res.tmux?.session, cwd: res.cwd, worktree: res.worktree?.root || null, roleMode: res.roleMode,
      model: res.model, effort: res.effort, started: res.started, promptSent: res.promptSent, notes: res.notes, attempt,
      ...(to === 'waiting' ? { reason: res.needsTrust ? 'Claude asks whether to trust the directory' : 'the brief did not reach the session - check the session' } : {}),
    }, extra);
    this.audit(actor, 'orders.start', r.id, { attempt, sessionId: res.sessionId }, true, undefined, r.machine, res.sessionId);
    return { order: orderView(this.db.order(r.id)), session: { sessionId: res.sessionId, tmux: res.tmux, cwd: res.cwd, worktree: res.worktree, started: res.started, promptSent: res.promptSent, notes: res.notes } };
  }

  /**
   * Restart: a running session -> restart from the recipe (same conversation); 0.26.17: an ended Claude Code session
   * Longhall started -> its conversation resumed in a new tmux session (agents with `resume-ended`); none, or nothing to
   * resume (no transcript, the directory gone) -> a new session with the brief.
   */
  async restart(id: number, actor: string): Promise<any> {
    const r = this.row(id);
    if (r.status === 'new') return this.start(id, actor);
    let resumeNote: string | null = null;
    if (r.session_id) {
      const node: any = this.sessionNode(r);
      const live = !!(node && node.pid && node.state !== 'ended');
      const resumable = !live && !!node && !!node.managed && !node.adopted && (node.tool || 'claude') === 'claude'
        && !!this.hub.machines.get(r.machine)?.conn.info?.features?.includes('resume-ended');
      if (live || resumable) {
        let res: any = null;
        try { res = await this.hub.call({ actor }, r.machine, 'sessions.restart', { sessionId: r.session_id, changes: {} }); }
        catch (e: any) { if (!resumable || e?.status !== 409 || e?.code !== 'STATE') throw e; resumeNote = e.message; }
        if (res) {
          this.lastObs.delete(r.id);
          this.setStatus(r, 'in_progress', actor, 'session_restarted', { sessionId: r.session_id, started: res.started, ...(resumable ? { resumed: true } : {}) });
          this.audit(actor, 'orders.restart', r.id, { mode: resumable ? 'resume-ended' : 'resume' }, true, undefined, r.machine, r.session_id);
          return { order: orderView(this.db.order(r.id)), session: res };
        }
      }
    }
    const attempts = this.db.orderEvents(r.id).filter(e => e.type === 'started' || e.type === 'restarted').length;
    this.event(r.id, 'new_session', actor, { previousSessionId: r.session_id, ...(resumeNote ? { notResumed: resumeNote } : {}) });
    return this.start(id, actor, attempts + 1);
  }

  /** Cancel / close: optionally ends the session (managed only) and removes a clean worktree. */
  async finish(id: number, to: 'done' | 'cancelled', actor: string, opts: { killSession?: boolean; note?: string } = {}): Promise<any> {
    const r = this.row(id);
    let kill: any = null;
    const killSession = opts.killSession ?? true;
    this.finishing.add(r.id);
    try {
      if (killSession && r.session_id) {
        const node = this.sessionNode(r);
        if (node && node.managed && (node.pid || node.state !== 'ended' || r.worktree)) {
          try { kill = await this.hub.call({ actor }, r.machine, 'sessions.kill', { sessionId: r.session_id }); }
          catch (e: any) { kill = { ok: false, error: e.message }; }
        }
      }
      // always a fresh usage snapshot (the one taken on the move to review may be outdated)
      if (r.session_id) await this.snapshotUsage(r, actor).catch(() => {});
      const cur = this.db.order(r.id);
      r.status = cur?.status ?? r.status;
      this.setStatus(r, to, actor, to === 'done' ? 'closed' : 'cancelled', { note: opts.note, killSession, kill: kill ? { ok: kill.ok !== false, worktree: kill.worktree ?? null, error: kill.error } : null });
      this.audit(actor, to === 'done' ? 'orders.close' : 'orders.cancel', r.id, { killSession, note: opts.note }, true, undefined, r.machine, r.session_id);
      return { order: orderView(this.db.order(r.id)), kill };
    } finally {
      this.finishing.delete(r.id);
      this.lastObs.delete(r.id);
    }
  }

  /** Routine: maximum runtime exceeded - session interrupted (Escape), order marked and moved to "waiting". */
  async markTimeout(id: number, actor: string, minutes: number): Promise<{ interrupted: boolean; error?: string }> {
    const r = this.row(id);
    let interrupted = false, error: string | undefined;
    if (r.session_id) {
      try { await this.hub.call({ actor }, r.machine, 'sessions.interrupt', { sessionId: r.session_id }); interrupted = true; }
      catch (e: any) { error = e.message; }
    }
    const msg = `routine maximum runtime exceeded (${minutes} min) - ${interrupted ? 'session interrupted' : `could not interrupt the session: ${error}`}`;
    this.db.updateOrder(r.id, { timeout_at: new Date().toISOString(), error: msg });
    this.lastObs.delete(r.id);
    if (r.status !== 'waiting') this.setStatus(r, 'waiting', actor, 'timeout', { minutes, interrupted, error });
    else { this.event(r.id, 'timeout', actor, { minutes, interrupted, error }); this.emit(r.id); }
    this.audit(actor, 'orders.timeout', r.id, { minutes, interrupted }, true, error, r.machine, r.session_id);
    return { interrupted, error };
  }

  /**
   * 0.22.0: a routine order whose limit reached the routine's stop threshold: the session's turn is interrupted (the
   * session stays open), the order waits for the user with the reason in `error`. Once per order: a second call after
   * the `limit_stop` event is a no-op (`already: true`), so a user who continues the session is not stopped again.
   */
  async markLimitStop(id: number, actor: string, text: string): Promise<{ interrupted: boolean; error?: string; already?: boolean }> {
    const r = this.row(id);
    if (this.db.orderEvents(r.id).some(e => e.type === 'limit_stop')) return { interrupted: false, already: true };
    let interrupted = false, error: string | undefined;
    if (r.session_id) {
      try { await this.hub.call({ actor }, r.machine, 'sessions.interrupt', { sessionId: r.session_id }); interrupted = true; }
      catch (e: any) { error = e.message; }
    }
    const msg = `${text} - ${interrupted ? 'turn interrupted, session left open' : `could not interrupt the session: ${error}`}`;
    this.db.updateOrder(r.id, { error: msg });
    this.lastObs.delete(r.id);
    if (r.status !== 'waiting') this.setStatus(r, 'waiting', actor, 'limit_stop', { text, interrupted, error });
    else { this.event(r.id, 'limit_stop', actor, { text, interrupted, error }); this.emit(r.id); }
    this.audit(actor, 'orders.limit_stop', r.id, { text, interrupted }, true, error, r.machine, r.session_id);
    return { interrupted, error };
  }

  async usageOf(id: number, actor: string) {
    const r = this.row(id);
    if (!r.session_id) return { orderId: r.id, usage: null };
    const u = await this.snapshotUsage(r, actor);
    return { orderId: r.id, sessionId: r.session_id, usage: u };
  }

  private async snapshotUsage(r: any, actor: string) {
    const u: any = await this.usage.session(r.machine, r.session_id, actor);
    const snap = u.tool === 'codex' ? { tool: 'codex', codexTokens: u.codex?.total ?? null, messages: u.messages, at: new Date().toISOString() } : { lu: u.lu, usd: u.usd, pctWeekLu: u.pctWeekLu, pctWeekUsd: u.pctWeekUsd, messages: u.messages, tokens: u.tokens, subagentsLu: u.subagents?.lu ?? 0, calibration: u.calibration?.source, at: new Date().toISOString() };
    this.db.updateOrder(r.id, { usage: JSON.stringify(snap) });
    this.emit(r.id);
    return snap;
  }

  // ---------- automatic transitions ----------

  /** 0.16.11: a live session on the order's machine started for this order (its recipe carries the order number). */
  private orderSessionOnMachine(r: any): any | null {
    const m = this.hub.machines.get(r.machine);
    if (!m) return null;
    const node = this.hub.machineNode(m);
    if (!node || node.status !== 'online') return null;
    for (const d of node.dirs || []) for (const s of d.sessions || []) if (s.state !== 'ended' && String(s.orderId ?? '') === String(r.id)) return s;
    return null;
  }

  /** Attaches a session that was started for the order although its start call failed (or a retry found it). */
  private adoptSession(r: any, s: any, actor: string) {
    const extra = {
      session_id: s.sessionId, session_cwd: s.cwd || null, worktree: s.recipe?.worktreeInfo?.root || null, model: r.model || s.configuredModel || s.model || null,
      effort: r.effort || s.effort || null, started_at: new Date().toISOString(), seen_working: 0, last_state: null, error: null,
    };
    this.lastObs.delete(r.id);
    this.setStatus(r, 'in_progress', actor, 'started', { sessionId: s.sessionId, tmux: s.tmux?.session, cwd: s.cwd, worktree: extra.worktree, adopted: true,
      note: 'the session was started for this order although the start call failed (the answer was lost); found by its order number and attached' }, extra);
    this.audit(actor, 'orders.start', r.id, { adopted: true, sessionId: s.sessionId }, true, undefined, r.machine, s.sessionId);
    return { order: orderView(this.db.order(r.id)), session: { sessionId: s.sessionId, tmux: s.tmux, cwd: s.cwd, worktree: s.recipe?.worktreeInfo ?? null, started: true, promptSent: null, notes: ['attached: the session already existed'] } };
  }

  private sessionNode(r: any) {
    const m = this.hub.machines.get(r.machine);
    return m ? findSessionNode(this.hub.machineNode(m), r.session_id) : null;
  }

  private async onMachine(node: MachineNode) {
    if (node.status !== 'online' || node.stale) return;
    // 0.16.11: a start whose answer was lost (agent ping timeout, 503) but whose session is running: attach it
    for (const o of this.db.unstartedOrders()) {
      if (o.machine !== node.name || this.starting.has(o.id)) continue;
      let found: any = null;
      for (const d of node.dirs || []) for (const s of d.sessions || []) if (!found && s.state !== 'ended' && String(s.orderId ?? '') === String(o.id)) found = s;
      if (!found) continue;
      this.starting.add(o.id);
      void this.hub.call({ actor: 'longhall' }, o.machine, 'sessions.get', { sessionId: found.sessionId }).catch(() => null)
        .then(full => { const cur = this.db.order(o.id); if (cur && cur.status === 'new' && !cur.session_id) this.adoptSession(cur, { ...found, recipe: full?.recipe ?? null }, 'longhall'); })
        .catch(() => {}).finally(() => this.starting.delete(o.id));
    }
    const orders = this.db.activeOrders().filter(o => o.machine === node.name);
    for (const o of orders) {
      if (this.finishing.has(o.id)) continue;
      const s = findSessionNode(node, o.session_id);
      const state = s ? s.state : 'ended';
      const pending = s ? s.pending : 0;
      const dialog = !!s?.dialog;
      // key includes the last hook event: a fast turn (UserPromptSubmit -> Stop between two polls) changes the event
      // time even though the state before and after is "idle"
      const key = `${state}|${pending}|${dialog ? s!.dialog.id : ''}|${s?.lastEvent || ''}|${s?.eventAt || ''}`;
      if (this.lastObs.get(o.id) === key) continue;
      this.lastObs.set(o.id, key);
      const ev = { dialog, lastEvent: s?.lastEvent ?? null, eventAt: s?.eventAt ?? null };
      const prev = this.busy.get(o.id) || Promise.resolve();
      const next = prev.then(() => this.observe(o.id, state, pending, ev)).catch(() => {});
      this.busy.set(o.id, next);
    }
  }

  /** One observed state change of an order session (queued per order). */
  async observe(id: number, state: string, pending: number, ev: { dialog?: boolean; lastEvent?: string | null; eventAt?: string | null } = {}) {
    const r = this.db.order(id);
    if (!r || !TRACKED.includes(r.status) || this.finishing.has(r.id)) return;
    // proof of work from hooks: UserPromptSubmit or Stop after the order started ("working" may have passed between polls)
    const afterStart = !!(ev.eventAt && r.started_at && Date.parse(ev.eventAt) >= Date.parse(r.started_at));
    const hookWorked = afterStart && (ev.lastEvent === 'UserPromptSubmit' || ev.lastEvent === 'Stop' || ev.lastEvent === 'PermissionRequest');
    if ((state === 'working' || hookWorked) && !r.seen_working) { this.db.updateOrder(r.id, { seen_working: 1 }); r.seen_working = 1; }
    this.db.updateOrder(r.id, { last_state: state });
    let report: string | null = null;
    let lastText: string | null = null;
    let ended = false;
    if (state === 'idle' || state === 'waiting' || state === 'ended') {
      try {
        const role = r.role ? (this.rolesCache.get(r.machine)?.roles || []).find((x: any) => x.name === r.role) : null;
        const h = await this.hub.call({ actor: 'longhall' }, r.machine, 'sessions.history', { sessionId: r.session_id, limit: 80 });
        ({ report, lastText, ended } = findReport(h.entries || [], role?.reportMarker || '## Report'));
      } catch {}
    }
    if (this.finishing.has(r.id)) return;
    const turnEnded = (afterStart && ev.lastEvent === 'Stop') || (ended && lastText !== null);
    const t = autoTransition(r.status, { state, pending, report, seenWorking: !!r.seen_working, turnEnded, dialog: !!ev.dialog });
    if (report && report !== r.result) this.db.updateOrder(r.id, { result: report, result_at: new Date().toISOString() });
    if (!t) { this.emit(r.id); return; }
    // usage snapshot before the status change: whoever sees "review" already sees the order usage
    if (t.status === 'review') await this.snapshotUsage(r, 'longhall').catch(() => {});
    this.setStatus(r, t.status, 'longhall', 'auto', { reason: t.reason, sessionState: state, pending, ...(t.status === 'waiting' && lastText ? { lastText: lastText.slice(0, 500) } : {}) });
    if (t.status !== 'review' && state === 'ended') await this.snapshotUsage(r, 'longhall').catch(() => {});
  }
}

export function findSessionNode(node: MachineNode, sid: string) {
  for (const d of node.dirs) { const s = d.sessions.find(x => x.sessionId === sid); if (s) return s; }
  return null;
}

function safeJson(s: string) { try { return JSON.parse(s); } catch { return s; } }
