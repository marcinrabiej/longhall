// Routine steps (0.15.1): the deterministic shell commands a session routine runs before and after its Claude session
// (a due check and lock before; PDF render, e-mail, state stamp, git commit after) - the parts that must not depend on
// the model. `routines.exec` runs one of them: `bash -lc` in the routine's directory, the routine's environment plus
// the LONGHALL_* run variables, a timeout that kills the whole process group, the last 8 KB of stdout + stderr.
// Only the hub's routine scheduler calls it (docs/architecture.md, "Session routines").
// 0.29.0: a post step of a routine with a delivery also gets LONGHALL_DELIVER_FILE; after a successful step the agent
// reads the message file (the path written there, or the routine's `file` pattern) and returns its text to the hub,
// which sends it to the target session.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, unlinkSync, statSync, readFileSync, readdirSync } from 'node:fs';
import { join, isAbsolute, resolve as resolvePath } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HOME, stateDir } from './paths.mjs';
import { profileEnv } from './profiles.mjs';
import { envError, validRoutineMarker } from './recipe.mjs';

export const STEP_OUTPUT_MAX = 8192;
export const STEP_COMMAND_MAX = 8000;
/** the longest step the agent accepts (the server's stepTimeoutMin is 1-240 min) */
export const STEP_TIMEOUT_MAX_SEC = 240 * 60;

export interface StepParams {
  cwd: string; command: string; env?: Record<string, string>; timeoutSec: number;
  routine: { id: number; name: string; runId: number };
  /** post step: the last assistant message, written to a 0600 temp file named by LONGHALL_SUMMARY_FILE */
  summary?: string | null;
  /** 0.24.0: account profile of the routine: a step's claude / codex calls use its logins */
  profile?: string | null;
  /** 0.29.0: post step of a routine with a delivery: read the message file after a successful step */
  deliver?: DeliverParams | null;
}
/** 0.29.0: `file` = the routine's path pattern (null = only $LONGHALL_DELIVER_FILE), `sinceMs` = the run's start */
export interface DeliverParams { file?: string | null; sinceMs: number; maxChars: number }
/** 0.29.0: what the agent read for a delivery: the text, nothing (`reason`), or an error. */
export interface DeliverRead { path: string | null; text: string | null; reason?: string | null; error?: string | null }
export interface StepResult { exitCode: number | null; signal: string | null; timedOut: boolean; ms: number; output: string; truncated: boolean; deliver?: DeliverRead }
/** 0.29.0: the longest message the hub accepts from a routine (characters) */
export const DELIVER_TEXT_MAX = 20000;
/** files and directories one wildcard path segment may list */
const GLOB_DIR_MAX = 5000;
/** a pattern match must be newer than the run's start minus this (clock skew between hub and machine) */
const DELIVER_SKEW_MS = 120e3;

/** Validation of `routines.exec` params; returns the error text or null. */
export function stepParamsError(p: any): string | null {
  if (!p || typeof p !== 'object') return 'params: {cwd, command, env, timeoutSec, routine}';
  // the scheduler's marker: without it this is not a routine step and the agent runs nothing
  if (!validRoutineMarker(p.routine)) return 'routine: {id, name, runId} - routine steps run only for Longhall routine runs';
  if (typeof p.cwd !== 'string' || !p.cwd.startsWith('/')) return 'cwd: absolute path';
  if (p.profile != null && (typeof p.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(p.profile))) return 'profile: a profile id';
  if (typeof p.command !== 'string' || !p.command.trim()) return 'command: shell commands';
  if (p.command.length > STEP_COMMAND_MAX) return `command: up to ${STEP_COMMAND_MAX} characters`;
  if (p.command.includes('\0')) return 'command: no NUL characters';
  if (!Number.isInteger(p.timeoutSec) || p.timeoutSec < 1 || p.timeoutSec > STEP_TIMEOUT_MAX_SEC) return `timeoutSec: 1-${STEP_TIMEOUT_MAX_SEC}`;
  // the routine's variables (validated on the server) plus LONGHALL_* run variables
  const e = envError(p.env, 'env', { max: 50 });
  if (e) return e;
  if (p.summary !== undefined && p.summary !== null && (typeof p.summary !== 'string' || p.summary.length > 200000)) return 'summary: text up to 200000 characters';
  if (p.deliver !== undefined && p.deliver !== null) {
    const d = p.deliver;
    if (typeof d !== 'object' || Array.isArray(d)) return 'deliver: {file, sinceMs, maxChars}';
    if (d.file !== undefined && d.file !== null && (typeof d.file !== 'string' || !d.file.trim() || d.file.length > 500 || /[\n\r\0]/.test(d.file) || d.file.split('/').includes('..'))) return 'deliver.file: a one-line path without ".."';
    if (!Number.isFinite(d.sinceMs)) return 'deliver.sinceMs: epoch milliseconds';
    if (!Number.isInteger(d.maxChars) || d.maxChars < 1 || d.maxChars > DELIVER_TEXT_MAX) return `deliver.maxChars: 1-${DELIVER_TEXT_MAX}`;
  }
  return null;
}

