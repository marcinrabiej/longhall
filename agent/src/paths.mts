// Longhall paths on a machine (docs/architecture.md, "State on the machine").
import { homedir } from 'node:os';
import { join } from 'node:path';

export const HOME = homedir();
/**
 * LONGHALL_PREFIX = isolated install (e.g. a second agent instance on the same machine to test bootstrap):
 * <prefix>/share (files), <prefix>/config/agent.json, <prefix>/state (socket, recipes, logs). The single variables
 * LONGHALL_HOME / LONGHALL_CONFIG / LONGHALL_STATE_DIR / LONGHALL_SOCK take precedence. LONGHALL_CONFIG_DIR sets the config dir.
 */
export const prefixDir = () => (process.env.LONGHALL_PREFIX ? expandHome(process.env.LONGHALL_PREFIX) : null);
export const stateDir = () => process.env.LONGHALL_STATE_DIR || (prefixDir() ? join(prefixDir()!, 'state') : join(HOME, '.local', 'state', 'longhall'));
export const sockPath = () => process.env.LONGHALL_SOCK || join(stateDir(), 'agent.sock');
export const recipesDir = () => join(stateDir(), 'recipes');
export const configDir = () => process.env.LONGHALL_CONFIG_DIR ? expandHome(process.env.LONGHALL_CONFIG_DIR) : (prefixDir() ? join(prefixDir()!, 'config') : join(HOME, '.config', 'longhall'));
export const configPath = () => process.env.LONGHALL_CONFIG || join(configDir(), 'agent.json');
export const installDir = () => process.env.LONGHALL_HOME || (prefixDir() ? join(prefixDir()!, 'share') : join(HOME, '.local', 'share', 'longhall'));
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(HOME, '.claude');
export const projectsRoot = () => join(claudeDir(), 'projects');
export const sessionsRegistryDir = () => join(claudeDir(), 'sessions');

/** Encoded directory name in ~/.claude/projects: every char outside [A-Za-z0-9] becomes '-'. */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function expandHome(p: string): string {
  if (p === '~') return HOME;
  if (p.startsWith('~/')) return join(HOME, p.slice(2));
  return p;
}
