// Local projects (0.23.30) through the server API with two REAL agents (agent/dist/agent.mjs) on throwaway HOMEs and an
// old-style agent: the folder picker, a local project from an existing folder (it leaves the folders without git) and
// from a new folder (mkdir -p, git init), rename, the git remote added later (it becomes a project keyed by the remote,
// or a checkout of an existing one), remove; the guards: panel only (service tokens refused on the routes and on the
// raw agent methods), old agents refused, writes audited. Needs agent/dist built.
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
import { FakeAgent } from './fakeagent.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), 'lh-local-'));
const TOKEN = 'local-projects-test-token';

interface Node { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string, old: FakeAgent;
async function until(pred: () => boolean | Promise<boolean>, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(50); } throw new Error('condition not met in time'); }
async function J(path: string, body?: any, tok = TOKEN): Promise<any> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${r.status} ${j?.error?.code}: ${j?.error?.message}`);
  return j;
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const dirsOf = (n: Node) => JSON.parse(readFileSync(join(n.root, 'agent.json'), 'utf8')).directories;

function mkNode(name: string, dirs: string[]): Node {
  const root = join(work, name), home = join(root, 'home'), state = join(root, 'state');
  mkdirSync(join(home, 'dev'), { recursive: true }); mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name, directories: dirs, claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  return { name, root, home, state, sock: join(state, 'agent.sock'), proc: null };
}
function startAgent(n: Node) {
  const env = { ...process.env, HOME: n.home, LONGHALL_STATE_DIR: n.state, LONGHALL_CONFIG: join(n.root, 'agent.json'), LONGHALL_SOCK: n.sock, LONGHALL_HOME: join(n.root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE']) delete (env as any)[k];
  n.proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  n.proc.stderr!.on('data', () => {});
}

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n`);
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  // node-a: a checkout with a remote (a project) and a notes folder without git; node-b: nothing
  nodes.a = mkNode('node-a', ['~/dev/app', '~/notes']);
  nodes.b = mkNode('node-b', []);
  const app = join(nodes.a.home, 'dev', 'app'); mkdirSync(app); git(app, 'init', '-q'); git(app, 'remote', 'add', 'origin', 'git@github.com:Acme/App.git');
  mkdirSync(join(nodes.a.home, 'notes')); writeFileSync(join(nodes.a.home, 'notes', 'todo.md'), '- x\n');
  mkdirSync(join(nodes.a.home, 'dev', 'Design'));
  startAgent(nodes.a); startAgent(nodes.b);
  old = new FakeAgent('old-node');
  await old.start();
  for (const n of Object.values(nodes)) await until(() => existsSync(n.sock));
  const web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: join(repo, 'collector'), pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'node-a', type: 'local', socket: nodes.a.sock }, { name: 'node-b', type: 'local', socket: nodes.b.sock }, { name: 'old-node', type: 'local', socket: old.sock }] } as any;
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['node-a', 'node-b', 'old-node'].every(n => hub.get(n).conn.status === 'online'));
  await until(() => (hub.get('node-a').dirs || []).length === 2);
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
  await old?.stop(); old?.cleanup();
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('folder picker: the folders of a home folder; old agents and paths outside HOME refused', async () => {
  const o = await J('/api/projects');
  assert.deepEqual(o.machines.map((m: any) => [m.name, m.localProjects]), [['node-a', true], ['node-b', true], ['old-node', false]]);
  assert.deepEqual(o.locals, []);
  const top = await J('/api/projects/dirs?node=node-a');
  assert.equal(top.path, '~'); assert.equal(top.parent, null);
  assert.deepEqual(top.dirs.map((d: any) => d.name), ['dev', 'notes']);
  const dev = await J('/api/projects/dirs?node=node-a&path=' + encodeURIComponent('~/dev'));
  assert.deepEqual(dev.dirs.map((d: any) => [d.name, d.git]), [['app', true], ['Design', false]]);
  await assert.rejects(J('/api/projects/dirs?node=node-a&path=' + encodeURIComponent(work)), /inside/);
  await assert.rejects(J('/api/projects/dirs?node=old-node'), /UNSUPPORTED/);
  await assert.rejects(J('/api/projects/dirs?node=nope'), /404|NO_MACHINE|unknown/i);
});

