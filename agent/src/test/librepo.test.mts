// Library skills kept in project repositories, mode "repo" (0.24.1, slice B4), on throwaway repositories with a local
// bare repository as origin: the marker file and its hash (equal to the library's), a prepared branch from
// origin/<default> in a new worktree with exactly one commit touching only the skill folders and the marker, no push
// (ls-remote unchanged), the main checkout with staged, unstaged and untracked changes byte for byte and index for
// index unaffected, files removed from the library skill removed in the branch, every refusal, cleanup after a failure
// (injected, and a real pre-commit hook), the status fields for each case and reading a skill from the working tree or
// the default branch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, chmodSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoStatus, repoPrepare, repoRead, REFUSALS, BRANCH_PREFIX } from '../armory/librepo.mjs';
import { parseArmory, filesHash, skillFilesHash, renderRepoMarker, parseRepoMarker, REPO_MARKER, TreeFile } from '../armory/model.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-librepo-'));
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
/** a library skill as the hub sends it (longhall.json is armory-side and never sent) */
const lib = (name: string, files: TreeFile[], section = 'me') => ({ name, section, hash: skillFilesHash(files), files });
const RN = () => [file('SKILL.md', skillMd('release-notes')), file('template.md', '# Release\n')];

before(() => {
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
/** a home with ~/dev/app cloned from a local bare origin (one commit on main), and a second clone to push from */
function setup(o: { files?: Record<string, string> } = {}) {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  mkdirSync(home, { recursive: true });
  git(root, 'init', '-q', '--bare', origin);
  for (const [p, c] of Object.entries({ 'README.md': 'app\n', ...(o.files || {}) })) put(join(seed, p), c);
  git(seed, 'init', '-q'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'remote', 'add', 'origin', origin); git(seed, 'push', '-q', 'origin', 'main');
  mkdirSync(join(home, 'dev'), { recursive: true });
  git(join(home, 'dev'), 'clone', '-q', origin, 'app');
  const app = join(home, 'dev', 'app');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [] };
  /** commit files in the seed clone and push them to origin (someone else's change) */
  const pushFromSeed = (files: Record<string, string | null>, msg = 'change') => {
    git(seed, 'pull', '-q', '--ff-only', 'origin', 'main');
    for (const [p, c] of Object.entries(files)) { if (c === null) rmSync(join(seed, p), { recursive: true, force: true }); else put(join(seed, p), c); }
    git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', msg); git(seed, 'push', '-q', 'origin', 'main');
  };
  return { root, home, origin, seed, app, appReal: realpathSync(app), ctx, pushFromSeed };
}
const lsRemote = (origin: string) => git(dirname(origin), 'ls-remote', origin);
const branches = (app: string) => git(app, 'for-each-ref', '--format=%(refname)', 'refs/heads').trim().split('\n').filter(Boolean).sort();
const worktrees = (app: string) => git(app, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).sort();

test('the marker hash equals the library hash of the skill (longhall.json excluded) and the marker text is stable', () => {
  const a = parseArmory({ name: 'me', node: null, path: '/x', autoCommit: false }, { root: '/x', files: [file('armory.json', JSON.stringify({ name: 'me', kind: 'personal' })), ...RN().map(f => ({ ...f, path: `skills/release-notes/${f.path}` })), file('skills/release-notes/longhall.json', '{"tools":{"only":["claude"]}}')] });
  const s = a.skills['release-notes'];
  assert.equal(skillFilesHash(RN()), s.hash);
  assert.equal(skillFilesHash([...RN(), file('longhall.json', '{}')]), s.hash, 'the metadata file never counts');
  assert.equal(filesHash(RN()), s.hash);
  const text = renderRepoMarker({ version: 1, skills: { zeta: { section: 'acme', name: 'zeta', hash: 'h2' }, 'release-notes': { section: 'me', name: 'release-notes', hash: s.hash } } });
  assert.equal(text, `{\n  "version": 1,\n  "skills": {\n    "release-notes": {\n      "section": "me",\n      "name": "release-notes",\n      "hash": "${s.hash}"\n    },\n    "zeta": {\n      "section": "acme",\n      "name": "zeta",\n      "hash": "h2"\n    }\n  }\n}\n`);
  assert.deepEqual(parseRepoMarker(text).marker!.skills.zeta, { section: 'acme', name: 'zeta', hash: 'h2' });
  assert.match(parseRepoMarker('{').error!, /^invalid JSON/);
  assert.equal(parseRepoMarker('{"version":2,"skills":{}}').error, 'not {"version": 1, "skills": {...}}');
});

test('prepare: a new branch from origin/main in a new worktree, one commit with only the skill and the marker, no push, the main checkout untouched', async () => {
  const { ctx, app, appReal, origin } = setup({ files: { 'src/a.txt': 'a\n', 'src/b.txt': 'b\n' } });
  // the main checkout: on another branch, with staged, unstaged and untracked changes
  git(app, 'checkout', '-q', '-b', 'work');
  put(join(app, 'src', 'a.txt'), 'staged change\n'); git(app, 'add', 'src/a.txt');
  put(join(app, 'src', 'b.txt'), 'unstaged change\n');
  put(join(app, 'notes.txt'), 'untracked\n');
  put(join(app, '.claude', 'skills', 'mine', 'SKILL.md'), 'my own untracked skill\n');
  const snap = () => ({ st: git(app, 'status', '--porcelain=v2', '--branch', '--untracked-files=all'), idx: git(app, 'ls-files', '-s', '--debug'), cached: git(app, 'diff', '--cached'), diff: git(app, 'diff'), head: git(app, 'rev-parse', 'HEAD'), a: readFileSync(join(app, 'src', 'a.txt'), 'utf8'), b: readFileSync(join(app, 'src', 'b.txt'), 'utf8'), u: readFileSync(join(app, 'notes.txt'), 'utf8'), stash: git(app, 'stash', 'list') });
  const before0 = snap();
  const remote0 = lsRemote(origin);
  const base = git(app, 'rev-parse', 'origin/main').trim();
  const s = lib('release-notes', RN());

  const st0 = await repoStatus(ctx, { project: '~/dev/app', skills: ['release-notes'] }) as any;
  assert.equal(st0.ok, true);
  assert.deepEqual([st0.base, st0.baseCommit, st0.defaultBranch, st0.checkoutBranch], ['origin/main', base, 'main', 'work']);
  assert.deepEqual(st0.skills, [{ name: 'release-notes', marker: null, worktreeMarker: null, defaultHash: null, defaultFiles: 0, worktreeHash: null, worktreeFiles: 0, branches: [] }]);

  // a dry run writes nothing
  const dry = await repoPrepare(ctx, { project: '~/dev/app', skills: [s] }) as any;
  assert.equal(dry.ok, true, dry.detail);
  assert.equal(dry.dryRun, true);
  assert.match(dry.branch, new RegExp(`^${BRANCH_PREFIX}\\d{8}-[0-9a-f]{6}$`));
  assert.deepEqual(dry.skills, [{ name: 'release-notes', section: 'me', hash: s.hash, files: 2, change: 'add', added: ['SKILL.md', 'template.md'], removed: [], changed: [] }]);
  assert.equal(existsSync(join(app, '.longhall-worktrees')), false);
  assert.deepEqual(branches(app), ['refs/heads/main', 'refs/heads/work']);

  const r = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], confirm: true }) as any;
  assert.equal(r.ok, true, `${r.refused}: ${r.detail}`);
  assert.equal(r.pushed, false);
  const wt = join(appReal, '.longhall-worktrees', r.branch.split('/').pop());
  assert.equal(r.worktree, `~/dev/app/.longhall-worktrees/${r.branch.split('/').pop()}`);
  assert.equal(r.message, 'Update library skills: release-notes');
  assert.deepEqual(r.files, ['.claude/skills/.library.json', '.claude/skills/release-notes/SKILL.md', '.claude/skills/release-notes/template.md']);
  // exactly one commit on top of origin/main, touching only those paths; the worktree is on the new branch
  assert.equal(git(app, 'rev-parse', `${r.commit}^`).trim(), base);
  assert.equal(git(app, 'rev-list', '--count', `${base}..${r.branch}`).trim(), '1');
  assert.equal(git(app, 'rev-parse', `refs/heads/${r.branch}`).trim(), r.commit);
  assert.equal(git(wt, 'symbolic-ref', '--short', 'HEAD').trim(), r.branch);
  assert.equal(git(wt, 'status', '--porcelain').trim(), '', 'the worktree is clean after the commit');
  assert.throws(() => git(app, 'config', `branch.${r.branch}.merge`), 'no upstream: a plain git push there cannot reach main');
  const marker = JSON.parse(git(app, 'show', `${r.commit}:${REPO_MARKER}`));
  assert.deepEqual(marker, { version: 1, skills: { 'release-notes': { section: 'me', name: 'release-notes', hash: s.hash } } });
  assert.equal(git(app, 'show', `${r.commit}:.claude/skills/release-notes/template.md`), '# Release\n');
  // no push, the main checkout byte for byte and index for index as before
  assert.equal(lsRemote(origin), remote0);
  assert.deepEqual(snap(), before0);
  assert.match(readFileSync(join(app, '.git', 'info', 'exclude'), 'utf8'), /^\/\.longhall-worktrees\/$/m);
  assert.equal(readFileSync(join(app, '.claude', 'skills', 'mine', 'SKILL.md'), 'utf8'), 'my own untracked skill\n');
  assert.equal(existsSync(join(app, REPO_MARKER)), false, 'nothing written into the main checkout');

  // the status sees the prepared branch
  const st1 = await repoStatus(ctx, { project: '~/dev/app', skills: ['release-notes'] }) as any;
  assert.deepEqual(st1.skills[0].branches, [{ branch: r.branch, worktree: r.worktree, worktreeExists: true, commit: r.commit, merged: false, hash: s.hash }]);
  assert.equal(st1.skills[0].marker, null, 'origin/main has no marker yet');
  // the same branch name again: refused, nothing new
  const again = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: r.branch, confirm: true }) as any;
  assert.deepEqual([again.ok, again.refused], [false, REFUSALS.branchExists]);
  assert.deepEqual(snap(), before0);
});

