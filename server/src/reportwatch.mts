// 0.18.17: "a session ended its turn without a report to the coordinator" - the hub tells Jarl,
// so Jarl does not poll histories and orders to find out.
//
// - Watched: order sessions (managed, with an order, not the coordinator itself, not adopted). A turn is seen from its
//   start (state working) to its end (state idle). A report = a team send to the coordinator from that session, or a
//   new result on its order (orders update / the hub reading the report marker).
// - A turn that ends without one: after `graceMs` (the session may still report, or start a new turn) the hub collects
//   one notice for the coordinator (kind result: delivered with other reports, after Jarl's turn, never into it).
// - Once per session: no further notice until the session reports again. A hub restart forgets turns in progress
//   (no notice rather than a wrong one).
import type { Hub } from './hub.mjs';
import type { InboxService } from './inboxsvc.mjs';

interface Turn { startedAt: number; ended: boolean; reported: boolean }

export class ReportWatch {
  private turns = new Map<string, Turn>();
  private noticed = new Set<string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private off: (() => void) | null = null;
  graceMs = 60_000;

  constructor(private hub: Hub, private inbox: () => InboxService, private log: (m: string) => void = () => {}) {}

  start() {
    if (this.off) return;
    const on = (ev: any) => {
      if (ev?.type === 'session.state' && ev.machine && ev.sessionId) this.onState(ev.machine, ev.sessionId, ev.state);
      else if (ev?.type === 'order' && ev.order) this.onOrder(ev.order);
    };
    this.hub.on('event', on);
    this.off = () => this.hub.off('event', on);
  }
  stop() { this.off?.(); this.off = null; for (const t of this.timers.values()) clearTimeout(t); this.timers.clear(); }

  /** The session reported to the coordinator (team send). */
  reported(machine: string, sessionId: string) {
    const k = `${machine}/${sessionId}`;
    const t = this.turns.get(k);
    if (t) t.reported = true;
    this.noticed.delete(k);
  }

  /** A result written on the order during the session's turn counts as its report. */
  private onOrder(o: any) {
    const id = String(o.id ?? '');
    const at = Date.parse(o.resultAt || '');
    if (!id || !Number.isFinite(at)) return;
    for (const { machine, s } of this.sessions()) {
      if (String(s.orderId ?? '') !== id) continue;
      const t = this.turns.get(`${machine}/${s.sessionId}`);
      if (t && at >= t.startedAt) this.reported(machine, s.sessionId);
    }
  }

  private onState(machine: string, sessionId: string, state: string) {
    const k = `${machine}/${sessionId}`;
    if (state === 'working') {
      const t = this.timers.get(k);
      if (t) { clearTimeout(t); this.timers.delete(k); }
      const cur = this.turns.get(k);
      if (!cur || cur.ended) this.turns.set(k, { startedAt: Date.now(), ended: false, reported: false });
      return;
    }
    if (state === 'ended') { this.forget(k); return; }
    if (state !== 'idle') return; // waiting for the user (a question, a permission) is not the end of the work
    const turn = this.turns.get(k);
    if (!turn || turn.ended) return; // its start was not seen
    turn.ended = true; // the next working starts a new turn
    if (turn.reported || this.noticed.has(k) || this.timers.has(k)) return;
    const timer = setTimeout(() => { this.timers.delete(k); void this.check(machine, sessionId, turn); }, this.graceMs);
    timer.unref?.();
    this.timers.set(k, timer);
  }

  private forget(k: string) {
    const t = this.timers.get(k);
    if (t) clearTimeout(t);
    this.timers.delete(k); this.turns.delete(k); this.noticed.delete(k);
  }

  private sessions(): { machine: string; s: any }[] {
    return this.hub.tree().filter(m => m.status === 'online').flatMap(m => m.dirs.flatMap(d => d.sessions).map(s => ({ machine: m.name, s: s as any })));
  }

  /** After the grace period: still idle, still no report, an order session, a coordinator to tell. */
  async check(machine: string, sessionId: string, turn: Turn) {
    const k = `${machine}/${sessionId}`;
    if (turn.reported || this.noticed.has(k) || this.turns.get(k) !== turn || !turn.ended) return;
    const s = this.sessions().find(x => x.machine === machine && x.s.sessionId === sessionId)?.s;
    // 0.18.18: Claude Code turns "idle" into "waiting" (idle_prompt) about a minute after the turn - still the end of
    // the work unless a dialog is open; for Codex "waiting" is a question in a running turn
    // Codex turn completion is not task completion; never demand an interim report.
    if (!s || s.tool === 'codex') return;
    const atRest = s.state === 'idle' || (s.state === 'waiting' && (s.tool || 'claude') === 'claude' && !s.dialog);
    if (!s || !atRest || !s.managed || s.adopted || !s.orderId || s.role === 'jarl') return;
    const to = this.inbox().coordinator();
    if (!to || (to.machine === machine && to.sessionId === sessionId)) return;
    const text = `[Longhall: session "${s.name || sessionId.slice(0, 8)}" (${machine}/${sessionId}, order #${s.orderId}) ended its turn without a report to the coordinator. It is idle; the order result and the session history have the details. The hub says this once per session, until it reports again.]`;
    try {
      this.inbox().collect({ actor: 'longhall:watchdog', service: false }, to.machine, to.sessionId, text, 'result');
      this.noticed.add(k);
      this.log(`report watch: ${machine}/${sessionId.slice(0, 8)} (order #${s.orderId}) ended a turn without a report - coordinator told`);
    } catch (e: any) { this.log(`report watch: ${e?.message || e}`); }
  }
}