test('local projects: an existing folder, a new folder with git init, rename, a remote later makes it a project, remove', async () => {
  // an existing folder without git (one of node-a's folders without git): it moves from the folders to the local projects
  const notes = await J('/api/projects/local/add', { node: 'node-a', path: '~/notes', name: 'Notes' });
  assert.match(notes.local.id, /^local:/);
  let o = await J('/api/projects');
  assert.deepEqual(o.locals.map((l: any) => [l.name, l.node, l.path, l.state, l.repo]), [['Notes', 'node-a', '~/notes', 'ok', null]]);
  assert.deepEqual(o.machines.find((m: any) => m.name === 'node-a').folders, [], 'no longer a folder without git');
  assert.deepEqual(dirsOf(nodes.a), ['~/dev/app', '~/notes'], 'still one of the machine\'s folders (sessions group by it)');
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: '~/notes' }), /EXISTS/);
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: '~/dev/app' }), /EXISTS.*checkout of the project/);
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: '~/dev/nope' }), /does not exist/);
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: 'relative' }), /BAD_PATH/);
  await assert.rejects(J('/api/projects/local/add', { node: 'old-node', path: '~/x', create: true }), /UNSUPPORTED/);

  // a new folder (parents created) with git init; its name defaults to the folder's
  const fresh = await J('/api/projects/local/add', { node: 'node-a', path: '~/dev/new/fresh', create: true, gitInit: true });
  assert.equal(fresh.local.name, 'fresh'); assert.equal(fresh.local.path, '~/dev/new/fresh');
  const freshDir = join(nodes.a.home, 'dev', 'new', 'fresh');
  assert.ok(existsSync(join(freshDir, '.git', 'HEAD')));
  await until(() => dirsOf(nodes.a).includes('~/dev/new/fresh'));
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: '~/dev', create: true }), /not empty/);
  await assert.rejects(J('/api/projects/local/add', { node: 'node-a', path: join(work, 'outside'), create: true }), /inside/);
  assert.ok(!existsSync(join(work, 'outside')));
  o = await J('/api/projects?refresh=1');
  const fl = o.locals.find((l: any) => l.id === fresh.local.id);
  assert.equal(fl.repo.remote, null, 'a repository without a remote');
  assert.ok(!o.noRemote.some((x: any) => x.path === '~/dev/new/fresh'), 'not listed again as a repository without a remote');

  // rename
  await J('/api/projects/local/update', { id: fresh.local.id, name: 'Fresh idea' });
  await assert.rejects(J('/api/projects/local/update', { id: fresh.local.id, name: ' ' }), /BAD_NAME/);
  await assert.rejects(J('/api/projects/local/update', { id: 'local:nope', name: 'x' }), /NO_PROJECT/);

  // add a remote: validated first, then git remote add on node-a; it becomes a project with this checkout
  await assert.rejects(J('/api/projects/local/remote', { id: fresh.local.id, url: '/srv/x.git' }), /BAD_URL/);
  await assert.rejects(J('/api/projects/local/remote', { id: fresh.local.id, url: 'https://h/a;rm -rf' }), /BAD_URL/);
  await assert.rejects(J('/api/projects/local/remote', { id: fresh.local.id }), /BAD_URL.*has none/);
  const made = await J('/api/projects/local/remote', { id: fresh.local.id, url: 'git@github.com:Acme/Fresh.git' });
  assert.equal(made.created, true);
  assert.deepEqual([made.project.id, made.project.name, made.project.nodes], ['github.com/Acme/Fresh', 'Fresh idea', { 'node-a': { path: '~/dev/new/fresh' } }]);
  assert.equal(git(freshDir, 'config', '--get', 'remote.origin.url'), 'git@github.com:Acme/Fresh.git');
  o = await J('/api/projects');
  assert.ok(!o.locals.some((l: any) => l.id === fresh.local.id), 'no longer local');
  const fp = o.projects.find((p: any) => p.id === 'github.com/Acme/Fresh');
  assert.equal(fp.cells['node-a'].state, 'ok'); assert.equal(fp.cells['node-a'].path, '~/dev/new/fresh');
  assert.equal(fp.cells['node-b'].state, 'missing', 'the other machine can clone it now');
  assert.ok(dirsOf(nodes.a).includes('~/dev/new/fresh'));

  // a folder on node-b that gets the same remote: a checkout of the existing project (git init done by the agent)
  const copy = await J('/api/projects/local/add', { node: 'node-b', path: '~/work/fresh-copy', create: true });
  assert.ok(!existsSync(join(nodes.b.home, 'work', 'fresh-copy', '.git')));
  const joined = await J('/api/projects/local/remote', { id: copy.local.id, url: 'https://github.com/Acme/Fresh' });
  assert.equal(joined.created, false);
  assert.equal(joined.project.name, 'Fresh idea');
  assert.ok(existsSync(join(nodes.b.home, 'work', 'fresh-copy', '.git')));
  o = await J('/api/projects');
  assert.equal(o.projects.find((p: any) => p.id === 'github.com/Acme/Fresh').cells['node-b'].path, '~/work/fresh-copy');
  await until(() => dirsOf(nodes.b).includes('~/work/fresh-copy'));

  // a repository whose remote was added by hand: the local project takes the remote it has
  const design = await J('/api/projects/local/add', { node: 'node-a', path: '~/dev/Design' });
  const dd = join(nodes.a.home, 'dev', 'Design'); git(dd, 'init', '-q'); git(dd, 'remote', 'add', 'origin', 'https://gitlab.com/acme/design.git');
  o = await J('/api/projects?refresh=1');
  assert.equal(o.locals.find((l: any) => l.id === design.local.id).repo.remote, 'gitlab.com/acme/design');
  assert.ok(!o.found.some((f: any) => f.id === 'gitlab.com/acme/design'), 'shown on the local project, not under Found');
  const own = await J('/api/projects/local/remote', { id: design.local.id });
  assert.deepEqual([own.project.id, own.project.url], ['gitlab.com/acme/design', 'https://gitlab.com/acme/design.git']);
  // another remote than the one it has is refused by the agent
  const notes2 = await J('/api/projects/local/add', { node: 'node-a', path: '~/dev/new', name: 'new' });
  mkdirSync(join(nodes.a.home, 'dev', 'new', 'x'), { recursive: true });
  git(join(nodes.a.home, 'dev', 'new'), 'init', '-q'); git(join(nodes.a.home, 'dev', 'new'), 'remote', 'add', 'origin', 'git@github.com:Acme/New.git');
  await assert.rejects(J('/api/projects/local/remote', { id: notes2.local.id, url: 'git@github.com:Acme/Other.git' }), /already/);

  // remove: Longhall forgets it, the folder stays
  await J('/api/projects/local/remove', { id: notes.local.id });
  await J('/api/projects/local/remove', { id: notes2.local.id });
  o = await J('/api/projects');
  assert.deepEqual(o.locals, []);
  assert.ok(existsSync(join(nodes.a.home, 'notes', 'todo.md')));
  await until(() => !dirsOf(nodes.a).includes('~/notes'));

  // the writes are in the audit log (by the panel), with the machine and the folder
  const audit = db.auditList(500).filter(a => a.method === 'projects.mkdir' || a.method === 'projects.addRemote');
  assert.deepEqual(audit.filter(a => a.ok).map(a => [a.method, a.machine]).sort(), [['projects.addRemote', 'node-a'], ['projects.addRemote', 'node-b'], ['projects.mkdir', 'node-a'], ['projects.mkdir', 'node-b']]);
  assert.ok(audit.some(a => !a.ok && a.method === 'projects.addRemote'), 'a refused remote is audited too');
});