test('an update replaces the folder exactly (a file gone from the library is removed) and keeps other marker entries', async () => {
  const old = [file('SKILL.md', skillMd('release-notes', 'old')), file('old.md', 'gone soon\n')];
  const oldHash = skillFilesHash(old);
  const other = { section: 'acme', name: 'other', hash: 'abc' };
  const { ctx, app, origin } = setup({ files: { '.claude/skills/release-notes/SKILL.md': old[0].content, '.claude/skills/release-notes/old.md': old[1].content, [REPO_MARKER]: renderRepoMarker({ version: 1, skills: { 'release-notes': { section: 'me', name: 'release-notes', hash: oldHash }, other } }) } });
  const s = lib('release-notes', RN());
  const remote0 = lsRemote(origin);
  const st = await repoStatus(ctx, { project: '~/dev/app' }) as any;
  assert.deepEqual(st.skills.map((x: any) => [x.name, x.marker?.hash, x.defaultHash, x.worktreeHash]), [['other', 'abc', null, null], ['release-notes', oldHash, oldHash, oldHash]]);
  const r = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: 'library/update-notes', confirm: true }) as any;
  assert.equal(r.ok, true, `${r.refused}: ${r.detail}`);
  assert.deepEqual(r.skills[0], { name: 'release-notes', section: 'me', hash: s.hash, files: 2, change: 'update', added: ['template.md'], removed: ['old.md'], changed: ['SKILL.md'] });
  assert.equal(r.worktree, '~/dev/app/.longhall-worktrees/update-notes');
  assert.deepEqual(git(app, 'ls-tree', '-r', '--name-only', r.commit, '.claude/skills/release-notes').trim().split('\n'), ['.claude/skills/release-notes/SKILL.md', '.claude/skills/release-notes/template.md']);
  assert.deepEqual(git(app, 'diff-tree', '--no-commit-id', '--name-status', '-r', r.commit).trim().split('\n').sort(), ['A\t.claude/skills/release-notes/template.md', 'D\t.claude/skills/release-notes/old.md', 'M\t.claude/skills/.library.json', 'M\t.claude/skills/release-notes/SKILL.md']);
  assert.deepEqual(JSON.parse(git(app, 'show', `${r.commit}:${REPO_MARKER}`)).skills, { other, 'release-notes': { section: 'me', name: 'release-notes', hash: s.hash } });
  assert.equal(lsRemote(origin), remote0);
});

