// 0.17.1: is Claude Code on this machine logged in? `claude auth status --json` run like a Longhall session runs
// Claude (without CLAUDE_CODE_OAUTH_TOKEN, so ~/.claude/.credentials.json decides). Since late 2026 a claude.ai login
// ends after ~30 days ("Login reached its time limit · Please run /login"); a routine started on a logged-out machine
// used to hang until its timeout - the hub asks here first (`claude.auth`) and warns before the login ends.
import { execFile } from 'node:child_process';

export interface ClaudeAuthStatus {
  /** true / false as Claude Code reports it; null = could not tell (old CLI, no JSON, timeout) */
  loggedIn: boolean | null;
  /** when the stored login ends (ISO), if Claude Code says */
  expiresAt: string | null;
  email: string | null;
  method: string | null;
  subscription: string | null;
  checkedAt: string;
  /** why the answer is unknown or what the CLI printed when it is not logged in */
  error: string | null;
}

const firstLine = (s: string) => s.split('\n').map(x => x.trim()).find(Boolean)?.slice(0, 300) || null;

/** The answer of `claude auth status --json` (stdout, stderr, exit code) as a status. */
export function parseAuthStatus(stdout: string, stderr: string, code: number, now = new Date()): ClaudeAuthStatus {
  const checkedAt = now.toISOString();
  let j: any = null;
  const t = stdout.trim();
  const at = t.indexOf('{');
  if (at >= 0) { try { j = JSON.parse(t.slice(at)); } catch { j = null; } }
  if (j && typeof j === 'object' && typeof j.loggedIn === 'boolean') {
    const exp = typeof j.loginExpiresAt === 'string' && Number.isFinite(Date.parse(j.loginExpiresAt)) ? new Date(j.loginExpiresAt).toISOString() : null;
    return {
      loggedIn: j.loggedIn, expiresAt: exp, email: typeof j.email === 'string' ? j.email : null,
      method: typeof j.authMethod === 'string' ? j.authMethod : null, subscription: typeof j.subscriptionType === 'string' ? j.subscriptionType : null,
      checkedAt, error: j.loggedIn ? null : firstLine(stderr) || (typeof j.error === 'string' ? j.error : null),
    };
  }
  return { loggedIn: null, expiresAt: null, email: null, method: null, subscription: null, checkedAt, error: firstLine(stderr) || firstLine(stdout) || `claude auth status exited with ${code}` };
}

type Runner = (cmd: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

const defaultRunner: Runner = (cmd, args) => new Promise(resolve => {
  const env = { ...process.env };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  execFile(cmd, args, { timeout: 20000, encoding: 'utf8', env }, (err: any, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || (err && !stdout ? String(err.message) : '') });
  });
});

/** Cached probe: one CLI call at a time, an answer younger than `maxAgeMs` is reused unless `fresh`. */
export class ClaudeAuthProbe {
  private last: ClaudeAuthStatus | null = null;
  private lastMs = 0;
  private inflight: Promise<ClaudeAuthStatus> | null = null;
  constructor(private claudePath: () => string, private runner: Runner = defaultRunner, private maxAgeMs = 10 * 60e3) {}

  status(fresh = false): Promise<ClaudeAuthStatus> {
    if (this.inflight) return this.inflight;
    // "fresh" still reuses an answer from the last 15 s (two routines starting together ask once)
    if (this.last && Date.now() - this.lastMs < (fresh ? 15e3 : this.maxAgeMs)) return Promise.resolve(this.last);
    this.inflight = (async () => {
      try {
        const r = await this.runner(this.claudePath(), ['auth', 'status', '--json']);
        this.last = parseAuthStatus(r.stdout, r.stderr, r.code);
      } catch (e: any) {
        this.last = { loggedIn: null, expiresAt: null, email: null, method: null, subscription: null, checkedAt: new Date().toISOString(), error: String(e?.message || e) };
      }
      this.lastMs = Date.now();
      return this.last;
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
}
