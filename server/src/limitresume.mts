// Automatic resume after a limit reset (0.18.35): a session that stopped because its plan limit or credits ran out gets
// one message once the limit is free again, so the work goes on without anyone watching the 5-hour window.
//
// - Only a stop seen while it was in force is tracked: an old "limit" message at the end of a quiet session is not.
// - The reset is confirmed by a reading taken after it (a probe is asked for); when no reading comes within 10 minutes
//   the session gets its one try anyway, and a limit that is still full simply stops it again.
// - Never into a dialog, a draft, a running turn, a routine run or a session Longhall did not start; delivered through
//   the inbox (in order, at most once). At most 3 resumes per session in 24 h and 30 minutes apart, one session per tick.
// - The panel can turn it off for the current stop.
import { limitPool, resolveLimitStop, limitsOfAccount, type SessionStop, type StopLimit } from './limitstop.mjs';

export const RESUME_TEXT = '[Longhall] The usage limit has reset. Continue the work that was interrupted, from where it stopped.';
const KV = 'limit-resume:v1';
const TICK_MS = 15e3;
export const RESET_GRACE_MS = 30e3;
export const CONFIRM_WAIT_MS = 10 * 60e3;
export const MAX_PER_DAY = 3;
export const MIN_GAP_MS = 30 * 60e3;
const DAY = 24 * 3600e3;

export interface ResumeTrack { machine: string; sessionId: string; name: string | null; stopAt: string | null; kind: string; provider: string; resetsAt: string | null; off?: boolean; resumedAt?: string | null }
interface Saved { tracks: Record<string, ResumeTrack>; recent: Record<string, string[]> }

export interface ResumeDeps {
  /** online machines with their raw sessions and open permission requests */
  machines: () => { name: string; sessions: any[]; perms: { sessionId?: string | null }[] }[];
  offline: (machine: string) => boolean;
  limits: (nowMs: number) => StopLimit[];
  probe: (provider: string) => void;
  send: (machine: string, sessionId: string, text: string) => Promise<any>;
  notify: (n: { key: string; title: string; body: string; url: string }) => void;
  load: () => Saved | null;
  save: (v: Saved) => void;
  changed: (machine: string) => void;
  log: (m: string) => void;
}

/** A session Longhall may type into on its own at all. */
export const resumable = (s: any) => !!s && !!s.managed && !s.recipe?.adopted && !s.adopted && !s.recipe?.routine;
/** ... and right now: at rest, nothing open, nothing typed. */
const atRest = (s: any, perms: { sessionId?: string | null }[]) => (s.state === 'idle' || s.state === 'waiting') && !s.dialog && !(s.draft || '').trim() && !perms.some(p => p.sessionId === s.sessionId) && (s.tool === 'codex' ? !!s.writable : !!s.tmux && !!s.pid);

/** What to do with a tracked stop now. */
export function resumeStep(t: Pick<ResumeTrack, 'resetsAt'>, stop: SessionStop, model: string | null | undefined, limits: StopLimit[], nowMs: number): 'wait' | 'probe' | 'resume' {
  const reset = t.resetsAt ? Date.parse(t.resetsAt) : null;
  if (resolveLimitStop(stop, model, limits, nowMs)) return reset !== null && nowMs >= reset + RESET_GRACE_MS ? 'probe' : 'wait';
  const since = Math.max(stop.at ? Date.parse(stop.at) : 0, reset ?? 0);
  if (limitPool(stop, model, limits).some(l => l.state === 'ok' && l.fresh && Date.parse(l.fresh.at) > since)) return 'resume';
  if (reset !== null && nowMs >= reset + CONFIRM_WAIT_MS) return 'resume';
  return reset !== null && nowMs < reset + RESET_GRACE_MS ? 'wait' : 'probe';
}

export class LimitResume {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private st: Saved;
  constructor(private d: ResumeDeps) { this.st = d.load() || { tracks: {}, recent: {} }; }

