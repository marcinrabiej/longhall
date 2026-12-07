// Session state from hooks and the status line (first source of truth), persisted in ~/.local/state/longhall/sessions-state.json.
import { readFileSync, writeFileSync, renameSync, appendFileSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from './paths.mjs';

export type SessionStateName = 'working' | 'waiting' | 'permission' | 'idle' | 'ended' | 'unknown';

export interface HookState {
  sessionId: string;
  state: SessionStateName;
  stateAt: string;
  lastEvent: string | null;
  eventAt?: string;
  cwd: string | null;
  transcriptPath: string | null;
  pid: number | null;
  permissionMode: string | null;
  model: string | null;
  effort: string | null;
  source: string | null;            // SessionStart.source
  /** claude process start (SessionStart or a restart by Longhall) - a model from before the start is stale */
  startedAt?: string | null;
  /** `context` (0.15.3): the status line's `context_window` - tokens of the last request's context and the window size */
  statusline?: { model: string | null; effort: string | null; at: string; extra?: any; context?: StatuslineContext | null } | null;
  /** 0.14.0: when this conversation started from a /clear (SessionStart source "clear" or sessions.clear) */
  clearedAt?: string | null;
  /** 0.14.0: the "name this session" prompt after a /clear was answered (named or dismissed) */
  clearAck?: string | null;
  /** 0.15.3: model / effort / mode picked while the session was working - applied live when it is idle again */
  pendingSet?: PendingSet | null;
}

/** Context usage from the status line (0.15.3): `context_window.current_usage` input tokens against `context_window_size`. */
export interface StatuslineContext { used: number | null; size: number | null; pct: number | null }

/** Live changes queued for the end of the turn (0.15.3); one value per field, the latest pick wins. */
/** 0.15.7: `name` - a rename picked while the session worked (applied with /rename when it is idle) */
export type PendingChanges = { model?: string; effort?: string; permissionMode?: string; name?: string };
export interface PendingSet {
  changes: PendingChanges;
  /** last pick */
  at: string;
  /** apply attempts of the current values (an unconfirmed change is retried a few times, then reported as failed) */
  tries?: number;
  lastTryAt?: string | null;
  /** why it is still waiting: the turn runs, a dialog or a draft is in the terminal, ... */
  waiting?: string | null;
  /** changes that could not be made live (e.g. a model outside the /model menu): the panel offers a restart */
  failed?: { changes: PendingChanges; reason: string; needsRestart: boolean; at: string } | null;
}

export class StateStore {
  map = new Map<string, HookState>();
  private file = join(stateDir(), 'sessions-state.json');
  private saveTimer: NodeJS.Timeout | null = null;

  load() {
    try {
      const arr = JSON.parse(readFileSync(this.file, 'utf8'));
      for (const s of arr) this.map.set(s.sessionId, s);
    } catch {}
  }

  get(id: string) { return this.map.get(id); }

  byPid(pid: number): HookState | undefined {
    let best: HookState | undefined;
    for (const s of this.map.values()) if (s.pid === pid && (!best || s.stateAt > best.stateAt)) best = s;
    return best;
  }

  upsert(id: string, patch: Partial<HookState>): { state: HookState; changed: boolean } {
    const prev = this.map.get(id);
    const base: HookState = prev || { sessionId: id, state: 'unknown', stateAt: new Date().toISOString(), lastEvent: null, cwd: null, transcriptPath: null, pid: null, permissionMode: null, model: null, effort: null, source: null, statusline: null };
    const next: HookState = { ...base };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined && v !== null) (next as any)[k] = v;
    if (patch.state && patch.state !== base.state) next.stateAt = new Date().toISOString();
    if (patch.lastEvent) next.eventAt = new Date().toISOString();
    const changed = !prev || prev.state !== next.state || prev.permissionMode !== next.permissionMode || prev.model !== next.model || prev.effort !== next.effort;
    this.map.set(id, next);
    this.scheduleSave();
    return { state: next, changed };
  }

  /** Replaces (or with null removes) the queued live changes of a session; persisted like the rest of the state. */
  setPending(id: string, ps: PendingSet | null) {
    const prev = this.map.get(id);
    const base: HookState = prev || { sessionId: id, state: 'unknown', stateAt: new Date().toISOString(), lastEvent: null, cwd: null, transcriptPath: null, pid: null, permissionMode: null, model: null, effort: null, source: null, statusline: null };
    const next: HookState = { ...base };
    if (ps && (Object.keys(ps.changes).length || ps.failed)) next.pendingSet = ps; else delete next.pendingSet;
    this.map.set(id, next);
    this.scheduleSave();
    return next.pendingSet ?? null;
  }

  /** Sessions with queued live changes (values still to apply, not only a failure note). */
  withPending(): HookState[] { return [...this.map.values()].filter(s => s.pendingSet && Object.keys(s.pendingSet.changes || {}).length); }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        // keep only the last 500 sessions
        const arr = [...this.map.values()].sort((a, b) => b.stateAt.localeCompare(a.stateAt)).slice(0, 500);
        const tmp = this.file + '.tmp';
        writeFileSync(tmp, JSON.stringify(arr));
        renameSync(tmp, this.file);
      } catch {}
    }, 500);
    this.saveTimer.unref?.();
  }
}

/** Hook event log (for documenting payloads and diagnostics), with simple rotation at 10 MB. */
export function logEvent(rec: any) {
  try {
    mkdirSync(stateDir(), { recursive: true });
    const f = join(stateDir(), 'hook-events.jsonl');
    try { if (statSync(f).size > 10 << 20) renameSync(f, f + '.1'); } catch {}
    appendFileSync(f, JSON.stringify(rec) + '\n');
  } catch {}
}
