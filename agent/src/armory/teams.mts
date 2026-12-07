// Team directory mappings: path globs per node (e.g. "~/dev/acme/**") that decide where a team's layer applies.
// A team reaches only sessions whose working directory falls under one of its globs - never globally (unless the
// mapping says "global": true, which is an explicit choice for a team that should apply everywhere on a node).
import { expandHomeWith } from './util.mjs';

/** Segment matcher: `*` = any run of characters inside one path segment, `?` = one character. */
function segRe(seg: string): RegExp {
  return new RegExp('^' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$');
}

const clean = (p: string) => p.replace(/\/+$/, '') || '/';

/**
 * Does a directory fall under a mapping glob? `<base>/**` matches the base and everything below it; a glob without
 * `**` matches that directory only. `*` and `?` match inside one segment. `**` is allowed only as the last segment.
 */
export function globMatchDir(glob: string, dir: string, home: string): boolean {
  const g = clean(expandHomeWith(home, glob.trim()));
  const d = clean(dir);
  const deep = g.endsWith('/**');
  const gs = (deep ? g.slice(0, -3) : g).split('/');
  const ds = d.split('/');
  if (ds.length < gs.length || (!deep && ds.length !== gs.length)) return false;
  return gs.every((s, i) => s === ds[i] || (/[*?]/.test(s) && segRe(s).test(ds[i])));
}

export function validGlob(glob: unknown): glob is string {
  if (typeof glob !== 'string' || !glob.trim()) return false;
  const g = glob.trim();
  if (!(g.startsWith('/') || g.startsWith('~/'))) return false;
  if (g.includes('..') || g.includes('\0')) return false;
  const segs = g.split('/');
  if (segs.slice(0, -1).includes('**')) return false;
  const base = g.endsWith('/**') ? g.slice(0, -3) : g;
  // a mapping must name a real project path, not the whole home or the root
  return base !== '' && base !== '/' && base !== '~' && base.split('/').filter(Boolean).length >= 2;
}

/**
 * Project roots for a glob: the glob without the trailing `/**`; `*` segments are expanded with `listDirs`
 * (directories under a path). These are the directories where the team delivery (project-local settings) goes.
 */
export function baseDirs(glob: string, home: string, listDirs: (p: string) => string[]): string[] {
  const g = clean(expandHomeWith(home, glob.trim()));
  const base = g.endsWith('/**') ? g.slice(0, -3) : g;
  const segs = base.split('/');
  let cur: string[] = [segs[0] === '' ? '' : segs[0]];
  for (let i = 1; i < segs.length; i++) {
    const s = segs[i];
    if (!/[*?]/.test(s)) { cur = cur.map(c => `${c}/${s}`); continue; }
    const re = segRe(s);
    cur = cur.flatMap(c => listDirs(c || '/').filter(n => re.test(n) && !n.startsWith('.')).map(n => `${c}/${n}`));
  }
  return cur.map(c => c || '/');
}

export interface TeamMapping { team: string; node: string; directories: string[]; global?: boolean }

/** Teams whose layer applies to a session in `dir` on `node`. */
export function teamsForPath(dir: string, node: string, mappings: TeamMapping[], home: string): string[] {
  return mappings.filter(m => m.node === node && (m.global || m.directories.some(g => globMatchDir(g, dir, home)))).map(m => m.team);
}
