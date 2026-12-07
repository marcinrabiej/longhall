// Server configuration: <configDir>/server.json (created on first start, chmod 600).
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { configDir } from '../../collector/src/lib/userconfig.mjs';

export const HOME = homedir();
export const expandHome = (p: string) => (p === '~' ? HOME : p.startsWith('~/') ? join(HOME, p.slice(2)) : p);
/** Time zone of the server process (default for routines and labels when server.json has no `timezone`). */
export const systemTimeZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
/** Default machine name: the host name without a `.local` suffix. */
export const localMachineName = (): string => hostname().replace(/\.local$/, '') || 'local';

export interface MachineDef {
  name: string;
  /** local = unix socket of the agent on this machine (also a reverse tunnel from another machine); ssh = `ssh <args> node <agent.mjs> connect` */
  type: 'local' | 'ssh';
  socket?: string;
  ssh?: string[];
  agentPath?: string;
  /** 0.16.17: the hub's address as seen from that machine, for the team MCP of the sessions Longhall starts there (default http://localhost:8740 - the hub itself or the SSH tunnel) */
  hubUrl?: string;
  node?: string;
  tz?: string;
  /** environment for `agent.mjs connect` (e.g. LONGHALL_PREFIX of an isolated install) */
  env?: Record<string, string>;
  /** machine added in the panel (bootstrap): install prefix, ssh target, directories - used for removal and uninstall */
  bootstrap?: { prefix: string | null; agentName: string; host: string; user: string; port?: number | null; keyPath?: string | null; jump?: string | null; home?: string | null; platform?: string | null; directories?: string[]; at?: string };
}

export interface ServerConfig {
  host: string;
  port: number;
  token: string;
  /** URL where the user opens the panel (login link) */
  publicUrl: string;
  /** extra allowed Host headers (e.g. a Tailscale name); localhost/127.0.0.1 with the port are always allowed */
  allowedHosts: string[];
  machines: MachineDef[];
  dbPath: string;
  webDir: string;
  /** Optional universal Android APK served at /downloads/longhall.apk; never generated per hub. Overrides mobileApkDir. */
  mobileApkPath?: string;
  /** 0.25.0: directory with the release's longhall.apk + longhall-apk.json (shipped with the hub; default server/downloads) */
  mobileApkDir?: string;
  /** directory with the bundled default weights.json (product defaults) */
  dataDir: string;
  pollMs: number;
  /** external notifications: {"ntfy": {"topic": "...", "server": "https://ntfy.sh"}}; disabled without a topic */
  notify?: { ntfy?: { topic?: string | null; server?: string; token?: string | null; kinds?: any[]; clickBase?: string | null } | null };
  /** whether Fable 5.1 counts toward the weekly limit (overrides weekly.separatePoolCounts from weights.json) */
  fableCountsTowardWeekly?: boolean;
  /** how often (ms) the routine scheduler checks schedules (default 10000) */
  routineTickMs?: number;
  /** how often (ms) the armory's automatic deploy of skill and role changes checks for changes (default 120000) */
  armoryAutoDeployMs?: number;
  /** threshold (% of the week) of a full context rewrite after idle compaction above which the panel suggests /clear (default 0.3, since 0.7.0) */
  cacheClearSuggestPct?: number;
  /** agent bundle used to bootstrap new machines (default <server dir>/agent-bundle) */
  agentBundleDir?: string;
  /** Longhall known_hosts file (bootstrap and ssh connectors; TOFU: accept-new) */
  knownHostsFile?: string;
  /** claude flags a service token may pass in extraArgs despite the deny list (default empty) */
  serviceExtraArgsAllowlist?: string[];
  /** IANA time zone for routines and labels (default: the process time zone) */
  timezone?: string;
  /** optional weights override deep-merged over the defaults (default <configDir>/weights.json; null = none) */
  weightsOverride?: string | null;
  /** headless routine registry for usage attribution (default <configDir>/routines.json; null = none) */
  routinesFile?: string | null;
  /**
   * plan-limit probes (0.13.0): which machine runs the probes of each provider (default: the hub = the machine named
   * like this host, else the first machine); `probeMachines.<provider>: null` or `probes: false` disables them;
   * `probeEveryMin` = scheduled probe interval (default 15)
   */
  limits?: { probes?: boolean; probeMachine?: string | null; probeMachines?: Record<string, string | null>; probeEveryMin?: number };
  /** display aliases per directory (0.14.0): path or basename -> names stripped from the start of session names in the tree, e.g. {"exampleapp": ["EA", "ExampleApp"]} (the basename always counts) */
  dirAliases?: Record<string, string[]>;
  /** armories managed by Longhall (0.10.0): where each lives - {node, path} read and written through that node's agent; node null/omitted = the server's own disk. autoCommit default false. More can be registered in the panel. */
  armories?: { name: string; node?: string | null; path: string; autoCommit?: boolean }[];
  /** 0.20.0: the Longhall installer URL in the "join this hub" command of the setup page (default https://longhall.ai/install.sh) */
  installUrl?: string;
}

