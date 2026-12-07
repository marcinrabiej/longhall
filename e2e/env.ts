// E2E targets. Values come from an env file ($LONGHALL_E2E_ENV, else ~/.config/longhall/e2e.env; see e2e.example.env)
// and the process environment, which wins. Specs never hardcode hosts, users, paths or session names.
//
// Local paths (ssh key in LONGHALL_E2E_HUB_SSH, local test dir, screenshots dir) get `~` / `$HOME` expanded here.
// Remote paths (test dir, real repos) are expanded on the remote machine with remotePath().
// The remote test machine (LONGHALL_E2E_MACHINE) is assumed to be the hub: shell checks on it run through hub().
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const E2E_DIR = dirname(fileURLToPath(import.meta.url));

/** `~`, `~/x`, `$HOME/x`, `${HOME}/x` -> local home. */
export function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p.replace(/^\$\{HOME\}|^\$HOME(?=\/|$)/, homedir());
}

/** KEY=VALUE lines; `#` comments, optional `export `, optional single or double quotes. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    const q = /^(["'])(.*)\1$/.exec(v);
    if (q) v = q[2];
    else v = v.replace(/\s+#.*$/, '').trim();
    out[m[1]] = v;
  }
  return out;
}

function loadEnvFile(): { path: string | null; vars: Record<string, string> } {
  const explicit = process.env.LONGHALL_E2E_ENV;
  const path = explicit ? expandHome(explicit) : join(homedir(), '.config', 'longhall', 'e2e.env');
  if (!existsSync(path)) {
    if (explicit) throw new Error(`LONGHALL_E2E_ENV=${explicit}: file not found`);
    return { path: null, vars: {} };
  }
  return { path, vars: parseEnvFile(readFileSync(path, 'utf8')) };
}

const file = loadEnvFile();
/** Process env wins over the file. */
const get = (k: string): string => (process.env[k] ?? file.vars[k] ?? '').trim();
const list = (k: string): string[] => get(k).split(',').map(s => s.trim()).filter(Boolean);
const opt = (k: string): string | null => get(k) || null;
const localPath = (p: string): string => { const e = expandHome(p); return isAbsolute(e) ? e : resolve(E2E_DIR, e); };

export const E2E = {
  envFile: file.path,
  /** panel URL as seen from the machine running Playwright */
  baseUrl: get('LONGHALL_URL') || 'http://localhost:8740',
  /** ssh args to reach the hub (where longhall-server runs); empty = hub commands run locally */
  hubSsh: get('LONGHALL_E2E_HUB_SSH').split(/\s+/).filter(Boolean).map(a => (a.startsWith('~') || a.startsWith('$HOME') || a.startsWith('${HOME}') ? expandHome(a) : a)),
  /** remote test machine name in the panel */
  machine: opt('LONGHALL_E2E_MACHINE'),
  /** machine name of the computer running Playwright */
  localMachine: opt('LONGHALL_E2E_LOCAL_MACHINE'),
  /** test dir on the remote machine (raw; may start with ~, see remotePath) */
  testDir: opt('LONGHALL_E2E_TEST_DIR'),
  /** test dir on the local machine (absolute) */
  localTestDir: get('LONGHALL_E2E_LOCAL_TEST_DIR') ? localPath(get('LONGHALL_E2E_LOCAL_TEST_DIR')) : null,
  shotsDir: localPath(get('LONGHALL_E2E_SHOTS_DIR') || 'screenshots'),
  /** tmux sessions that must never be touched (asserted unchanged at the end of each spec) */
  protectedSessions: list('LONGHALL_E2E_PROTECTED_SESSIONS'),
  /** ssh user and key (path on the hub) for the "Add machine" bootstrap test */
  bootstrapUser: opt('LONGHALL_E2E_BOOTSTRAP_USER'),
  bootstrapKey: opt('LONGHALL_E2E_BOOTSTRAP_KEY'),
  /** name of an existing unmanaged tmux session on the remote machine that read-only tests may open */
  unmanagedSessionName: opt('LONGHALL_E2E_UNMANAGED_SESSION_NAME'),
  /** absolute repo paths on the remote machine for the opt-in read-only Builder test (BOARD_REAL_REPOS=1) */
  realRepos: list('LONGHALL_E2E_REAL_REPOS'),
  /** Longhall install dir on the hub / remote machine (server.mjs, mcp.mjs, agent CLI, hooks-test-short.json) */
  installDir: get('LONGHALL_E2E_INSTALL_DIR') || '~/.local/share/longhall',
  /** Codex spec (0.11.0): machine with Codex (default: the local machine), directory for new throwaway threads, cheapest model, live turn opt-in */
  codexMachine: opt('LONGHALL_E2E_CODEX_MACHINE'),
  codexDir: opt('LONGHALL_E2E_CODEX_DIR'),
  codexModel: opt('LONGHALL_E2E_CODEX_MODEL'),
  codexLive: get('LONGHALL_E2E_CODEX_LIVE') === '1',
};

