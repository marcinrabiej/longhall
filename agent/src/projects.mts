// Sub-projects below configured directories (0.14.0): a session whose directory is under a configured directory and
// inside a subdirectory with its own Claude Code project files (CLAUDE.md, .claude/, .mcp.json) belongs to that
// sub-project - the panel shows it as a nested node (e.g. exampleapp > support). Cheap stats, cached per directory.
import { existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { expandHome } from './paths.mjs';

export const PROJECT_MARKERS = ['CLAUDE.md', '.claude', '.mcp.json'];

export interface ProjectInfo {
  /** the configured directory the session belongs to */
  base: string;
  /** nearest directory below `base` (or the session directory itself) with project markers; null = none */
  root: string | null;
  /** markers found in `root` */
  markers: string[];
  /** session directory relative to `root` (or to `base` without a sub-project), '' = the directory itself */
  rel: string;
}

const strip = (p: string) => p.replace(/\/+$/, '') || '/';

export class ProjectMarkers {
  private cache = new Map<string, { at: number; markers: string[] }>();
  constructor(private ttlMs = 60e3, private exists: (p: string) => boolean = existsSync) {}

  /** Markers of one directory (cached for ttlMs). */
  markers(dir: string): string[] {
    const c = this.cache.get(dir);
    if (c && Date.now() - c.at < this.ttlMs) return c.markers;
    const m = PROJECT_MARKERS.filter(f => { try { return this.exists(join(dir, f)); } catch { return false; } });
    this.cache.set(dir, { at: Date.now(), markers: m });
    if (this.cache.size > 2000) for (const k of [...this.cache.keys()].slice(0, 1000)) this.cache.delete(k);
    return m;
  }

  /**
   * Project of a session directory: the longest configured directory containing it, then the nearest directory
   * between them (the session directory first, going up, excluding the configured one) that has markers. Sessions in
   * Longhall worktrees (<repo>/.longhall-worktrees/<name>) count as their repo directory. null = not under any.
   */
  projectOf(cwd: string | null | undefined, directories: string[]): ProjectInfo | null {
    if (!cwd) return null;
    const dir = strip(cwd.replace(/\/\.longhall-worktrees\/[^/]+(\/.*)?$/, ''));
    const base = directories.map(d => strip(expandHome(d))).filter(d => dir === d || dir.startsWith(d === '/' ? '/' : d + '/')).sort((a, b) => b.length - a.length)[0];
    if (!base) return null;
    if (dir === base) return { base, root: null, markers: [], rel: '' };
    const parts = dir.slice(base.length + 1).split('/');
    for (let n = parts.length; n >= 1; n--) {
      const cand = join(base, ...parts.slice(0, n));
      const m = this.markers(cand);
      if (m.length) return { base, root: cand, markers: m, rel: parts.slice(n).join('/') };
    }
    return { base, root: null, markers: [], rel: parts.join('/') };
  }
}

/**
 * Display aliases of a directory (0.14.0): its basename plus the configured ones. `config` maps a path (absolute or
 * ~/...) or a basename to a list, e.g. {"exampleapp": ["EA", "ExampleApp"]}.
 */
export function dirAliases(path: string, config: Record<string, string[]> | null | undefined): string[] {
  const out = [basename(strip(path))];
  for (const [k, v] of Object.entries(config || {})) {
    if (!Array.isArray(v)) continue;
    if (strip(expandHome(k)) === strip(path) || k === basename(strip(path))) for (const a of v) if (typeof a === 'string' && a.trim()) out.push(a.trim());
  }
  return [...new Set(out)];
}
