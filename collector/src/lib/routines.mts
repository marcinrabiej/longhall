// Attribution of headless sessions to routines (scheduled `claude -p` jobs).
import { parseCron, findCronTick, type CronSpec } from './cron.mjs';

export interface RoutineDef {
  name: string;
  machine: string;
  cwd: string;            // exact path or a pattern with * (matches any characters)
  cron: string;
  toleranceMin?: number;  // how many minutes after the tick a session may start (default 20)
  prompt?: string;        // regex on the first prompt (hint / tie-breaker)
  source?: string;
  note?: string;
}

export interface SessionForMatch { machine: string; cwd: string | null; start: number; firstPrompt: string | null; }

export interface RoutineMatch {
  routine: string;
  by: 'cron+prompt' | 'cron' | 'prompt';
  runKey: string;         // one routine run may have several sessions (e.g. a two-stage job)
  tickMs: number | null;
}

interface Compiled extends RoutineDef { spec: CronSpec; cwdRe: RegExp; promptRe: RegExp | null; }

export function compileRoutines(defs: RoutineDef[]): Compiled[] {
  return defs.map(d => ({
    ...d,
    spec: parseCron(d.cron),
    cwdRe: new RegExp('^' + d.cwd.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '/?$'),
    promptRe: d.prompt ? new RegExp(d.prompt, 'i') : null,
  }));
}

export function matchRoutine(s: SessionForMatch, routines: Compiled[], tz: string): RoutineMatch | null {
  let best: { score: number; m: RoutineMatch } | null = null;
  for (const r of routines) {
    if (r.machine !== s.machine) continue;
    if (!s.cwd || !r.cwdRe.test(s.cwd)) continue;
    const promptOk = r.promptRe && s.firstPrompt !== null ? r.promptRe.test(s.firstPrompt) : null;
    if (promptOk === false) continue; // the routine has a known prompt and the session started with a different one
    const tick = findCronTick(r.spec, s.start, tz, r.toleranceMin ?? 20);
    let score = 0, by: RoutineMatch['by'];
    if (tick !== null && promptOk) { score = 3; by = 'cron+prompt'; }
    else if (tick !== null) { score = 2; by = 'cron'; }
    else if (promptOk) { score = 1; by = 'prompt'; }
    else continue;
    if (!best || score > best.score) {
      const runKey = `${r.name}@${tick ?? Math.floor(s.start / 60000) * 60000}`;
      best = { score, m: { routine: r.name, by, runKey, tickMs: tick } };
    }
  }
  return best ? best.m : null;
}
