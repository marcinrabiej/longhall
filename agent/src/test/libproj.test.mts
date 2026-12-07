// Library skills in project checkouts, mode link (0.24.0, slice B3), on throwaway git repositories: the Claude Code
// link and the one real copy for Codex and Antigravity, the managed block in .git/info/exclude, a clean `git status`,
// every refusal (tracked, foreign folder or link, a linked skills folder, not a git checkout, unreadable ownership
// file), drift of a link and of a copy, removal of owned unchanged entries only (with backups), held places (loaded
// once, conflict), worktrees (existing, created by Longhall, removed), an absent field (older hub) versus an empty
// list, and the ownership file surviving a manifest rewritten by code that knows only the old fields.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, unlinkSync, existsSync, lstatSync, readlinkSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { plan, apply, enroll, status, readManifest, writeManifest } from '../armory/node.mjs';
import { readOwnership, ownershipPath, libraryCopyDir, renderExclude, excludeBlock, libraryWorktree, EXCLUDE_BEGIN, EXCLUDE_END, heldForeignNote } from '../armory/libproj.mjs';
import { filesHash, DesiredNode, DesiredLibraryProject, TreeFile, LOADED_ONCE_NOTE, GLOBAL_CLASH_REASON } from '../armory/model.mjs';
import { createWorktree, removeWorktree } from '../worktree.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-libproj-'));
const PID = 'example.com/acme/app';
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skillFiles = (name: string, body = name) => [file('SKILL.md', `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`), file('notes/extra.md', `extra ${body}\n`)];
const skill = (name: string, tools: string[], body = name) => { const files = skillFiles(name, body); return { name, armory: 'me', section: 'me', hash: filesHash(files), files, tools }; };
const statusOf = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all').trim();

before(() => {
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
/** a node (home, state, enrolled for every tool) with a project checkout ~/dev/app (one commit, origin remote) */
function setup(o: { exclude?: string | null } = {}) {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const app = join(home, 'dev', 'app');
  put(join(app, 'README.md'), 'app\n');
  git(app, 'init', '-q'); git(app, 'remote', 'add', 'origin', 'git@example.com:acme/app.git');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
  if (o.exclude !== undefined) { if (o.exclude === null) rmSync(join(app, '.git', 'info', 'exclude'), { force: true }); else writeFileSync(join(app, '.git', 'info', 'exclude'), o.exclude); }
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [], codexDir: join(home, '.codex') };
  for (const t of ['claude', 'codex', 'antigravity'] as const) enroll(ctx, 'test', t);
  return { root, home, app, appReal: realpathSync(app), ctx };
}
const desired = (lp?: DesiredLibraryProject[]): DesiredNode => ({ node: 'alpha', armories: ['me'], tools: {}, claudeMd: null, skills: [], settings: [], projects: [], dirs: [], notes: [], errors: [], ...(lp ? { libraryProjects: lp } : {}) });
const project = (skills: any[], held: any[] = [], path: string | null = '~/dev/app'): DesiredLibraryProject => ({ project: PID, path, tools: [...new Set(skills.flatMap(s => s.tools))] as string[], skills, held });
const places = (r: { changes: any[] }): Record<string, any[]> => Object.fromEntries(r.changes.filter(c => c.kind === 'library-project').map(c => [c.item, [c.state, c.reason]]));
const K = (rel: string, wt = 'main') => `project:${PID}|${rel}|${wt}`;
const exclude = (app: string) => readFileSync(join(app, '.git', 'info', 'exclude'), 'utf8');

test('link for Claude Code, one real copy for Codex and Antigravity, excluded from git, then nothing to do', () => {
  const { ctx, app, appReal } = setup();
  const s = skill('release-notes', ['claude', 'codex', 'antigravity']);
  const before0 = exclude(app);
  const pv = plan(ctx, desired([project([s])]));
  assert.deepEqual(places(pv), { [K('.claude/skills/release-notes')]: ['create', 'written by Longhall'], [K('.agents/skills/release-notes')]: ['create', 'written by Longhall'] });
  assert.equal(existsSync(join(app, '.claude')), false, 'a preview writes nothing');
  const r = apply(ctx, desired([project([s])]), { actor: 'test' });
  const link = join(app, '.claude', 'skills', 'release-notes');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readlinkSync(link), libraryCopyDir(ctx, 'me', 'release-notes'), 'an absolute link to Longhall\'s copy');
  assert.equal(filesHash(s.files), s.hash);
  assert.equal(readFileSync(join(link, 'SKILL.md'), 'utf8'), s.files[0].content);
  const copy = join(app, '.agents', 'skills', 'release-notes');
  assert.ok(lstatSync(copy).isDirectory() && !lstatSync(copy).isSymbolicLink(), 'a real copy for Codex and Antigravity');
  assert.equal(readFileSync(join(copy, 'notes', 'extra.md'), 'utf8'), 'extra release-notes\n');
  assert.equal(exclude(app), `${before0}${EXCLUDE_BEGIN}\n/.agents/skills/release-notes\n/.claude/skills/release-notes\n${EXCLUDE_END}\n`);
  assert.equal(statusOf(app), '', 'nothing shows in git status');
  const own = readOwnership(ctx)!;
  assert.deepEqual(Object.keys(own), [appReal]);
  assert.deepEqual(Object.fromEntries(Object.entries(own[appReal]).map(([k, v]) => [k, [v.kind, v.section, v.hash]])), { '.agents/skills/release-notes': ['copy', 'me', s.hash], '.claude/skills/release-notes': ['link', 'me', s.hash] });
  assert.equal(r.applied, 2);
  assert.equal(readManifest(ctx).dirs['library/me/release-notes'], undefined, 'not in manifest.json');
  const again = plan(ctx, desired([project([s])]));
  assert.deepEqual(Object.values(places(again)).map(x => x[0]), ['none', 'none']);
  assert.equal(again.ops.some(o => o.item === 'library-projects'), false, 'nothing to run');
});

