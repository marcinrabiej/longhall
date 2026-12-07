// 0.16.20: Claude Code global preferences Longhall keeps on its machines (~/.claude.json, the file Claude Code itself
// writes: theme, tips, per-project trust...). Today one key: diffSidebarOpen = false. Unset, Claude Code 2.1.31x opens
// its diff panel by itself in every window at least 144 columns wide (Longhall's tmux windows are 200), half of the
// terminal view in the panel showed "N files changed … source: Current ▾" instead of the conversation (10.11.2026;
// the panel should never be visible in the terminal view). Opening the panel with /diff writes true
// again, so the agent checks the key now and then and sets it back. Only the named keys are touched; the file is
// read, changed and written in one step (temp file + rename, the same mode), and skipped while Claude Code holds
// its lock.
import { readFileSync, writeFileSync, renameSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { HOME } from './paths.mjs';

export const DEFAULT_CLAUDE_PREFS: Record<string, unknown> = { diffSidebarOpen: false };

export const claudeGlobalConfigPath = () => process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : join(HOME, '.claude.json');

/** Keys whose value differs from `prefs` (JSON comparison); [] = nothing to do. */
export function prefsToFix(config: any, prefs: Record<string, unknown>): string[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
  return Object.keys(prefs).filter(k => JSON.stringify(config[k]) !== JSON.stringify(prefs[k]));
}

/**
 * Sets the named keys in Claude Code's global config. Returns the keys changed ([] = already set, the file is missing
 * or unreadable, or Claude Code is writing it right now - the next round tries again).
 */
export function ensureClaudePrefs(prefs: Record<string, unknown> = DEFAULT_CLAUDE_PREFS, path = claudeGlobalConfigPath()): string[] {
  if (!Object.keys(prefs).length || !existsSync(path)) return [];
  // Claude Code (proper-lockfile) keeps "<file>.lock" while it writes; a fresh lock = try later
  try { if (Date.now() - statSync(`${path}.lock`).mtimeMs < 10000) return []; } catch { /* no lock */ }
  let text: string, config: any, mode: number;
  try { text = readFileSync(path, 'utf8'); config = JSON.parse(text); mode = statSync(path).mode & 0o777; } catch { return []; }
  const fix = prefsToFix(config, prefs);
  if (!fix.length) return [];
  for (const k of fix) config[k] = prefs[k];
  const tmp = `${path}.longhall-${process.pid}.tmp`;
  try {
    // the file changed since it was read (Claude Code wrote it): leave it, the next round reads it again
    if (readFileSync(path, 'utf8') !== text) return [];
    writeFileSync(tmp, JSON.stringify(config, null, 2), { mode });
    renameSync(tmp, path);
    return fix;
  } catch { return []; }
}
