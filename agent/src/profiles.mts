// Account profiles (0.24.0): several people with their own Claude, Codex and Antigravity accounts on one machine and
// one OS user. A profile is a set of logins; skills, rules, settings, MCP servers, plugins, projects and conversation
// history stay shared. The default profile is the machine's own logins, exactly as without profiles (no variable set:
// Claude Code keys its Keychain item by the CLAUDE_CONFIG_DIR string, so even "~/.claude" would look logged out).
//
// Per profile (<installDir>/profiles/<id>/):
// - claude/  = CLAUDE_CONFIG_DIR: its own .claude.json (oauthAccount, MCP list copied from ~/.claude.json) and Keychain
//   item; settings, CLAUDE.md, skills, agents, commands, plugins, hooks, projects (transcripts) ... linked to ~/.claude
// - codex/   = CODEX_HOME: its own auth.json and model cache; config.toml, AGENTS.md, rules, skills, sessions and the
//   thread index linked to ~/.codex, CODEX_SQLITE_HOME = ~/.codex (one thread store: the panel lists all threads)
// - Antigravity: --app_data_dir=antigravity-cli-<id> (under ~/.gemini) with file token storage; ~/.gemini/config
//   (skills, MCP, plugins) stays shared, HOME stays the real one (git, ssh, keychain of tools keep working)
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, symlinkSync, lstatSync, readlinkSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { HOME, configDir, installDir } from './paths.mjs';

export const DEFAULT_PROFILE = 'default';
export const PROFILE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
export type ProfileTool = 'claude' | 'codex' | 'antigravity';

export interface Profile { id: string; name: string; createdAt: string | null; isDefault: boolean }
interface Registry { defaultName?: string; profiles: { id: string; name: string; createdAt: string }[] }

/** Entries of ~/.claude every profile shares (linked); the rest (sessions/, jobs/, state, cache...) stays its own. */
export const CLAUDE_SHARED = ['settings.json', 'settings.local.json', 'CLAUDE.md', 'skills', 'agents', 'commands', 'plugins', 'hooks', 'projects', 'plans', 'file-history', 'history.jsonl', 'paste-cache', 'longhall', 'output-styles', 'statusline.sh'];
/** Entries of ~/.codex every profile shares (linked); auth.json and models_cache.json stay its own. */
export const CODEX_SHARED = ['config.toml', 'AGENTS.md', 'rules', 'plugins', 'skills', 'agents', 'memories', 'mcp', 'prompts', 'sessions', 'archived_sessions', 'session_index.jsonl', '.personality_migration', '.sandbox_migration'];
/** Keys of ~/.claude.json copied into a profile's .claude.json (machine-wide choices, not the account). */
const CLAUDE_JSON_SHARED = ['mcpServers', 'diffSidebarOpen', 'theme', 'editorMode', 'autoUpdates', 'verbose'];

export const registryPath = () => join(configDir(), 'profiles.json');
export const profileRoot = (id: string) => join(installDir(), 'profiles', id);
export const claudeHomeOf = () => join(HOME, '.claude');
export const codexHomeOf = () => join(HOME, '.codex');