/** Env var names each config field comes from (for skip messages). */
const VAR = {
  machine: 'LONGHALL_E2E_MACHINE', localMachine: 'LONGHALL_E2E_LOCAL_MACHINE', testDir: 'LONGHALL_E2E_TEST_DIR',
  localTestDir: 'LONGHALL_E2E_LOCAL_TEST_DIR', bootstrapUser: 'LONGHALL_E2E_BOOTSTRAP_USER', bootstrapKey: 'LONGHALL_E2E_BOOTSTRAP_KEY',
  unmanagedSessionName: 'LONGHALL_E2E_UNMANAGED_SESSION_NAME', realRepos: 'LONGHALL_E2E_REAL_REPOS',
} as const;
export type Need = keyof typeof VAR;

/**
 * Null when every listed setting is present, else a readable reason for test.skip():
 *   const why = missing('machine', 'testDir'); test.skip(!!why, why!);
 */
export function missing(...need: Need[]): string | null {
  const lack = need.filter(k => { const v = E2E[k]; return Array.isArray(v) ? v.length === 0 : !v; }).map(k => VAR[k]);
  if (!lack.length) return null;
  return `needs ${lack.join(', ')} (set in ${file.path || '~/.config/longhall/e2e.env'} or the environment; see e2e/e2e.example.env)`;
}

/** Same as missing(), but throws (for setup code that cannot skip). */
export function required(...need: Need[]): void {
  const why = missing(...need);
  if (why) throw new Error(`e2e: ${why}`);
}

/** Shell command on the local machine (bash -lc). */
export function local(cmd: string): string {
  return execFileSync('bash', ['-lc', cmd], { encoding: 'utf8' }).trim();
}

/** Shell command on the hub: `ssh -o BatchMode=yes <LONGHALL_E2E_HUB_SSH> <cmd>`, or locally when LONGHALL_E2E_HUB_SSH is empty. */
export function hub(cmd: string): string {
  if (!E2E.hubSsh.length) return local(cmd);
  return execFileSync('ssh', ['-o', 'BatchMode=yes', ...E2E.hubSsh, cmd], { encoding: 'utf8' }).trim();
}

let remoteHomeCache: string | null = null;
/** $HOME on the hub / remote test machine. */
export function remoteHome(): string {
  if (remoteHomeCache == null) remoteHomeCache = hub('printf %s "$HOME"');
  return remoteHomeCache;
}

/** Expands a leading `~` / `$HOME` with the remote home (Longhall recipes need absolute paths). */
export function remotePath(p: string): string {
  if (!/^(~(\/|$)|\$HOME(\/|$)|\$\{HOME\})/.test(p)) return p;
  return p.replace(/^~|^\$\{HOME\}|^\$HOME/, remoteHome());
}

/** Absolute remote test dir (requires LONGHALL_E2E_TEST_DIR). */
export function remoteTestDir(): string {
  required('testDir');
  return remotePath(E2E.testDir!).replace(/\/+$/, '');
}

// ---------- 0.16.12: keep e2e load off the user's own machine while they work ----------

/** Working hours on the local machine (Mon-Fri 8:00-20:00 local time): tests with real sessions there are skipped. */
export function workingHours(d = new Date()): boolean {
  const day = d.getDay(), h = d.getHours();
  return day >= 1 && day <= 5 && h >= 8 && h < 20;
}

/**
 * Why a test that loads the local machine's agent (real sessions there) must not run now, or null. The agent of the
 * user's own computer serves their sessions; e2e runs on it (creating, killing, polling sessions) coincided with
 * missed pings (6.11.2026). LONGHALL_E2E_FORCE=1 runs them anyway.
 */
export function localLoadBlocked(): string | null {
  if (process.env.LONGHALL_E2E_FORCE === '1') return null;
  return workingHours() ? 'real sessions on the local machine only outside working hours (Mon-Fri 8-20) - set LONGHALL_E2E_FORCE=1 to run now' : null;
}

/**
 * Where a test that just needs a real (idle) session puts it: the remote test machine when configured (its agent is
 * next to the hub, not the user's computer), else the local one (outside working hours). `why` = reason to skip.
 */
export function sessionTarget(): { machine: string; cwd: string; remote: boolean; why: string | null } {
  if (E2E.machine && E2E.testDir) return { machine: E2E.machine, cwd: remoteTestDir(), remote: true, why: null };
  const why = missing('localMachine', 'localTestDir') || localLoadBlocked();
  return { machine: E2E.localMachine || '', cwd: E2E.localTestDir || '', remote: false, why };
}
