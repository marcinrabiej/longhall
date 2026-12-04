// 0.20.0: is each engine (Claude Code, Codex, Antigravity) installed and signed in on this machine? `engines.status`
// for the panel's setup page. Read-only: Claude Code answers `claude auth status --json` (ClaudeAuthProbe), Codex
// `codex login status` (exit 0 "Logged in using ..." / exit 1 "Not logged in"), Antigravity `agy models` (it lists the
// models only when signed in; "Please sign in ..." otherwise). No call starts a session or opens a TUI. An answer the
// parser does not recognise is "cannot tell" (signedIn null + detail), never a false "signed out".
import { execFile } from 'node:child_process';
import type { ClaudeAuthStatus } from './claudeauth.mjs';

export type EngineId = 'claude' | 'codex' | 'antigravity';
export const ENGINE_IDS: EngineId[] = ['claude', 'codex', 'antigravity'];

export interface EngineProbe {
  id: EngineId;
  installed: boolean;
  enabled: boolean;
  version: string | null;
  binary: string | null;
  /** true / false; null = cannot tell (unknown output, timeout, disabled, not installed) */
  signedIn: boolean | null;
  account: string | null;
  detail: string | null;
}
export interface EnginesStatus { checkedAt: string; engines: EngineProbe[] }

/** What the agent knows about a tool's installation (machineInfo's sources). */
export interface EngineInstall { installed: boolean; enabled: boolean; version: string | null; binary: string | null }
export interface CliResult { code: number; stdout: string; stderr: string }
export type EngineRunner = (cmd: string, args: string[], env?: Record<string, string>) => Promise<CliResult>;

export interface EngineDeps {
  claude: () => Promise<EngineInstall>;
  claudeAuth: (fresh: boolean) => Promise<ClaudeAuthStatus>;
  codex: () => Promise<EngineInstall>;
  /** extra environment of `codex login status` (CODEX_HOME of the adapter) */
  codexEnv?: () => Record<string, string>;
  agy: () => Promise<EngineInstall>;
  run?: EngineRunner;
}

const CLI_TIMEOUT_MS = 20000;
const lines = (s: string) => s.split('\n').map(x => x.trim()).filter(Boolean);
const firstLine = (s: string) => lines(s)[0]?.slice(0, 300) || null;

export const defaultEngineRunner: EngineRunner = (cmd, args, env) => new Promise(resolve => {
  execFile(cmd, args, { timeout: CLI_TIMEOUT_MS, encoding: 'utf8', env: { ...process.env, ...(env || {}) } }, (err: any, stdout, stderr) => {
    const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
    const why = err && err.killed ? `timed out after ${CLI_TIMEOUT_MS / 1000} s` : err && typeof err.code !== 'number' ? String(err.message || err) : '';
    resolve({ code, stdout: stdout || '', stderr: stderr || why });
  });
});

type Login = { signedIn: boolean | null; account: string | null; detail: string | null };

/**
 * `codex login status` (codex-rs cli/src/login.rs): prints to stderr "Logged in using ChatGPT" / "Logged in using an
 * API key - sk-***" / "API key configured - ..." / "Logged in using <other method>" with exit 0, "Not logged in" with
 * exit 1, "Error checking login status: ..." with exit 1. Masked keys are never passed on (the text after " - " is cut).
 */
export function parseCodexLogin(r: CliResult): Login {
  const all = lines(`${r.stderr}\n${r.stdout}`);
  if (all.some(l => /^not logged in\b/i.test(l))) return { signedIn: false, account: null, detail: 'Codex is not signed in' };
  const ok = all.find(l => /^(logged in using|api key configured)\b/i.test(l));
  if (r.code === 0 && ok) {
    const how = ok.split(' - ')[0].trim();
    return { signedIn: true, account: /chatgpt/i.test(how) ? 'ChatGPT account' : /api key/i.test(how) ? 'API key' : null, detail: how };
  }
  const err = all.find(l => /error checking login status/i.test(l)) || all[0];
  return { signedIn: null, account: null, detail: `could not tell whether Codex is signed in${err ? `: ${err.slice(0, 200)}` : ` (codex login status exited with ${r.code})`} - run \`codex login status\` in a terminal` };
}

/**
 * `agy models` (Antigravity CLI 1.5): signed in -> exit 0 and "<id>\t<display name>" lines on stdout; signed out ->
 * exit 1 and "Error: Please sign in to view available models. Launch the CLI without arguments to sign in." on stderr
 * (checked against agy 1.5.14 with an empty home). Anything else (network error, an older CLI) is "cannot tell".
 */