test('refusals: not a git repository, no origin/<default>, bad branch name, existing branch, nothing to change, worktree folder exists, unreadable marker - nothing left behind', async () => {
  const { ctx, home, app, pushFromSeed } = setup();
  const s = lib('release-notes', RN());
  put(join(home, 'plain', 'x.txt'), 'x\n');
  const ng = await repoPrepare(ctx, { project: '~/plain', skills: [s], confirm: true }) as any;
  assert.deepEqual([ng.ok, ng.refused, ng.detail], [false, REFUSALS.notGit, '~/plain is not a git checkout']);
  assert.equal((await repoStatus(ctx, { project: '~/plain' }) as any).refused, REFUSALS.notGit);
  const sub = await repoPrepare(ctx, { project: '~/dev/app/.git', skills: [s], confirm: true }) as any;
  assert.equal(sub.refused, REFUSALS.notGit);
  await assert.rejects(repoPrepare(ctx, { project: '/etc', skills: [s] }), /not inside the home directory/);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', skills: [{ ...s, hash: 'x' }] }), /hash does not match/);
  await assert.rejects(repoPrepare(ctx, { project: '~/dev/app', skills: [{ ...s, files: [file('../x', 'x')] }] }), /bad file path/);
  // a repository without origin
  const solo = join(home, 'dev', 'solo');
  put(join(solo, 'a.txt'), 'a\n'); git(solo, 'init', '-q'); git(solo, 'add', '-A'); git(solo, 'commit', '-q', '-m', 'i');
  const nb = await repoPrepare(ctx, { project: '~/dev/solo', skills: [s], confirm: true }) as any;
  assert.deepEqual([nb.ok, nb.refused], [false, REFUSALS.noBase]);
  assert.deepEqual(branches(solo), ['refs/heads/main']);
  const bb = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: 'bad..name', confirm: true }) as any;
  assert.deepEqual([bb.refused, bb.detail], [REFUSALS.badBranch, '"bad..name" is not a valid branch name']);
  assert.equal((await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: '-x', confirm: true }) as any).refused, REFUSALS.badBranch);
  const be = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: 'main', confirm: true }) as any;
  assert.deepEqual([be.refused, be.detail], [REFUSALS.branchExists, 'the branch main already exists in ~/dev/app']);
  mkdirSync(join(app, '.longhall-worktrees', 'taken'), { recursive: true });
  const wd = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: 'x/taken', confirm: true }) as any;
  assert.deepEqual([wd.refused, wd.detail], [REFUSALS.worktreeDir, '~/dev/app/.longhall-worktrees/taken exists already']);
  // the library content is already in origin/main with the same marker
  pushFromSeed({ '.claude/skills/release-notes/SKILL.md': RN()[0].content, '.claude/skills/release-notes/template.md': RN()[1].content, [REPO_MARKER]: renderRepoMarker({ version: 1, skills: { 'release-notes': { section: 'me', name: 'release-notes', hash: s.hash } } }) });
  git(app, 'fetch', '-q', 'origin');
  const nothing = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], confirm: true }) as any;
  assert.deepEqual([nothing.ok, nothing.refused], [false, REFUSALS.nothing]);
  // same files, other marker entry: the marker alone changes (not "nothing")
  const marker = await repoPrepare(ctx, { project: '~/dev/app', skills: [{ ...s, section: 'acme' }] }) as any;
  assert.deepEqual([marker.ok, marker.skills[0].change], [true, 'marker']);
  // a marker that is not JSON in origin/main
  pushFromSeed({ [REPO_MARKER]: '{ broken' });
  git(app, 'fetch', '-q', 'origin');
  const mk = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], confirm: true }) as any;
  assert.equal(mk.refused, REFUSALS.marker);
  assert.deepEqual(branches(app), ['refs/heads/main']);
  assert.deepEqual(worktrees(app), [`worktree ${realpathSync(app)}`]);
  assert.deepEqual(readdirSync(join(app, '.longhall-worktrees')), ['taken']);
  assert.equal(git(app, 'status', '--porcelain').trim(), '');
});