  start() { this.timer = setInterval(() => void this.tick().catch(e => this.d.log(`limit resume: ${e.message}`)), TICK_MS); this.timer.unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private key(machine: string, sessionId: string) { return `${machine}\0${sessionId}`; }

  /** For the panel: whether this stop will be resumed. */
  autoResume(machine: string, s: any): boolean {
    if (!resumable(s)) return false;
    const k = this.key(machine, s.sessionId);
    return !this.st.tracks[k]?.off && this.recent(k, Date.now()).length < MAX_PER_DAY;
  }

  private recent(k: string, nowMs: number) { return (this.st.recent[k] || []).filter(x => nowMs - Date.parse(x) < DAY); }

  /** The panel's switch for the current stop. */
  setEnabled(machine: string, sessionId: string, enabled: boolean): boolean {
    const m = this.d.machines().find(x => x.name === machine);
    const s = m?.sessions.find(x => x.sessionId === sessionId);
    if (!s?.limitStop || !resumable(s)) return false;
    const k = this.key(machine, sessionId);
    this.st.tracks[k] = { ...(this.st.tracks[k] || this.track(machine, s, null)), off: !enabled };
    this.d.save(this.st);
    this.d.changed(machine);
    return true;
  }

  private track(machine: string, s: any, resetsAt: string | null): ResumeTrack {
    const l = s.limitStop;
    return { machine, sessionId: s.sessionId, name: s.name ?? null, stopAt: l.at ?? null, kind: l.kind, provider: l.provider, resetsAt };
  }

  async tick(nowMs = Date.now()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const all = this.d.limits(nowMs);
      const machines = this.d.machines();
      let dirty = false;
      for (const m of machines) for (const s of m.sessions) {
        if (!s.limitStop || !resumable(s)) continue;
        // 0.24.3: only the limits of the account the session runs on
        const limits = limitsOfAccount(all, s.profile);
        const v = resolveLimitStop(s.limitStop, s.model, limits, nowMs);
        const k = this.key(m.name, s.sessionId);
        const t = this.st.tracks[k];
        if (t && t.stopAt !== (s.limitStop.at ?? null)) { this.st.tracks[k] = { ...this.track(m.name, s, v?.resetsAt ?? null), off: t.off }; dirty = true; }
        else if (!t && v) { this.st.tracks[k] = this.track(m.name, s, v.resetsAt ?? null); dirty = true; }
        else if (t && v?.resetsAt && v.resetsAt !== t.resetsAt) { t.resetsAt = v.resetsAt; dirty = true; }
      }
      let sent = false;
      for (const [k, t] of Object.entries(this.st.tracks)) {
        if (this.d.offline(t.machine)) continue;
        const m = machines.find(x => x.name === t.machine);
        const s = m?.sessions.find(x => x.sessionId === t.sessionId);
        // gone, ended, or it went on by itself (a screen that could not be read says nothing)
        if (!m || !s || s.state === 'ended' || (!s.limitStop && s.state !== 'unknown')) { delete this.st.tracks[k]; dirty = true; continue; }
        if (!s.limitStop || t.off || t.resumedAt || !resumable(s)) continue;
        const step = resumeStep(t, s.limitStop, s.model, limitsOfAccount(all, s.profile), nowMs);
        if (step === 'probe') { this.d.probe(t.provider); continue; }
        if (step !== 'resume' || sent || !atRest(s, m.perms)) continue;
        const recent = this.recent(k, nowMs);
        if (recent.length >= MAX_PER_DAY || (recent.length && nowMs - Date.parse(recent[recent.length - 1]) < MIN_GAP_MS)) continue;
        sent = true;
        try {
          await this.d.send(t.machine, t.sessionId, RESUME_TEXT);
          const at = new Date(nowMs).toISOString();
          t.resumedAt = at;
          this.st.recent[k] = [...recent, at];
          dirty = true;
          this.d.log(`limit resume: ${t.machine}/${t.sessionId.slice(0, 8)} resumed after the ${t.provider} limit reset`);
          this.d.notify({ key: `limit-resume:${t.machine}:${t.sessionId}:${t.stopAt}`, title: `${s.name || 'Session'}: resumed after the limit reset`, body: 'Longhall sent the session a message to continue the interrupted work.', url: `#/s/${encodeURIComponent(t.machine)}/${encodeURIComponent(t.sessionId)}` });
        } catch (e: any) { this.d.log(`limit resume: ${t.machine}/${t.sessionId.slice(0, 8)} not sent: ${e.message}`); }
      }
      for (const k of Object.keys(this.st.recent)) { const r = this.recent(k, nowMs); if (r.length) this.st.recent[k] = r; else { delete this.st.recent[k]; dirty = true; } }
      if (dirty) this.d.save(this.st);
    } finally { this.busy = false; }
  }
}
