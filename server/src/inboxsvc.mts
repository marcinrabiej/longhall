// Session inbox (0.16.3): a message for a session whose terminal has an open dialog (a question, a permission or plan
// request) is kept on the hub and delivered automatically once the dialog is closed, in order and at most once.
// Before, `sessions.send` refused it (DIALOG_OPEN) and a report from another session could be lost.
//
// - Queued only for callers that ask for it: service tokens (MCP, CLI through the hub) by default, the panel only with
//   `queue: true`. A message never overtakes earlier queued ones for the same session (FIFO per session).
// - Delivery goes through the normal `sessions.send` path (all guards, the agent's own dialog check): the inbox never
//   answers a dialog. A message sent without `force` waits until the session is idle as well, one with `force` only
//   for the dialog to close.
// - At most once: a row is marked `delivering` before the call. A clear refusal (DIALOG_OPEN, STATE, INPUT, machine
//   offline before the call) puts it back; an outcome that is not known (timeout, the agent disconnected during the
//   call, a hub restart in the middle) marks it `uncertain` and it is never sent again automatically.
// - 0.18.16: messages for the coordinator (Jarl) from other sessions are COLLECTED: never typed
//   into its running turn, delivered after the turn as ONE message listing all of them. `result` waits up to
//   `batchWindowMs` for more reports, `blocker` and `question` go at the end of the turn. A batch that waits
//   longer than `forceAfterMs` behind a turn that does not end is typed into it (a stuck state never loses reports).
// - 0.23.26: `fyi` (for the coordinator or any other session) waits `fyiHoldMs` to be collected with other messages,
//   then reaches the session once its turn has ended; it rides along earlier with any other delivery and joins an
//   active Codex turn, but is never typed into a running Claude turn. 0.23.15 delivered an fyi only together with
//   another message, so one sent to an idle session waited forever.
import { Db } from './db.mjs';
import { Hub, HttpError, serviceText } from './hub.mjs';
import type { Principal } from './http.mjs';
import { coordinatorEligible } from './coordinator.mjs';

export const INBOX_MAX_TEXT = 100_000;
export const REPORT_MAX_TEXT = 800;
const MAX_ATTEMPTS = 5;
const SWEEP_MS = 3000;

export interface InboxCtx { actor: string; service: boolean }

/** Message types for the coordinator (team send `kind`, sessions send `kind`). */
export const MESSAGE_KINDS = ['result', 'blocker', 'question', 'fyi'] as const;
export type MessageKind = typeof MESSAGE_KINDS[number];
export const COORDINATOR_BATCH = 'coordinator';
/** a delivered batch stays below this (the rest goes in the next one) */
const BATCH_MAX_CHARS = 60_000;
const DUPLICATE_MS = 10 * 60e3;
const KIND_ORDER: Record<string, number> = { blocker: 0, question: 1, result: 2, fyi: 3 };

export class InboxService {
  private busy = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private kickTimer: NodeJS.Timeout | null = null;
  /** how long a `result` for the coordinator waits for more reports */
  batchWindowMs = 120_000;
  /** how long an `fyi` waits for other messages before it goes on its own (after the turn) */
  fyiHoldMs = 120_000;
  /** a due batch waiting behind a turn longer than this is typed into the turn */
  forceAfterMs = 15 * 60e3;

