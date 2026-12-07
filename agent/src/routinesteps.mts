// Routine steps (0.15.1): the deterministic shell commands a session routine runs before and after its Claude session
// (a due check and lock before; PDF render, e-mail, state stamp, git commit after) - the parts that must not depend on
// the model. `routines.exec` runs one of them: `bash -lc` in the routine's directory, the routine's environment plus
// the LONGHALL_* run variables, a timeout that kills the whole process group, the last 8 KB of stdout + stderr.
// Only the hub's routine scheduler calls it (docs/architecture.md, "Session routines").
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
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
}
export interface StepResult { exitCode: number | null; signal: string | null; timedOut: boolean; ms: number; output: string; truncated: boolean }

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
  return null;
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
      if (extra) tail.push(Buffer.from(extra));
      resolve({ exitCode, signal, timedOut, ms: Date.now() - t0, output: tail.text(), truncated: tail.truncated });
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