/** 0.29.0: `{date}` and `{run}` of a delivery pattern from the run's variables. */
export function deliverPattern(file: string, env: Record<string, string> = {}): string {
  return file.replace(/\{date\}/g, env.LONGHALL_DATE || '').replace(/\{run\}/g, env.LONGHALL_RUN_ID || '');
}

const globRe = (seg: string) => new RegExp('^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');

/**
 * 0.29.0: the files an absolute pattern matches: `*` and `?` in any segment, never across `/`, never hidden entries
 * unless the segment starts with a dot. Each wildcard segment lists at most GLOB_DIR_MAX entries.
 */
export function globFiles(pattern: string): string[] {
  const segs = pattern.split('/').filter(Boolean);
  let paths = ['/'];
  for (const [i, seg] of segs.entries()) {
    const last = i === segs.length - 1;
    const next: string[] = [];
    for (const dir of paths) {
      if (!/[*?]/.test(seg)) { next.push(join(dir, seg)); continue; }
      let names: string[] = [];
      try { names = readdirSync(dir).slice(0, GLOB_DIR_MAX); } catch { continue; }
      const re = globRe(seg);
      for (const n of names) if (re.test(n) && (seg.startsWith('.') || !n.startsWith('.'))) next.push(join(dir, n));
    }
    paths = last ? next : next.filter(x => { try { return statSync(x).isDirectory(); } catch { return false; } });
    if (!paths.length) return [];
  }
  return paths.filter(x => { try { return statSync(x).isFile(); } catch { return false; } });
}

/**
 * 0.29.0: the message of a delivery after a successful post step. The path the step wrote into its
 * LONGHALL_DELIVER_FILE wins (first line; relative to cwd); else the newest file matching `deliver.file` changed since
 * the run started. No file = nothing to send; an empty file = nothing to send; a text over maxChars = an error.
 */
export function readDeliver(cwd: string, d: DeliverParams, env: Record<string, string>, pathFile: string | null): DeliverRead {
  let path: string | null = null;
  if (pathFile) {
    let given = '';
    try { given = readFileSync(pathFile, 'utf8').split('\n')[0].trim(); } catch {}
    if (given) {
      path = isAbsolute(given) ? given : resolvePath(cwd, given);
      if (!existsSync(path)) return { path, text: null, error: `the post step named ${given} in LONGHALL_DELIVER_FILE, but there is no such file` };
    }
  }
  if (!path && d.file) {
    const pat = deliverPattern(d.file, env);
    const abs = isAbsolute(pat) ? pat : join(cwd, pat);
    const since = d.sinceMs - DELIVER_SKEW_MS;
    const found = globFiles(abs).map(f => { try { return { f, t: statSync(f).mtimeMs }; } catch { return null; } })
      .filter((x): x is { f: string; t: number } => !!x && x.t >= since).sort((a, b) => b.t - a.t);
    if (!found.length) return { path: null, text: null, reason: `no file matching ${pat} changed during this run` };
    path = found[0].f;
  }
  if (!path) return { path: null, text: null, reason: d.file ? 'no message file' : 'the post step wrote no path into LONGHALL_DELIVER_FILE' };
  try {
    const st = statSync(path);
    if (!st.isFile()) return { path, text: null, error: 'not a regular file' };
    if (st.size > d.maxChars * 4) return { path, text: null, error: `the file has ${st.size} bytes - a message is at most ${d.maxChars} characters` };
    const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();
    if (!text) return { path, text: null, reason: 'the message file is empty' };
    if (text.length > d.maxChars) return { path, text: null, error: `the message has ${text.length} characters - at most ${d.maxChars}` };
    if (text.includes('\0')) return { path, text: null, error: 'the message has NUL characters' };
    return { path, text };
  } catch (e: any) { return { path, text: null, error: e.message }; }
}

/** Rolling tail of the combined output: keeps the last `max` bytes. */
export class OutputTail {
  private chunks: Buffer[] = [];
  private size = 0;
  truncated = false;
  constructor(private max = STEP_OUTPUT_MAX) {}
  push(b: Buffer) {
    this.chunks.push(b); this.size += b.length;
    while (this.size > this.max && this.chunks.length) {
      const over = this.size - this.max, first = this.chunks[0];
      this.truncated = true;
      if (first.length <= over) { this.chunks.shift(); this.size -= first.length; }
      else { this.chunks[0] = first.subarray(over); this.size -= over; }
    }
  }
  /** UTF-8 text; a character cut at the start of the tail is dropped */
  text(): string { return Buffer.concat(this.chunks).toString('utf8').replace(/^�+/, ''); }
}

