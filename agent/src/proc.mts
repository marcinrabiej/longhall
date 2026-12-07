// Process tree (ps works the same on Linux and macOS) and detection of claude processes.
import { execFileSync } from 'node:child_process';

export interface Proc { pid: number; ppid: number; args: string }

/** 0.16.14: one `ps` (a synchronous call, 50-100 ms of a blocked event loop) serves the calls of the next PROC_SHARE_MS -
 * a session list, its Antigravity part and a burst of resolves each asked for their own. */
const PROC_SHARE_MS = 500;
let procShared: { at: number; procs: Map<number, Proc> } | null = null;

export function listProcesses(fresh = false): Map<number, Proc> {
  if (!fresh && procShared && Date.now() - procShared.at < PROC_SHARE_MS) return procShared.procs;
  const procs = listProcessesNow();
  procShared = { at: Date.now(), procs };
  return procs;
}

function listProcessesNow(): Map<number, Proc> {
  const out = new Map<number, Proc>();
  let text = '';
  try { text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 32 << 20 }); } catch { return out; }
  for (const l of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l);
    if (m) out.set(+m[1], { pid: +m[1], ppid: +m[2], args: m[3] });
  }
  return out;
}

const SUBCOMMANDS = new Set(['mcp', 'agents', 'auth', 'doctor', 'update', 'upgrade', 'install', 'plugin', 'plugins', 'logs', 'attach', 'stop', 'kill', 'rm', 'respawn', 'setup-token', 'purge', 'import', 'gateway', 'auto-mode', 'ultrareview']);

/** Whether args is an interactive claude process (not a subcommand like `claude mcp list` nor `claude -p`). */
export function isClaudeArgs(args: string): boolean {
  const toks = args.trim().split(/\s+/);
  const first = toks[0] || '';
  const isBin = /(^|\/)claude$/.test(first) || /\/claude\/versions\/[^/\s]+$/.test(first);
  if (!isBin) return false;
  if (toks[1] && SUBCOMMANDS.has(toks[1])) return false;
  if (toks.includes('-p') || toks.includes('--print')) return false;
  return true;
}

export function isHeadlessClaudeArgs(args: string): boolean {
  const toks = args.trim().split(/\s+/);
  const first = toks[0] || '';
  const isBin = /(^|\/)claude$/.test(first) || /\/claude\/versions\/[^/\s]+$/.test(first);
  return isBin && (toks.includes('-p') || toks.includes('--print'));
}

export interface ClaudeArgs {
  resume: string | null; sessionId: string | null; name: string | null; model: string | null; effort: string | null;
  permissionMode: string | null; remoteControl: boolean; settings: string | null;
}

/** Extracts known flags from the command line (ps drops quotes - a name with spaces is guessed up to the next flag). */
export function parseClaudeArgs(args: string): ClaudeArgs {
  const toks = args.trim().split(/\s+/).slice(1);
  const r: ClaudeArgs = { resume: null, sessionId: null, name: null, model: null, effort: null, permissionMode: null, remoteControl: false, settings: null };
  const takeUntilFlag = (i: number) => { const parts: string[] = []; while (i < toks.length && !/^--?[A-Za-z]/.test(toks[i])) parts.push(toks[i++]); return parts.join(' '); };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const next = toks[i + 1];
    if (t === '--resume' || t === '-r') { if (next && !next.startsWith('-')) r.resume = next; }
    else if (t === '--session-id') r.sessionId = next ?? null;
    else if (t === '--name' || t === '-n') r.name = takeUntilFlag(i + 1) || null;
    else if (t === '--model') r.model = next ?? null;
    else if (t === '--effort') r.effort = next ?? null;
    else if (t === '--permission-mode') r.permissionMode = next ?? null;
    else if (t === '--settings') r.settings = next ?? null;
    else if (t === '--remote-control') { r.remoteControl = true; const v = takeUntilFlag(i + 1); if (v && !r.name) r.name = v; }
  }
  return r;
}

export function descendants(procs: Map<number, Proc>, root: number): Proc[] {
  const children = new Map<number, Proc[]>();
  for (const p of procs.values()) {
    const a = children.get(p.ppid) || [];
    a.push(p); children.set(p.ppid, a);
  }
  const out: Proc[] = [];
  const stack = [root];
  const seen = new Set<number>();
  while (stack.length) {
    const pid = stack.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    for (const c of children.get(pid) || []) { out.push(c); stack.push(c.pid); }
  }
  return out;
}

/** claude processes in a subtree (including the root itself - e.g. a pane where claude is the only process). */
export function claudeInTree(procs: Map<number, Proc>, root: number): Proc[] {
  const res: Proc[] = [];
  const self = procs.get(root);
  if (self && isClaudeArgs(self.args)) res.push(self);
  for (const p of descendants(procs, root)) if (isClaudeArgs(p.args)) res.push(p);
  // only the "topmost" claude processes (claude may have claude children, e.g. a background subagent)
  const pids = new Set(res.map(p => p.pid));
  return res.filter(p => !pids.has(p.ppid));
}

export function claudeAncestor(procs: Map<number, Proc>, pid: number): number | null {
  let p = pid, n = 0;
  while (p > 1 && n++ < 15) {
    const pr = procs.get(p);
    if (!pr) return null;
    if (isClaudeArgs(pr.args)) return pr.pid;
    p = pr.ppid;
  }
  return null;
}

export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; }
}