  constructor(private db: Db, private hub: Hub, private log: (m: string) => void = () => {}) {
    const stuck = this.db.inboxRecover();
    if (stuck) this.log(`inbox: ${stuck} message(s) were being delivered when the hub stopped - marked uncertain, not resent`);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.sweep(); }, SWEEP_MS);
    this.timer.unref?.();
    // a closed dialog shows up as a state change, a resolved permission or a fresh machine snapshot
    this.hub.on('event', (ev: any) => {
      if (['session.state', 'permission.resolved', 'machine'].includes(ev?.type)) this.kick();
    });
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; if (this.kickTimer) clearTimeout(this.kickTimer); }

  private kick() {
    if (this.kickTimer) return;
    // a sweep that fails (a hub closing under it: database closed) is logged, never an unhandled rejection
    this.kickTimer = setTimeout(() => { this.kickTimer = null; this.sweep().catch(e => this.log(`inbox: sweep failed: ${e?.message || e}`)); }, 400);
    this.kickTimer.unref?.();
  }

  /** A refusal because the session is mid-turn (agent STATE working/permission without force). */
  static busyRefusal(e: any): boolean {
    if (!(e instanceof HttpError) || e.code !== 'STATE') return false;
    const st = e.data?.state;
    return st === 'working' || st === 'permission' || (st === undefined && /mid-turn|is working/i.test(String(e.message || '')));
  }

  /** Whether a send from this caller is queued when the session has an open dialog. */
  static wantsQueue(who: Principal, body: any): boolean {
    if (body?.queue === false) return false;
    if (body?.queue === true) return true;
    return who.kind === 'service' || who.kind === 'token';
  }

  /**
   * POST .../send with the inbox: sent right away when possible; queued (status 202-like `queued: true`) when the
   * terminal has an open dialog or earlier messages for the session are still waiting.
   */
  async send(who: Principal, ctx: InboxCtx, machine: string, sid: string, body: any, call: (params: any) => Promise<any>) {
    if (who.kind === 'service' && body?.kind && typeof body.text === 'string' && body.text.length > REPORT_MAX_TEXT) throw new HttpError(400, 'PARAMS', `Session reports: at most ${REPORT_MAX_TEXT} characters. Use 1–3 short sentences with only the new fact or specific question. Answer only missing facts; do not create an extra report or file. Nothing was sent.`);
    const params = { ...body, sessionId: sid };
    // 0.26.7: checked before queuing too (a queued message is delivered later; refuse it now, not then)
    if (who.kind === 'service' && typeof params.text === 'string') params.text = serviceText(params.text);
    const queue = InboxService.wantsQueue(who, body);
    delete params.queue;
    delete params.queueUntilIdle;
    delete params.kind;
    if (!queue) return call(params);
    if (typeof params.text !== 'string' || (!params.text.length && !params.images?.length)) throw new HttpError(400, 'PARAMS', 'text required');
    if (params.text.length > INBOX_MAX_TEXT) throw new HttpError(400, 'PARAMS', `text: at most ${INBOX_MAX_TEXT} characters`);
    // the canonical session id (name, prefix or the jarl alias resolved); if that fails, the normal path reports it
    let s0: any = null;
    try { s0 = await this.hub.call(ctx, machine, 'sessions.get', { sessionId: sid }); } catch { return call(params); }
    const sessionId: string = s0?.sessionId || sid;
    if (s0?.tool === 'codex' && body.force !== false && body.queueUntilIdle !== true) params.force = true;
    // A panel can accept an Antigravity follow-up without typing into a busy terminal.
    let untilIdle = body?.queueUntilIdle === true;
    // 0.25.8: a phone sends like the panel's composer, the hub choosing the mode from the session (the phone never
    // sets force): Claude Code takes a message during its turn; a Longhall Antigravity session takes it after the
    // current step (agents with agy-steer) or after the turn; Codex adds it to the running turn (above). Anything the
    // session cannot take now (a decision open, earlier messages waiting) waits in this inbox.
    if (who.kind === 'device' && s0) {
      const working = s0.state === 'working';
      if (s0.tool === 'antigravity') {
        if (s0.managed && !s0.adopted && !s0.recipe?.adopted && s0.writable) {
          if (working && this.hub.machines.get(machine)?.conn.info?.features?.includes('agy-steer')) params.force = true;
          else untilIdle = true;
        }
      } else if (s0.tool !== 'codex' && working) params.force = true;
    }
    if (untilIdle) {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { ...params, sessionId });
      if (!s0?.managed || s0?.adopted || s0?.recipe?.adopted || !s0?.writable) throw new HttpError(403, 'READ_ONLY', 'Queue until idle requires a writable Longhall session');
      params.force = false;
      if (s0.state === 'working') return this.enqueue(ctx, machine, sessionId, params, 'the session is working; delivered when the turn ends');
    }
    // earlier messages are waiting: this one goes behind them, after the same checks as a send
    // 0.18.16: a service caller's unforced message for the coordinator is collected with the other reports
    if (who.kind === 'service' && !body.force && !params.images?.length && (s0?.recipe?.role ?? s0?.role) === 'jarl' && this.hub.coordinatorMatches(machine, sessionId)) {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { ...params, sessionId });
      return this.collect(ctx, machine, sessionId, params.text, InboxService.kindOf(body?.kind));
    }
    if (who.kind === 'service' && body.kind === 'fyi') {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { ...params, sessionId });
      return this.collect(ctx, machine, sessionId, params.text, 'fyi', false);
    }
    if (this.db.inboxOpen(machine, sessionId).some(r => r.kind === 'fyi')) {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { ...params, sessionId });
      return this.enqueue(ctx, machine, sessionId, params, 'delivered with the pending informational messages', s0?.dialog ?? null);
    }
    if (this.db.inboxPending(machine, sessionId, Number.MAX_SAFE_INTEGER, true)) {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { ...params, sessionId });
      return this.enqueue(ctx, machine, sessionId, params, 'earlier messages for this session are still waiting', s0?.dialog ?? null);
    }
    try {
      return await call(params);
    } catch (e: any) {
      // 0.18.15: a service or token caller that did not ask for force gets its message queued when the
      // session is mid-turn, instead of 409 STATE - delivered after the turn ends (Claude, Codex, Antigravity), once.
      if ((untilIdle || (!params.force && (who.kind === 'service' || who.kind === 'token' || who.kind === 'device'))) && InboxService.busyRefusal(e)) return this.enqueue(ctx, machine, sessionId, params, 'the session is working; delivered when the turn ends');
      if (e instanceof HttpError && e.code === 'STATE' && e.data?.restarting) return this.enqueue(ctx, machine, sessionId, params, 'Codex is restarting; delivered after resume');
      if (e instanceof HttpError && e.code === 'DIALOG_OPEN') return this.enqueue(ctx, machine, e.data?.sessionId || sessionId, params, 'the session has an open dialog', e.data?.dialog ?? s0?.dialog ?? null);
      throw e;
    }
  }

  /** A message kind from a caller: one of MESSAGE_KINDS, `result` when missing. */
  static kindOf(v: unknown): MessageKind {
    if (v === undefined || v === null || v === '') return 'result';
    if (typeof v !== 'string' || !(MESSAGE_KINDS as readonly string[]).includes(v)) throw new HttpError(400, 'PARAMS', `kind: one of ${MESSAGE_KINDS.join(', ')}`);
    return v as MessageKind;
  }

  /**
   * A message for the coordinator: always kept on the hub and delivered together with the other waiting ones (one
   * turn, one list), never typed into a running turn. See the header for the timing of each kind.
   */
  collect(ctx: InboxCtx, machine: string, sessionId: string, text: string, kind: MessageKind, coordinator = true) {
    if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'PARAMS', 'text required');
    if (text.length > INBOX_MAX_TEXT) throw new HttpError(400, 'PARAMS', `text: at most ${INBOX_MAX_TEXT} characters`);
    // the same report from the same sender is not delivered twice (waiting, or delivered in the last 10 minutes)
    const dup = this.db.inboxDuplicate(machine, sessionId, ctx.actor, text, new Date(Date.now() - DUPLICATE_MS).toISOString());
    if (dup) return { ok: true, queued: dup.status !== 'delivered', collected: true, duplicate: true, inboxId: dup.id, kind: dup.kind || kind, sessionId, reason: dup.status === 'delivered' ? `an identical message was already delivered at ${dup.deliveredAt}` : 'an identical message is already waiting', note: 'Not sent again. Do not resend.' };
    const hold = kind === 'result' ? this.batchWindowMs : kind === 'fyi' ? this.fyiHoldMs : 0;
    const notBefore = new Date(Date.now() + hold).toISOString();
    const reason = kind === 'fyi' ? `fyi: never typed into a running turn; delivered with other messages or within ${Math.round(this.fyiHoldMs / 60e3) || 1} min once the session is idle`
      : kind === 'result' ? `collected for the coordinator: delivered with other reports within ${Math.round(this.batchWindowMs / 60e3) || 1} min`
      : `${kind} for the coordinator: delivered together with other waiting reports; Codex can receive them during its turn`;
    const id = this.db.inboxAdd({ machine, sessionId, text, force: false, submit: true, confirm: false, actor: ctx.actor, service: ctx.service, reason, kind, batch: coordinator ? COORDINATOR_BATCH : 'passive-fyi', notBefore });
    this.db.audit({ actor: ctx.actor, machine, sessionId, method: 'sessions.send.queued', params: { inboxId: id, chars: text.length, kind, batch: COORDINATOR_BATCH }, ok: true });
    this.changed(machine, sessionId);
    this.kick();
    return { ok: true, queued: true, collected: true, inboxId: id, kind, sessionId, reason, note: 'Kept on the hub and delivered together with other messages (once; Codex can receive follow-ups during its turn). Do not send it again.' };
  }

  private enqueue(ctx: InboxCtx, machine: string, sessionId: string, params: any, reason: string, dialog: any = null) {
    const id = this.db.inboxAdd({ machine, sessionId, text: params.text, images: params.images, force: !!params.force, submit: params.submit !== false, actor: ctx.actor, service: ctx.service, reason, confirm: params.confirm === true });
    const position = this.db.inboxPending(machine, sessionId, id);
    this.db.audit({ actor: ctx.actor, machine, sessionId, method: 'sessions.send.queued', params: { inboxId: id, chars: params.text.length, force: !!params.force, reason }, ok: true });
    this.changed(machine, sessionId);
    this.kick();
    return { ok: true, queued: true, inboxId: id, position, sessionId, reason, dialog: dialog ? { kind: dialog.kind ?? null, question: dialog.question ?? null } : null, note: 'The message is kept on the hub and delivered automatically when the session can take it (in order, once). Do not send it again.' };
  }

  list(machine: string, sessionId: string) { return { messages: this.db.inboxList(machine, sessionId) }; }

  /**
   * 0.28.6: /clear gives the conversation a new id in the same process; messages still waiting for the old id move
   * to the new one (before, the next delivery found the old id ended and failed them). Chains end on the last id.
   */
  followClear(machine: string, sessions: { sessionId: string; cleared?: { from?: string | null } | null }[]) {
    const moves = new Map<string, string>();
    for (const s of sessions) if (s.cleared?.from && s.cleared.from !== s.sessionId) moves.set(s.cleared.from, s.sessionId);
    for (const from of moves.keys()) {
      let to = moves.get(from)!;
      for (let i = 0; i < 20 && moves.has(to); i++) to = moves.get(to)!;
      if (to === from) continue;
      const n = this.db.inboxRename(machine, from, to, `the session was cleared (${from.slice(0, 8)} -> ${to.slice(0, 8)}); moved`);
      if (n) { this.log(`inbox: ${n} waiting message(s) followed /clear ${machine}/${from.slice(0, 8)} -> ${to.slice(0, 8)}`); this.changed(machine, from); this.changed(machine, to); this.kick(); }
    }
  }

  /** `own`: a phone withdraws only a message it sent itself (0.25.8). */
  cancel(id: number, actor: string, own = false) {
    const r = this.db.inboxGet(id);
    if (!r || (own && r.actor !== actor)) throw new HttpError(404, 'NOT_FOUND', 'no such queued message');
    if (r.status !== 'queued') throw new HttpError(409, 'STATE', `the message is ${r.status} - only a queued message can be cancelled`);
    this.db.inboxSet(id, { status: 'cancelled', error: `cancelled by ${actor}` });
    this.db.audit({ actor, machine: r.machine, sessionId: r.sessionId, method: 'sessions.send.cancelled', params: { inboxId: id }, ok: true });
    this.changed(r.machine, r.sessionId);
    return { message: this.db.inboxGet(id) };
  }

  /** Delivers the oldest queued message of every session that can take it now (one per session per sweep). */
  async sweep() {
    const sessions = this.db.inboxSessions();
    await Promise.all(sessions.map(x => this.deliverNext(x.machine, x.sessionId)));
  }

  private async deliverNext(machine: string, sessionId: string) {
    const key = `${machine}\u0000${sessionId}`;
    if (this.busy.has(key)) return;
    this.busy.add(key);
    try {
      const open = this.db.inboxOpen(machine, sessionId);
      if (!open.length) return;
      const nowMs = Date.now();
      const plain = open.filter(r => !r.batch);
      const batch = open.filter(r => r.batch);
      let due = batch.some(r => !r.notBefore || Date.parse(r.notBefore) <= nowMs);
      // held messages only: no agent call, except an fyi joining an active Codex turn (seen in the hub snapshot)
      if (!plain.length && !due) {
        const cached = this.hub.machines.get(machine)?.sessions.find((s: any) => s.sessionId === sessionId);
        if (!batch.some(r => r.kind === 'fyi') || cached?.tool !== 'codex' || cached.state !== 'working') return;
      }
      const sys: InboxCtx = { actor: 'longhall:inbox', service: false };
      let s: any;
      try { s = await this.hub.call(sys, machine, 'sessions.get', { sessionId }); }
      catch (e: any) {
        if (e instanceof HttpError && e.code === 'NOT_FOUND') this.gone(machine, sessionId, 'the session no longer exists');
        return; // offline: try again later
      }
      if (!s || s.state === 'ended') { this.gone(machine, sessionId, 'the session has ended'); return; }
      if (s.codex?.restarting || s.dialog || s.state === 'permission' || (s.tool === 'codex' && s.state === 'waiting')) return; // never into an open dialog
      if (s.tool === 'codex' && s.state === 'working' && batch.some(r => r.kind === 'fyi')) due = true;
      const next = plain[0];
      if (next && (next.force || s.state !== 'working')) {
        // Keep the panel user's message and its sender separate from service traffic.
        const rows = next.service ? this.pickBatch([next, ...batch.filter(r => r.kind === 'fyi')]) : [next];
        await this.deliver(machine, sessionId, rows, next.force);
        return;
      }
      if (!due) return;
      // waiting since it became due; an fyi never counts, so an fyi alone is never typed into a running Claude turn
      const dueRows = batch.filter(r => r.kind !== 'fyi' && (!r.notBefore || Date.parse(r.notBefore) <= nowMs));
      const dueSince = Math.min(nowMs, ...dueRows.map(r => r.notBefore ? Date.parse(r.notBefore) : Date.parse(r.createdAt)));
      const overdue = dueRows.length > 0 && nowMs - dueSince >= this.forceAfterMs;
      if (s.state === 'working' && s.tool !== 'codex' && !overdue) return; // collected messages wait for the end of the turn
      await this.deliver(machine, sessionId, this.pickBatch(batch), s.state === 'working');
    } finally { this.busy.delete(key); }
  }

  /** The collected messages that go in one delivery: most urgent first, under BATCH_MAX_CHARS (at least one). */
  private pickBatch(rows: any[]): any[] {
    const sorted = [...rows].sort((a, b) => (KIND_ORDER[a.kind] ?? 2) - (KIND_ORDER[b.kind] ?? 2) || a.id - b.id);
    const out: any[] = [];
    let size = 0;
    for (const r of sorted) { if (out.length && size + r.text.length > BATCH_MAX_CHARS) break; out.push(r); size += r.text.length; }
    return out;
  }

  static batchText(rows: any[]): string {
    if (rows.length === 1) return rows[0].text;
    const fyi = rows.filter(r => r.kind === 'fyi').length;
    const head = `[Longhall: ${rows.length} messages from other sessions, collected by the hub and delivered together - handle them in this one turn${fyi ? `; ${fyi} marked fyi need no action` : ''}]`;
    return [head, ...rows.map((r, i) => `--- ${i + 1}/${rows.length} (${r.kind || 'message'}) ---\n${r.text}`)].join('\n\n');
  }

  /** Delivers one message or one batch with the at-most-once rules of the header. */
  private async deliver(machine: string, sessionId: string, rows: any[], force: boolean) {
    for (const r of rows) this.db.inboxSet(r.id, { status: 'delivering', attempts: r.attempts + 1 });
    this.changed(machine, sessionId);
    const first = rows[0];
    const ctx: InboxCtx = { actor: `${first.actor} (inbox #${rows.map(r => r.id).join(',#')})`, service: first.service };
    const text = InboxService.batchText(rows);
    const label = `#${rows.map(r => r.id).join(',#')}`;
    try {
      const res = await this.hub.call(ctx, machine, 'sessions.send', { sessionId, text, ...(first.images?.length ? { images: first.images } : {}), force, submit: first.submit, ...(first.confirm ? { confirm: true } : {}) });
      for (const r of rows) this.db.inboxSet(r.id, { status: 'delivered', deliveredAt: new Date().toISOString(), error: null, draft: res?.draft ?? null });
      this.log(`inbox: ${label} delivered to ${machine}/${sessionId.slice(0, 8)}${rows.length > 1 ? ` as one message` : ''}`);
    } catch (e: any) {
      const code = e instanceof HttpError ? e.code : 'INTERNAL';
      const msg = String(e?.message || e).slice(0, 1000);
      const notSent = ['DIALOG_OPEN', 'STATE', 'INPUT'].includes(code) || (code === 'OFFLINE' && !/disconnected/.test(msg));
      for (const r of rows) {
        if (notSent) {
          // INPUT = the paste did not complete and the box was cleared: retried a few times, then given up
          const tooMany = code === 'INPUT' && r.attempts + 1 >= MAX_ATTEMPTS;
          this.db.inboxSet(r.id, { status: tooMany ? 'failed' : 'queued', attempts: code === 'INPUT' ? r.attempts + 1 : r.attempts, error: msg });
        } else if (['FORBIDDEN', 'NOT_FOUND', 'PARAMS', 'READ_ONLY', 'NEEDS_CONFIRM', 'UNSUPPORTED'].includes(code)) {
          this.db.inboxSet(r.id, { status: 'failed', error: msg });
        } else {
          this.db.inboxSet(r.id, { status: 'uncertain', error: `${msg} - the message may have reached the session; it is not sent again automatically` });
        }
      }
      this.log(`inbox: ${label} to ${machine}/${sessionId.slice(0, 8)}: ${code} ${msg.slice(0, 160)}`);
    }
    this.changed(machine, sessionId);
  }

  /**
   * The session is gone: reports collected for the coordinator follow the current coordinator (a restart, /clear or
   * a new Jarl); everything else - and the reports when there is no single coordinator - fails as before.
   */
  private gone(machine: string, sessionId: string, why: string) {
    const to = this.coordinator();
    if (to && !(to.machine === machine && to.sessionId === sessionId)) {
      for (const r of this.db.inboxOpen(machine, sessionId)) if (r.batch === COORDINATOR_BATCH) this.db.inboxMove(r.id, to.machine, to.sessionId, `${why} (${machine}/${sessionId.slice(0, 8)}); moved to the current coordinator`);
      this.changed(to.machine, to.sessionId);
    } else {
      // 0.23.1: the selection still names this session (its restart is not seen yet, or the user has not chosen
      // another Jarl): the collected reports stay queued and follow the next coordinator; the rest fails as before
      const sel = this.hub.coordinatorSelection();
      if (sel && sel.machine === machine && sel.sessionId === sessionId) {
        for (const r of this.db.inboxOpen(machine, sessionId)) if (r.batch !== COORDINATOR_BATCH) this.db.inboxSet(r.id, { status: 'failed', error: why });
        this.changed(machine, sessionId);
        return;
      }
    }
    this.failAll(machine, sessionId, why);
  }

  /** The one current coordinator (the selection, or the only eligible Jarl), null when there is none or several. */
  coordinator(): { machine: string; sessionId: string } | null {
    const all = this.hub.tree().filter(m => m.status === 'online').flatMap(m => m.dirs.flatMap(d => d.sessions).map(s => ({ machine: m.name, s: s as any })));
    const c = all.filter(x => coordinatorEligible(x.s) && this.hub.coordinatorMatches(x.machine, x.s.sessionId));
    return c.length === 1 ? { machine: c[0].machine, sessionId: c[0].s.sessionId } : null;
  }

  private failAll(machine: string, sessionId: string, why: string) {
    for (const r of this.db.inboxOpen(machine, sessionId)) this.db.inboxSet(r.id, { status: 'failed', error: why });
    this.changed(machine, sessionId);
  }

  private changed(machine: string, sessionId: string) { this.hub.emit('event', { type: 'inbox', machine, sessionId }); }
}