export const configPath = () => process.env.LONGHALL_SERVER_CONFIG || join(configDir(), 'server.json');
export const stateDir = () => process.env.LONGHALL_STATE_DIR || join(HOME, '.local', 'state', 'longhall');

/** Directory of the built server (dist/ or ~/.local/share/longhall/server). */
export function hereDir(): string {
  try { return dirname(fileURLToPath(import.meta.url)); } catch { return process.cwd(); }
}

export function defaultConfig(): ServerConfig {
  const here = hereDir();
  return {
    host: '127.0.0.1',
    port: 8740,
    token: randomBytes(24).toString('hex'),
    publicUrl: 'http://localhost:8740',
    allowedHosts: [],
    machines: [{ name: localMachineName(), type: 'local', socket: '~/.local/state/longhall/agent.sock' }],
    dbPath: join(stateDir(), 'server.db'),
    webDir: existsSync(join(here, 'web')) ? join(here, 'web') : join(here, '..', '..', 'web', 'dist'),
    dataDir: existsSync(join(here, 'weights.json')) ? here : join(here, '..', '..', 'collector'),
    pollMs: 3000,
    mobileApkDir: existsSync(join(here, 'downloads')) ? join(here, 'downloads') : join(here, '..', '..', 'mobile', 'dist'),
    agentBundleDir: existsSync(join(here, 'agent-bundle')) ? join(here, 'agent-bundle') : join(here, '..', '..', 'agent', 'dist'),
    knownHostsFile: join(stateDir(), 'known_hosts'),
    timezone: systemTimeZone(),
    weightsOverride: join(configDir(), 'weights.json'),
    routinesFile: join(configDir(), 'routines.json'),
  };
}

/** Loads the config and fills missing fields with defaults. A file without a token gets a new token and is saved. */
export function loadConfig(path = configPath()): ServerConfig {
  const def = defaultConfig();
  let raw: any = {};
  if (existsSync(path)) raw = JSON.parse(readFileSync(path, 'utf8'));
  const cfg: ServerConfig = { ...def, ...raw };
  if (!raw.token) {
    mkdirSync(dirname(path), { recursive: true });
    const toSave = { ...raw, token: cfg.token, port: cfg.port, host: cfg.host, publicUrl: cfg.publicUrl, machines: cfg.machines };
    writeFileSync(path, JSON.stringify(toSave, null, 2) + '\n', { mode: 0o600 });
    chmodSync(path, 0o600);
  }
  cfg.dbPath = expandHome(cfg.dbPath);
  cfg.webDir = expandHome(cfg.webDir);
  if (cfg.mobileApkPath) cfg.mobileApkPath = expandHome(cfg.mobileApkPath);
  if (cfg.mobileApkDir) cfg.mobileApkDir = expandHome(cfg.mobileApkDir);
  cfg.dataDir = expandHome(cfg.dataDir);
  if (cfg.agentBundleDir) cfg.agentBundleDir = expandHome(cfg.agentBundleDir);
  if (cfg.knownHostsFile) cfg.knownHostsFile = expandHome(cfg.knownHostsFile);
  if (cfg.weightsOverride) cfg.weightsOverride = expandHome(cfg.weightsOverride);
  if (cfg.routinesFile) cfg.routinesFile = expandHome(cfg.routinesFile);
  if (!cfg.timezone) cfg.timezone = systemTimeZone();
  cfg.machines = cfg.machines.map(m => ({ ...m, socket: m.socket ? expandHome(m.socket) : m.socket }));
  return cfg;
}
