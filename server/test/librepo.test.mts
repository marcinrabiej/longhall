// Library skills kept in project repositories (0.24.1, slice B4), pure: the place state of a bound skill from the
// agent's status (each state and its reason), the instruction text for whoever merges a prepared branch, the accept
// diff summary; a repo binding is not linked and gives no "loaded once" conflict with itself; and the Codex rule:
// Codex reading ~/.claude/skills through the shared ~/.agents/skills link counts Claude Code's global skills as its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, TreeFile, Binding, LOADED_ONCE_NOTE, GLOBAL_CLASH_REASON, REPO_KEPT_REASON, REPO_CLASH_REASON } from '../../agent/src/armory/model.mjs';
import { repoSkillState, repoInstruction, filesDiff, REPO_REASONS } from '../src/armory/librepo.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, kind: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files: [file('armory.json', JSON.stringify({ layout: 1, name, kind, nodes: ['alpha'] })), ...files] });
const APP = 'example.com/acme/app';
const reg = { [APP]: { path: '~/dev/app', state: 'ok' } };
let i = 0;
const id = () => `b_2000${String(++i).padStart(4, '0')}`;
const proj = (section: string, name: string, mode: 'link' | 'repo', tools: string[]): Binding => ({ id: id(), item: { section, kind: 'skill', name }, target: { type: 'project', project: APP, mode }, machines: ['alpha'], tools });
const all = (section: string, name: string, tools: string[]): Binding => ({ id: id(), item: { section, kind: 'skill', name }, target: { type: 'all' }, machines: ['alpha'], tools });

const L = 'h-lib', OLD = 'h-old', EDIT = 'h-edit';
const entry = (hash: string, section = 'me') => ({ section, name: 'release-notes', hash });
const st = (o: any = {}) => ({ name: 'release-notes', marker: null, worktreeMarker: null, defaultHash: null, worktreeHash: null, branches: [], ...o });
const branch = (hash: string, merged = false) => ({ branch: 'longhall/library-20261123-abc123', worktree: '~/dev/app/.longhall-worktrees/library-20261123-abc123', worktreeExists: true, commit: 'c0ffee', merged, hash });
const lib = { hash: L, section: 'me' };
const S = (s: any) => { const r = repoSkillState(lib, s, 'origin/main'); return [r.state, r.reason]; };

test('repo place states: in sync, library newer, branch ready, changed in repo (default branch, working tree), not in repo', () => {
  assert.deepEqual(S(st({ marker: entry(L), worktreeMarker: entry(L), defaultHash: L, worktreeHash: L })), ['in sync', REPO_REASONS.inSync]);
  assert.deepEqual(S(st({ marker: entry(OLD), worktreeMarker: entry(OLD), defaultHash: OLD, worktreeHash: OLD })), ['library newer', REPO_REASONS.newerFiles]);
  assert.deepEqual(S(st({ marker: entry(L, 'acme'), defaultHash: L })), ['library newer', REPO_REASONS.newerMarker], 'another section in the marker');
  assert.deepEqual(S(st({ marker: entry(OLD), worktreeMarker: entry(OLD), defaultHash: L, worktreeHash: L })), ['library newer', REPO_REASONS.newerMarker], 'accepted into the library: the marker is behind');
  assert.deepEqual(S(st({ marker: entry(OLD), worktreeMarker: entry(OLD), defaultHash: OLD, worktreeHash: OLD, branches: [branch(L)] })), ['branch ready', 'branch longhall/library-20261123-abc123 is ready to merge (~/dev/app/.longhall-worktrees/library-20261123-abc123)']);
  assert.deepEqual(S(st({ marker: entry(OLD), defaultHash: OLD, branches: [branch(OLD)] })), ['library newer', REPO_REASONS.newerFiles], 'a branch with an older library version is not ready');
  assert.deepEqual(S(st({ marker: entry(L), defaultHash: L, worktreeHash: L, branches: [branch(L, true)] })), ['in sync', REPO_REASONS.inSync], 'merged');
  assert.deepEqual(S(st({ marker: entry(OLD), worktreeMarker: entry(OLD), defaultHash: EDIT, worktreeHash: OLD })), ['changed in repo', REPO_REASONS.changedDefault('origin/main')]);
  assert.deepEqual(S(st({ marker: entry(L), defaultHash: null })), ['changed in repo', REPO_REASONS.changedDefault('origin/main')], 'deleted in the default branch');
  assert.deepEqual(S(st({ marker: entry(L), worktreeMarker: entry(L), defaultHash: L, worktreeHash: EDIT })), ['changed in repo', REPO_REASONS.changedWorktree]);
  assert.deepEqual(S(st({ marker: entry(OLD), worktreeMarker: entry(OLD), defaultHash: EDIT, worktreeHash: EDIT, branches: [branch(L)] }))[0], 'changed in repo', 'a change in the repository wins over a ready branch');
  assert.deepEqual(S(st()), ['not in repo', REPO_REASONS.notInRepo('origin/main')]);
  assert.deepEqual(S(undefined), ['not in repo', REPO_REASONS.notInRepo('origin/main')]);
  assert.deepEqual(S(st({ defaultHash: EDIT, worktreeHash: EDIT })), ['not in repo', REPO_REASONS.notInRepoFiles('origin/main')]);
  assert.deepEqual(S(st({ branches: [branch(L)] }))[0], 'branch ready', 'first connection prepared');
  // a working tree on an older commit (no marker there) is not "changed"
  assert.deepEqual(S(st({ marker: entry(L), defaultHash: L, worktreeHash: null }))[0], 'in sync');
});