test('a failure after the worktree exists removes that worktree and the branch it created, and only those', async () => {
  const { ctx, app, origin } = setup();
  const s = lib('release-notes', RN());
  // a worktree and a branch someone made before: never touched
  git(app, 'branch', 'mine');
  git(app, 'worktree', 'add', '-q', join(app, '.longhall-worktrees', 'other'), 'mine');
  put(join(app, '.longhall-worktrees', 'other', 'wip.txt'), 'work in progress\n');
  const wts0 = worktrees(app), br0 = branches(app), remote0 = lsRemote(origin);
  for (const failAt of ['worktree', 'write', 'commit'] as const) {
    const r = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: `longhall/fail-${failAt}`, confirm: true }, { failAt }) as any;
    assert.deepEqual([r.ok, r.refused], [false, REFUSALS.failed], failAt);
    assert.match(r.detail, /injected failure/);
    assert.deepEqual(r.cleanup, { complete: true, left: [] });
    assert.equal(existsSync(join(app, '.longhall-worktrees', `fail-${failAt}`)), false);
    assert.deepEqual(worktrees(app), wts0);
    assert.deepEqual(branches(app), br0);
  }
  // a real failure: the repository's pre-commit hook refuses the commit
  const hook = join(app, '.git', 'hooks', 'pre-commit');
  put(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n'); chmodSync(hook, 0o755);
  const h = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], confirm: true }) as any;
  assert.deepEqual([h.ok, h.refused, h.detail], [false, REFUSALS.failed, 'git commit: no commits today']);
  assert.deepEqual(worktrees(app), wts0);
  assert.deepEqual(branches(app), br0);
  assert.equal(readFileSync(join(app, '.longhall-worktrees', 'other', 'wip.txt'), 'utf8'), 'work in progress\n');
  assert.equal(lsRemote(origin), remote0);
  // ignored skill paths: refused (never git add --force)
  rmSync(hook);
  put(join(app, '.git', 'info', 'exclude'), readFileSync(join(app, '.git', 'info', 'exclude'), 'utf8') + '.claude/\n');
  const ig = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], confirm: true }) as any;
  assert.equal(ig.refused, REFUSALS.ignored);
  assert.deepEqual(worktrees(app), wts0);
  assert.deepEqual(branches(app), br0);
});