function readRegistry(): Registry {
  try {
    const r = JSON.parse(readFileSync(registryPath(), 'utf8'));
    return { defaultName: typeof r.defaultName === 'string' ? r.defaultName : undefined, profiles: Array.isArray(r.profiles) ? r.profiles.filter((p: any) => p && PROFILE_ID.test(p.id) && p.id !== DEFAULT_PROFILE && typeof p.name === 'string') : [] };
  } catch { return { profiles: [] }; }
}
function writeRegistry(r: Registry) {
  mkdirSync(configDir(), { recursive: true });
  const tmp = `${registryPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(r, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, registryPath());
}

export function listProfiles(): Profile[] {
  const r = readRegistry();
  return [{ id: DEFAULT_PROFILE, name: r.defaultName || 'Default', createdAt: null, isDefault: true }, ...r.profiles.map(p => ({ id: p.id, name: p.name, createdAt: p.createdAt || null, isDefault: false }))];
}
export const findProfile = (id: string | null | undefined): Profile | null => listProfiles().find(p => p.id === (id || DEFAULT_PROFILE)) || null;

const cleanName = (name: unknown) => {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40 || /[\x00-\x1f]/.test(name)) throw new Error('name: 1-40 characters');
  return name.trim();
};

export function slugFor(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'profile';
  let id = base === DEFAULT_PROFILE ? 'profile' : base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

export function createProfile(name: unknown): Profile {
  const n = cleanName(name);
  const r = readRegistry();
  if (r.profiles.some(p => p.name.toLowerCase() === n.toLowerCase()) || (r.defaultName || 'Default').toLowerCase() === n.toLowerCase()) throw new Error(`a profile named ${n} exists`);
  const id = slugFor(n, new Set([DEFAULT_PROFILE, ...r.profiles.map(p => p.id)]));
  const createdAt = new Date().toISOString();
  r.profiles.push({ id, name: n, createdAt });
  writeRegistry(r);
  ensureProfile(id);
  return { id, name: n, createdAt, isDefault: false };
}

export function renameProfile(id: string, name: unknown): Profile {
  const n = cleanName(name);
  const r = readRegistry();
  if (id === DEFAULT_PROFILE) r.defaultName = n;
  else { const p = r.profiles.find(x => x.id === id); if (!p) throw new Error(`no profile ${id}`); p.name = n; }
  writeRegistry(r);
  return findProfile(id)!;
}

/** Takes the profile out of the registry and deletes its folder (its logins). The default profile cannot go. */
export function removeProfile(id: string) {
  if (id === DEFAULT_PROFILE) throw new Error('the default profile cannot be removed');
  const r = readRegistry();
  if (!r.profiles.some(p => p.id === id)) throw new Error(`no profile ${id}`);
  r.profiles = r.profiles.filter(p => p.id !== id);
  writeRegistry(r);
  const root = profileRoot(id);
  if (PROFILE_ID.test(id) && existsSync(root)) rmSync(root, { recursive: true, force: true });
  // its Antigravity data dir (conversations and the file token of its login)
  const agy = join(HOME, '.gemini', agyAppDataDir(id)!);
  if (PROFILE_ID.test(id) && existsSync(agy)) rmSync(agy, { recursive: true, force: true });
}

/** CLAUDE_CONFIG_DIR of a profile (null: the default profile sets nothing). Always the same string for a profile. */
export const claudeConfigDir = (id: string | null | undefined) => (!id || id === DEFAULT_PROFILE ? null : join(profileRoot(id), 'claude'));
export const codexProfileHome = (id: string | null | undefined) => (!id || id === DEFAULT_PROFILE ? null : join(profileRoot(id), 'codex'));
/** agy --app_data_dir value (relative to ~/.gemini - agy refuses absolute paths). */
export const agyAppDataDir = (id: string | null | undefined) => (!id || id === DEFAULT_PROFILE ? null : `antigravity-cli-${id}`);
export const agyHomeOf = (id: string | null | undefined) => join(HOME, '.gemini', agyAppDataDir(id) || 'antigravity-cli');

/** Environment a tool's process gets for a profile ({} for the default profile). */
export function profileEnv(id: string | null | undefined, tool: ProfileTool): Record<string, string> {
  if (!id || id === DEFAULT_PROFILE) return {};
  if (tool === 'claude') return { CLAUDE_CONFIG_DIR: claudeConfigDir(id)! };
  if (tool === 'codex') return { CODEX_HOME: codexProfileHome(id)!, CODEX_SQLITE_HOME: codexHomeOf() };
  return { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: '1' };
}
export const profileAgyArgs = (id: string | null | undefined): string[] => (agyAppDataDir(id) ? [`--app_data_dir=${agyAppDataDir(id)}`] : []);

/** A link `dir/name` -> `target/name`; an existing own file or folder is left alone (never replaced). */
function link(dir: string, target: string, name: string) {
  const src = join(target, name), dst = join(dir, name);
  let cur: string | null = null;
  try { cur = lstatSync(dst).isSymbolicLink() ? readlinkSync(dst) : 'own'; } catch { cur = null; }
  if (cur === src || cur === 'own') return;
  if (!existsSync(src)) {
    // a shared folder that does not exist yet is created, so both sides write into one place; a missing shared file
    // is linked later (the next start), never created in the main home by Longhall
    if (/\.[A-Za-z0-9]+$/.test(name) || name.startsWith('.')) return;
    mkdirSync(src, { recursive: true });
  }
  if (cur) rmSync(dst, { force: true });
  symlinkSync(src, dst);
}

/** Folders, links and the profile's .claude.json; safe to run again (before every start of a profile's session). */
export function ensureProfile(id: string): void {
  if (id === DEFAULT_PROFILE) return;
  if (!PROFILE_ID.test(id)) throw new Error(`profile id ${id}`);
  const c = claudeConfigDir(id)!, x = codexProfileHome(id)!;
  mkdirSync(c, { recursive: true, mode: 0o700 });
  mkdirSync(x, { recursive: true, mode: 0o700 });
  for (const n of CLAUDE_SHARED) link(c, claudeHomeOf(), n);
  for (const n of CODEX_SHARED) link(x, codexHomeOf(), n);
  syncClaudeJson(id);
}

/** 0.25.1: the profile's own MCP servers, ~/.config/longhall/profiles/<id>/mcp.json:
 *   { "mcpServers": { "<name>": { "command": "npx", "args": [...], "env": {...}, "envFile": "~/.config/longhall/profiles-secrets/x.env" } } }
 * They are added to (and win over) the shared list from ~/.claude.json at every sync, so they survive it, and only this
 * profile's sessions start them. A server with envFile runs through `sh`, which loads the file at start: the secret
 * stays in that file (0600) and never reaches the profile's .claude.json. A server whose envFile is missing is left out
 * (listed by profileMcpProblems). */
export const profileMcpPath = (id: string) => join(configDir(), 'profiles', id, 'mcp.json');
const expandHome = (p: string) => p === '~' ? HOME : p.startsWith('~/') ? join(HOME, p.slice(2)) : p;

export function profileMcpServers(id: string): { servers: Record<string, any>; problems: string[] } {
  const servers: Record<string, any> = {}, problems: string[] = [];
  let raw: any;
  try { raw = JSON.parse(readFileSync(profileMcpPath(id), 'utf8')); } catch (e: any) {
    if (e?.code !== 'ENOENT') problems.push(`${profileMcpPath(id)}: ${e.message}`);
    return { servers, problems };
  }
  const list = raw?.mcpServers && typeof raw.mcpServers === 'object' ? raw.mcpServers : {};
  for (const [name, def] of Object.entries<any>(list)) {
    if (!def || typeof def !== 'object') { problems.push(`${name}: not an object`); continue; }
    const { envFile, ...server } = def;
    if (envFile === undefined) { servers[name] = server; continue; }
    const file = typeof envFile === 'string' ? expandHome(envFile) : '';
    if (!file || !isAbsolute(file)) { problems.push(`${name}: envFile must be an absolute path or start with ~/`); continue; }
    if (!existsSync(file)) { problems.push(`${name}: ${file} is missing (server left out)`); continue; }
    if (typeof server.command !== 'string' || !server.command) { problems.push(`${name}: envFile needs a command`); continue; }
    // sh -c '<loader>' sh <envFile> <command> <args...>: "set -a" exports every KEY=value of the file, then exec
    const args = Array.isArray(server.args) ? server.args.map(String) : [];
    servers[name] = { ...server, command: '/bin/sh', args: ['-c', 'set -a; . "$1"; set +a; shift; exec "$@"', 'sh', file, server.command, ...args] };
  }
  return { servers, problems };
}

/** Copies the machine-wide keys of ~/.claude.json (MCP servers ...) and project trust into the profile's file. */
export function syncClaudeJson(id: string): boolean {
  const c = claudeConfigDir(id);
  if (!c) return false;
  const path = join(c, '.claude.json');
  let main: any = {}, own: any = {};
  try { main = JSON.parse(readFileSync(join(HOME, '.claude.json'), 'utf8')); } catch { /* none */ }
  try { own = JSON.parse(readFileSync(path, 'utf8')); } catch { own = {}; }
  const before = JSON.stringify(own);
  for (const k of CLAUDE_JSON_SHARED) if (main[k] !== undefined) own[k] = main[k];
  // 0.25.1: the profile's own servers on top of the shared list (before: wiped by the copy above at every start)
  const mine = profileMcpServers(id).servers;
  if (Object.keys(mine).length) own.mcpServers = { ...(main.mcpServers && typeof main.mcpServers === 'object' ? main.mcpServers : {}), ...mine };
  own.hasCompletedOnboarding = true;
  // a folder trusted on this machine is trusted for every profile (the dialog would otherwise stop a started session)
  const projects = main.projects && typeof main.projects === 'object' ? main.projects : {};
  own.projects = own.projects && typeof own.projects === 'object' ? own.projects : {};
  for (const [dir, v] of Object.entries<any>(projects)) {
    if (v?.hasTrustDialogAccepted) own.projects[dir] = { ...(own.projects[dir] || {}), hasTrustDialogAccepted: true };
  }
  if (JSON.stringify(own) === before) return false;
  // Claude Code holds "<file>.lock" while it writes: try again at the next start
  try { if (Date.now() - statSync(`${path}.lock`).mtimeMs < 10000) return false; } catch { /* no lock */ }
  const tmp = `${path}.longhall-${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(own, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
  return true;
}

/** Shared entries that are missing or not linked in a profile (a newer CLI may have added files: listed, not fixed). */
export function profileDrift(id: string): string[] {
  if (id === DEFAULT_PROFILE) return [];
  const out: string[] = [];
  const check = (dir: string, target: string, names: string[], tag: string) => {
    for (const n of names) {
      if (!existsSync(join(target, n))) continue;
      try { if (!lstatSync(join(dir, n)).isSymbolicLink()) out.push(`${tag}/${n}`); } catch { out.push(`${tag}/${n}`); }
    }
  };
  check(claudeConfigDir(id)!, claudeHomeOf(), CLAUDE_SHARED, 'claude');
  check(codexProfileHome(id)!, codexHomeOf(), CODEX_SHARED, 'codex');
  // 0.25.1: a broken entry of the profile's own MCP servers (shown in Settings > Accounts with the drift)
  for (const p of profileMcpServers(id).problems) out.push(`own MCP ${p}`);
  return out;
}

/** Profile ids that have their own folders but no registry entry (left by a crash) - for a cleanup note only. */
export function strayProfileDirs(): string[] {
  const known = new Set(listProfiles().map(p => p.id));
  try { return readdirSync(join(installDir(), 'profiles')).filter(d => PROFILE_ID.test(d) && !known.has(d)); } catch { return []; }
}