test('the instruction text and the accept diff summary', () => {
  assert.equal(repoInstruction({ projectName: 'app', project: APP, machine: 'alpha', branch: 'longhall/library-20261123-abc123', worktree: '~/dev/app/.longhall-worktrees/library-20261123-abc123', commit: '0123456789abcdef0123', base: 'origin/main', baseCommit: 'fedcba9876543210fedc', skills: [{ name: 'release-notes', section: 'me' }, { name: 'notes', section: 'acme' }] }),
    'Longhall prepared a branch with library skills for app (example.com/acme/app) on alpha.\nBranch: longhall/library-20261123-abc123\nWorktree: ~/dev/app/.longhall-worktrees/library-20261123-abc123\nCommit: 0123456789abcdef0123\nBase: origin/main (fedcba987654)\nSkills: release-notes (me), notes (acme)\nLonghall did not push. Review the commit, push the branch and merge it the usual way, then remove the worktree.');
  assert.deepEqual(filesDiff([file('SKILL.md', 'a'), file('old.md', 'x'), file('same.md', 's')], [file('SKILL.md', 'b'), file('new.md', 'n'), file('same.md', 's')]), { added: ['new.md'], removed: ['old.md'], changed: ['SKILL.md'] });
  assert.deepEqual(filesDiff([file('run.sh', 'x')], [{ ...file('run.sh', 'x'), mode: 0o755 }]), { added: [], removed: [], changed: ['run.sh'] }, 'the executable bit counts');
});

test('a repo binding is never linked; a link binding of the same skill is held as kept in the repository, of another skill as a conflict; no loaded-once conflict with itself', () => {
  const me = load('me', 'personal', [skill('release-notes'), skill('notes')]);
  const acme = load('acme', 'team', [skill('release-notes', 'the team version')]);
  // repo alone: nothing for the agent's link step (an empty list), whatever the global delivery is
  const repo = proj('me', 'release-notes', 'repo', ['claude', 'codex']);
  const d0 = computeDesired('alpha', [me], { bindings: [repo, all('me', 'release-notes', ['claude', 'codex'])], projects: reg });
  assert.deepEqual(d0.libraryProjects, []);
  assert.deepEqual(d0.tools!.claude.skills.map(s => s.name), ['release-notes'], 'the global delivery is unchanged by the repo binding');
  assert.equal(d0.notes.some(n => n.includes(LOADED_ONCE_NOTE) || n.includes(GLOBAL_CLASH_REASON)), false);
  // link + repo of the same skill: held (skipped) in both folders, nothing linked
  const d1 = computeDesired('alpha', [me], { bindings: [repo, proj('me', 'release-notes', 'link', ['claude', 'codex'])], projects: reg });
  const e1 = d1.libraryProjects![0];
  assert.deepEqual(e1.skills, []);
  assert.deepEqual(e1.held.map(h => [h.dir, h.state, h.reason]), [['.claude/skills', 'skipped', REPO_KEPT_REASON], ['.agents/skills', 'skipped', REPO_KEPT_REASON]]);
  assert.ok(d1.notes.includes(`project ${APP}: release-notes: ${REPO_KEPT_REASON} - nothing is linked for it`));
  // link of another skill with that name: a conflict
  const d2 = computeDesired('alpha', [me, acme], { bindings: [repo, proj('acme', 'release-notes', 'link', ['claude'])], projects: reg });
  assert.deepEqual(d2.libraryProjects![0].held.map(h => [h.dir, h.state, h.reason]), [['.claude/skills', 'conflict', REPO_CLASH_REASON]]);
  // other skills of the project are linked as before
  const d3 = computeDesired('alpha', [me], { bindings: [repo, proj('me', 'notes', 'link', ['claude'])], projects: reg });
  assert.deepEqual(d3.libraryProjects![0].skills.map(s => s.name), ['notes']);
});