test('status fields: in sync, edited in the working tree, edited in the default branch, merged branch, fetch on request (a failed fetch is a note); read from the working tree and the default branch', async () => {
  const s = lib('release-notes', RN());
  const mk = renderRepoMarker({ version: 1, skills: { 'release-notes': { section: 'me', name: 'release-notes', hash: s.hash } } });
  const { ctx, app, pushFromSeed } = setup({ files: { '.claude/skills/release-notes/SKILL.md': RN()[0].content, '.claude/skills/release-notes/template.md': RN()[1].content, [REPO_MARKER]: mk } });
  const one = async (o: any = {}) => { const r = await repoStatus(ctx, { project: '~/dev/app', ...o }) as any; return { r, s: r.skills.find((x: any) => x.name === 'release-notes') }; };
  let { s: x } = await one();
  assert.deepEqual([x.marker.hash, x.worktreeMarker.hash, x.defaultHash, x.worktreeHash, x.defaultFiles], [s.hash, s.hash, s.hash, s.hash, 2]);
  // edited in the working tree (not committed)
  put(join(app, '.claude', 'skills', 'release-notes', 'template.md'), '# Edited\n');
  ({ s: x } = await one());
  assert.equal(x.defaultHash, s.hash);
  assert.notEqual(x.worktreeHash, x.worktreeMarker.hash);
  const rw = await repoRead(ctx, { project: '~/dev/app', name: 'release-notes', from: 'worktree' }) as any;
  assert.deepEqual(rw.files.map((f: any) => [f.path, f.content]), [['SKILL.md', RN()[0].content], ['template.md', '# Edited\n']]);
  assert.equal(rw.hash, x.worktreeHash);
  git(app, 'checkout', '-q', '--', '.');
  // edited in the default branch by someone else: known only after a fetch
  pushFromSeed({ '.claude/skills/release-notes/template.md': '# Theirs\n' });
  ({ s: x } = await one());
  assert.equal(x.defaultHash, s.hash, 'no fetch unless asked');
  const f = await one({ fetch: true });
  assert.equal(f.r.fetched, true);
  assert.notEqual(f.s.defaultHash, f.s.marker.hash);
  assert.equal(f.s.worktreeHash, s.hash, 'the working tree is not changed by a fetch');
  const rd = await repoRead(ctx, { project: '~/dev/app', name: 'release-notes', from: 'default' }) as any;
  assert.deepEqual([rd.base, rd.files.find((y: any) => y.path === 'template.md').content], ['origin/main', '# Theirs\n']);
  assert.equal((await repoRead(ctx, { project: '~/dev/app', name: 'ghost', from: 'default' }) as any).refused, 'no such skill');
  // a prepared branch that was merged (pushed and fast-forwarded by someone) is reported as merged
  const p = await repoPrepare(ctx, { project: '~/dev/app', skills: [s], branch: 'longhall/library-merge-me', confirm: true }) as any;
  assert.equal(p.ok, true, p.detail);
  git(app, 'push', '-q', 'origin', `${p.branch}:main`); // the merge, done by the test, not by Longhall
  git(app, 'fetch', '-q', 'origin');
  ({ s: x } = await one());
  assert.deepEqual(x.branches.map((b: any) => [b.branch, b.merged]), [['longhall/library-merge-me', true]]);
  assert.equal(x.defaultHash, s.hash);
  // a fetch that fails is a note
  git(app, 'remote', 'set-url', 'origin', join(work, 'no-such-origin.git'));
  const ff = await one({ fetch: true });
  assert.equal(ff.r.ok, true);
  assert.equal(ff.r.fetched, false);
  assert.match(ff.r.notes.join('\n'), /^git fetch origin failed: /);
});
