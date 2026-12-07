// 0.26.0: where the hub runs, and moving it from the panel (Settings > Hub).
// The move itself is the installer's `longhall hub move` (install/move.mjs): the panel runs its check
// (`--check --json`, no changes) and then starts it detached from the hub's own service, because the move stops this
// hub. Only a hub installed by the Longhall installer (LONGHALL_PREFIX with install.json, launchd or systemd services)
// can be moved this way; a hub set up by hand gets the reason and the manual route.
import { existsSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { hostname, userInfo } from 'node:os';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { HttpError } from './hub.mjs';

export interface MoveRunner {
  /** runs `<bin> ...args` and resolves with its exit code and output (never rejects on a non-zero exit) */
  run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }>;
  /** starts `<bin> ...args` outside this hub's service (it must survive the hub being stopped) */
  detach(bin: string, args: string[], systemd: boolean): void;
}

export interface HubPlacement {
  version: string; machine: string | null; host: string; user: string; platform: string;
  /** the move can be started from the panel */
  movable: boolean;
  /** why not, in one sentence (null when movable) */
  reason: string | null;
  prefix: string | null; service: string | null;
  /** this hub was moved here from another computer */
  importedFrom: { name: string; version: string; at: string } | null;
  /** the last lines of `<prefix>/state/hub-move.log` (a move that ran on this computer) */
  log: string[];
  /** a move started from this panel and not finished yet (this hub still runs: the move failed early or is starting) */
  started: { target: string; at: string } | null;
}

/** user@host as the hub reaches the new server: no spaces or shell characters, never starting with a dash (ssh options). */
export const validTarget = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9._:\[\]][A-Za-z0-9._:\[\]-]*$/.test(v) && v.length <= 255;
export const validFingerprint = (v: unknown): v is string => typeof v === 'string' && /^SHA256:[A-Za-z0-9+/=]{20,80}$/.test(v);

/** The JSON object the installer printed (the last line that parses), or an error object. */
export function parseCheck(stdout: string, stderr: string, code: number): any {
  const lines = stdout.split('\n').map(l => l.trim()).filter(Boolean).reverse();
  for (const l of lines) { if (!l.startsWith('{')) continue; try { return JSON.parse(l); } catch {} }
  const why = (stderr || stdout).trim().split('\n').filter(Boolean).pop();
  return { ok: false, error: why ? `The installer did not answer as expected (exit ${code}): ${why}` : `The installer did not answer (exit ${code}).` };
}

/** The arguments of the check and of the move; `check` adds --check --json. */
export function moveArgs(b: { target: string; sshPort?: number; trustHost?: string; acceptManualWork?: boolean; name?: string }, check: boolean): string[] {
  const a = ['hub', 'move', b.target];
  if (b.sshPort && b.sshPort !== 22) a.push('--ssh-port', String(b.sshPort));
  if (b.name) a.push('--name', b.name);
  if (b.trustHost) a.push('--trust-host', b.trustHost);
  if (check) a.push('--check', '--json');
  else { a.push('--yes'); if (b.acceptManualWork) a.push('--accept-manual-work'); }
  return a;
}

function tail(file: string, lines: number): string[] {
  try {
    const size = statSync(file).size, len = Math.min(size, 64 * 1024), buf = Buffer.alloc(len), fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
    return buf.toString('utf8').split('\n').filter(l => l.trim()).slice(-lines);
  } catch { return []; }
}

const defaultRunner: MoveRunner = {
  run: (bin, args, timeoutMs) => new Promise(resolve => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 << 20, env: process.env }, (err: any, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || err?.message || '') }));
  }),
  detach: (bin, args, systemd) => {
    // systemd stops every process of the hub's unit (its cgroup), so the move runs in a transient unit of its own;
    // launchd only stops the hub's process group, which a new session leaves.
    const [cmd, argv] = systemd ? ['systemd-run', ['--user', '--collect', '--quiet', `--unit=longhall-hub-move-${Date.now()}`, bin, ...args]] : [bin, args];
    const child = spawn(cmd, argv, { detached: true, stdio: 'ignore', env: process.env });
    child.on('error', () => {});
    child.unref();
  },
};

export class HubPlacementService {
  private lastCheck: { target: string; sshPort: number; at: number; blockers: number } | null = null;
  private startedMove: { target: string; at: string } | null = null;
  constructor(private version: string, private machine: () => string | null, private env: NodeJS.ProcessEnv = process.env,
    private runner: MoveRunner = defaultRunner, private now = () => Date.now()) {}

