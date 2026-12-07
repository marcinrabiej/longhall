// Local projects (0.23.30): a folder on one machine without a git remote, chosen or created from Projects > Add project
// and turned into a regular project when it gets a remote. Pure helpers of the Projects page (docs/projects.md).

export type LocalState = 'ok' | 'missing' | 'offline' | 'old-agent';
export interface LocalRepo { remote: string | null; url: string | null; branch: string | null; changed: number }
export interface LocalV { id: string; name: string; node: string; path: string; addedAt: string; state: LocalState; repo: LocalRepo | null; sessions: number }
export interface DirListing { home: string; path: string; parent: string | null; dirs: { name: string; path: string; git: boolean }[]; truncated: boolean }

/** A new folder's name: one path segment, not "." or "..", no control characters. null = fine, else why not. */
export function folderNameError(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Give the folder a name.';
  if (n.includes('/')) return 'One folder name, without "/" (pick the parent folder above).';
  if (n === '.' || n === '..') return 'Not "." or "..".';
  if (/[\u0000-\u001f]/.test(n)) return 'No control characters.';
  if (n.length > 120) return 'At most 120 characters.';
  return null;
}

/** parent + name, without a doubled slash (parent "~" gives "~/name"). */
export function joinPath(parent: string, name: string): string {
  const p = parent.trim().replace(/\/+$/, '') || '/';
  return p === '/' ? `/${name.trim()}` : `${p}/${name.trim()}`;
}

/** The last segment of a path (the default project name). */
export const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

/** What a local project's folder is in git terms, in words (the cell and the workbench). */
export function gitWords(repo: LocalRepo | null): string {
  if (!repo) return 'no git';
  if (!repo.remote) return repo.branch ? `git, no remote (${repo.branch})` : 'git, no remote';
  return `remote ${repo.remote}`;
}

/** Rows of the map: projects and local projects together, by name (a local project after a project of the same name). */
export function mapRows<P extends { id: string; name: string }, L extends { id: string; name: string }>(projects: P[], locals: L[]): ({ kind: 'project'; p: P } | { kind: 'local'; l: L })[] {
  const rows = [...projects.map(p => ({ kind: 'project' as const, p, name: p.name })), ...locals.map(l => ({ kind: 'local' as const, l, name: l.name }))];
  rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || (a.kind === b.kind ? 0 : a.kind === 'project' ? -1 : 1));
  return rows.map(({ name: _n, ...r }) => r as any);
}