test('guards: service tokens cannot reach the routes or the agent methods; the audit log never shows a password', async () => {
  const st = db.createServiceToken('dispatcher', ['read', 'sessions', 'orders', 'armory']);
  const deny = async (path: string, body?: any) => { await assert.rejects(J(path, body, st), /403/, path); };
  await deny('/api/projects/dirs?node=node-a');
  await deny('/api/projects/local/add', { node: 'node-a', path: '~/svc', create: true });
  await deny('/api/projects/local/update', { id: 'x', name: 'y' });
  await deny('/api/projects/local/remove', { id: 'x' });
  await deny('/api/projects/local/remote', { id: 'x', url: 'git@github.com:a/b.git' });
  await deny('/api/machines/node-a/rpc', { method: 'projects.mkdir', params: { path: '~/svc' } });
  assert.ok((await J('/api/projects', undefined, st)).ready, 'reading stays open');
  // inside the hub too: a service caller is refused before the agent is asked
  await assert.rejects(hub.call({ actor: 'service:dispatcher', service: true }, 'node-a', 'projects.mkdir', { path: '~/svc' }), /service token cannot/);
  await assert.rejects(hub.call({ actor: 'service:dispatcher', service: true }, 'node-a', 'projects.addRemote', { path: '~/notes', url: 'git@github.com:a/b.git' }), /service token cannot/);
  assert.ok(!existsSync(join(nodes.a.home, 'svc')));
  const { WRITE_METHODS, SERVICE_FORBIDDEN, READ_METHODS } = await import('../src/hub.mjs');
  for (const m of ['projects.mkdir', 'projects.addRemote']) { assert.ok(WRITE_METHODS.has(m) && SERVICE_FORBIDDEN.has(m), m); }
  assert.ok(READ_METHODS.has('projects.dirs'));
  // a password in a remote URL is masked in the audit log
  const l = await J('/api/projects/local/add', { node: 'node-b', path: '~/work/secret', create: true });
  await J('/api/projects/local/remote', { id: l.local.id, url: 'https://me:s3cret@example.com/team/secret.git' });
  const row = db.auditList(50).find(a => a.method === 'projects.addRemote' && a.machine === 'node-b' && JSON.stringify(a.params).includes('example.com'));
  assert.ok(row && !JSON.stringify(row).includes('s3cret') && JSON.stringify(row.params).includes('me:***@'), JSON.stringify(row?.params));
});
