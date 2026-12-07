import { PERMISSION_WAIT_DEFAULT_SEC, BLOCKING_HOOK_TIMEOUT_SEC, OLD_PERMISSION_WAIT_SEC } from './hooksjson.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { configPath, expandHome, HOME, installDir } from './paths.mjs';
import { codexConfig, CodexAgentConfig } from './codex/adapter.mjs';
import { agyConfig, AgyAgentConfig } from './antigravity/adapter.mjs';

export interface AgentConfig {
  name: string;
  directories: string[];
  claudePath: string;
  tmuxPath: string;
  nodePath: string;
  /** How long the agent waits for a permission decision (s); the hook limit is 600 s. */
  permissionWaitSec: number;
  /** Settings file with hooks for managed sessions. */
  hooksSettings: string;
  rolesDir: string;
  /** 0.23.14: the coordinator's home directory: where a coordinator session starts when no directory is named (default ~/longhall, created on first use) */
  coordinatorDir?: string;
  /** default role mode: append (ROLE.md appended to the system prompt) | agent (--agent) */
  roleMode: 'append' | 'agent';
  /** Codex tool adapter (0.11.0): binary path, home, app-server mode, list window */
  codex?: CodexAgentConfig;
  /** plan-limit probes (0.13.0): Antigravity CLI path (default: ~/.local/bin/agy, Homebrew, PATH) */
  limits?: { agyPath: string | null };
  /** Antigravity CLI sessions (0.14.0): on/off, CLI home, list window of ended conversations (the binary: limits.agyPath) */
  antigravity?: AgyAgentConfig;
  /** display aliases per directory (0.14.0), e.g. {"exampleapp": ["EA", "ExampleApp"]} - a leading alias is stripped from session names in the tree */
  dirAliases?: Record<string, string[]>;
  /** 0.16.20: Claude Code global preferences kept in ~/.claude.json (default {diffSidebarOpen: false}; {} = leave the file alone) */
  claudePrefs?: Record<string, unknown>;
  /** config problems to log at start (unparsable file, keys that are no longer supported) */
  warnings?: string[];
}

/** Config warning for a leftover `externalRoutines` key (the feature was removed in 0.15.4). */
export const EXTERNAL_ROUTINES_IGNORED = 'externalRoutines is no longer supported and is ignored (removed in 0.15.4)';

function firstExisting(cands: string[], fallback: string): string {
  for (const c of cands) if (c && existsSync(c)) return c;
  return fallback;
}

export function loadConfig(): AgentConfig {
  let raw: any = {};
  const warnings: string[] = [];
  const file = configPath();
  if (existsSync(file)) {
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e: any) { warnings.push(`cannot parse ${file}: ${e.message} - using defaults`); }
  }
  const inst = installDir();
  // 0.15.4: external routines (crontab reader, source plugins) were removed - Longhall manages only its own routines.
  // An older agent.json may still have the key: accepted and ignored with one log line, so nothing breaks before cleanup.
  if (raw.externalRoutines !== undefined) warnings.push(EXTERNAL_ROUTINES_IGNORED);
  return {
    name: raw.name || hostname().replace(/\.local$/, ''),
    directories: (raw.directories || []).map((d: string) => expandHome(d)),
    claudePath: raw.claudePath ? expandHome(raw.claudePath) : firstExisting([join(HOME, '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'], 'claude'),
    tmuxPath: raw.tmuxPath || firstExisting(['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'], 'tmux'),
    nodePath: raw.nodePath || process.execPath,
    claudePrefs: raw.claudePrefs && typeof raw.claudePrefs === 'object' && !Array.isArray(raw.claudePrefs) ? raw.claudePrefs : undefined,
    permissionWaitSec: Number(raw.permissionWaitSec) > 0 && Number(raw.permissionWaitSec) !== OLD_PERMISSION_WAIT_SEC ? Math.min(Number(raw.permissionWaitSec), BLOCKING_HOOK_TIMEOUT_SEC - 60) : PERMISSION_WAIT_DEFAULT_SEC,
    hooksSettings: raw.hooksSettings ? expandHome(raw.hooksSettings) : join(inst, 'hooks.json'),
    rolesDir: raw.rolesDir ? expandHome(raw.rolesDir) : join(inst, 'roles'),
    coordinatorDir: typeof raw.coordinatorDir === 'string' && raw.coordinatorDir.trim() ? expandHome(raw.coordinatorDir.trim()) : join(HOME, 'longhall'),
    roleMode: raw.roleMode === 'agent' ? 'agent' : 'append',
    codex: codexConfig(raw.codex),
    limits: { agyPath: raw.limits?.agyPath ? expandHome(raw.limits.agyPath) : null },
    antigravity: agyConfig(raw.antigravity),
    dirAliases: raw.dirAliases && typeof raw.dirAliases === 'object' && !Array.isArray(raw.dirAliases) ? raw.dirAliases : {},
    warnings,
  };
}
