// Longhall routine scheduler: every routineTickMs checks schedules (cron in the routine's time zone), applies policies
// (concurrency, running order, weekly limit threshold) and creates an order from the template (createdBy "routine")
// that starts right away. Enforces the maximum runtime (session interrupt + order marked), ends the session after the
// report (closeSession option) and records the outcome of every run (routine_runs).
// 0.15.0 (routines v2): a session routine starts a normal Longhall session instead of an order (the prompt file from
// an armory as the first message, permission rules, optionally skip-permissions - the only caller allowed to set them,
// see hub SCHEDULER), follows it to the end of its first turn, stores usage and the last answer, and ends it.
// 0.15.1: the routine's environment for the session and deterministic pre / post shell steps around it
// (`routines.exec`, also scheduler-only): pre gates the run (exit 3 = not due), post delivers (PDF, e-mail, stamp).
import type { Db } from './db.mjs';
import { Hub, HttpError, SCHEDULER, routineStepsAvailable, MANAGE_ROUTINES_OFF } from './hub.mjs';
import type { OrderService } from './ordersvc.mjs';
import { findSessionNode } from './ordersvc.mjs';
import type { LimitsService, LimitReading } from './limits.mjs';
import type { UsageService } from './usagesvc.mjs';
import type { ArmoryService } from './armory/armorysvc.mjs';
import type { MachineNode } from './tree.mjs';
import { DEFAULT_LIMIT_ID } from '../../agent/src/limits/model.mjs';
import type { Notifier } from './notify.mjs';
import type { ClaudeAuthService } from './claudeauth.mjs';
import { findReport } from './orders.mjs';
import { parseResetUse, resetUseDue, dueTick, missedTick, tickLabel, CATCHUP_DELAY_MS, evaluatePolicies, overRuntime, routineRow, routineView, RoutineError, RoutineInput, RoutineTemplate, RoutineSession, RESULT_LABEL, runEnd, runSummary, runUsage, runSessionName, sha256, ageOverdue, cronPreview, RunObservation,
  DEFAULT_STEP_TIMEOUT_MIN, StepRecord, RunSteps, parseSteps, stepOk, preDecision, postDue, stepText, runEnv, needsSteps,
  DeliverRecord, deliverHeader, deliverText, DELIVER_TEXT_MAX,
  RoutineApproval, parseApproval, surfaceOf, surfaceWidening, definitionDiff, mergeSessionPatch, HIDDEN,
  LimitRule, RuleReading, LimitRetry, limitRulesOf, ruleLabel, blockingRules, stoppingRule, parseLimitRetry, retryNextTry } from './routines.mjs';
import { systemTimeZone } from './config.mjs';

/** session run results that are final failures (notified) */
const RUN_FAILURES = ['timeout', 'start_failed', 'ended', 'pre_failed', 'post_failed', 'auth_expired', 'stopped_limit', 'deliver_failed'];
/** 0.22.0: how often a limit with a stop rule is refreshed (in the background) while a run of the routine runs */
const STOP_FRESH_MS = 5 * 60e3;
/** where a limit reading came from, as reasons show it ("statusline mac", "test override"); null = no reading */
const sourceText = (l: LimitReading) => (l.source === 'override' ? 'test override' : l.source !== 'none' ? `${l.source} ${l.machine || ''}`.trim() : null);
/** how long "run now" waits for a run with a pre step before answering "running" (cron never waits for it) */
const PRE_WAIT_MS = 15e3;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const RUNNING = ['in_progress', 'waiting'];

export class RoutineService {
  private timer: NodeJS.Timeout | null = null;
  private inflight = new Map<number, number>(); // routineId -> number of starts in flight
  private ticking = false;
  /** 0.17.2: when the one catch-up pass after a start runs (null = done / never started) */
  private catchUpAt: number | null = null;
  private orderStatus = new Map<number, string>();
  /** 0.15.0 session runs: per-run queue, last observation key, runs being finished */
  private runBusy = new Map<number, Promise<void>>();
  private runObs = new Map<number, string>();
  private finishingRuns = new Set<number>();
  /**
   * 0.15.1: runs in a step phase - 'start' (pre step, prompt, sessions.create) or 'post' (the post step after the
   * session ended). The runtime guard and the session observer leave them alone; a step phase lives in memory only, so
   * after a server restart the stored step records decide (a post step is never started twice).
   */
  private stepping = new Map<number, 'start' | 'post'>();
  /**
   * 0.22.0 stop at a limit: runs being stopped now (the observer may not finish them as `ok` meanwhile), runs and
   * orders a stop was attempted for (once each), and when each stop limit was last refreshed in the background.
   */
  private limitStops = new Set<number>();
  private limitStopTried = new Set<number>();
  private orderLimitStopTried = new Set<number>();
  private stopFreshAt = new Map<string, number>();
  /** 0.26.15: the last fresh limit read of a routine's run before the reset */
  private resetFreshAt = new Map<number, number>();
  /** 0.15.0: per-session usage and the armory service (prompt files); set by the server after construction */
  usage: UsageService | null = null;
  armory: ArmoryService | null = null;
  /** 0.17.1: Claude Code login of the machines - a logged-out machine gives the run "auth_expired" before the session */
  claudeAuth: ClaudeAuthService | null = null;
  /** 0.29.0: sends a routine's message to a session (WorkerService.deliverFromRoutine); set by the server */
  deliver: ((actor: string, machine: string, sessionId: string, text: string, kind: string) => Promise<any>) | null = null;
  log: (m: string) => void = () => {};

  constructor(private db: Db, private hub: Hub, private orders: OrderService, private limits: LimitsService, private notifier: Notifier | null, private tickMs = 10e3, public tz = systemTimeZone()) {}

