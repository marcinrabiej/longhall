// Library skills in project checkouts (0.24.0, slice B3) through the server API with two REAL agents
// (agent/dist/agent.mjs) on throwaway HOMEs and git repositories: bind a library skill to a registered project, see the
// places in the library view, preview, deploy, check the link and the copy on disk with a clean `git status`, an
// agent without library-projects (too old: nothing sent, preview note), loaded once through an "all" binding, unknown
// project and repo mode as notes, unbind and deploy again (removed, exclude block gone). Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, lstatSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';
import { LOADED_ONCE_NOTE, PROJECT_TARGET_NOTE } from '../../agent/src/armory/model.mjs';
import { heldForeignNote } from '../../agent/src/armory/libproj.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'libproj-test-token';
const URL = 'https://example.com/acme/app.git';
const PID = normalizeRemote(URL)!;

interface Node { name: string; root: string; home: string; state: string; sock: string; app: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string;
const work = mkdtempSync(join(tmpdir(), 'longhall-libproj-int-'));
const PERSONAL = join(work, 'personal-armory');
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const statusOf = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all').trim();

function mkNode(name: string): Node {
  const root = join(work, name), home = join(root, 'home'), state = join(root, 'state');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(home, '.codex', 'skills'), { recursive: true });
  const app = join(home, 'dev', 'app');
  put(join(app, 'README.md'), 'app\n');
  git(app, 'init', '-q'); git(app, 'remote', 'add', 'origin', URL); git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name, directories: [app], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  return { name, root, home, state, sock: join(state, 'agent.sock'), app, proc: null };
}
function startAgent(n: Node) {
  const env = { ...process.env, HOME: n.home, LONGHALL_STATE_DIR: n.state, LONGHALL_CONFIG: join(n.root, 'agent.json'), LONGHALL_SOCK: n.sock, LONGHALL_HOME: join(n.root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE', 'CODEX_HOME']) delete (env as any)[k];
  n.proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  n.proc.stderr!.on('data', () => {});
}
async function req(path: string, body?: any, token = TOKEN): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const { status, j } = await req(path, body);
  if (status >= 400) { const e: any = new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`); e.status = status; e.code = j?.error?.code; throw e; }
  return j;
}
const projectItems = (p: any) => Object.fromEntries(p.changes.filter((c: any) => c.kind === 'library-project').map((c: any) => [c.item, c.state]));
const K = (rel: string) => `project:${PID}|${rel}|main`;
const BIND = { id: 'b_0b0b0b0b', item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'project', project: PID, mode: 'link' }, machines: ['alpha', 'beta'], tools: ['claude', 'codex', 'antigravity'] };
async function writeBindings(bindings: any[]) {
  await J('/api/armory/armories/me/file', { path: 'bindings.json', content: JSON.stringify({ version: 1, bindings }, null, 2) + '\n' });
}
// 0.23.3: the library view keeps a node's preview for a while; a change made in a checkout by hand shows at once with
// ?fresh=1 (the panel's Refresh)
const places = async (fresh = false) => (await J(`/api/armory/library${fresh ? '?fresh=1' : ''}`)).projectPlaces;

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  nodes.alpha = mkNode('alpha');
  nodes.beta = mkNode('beta');
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] }),
    'skills/release-notes/SKILL.md': skillMd('release-notes'),
    'skills/release-notes/template.md': '# Release\n',
    'skills/notes/SKILL.md': skillMd('notes'),
    'nodes/alpha.json': JSON.stringify({ skills: [] }) + '\n',
    'nodes/beta.json': JSON.stringify({ skills: [] }) + '\n',
  })) put(join(PERSONAL, p), c);
  git(PERSONAL, 'init', '-q'); git(PERSONAL, 'add', '-A'); git(PERSONAL, 'commit', '-q', '-m', 'init');
  startAgent(nodes.alpha); startAgent(nodes.beta);
  await until(() => existsSync(nodes.alpha.sock) && existsSync(nodes.beta.sock));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: nodes.alpha.sock }, { name: 'beta', type: 'local', socket: nodes.beta.sock }],
    armories: [{ name: 'me', node: 'alpha', path: PERSONAL, autoCommit: false }] };
  db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: [{ id: PID, name: 'app', url: URL, addedAt: '2026-11-01T00:00:00.000Z', nodes: { alpha: { path: '~/dev/app' }, beta: { path: '~/dev/app' } } }, { id: 'example.com/acme/web', name: 'web', url: 'https://example.com/acme/web.git', addedAt: '2026-11-01T00:00:00.000Z', nodes: {} }], nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['alpha', 'beta'].every(n => hub.get(n).conn.status === 'online'));
  for (const n of ['alpha', 'beta']) for (const tool of ['claude', 'codex', 'antigravity']) await J(`/api/armory/nodes/${n}/enroll`, { confirm: true, tool });
  await J('/api/armory/library/bindings/init', { confirm: true });
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('bind a library skill to a project: library places, preview, deploy, files on disk and a clean git status', async () => {
  assert.equal((await J('/api/armory/library')).source, 'bindings');
  // before: every deploy sends an empty list (nothing owned, nothing to do)
  assert.deepEqual(projectItems(await J('/api/armory/nodes/alpha/preview')), {});
  await writeBindings([BIND]);
  const pl0 = await places();
  assert.deepEqual(pl0.map((x: any) => [x.binding, x.node, x.state]), [['b_0b0b0b0b', 'alpha', 'pending'], ['b_0b0b0b0b', 'beta', 'pending']]);
  assert.deepEqual(pl0[0].places.map((p: any) => [p.key, p.state]).sort(), [[K('.agents/skills/release-notes'), 'create'], [K('.claude/skills/release-notes'), 'create']]);
  assert.equal(pl0[0].projectName, 'app');
  const pv = await J('/api/armory/nodes/alpha/preview');
  assert.deepEqual(projectItems(pv), { [K('.claude/skills/release-notes')]: 'create', [K('.agents/skills/release-notes')]: 'create' });
  const c = pv.changes.find((x: any) => x.item === K('.claude/skills/release-notes'));
  assert.deepEqual([c.kind, c.tool, c.action, c.reason, c.place], ['library-project', 'claude', 'create', 'written by Longhall', { project: PID, dir: '.claude/skills', name: 'release-notes', worktree: 'main', section: 'me', kind: 'link' }]);
  assert.equal(existsSync(join(nodes.alpha.app, '.claude')), false, 'the preview writes nothing');
  const pending = await J('/api/armory/pending?refresh=1');
  assert.ok(pending.nodes.find((n: any) => n.node === 'alpha').items.some((i: any) => i.item === K('.claude/skills/release-notes')), 'counted as waiting for deploy');
  const d = await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(d.results[0].ok, true, d.results[0].error);
  const link = join(nodes.alpha.app, '.claude', 'skills', 'release-notes');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(readlinkSync(link), join(nodes.alpha.state, 'armory', 'library', 'me', 'release-notes'));
  assert.equal(readFileSync(join(link, 'template.md'), 'utf8'), '# Release\n');
  assert.equal(readFileSync(join(nodes.alpha.app, '.agents', 'skills', 'release-notes', 'SKILL.md'), 'utf8'), skillMd('release-notes'));
  assert.equal(statusOf(nodes.alpha.app), '');
  assert.match(readFileSync(join(nodes.alpha.app, '.git', 'info', 'exclude'), 'utf8'), /# longhall library begin\n\/\.agents\/skills\/release-notes\n\/\.claude\/skills\/release-notes\n# longhall library end\n/);
  assert.ok(existsSync(join(nodes.alpha.state, 'armory', 'projects-library.json')));
  assert.equal(existsSync(join(nodes.beta.app, '.claude')), false, 'beta is not deployed yet');
  const pl1 = await places();
  assert.deepEqual(pl1.map((x: any) => [x.node, x.state]), [['alpha', 'linked'], ['beta', 'pending']]);
  // drift on the machine shows in the drift list; accept says what to do instead
  writeFileSync(join(nodes.alpha.app, '.agents', 'skills', 'release-notes', 'SKILL.md'), 'edited\n');
  const dr = await J('/api/armory/drift');
  assert.ok(dr.nodes.find((n: any) => n.node === 'alpha').drift.some((x: any) => x.item === K('.agents/skills/release-notes') && x.kind === 'library-project'));
  assert.equal((await places(true)).find((x: any) => x.node === 'alpha').state, 'drift');
  const acc = await J(`/api/armory/nodes/alpha/drift/accept`, { item: K('.agents/skills/release-notes') });
  assert.equal(acc.manual, true);
  assert.match(acc.reason, /not accepted from there automatically/);
  const ow = await J('/api/armory/deploy', { nodes: ['alpha'], only: [K('.agents/skills/release-notes')], overwriteDrift: true, confirm: true });
  assert.equal(ow.results[0].ok, true);
  assert.equal(readFileSync(join(nodes.alpha.app, '.agents', 'skills', 'release-notes', 'SKILL.md'), 'utf8'), skillMd('release-notes'));
  assert.ok(ow.results[0].backupDir, 'the edited copy was backed up');
});

test('an agent without library-projects: reported too old, nothing is sent, the library says old agent', async () => {
  const m = hub.get('beta');
  const features = m.conn.info.features;
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'library-projects') };
    const { desired } = await J('/api/armory/nodes/beta/desired');
    assert.equal('libraryProjects' in desired, false, 'the field is not sent');
    const pv = await J('/api/armory/nodes/beta/preview');
    assert.deepEqual(projectItems(pv), {});
    assert.ok(pv.notes.includes('beta: the agent is too old for library skills in projects (it does not announce library-projects) - project skills are skipped until it is upgraded'), pv.notes.join('\n'));
    assert.equal((await places()).find((x: any) => x.node === 'beta').state, 'old agent');
  } finally { m.conn.info = { ...m.conn.info, features }; }
  const { desired } = await J('/api/armory/nodes/beta/desired');
  assert.deepEqual(desired.libraryProjects.map((e: any) => [e.project, e.path, e.skills.map((s: any) => s.name)]), [[PID, '~/dev/app', ['release-notes']]]);
});

test('loaded once, unknown project and repo mode in the library view and the preview', async () => {
  await writeBindings([
    BIND,
    { id: 'b_0c0c0c0c', item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'all' }, machines: ['beta'], tools: ['claude', 'codex', 'antigravity'] },
    { id: 'b_0d0d0d0d', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'project', project: 'example.com/acme/ghost', mode: 'link' }, machines: ['alpha'], tools: ['claude'] },
    { id: 'b_0e0e0e0e', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'project', project: PID, mode: 'repo' }, machines: ['alpha'], tools: ['claude'] },
    { id: 'b_0f0f0f0f', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'project', project: 'example.com/acme/web', mode: 'link' }, machines: ['alpha'], tools: ['claude'] },
    { id: 'b_0a1a1a1a', item: { section: 'me', kind: 'skill', name: 'notes' }, target: { type: 'project', project: PID, mode: 'link' }, machines: ['beta'], tools: ['claude'] },
  ]);
  // beta has its own untracked notes skill in the project: a conflict, never overwritten
  put(join(nodes.beta.app, '.claude', 'skills', 'notes', 'SKILL.md'), 'my own notes\n');
  // M1: a hand-made folder at the place held back as loaded once: the row and the preview item say so
  put(join(nodes.beta.app, '.claude', 'skills', 'release-notes', 'SKILL.md'), 'hand-made release notes\n');
  const lib = await J('/api/armory/library');
  const row = (id: string, node: string) => lib.projectPlaces.find((x: any) => x.binding === id && x.node === node);
  assert.equal(row('b_0b0b0b0b', 'alpha').state, 'linked');
  assert.deepEqual([row('b_0b0b0b0b', 'beta').state, row('b_0b0b0b0b', 'beta').reason], ['loaded once', LOADED_ONCE_NOTE]);
  assert.equal(row('b_0b0b0b0b', 'beta').note, heldForeignNote('folder'));
  assert.equal(row('b_0b0b0b0b', 'alpha').note, undefined);
  assert.equal(row('b_0d0d0d0d', 'alpha').state, 'unknown project');
  assert.match(`${row('b_0f0f0f0f', 'alpha').state}: ${row('b_0f0f0f0f', 'alpha').reason}`, /^no checkout: no checkout of example\.com\/acme\/web on alpha \(missing\)$/);
  assert.deepEqual([row('b_0a1a1a1a', 'beta').state, row('b_0a1a1a1a', 'beta').reason], ['conflict', 'exists and is not managed by Longhall']);
  // 0.24.1: mode repo is read from the repository (this checkout has no origin/<default> fetched: an error row)
  assert.deepEqual([row('b_0e0e0e0e', 'alpha').state, row('b_0e0e0e0e', 'alpha').reason], ['error', '~/dev/app has no origin/<default> branch known locally (fetch the repository or set origin/HEAD)']);
  assert.ok(lib.bindingsFile.notes.some((n: string) => n.includes('b_0d0d0d0d') && n.includes('unknown project')));
  assert.ok(lib.bindingsFile.notes.some((n: string) => n.includes('b_0e0e0e0e') && n.includes(PROJECT_TARGET_NOTE)));
  assert.equal(lib.bindingsFile.valid, true, 'an unregistered project keeps the file valid');
  const pv = await J('/api/armory/nodes/beta/preview');
  assert.deepEqual(projectItems(pv), { [K('.claude/skills/release-notes')]: 'skipped', [K('.agents/skills/release-notes')]: 'skipped', [K('.claude/skills/notes')]: 'conflict' });
  assert.deepEqual(pv.changes.find((c: any) => c.item === K('.claude/skills/release-notes')).notes, [LOADED_ONCE_NOTE, heldForeignNote('folder')]);
  assert.deepEqual(pv.changes.find((c: any) => c.item === K('.agents/skills/release-notes')).notes, [LOADED_ONCE_NOTE]);
  rmSync(join(nodes.beta.app, '.claude', 'skills', 'release-notes'), { recursive: true, force: true });
  await J('/api/armory/deploy', { nodes: ['beta'], only: [`project:${PID}|*`], confirm: true });
  assert.equal(readFileSync(join(nodes.beta.app, '.claude', 'skills', 'notes', 'SKILL.md'), 'utf8'), 'my own notes\n', 'the foreign skill is untouched');
  assert.equal(existsSync(join(nodes.beta.app, '.claude', 'skills', 'release-notes')), false, 'loaded once: no project copy');
  assert.ok(pv.notes.some((n: string) => n.includes(LOADED_ONCE_NOTE)));
  assert.ok(pv.changes.some((c: any) => c.item === 'skill:release-notes' && c.action === 'create'), 'the global skill instead');
  const pa = await J('/api/armory/nodes/alpha/preview');
  assert.ok(pa.notes.some((n: string) => n.includes('unknown project example.com/acme/ghost')));
  assert.equal(statusOf(nodes.beta.app), '?? .claude/skills/notes/SKILL.md', 'only the user\'s own file');
});

test('unbind and deploy: the entries Longhall wrote are removed, the exclude block goes, git status stays clean', async () => {
  await writeBindings([{ id: 'b_0c0c0c0c', item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'all' }, machines: ['beta'], tools: ['claude'] }]);
  const pv = await J('/api/armory/nodes/alpha/preview');
  assert.deepEqual(projectItems(pv), { [K('.claude/skills/release-notes')]: 'remove', [K('.agents/skills/release-notes')]: 'remove' });
  const d = await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(d.results[0].ok, true, d.results[0].error);
  assert.equal(existsSync(join(nodes.alpha.app, '.claude', 'skills', 'release-notes')), false);
  assert.equal(existsSync(join(nodes.alpha.app, '.agents', 'skills', 'release-notes')), false);
  assert.doesNotMatch(readFileSync(join(nodes.alpha.app, '.git', 'info', 'exclude'), 'utf8'), /longhall library/);
  assert.equal(statusOf(nodes.alpha.app), '');
  assert.deepEqual(JSON.parse(readFileSync(join(nodes.alpha.state, 'armory', 'projects-library.json'), 'utf8')), {});
  assert.equal(existsSync(join(nodes.alpha.state, 'armory', 'library', 'me', 'release-notes')), false, 'Longhall\'s copy goes too');
  assert.deepEqual(projectItems(await J('/api/armory/nodes/alpha/preview')), {});
  assert.deepEqual((await J('/api/armory/library')).projectPlaces, []);
});
