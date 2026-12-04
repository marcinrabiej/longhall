// Probe infrastructure (0.13.0): a hidden tmux session that runs one TUI (claude, agy) to read its usage screen.
// Probe sessions are always named `lh-probe-*` and run in a Longhall-owned empty directory; nothing else in tmux is
// ever touched (cleanup kills only `lh-probe-*` sessions older than 2 minutes). Probes never submit a prompt: the
// drivers in claude.mts / antigravity.mts type only slash commands and verify the input line before every Enter.
import type { LimitReading } from './model.mjs';

export const PROBE_PREFIX = 'lh-probe-';
/** tmux runner: args -> stdout (rejects on a non-zero exit). */
export type TmuxFn = (args: string[]) => Promise<string>;

/** A terminal the probe drives (a tmux pane in production, a scripted fake in tests). */
export interface Tty {
  capture(): Promise<string>;
  /** capture with SGR sequences (tells a dimmed placeholder from typed text); optional */
  captureEsc?(): Promise<string>;
  /** tmux key names: Enter, Escape, Down, NPage, C-c */
  keys(...keys: string[]): Promise<void>;
  literal(text: string): Promise<void>;
  alive(): Promise<boolean>;
  kill(): Promise<void>;
}

export interface ProbeEnv {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** default time zone for reset texts without one */
  tz: string;
  /** overall deadline (epoch ms): every wait ends by then */
  deadline: number;
  log?(m: string): void;
}

export interface ProbeOutcome {
  status: 'ok' | 'error' | 'unavailable';
  readings: LimitReading[];
  error?: string | null;
  /** last screen of a failed probe (for debugging; truncated by the caller) */
  raw?: string | null;
  account?: string | null;
  plan?: string | null;
}

export class ProbeError extends Error {
  constructor(message: string, public status: 'error' | 'unavailable' = 'error', public raw: string | null = null) { super(message); }
}

/** Polls the screen until `pred` holds; returns that screen, or null at the timeout / deadline / when the TUI exited. */
export async function waitFor(tty: Tty, pred: (screen: string) => boolean, timeoutMs: number, env: ProbeEnv, intervalMs = 400): Promise<string | null> {
  const end = Math.min(env.now() + timeoutMs, env.deadline);
  for (;;) {
    let s = '';
    try { s = await tty.capture(); } catch { return null; }
    if (pred(s)) return s;
    if (env.now() >= end) return null;
    if (!(await tty.alive())) return null;
    await env.sleep(intervalMs);
  }
}

/** Waits until two captures in a row are the same (a screen still loading data changes between polls). */
export async function waitStable(tty: Tty, env: ProbeEnv, timeoutMs = 3000, intervalMs = 500): Promise<string> {
  let prev = await tty.capture();
  const end = Math.min(env.now() + timeoutMs, env.deadline);
  while (env.now() < end) {
    await env.sleep(intervalMs);
    const s = await tty.capture();
    if (s === prev) return s;
    prev = s;
  }
  return prev;
}

/** A probe session in tmux running `argv` directly (no shell), `cols` x `rows`. */
export async function openTmuxTty(tmux: TmuxFn, name: string, cwd: string, argv: string[], cols: number, rows: number): Promise<Tty> {
  if (!name.startsWith(PROBE_PREFIX)) throw new Error(`probe session name must start with ${PROBE_PREFIX}`);
  await tmux(['new-session', '-d', '-s', name, '-c', cwd, '-x', String(cols), '-y', String(rows), '--', ...argv]);
  const t = `=${name}:`;
  return {
    capture: () => tmux(['capture-pane', '-p', '-J', '-t', t]),
    captureEsc: () => tmux(['capture-pane', '-p', '-e', '-J', '-t', t]),
    keys: async (...keys) => { await tmux(['send-keys', '-t', t, ...keys]); },
    literal: async text => { await tmux(['send-keys', '-t', t, '-l', text]); },
    alive: async () => { try { await tmux(['has-session', '-t', `=${name}`]); return true; } catch { return false; } },
    kill: async () => { try { await tmux(['kill-session', '-t', `=${name}`]); } catch {} },
  };
}

/** Kills leftover probe sessions (`lh-probe-*`) older than maxAgeSec; never any other session. Returns the names killed. */
export async function cleanupProbeSessions(tmux: TmuxFn, nowMs: number, maxAgeSec = 120): Promise<string[]> {
  let out = '';
  try { out = await tmux(['list-sessions', '-F', '#{session_name}|:|#{session_created}']); } catch { return []; } // no tmux server
  const killed: string[] = [];
  for (const l of out.split('\n')) {
    const [name, created] = l.split('|:|');
    if (!name || !name.startsWith(PROBE_PREFIX)) continue;
    if (!(Number(created) > 0) || nowMs / 1000 - Number(created) < maxAgeSec) continue;
    try { await tmux(['kill-session', '-t', `=${name}`]); killed.push(name); } catch {}
  }
  return killed;
}

/** Whether some line of the screen matches (input line checks before Enter). */
export const hasLine = (screen: string, re: RegExp) => screen.split('\n').some(l => re.test(l));