test('the exclude block: added, extended, shrunk, removed when empty; foreign lines and a missing final newline kept', () => {
  const original = '# my own\n*.log\nlocal-notes';
  const { ctx, app } = setup({ exclude: original });
  const a = skill('a', ['claude']), b = skill('b', ['claude', 'codex']);
  apply(ctx, desired([project([a])]), { actor: 't' });
  assert.equal(exclude(app), `${original}\n${EXCLUDE_BEGIN}\n/.claude/skills/a\n${EXCLUDE_END}`);
  assert.equal(statusOf(app), '');
  apply(ctx, desired([project([a, b])]), { actor: 't' });
  assert.equal(exclude(app), `${original}\n${EXCLUDE_BEGIN}\n/.agents/skills/b\n/.claude/skills/a\n/.claude/skills/b\n${EXCLUDE_END}`);
  // a foreign line appended by someone after the block stays where it is
  writeFileSync(join(app, '.git', 'info', 'exclude'), exclude(app) + '\nlater-line\n');
  apply(ctx, desired([project([b])]), { actor: 't' });
  assert.equal(exclude(app), `${original}\n${EXCLUDE_BEGIN}\n/.agents/skills/b\n/.claude/skills/b\n${EXCLUDE_END}\nlater-line\n`);
  assert.equal(existsSync(join(app, '.claude', 'skills', 'a')), false);
  assert.equal(statusOf(app), '');
  apply(ctx, desired([project([])]), { actor: 't' });
  assert.equal(exclude(app), `${original}\nlater-line\n`);
  assert.equal(statusOf(app), '', 'after removal too');
  // pure: a block added to a file without a final newline goes away without a trace
  const t1 = renderExclude('x', ['/.claude/skills/z']);
  assert.equal(t1, `x\n${EXCLUDE_BEGIN}\n/.claude/skills/z\n${EXCLUDE_END}`);
  assert.equal(renderExclude(t1, []), 'x');
  assert.equal(renderExclude(renderExclude('x\n', ['/a']), []), 'x\n');
  assert.equal(renderExclude(null, ['/a']), `${EXCLUDE_BEGIN}\n/a\n${EXCLUDE_END}\n`);
  assert.match(excludeBlock(`${EXCLUDE_BEGIN}\n/a\n`).error!, /well-formed/);
});

test('a tracked path, a foreign folder and a foreign link are conflicts and stay untouched', () => {
  const { ctx, app } = setup();
  put(join(app, '.claude', 'skills', 'tracked', 'SKILL.md'), 'mine, in git\n');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'tracked skill');
  put(join(app, '.claude', 'skills', 'foreign', 'SKILL.md'), 'mine, not in git\n');
  mkdirSync(join(app, '.agents', 'skills'), { recursive: true });
  symlinkSync('/somewhere/else', join(app, '.agents', 'skills', 'linked'));
  const ex0 = exclude(app);
  const st0 = statusOf(app);
  const want = [skill('tracked', ['claude']), skill('foreign', ['claude']), skill('linked', ['codex'])];
  const r = apply(ctx, desired([project(want)]), { actor: 't' });
  assert.deepEqual(places(r), {
    [K('.claude/skills/tracked')]: ['conflict', 'tracked in git'],
    [K('.claude/skills/foreign')]: ['conflict', 'exists and is not managed by Longhall'],
    [K('.agents/skills/linked')]: ['conflict', 'exists and is not managed by Longhall'],
  });
  assert.equal(readFileSync(join(app, '.claude', 'skills', 'tracked', 'SKILL.md'), 'utf8'), 'mine, in git\n');
  assert.equal(readFileSync(join(app, '.claude', 'skills', 'foreign', 'SKILL.md'), 'utf8'), 'mine, not in git\n');
  assert.equal(readlinkSync(join(app, '.agents', 'skills', 'linked')), '/somewhere/else');
  assert.equal(exclude(app), ex0, 'no block for refused places');
  assert.equal(statusOf(app), st0);
  assert.deepEqual(readOwnership(ctx), {});
  assert.equal(r.applied, 0);
});

test('.agents/skills linked to .claude/skills: a conflict, nothing is written through it', () => {
  const { ctx, app } = setup();
  mkdirSync(join(app, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(app, '.agents'), { recursive: true });
  symlinkSync('../.claude/skills', join(app, '.agents', 'skills'));
  const st0 = statusOf(app);
  assert.equal(st0, '?? .agents/skills', 'the user\'s own link');
  const s = skill('notes', ['claude', 'codex', 'antigravity']);
  const r = apply(ctx, desired([project([s])]), { actor: 't' });
  const pl = r.changes.find(c => c.item === K('.agents/skills/notes'))!;
  assert.deepEqual([pl.state, pl.reason, pl.action], ['conflict', 'the skills folder is a link', 'skip']);
  assert.match(pl.notes!.join(' '), /is a symbolic link to \.\.\/\.claude\/skills: Longhall never writes through it/);
  // the Claude Code place is written (a link), never a real copy through the linked folder
  assert.ok(lstatSync(join(app, '.claude', 'skills', 'notes')).isSymbolicLink());
  assert.deepEqual(Object.keys(readOwnership(ctx)![realpathSync(app)]), ['.claude/skills/notes']);
  assert.equal(statusOf(app), st0, 'nothing new in git status');
});

test('drift: a link pointing elsewhere and an edited copy are reported and left; overwrite restores them with a backup', () => {
  const { ctx, app } = setup();
  const s = skill('notes', ['claude', 'antigravity']);
  apply(ctx, desired([project([s])]), { actor: 't' });
  const link = join(app, '.claude', 'skills', 'notes');
  const copy = join(app, '.agents', 'skills', 'notes');
  unlinkSync(link); symlinkSync('/elsewhere', link);
  writeFileSync(join(copy, 'SKILL.md'), 'edited by hand\n');
  const pv = plan(ctx, desired([project([s])]));
  assert.deepEqual(places(pv), { [K('.claude/skills/notes')]: ['drift', 'the link points elsewhere'], [K('.agents/skills/notes')]: ['drift', 'changed in the checkout after Longhall wrote it'] });
  apply(ctx, desired([project([s])]), { actor: 't' });
  assert.equal(readlinkSync(link), '/elsewhere');
  assert.equal(readFileSync(join(copy, 'SKILL.md'), 'utf8'), 'edited by hand\n');
  const st = status(ctx);
  assert.deepEqual(st.drift.filter((d: any) => d.kind === 'library-project').map((d: any) => [d.item, d.state]).sort(), [[K('.agents/skills/notes'), 'modified'], [K('.claude/skills/notes'), 'modified']]);
  // overwrite only the copy (the drift action "overwrite with the library")
  const r = apply(ctx, desired([project([s])]), { actor: 't', only: [K('.agents/skills/notes')], overwriteDrift: true });
  assert.deepEqual(places(r), { [K('.agents/skills/notes')]: ['update', 'changed in the checkout after Longhall wrote it'] });
  assert.equal(readFileSync(join(copy, 'SKILL.md'), 'utf8'), s.files[0].content);
  assert.ok(r.backupDir);
  const bk = join(r.backupDir!, 'projects');
  const found = execFileSync('grep', ['-rl', 'edited by hand', bk], { encoding: 'utf8' }).trim();
  assert.match(found, /agents\/notes\/SKILL\.md$/, 'the edited copy is in the backups');
  assert.equal(readlinkSync(link), '/elsewhere', 'the other place untouched');
  apply(ctx, desired([project([s])]), { actor: 't', overwriteDrift: true });
  assert.equal(readlinkSync(link), libraryCopyDir(ctx, 'me', 'notes'));
  assert.equal(statusOf(app), '');
});

test('removal: only owned unchanged entries go (with a backup of copies); a changed one stays with its exclude line', () => {
  const { ctx, app, appReal } = setup();
  const a = skill('a', ['claude', 'codex']), b = skill('b', ['codex']);
  apply(ctx, desired([project([a, b])]), { actor: 't' });
  writeFileSync(join(app, '.agents', 'skills', 'b', 'SKILL.md'), 'changed\n');
  const r = apply(ctx, desired([]), { actor: 't' });
  assert.deepEqual(places(r), {
    [K('.claude/skills/a')]: ['remove', 'no binding delivers it here any more'],
    [K('.agents/skills/a')]: ['remove', 'no binding delivers it here any more'],
    [K('.agents/skills/b')]: ['drift', 'changed in the checkout after Longhall wrote it'],
  });
  assert.equal(existsSync(join(app, '.claude', 'skills', 'a')), false);
  assert.equal(existsSync(join(app, '.agents', 'skills', 'a')), false);
  assert.equal(readFileSync(join(app, '.agents', 'skills', 'b', 'SKILL.md'), 'utf8'), 'changed\n');
  assert.ok(existsSync(join(r.backupDir!, 'projects')), 'a backup of the removed copy');
  assert.ok((readdirSync(join(r.backupDir!, 'projects'), { recursive: true }) as string[]).some(x => String(x).endsWith('agents/a/SKILL.md')));
  assert.deepEqual(Object.keys(readOwnership(ctx)![appReal]), ['.agents/skills/b']);
  assert.match(exclude(app), /\/\.agents\/skills\/b\n/);
  assert.doesNotMatch(exclude(app), /skills\/a/);
  assert.equal(statusOf(app), '', 'the changed copy is still excluded');
  assert.equal(existsSync(libraryCopyDir(ctx, 'me', 'a')), false, 'Longhall\'s copy goes when nothing needs it');
});

test('held places: loaded once (skipped, an owned one removed) and a conflict (left as it is)', () => {
  const { ctx, app } = setup();
  const s = skill('notes', ['claude', 'codex']);
  apply(ctx, desired([project([s])]), { actor: 't' });
  const held = [
    { name: 'notes', section: 'me', dir: '.claude/skills', tools: ['claude'], state: 'skipped', reason: LOADED_ONCE_NOTE },
    { name: 'notes', section: 'me', dir: '.agents/skills', tools: ['codex'], state: 'conflict', reason: GLOBAL_CLASH_REASON },
    { name: 'other', section: 'me', dir: '.claude/skills', tools: ['claude'], state: 'skipped', reason: LOADED_ONCE_NOTE },
  ];
  const r = apply(ctx, desired([project([], held)]), { actor: 't' });
  assert.deepEqual(places(r), {
    [K('.claude/skills/notes')]: ['remove', LOADED_ONCE_NOTE],
    [K('.agents/skills/notes')]: ['conflict', GLOBAL_CLASH_REASON],
    [K('.claude/skills/other')]: ['skipped', LOADED_ONCE_NOTE],
  });
  assert.equal(existsSync(join(app, '.claude', 'skills', 'notes')), false);
  assert.ok(existsSync(join(app, '.agents', 'skills', 'notes', 'SKILL.md')), 'the conflict place keeps what Longhall wrote');
  assert.equal(statusOf(app), '');
});

test('held places: an entry Longhall does not own at a loaded-once place gets a note (the session sees two skills), nothing is touched', () => {
  const { ctx, app } = setup();
  put(join(app, '.claude', 'skills', 'notes', 'SKILL.md'), '---\nname: notes\n---\nhand-made\n');
  mkdirSync(join(app, '.agents', 'skills'), { recursive: true });
  symlinkSync(join(app, '.claude', 'skills', 'notes'), join(app, '.agents', 'skills', 'notes'));
  const held = [
    { name: 'notes', section: 'me', dir: '.claude/skills', tools: ['claude'], state: 'skipped', reason: LOADED_ONCE_NOTE },
    { name: 'notes', section: 'me', dir: '.agents/skills', tools: ['codex'], state: 'skipped', reason: LOADED_ONCE_NOTE },
    { name: 'clean', section: 'me', dir: '.claude/skills', tools: ['claude'], state: 'skipped', reason: LOADED_ONCE_NOTE },
  ];
  const r = apply(ctx, desired([project([], held)]), { actor: 't' });
  assert.deepEqual(places(r), {
    [K('.claude/skills/notes')]: ['skipped', LOADED_ONCE_NOTE],
    [K('.agents/skills/notes')]: ['skipped', LOADED_ONCE_NOTE],
    [K('.claude/skills/clean')]: ['skipped', LOADED_ONCE_NOTE],
  });
  const notes = Object.fromEntries(r.changes.filter((c: any) => c.kind === 'library-project').map((c: any) => [c.item, c.notes]));
  assert.deepEqual(notes[K('.claude/skills/notes')], [LOADED_ONCE_NOTE, heldForeignNote('folder')]);
  assert.equal(heldForeignNote('folder'), 'a folder with this name already exists in the checkout and is not managed by Longhall: sessions there see this skill twice');
  assert.deepEqual(notes[K('.agents/skills/notes')], [LOADED_ONCE_NOTE, heldForeignNote('link')]);
  assert.deepEqual(notes[K('.claude/skills/clean')], [LOADED_ONCE_NOTE]);
  assert.equal(readFileSync(join(app, '.claude', 'skills', 'notes', 'SKILL.md'), 'utf8'), '---\nname: notes\n---\nhand-made\n');
  assert.ok(lstatSync(join(app, '.agents', 'skills', 'notes')).isSymbolicLink());
});

test('worktrees: existing ones get the entries, a new Longhall worktree gets them at creation, a removed one does not break the next deploy', async () => {
  const { ctx, app } = setup();
  const s = skill('notes', ['claude', 'antigravity']);
  const wt1 = join(app, '..', 'app-feature');
  git(app, 'worktree', 'add', '-q', '-b', 'feature', wt1);
  const wt1Real = realpathSync(wt1);
  const r = apply(ctx, desired([project([s])]), { actor: 't' });
  const wtLabel = '~/dev/app-feature';
  assert.deepEqual(Object.keys(places(r)).sort(), [K('.agents/skills/notes'), K('.agents/skills/notes', wtLabel), K('.claude/skills/notes'), K('.claude/skills/notes', wtLabel)].sort());
  assert.ok(lstatSync(join(wt1, '.claude', 'skills', 'notes')).isSymbolicLink());
  assert.ok(existsSync(join(wt1, '.agents', 'skills', 'notes', 'SKILL.md')));
  assert.equal(statusOf(wt1), '', 'the shared exclude file covers the worktree');
  // a Longhall session worktree (worktree.mts) gets the same entries when it is created
  const info = await createWorktree(app, 'order-1');
  const notes = libraryWorktree(ctx, info.repo, info.root);
  assert.deepEqual(notes, ['library skills: 2 added to the worktree (as in the checkout)']);
  assert.ok(lstatSync(join(info.root, '.claude', 'skills', 'notes')).isSymbolicLink());
  assert.equal(readFileSync(join(info.root, '.agents', 'skills', 'notes', 'SKILL.md'), 'utf8'), s.files[0].content);
  assert.equal(statusOf(info.root), '');
  assert.equal(statusOf(app), '', 'the .longhall-worktrees entry and the block keep the checkout clean');
  assert.deepEqual(Object.keys(readOwnership(ctx)![realpathSync(info.root)]).sort(), ['.agents/skills/notes', '.claude/skills/notes']);
  assert.equal(plan(ctx, desired([project([s])])).changes.filter(c => c.kind === 'library-project' && c.state !== 'none').length, 0, 'the next deploy sees it as done');
  // removed worktrees: the next deploy forgets them and works
  rmSync(wt1, { recursive: true, force: true });
  const rw = await removeWorktree({ root: info.root, repo: info.repo, base: info.base }, true);
  assert.equal(rw.removed, true);
  const r2 = apply(ctx, desired([project([s])]), { actor: 't' });
  const gone = r2.changes.filter(c => c.kind === 'library-project' && c.state !== 'none');
  assert.equal(gone.length, 4, 'two worktrees x two places');
  assert.ok(gone.every(c => c.state === 'remove' && c.reason === 'the checkout or worktree is gone' && c.action === 'unmanage'));
  assert.deepEqual(Object.keys(readOwnership(ctx)!), [realpathSync(app)]);
  assert.equal(wt1Real.length > 0, true);
  assert.equal(statusOf(app), '');
});

test('absent libraryProjects (older hub) touches nothing; an empty list removes what Longhall owns', () => {
  const { ctx, app } = setup();
  const s = skill('notes', ['claude', 'codex']);
  apply(ctx, desired([project([s])]), { actor: 't' });
  const ex = exclude(app);
  const own = readFileSync(ownershipPath(ctx), 'utf8');
  const r = apply(ctx, desired(), { actor: 't' });
  assert.equal(r.changes.some(c => c.kind === 'library-project'), false);
  assert.ok(lstatSync(join(app, '.claude', 'skills', 'notes')).isSymbolicLink());
  assert.equal(exclude(app), ex);
  assert.equal(readFileSync(ownershipPath(ctx), 'utf8'), own);
  // a project whose checkout is not known now (path null): left as it is
  const keep = apply(ctx, desired([project([], [], null)]), { actor: 't' });
  assert.equal(keep.changes.some(c => c.kind === 'library-project'), false);
  assert.ok(keep.notes.some(x => x === `project ${PID}: the checkout of this project is not known to the hub now - left as it is`));
  assert.ok(lstatSync(join(app, '.claude', 'skills', 'notes')).isSymbolicLink());
  apply(ctx, desired([]), { actor: 't' });
  assert.equal(existsSync(join(app, '.claude', 'skills', 'notes')), false);
  assert.equal(existsSync(join(app, '.agents', 'skills', 'notes')), false);
  assert.doesNotMatch(exclude(app), /longhall library/);
  assert.deepEqual(readOwnership(ctx), {});
  assert.equal(statusOf(app), '');
});

test('the ownership file survives a manifest rewritten by code that knows only the old fields', () => {
  const { ctx, app, appReal } = setup();
  const s = skill('notes', ['claude']);
  apply(ctx, desired([project([s])]), { actor: 't' });
  const own = readFileSync(ownershipPath(ctx), 'utf8');
  // an older agent: reads the known fields and writes them back (unknown ones would be dropped)
  const old = JSON.parse(readFileSync(join(ctx.stateDir, 'armory', 'manifest.json'), 'utf8'));
  const known = ['version', 'node', 'tools', 'settings', 'projects', 'dirs', 'history', 'enrolled', 'claudeMd', 'skills', 'codex'];
  writeFileSync(join(ctx.stateDir, 'armory', 'manifest.json'), JSON.stringify(Object.fromEntries(Object.entries(old).filter(([k]) => known.includes(k))), null, 2));
  writeManifest(ctx, readManifest(ctx));
  assert.equal(readFileSync(ownershipPath(ctx), 'utf8'), own);
  assert.deepEqual(Object.keys(readOwnership(ctx)![appReal]), ['.claude/skills/notes']);
  assert.deepEqual(Object.values(places(plan(ctx, desired([project([s])])))).map(x => x[0]), ['none']);
  assert.equal(statusOf(app), '');
});

test('refusals that are not about one path: not a git checkout, an unreadable ownership file, a broken exclude block', () => {
  const { ctx, home, app } = setup();
  mkdirSync(join(home, 'dev', 'plain'), { recursive: true });
  const s = skill('notes', ['claude']);
  const r = apply(ctx, desired([{ ...project([s]), path: '~/dev/plain' }]), { actor: 't' });
  assert.deepEqual(places(r), { [K('.claude/skills/notes')]: ['conflict', 'not a git repository'] });
  assert.equal(existsSync(join(home, 'dev', 'plain', '.claude')), false);
  // a hand-broken block: nothing is written in that repository
  writeFileSync(join(app, '.git', 'info', 'exclude'), `x\n${EXCLUDE_BEGIN}\n/foo\n`);
  const r2 = apply(ctx, desired([project([s])]), { actor: 't' });
  assert.deepEqual(places(r2), { [K('.claude/skills/notes')]: ['conflict', 'the exclude block cannot be written'] });
  assert.equal(existsSync(join(app, '.claude')), false);
  writeFileSync(join(app, '.git', 'info', 'exclude'), 'x\n');
  writeFileSync(ownershipPath(ctx), '{ broken');
  const r3 = apply(ctx, desired([project([s])]), { actor: 't' });
  assert.deepEqual(places(r3), { [K('.claude/skills/notes')]: ['conflict', 'the ownership file cannot be read'] });
  assert.equal(existsSync(join(app, '.claude')), false);
  assert.equal(readFileSync(ownershipPath(ctx), 'utf8'), '{ broken', 'never rewritten');
});

test('an updated library skill: the link stays, Longhall\'s copy and the project copy follow', () => {
  const { ctx, app } = setup();
  apply(ctx, desired([project([skill('notes', ['claude', 'codex'], 'v1')])]), { actor: 't' });
  const v2 = skill('notes', ['claude', 'codex'], 'v2');
  const r = apply(ctx, desired([project([v2])]), { actor: 't' });
  assert.deepEqual(Object.values(places(r)).map(x => x[0]), ['update', 'update']);
  assert.match(readFileSync(join(app, '.claude', 'skills', 'notes', 'SKILL.md'), 'utf8'), /v2/);
  assert.match(readFileSync(join(app, '.agents', 'skills', 'notes', 'SKILL.md'), 'utf8'), /v2/);
  assert.ok(r.backupDir, 'the previous project copy is backed up');
  assert.equal(statusOf(app), '');
});