export function parseAgyLogin(r: CliResult): Login {
  const all = lines(`${r.stderr}\n${r.stdout}`);
  const signIn = all.find(l => /please sign in|not signed in|sign in to|log ?in required|not logged in|unauthenticated/i.test(l));
  if (signIn) return { signedIn: false, account: null, detail: 'Antigravity CLI is not signed in' };
  const models = lines(r.stdout).filter(l => /^[\w.:\/-]+\t\S/.test(l));
  if (r.code === 0 && models.length) return { signedIn: true, account: null, detail: null };
  const err = all.filter(l => !/^fetching available models/i.test(l))[0];
  return { signedIn: null, account: null, detail: `could not tell whether agy is signed in${err ? `: ${err.slice(0, 200)}` : ` (agy models exited with ${r.code})`} - run \`agy\` once in a terminal and sign in` };
}

const notInstalled = (id: EngineId, i: EngineInstall): EngineProbe => ({ id, ...i, installed: false, signedIn: null, account: null, detail: null });
const disabled = (id: EngineId, i: EngineInstall): EngineProbe => ({ id, ...i, signedIn: null, account: null, detail: `${id === 'codex' ? 'Codex' : 'Antigravity'} sessions are disabled in the agent config (agent.json ${id}.enabled: false)` });

/** Cached probe of all three engines: one probe at a time, an answer younger than `maxAgeMs` is reused unless `fresh`. */
export class EnginesProbe {
  private last: EnginesStatus | null = null;
  private lastMs = 0;
  private inflight: Promise<EnginesStatus> | null = null;
  constructor(private deps: EngineDeps, private maxAgeMs = 5 * 60e3, private freshReuseMs = 5e3) {}

  status(fresh = false): Promise<EnginesStatus> {
    if (this.inflight) return this.inflight;
    // "fresh" (Check again) still reuses an answer from the last few seconds (double clicks, two panels)
    if (this.last && Date.now() - this.lastMs < (fresh ? this.freshReuseMs : this.maxAgeMs)) return Promise.resolve(this.last);
    this.inflight = this.probe(fresh).then(r => { this.last = r; this.lastMs = Date.now(); return r; }).finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async probe(fresh: boolean): Promise<EnginesStatus> {
    const run = this.deps.run || defaultEngineRunner;
    const safe = async (id: EngineId, f: () => Promise<EngineProbe>): Promise<EngineProbe> => {
      try { return await f(); } catch (e: any) { return { id, installed: false, enabled: id === 'claude', version: null, binary: null, signedIn: null, account: null, detail: `check failed: ${String(e?.message || e).slice(0, 200)}` }; }
    };
    const claude = safe('claude', async () => {
      const i = await this.deps.claude();
      if (!i.installed) return notInstalled('claude', { ...i, enabled: true });
      const a = await this.deps.claudeAuth(fresh).catch((e: any): ClaudeAuthStatus => ({ loggedIn: null, expiresAt: null, email: null, method: null, subscription: null, checkedAt: new Date().toISOString(), error: String(e?.message || e) }));
      return { id: 'claude', ...i, enabled: true, signedIn: a.loggedIn, account: a.email, detail: a.loggedIn === true ? null : a.error || (a.loggedIn === false ? 'Claude Code is not signed in' : null) };
    });
    const codex = safe('codex', async () => {
      const i = await this.deps.codex();
      if (!i.installed || !i.binary) return notInstalled('codex', i);
      if (!i.enabled) return disabled('codex', i);
      return { id: 'codex', ...i, ...parseCodexLogin(await run(i.binary, ['login', 'status'], this.deps.codexEnv?.())) };
    });
    const agy = safe('antigravity', async () => {
      const i = await this.deps.agy();
      if (!i.installed || !i.binary) return notInstalled('antigravity', i);
      if (!i.enabled) return disabled('antigravity', i);
      return { id: 'antigravity', ...i, ...parseAgyLogin(await run(i.binary, ['models'])) };
    });
    return { checkedAt: new Date().toISOString(), engines: await Promise.all([claude, codex, agy]) };
  }
}

/** The resolved path of a command name (absolute paths as they are); null = not on PATH. */
export function onPath(cmd: string, exists: (p: string) => boolean, envPath = process.env.PATH || ''): string | null {
  if (!cmd) return null;
  if (cmd.includes('/')) return exists(cmd) ? cmd : null;
  for (const d of envPath.split(':').filter(Boolean)) { const p = `${d.replace(/\/$/, '')}/${cmd}`; if (exists(p)) return p; }
  return null;
}