/**
 * Runs one step. `bash -l` (the user's login environment), then ~/.local/bin is put first on PATH (a login profile may
 * reset PATH; routine tools live there), then the command. The process is a group leader (detached), so a timeout
 * kills everything it started (SIGTERM, SIGKILL after 5 s). The result comes when the shell exits; a background child
 * still holding the output pipes gets 2 s before its output stops being read.
 */
export function execStep(p: StepParams, o: { bash?: string; killGraceMs?: number } = {}): Promise<StepResult> {
  return new Promise(resolve => {
    const t0 = Date.now();
    const local = join(HOME, '.local', 'bin');
    const env: Record<string, string | undefined> = { ...process.env, ...(p.env || {}) };
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    delete env.CLAUDE_CONFIG_DIR;
    // 0.24.0: the routine's account profile for claude / codex calls inside the step (the default profile sets nothing)
    Object.assign(env, profileEnv(p.profile, 'claude'), profileEnv(p.profile, 'codex'));
    env.PATH = `${local}:${process.env.PATH || '/usr/local/bin:/usr/bin:/bin'}`;
    let summaryFile: string | null = null;
    if (p.summary !== undefined && p.summary !== null) {
      const dir = join(stateDir(), 'routine-steps');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      summaryFile = join(dir, `summary-${p.routine.runId}-${randomUUID().slice(0, 8)}.md`);
      writeFileSync(summaryFile, p.summary, { mode: 0o600 });
      env.LONGHALL_SUMMARY_FILE = summaryFile;
    }
    // 0.29.0: the post step of a delivery writes the path of its message file here (optional with a file pattern)
    let deliverFile: string | null = null;
    if (p.deliver) {
      const dir = join(stateDir(), 'routine-steps');
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      deliverFile = join(dir, `deliver-${p.routine.runId}-${randomUUID().slice(0, 8)}.path`);
      writeFileSync(deliverFile, '', { mode: 0o600 });
      env.LONGHALL_DELIVER_FILE = deliverFile;
    }
    const tail = new OutputTail();
    const bash = o.bash || (existsSync('/bin/bash') ? '/bin/bash' : 'bash');
    const script = `export PATH="$HOME/.local/bin:$PATH"\n${p.command}`;
    let timedOut = false, done = false, exitCode: number | null = null, signal: string | null = null;
    let timer: NodeJS.Timeout | null = null, killTimer: NodeJS.Timeout | null = null, graceTimer: NodeJS.Timeout | null = null;
    const finish = (extra?: string) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer); if (graceTimer) clearTimeout(graceTimer);
      if (summaryFile) { try { unlinkSync(summaryFile); } catch {} }
      let deliver: DeliverRead | undefined;
      if (p.deliver) {
        // only a step that exited 0 by itself delivers
        deliver = exitCode === 0 && !timedOut && !signal ? readDeliver(p.cwd, p.deliver, (p.env || {}) as Record<string, string>, deliverFile) : { path: null, text: null, reason: 'the post step did not succeed' };
        if (deliverFile) { try { unlinkSync(deliverFile); } catch {} }
      }
      if (extra) tail.push(Buffer.from(extra));
      resolve({ exitCode, signal, timedOut, ms: Date.now() - t0, output: tail.text(), truncated: tail.truncated, ...(deliver ? { deliver } : {}) });
    };
    let child: ReturnType<typeof spawn>;
    try {
      if (!statSync(p.cwd).isDirectory()) throw new Error(`not a directory: ${p.cwd}`);
      child = spawn(bash, ['-lc', script], { cwd: p.cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      exitCode = 127; finish(`longhall: cannot start the step: ${e.message}\n`); return;
    }
    const killGroup = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig); } catch { try { child.kill(sig); } catch {} } };
    timer = setTimeout(() => {
      timedOut = true;
      killGroup('SIGTERM');
      killTimer = setTimeout(() => killGroup('SIGKILL'), o.killGraceMs ?? 5000);
    }, p.timeoutSec * 1000);
    child.stdout!.on('data', (b: Buffer) => tail.push(b));
    child.stderr!.on('data', (b: Buffer) => tail.push(b));
    child.on('error', (e: Error) => { exitCode = exitCode ?? 127; finish(`longhall: ${e.message}\n`); });
    child.on('exit', (code, sig) => {
      exitCode = code; signal = sig;
      // a timed-out group: make sure nothing of it survives (SIGTERM may have been ignored by a child)
      if (timedOut) killGroup('SIGKILL');
      graceTimer = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); finish(); }, 2000);
    });
    child.on('close', () => finish());
  });
}