  private install(): { prefix: string; m: any; bin: string } | { reason: string } {
    const prefix = this.env.LONGHALL_PREFIX;
    if (!prefix) return { reason: 'This hub was not set up by the Longhall installer (it runs without an installation directory), so the panel cannot move it. Install Longhall with the installer on the new server and add your computers there, or move it by hand.' };
    let m: any = null;
    try { m = JSON.parse(readFileSync(join(prefix, 'install.json'), 'utf8')); } catch {}
    if (!m) return { reason: `No installation record in ${prefix}/install.json, so the panel cannot move this hub.` };
    if (m.mode !== 'hub') return { reason: 'This installation is not a hub.' };
    if (m.service === 'none') return { reason: 'This hub runs without installed services (--service none); the move needs the launchd or systemd services. Move it by hand (docs/installation.md, "Moving the hub").' };
    const bin = join(prefix, 'bin', 'longhall');
    if (!existsSync(bin)) return { reason: `The installer command ${bin} is missing; run longhall update on this computer first.` };
    return { prefix, m, bin };
  }

  placement(): HubPlacement {
    const i = this.install();
    const user = (() => { try { return userInfo().username; } catch { return this.env.USER || 'user'; } })();
    const ok = 'bin' in i;
    const imp = ok && i.m.importedFrom ? { name: String(i.m.importedFrom.name || ''), version: String(i.m.importedFrom.version || ''), at: String(i.m.importedFrom.at || '') } : null;
    return {
      version: this.version, machine: this.machine(), host: hostname(), user, platform: process.platform,
      movable: ok, reason: ok ? null : (i as any).reason, prefix: ok ? i.prefix : null, service: ok ? String(i.m.service || 'auto') : null,
      importedFrom: imp, log: ok ? tail(join(i.prefix, 'state', 'hub-move.log'), 40) : [], started: this.startedMove,
    };
  }

  private body(b: any) {
    if (!validTarget(b?.target)) throw new HttpError(400, 'PARAMS', 'target: the new server as user@address (no spaces)');
    const sshPort = b.sshPort === undefined || b.sshPort === null || b.sshPort === '' ? 22 : Number(b.sshPort);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) throw new HttpError(400, 'PARAMS', 'sshPort: 1-65535');
    if (b.trustHost !== undefined && b.trustHost !== null && !validFingerprint(b.trustHost)) throw new HttpError(400, 'PARAMS', 'trustHost: an SSH key fingerprint SHA256:...');
    if (b.name !== undefined && b.name !== null && b.name !== '' && (typeof b.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,29}$/.test(b.name))) throw new HttpError(400, 'PARAMS', 'name: lowercase letters, digits and dashes');
    return { target: b.target as string, sshPort, trustHost: b.trustHost || undefined, name: b.name || undefined, acceptManualWork: b.acceptManualWork === true };
  }

  /** `longhall hub move <target> --check --json`: the plan, or what is missing (host key, key login). */
  async check(raw: any): Promise<any> {
    const i = this.install();
    if (!('bin' in i)) throw new HttpError(409, 'NOT_MOVABLE', i.reason);
    const b = this.body(raw);
    const r = await this.runner.run(i.bin, moveArgs(b, true), 180_000);
    const out = parseCheck(r.stdout, r.stderr, r.code);
    this.lastCheck = out?.ok ? { target: b.target, sshPort: b.sshPort, at: this.now(), blockers: Array.isArray(out.plan?.blockers) ? out.plan.blockers.length : 0 } : null;
    return out;
  }

  /** Starts the move after a passing check of the same target in the last 15 minutes. */
  start(raw: any): { started: true; target: string } {
    const i = this.install();
    if (!('bin' in i)) throw new HttpError(409, 'NOT_MOVABLE', i.reason);
    const b = this.body(raw);
    const c = this.lastCheck;
    if (!c || c.target !== b.target || c.sshPort !== b.sshPort || this.now() - c.at > 15 * 60e3) throw new HttpError(409, 'CHECK_FIRST', 'Check the new server first (the check passes and is less than 15 minutes old).');
    if (c.blockers > 0 && !b.acceptManualWork) throw new HttpError(409, 'MANUAL_WORK', 'Some things need work by hand; confirm that you will handle them after the move.');
    const systemd = process.platform === 'linux' && spawnSync('systemd-run', ['--version'], { stdio: 'ignore' }).status === 0;
    this.runner.detach(i.bin, moveArgs({ ...b, trustHost: undefined }, false), systemd);
    this.startedMove = { target: b.target, at: new Date(this.now()).toISOString() };
    this.lastCheck = null;
    return { started: true, target: b.target };
  }
}
