// Locating the Codex CLI and its home on a machine. Codex is often not on PATH (the ChatGPT / Codex desktop app
// bundles its own CLI), so the lookup order is: the configured path (agent.json `codex.path`), PATH, then known
// install locations (desktop app bundles, npm global, Homebrew). A machine without Codex reports "not installed".
import { existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { HOME, expandHome } from '../paths.mjs';

/** Known locations of the codex binary besides PATH (checked in order). */
export function knownCodexPaths(home = HOME): string[] {
  return [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    join(home, 'Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'),
    join(home, 'Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'),
    join(home, '.local/bin/codex'),
    join(home, '.npm-global/bin/codex'),
    join(home, '.bun/bin/codex'),
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    '/usr/bin/codex',
  ];
}

const isExec = (p: string) => { try { const s = statSync(p); return s.isFile() && (s.mode & 0o111) !== 0; } catch { return false; } };

export interface CodexBinary { path: string | null; source: 'config' | 'path' | 'known' | null; tried: string[] }

/** Resolves the codex binary: configured path, then PATH, then known locations. */
export function resolveCodexBinary(opts: { configured?: string | null; envPath?: string; home?: string } = {}): CodexBinary {
  const tried: string[] = [];
  if (opts.configured) {
    const p = expandHome(opts.configured);
    tried.push(p);
    if (isExec(p)) return { path: p, source: 'config', tried };
  }
  for (const dir of (opts.envPath ?? process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const p = join(dir, 'codex');
    tried.push(p);
    if (isExec(p)) return { path: p, source: 'path', tried };
  }
  for (const p of knownCodexPaths(opts.home)) {
    tried.push(p);
    if (isExec(p)) return { path: p, source: 'known', tried };
  }
  return { path: null, source: null, tried };
}

/** Codex home: $CODEX_HOME, the configured home, or ~/.codex. */
export function codexHome(configured?: string | null): string {
  if (configured) return expandHome(configured);
  if (process.env.CODEX_HOME) return expandHome(process.env.CODEX_HOME);
  return join(HOME, '.codex');
}

export const codexHomeExists = (home: string) => existsSync(home);