  start() {
    this.catchUpAt = Date.now() + CATCHUP_DELAY_MS;
    this.timer = setInterval(() => this.tick().catch(e => this.log(`routines: ${e.message}`)), this.tickMs);
    this.timer.unref?.();
    this.hub.on('event', (ev: any) => {
      if (ev.type === 'order' && ev.order?.routineId) this.onOrder(ev.order).catch(() => {});
      if (ev.type === 'machine' && ev.machine) this.onMachine(ev.machine).catch(e => this.log(`routines: ${e.message}`));
    });
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  private wrap<T>(f: () => T): T {
    try { return f(); } catch (e: any) { if (e instanceof RoutineError) throw new HttpError(e.code === 'FORBIDDEN' ? 400 : 400, e.code, e.message); throw e; }
  }

  // ---------- read ----------

  row(idOrName: number | string): any {
    const r = typeof idOrName === 'number' || /^\d+$/.test(String(idOrName)) ? this.db.routine(Number(idOrName)) : this.db.routineByName(String(idOrName));
    if (!r) throw new HttpError(404, 'NOT_FOUND', `no routine ${idOrName}`);
    return r;
  }

  private stats(r: any) {
    const since = new Date(Date.now() - 7 * 86400e3).toISOString();
    const st: Record<string, number> = {};
    for (const x of this.db.routineRunStats(r.id, since)) st[x.result] = x.n;
    if (r.session) {
      // session routine: running runs and the usage stored on each run
      let lu = 0, usd = 0, pct = 0, withUsage = 0;
      for (const x of this.db.routineRunsSince(r.id, since)) {
        if (!x.usage) continue;
        try { const u = JSON.parse(x.usage); lu += u.lu || 0; usd += u.usd || 0; pct += u.pctWeekLu || 0; withUsage++; } catch {}
      }
      return { runs7d: st, running: this.db.runningRoutineRuns(r.id).length, usage7d: { orders: withUsage, runs: withUsage, lu, usd, pctWeek: pct, pctPerRun: withUsage ? pct / withUsage : null } };
    }
    const running = this.db.routineOrders(r.id, RUNNING).length;
    let lu = 0, usd = 0, pct = 0, withUsage = 0;
    for (const o of this.db.routineOrders(r.id)) {
      if (!o.usage || Date.parse(o.created_at) < Date.parse(since)) continue;
      try { const u = JSON.parse(o.usage); lu += u.lu || 0; usd += u.usd || 0; pct += u.pctWeekLu || 0; withUsage++; } catch {}
    }
    return { runs7d: st, running, usage7d: { orders: withUsage, lu, usd, pctWeek: pct, pctPerRun: withUsage ? pct / withUsage : null } };
  }

  list() { return this.db.routines().map(r => routineView(r, this.stats(r), this.tz)!); }
  /** 0.29.8: routines with changes awaiting the user's approval (the panel's count; the rule of the view's `approval`). */
  awaitingCount() { return this.db.routines().filter(r => parseApproval(r.approval)).length; }

  get(idOrName: number | string) {
    const r = this.row(idOrName);
    const json = (t: string | null) => { if (!t) return null; try { return JSON.parse(t); } catch { return null; } };
    const runs = this.db.routineRuns(r.id, 50).map(x => ({
      id: x.id, at: x.at, trigger: x.trigger, result: x.result, resultLabel: RESULT_LABEL[x.result] || x.result, reason: x.reason, orderId: x.order_id, outcome: x.outcome, outcomeAt: x.outcome_at,
      // 0.15.0 session runs
      machine: x.machine ?? null, sessionId: x.session_id ?? null, startedAt: x.started_at ?? null, endedAt: x.ended_at ?? null,
      promptSha: x.prompt_sha ?? null, promptSource: x.prompt_source ?? null, usage: json(x.usage), summary: x.summary ?? null,
      // 0.15.1 pre / post steps (exit code, duration, output tail)
      steps: x.steps ? { pre: parseSteps(x.steps).pre ?? null, post: parseSteps(x.steps).post ?? null, deliver: parseSteps(x.steps).deliver ?? null } : null,
    }));
    const orders = this.db.routineOrders(r.id).slice(0, 20).map(o => ({ id: o.id, title: o.title, status: o.status, sessionId: o.session_id, createdAt: o.created_at, usage: o.usage ? JSON.parse(o.usage) : null, error: o.error }));
    return { ...routineView(r, this.stats(r), this.tz)!, runs, orders };
  }

  // ---------- write ----------

  /**
   * 0.16.26: create / update / delete by the dispatcher (a `service:` actor) - only with the user's switch "Dispatcher:
   * manage routines" (off by default). The other limits: never skip-permissions (nor any change of a routine that has
   * it), no dontAsk / bypassPermissions, a routine created by the user changed only with `confirm` (the user agreed),
   * delete always with `confirm`; steps, allow rules and environment the dispatcher adds or changes wait for the user's
   * approval in the panel (`approval`, runs are skipped until then). Every change is audited with a diff.
   */
  private dispatcher(actor: string): boolean {
    if (!actor.startsWith('service:')) return false;
    if (!this.hub.dispatcherSettings().manageRoutines) throw new HttpError(403, 'FORBIDDEN', MANAGE_ROUTINES_OFF);
    return true;
  }
  private static skips(r: any) { try { return !!(r.session && JSON.parse(r.session).skipPermissions); } catch { return false; } }
  private static ownedByDispatcher(r: any) { return String(r.created_by || '').startsWith('service:'); }

  private checkServiceDef(row: Record<string, any>) {
    if (row.template && row.template !== 'null') {
      const t = JSON.parse(row.template);
      if (!['default', 'manual', 'acceptEdits', 'plan', 'auto'].includes(t.permissionMode || 'default')) throw new HttpError(403, 'FORBIDDEN', `the dispatcher may create routines only in modes default, acceptEdits, plan or auto (template.permissionMode ${t.permissionMode})`);
    }
    if (row.session) {
      const s: RoutineSession = JSON.parse(row.session);
      if (s.skipPermissions) throw new HttpError(403, 'FORBIDDEN', 'skip-permissions is set by the user in the panel only');
      for (const [k, v] of Object.entries(s.env || {})) if (v === HIDDEN) throw new HttpError(400, 'PARAMS', `session.env.${k}: give a value ("${HIDDEN}" only keeps a value in an update)`);
      for (const k of ['pre', 'post'] as const) if (s[k] === HIDDEN) throw new HttpError(400, 'PARAMS', `session.${k}: shell commands ("${HIDDEN}" only keeps a step in an update)`);
    }
  }

  /** The approval state after a dispatcher write: pending when the new surface widens the one the user approved. */
  private approvalAfter(cur: any | null, nextSession: string | null | undefined, actor: string): { approval: RoutineApproval | null; changed: boolean } {
    const pending = cur ? parseApproval(cur.approval) : null;
    const curSurface = cur?.session ? surfaceOf(JSON.parse(cur.session)) : null;
    // the surface the user approved: the pending change's `before`, or (nothing pending) the routine as it is
    const approved = pending ? pending.before : cur ? curSurface : null;
    const next = nextSession === undefined ? (cur?.session ?? null) : nextSession;
    const nextSurface = next && next !== 'null' ? surfaceOf(JSON.parse(next)) : null;
    const fields = surfaceWidening(approved, nextSurface);
    if (!fields.length) return { approval: null, changed: !!pending };
    // the surface did not change in this write (e.g. only the schedule): the pending change stays as the user saw it
    if (pending && JSON.stringify(curSurface) === JSON.stringify(nextSurface)) return { approval: pending, changed: false };
    return { approval: { pending: true, changedAt: new Date().toISOString(), changedBy: actor, fields, before: approved }, changed: true };
  }

  private notifyApproval(id: number, name: string, a: RoutineApproval) {
    this.notifier?.notify({ kind: 'proposal', key: `routine-approval:${id}:${a.changedAt}`, title: `Routine ${name}: the dispatcher's changes await your approval`,
      body: `Changed: ${a.fields.join(', ')}. Runs are skipped until you approve them in the panel.`, url: `#/routines/${id}` });
  }

  /** A preview of a write (dryRun): the normalized definition, the diff, the schedule, what needs approval or confirm. */
  private previewOf(cur: any | null, row: Record<string, any>, approval: RoutineApproval | null, needsConfirm: boolean) {
    const merged = { ...(cur || { id: null, enabled: 1, created_at: new Date().toISOString(), created_by: null }), ...row };
    const view = routineView(merged, {}, this.tz)!;
    return {
      preview: true, routine: view, diff: definitionDiff(cur ? routineView(cur, {}, this.tz) : null, view),
      schedule: cronPreview(merged.cron, merged.tz || this.tz, 5),
      approvalNeeded: approval ? approval.fields : [], needsConfirm,
    };
  }

  async create(i: RoutineInput, actor: string, o: { confirm?: boolean; dryRun?: boolean; promptContent?: unknown } = {}) {
    const svc = this.dispatcher(actor);
    const row = this.wrap(() => routineRow(i));
    if (svc) this.checkServiceDef(row);
    this.checkDef(row, actor);
    if (this.db.routineByName(row.name)) throw new HttpError(409, 'EXISTS', `routine ${row.name} already exists`);
    if (o.promptContent !== undefined && !row.session) throw new HttpError(400, 'PARAMS', 'promptContent: only a session routine has a prompt file');
    const ap = svc ? this.approvalAfter(null, row.session, actor).approval : null;
    if (o.dryRun) return this.previewOf(null, { ...row, tz: row.tz || this.tz, created_by: svc ? actor : 'user', approval: ap ? JSON.stringify(ap) : null }, ap, false);
    const id = this.db.insertRoutine({ ...row, tz: this.tz, ...(row.tz ? { tz: row.tz } : {}), created_by: actor.startsWith('web:') ? 'user' : actor, actor, ...(ap ? { approval: JSON.stringify(ap) } : {}) });
    const view = routineView(this.db.routine(id), {}, this.tz);
    this.db.audit({ actor, method: 'routines.create', params: { id, name: row.name, cron: row.cron, diff: definitionDiff(null, view), approval: ap?.fields ?? null }, ok: true });
    if (ap) this.notifyApproval(id, row.name, ap);
    const promptResult = o.promptContent !== undefined ? await this.writePrompt(id, o.promptContent, actor).catch((e: any) => ({ ok: false, error: e.message })) : undefined;
    this.emit(id);
    return { routine: this.get(id), ...(promptResult ? { prompt: promptResult } : {}) };
  }

  async update(idOrName: number | string, patch0: Partial<RoutineInput>, actor: string, o: { confirm?: boolean; dryRun?: boolean; promptContent?: unknown } = {}) {
    const r = this.row(idOrName);
    const svc = this.dispatcher(actor);
    let patch: any = patch0;
    if (svc) {
      if (RoutineService.skips(r)) throw new HttpError(403, 'FORBIDDEN', `routine ${r.name} skips permissions - only the user changes it, in the panel`);
      // partial definitions: merged over the current session / template ([hidden] keeps an environment value or a step)
      patch = { ...patch0 };
      if (patch.session && typeof patch.session === 'object' && r.session) patch.session = this.wrap(() => mergeSessionPatch(JSON.parse(r.session), patch0.session));
      if (patch.template && typeof patch.template === 'object' && r.template && r.template !== 'null' && !r.session) patch.template = { ...JSON.parse(r.template), ...patch0.template };
    }
    const row = this.wrap(() => routineRow(patch, true, r.name, r));
    // a session update without a prompt path keeps the routine's current file (not the default of a new name)
    if (row.session && r.session && !(patch.session as any)?.prompt?.path) {
      const cur = JSON.parse(r.session), nxt = JSON.parse(row.session);
      if (cur.prompt?.armory === nxt.prompt.armory) { nxt.prompt.path = cur.prompt.path; row.session = JSON.stringify(nxt); }
    }
    if (svc) this.checkServiceDef(row);
    this.checkDef(row, actor);
    if (row.name && row.name !== r.name && this.db.routineByName(row.name)) throw new HttpError(409, 'EXISTS', `routine ${row.name} already exists`);
    if (o.promptContent !== undefined && !(row.session || (r.session && row.session !== null))) throw new HttpError(400, 'PARAMS', 'promptContent: only a session routine has a prompt file');
    const needsConfirm = svc && !RoutineService.ownedByDispatcher(r);
    let ap: { approval: RoutineApproval | null; changed: boolean } | null = null;
    if (svc) ap = this.approvalAfter(r, row.session, actor);
    else if (row.session === null && parseApproval(r.approval)) ap = { approval: null, changed: true }; // turned into an order routine: nothing left to approve
    if (o.dryRun) return this.previewOf(r, { ...row, ...(ap ? { approval: ap.approval ? JSON.stringify(ap.approval) : null } : {}) }, ap?.approval ?? parseApproval(r.approval), needsConfirm && !o.confirm);
    if (needsConfirm && !o.confirm) throw new HttpError(409, 'NEEDS_CONFIRM', `routine ${r.name} was created by the user: change it only after the user explicitly agreed to this change, then repeat the call with confirm=true`);
    const before = routineView(r, {}, this.tz);
    // schedule change or enable: ticks before the change are not caught up (updated_at = new boundary)
    this.db.updateRoutine(r.id, { ...row, ...(ap?.changed ? { approval: ap.approval ? JSON.stringify(ap.approval) : null } : {}) });
    const after = routineView(this.db.routine(r.id), {}, this.tz);
    this.db.audit({ actor, method: 'routines.update', params: { id: r.id, name: r.name, fields: Object.keys(row), diff: definitionDiff(before, after), ...(svc ? { confirm: !!o.confirm } : {}), ...(ap?.changed ? { approval: ap.approval?.fields ?? 'cleared' } : {}) }, ok: true });
    if (ap?.changed && ap.approval) this.notifyApproval(r.id, after!.name, ap.approval);
    const promptResult = o.promptContent !== undefined ? await this.writePrompt(r.id, o.promptContent, actor).catch((e: any) => ({ ok: false, error: e.message })) : undefined;
    this.emit(r.id);
    return { routine: this.get(r.id), ...(promptResult ? { prompt: promptResult } : {}) };
  }

  /** enable / disable (panel, and a service token with the orders scope regardless of "manage routines", as before). */
  setEnabled(idOrName: number | string, enabled: boolean, actor: string) {
    const r = this.row(idOrName);
    if (!!r.enabled !== enabled) {
      this.db.updateRoutine(r.id, { enabled: enabled ? 1 : 0 });
      this.db.audit({ actor, method: 'routines.update', params: { id: r.id, name: r.name, fields: ['enabled'], diff: { enabled: { was: !!r.enabled, now: enabled } } }, ok: true });
      this.emit(r.id);
    }
    return this.get(r.id);
  }

  remove(idOrName: number | string, actor: string, o: { confirm?: boolean; dryRun?: boolean } = {}) {
    const r = this.row(idOrName);
    if (this.dispatcher(actor)) {
      if (RoutineService.skips(r)) throw new HttpError(403, 'FORBIDDEN', `routine ${r.name} skips permissions - only the user deletes it, in the panel`);
      if (!o.confirm) throw new HttpError(409, 'NEEDS_CONFIRM', `deleting routine ${r.name} (and its run history) needs the user's explicit agreement - then repeat with confirm=true`);
    }
    const running = this.db.routineOrders(r.id, RUNNING).length + this.db.runningRoutineRuns(r.id).length;
    this.db.deleteRoutine(r.id);
    this.db.audit({ actor, method: 'routines.delete', params: { id: r.id, name: r.name, running, definition: definitionDiff(routineView(r, {}, this.tz), null) }, ok: true });
    this.hub.emit('event', { type: 'routine.removed', id: r.id });
    return { ok: true, id: r.id, name: r.name, runningOrders: running };
  }

  /**
   * 0.16.26: the user approves the dispatcher's pending changes (panel only). `changedAt` = the version the user looked
   * at: a newer dispatcher change in between is refused (409), so the user never approves something unseen.
   */
  approve(idOrName: number | string, actor: string, changedAt?: unknown) {
    const r = this.row(idOrName);
    const a = parseApproval(r.approval);
    if (!a) return this.get(r.id);
    if (changedAt !== undefined && changedAt !== null && changedAt !== a.changedAt) throw new HttpError(409, 'CHANGED', `the dispatcher changed routine ${r.name} again (${a.changedAt}) - review the current changes and approve again`);
    this.db.updateRoutine(r.id, { approval: null }, false);
    const s = r.session ? surfaceOf(JSON.parse(r.session)) : null;
    this.db.audit({ actor, method: 'routines.approve', params: { id: r.id, name: r.name, fields: a.fields, changedAt: a.changedAt, changedBy: a.changedBy, pre: s?.pre ? sha256(s.pre).slice(0, 12) : null, post: s?.post ? sha256(s.post).slice(0, 12) : null, allowedTools: s?.allowedTools ?? [], envKeys: Object.keys(s?.env || {}) }, ok: true });
    this.emit(r.id);
    return this.get(r.id);
  }

  private checkDef(row: Record<string, any>, actor: string) {
    if (row.template && row.template !== 'null') this.hub.get(JSON.parse(row.template).machine);
    if (row.session) {
      const s: RoutineSession = JSON.parse(row.session);
      this.hub.get(s.machine);
      // defense in depth: skip-permissions is never a service's decision
      if (s.skipPermissions && (actor.startsWith('service:') || actor.startsWith('routine:'))) throw new HttpError(403, 'FORBIDDEN', 'skip-permissions is set by the user in the panel only');
      if (this.armory) this.armory.ref(s.prompt.armory);
    }
  }

  private emit(id: number) {
    const r = this.db.routine(id);
    if (r) this.hub.emit('event', { type: 'routine', routine: routineView(r, this.stats(r), this.tz) });
  }

  // ---------- prompt files (0.15.0) ----------

  private sessionOf(r: any): RoutineSession {
    if (!r.session) throw new HttpError(400, 'PARAMS', `routine ${r.name} creates orders - it has no prompt file`);
    return JSON.parse(r.session);
  }

  private armoryOnline(armoryName: string): { online: boolean; node: string | null } {
    const ref = this.armory!.ref(armoryName);
    if (!ref.node) return { online: true, node: null };
    const m = this.hub.machines.get(ref.node);
    return { online: !!m && m.conn.status === 'online', node: ref.node };
  }

  private snapshot(r: any, content: string) {
    const patch = { prompt_content: content, prompt_sha: sha256(content), prompt_read_at: new Date().toISOString() };
    this.db.updateRoutine(r.id, patch, false);
    return patch;
  }

  /**
   * The prompt of a run: the armory file when the armory's node is online (the snapshot is refreshed), else - or when
   * the read fails - the last snapshot. Throws when there is neither.
   */
  async promptFor(r: any, actor: string): Promise<{ content: string; sha: string; source: 'file' | 'snapshot'; readAt: string; node: string | null; online: boolean; error: string | null }> {
    const s = this.sessionOf(r);
    if (!this.armory) throw new HttpError(500, 'INTERNAL', 'armory service not attached');
    const { online, node } = this.armoryOnline(s.prompt.armory);
    let error: string | null = online ? null : `armory node ${node} is offline`;
    if (online) {
      try {
        const f: any = await this.armory.readFile(s.prompt.armory, s.prompt.path!, actor);
        const content = f.encoding === 'base64' ? Buffer.from(f.content, 'base64').toString('utf8') : String(f.content);
        const snap = this.snapshot(r, content);
        return { content, sha: snap.prompt_sha, source: 'file', readAt: snap.prompt_read_at, node, online, error: null };
      } catch (e: any) { error = `${s.prompt.armory}:${s.prompt.path}: ${e.message}`; }
    }
    const cur = this.db.routine(r.id);
    if (cur?.prompt_content != null && cur.prompt_content !== '') return { content: cur.prompt_content, sha: cur.prompt_sha || sha256(cur.prompt_content), source: 'snapshot', readAt: cur.prompt_read_at, node, online, error };
    throw new HttpError(online ? 404 : 503, online ? 'NOT_FOUND' : 'OFFLINE', `no prompt: ${error} and no snapshot yet`);
  }

  /** GET /api/routines/:id/prompt - the file (fresh when possible) or the snapshot, with where it came from. */
  async readPrompt(idOrName: number | string, actor: string) {
    const r = this.row(idOrName);
    const s = this.sessionOf(r);
    const base = { armory: s.prompt.armory, path: s.prompt.path };
    try {
      const p = await this.promptFor(r, actor);
      this.emit(r.id);
      return { ...base, ...p, exists: true };
    } catch (e: any) {
      if (e instanceof HttpError && (e.code === 'NOT_FOUND' || e.code === 'OFFLINE')) {
        const { online, node } = this.armoryOnline(s.prompt.armory);
        return { ...base, content: '', sha: null, source: null, readAt: null, node, online, exists: false, error: e.message };
      }
      throw e;
    }
  }

  /** POST /api/routines/:id/prompt {content} - writes the armory file (auto-commit as the armory says) and the snapshot. */
  async writePrompt(idOrName: number | string, content: unknown, actor: string) {
    const r = this.row(idOrName);
    const s = this.sessionOf(r);
    if (typeof content !== 'string' || !content.trim()) throw new HttpError(400, 'PARAMS', 'content: the prompt text (markdown)');
    if (content.length > 100000) throw new HttpError(400, 'PARAMS', 'content: up to 100000 characters');
    if (!this.armory) throw new HttpError(500, 'INTERNAL', 'armory service not attached');
    const res = await this.armory.writeFile(s.prompt.armory, s.prompt.path!, content, actor, { summary: `Routine ${r.name}: prompt ${s.prompt.path}` });
    const snap = this.snapshot(r, content);
    this.db.audit({ actor, method: 'routines.prompt', params: { id: r.id, name: r.name, armory: s.prompt.armory, path: s.prompt.path, bytes: Buffer.byteLength(content), sha: snap.prompt_sha }, ok: true });
    this.emit(r.id);
    return { ok: true, armory: s.prompt.armory, path: s.prompt.path, sha: snap.prompt_sha, readAt: snap.prompt_read_at, commit: res.commit ?? null };
  }

  /** Schedule preview for the panel (description and the next runs). */
  preview(cron: string, tz?: string | null) { return { tz: tz || this.tz, ...cronPreview(cron, tz || this.tz, 5) }; }

  // ---------- running ----------

  /** Run now (from the panel or MCP): the same policies as cron; also works for a disabled routine. */
  async runNow(idOrName: number | string, actor: string) {
    const r = this.row(idOrName);
    return this.fire(r, 'manual', actor);
  }

  /** `extra` (0.17.2): a note for the run's reason, e.g. that this run catches up a tick missed during a restart */
  private async fire(r: any, trigger: 'cron' | 'manual' | 'reset', actor: string, extra: string | null = null) {
    const with_ = (a?: string | null) => [extra, a].filter(Boolean).join('; ') || null;
    // 0.16.26: the dispatcher's steps, allow rules or environment not approved by the user yet - no run
    const ap = parseApproval(r.approval);
    if (ap) return this.skip(r, trigger, actor, 'skipped_unapproved', with_(`waiting for the user's approval in the panel - the dispatcher changed: ${ap.fields.join(', ')}`)!);
    if (r.session) return this.fireSession(r, trigger, actor, extra);
    const running = this.db.routineOrders(r.id, RUNNING).length + (this.inflight.get(r.id) || 0);
    const { lim, rules, limits } = await this.readLimits(r);
    const d = evaluatePolicies(r, { running, limitPct: lim.pct, rules });
    const now = new Date().toISOString();
    if (!d.run) {
      const runId = this.db.addRoutineRun({ routineId: r.id, trigger, result: d.result, reason: with_(d.reason), data: { limit: lim, limits } });
      this.db.updateRoutine(r.id, { last_run_at: now, last_result: d.result }, false);
      this.db.audit({ actor, method: 'routines.run', params: { id: r.id, name: r.name, trigger }, ok: true, result: { result: d.result, reason: d.reason } });
      this.log(`routine ${r.name}: ${d.result} (${d.reason})`);
      this.emit(r.id);
      return { runId, result: d.result, reason: d.reason, orderId: null };
    }
    const t: RoutineTemplate = JSON.parse(r.template);
    this.inflight.set(r.id, (this.inflight.get(r.id) || 0) + 1);
    let orderId: number | null = null;
    try {
      // 0.24.0: a routine's order runs on the routine's profile, the default one when it has none (never the active one)
      const o = this.orders.create({ ...t, profile: t.profile || 'default', test: !!r.test, links: [] } as any, `routine:${r.name}`, 'routine', { routineId: r.id });
      orderId = o.id;
      const runId = this.db.addRoutineRun({ routineId: r.id, trigger, result: 'started', reason: with_(d.note), orderId: o.id, data: { limit: lim, limits, by: actor } });
      this.db.updateRoutine(r.id, { last_run_at: now, last_result: 'started', last_order_id: o.id }, false);
      this.emit(r.id);
      try {
        await this.orders.start(o.id, `routine:${r.name}`);
        this.db.audit({ actor, method: 'routines.run', params: { id: r.id, name: r.name, trigger }, ok: true, result: { result: 'started', orderId: o.id } });
        this.log(`routine ${r.name}: order #${o.id} started (${trigger})`);
        return { runId, result: 'started', reason: d.note || null, orderId: o.id };
      } catch (e: any) {
        this.db.setRunOutcome(runId, 'start_failed');
        this.db.updateRoutine(r.id, { last_result: 'failed' }, false);
        this.db.audit({ actor, method: 'routines.run', params: { id: r.id, name: r.name, trigger }, ok: false, error: e.message });
        this.notifier?.notify({ kind: 'failure', key: `routine-run:${runId}`, title: `Routine ${r.name}: start failed`, body: `Order #${o.id} did not start: ${e.message}`, url: `#/o/${o.id}` });
        this.emit(r.id);
        return { runId, result: 'failed', reason: e.message, orderId: o.id };
      }
    } catch (e: any) {
      if (orderId !== null) throw e;
      const runId = this.db.addRoutineRun({ routineId: r.id, trigger, result: 'failed', reason: e.message });
      this.db.updateRoutine(r.id, { last_run_at: now, last_result: 'failed' }, false);
      this.notifier?.notify({ kind: 'failure', key: `routine-run:${runId}`, title: `Routine ${r.name}: error`, body: e.message, url: '#/routines' });
      this.emit(r.id);
      return { runId, result: 'failed', reason: e.message, orderId: null };
    } finally {
      const n = (this.inflight.get(r.id) || 1) - 1;
      if (n <= 0) this.inflight.delete(r.id); else this.inflight.set(r.id, n);
    }
  }

  /**
   * 0.22.0: the readings of every effective limit rule (fresh, one after another) for a start decision: `lim` = the
   * first rule's reading (or the default limit's with no rules, as before) kept as `data.limit`, `limits` = what the
   * run stores as `data.limits`.
   */
  private async readLimits(r: any): Promise<{ lim: LimitReading; rules: RuleReading[]; limits: any[] }> {
    const rules: RuleReading[] = [];
    let first: LimitReading | null = null;
    for (const x of limitRulesOf(r)) {
      const l = await this.limits.fresh(x.limitId);
      first ??= l;
      rules.push({ ...x, pct: l.pct, label: l.label ?? null, source: sourceText(l), resetsAt: l.resetsAt ?? null, at: l.at ?? null } as RuleReading);
    }
    const lim = first ?? await this.limits.fresh(r.limit_rules == null ? (r.limit_id || DEFAULT_LIMIT_ID) : DEFAULT_LIMIT_ID);
    const limits = rules.map((x: any) => ({ limitId: x.limitId, label: x.label || x.limitId, pct: x.pct, skipAtPct: x.skipAtPct, stopAtPct: x.stopAtPct, source: x.source, at: x.at, resetsAt: x.resetsAt }));
    return { lim, rules, limits };
  }

  private skip(r: any, trigger: string, actor: string, result: string, reason: string, data?: any) {
    const runId = this.db.addRoutineRun({ routineId: r.id, trigger, result, reason, data });
    this.db.updateRoutine(r.id, { last_run_at: new Date().toISOString(), last_result: result }, false);
    this.db.audit({ actor, method: 'routines.run', params: { id: r.id, name: r.name, trigger }, ok: true, result: { result, reason } });
    this.log(`routine ${r.name}: ${result} (${reason})`);
    this.emit(r.id);
    return { runId, result, reason, orderId: null, sessionId: null };
  }

  /**
   * 0.15.0: one run of a session routine = a Longhall session on the routine's machine (tmux), the prompt as its first
   * message. Policies as for orders (running = runs in progress); an offline machine is a skip.
   */
  private async fireSession(r: any, trigger: 'cron' | 'manual' | 'reset', actor: string, extra: string | null = null) {
    const with_ = (a?: string | null) => [extra, a].filter(Boolean).join('; ') || null;
    const s: RoutineSession = JSON.parse(r.session);
    const running = this.db.runningRoutineRuns(r.id).length + (this.inflight.get(r.id) || 0);
    const { lim, rules, limits } = await this.readLimits(r);
    const d = evaluatePolicies(r, { unit: 'run', running, limitPct: lim.pct, rules });
    if (!d.run) return this.skip(r, trigger, actor, d.result, with_(d.reason)!, { limit: lim, limits });
    const m = this.hub.machines.get(s.machine);
    if (!m || m.conn.status !== 'online') return this.skip(r, trigger, actor, 'skipped_offline', with_(`machine ${s.machine} is ${m ? m.conn.status : 'not registered'}`)!);
    // 0.15.1: steps and environment need an agent that knows them (an older one would ignore recipe.env)
    const steps = needsSteps(s) ? routineStepsAvailable(m.conn.info) : { available: true, reason: null };
    this.inflight.set(r.id, (this.inflight.get(r.id) || 0) + 1);
    const now = new Date();
    let runId: number | null = null;
    try {
      const runIdNow = this.db.addRoutineRun({ routineId: r.id, trigger, result: 'running', reason: with_(d.note), data: { limit: lim, limits, by: actor } });
      runId = runIdNow;
      this.db.updateRoutineRun(runIdNow, { machine: s.machine, started_at: now.toISOString() });
      this.db.updateRoutine(r.id, { last_run_at: now.toISOString(), last_result: 'running' }, false);
      this.emit(r.id);
      if (!steps.available) { await this.finishRun(runIdNow, 'start_failed', steps.reason, { kill: false }); return { runId: runIdNow, result: 'start_failed', reason: steps.reason, orderId: null, sessionId: null }; }
      this.stepping.set(runIdNow, 'start');
      const chain = this.startRun(r, s, runIdNow, now, trigger, actor, with_(d.note), !!routineStepsAvailable(m.conn.info).available)
        .catch(async (e: any) => { await this.finishRun(runIdNow, 'start_failed', e.message, { kill: false }).catch(() => {}); return { runId: runIdNow, result: 'start_failed', reason: e.message, orderId: null, sessionId: null }; })
        .finally(() => { if (this.stepping.get(runIdNow) === 'start') this.stepping.delete(runIdNow); });
      if (!s.pre) return await chain;
      // a pre step may take up to its timeout: the scheduler never waits for it, "run now" a little
      const res = await Promise.race([chain, sleep(trigger === 'manual' ? PRE_WAIT_MS : 0).then(() => null)]);
      return res ?? { runId: runIdNow, result: 'running', reason: 'pre step running', orderId: null, sessionId: null, machine: s.machine };
    } catch (e: any) {
      if (runId !== null) { await this.finishRun(runId, 'start_failed', e.message, { kill: false }).catch(() => {}); return { runId, result: 'start_failed', reason: e.message, orderId: null, sessionId: null }; }
      throw e;
    } finally {
      const n = (this.inflight.get(r.id) || 1) - 1;
      if (n <= 0) this.inflight.delete(r.id); else this.inflight.set(r.id, n);
    }
  }

  /**
   * The start of a session run after its row exists: the pre step (0.15.1), the prompt, `sessions.create` with the
   * scheduler-only recipe fields. `withEnv` = the agent knows recipe.env (it then gets the LONGHALL_* run variables too).
   */
  private async startRun(r: any, s: RoutineSession, runId: number, now0: Date, trigger: string, actor: string, note: string | null, withEnv: boolean) {
    const tz = r.tz || this.tz;
    // 0.16.11: the run's start as stored with its row - the post step reads it from there; the clock of the caller
    // could differ by a millisecond, and LONGHALL_STARTED_AT of the pre and post steps did not match
    const at = Date.parse(this.db.routineRun(runId)?.at || '');
    const now = Number.isFinite(at) ? new Date(at) : now0;
    if (s.pre) {
      const pre = await this.runStep(r, s, runId, 'pre', runEnv(s, r.name, runId, now.getTime(), tz));
      const v = preDecision(pre);
      if (v !== 'start') {
        const why = v === 'skipped_pre' ? 'not due (pre step exit 3)' : `pre step ${stepText(pre)}`;
        await this.finishRun(runId, v, why, { kill: false });
        return { runId, result: v, reason: why, orderId: null, sessionId: null };
      }
    }
    // 0.17.1: a logged-out Claude Code would wait for /login until the routine's timeout - no session at all instead
    // the gate knows the machine's own login; a routine on another account profile is not stopped by it (0.24.0)
    const loggedOut = this.claudeAuth && !s.profile ? await this.claudeAuth.gate(s.machine) : null;
    if (loggedOut) {
      await this.finishRun(runId, 'auth_expired', loggedOut, { kill: false });
      return { runId, result: 'auth_expired', reason: loggedOut, orderId: null, sessionId: null };
    }
    let prompt;
    try { prompt = await this.promptFor(r, `routine:${r.name}`); }
    catch (e: any) { await this.finishRun(runId, 'start_failed', `prompt: ${e.message}`, { kill: false }); return { runId, result: 'start_failed', reason: e.message, orderId: null, sessionId: null }; }
    this.db.updateRoutineRun(runId, { prompt_sha: prompt.sha, prompt_source: prompt.source, ...(prompt.source === 'snapshot' && prompt.error ? { reason: [note, `snapshot used: ${prompt.error}`].filter(Boolean).join('; ') } : {}) });
    const recipe: any = {
      cwd: s.cwd, name: runSessionName(r.name, now.getTime(), tz), model: s.model || null, effort: s.effort || null,
      permissionMode: s.permissionMode || 'default', remoteControl: false, routine: { id: r.id, name: r.name, runId },
      ...(s.profile ? { profile: s.profile } : {}), // 0.24.0: none = the default profile (the hub never puts the active one into a routine run)
      ...(s.skipPermissions ? { skipPermissions: true } : {}),
      ...(s.allowedTools?.length || s.disallowedTools?.length ? { permissions: { allow: s.allowedTools || [], deny: s.disallowedTools || [] } } : {}),
      ...(withEnv ? { env: runEnv(s, r.name, runId, now.getTime(), tz) } : {}),
    };
    const startedAt = Date.now();
    let res: any;
    try { res = await this.hub.call({ actor: `routine:${r.name}`, scheduler: SCHEDULER }, s.machine, 'sessions.create', { recipe, trust: true, prompt: prompt.content }); }
    catch (e: any) { await this.finishRun(runId, 'start_failed', `${e.code ? `${e.code}: ` : ''}${e.message}`, { kill: false }); return { runId, result: 'start_failed', reason: e.message, orderId: null, sessionId: null }; }
    this.db.updateRoutineRun(runId, { session_id: res.sessionId, started_at: new Date(startedAt).toISOString() });
    if (!res.started || !res.promptSent) {
      const why = !res.started ? (res.needsTrust ? 'Claude asks whether to trust the directory' : res.bypassPrompt ? 'the Bypass Permissions warning could not be answered' : 'the session did not start') : 'the prompt did not reach the session (a dialog may be open)';
      await this.finishRun(runId, 'start_failed', why, { kill: !!r.close_session });
      return { runId, result: 'start_failed', reason: why, orderId: null, sessionId: res.sessionId };
    }
    this.db.audit({ actor, method: 'routines.run', params: { id: r.id, name: r.name, trigger }, ok: true, result: { result: 'running', sessionId: res.sessionId, prompt: `${prompt.source} ${prompt.sha.slice(0, 8)}` } });
    this.log(`routine ${r.name}: run #${runId} started, session ${res.sessionId} on ${s.machine} (${trigger}, prompt from ${prompt.source})`);
    this.emit(r.id);
    return { runId, result: 'running', reason: note, orderId: null, sessionId: res.sessionId, machine: s.machine };
  }

  /**
   * 0.15.1: one pre / post step through the agent (`routines.exec`, scheduler-only). The step's start is stored before
   * the call, so a server restart during a post step can never run it a second time.
   */
  private async runStep(r: any, s: RoutineSession, runId: number, kind: 'pre' | 'post', env: Record<string, string>, summary?: string, runStartMs?: number): Promise<StepRecord & { deliverRead?: any }> {
    const t0 = Date.now();
    const startedAt = new Date(t0).toISOString();
    this.saveSteps(runId, { [kind]: { startedAt } });
    let rec: StepRecord;
    let deliverRead: any;
    // 0.29.0: the post step of a delivery - the agent reads the message file after it (an older agent returns none)
    const deliver = kind === 'post' && s.deliver ? { file: s.deliver.file ?? null, sinceMs: runStartMs ?? t0, maxChars: DELIVER_TEXT_MAX } : null;
    try {
      const x = await this.hub.call({ actor: `routine:${r.name}`, scheduler: SCHEDULER }, s.machine, 'routines.exec', {
        cwd: s.cwd, command: s[kind], env, timeoutSec: (s.stepTimeoutMin || DEFAULT_STEP_TIMEOUT_MIN) * 60,
        routine: { id: r.id, name: r.name, runId }, ...(summary !== undefined ? { summary } : {}), ...(s.profile ? { profile: s.profile } : {}), ...(deliver ? { deliver } : {}),
      });
      rec = { startedAt, endedAt: new Date().toISOString(), exitCode: x.exitCode ?? null, signal: x.signal ?? null, timedOut: !!x.timedOut, ms: x.ms ?? Date.now() - t0, output: String(x.output || '').slice(-8192), truncated: !!x.truncated };
      if (deliver) deliverRead = x.deliver ?? null;
    } catch (e: any) {
      rec = { startedAt, endedAt: new Date().toISOString(), exitCode: null, ms: Date.now() - t0, error: `${e.code ? `${e.code}: ` : ''}${e.message}` };
    }
    this.saveSteps(runId, { [kind]: rec });
    this.log(`routine ${r.name}: run #${runId} ${kind} step ${stepText(rec)}`);
    const cur = this.db.routine(r.id);
    if (cur) this.emit(cur.id);
    return deliver ? { ...rec, deliverRead } : rec;
  }

  /**
   * 0.29.0: sends the message the agent read after a successful post step to the routine's target session. The start
   * is stored first: after a hub restart in the middle the delivery is never repeated (the run ends deliver_failed).
   * Returns the record; `failed` makes the run deliver_failed, `none` (no file) leaves it ok.
   */
  private async deliverRun(r: any, s: RoutineSession, runId: number, read: any): Promise<DeliverRecord> {
    const d = s.deliver!;
    const base: DeliverRecord = { startedAt: new Date().toISOString(), target: `${d.machine}/${d.sessionId}`, kind: d.kind };
    const done = (x: Partial<DeliverRecord>): DeliverRecord => {
      const rec: DeliverRecord = { ...base, ...x, endedAt: new Date().toISOString() };
      this.saveSteps(runId, { deliver: rec });
      this.log(`routine ${r.name}: run #${runId} ${deliverText(rec)}`);
      return rec;
    };
    if (read === null || read === undefined) {
      const info = this.hub.machines.get(s.machine)?.conn.info;
      return done({ status: 'failed', error: `agent ${info?.agentVersion || '(unknown version)'} on ${s.machine} does not read delivery files - upgrade the agent to 0.29.0 or newer` });
    }
    if (read.error) return done({ status: 'failed', path: read.path ?? null, error: read.error });
    if (typeof read.text !== 'string' || !read.text) return done({ status: 'none', path: read.path ?? null, note: read.reason || 'no message file' });
    if (!this.deliver) return done({ status: 'failed', path: read.path ?? null, error: 'delivery is not available on this hub' });
    this.saveSteps(runId, { deliver: { ...base, path: read.path ?? null, chars: read.text.length } });
    const text = `${deliverHeader(r.name, runId, s.machine, d.kind, read.path ?? null)}\n${read.text}`;
    try {
      const res = await this.deliver(`routine:${r.name}`, d.machine, d.sessionId, text, d.kind);
      this.db.audit({ actor: `routine:${r.name}`, machine: d.machine, sessionId: res?.sessionId ?? d.sessionId, method: 'routines.deliver', params: { id: r.id, runId, path: read.path ?? null, chars: read.text.length, kind: d.kind }, ok: true, result: { queued: !!res?.queued, inboxId: res?.inboxId ?? null } });
      return done({ status: res?.queued ? 'queued' : 'ok', path: read.path ?? null, chars: read.text.length, inboxId: res?.inboxId ?? null, note: res?.queued ? (res.reason || null) : null, target: res?.target || base.target });
    } catch (e: any) {
      const error = `${e.code ? `${e.code}: ` : ''}${e.message}`;
      this.db.audit({ actor: `routine:${r.name}`, machine: d.machine, sessionId: d.sessionId, method: 'routines.deliver', params: { id: r.id, runId, path: read.path ?? null, chars: read.text.length, kind: d.kind }, ok: false, error });
      return done({ status: 'failed', path: read.path ?? null, chars: read.text.length, error });
    }
  }

  private saveSteps(runId: number, patch: Partial<RunSteps>) {
    const run = this.db.routineRun(runId);
    if (!run) return;
    this.db.updateRoutineRun(runId, { steps: JSON.stringify({ ...parseSteps(run.steps), ...patch }) });
  }

  /** Machine snapshots: follow the sessions of running runs to the end of their first turn. */
  private async onMachine(node: MachineNode) {
    if (node.status !== 'online' || node.stale) return;
    for (const run of this.db.runningRoutineRuns()) {
      if (run.machine !== node.name || !run.session_id || this.finishingRuns.has(run.id) || this.stepping.get(run.id) === 'post') continue;
      const sn = findSessionNode(node, run.session_id);
      // a session just created may not be in the tree yet - "gone" only counts after a grace period
      if (!sn && Date.now() - Date.parse(run.started_at || run.at) < 120e3) continue;
      const key = sn ? `${sn.state}|${sn.pending}|${sn.dialog ? sn.dialog.id || 1 : ''}|${sn.lastEvent || ''}|${sn.eventAt || ''}` : 'gone';
      if (this.runObs.get(run.id) === key) continue;
      this.runObs.set(run.id, key);
      const obs: RunObservation = sn ? { state: sn.state, pending: sn.pending, dialog: !!sn.dialog, lastEvent: sn.lastEvent, eventAt: sn.eventAt } : { state: null, pending: 0, dialog: false, lastEvent: null, eventAt: null };
      const prev = this.runBusy.get(run.id) || Promise.resolve();
      const next = prev.then(() => this.observeRun(run.id, obs)).catch(e => this.log(`routine run #${run.id}: ${e.message}`));
      this.runBusy.set(run.id, next);
    }
  }

  /** One observed state of a run's session (queued per run). */
  async observeRun(runId: number, obs: RunObservation) {
    const run = this.db.routineRun(runId);
    if (!run || run.result !== 'running' || this.finishingRuns.has(runId) || this.limitStops.has(runId) || this.stepping.get(runId) === 'post') return;
    const startedMs = Date.parse(run.started_at || run.at);
    let end = runEnd(obs, startedMs);
    // idle without a Stop seen after the start (a fast turn between two polls): the transcript decides
    if (end === null && obs.state === 'idle' && !obs.pending && !obs.dialog) {
      try {
        const h = await this.hub.call({ actor: 'longhall' }, run.machine, 'sessions.history', { sessionId: run.session_id, limit: 80 });
        const f = findReport(h.entries || []);
        if (f.ended && f.lastText) end = runEnd({ ...obs, historyEnded: true }, startedMs);
      } catch {}
    }
    if (!end) return;
    const r = this.db.routine(run.routine_id);
    await this.finishRun(runId, end === 'ok' ? 'ok' : 'ended', end === 'ok' ? null : 'the session ended before its first turn finished', { kill: end === 'ok' ? !!r?.close_session : false });
  }

  /**
   * Final state of a session run: usage snapshot and the last answer (from the transcript, before ending the session),
   * result, the routine's last ok time, the session ended when asked, a notification for failures.
   * 0.15.1: when a post step is due (postDue) the run stays `running` while it runs (in the background - this may be
   * called from the scheduler tick) and gets its final result from it.
   */
  async finishRun(runId: number, result: string, reason: string | null, opts: { kill: boolean }, nowMs = Date.now()) {
    if (this.finishingRuns.has(runId) || this.stepping.get(runId) === 'post') return;
    // 0.22.0: a run being stopped at a limit ends as stopped_limit only (not ok from the observer, not a timeout)
    if (this.limitStops.has(runId) && result !== 'stopped_limit') return;
    const run = this.db.routineRun(runId);
    if (!run || run.result !== 'running') return;
    // a post step of this run started before a server restart and may still run on the agent: its timeout decides (tick)
    const st0 = parseSteps(run.steps);
    if (st0.post?.startedAt && !st0.post.endedAt) {
      const r0 = this.db.routine(run.routine_id);
      const sd: RoutineSession | null = r0?.session ? JSON.parse(r0.session) : null;
      if (nowMs - Date.parse(st0.post.startedAt) <= (sd?.stepTimeoutMin || DEFAULT_STEP_TIMEOUT_MIN) * 60e3 + 60e3) return;
    }
    this.finishingRuns.add(runId);
    try {
      const r = this.db.routine(run.routine_id);
      const actor = `routine:${r?.name || run.routine_id}`;
      const patch: Record<string, any> = { ended_at: run.ended_at || new Date().toISOString() };
      let lastText: string | null = null;
      if (run.session_id && run.machine) {
        try {
          const h = await this.hub.call({ actor: 'longhall' }, run.machine, 'sessions.history', { sessionId: run.session_id, limit: 80 });
          lastText = findReport(h.entries || []).lastText || null;
          patch.summary = runSummary(lastText);
        } catch {}
        if (this.usage) { try { patch.usage = JSON.stringify(runUsage(await this.usage.session(run.machine, run.session_id, actor))); } catch {} }
      }
      const s: RoutineSession | null = r?.session ? JSON.parse(r.session) : null;
      const steps = parseSteps(run.steps);
      // 0.29.0: a delivery began and the hub restarted before its outcome was stored - the message may have gone out
      const lostDelivery = !!(steps.deliver?.startedAt && !steps.deliver.endedAt);
      if (lostDelivery) {
        reason = [reason, `the delivery to ${steps.deliver!.target} started at ${steps.deliver!.startedAt} but its outcome was lost (server restart) - not repeated`].filter(Boolean).join('; ');
        result = 'deliver_failed';
        steps.deliver = { ...steps.deliver!, endedAt: new Date().toISOString(), status: 'failed', error: 'outcome lost in a server restart - not repeated' };
        patch.steps = JSON.stringify(steps);
      }
      let post = !lostDelivery && !!s && postDue(s, steps, result);
      // a post step that already started for this run (the server restarted during it) is never started again: it
      // may have delivered already (e-mail) - the run fails visibly instead
      if (post && steps.post?.startedAt) {
        post = false;
        reason = [reason, `the post step started at ${steps.post.startedAt} but its result was lost (server restart) - not repeated`].filter(Boolean).join('; ');
        result = 'post_failed';
      }
      this.db.updateRoutineRun(runId, post ? { ...patch, steps: JSON.stringify({ ...steps, session: { result, reason } }) } : patch);
      this.runObs.delete(runId);
      if (r && opts.kill && run.session_id && run.machine) {
        try { await this.hub.call({ actor }, run.machine, 'sessions.kill', { sessionId: run.session_id }); this.log(`routine ${r.name}: run #${runId} ${result}, session ended`); }
        catch (e: any) { this.log(`routine ${r.name}: ending session of run #${runId}: ${e.message}`); }
      }
      if (post && r && s) {
        this.stepping.set(runId, 'post');
        const tz = r.tz || this.tz;
        const startedMs = Date.parse(run.at);
        const env = runEnv(s, r.name, runId, startedMs, tz, { LONGHALL_RESULT: result, LONGHALL_SESSION_ID: run.session_id || '' });
        const res = result, why = reason;
        this.runStep(r, s, runId, 'post', env, lastText ?? '', startedMs)
          .then(async rec => {
            if (!stepOk(rec)) return this.settleRun(runId, 'post_failed', [why, `post step ${stepText(rec)}`].filter(Boolean).join('; '));
            // 0.29.0: the message of a successful post step goes to the routine's target session
            if (s.deliver) {
              const d = await this.deliverRun(r, s, runId, rec.deliverRead);
              if (d.status === 'failed') return this.settleRun(runId, 'deliver_failed', [why, deliverText(d)].filter(Boolean).join('; '));
            }
            this.settleRun(runId, res, why);
          })
          .catch(e => this.settleRun(runId, 'post_failed', [why, `post step: ${e.message}`].filter(Boolean).join('; ')))
          .finally(() => { if (this.stepping.get(runId) === 'post') this.stepping.delete(runId); });
        this.emit(r.id);
        return;
      }
      this.settleRun(runId, result, reason);
    } finally { this.finishingRuns.delete(runId); }
  }

  /** The final result of a run: stored, the routine's last result and last ok time, a notification for failures. */
  private settleRun(runId: number, result: string, reason: string | null) {
    const run = this.db.routineRun(runId);
    if (!run || run.result !== 'running') return;
    const at = new Date().toISOString();
    const patch: Record<string, any> = { result, outcome: result, outcome_at: at };
    if (reason) patch.reason = [run.reason, reason].filter(Boolean).join('; ');
    this.db.updateRoutineRun(runId, patch);
    const r = this.db.routine(run.routine_id);
    if (!r) return;
    this.db.updateRoutine(r.id, { last_result: result, ...(result === 'ok' ? { last_ok_at: run.ended_at || at } : {}) }, false);
    if (RUN_FAILURES.includes(result)) {
      this.notifier?.notify({ kind: 'failure', key: `routine-run:${runId}:${result}`, title: `Routine ${r.name}: ${RESULT_LABEL[result] || result}`, body: patch.reason || reason || RESULT_LABEL[result] || result, url: run.session_id && run.machine ? `#/s/${encodeURIComponent(run.machine)}/${encodeURIComponent(run.session_id)}` : `#/routines/${r.id}` });
    }
    this.emit(r.id);
  }

  /** maxRuntimeMin exceeded: interrupt (Escape), a moment for the turn to stop, then end the session; result timeout. */
  private async timeoutRun(r: any, run: any) {
    if (this.finishingRuns.has(run.id)) return;
    let note = '';
    if (run.session_id && run.machine) {
      try { await this.hub.call({ actor: `routine:${r.name}` }, run.machine, 'sessions.interrupt', { sessionId: run.session_id }); await sleep(this.tickMs < 1000 ? 10 : 2000); }
      catch (e: any) { note = ` (interrupt failed: ${e.message})`; }
    }
    await this.finishRun(run.id, 'timeout', `maximum runtime exceeded (${r.max_runtime_min} min)${note}`, { kill: true });
  }

  /**
   * 0.22.0: a limit reached a stop threshold of the routine: interrupt the turn (as timeoutRun does), a moment for it to
   * stop, then the result stopped_limit. The session is never ended (even with closeSession). Attempted once per run.
   */
  private async stopRunAtLimit(r: any, run: any, hit: RuleReading) {
    if (this.finishingRuns.has(run.id) || this.limitStops.has(run.id) || this.limitStopTried.has(run.id)) return;
    this.limitStopTried.add(run.id);
    this.limitStops.add(run.id);
    try {
      let how = 'turn interrupted';
      if (run.session_id && run.machine) {
        try { await this.hub.call({ actor: `routine:${r.name}` }, run.machine, 'sessions.interrupt', { sessionId: run.session_id }); await sleep(this.tickMs < 1000 ? 10 : 2000); }
        catch (e: any) { how = `interrupt failed: ${e.message}`; }
      }
      const reason = `${ruleLabel(hit)} ${hit.pct}% >= stop threshold ${hit.stopAtPct}%${hit.source ? ` (${hit.source})` : ''} - ${how}, session left open`;
      this.log(`routine ${r.name}: run #${run.id} ${reason}`);
      await this.finishRun(run.id, 'stopped_limit', reason, { kill: false });
    } finally { this.limitStops.delete(run.id); }
  }

  /** 0.22.0: the current readings of the stop rules (synchronous, no probe) and the first rule whose stop threshold is reached. */
  private stopHit(rules: LimitRule[]): RuleReading | null {
    return stoppingRule(rules.map(x => { const l = this.limits.current(x.limitId); return { ...x, pct: l.pct, label: l.label ?? null, source: sourceText(l), resetsAt: l.resetsAt ?? null }; }));
  }

  /** 0.22.0: keeps the stop limits fresh while runs are going - a background refresh per limit at most every 5 minutes, never awaited. */
  private refreshStopLimits(rules: LimitRule[], nowMs: number) {
    for (const x of rules) {
      const last = this.stopFreshAt.get(x.limitId);
      if (last !== undefined && nowMs >= last && nowMs - last < STOP_FRESH_MS) continue;
      this.stopFreshAt.set(x.limitId, nowMs);
      void this.limits.fresh(x.limitId).catch(() => {});
    }
  }

  /**
   * 0.22.0: a cron run skipped at a limit, with limitRetryHours: the retry waits in `routines.limit_retry` (persisted)
   * until the limits allow a start, at most until the window ends. `until` = the window of a retry that was skipped again.
   */
  private armRetry(r: any, tick: { tickMs: number; key: string }, runId: number | null, nowMs: number, until: number | null) {
    const cur = this.db.routine(r.id);
    if (!cur?.limit_retry_hours || !cur.enabled) return;
    const end = until ?? tick.tickMs + cur.limit_retry_hours * 3600e3;
    if (nowMs > end) return;
    let resets: (string | null)[] = [];
    try {
      const data = runId !== null ? JSON.parse(this.db.routineRun(runId)?.data || 'null') : null;
      resets = blockingRules((data?.limits || []) as RuleReading[]).map(x => x.resetsAt ?? null);
    } catch {}
    const p: LimitRetry = { tickMs: tick.tickMs, key: tick.key, until: end, nextTryMs: retryNextTry(nowMs, resets), updatedAt: cur.updated_at ?? null };
    this.db.updateRoutine(r.id, { limit_retry: JSON.stringify(p) }, false);
    this.log(`routine ${r.name}: the ${tickLabel(p.tickMs, cur.tz || this.tz)} run will be retried when the limit allows it (until ${new Date(end).toISOString()})`);
    this.emit(r.id);
  }

  private dropRetry(r: any, why: string) {
    this.db.updateRoutine(r.id, { limit_retry: null }, false);
    this.log(`routine ${r.name}: pending retry dropped (${why})`);
    this.emit(r.id);
  }

  /** 0.22.0: one check of a pending retry (no new tick due in this pass). */
  private async retryTick(r: any, nowMs: number) {
    const p = parseLimitRetry(r.limit_retry);
    if (!p) return this.dropRetry(r, 'unreadable');
    if (nowMs > p.until) return this.dropRetry(r, 'the retry window ended');
    if ((p.updatedAt ?? null) !== (r.updated_at ?? null)) return this.dropRetry(r, 'the routine was changed');
    if (!r.limit_retry_hours) return this.dropRetry(r, 'retry turned off');
    if (nowMs < p.nextTryMs) return;
    const { rules } = await this.readLimits(r);
    const block = blockingRules(rules);
    if (block.length) {
      this.db.updateRoutine(r.id, { limit_retry: JSON.stringify({ ...p, nextTryMs: retryNextTry(nowMs, block.map(x => x.resetsAt ?? null)) }) }, false);
      return;
    }
    this.db.updateRoutine(r.id, { limit_retry: null }, false);
    const note = `retry of the ${tickLabel(p.tickMs, r.tz || this.tz)} run skipped at the limit`;
    this.log(`routine ${r.name}: ${note}`);
    const res: any = await this.fire({ ...r, limit_retry: null }, 'cron', `routine:${r.name}`, note);
    if (res?.result === 'skipped_limit') this.armRetry(r, p, res.runId ?? null, nowMs, p.until);
  }

  /**
   * 0.26.15 (owner, 6.12): use what is left before the reset - one run per limit window when the limit resets within
   * the routine's hours and its use is below the threshold. The cached reading decides first; a fresh one (at most every
   * 5 minutes per routine) confirms before the run. The window is marked even when the policies skip the run, so a busy
   * routine is not retried on every pass.
   */
  private async resetUseTick(r: any, nowMs: number) {
    const ru = parseResetUse(r.reset_use);
    if (!ru) return;
    if (!resetUseDue(ru, this.limits.current(ru.limitId), nowMs, r.reset_use_key)) return;
    const last = this.resetFreshAt.get(r.id);
    if (last !== undefined && nowMs >= last && nowMs - last < 5 * 60e3) return;
    this.resetFreshAt.set(r.id, nowMs);
    const due = resetUseDue(ru, await this.limits.fresh(ru.limitId), nowMs, r.reset_use_key);
    if (!due) return;
    this.resetFreshAt.delete(r.id);
    this.db.updateRoutine(r.id, { reset_use_key: due.key }, false);
    this.log(`routine ${r.name}: ${due.note}`);
    await this.fire({ ...r, reset_use_key: due.key }, 'reset', `routine:${r.name}`, due.note);
  }

  /** One scheduler pass: cron ticks and the maximum runtime guard. */
  async tick(nowMs = Date.now()) {
    if (this.ticking) return;
    this.ticking = true;
    // 0.17.2: once, a minute after the scheduler started (agents restarted by the same deploy are back by then)
    const catchUp = this.catchUpAt !== null && nowMs >= this.catchUpAt;
    if (catchUp) this.catchUpAt = null;
    try {
      for (const r of this.db.routines()) {
        if (r.enabled) {
          let due: { tickMs: number; key: string } | null = null;
          let extra: string | null = null;
          try {
            due = r.cron ? dueTick(r.cron, nowMs, r.last_tick_key, Date.parse(r.updated_at), r.tz || this.tz) : null;
            if (!due && catchUp && r.cron) {
              const last = this.db.routineRuns(r.id, 1)[0];
              due = missedTick(r.cron, nowMs, Date.parse(r.updated_at), last ? Date.parse(last.at) : null, r.tz || this.tz);
              if (due) { extra = `catching up the ${tickLabel(due.tickMs, r.tz || this.tz)} run missed while the server restarted`; this.log(`routine ${r.name}: ${extra}`); }
            }
          } catch (e: any) { this.log(`routine ${r.name}: bad cron ${e.message}`); }
          if (due) {
            // 0.22.0: a new tick replaces a pending retry
            this.db.updateRoutine(r.id, { last_tick_key: due.key, ...(r.limit_retry ? { limit_retry: null } : {}) }, false);
            const res: any = await this.fire({ ...r, last_tick_key: due.key, limit_retry: null }, 'cron', `routine:${r.name}`, extra).catch(e => { this.log(`routine ${r.name}: ${e.message}`); return null; });
            if (res?.result === 'skipped_limit' && r.limit_retry_hours) this.armRetry(r, due, res.runId ?? null, nowMs, null);
          } else if (r.limit_retry) await this.retryTick(r, nowMs).catch(e => this.log(`routine ${r.name}: retry: ${e.message}`));
          if (!due && r.reset_use) await this.resetUseTick(r, nowMs).catch(e => this.log(`routine ${r.name}: before the reset: ${e.message}`));
        } else if (r.limit_retry) this.dropRetry(r, 'the routine is disabled');
        const stopRules = limitRulesOf(r).filter(x => x.stopAtPct !== null);
        if (r.session) {
          // 0.15.0 session runs: maximum runtime, the max-age alarm; 0.22.0: the stop at a limit
          const runningRuns = this.db.runningRoutineRuns(r.id);
          if (stopRules.length && runningRuns.length) this.refreshStopLimits(stopRules, nowMs);
          for (const run of runningRuns) {
            // 0.15.1: a run in its pre / post step is guarded by the step's own timeout
            if (this.stepping.has(run.id) || this.limitStops.has(run.id)) continue;
            const st = Date.parse(run.started_at || run.at);
            const steps = parseSteps(run.steps);
            const sess: RoutineSession = JSON.parse(r.session);
            const stepMs = (sess.stepTimeoutMin || DEFAULT_STEP_TIMEOUT_MIN) * 60e3 + 60e3;
            // a pre step whose result was lost (server restart): failed once its timeout has surely passed (until then
            // the agent may still run it, so the next run waits)
            if (!run.session_id && steps.pre?.startedAt && !steps.pre.endedAt) { if (nowMs - Date.parse(steps.pre.startedAt) > stepMs) await this.finishRun(run.id, 'pre_failed', 'the pre step started but its result was lost (server restart)', { kill: false }); }
            // a post step whose result was lost: once its timeout has passed the run is finished as post_failed (finishRun),
            // never re-run
            else if (steps.post?.startedAt && !steps.post.endedAt) { if (nowMs - Date.parse(steps.post.startedAt) > stepMs) await this.finishRun(run.id, steps.session?.result || 'ok', steps.session?.reason || null, { kill: false }, nowMs); }
            else if (r.max_runtime_min && nowMs - st > r.max_runtime_min * 60e3) await this.timeoutRun(r, run).catch(e => this.log(`routine ${r.name}: timeout of run #${run.id}: ${e.message}`));
            // 0.22.0: a limit at or above a stop threshold - the turn is interrupted, the session stays open
            else if (run.session_id && stopRules.length && !this.limitStopTried.has(run.id)) {
              const hit = this.stopHit(stopRules);
              if (hit) await this.stopRunAtLimit(r, run, hit).catch(e => this.log(`routine ${r.name}: limit stop of run #${run.id}: ${e.message}`));
            }
            // a start that never got a session (server restart during sessions.create) - closed after 10 minutes
            else if (!run.session_id && nowMs - Date.parse(steps.pre?.endedAt || run.started_at || run.at) > 10 * 60e3) await this.finishRun(run.id, 'start_failed', 'no session was recorded for this run', { kill: false });
          }
          const age = ageOverdue(r, nowMs);
          if (age?.overdue) {
            this.notifier?.notify({ kind: 'failure', key: `routine-age:${r.id}:${age.sinceIso}`, title: `Routine ${r.name}: no successful run for ${Math.floor(age.hours)} h`, body: `No successful run since ${age.sinceIso} (max age ${r.max_age_hours} h). Last result: ${RESULT_LABEL[r.last_result] || r.last_result || 'none'}.`, url: `#/routines/${r.id}` });
          }
        } else {
          if (r.max_runtime_min) {
            for (const o of this.db.routineOrders(r.id, RUNNING)) {
              if (!overRuntime(o, r.max_runtime_min, nowMs)) continue;
              const res = await this.orders.markTimeout(o.id, `routine:${r.name}`, r.max_runtime_min).catch((e: any) => ({ interrupted: false, error: e.message }));
              const run = this.db.runByOrder(o.id);
              if (run) this.db.setRunOutcome(run.id, 'timeout');
              this.notifier?.notify({ kind: 'failure', key: `order-timeout:${o.id}`, title: `Routine ${r.name}: runtime exceeded`, body: `Order #${o.id} ran longer than ${r.max_runtime_min} min - ${res.interrupted ? 'session interrupted' : `interrupt failed: ${res.error}`}.`, url: `#/o/${o.id}` });
              this.emit(r.id);
            }
          }
          // 0.22.0: a limit at or above a stop threshold - the order's turn is interrupted (once per order), the order waits
          if (stopRules.length) {
            const os = this.db.routineOrders(r.id, RUNNING);
            if (os.length) this.refreshStopLimits(stopRules, nowMs);
            for (const o of os) {
              if (!o.session_id || o.timeout_at || this.orderLimitStopTried.has(o.id)) continue;
              const run = this.db.runByOrder(o.id);
              if (run?.outcome === 'stopped_limit') continue;
              const hit = this.stopHit(stopRules);
              if (!hit) break;
              this.orderLimitStopTried.add(o.id);
              const text = `${ruleLabel(hit)} ${hit.pct}% >= stop threshold ${hit.stopAtPct}%${hit.source ? ` (${hit.source})` : ''}`;
              const res: { interrupted: boolean; error?: string; already?: boolean } = await this.orders.markLimitStop(o.id, `routine:${r.name}`, text).catch((e: any) => ({ interrupted: false, error: e.message }));
              if (res.already) continue;
              if (run) this.db.setRunOutcome(run.id, 'stopped_limit');
              this.log(`routine ${r.name}: order #${o.id} ${text}`);
              this.notifier?.notify({ kind: 'failure', key: `order-limit-stop:${o.id}`, title: `Routine ${r.name}: ${RESULT_LABEL.stopped_limit}`, body: `Order #${o.id}: ${text} - ${res.interrupted ? 'turn interrupted, session left open' : `interrupt failed: ${res.error}`}.`, url: `#/o/${o.id}` });
              this.emit(r.id);
            }
          }
        }
      }
    } finally { this.ticking = false; }
  }

  /** Routine order changes: run outcome and ending the session after the report. */
  private async onOrder(o: any) {
    const prev = this.orderStatus.get(o.id);
    this.orderStatus.set(o.id, o.status);
    if (prev === o.status) return;
    const run = this.db.runByOrder(o.id);
    if (run && ['review', 'done', 'cancelled'].includes(o.status) && run.outcome !== 'timeout' && run.outcome !== 'stopped_limit') this.db.setRunOutcome(run.id, o.status);
    const r = this.db.routine(o.routineId);
    if (!r) return;
    if (o.status === 'review' && r.close_session && o.sessionId) {
      try { await this.hub.call({ actor: `routine:${r.name}` }, o.machine, 'sessions.kill', { sessionId: o.sessionId }); this.log(`routine ${r.name}: order #${o.id} - report, session ended`); }
      catch (e: any) { this.log(`routine ${r.name}: ending session of #${o.id}: ${e.message}`); }
    }
    this.emit(r.id);
  }
}
