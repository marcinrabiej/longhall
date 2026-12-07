// Antigravity CLI sessions (0.14.0): recipes, the start command, process detection and finding the conversation of a
// running `agy` process. Pure functions plus cheap file reads (tests: test/agy.test.mts).
//
// Verified on agy 1.4.12 (hub): flags --model, --effort, --mode accept-edits|auto|plan, --remote-control,
// --conversation <id> (resume; an unknown id is ignored with a warning, so a new conversation can not be given its id
// up front), --log-file. A conversation id exists only after the first message; the process then holds
// `<home>/presence/<id>.lock` open and its log says "Created conversation <id>" (a resumed one: "Streaming
// conversation <id>"). `--dangerously-skip-permissions` is never used.
import { readFileSync, readdirSync, readlinkSync, statSync, openSync, readSync, closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { profileAgyArgs, profileEnv } from '../profiles.mjs';
import { shQuote, EFFORTS, CONTROL_CHARS, noControl } from '../recipe.mjs';

/** Execution modes of `agy --mode`; "default" = no flag (agy asks before tool calls). */
export const AGY_MODES = ['default', 'accept-edits', 'auto', 'plan'];
export const AGY_EFFORTS = EFFORTS;

export interface AgyRecipe {
  skillLaunch?: string;
  tool: 'antigravity';
  /** Longhall's own id of the session (stable; the agy conversation id is known only after the first message) */
  sessionId: string;
  machine?: string;
  cwd: string;
  name: string;
  model: string | null;
  effort: string | null;
  mode: string | null;
  remoteControl: boolean;
  sandbox: boolean;
  /** 0.16.13: more workspace directories (--add-dir): files there need no "outside workspace" approval */
  addDirs?: string[];
  /** agy conversation id once known (resume with --conversation) */
  conversationId: string | null;
  /** --log-file of the process: the conversation id is read from it */
  logFile: string | null;
  tmux?: { session: string; window: number | null; pane: string | null } | null;
  createdAt: string;
  updatedAt?: string;
  createdBy?: string;
  orderId?: string | null;
  /** 0.18.29: Longhall role (its text goes in through the plugin's hook) */
  role?: string | null;
  /** 0.18.29: the session's team MCP config (only the agent writes it) */
  workerMcp?: string | null;
  /** 0.18.29: environment and --settings file of the process (only the agent writes them) */
  runtime?: { settingsFile: string | null; env: Record<string, string> } | null;
  /** 0.24.0: account profile (profiles.mts): its own --app_data_dir and file token storage; none = default logins */
  profile?: string | null;
  /** Clear (0.16.3): the Longhall session this one continues after /clear, when, and the one that took over the pane */
  clearedFrom?: string | null;
  clearedAt?: string | null;
  supersededBy?: string | null;
}

const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;

/**
 * 0.23.29: the effort an agy model id carries ("gemini-3.8-flash-low" -> "low"); null for an id without one. agy 1.5
 * treats such an id as the whole choice: `--effort` next to it is refused ("--effort is not supported for model ..."),
 * and one that differs ("--model gemini-3.8-flash-low conflicts with --effort=high") makes agy drop the model flag and
 * run its last-used model instead - the session then ran a model nobody picked while Longhall showed the recipe's.
 */
export function agyModelEffort(model: string | null | undefined): string | null {
  const m = /-(low|medium|high|xhigh|max)$/i.exec(String(model || ''));
  return m ? m[1].toLowerCase() : null;
}
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Validates a recipe for a new agy session (Error with a user-readable message). */
export function validateAgyRecipe(r: any): AgyRecipe {
  if (!r || typeof r !== 'object') throw new Error('recipe: object required');
  if (typeof r.cwd !== 'string' || !r.cwd.startsWith('/')) throw new Error('recipe.cwd: absolute path required');
  if (r.model != null && r.model !== '' && (typeof r.model !== 'string' || !MODEL_RE.test(r.model))) throw new Error('recipe.model: a model id from `agy models`');
  if (r.effort != null && r.effort !== '' && !AGY_EFFORTS.includes(r.effort)) throw new Error(`recipe.effort: one of ${AGY_EFFORTS.join(', ')}`);
  if (r.mode != null && r.mode !== '' && !AGY_MODES.includes(r.mode)) throw new Error(`recipe.mode: one of ${AGY_MODES.join(', ')}`);
  const own = agyModelEffort(r.model);
  if (own && r.effort && r.effort !== own) throw new Error(`recipe.effort: model ${r.model} already sets effort ${own} - agy refuses --effort ${r.effort} with it and would run another model; pick the model id with the effort you want`);
  // no free-form flags: the only way to skip permissions would be --dangerously-skip-permissions
  if (r.extraArgs !== undefined && (!Array.isArray(r.extraArgs) || r.extraArgs.length)) throw new Error('recipe.extraArgs: not supported for Antigravity sessions');
  if (r.permissionMode === 'bypassPermissions' || r.dangerouslySkipPermissions) throw new Error('skipping permissions is forbidden in Longhall');
  if (r.profile != null && r.profile !== '' && (typeof r.profile !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(r.profile))) throw new Error('recipe.profile: a profile id');
  if (r.role != null && r.role !== '' && (typeof r.role !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(r.role))) throw new Error('recipe.role: a role name');
  // 0.26.7: display text, typed into the shell as an argument - control characters become spaces
  const name = typeof r.name === 'string' ? noControl(r.name).slice(0, 120) : '';
  if (CONTROL_CHARS.test(String(r.cwd ?? '')) || (r.model != null && CONTROL_CHARS.test(String(r.model)))) throw new Error('recipe: no control characters in cwd or model');
  if (!name) throw new Error('recipe.name: name required');
  const addDirs = validateAddDirs(r.addDirs);
  return {
    tool: 'antigravity', sessionId: typeof r.sessionId === 'string' ? r.sessionId : '', cwd: r.cwd.replace(/\/+$/, '') || '/', name,
    model: r.model || null, effort: own || r.effort || null, mode: r.mode && r.mode !== 'default' ? r.mode : null,
    remoteControl: r.remoteControl === true, sandbox: r.sandbox === true, ...(addDirs.length ? { addDirs } : {}),
    conversationId: typeof r.conversationId === 'string' && UUID_RE.test(r.conversationId) ? r.conversationId : null,
    logFile: typeof r.logFile === 'string' ? r.logFile : null,
    createdAt: typeof r.createdAt === 'string' ? r.createdAt : new Date().toISOString(),
    ...(r.orderId != null ? { orderId: String(r.orderId) } : {}),
    ...(r.role ? { role: r.role } : {}),
    ...(r.profile && r.profile !== 'default' ? { profile: r.profile } : {}),
  };
}

/** 0.16.13: extra workspace directories - absolute paths, no "..", at most 20 (an empty list = none). */
export function validateAddDirs(v: any): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new Error('recipe.addDirs: a list of absolute directory paths');
  if (v.length > 20) throw new Error('recipe.addDirs: at most 20 directories');
  const out: string[] = [];
  for (const d of v) {
    if (typeof d !== 'string' || !d.startsWith('/') || d.split('/').includes('..') || CONTROL_CHARS.test(d)) throw new Error(`recipe.addDirs: absolute path without ".." required (${String(d).slice(0, 80)})`);
    const n = d.replace(/\/+$/, '') || '/';
    if (n === '/') throw new Error('recipe.addDirs: not the whole file system');
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

/** agy arguments from a recipe; resume = continue the recipe's conversation (when known). */
export function buildAgyArgs(r: AgyRecipe, o: { resume: boolean }): string[] {
  // 0.24.0: a profile's own data dir (conversations, its login) first - agy takes it as a global flag
  const a: string[] = [...profileAgyArgs(r.profile)];
  if (o.resume && r.conversationId) a.push('--conversation', r.conversationId);
  if (r.model) a.push('--model', r.model);
  if (r.effort && !agyModelEffort(r.model)) a.push('--effort', r.effort); // 0.23.29: an id with an effort is the whole choice
  if (r.mode && r.mode !== 'default') a.push('--mode', r.mode);
  if (r.remoteControl) a.push('--remote-control');
  if (r.sandbox) a.push('--sandbox');
  for (const d of r.addDirs || []) a.push('--add-dir', d);
  if (r.logFile) a.push('--log-file', r.logFile);
  if (r.runtime?.settingsFile) a.push('--settings', r.runtime.settingsFile);
  if (a.some(x => /dangerously/i.test(x))) throw new Error('forbidden flag');
  return a;
}

/** Full line typed into the pane shell. */
export function buildAgyCommand(r: AgyRecipe, agyPath: string, o: { resume: boolean }): string {
  const env = Object.entries({ ...(r.runtime?.env || {}), ...profileEnv(r.profile, 'antigravity') }).map(([k, v]) => `${k}=${v}`);
  return [...(env.length ? ['env', ...env] : []), agyPath, ...buildAgyArgs(r, o)].map(shQuote).join(' ');
}

const SUBCOMMANDS = new Set(['agent', 'agents', 'changelog', 'help', 'install', 'mcp', 'mic-serve', 'models', 'plugin', 'plugins', 'remote-control', 'update']);

/** An interactive agy TUI process (not a subcommand like `agy models`, not `agy -p`). */
export function isAgyArgs(args: string): boolean {
  const toks = args.trim().split(/\s+/);
  if (!/(^|\/)agy$/.test(toks[0] || '')) return false;
  if (toks[1] && SUBCOMMANDS.has(toks[1])) return false;
  if (toks.some(t => t === '-p' || t === '--print' || t === '--prompt' || t.startsWith('--print=') || t.startsWith('--prompt='))) return false;
  return true;
}

export interface AgyArgs { model: string | null; effort: string | null; mode: string | null; conversation: string | null; remoteControl: boolean; logFile: string | null; continue: boolean }

/** Known flags from a ps command line (`--flag value` and `--flag=value`). */
export function parseAgyArgs(args: string): AgyArgs {
  const toks = args.trim().split(/\s+/).slice(1);
  const r: AgyArgs = { model: null, effort: null, mode: null, conversation: null, remoteControl: false, logFile: null, continue: false };
  for (let i = 0; i < toks.length; i++) {
    const [flag, inline] = toks[i].includes('=') ? [toks[i].slice(0, toks[i].indexOf('=')), toks[i].slice(toks[i].indexOf('=') + 1)] : [toks[i], null];
    const val = () => inline ?? toks[++i] ?? null;
    switch (flag) {
      case '--model': r.model = val(); break;
      case '--effort': r.effort = val(); break;
      case '--mode': r.mode = val(); break;
      case '--conversation': r.conversation = val(); break;
      case '--log-file': r.logFile = val(); break;
      case '--remote-control': r.remoteControl = true; break;
      case '-c': case '--continue': r.continue = true; break;
    }
  }
  return r;
}

/** agy processes in a pane's process subtree (only the topmost: agy starts MCP servers as children). */
export function agyInTree(procs: Map<number, { pid: number; ppid: number; args: string }>, root: number): { pid: number; ppid: number; args: string }[] {
  const kids = new Map<number, { pid: number; ppid: number; args: string }[]>();
  for (const p of procs.values()) (kids.get(p.ppid) || kids.set(p.ppid, []).get(p.ppid)!).push(p);
  const out: { pid: number; ppid: number; args: string }[] = [];
  const walk = (pid: number, depth: number) => {
    if (depth > 12) return;
    const p = procs.get(pid);
    if (p && isAgyArgs(p.args)) { out.push(p); return; }
    for (const c of kids.get(pid) || []) walk(c.pid, depth + 1);
  };
  walk(root, 0);
  return out;
}

/** Home of the Antigravity CLI (conversations, brain, presence, logs). */
export const agyHome = (configured?: string | null) => configured || process.env.ANTIGRAVITY_CLI_HOME || join(homedir(), '.gemini', 'antigravity-cli');

/** The last conversation id the CLI log names ("Created conversation <id>" or "Streaming conversation <id>"). */
export function conversationFromLog(text: string): string | null {
  const re = /(?:Created conversation|Streaming conversation|Forwarding user message to conversation) ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;
  let last: string | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) last = m[1];
  return last;
}

/** Last `bytes` of a file as text ('' when missing). */
export function readTail(path: string, bytes = 256 << 10): string {
  try {
    const size = statSync(path).size;
    const len = Math.min(size, bytes);
    const fd = openSync(path, 'r');
    try { const b = Buffer.alloc(len); readSync(fd, b, 0, len, size - len); return b.toString('utf8'); } finally { closeSync(fd); }
  } catch { return ''; }
}

/**
 * Conversation of a live agy process from its open files (Linux /proc): the presence lock it holds, else the CLI log
 * it writes. null on macOS (no /proc) and when the process has no conversation yet. Never opens token files: only
 * symlink targets are read, and only the log file's tail.
 */
export function conversationOfPid(pid: number, procRoot = '/proc'): { conversationId: string | null; logFile: string | null } {
  let conv: string | null = null, log: string | null = null;
  let fds: string[] = [];
  try { fds = readdirSync(join(procRoot, String(pid), 'fd')); } catch { return { conversationId: null, logFile: null }; }
  for (const fd of fds) {
    let t = '';
    try { t = readlinkSync(join(procRoot, String(pid), 'fd', fd)); } catch { continue; }
    const m = /\/presence\/([0-9a-f-]{36})\.lock$/.exec(t);
    if (m && UUID_RE.test(m[1])) conv = m[1];
    else if (/antigravity-cli\/log\/cli-[^/]+\.log$/.test(t) || /\.log$/.test(t) && fd === '1') log = log || t;
  }
  if (!conv && log) conv = conversationFromLog(readTail(log));
  return { conversationId: conv, logFile: log };
}

/** Transcript of a conversation: brain/<id>/.system_generated/logs/transcript_full.jsonl (else transcript.jsonl). */
export function agyTranscriptPath(home: string, conversationId: string | null | undefined): string | null {
  if (!conversationId || !UUID_RE.test(conversationId)) return null;
  const dir = join(home, 'brain', conversationId, '.system_generated', 'logs');
  for (const f of ['transcript_full.jsonl', 'transcript.jsonl']) if (existsSync(join(dir, f))) return join(dir, f);
  return null;
}

/** The CLI version from `agy --version` output ("1.4.12"). */
export const parseAgyVersion = (out: string): string | null => /(\d+\.\d+\.\d+)/.exec(out || '')?.[1] ?? null;

/** A JSON file or null. */
export function readJson(path: string): any { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }
