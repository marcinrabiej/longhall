// Library skills kept in project repositories (0.24.1, slice B4) through the server API with a REAL agent
// (agent/dist/agent.mjs) on a throwaway HOME, a project checkout cloned from a local bare origin (an https remote
// mapped to it with url.<path>.insteadOf, so the registry recognises the project): a repo binding is never linked and
// is listed in the library view and the preview for information; prepare (dry run, then a branch: instruction text,
// no push, the main checkout untouched); the states not in repo, branch ready, in sync, library newer, changed in repo
// (working tree, default branch); accept from the working tree and from the default branch; refusals through the hub;
// an agent without library-repo-copy reported as too old. Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';
import { REPO_KEPT_REASON, skillFilesHash } from '../../agent/src/armory/model.mjs';
import { REPO_REASONS } from '../src/armory/librepo.mjs';
import { REPO_PREVIEW_NOTE } from '../src/armory/armorysvc.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'librepo-test-token';
const URL = 'https://example.com/acme/app.git';
const PID = normalizeRemote(URL)!;

const work = mkdtempSync(join(tmpdir(), 'longhall-librepo-int-'));
const PERSONAL = join(work, 'personal-armory');
const ROOT = join(work, 'alpha'), HOME = join(ROOT, 'home'), STATE = join(ROOT, 'state'), SOCK = join(STATE, 'agent.sock');
const ORIGIN = join(work, 'origin.git'), SEED = join(work, 'seed'), APP = join(HOME, 'dev', 'app');
let proc: ChildProcess | null = null;
let db: Db, hub: Hub, srv: LonghallServer, base: string;
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const lsRemote = () => git(work, 'ls-remote', ORIGIN);

async function req(path: string, body?: any): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const { status, j } = await req(path, body);
  if (status >= 400) throw new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`);
  return j;
}
const REPO_BIND = { id: 'b_0c0c0c0c', item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'project', project: PID, mode: 'repo' }, machines: ['alpha'], tools: ['claude', 'codex'] };
async function writeBindings(bindings: any[]) { await J('/api/armory/armories/me/file', { path: 'bindings.json', content: JSON.stringify({ version: 1, bindings }, null, 2) + '\n' }); }
const row = async (fetch = false) => { const s = await J(`/api/armory/library/repo/status?project=${encodeURIComponent(PID)}&machine=alpha${fetch ? '&fetch=1' : ''}`); assert.equal(s.rows.length, 1); return s.rows[0]; };
const libHash = () => skillFilesHash([{ path: 'SKILL.md', content: readFileSync(join(PERSONAL, 'skills/release-notes/SKILL.md'), 'utf8'), encoding: 'utf8' }, { path: 'template.md', content: readFileSync(join(PERSONAL, 'skills/release-notes/template.md'), 'utf8'), encoding: 'utf8' }]);

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[url "${ORIGIN}"]\n\tinsteadOf = ${URL}\n`);
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  git(work, 'init', '-q', '--bare', ORIGIN);
  put(join(SEED, 'README.md'), 'app\n');
  git(SEED, 'init', '-q'); git(SEED, 'add', '-A'); git(SEED, 'commit', '-q', '-m', 'init'); git(SEED, 'remote', 'add', 'origin', URL); git(SEED, 'push', '-q', 'origin', 'main');
  mkdirSync(join(HOME, 'dev'), { recursive: true });
  mkdirSync(join(HOME, '.claude', 'skills'), { recursive: true });
  git(join(HOME, 'dev'), 'clone', '-q', URL, 'app');
  assert.equal(git(APP, 'config', 'remote.origin.url').trim(), URL);
  mkdirSync(STATE, { recursive: true });
  writeFileSync(join(ROOT, 'agent.json'), JSON.stringify({ name: 'alpha', directories: [APP], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(ROOT, 'no-tmux') }));
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha'] }),
    'skills/release-notes/SKILL.md': skillMd('release-notes'),
    'skills/release-notes/template.md': '# Release\n',
    'skills/release-notes/longhall.json': JSON.stringify({ tools: { only: ['claude', 'codex'] } }) + '\n',
    'nodes/alpha.json': JSON.stringify({ skills: [] }) + '\n',
  })) put(join(PERSONAL, p), c);
  git(PERSONAL, 'init', '-q'); git(PERSONAL, 'add', '-A'); git(PERSONAL, 'commit', '-q', '-m', 'init');
  const env = { ...process.env, HOME, LONGHALL_STATE_DIR: STATE, LONGHALL_CONFIG: join(ROOT, 'agent.json'), LONGHALL_SOCK: SOCK, LONGHALL_HOME: join(ROOT, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE', 'CODEX_HOME']) delete (env as any)[k];
  proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr!.on('data', () => {});
  await until(() => existsSync(SOCK));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: SOCK }],
    armories: [{ name: 'me', node: 'alpha', path: PERSONAL, autoCommit: true }] };
  db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: [{ id: PID, name: 'app', url: URL, addedAt: '2026-11-01T00:00:00.000Z', nodes: { alpha: { path: '~/dev/app' } } }], nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => hub.get('alpha').conn.status === 'online');
  for (const tool of ['claude', 'codex']) await J('/api/armory/nodes/alpha/enroll', { confirm: true, tool });
  await J('/api/armory/library/bindings/init', { confirm: true });
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  proc?.kill('SIGTERM');
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('a repo binding: listed, never linked or deployed; prepare a branch (dry run, then for real) with no push and the main checkout untouched; merged = in sync', async () => {
  await writeBindings([REPO_BIND, { ...REPO_BIND, id: 'b_0d0d0d0d', target: { type: 'project', project: PID, mode: 'link' } }]);
  const r0 = await row();
  assert.deepEqual([r0.binding, r0.mode, r0.node, r0.state, r0.reason], ['b_0c0c0c0c', 'repo', 'alpha', 'not in repo', REPO_REASONS.notInRepo('origin/main')]);
  assert.deepEqual([r0.repo.path, r0.repo.base, r0.repo.libraryHash, r0.repo.marker, r0.repo.branch], ['~/dev/app', 'origin/main', libHash(), null, null]);
  const lib = await J('/api/armory/library');
  assert.deepEqual(lib.projectPlaces.map((x: any) => [x.binding, x.mode, x.state]), [['b_0c0c0c0c', 'repo', 'not in repo'], ['b_0d0d0d0d', 'link', 'not delivered']]);
  assert.equal(lib.projectPlaces[1].reason, REPO_KEPT_REASON, 'the link binding of the same skill is held: kept in the repository');
  // the preview: information only, no link and no copy for that skill
  const pv = await J('/api/armory/nodes/alpha/preview');
  assert.deepEqual(pv.libraryRepo.map((x: any) => [x.name, x.state]), [['release-notes', 'not in repo']]);
  assert.ok(pv.notes.includes(REPO_PREVIEW_NOTE));
  assert.ok(pv.notes.includes(`project ${PID}: release-notes (mode repo): not in repo - ${REPO_REASONS.notInRepo('origin/main')}`));
  assert.deepEqual(pv.changes.filter((c: any) => c.kind === 'library-project').map((c: any) => [c.state, c.reason]), [['skipped', REPO_KEPT_REASON], ['skipped', REPO_KEPT_REASON]]);
  const dep = await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(dep.results[0].ok, true, dep.results[0].error);
  assert.equal(existsSync(join(APP, '.claude')), false, 'a deploy writes nothing into the checkout');

  // the main checkout with staged, unstaged and untracked changes
  put(join(APP, 'README.md'), 'staged\n'); git(APP, 'add', 'README.md');
  put(join(APP, 'README.md'), 'unstaged on top\n');
  put(join(APP, 'scratch.txt'), 'untracked\n');
  const snap = () => [git(APP, 'status', '--porcelain=v2', '--branch', '--untracked-files=all'), git(APP, 'ls-files', '-s'), git(APP, 'diff', '--cached'), git(APP, 'diff'), readFileSync(join(APP, 'README.md'), 'utf8')];
  const s0 = snap(), remote0 = lsRemote();
  const dry = await J('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha' });
  assert.deepEqual([dry.written, dry.dryRun, dry.refused, dry.base, dry.path], [false, true, null, 'origin/main', '~/dev/app']);
  assert.match(dry.branch, /^longhall\/library-\d{8}-[0-9a-f]{6}$/);
  assert.deepEqual(dry.skills.map((x: any) => [x.name, x.section, x.files, x.change, x.hash]), [['release-notes', 'me', 2, 'add', libHash()]]);
  assert.equal(existsSync(join(APP, '.longhall-worktrees')), false);
  const p = await J('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha', confirm: true });
  assert.deepEqual([p.written, p.pushed, p.refused], [true, false, null]);
  assert.equal(p.instruction, `Longhall prepared a branch with library skills for app (${PID}) on alpha.\nBranch: ${p.branch}\nWorktree: ${p.worktree}\nCommit: ${p.commit}\nBase: origin/main (${p.baseCommit.slice(0, 12)})\nSkills: release-notes (me)\nLonghall did not push. Review the commit, push the branch and merge it the usual way, then remove the worktree.`);
  assert.deepEqual(p.files, ['.claude/skills/.library.json', '.claude/skills/release-notes/SKILL.md', '.claude/skills/release-notes/template.md']);
  assert.equal(lsRemote(), remote0, 'nothing pushed');
  assert.deepEqual(snap(), s0, 'the main checkout is untouched');
  assert.equal(JSON.parse(git(APP, 'show', `${p.commit}:.claude/skills/.library.json`)).skills['release-notes'].hash, libHash());
  const r1 = await row();
  assert.deepEqual([r1.state, r1.reason, r1.repo.branch], ['branch ready', REPO_REASONS.ready(p.branch, p.worktree), { branch: p.branch, worktree: p.worktree, commit: p.commit, merged: false }]);
  // a second prepare with that branch name: refused by the agent, 409
  const again = await req('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha', branch: p.branch, confirm: true });
  assert.deepEqual([again.status, again.j.error.code, again.j.error.message], [409, 'REFUSED', `the branch already exists: the branch ${p.branch} already exists in ~/dev/app`]);
  // someone merges it (the test pushes; Longhall never does), the checkout catches up
  git(APP, 'reset', '-q', '--hard'); rmSync(join(APP, 'scratch.txt'));
  git(join(APP, '.longhall-worktrees', p.branch.split('/').pop()), 'push', '-q', 'origin', `${p.branch}:main`);
  // (a push from a worktree updates origin/main of this repository at once; fetch=1 asks the agent to fetch anyway)
  const r2 = await row(true);
  assert.deepEqual([r2.state, r2.reason, r2.repo.fetched], ['in sync', REPO_REASONS.inSync, true]);
  git(APP, 'pull', '-q', '--ff-only');
  assert.equal((await row()).state, 'in sync');
  const nothing = await J('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha' });
  assert.equal(nothing.refused, 'nothing would change: the default branch already has exactly these files and marker');
});

test('changed in repo (working tree, then default branch) and accept into the library; library newer after a library change', async () => {
  // edited in the working tree
  put(join(APP, '.claude', 'skills', 'release-notes', 'template.md'), '# Release (edited in the repo)\n');
  const r0 = await row();
  assert.deepEqual([r0.state, r0.reason], ['changed in repo', REPO_REASONS.changedWorktree]);
  const preview = await J('/api/armory/library/repo/accept', { project: PID, machine: 'alpha', name: 'release-notes', section: 'me' });
  assert.deepEqual([preview.written, preview.from, preview.same, preview.added, preview.removed, preview.changed], [false, 'worktree', false, [], [], ['template.md']]);
  assert.equal(readFileSync(join(PERSONAL, 'skills/release-notes/template.md'), 'utf8'), '# Release\n', 'a preview writes nothing');
  const acc = await J('/api/armory/library/repo/accept', { project: PID, machine: 'alpha', name: 'release-notes', section: 'me', confirm: true });
  assert.deepEqual([acc.written, acc.commit?.committed], [true, true]);
  assert.equal(readFileSync(join(PERSONAL, 'skills/release-notes/template.md'), 'utf8'), '# Release (edited in the repo)\n');
  assert.ok(existsSync(join(PERSONAL, 'skills/release-notes/longhall.json')), 'the armory-side metadata stays');
  assert.equal(acc.hash, libHash());
  const r1 = await row();
  assert.deepEqual([r1.state, r1.reason], ['library newer', REPO_REASONS.newerFiles], 'the library has the edit, origin/main not yet');
  git(APP, 'checkout', '-q', '--', '.');
  // edited in the default branch by someone else (marker not updated)
  git(SEED, 'pull', '-q', '--ff-only', 'origin', 'main');
  put(join(SEED, '.claude', 'skills', 'release-notes', 'SKILL.md'), skillMd('release-notes', 'their edit'));
  put(join(SEED, '.claude', 'skills', 'release-notes', 'extra.md'), 'extra\n');
  git(SEED, 'add', '-A'); git(SEED, 'commit', '-q', '-m', 'edit the skill'); git(SEED, 'push', '-q', 'origin', 'main');
  const r2 = await row(true);
  assert.deepEqual([r2.state, r2.reason], ['changed in repo', REPO_REASONS.changedDefault('origin/main')]);
  const pd = await J('/api/armory/library/repo/accept', { project: PID, machine: 'alpha', name: 'release-notes', section: 'me', from: 'default' });
  assert.deepEqual([pd.from, pd.base, pd.added, pd.removed, pd.changed], ['default', 'origin/main', ['extra.md'], [], ['SKILL.md', 'template.md']]);
  await J('/api/armory/library/repo/accept', { project: PID, machine: 'alpha', name: 'release-notes', section: 'me', from: 'default', confirm: true });
  assert.equal(readFileSync(join(PERSONAL, 'skills/release-notes/extra.md'), 'utf8'), 'extra\n');
  assert.equal(readFileSync(join(PERSONAL, 'skills/release-notes/template.md'), 'utf8'), '# Release\n');
  const r3 = await row();
  assert.deepEqual([r3.state, r3.reason], ['library newer', REPO_REASONS.newerMarker], 'files equal the library, the marker is behind');
  // a branch updates the marker; merged, the repository is in sync again
  const pm = await J('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha', confirm: true });
  assert.deepEqual(pm.skills.map((x: any) => x.change), ['marker']);
  assert.deepEqual(pm.files, ['.claude/skills/.library.json']);
  git(join(APP, '.longhall-worktrees', pm.branch.split('/').pop()), 'push', '-q', 'origin', `${pm.branch}:main`);
  assert.equal((await row(true)).state, 'in sync');
  // a library change: library newer, a branch carries it
  await J('/api/armory/armories/me/file', { path: 'skills/release-notes/template.md', content: '# Release v2\n' });
  const r4 = await row();
  assert.deepEqual([r4.state, r4.reason], ['library newer', REPO_REASONS.newerFiles]);
  const p = await J('/api/armory/library/repo/prepare', { project: PID, machine: 'alpha', skills: ['release-notes'], branch: 'longhall/library-v2', confirm: true });
  assert.equal(git(APP, 'show', `${p.commit}:.claude/skills/release-notes/template.md`), '# Release v2\n');
  assert.equal((await row()).state, 'branch ready');
});

test('refusals through the hub and an agent without library-repo-copy', async () => {
  const bad = async (body: any) => { const r = await req('/api/armory/library/repo/prepare', body); return [r.status, r.j?.error?.code]; };
  assert.deepEqual(await bad({ project: PID, machine: 'alpha', skills: ['ghost'] }), [404, 'NOT_BOUND']);
  assert.deepEqual(await bad({ project: 'example.com/acme/other', machine: 'alpha' }), [404, 'NOT_BOUND']);
  assert.deepEqual(await bad({ machine: 'alpha' }), [400, 'PARAMS']);
  const acc = await req('/api/armory/library/repo/accept', { project: PID, machine: 'alpha', name: 'release-notes', section: 'other' });
  assert.deepEqual([acc.status, acc.j.error.code], [404, 'NOT_BOUND']);
  const m = hub.get('alpha');
  const features = m.conn.info.features;
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'library-repo-copy') };
    const r = await row();
    assert.deepEqual([r.state, r.reason, r.repo], ['old agent', 'the agent on alpha is too old for library skills kept in repositories (it does not announce library-repo-copy)', null]);
    assert.deepEqual(await bad({ project: PID, machine: 'alpha' }), [501, 'UNSUPPORTED']);
  } finally { m.conn.info = { ...m.conn.info, features }; }
  assert.equal((await row()).state, 'branch ready');
});