test('Codex reading ~/.claude/skills through the shared link: the project copy for Codex is loaded once (same content) or a conflict (other content); Antigravity is not affected', () => {
  const me = load('me', 'personal', [skill('release-notes'), skill('other-notes')]);
  const acme = load('acme', 'team', [skill('release-notes', 'the team version')]);
  const globalClaude = all('me', 'release-notes', ['claude']);
  const linkCodex = proj('me', 'release-notes', 'link', ['codex']);
  // without the link: Codex gets the project copy
  const off = computeDesired('alpha', [me], { bindings: [globalClaude, linkCodex], projects: reg, codexReadsClaude: false }).libraryProjects![0];
  assert.deepEqual([off.skills.map(s => [s.name, s.tools]), off.held], [[['release-notes', ['codex']]], []]);
  // with the link: Codex sees the global Claude Code copy already
  const d = computeDesired('alpha', [me], { bindings: [globalClaude, linkCodex], projects: reg, codexReadsClaude: true });
  const on = d.libraryProjects![0];
  assert.deepEqual([on.skills, on.held.map(h => [h.dir, h.tools, h.state, h.reason])], [[], [['.agents/skills', ['codex'], 'skipped', LOADED_ONCE_NOTE]]]);
  assert.ok(d.notes.includes(`project ${APP}: release-notes (codex): ${LOADED_ONCE_NOTE}`));
  // other content delivered globally to Claude Code: the existing conflict
  const c = computeDesired('alpha', [acme, me], { bindings: [all('acme', 'release-notes', ['claude']), linkCodex], projects: reg, codexReadsClaude: true }).libraryProjects![0];
  assert.deepEqual(c.held.map(h => [h.dir, h.state, h.reason]), [['.agents/skills', 'conflict', GLOBAL_CLASH_REASON]]);
  // Antigravity does not read that link: it still gets the copy (Codex may list it twice)
  const both = computeDesired('alpha', [me], { bindings: [globalClaude, proj('me', 'release-notes', 'link', ['codex', 'antigravity'])], projects: reg, codexReadsClaude: true });
  assert.deepEqual(both.libraryProjects![0].skills.map(s => [s.name, s.tools]), [['release-notes', ['antigravity']]]);
  assert.ok(both.notes.some(n => n.includes('codex already get it through All projects') && n.includes('(codex may list it twice)')));
  const agyOnly = computeDesired('alpha', [me], { bindings: [globalClaude, proj('me', 'release-notes', 'link', ['antigravity'])], projects: reg, codexReadsClaude: true });
  assert.deepEqual(agyOnly.libraryProjects![0].skills.map(s => s.tools), [['antigravity']]);
  // the Claude Code folder of the project keeps the old rule
  const cl = computeDesired('alpha', [me], { bindings: [all('me', 'other-notes', ['claude']), proj('me', 'other-notes', 'link', ['claude', 'codex'])], projects: reg, codexReadsClaude: true }).libraryProjects![0];
  assert.deepEqual(cl.held.map(h => [h.dir, h.state]), [['.claude/skills', 'skipped'], ['.agents/skills', 'skipped']]);
});
