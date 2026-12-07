// Library skills kept in project repositories, mode "repo" (0.24.1, slice B4), the hub's pure part: the state of one
// bound skill on one machine from the agent's armory.libraryRepo.status, the instruction text for whoever merges a
// prepared branch, and the diff summary of an accept. The hub never merges, pushes or messages sessions.
import type { TreeFile } from '../../../agent/src/armory/model.mjs';

/** Repo-mode states of a place (one skill binding, one machine) next to the generic ones of mode link. */
export type RepoPlaceState = 'in sync' | 'library newer' | 'branch ready' | 'changed in repo' | 'not in repo';

/** The reasons (exact texts). */
export const REPO_REASONS = {
  inSync: 'the default branch has the library version',
  newerFiles: 'the library changed: prepare a branch to update the repository',
  newerMarker: 'the files equal the library but the marker records another version: prepare a branch to update the marker',
  ready: (branch: string, worktree: string | null) => `branch ${branch} is ready to merge${worktree ? ` (${worktree})` : ''}`,
  changedDefault: (base: string) => `the skill in ${base} differs from what .library.json records: accept it into the library or prepare a branch to overwrite it`,
  changedWorktree: 'the skill in the working tree differs from what .library.json records: accept it into the library, or commit and merge it first',
  notInRepo: (base: string) => `no .library.json entry in ${base} yet: prepare a branch to put the skill into the repository`,
  notInRepoFiles: (base: string) => `${base} has a skill with this name that is not connected to the library: accept it into the library or prepare a branch to replace it`,
  noBase: (path: string) => `${path} has no origin/<default> branch known locally (fetch the repository or set origin/HEAD)`,
} as const;

/** The agent's status of one skill (armory.libraryRepo.status skills[]). */
export interface AgentSkillStatus {
  name: string;
  marker: { section: string; name: string; hash: string } | null;
  worktreeMarker: { section: string; name: string; hash: string } | null;
  defaultHash: string | null;
  worktreeHash: string | null;
  branches: { branch: string; worktree: string | null; worktreeExists: boolean; commit: string; merged: boolean; hash: string }[];
}

/**
 * The state of one bound skill: `changed in repo` (the default branch or the working tree differs from its marker and
 * not towards the library), `branch ready` (an unmerged prepared branch carries the library version), `not in repo`
 * (no marker entry in the default branch), `in sync` (files and marker equal the library), else `library newer`.
 */
export function repoSkillState(lib: { hash: string; section: string }, s: AgentSkillStatus | undefined, base: string): { state: RepoPlaceState; reason: string; branch: AgentSkillStatus['branches'][number] | null } {
  const L = lib.hash;
  const M = s?.marker ?? null, MW = s?.worktreeMarker ?? null;
  const D = s?.defaultHash ?? null, W = s?.worktreeHash ?? null;
  const ready = [...(s?.branches || [])].reverse().find(b => b.hash === L && !b.merged) || null;
  if (M && D !== M.hash && D !== L) return { state: 'changed in repo', reason: REPO_REASONS.changedDefault(base), branch: ready };
  if (MW && W !== MW.hash && W !== L) return { state: 'changed in repo', reason: REPO_REASONS.changedWorktree, branch: ready };
  if (ready && !(D === L && M?.hash === L && M?.section === lib.section)) return { state: 'branch ready', reason: REPO_REASONS.ready(ready.branch, ready.worktree), branch: ready };
  if (!M) return { state: 'not in repo', reason: D ? REPO_REASONS.notInRepoFiles(base) : REPO_REASONS.notInRepo(base), branch: null };
  if (D === L && M.hash === L && M.section === lib.section) return { state: 'in sync', reason: REPO_REASONS.inSync, branch: null };
  return { state: 'library newer', reason: D === L ? REPO_REASONS.newerMarker : REPO_REASONS.newerFiles, branch: null };
}

/** The text for the person who merges a prepared branch (the panel shows it ready to copy). */
export function repoInstruction(o: { projectName: string | null; project: string; machine: string; branch: string; worktree: string; commit: string; base: string; baseCommit: string; skills: { name: string; section: string }[] }): string {
  return [
    `Longhall prepared a branch with library skills for ${o.projectName ? `${o.projectName} (${o.project})` : o.project} on ${o.machine}.`,
    `Branch: ${o.branch}`,
    `Worktree: ${o.worktree}`,
    `Commit: ${o.commit}`,
    `Base: ${o.base} (${o.baseCommit.slice(0, 12)})`,
    `Skills: ${o.skills.map(s => `${s.name} (${s.section})`).join(', ')}`,
    'Longhall did not push. Review the commit, push the branch and merge it the usual way, then remove the worktree.',
  ].join('\n');
}

const fileKey = (f: TreeFile) => `${(f.encoding === 'base64' ? Buffer.from(f.content, 'base64') : Buffer.from(f.content, 'utf8')).toString('base64')}:${f.mode === 0o755 ? 'x' : ''}`;
/** What accepting `next` (from the repository) changes in the library skill `cur`. */
export function filesDiff(cur: TreeFile[], next: TreeFile[]): { added: string[]; removed: string[]; changed: string[] } {
  const a = new Map(cur.map(f => [f.path, fileKey(f)]));
  const b = new Map(next.map(f => [f.path, fileKey(f)]));
  return {
    added: [...b.keys()].filter(p => !a.has(p)).sort(),
    removed: [...a.keys()].filter(p => !b.has(p)).sort(),
    changed: [...b.keys()].filter(p => a.has(p) && a.get(p) !== b.get(p)).sort(),
  };
}
