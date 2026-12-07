// Projects registry (0.17.0) through the server API with two REAL agents (agent/dist/agent.mjs) on throwaway HOMEs and
// an old-style agent: the registry is seeded from the current folders (a folder with a remote = a project, the rest a
// folder without git), a missing project is cloned on the other machine (url.insteadOf -> a local bare repository),
// the machine's folders follow the registry (agent.json), not needed here / removed project. Needs agent/dist built.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { FakeAgent } from './fakeagent.mjs';
import { normalizeRemote } from '../src/projects.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const work = mkdtempSync(join(tmpdir(), 'lh-proj-'));
const TOKEN = 'projects-test-token';
const URL = 'https://github.com/Acme/App.git';
const ID = 'github.com/Acme/App';

interface Node { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
const nodes: Record<string, Node> = {};
let db: Db, hub: Hub, srv: LonghallServer, base: string, old: FakeAgent;
async function until(pred: () => boolean | Promise<boolean>, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(50); } throw new Error('condition not met in time'); }
async function J(path: string, body?: any): Promise<any> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j: any = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${r.status} ${j?.error?.code}: ${j?.error?.message}`);
  return j;
}
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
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
  // a remote with one commit, reachable through the "github" URL by url.insteadOf (global git config of the agents)
  const origin = join(work, 'origin.git');
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[url "${origin}"]\n\tinsteadOf = ${URL}\n\tinsteadOf = git@github.com:Acme/App.git\n`);
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  git(work, 'init', '-q', '--bare', origin);
  const seed = join(work, 'seed'); git(work, 'clone', '-q', origin, seed);
  writeFileSync(join(seed, 'README.md'), 'app\n'); git(seed, 'add', '.'); git(seed, 'commit', '-qm', 'one'); git(seed, 'push', '-q', 'origin', 'HEAD:main');
  // node-a: the app checked out + a notes folder without git; node-b: nothing yet
  nodes.a = mkNode('node-a', ['~/dev/app', '~/notes']);
  nodes.b = mkNode('node-b', []);
  git(join(nodes.a.home, 'dev'), 'clone', '-q', URL, 'app');
  git(join(nodes.a.home, 'dev', 'app'), 'remote', 'set-url', 'origin', 'git@github.com:Acme/App.git');
  mkdirSync(join(nodes.a.home, 'notes'));
  startAgent(nodes.a); startAgent(nodes.b);
  old = new FakeAgent('old-node');
  await old.start();
  for (const n of Object.values(nodes)) await until(() => existsSync(n.sock));
  const web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  // a personal library (armory) for project skills moved up (0.18.2), on the server's disk
  const lib = join(work, 'armory-me'); mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'armory.json'), JSON.stringify({ name: 'me', kind: 'personal' }));
  mkdirSync(join(lib, 'nodes'), { recursive: true });
  writeFileSync(join(lib, 'nodes', 'node-a.json'), JSON.stringify({ skills: ['other'] }));
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: join(repo, 'collector'), pollMs: 200, routineTickMs: 1e9, timezone: 'UTC', armories: [{ name: 'me', node: null, path: lib }],
    machines: [{ name: 'node-a', type: 'local', socket: nodes.a.sock }, { name: 'node-b', type: 'local', socket: nodes.b.sock }, { name: 'old-node', type: 'local', socket: old.sock }] } as any;
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => ['node-a', 'node-b', 'old-node'].every(n => hub.get(n).conn.status === 'online'));
  await until(() => (hub.get('node-a').dirs || []).length === 2).catch(e => { console.log('DIRS', JSON.stringify(hub.get('node-a').dirs), hub.get('node-a').conn.status, hub.get('node-b').conn.status, hub.get('old-node').conn.status); throw e; });
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
  await old?.stop(); old?.cleanup();
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('normalizeRemote on the hub matches the agent', () => {
  assert.equal(normalizeRemote('git@github.com:Acme/App.git'), ID);
  assert.equal(normalizeRemote(URL), ID);
  assert.equal(normalizeRemote('/srv/app.git'), null);
});

test('a fresh hub: the first write seeds the registry itself (no NOT_READY before GET /api/projects)', async () => {
  assert.equal(db.kvGet('projects.registry'), null, 'nothing has read the registry yet');
  // the project is seeded from node-a's folders by the write itself, so adding it again is EXISTS, not NOT_READY
  await assert.rejects(J('/api/projects/add', { url: URL }), /EXISTS/);
  assert.ok(db.kvGet('projects.registry'));
});

test('integration: seed from current folders, clone to the other machine, folders follow the registry, not needed, removed', async () => {
  let o = await J('/api/projects');
  assert.equal(o.ready, true);
  assert.deepEqual(o.projects.map((p: any) => [p.id, p.name]), [[ID, 'app']]);
  const cells = o.projects[0].cells;
  assert.equal(cells['node-a'].state, 'ok');
  assert.equal(cells['node-a'].path, '~/dev/app');
  assert.equal(cells['node-b'].state, 'missing');
  assert.equal(cells['old-node'].state, 'old-agent');
  const ma = o.machines.find((m: any) => m.name === 'node-a');
  assert.deepEqual(ma.folders, ['~/notes'], 'a folder without git stays a folder');
  assert.deepEqual(ma.roots, ['~/dev']);
  assert.deepEqual(dirsOf(nodes.a), ['~/dev/app', '~/notes'], 'seeding changes nothing on the machine');

  // the dispatcher-style token may read but not change (admin = panel / main token here, so check validation instead)
  await assert.rejects(J('/api/projects/add', { url: '/srv/local.git' }), /BAD_URL/);
  await assert.rejects(J('/api/projects/add', { url: URL }), /EXISTS/);
  await assert.rejects(J('/api/projects/clone', { id: ID, node: 'old-node' }), /UNSUPPORTED|older/);

  // clone on node-b: default path = first scanned folder + the checkout's name elsewhere
  const c = await J('/api/projects/clone', { id: ID, node: 'node-b' });
  assert.equal(c.path, '~/dev/app');
  await until(async () => (await J('/api/projects?refresh=1')).projects[0].cells['node-b'].state === 'ok').catch(async e => { console.log('CELL', JSON.stringify((await J('/api/projects?refresh=1')).projects[0].cells['node-b'])); throw e; });
  assert.ok(existsSync(join(nodes.b.home, 'dev', 'app', 'README.md')));
  await until(() => JSON.stringify(dirsOf(nodes.b)) === JSON.stringify(['~/dev/app']));

  // a second clone into an existing folder is refused by the agent
  await assert.rejects(J('/api/projects/clone', { id: ID, node: 'node-b', path: '~/dev/app' }), /exists/);

  // not needed on node-b: its folders drop the project (the checkout stays on disk)
  await J('/api/projects/node', { id: ID, node: 'node-b', excluded: true });
  o = await J('/api/projects');
  assert.equal(o.projects[0].cells['node-b'].state, 'excluded');
  assert.deepEqual(dirsOf(nodes.b), []);
  assert.ok(existsSync(join(nodes.b.home, 'dev', 'app')));
  await J('/api/projects/node', { id: ID, node: 'node-b', excluded: false });
  await until(() => JSON.stringify(dirsOf(nodes.b)) === JSON.stringify(['~/dev/app']));

  // a repository found but not registered is offered; adding it makes it a project on that machine
  const other = join(nodes.a.home, 'dev', 'tool'); mkdirSync(other); git(other, 'init', '-q'); git(other, 'remote', 'add', 'origin', 'https://gitlab.com/acme/tool.git');
  o = await J('/api/projects?refresh=1');
  assert.deepEqual(o.found.map((f: any) => [f.id, f.on.map((x: any) => x.node)]), [['gitlab.com/acme/tool', ['node-a']]]);
  await J('/api/projects/add', { url: 'https://gitlab.com/acme/tool.git' });
  o = await J('/api/projects');
  assert.equal(o.projects.find((p: any) => p.id === 'gitlab.com/acme/tool').cells['node-a'].state, 'ok');
  assert.deepEqual(dirsOf(nodes.a), ['~/dev/app', '~/dev/tool', '~/notes']);

  // removing a project from Longhall drops it from the folders, never from the disk
  await J('/api/projects/remove', { id: ID });
  assert.deepEqual(dirsOf(nodes.a), ['~/dev/tool', '~/notes']);
  assert.ok(existsSync(join(nodes.a.home, 'dev', 'app')));

  // folders without git and scanned folders are edited per machine
  await J('/api/projects/folders', { node: 'node-a', folders: [] });
  assert.deepEqual(dirsOf(nodes.a), ['~/dev/tool']);
  await assert.rejects(J('/api/projects/roots', { node: 'node-a', roots: ['relative'] }), /BAD_ROOTS/);
});

test('hub: every armory method is allowed as a read or a write (an agent method missing here fails with "unknown method")', async () => {
  const { ARMORY_METHODS, READ_METHODS, WRITE_METHODS } = await import('../src/hub.mjs');
  for (const m of ARMORY_METHODS) assert.ok(READ_METHODS.has(m) || WRITE_METHODS.has(m), m);
});

test('0.18.0 project skills: create on one machine and copy to the other, stale save refused, read, commit only the skill, remove', async () => {
  await J('/api/projects/add', { url: URL });
  await until(async () => { const p = (await J('/api/projects?refresh=1')).projects.find((x: any) => x.id === ID); return p?.cells['node-a'].state === 'ok' && p?.cells['node-b'].state === 'ok'; });
  let o = await J('/api/armory/project-skills?refresh=1');
  let p = o.projects.find((x: any) => x.id === ID);
  assert.deepEqual(p.skills, []);
  assert.equal(p.cells['old-node'].state, 'old-agent');
  const S = 'release-notes';
  const md = '---\nname: release-notes\ndescription: Writes the notes\n---\nv1\n';
  const w = await J('/api/armory/project-skills/save', { project: ID, node: 'node-a', skill: S, content: md, expectHash: '', to: ['node-b'] });
  assert.equal(w.created, true);
  assert.deepEqual(w.copies.results.map((x: any) => [x.node, x.ok]), [['node-b', true]]);
  assert.equal(readFileSync(join(nodes.b.home, 'dev', 'app', '.claude', 'skills', S, 'SKILL.md'), 'utf8'), md);
  o = await J('/api/armory/project-skills?refresh=1');
  p = o.projects.find((x: any) => x.id === ID);
  assert.deepEqual(p.skills, [S]);
  assert.equal(p.cells['node-a'].skills[S].hash, p.cells['node-b'].skills[S].hash);
  assert.equal(p.cells['node-a'].skills[S].git, 'untracked');
  assert.equal(p.cells['node-a'].skills[S].description, 'Writes the notes');
  await assert.rejects(J('/api/armory/project-skills/save', { project: ID, node: 'node-a', skill: S, content: 'x', expectHash: 'stale' }), /changed/);
  await assert.rejects(J('/api/armory/project-skills/save', { project: ID, node: 'old-node', skill: S, content: 'x' }), /NO_CHECKOUT|UNSUPPORTED|agent/);
  const r = await J(`/api/armory/project-skills/skill?project=${encodeURIComponent(ID)}&node=node-b&skill=${S}`);
  assert.deepEqual(r.files.map((f: any) => f.path), ['SKILL.md']);
  // edit on node-b with the read hash, copy back to node-a
  await J('/api/armory/project-skills/save', { project: ID, node: 'node-b', skill: S, content: md + 'v2\n', expectHash: r.hash });
  o = await J('/api/armory/project-skills?refresh=1');
  p = o.projects.find((x: any) => x.id === ID);
  assert.notEqual(p.cells['node-a'].skills[S].hash, p.cells['node-b'].skills[S].hash);
  const c = await J('/api/armory/project-skills/copy', { project: ID, skill: S, from: 'node-b', to: ['node-a'] });
  assert.equal(c.results[0].ok, true);
  assert.ok(c.results[0].backup, 'the previous version is backed up');
  assert.match(readFileSync(join(nodes.a.home, 'dev', 'app', '.claude', 'skills', S, 'SKILL.md'), 'utf8'), /v2/);
  const cm = await J('/api/armory/project-skills/commit', { project: ID, skill: S, node: 'node-a', message: 'Add release-notes skill' });
  assert.equal(cm.committed, true);
  assert.match(git(join(nodes.a.home, 'dev', 'app'), 'log', '-1', '--format=%s'), /Add release-notes skill/);
  // 0.23.4: without confirm a dry run that removes nothing
  const dry = await J('/api/armory/project-skills/remove', { project: ID, skill: S, node: 'node-b' });
  assert.equal(dry.dryRun, true);
  assert.ok(existsSync(join(nodes.b.home, 'dev', 'app', '.claude', 'skills', S)));
  await J('/api/armory/project-skills/remove', { project: ID, skill: S, node: 'node-b', confirm: true });
  assert.ok(!existsSync(join(nodes.b.home, 'dev', 'app', '.claude', 'skills', S)));
  const hist = db.armoryHistory(20, {});
  assert.ok(hist.some((h: any) => h.action === 'projectSkill.copy'));
});

test('0.18.2 project skills per tool: .agents/skills, link, copy to the other folder and to another project, move into a library', async () => {
  const TOOL = 'https://gitlab.com/acme/tool.git', TID = 'gitlab.com/acme/tool';
  await J('/api/projects/add', { url: URL }).catch(() => {});
  await J('/api/projects/add', { url: TOOL }).catch(() => {});
  await until(async () => { const ps = (await J('/api/projects?refresh=1')).projects; return ps.find((x: any) => x.id === ID)?.cells['node-a'].state === 'ok' && ps.find((x: any) => x.id === TID)?.cells['node-a'].state === 'ok'; });
  const app = join(nodes.a.home, 'dev', 'app');
  const S = 'triage';
  const md = '---\nname: triage\ndescription: Sorts issues\n---\nsteps\n';
  await J('/api/armory/project-skills/save', { project: ID, node: 'node-a', skill: S, content: md, expectHash: '' });
  // Antigravity reads .claude/skills too when .agents/skills.json lists it
  mkdirSync(join(app, '.agents'), { recursive: true });
  writeFileSync(join(app, '.agents', 'skills.json'), JSON.stringify({ entries: [{ path: '.claude/skills' }] }));
  let o = await J('/api/armory/project-skills?refresh=1');
  let p = o.projects.find((x: any) => x.id === ID);
  assert.equal(o.machines.find((m: any) => m.name === 'node-a').tools, true);
  assert.equal(o.machines.find((m: any) => m.name === 'old-node').tools, false);
  assert.deepEqual(p.cells['node-a'].agents, {});
  assert.deepEqual(p.cells['node-a'].agy.map((a: any) => [a.path, a.skills[S], a.error]), [['.claude/skills', p.cells['node-a'].skills[S].hash, null]]);
  // link for Codex and Antigravity: one copy for every tool
  const l = await J('/api/armory/project-skills/link', { project: ID, skill: S, nodes: ['node-a'] });
  assert.deepEqual(l.results.map((x: any) => [x.node, x.ok, x.linked]), [['node-a', true, true]]);
  o = await J('/api/armory/project-skills?refresh=1');
  p = o.projects.find((x: any) => x.id === ID);
  assert.equal(p.cells['node-a'].agents[S].link, 'claude');
  assert.equal(p.cells['node-a'].agents[S].hash, p.cells['node-a'].skills[S].hash);
  // a separate Codex version: a copy into .agents/skills replaces the link; edit it there
  const c = await J('/api/armory/project-skills/copy', { project: ID, skill: S, from: 'node-a', targets: [{ node: 'node-a', dir: 'agents' }] });
  assert.deepEqual(c.results.map((x: any) => [x.dir, x.ok, !!x.unlinked]), [['agents', true, true]]);
  const r = await J(`/api/armory/project-skills/skill?project=${encodeURIComponent(ID)}&node=node-a&skill=${S}&dir=agents`);
  await J('/api/armory/project-skills/save', { project: ID, node: 'node-a', dir: 'agents', skill: S, content: md + 'codex\n', expectHash: r.hash });
  assert.match(readFileSync(join(app, '.agents', 'skills', S, 'SKILL.md'), 'utf8'), /codex/);
  assert.doesNotMatch(readFileSync(join(app, '.claude', 'skills', S, 'SKILL.md'), 'utf8'), /codex/);
  await assert.rejects(J('/api/armory/project-skills/save', { project: ID, node: 'old-node', dir: 'agents', skill: S, content: 'x' }), /NO_CHECKOUT|UNSUPPORTED/);
  await assert.rejects(J('/api/armory/project-skills/copy', { project: ID, skill: S, from: 'node-a', targets: [{ node: 'node-a', dir: 'codex' }] }), /dir: claude/);
  // copy into another project, under a new name
  const x = await J('/api/armory/project-skills/copy', { project: ID, skill: S, from: 'node-a', targets: [{ node: 'node-a', project: TID, name: 'triage-tool' }] });
  assert.deepEqual(x.results.map((y: any) => [y.project, y.ok]), [[TID, true]]);
  assert.equal(readFileSync(join(nodes.a.home, 'dev', 'tool', '.claude', 'skills', 'triage-tool', 'SKILL.md'), 'utf8'), md);
  // move into the library "me": written and committed there, node-a's explicit list gets it, both project copies go
  const m = await J('/api/armory/project-skills/promote', { project: ID, node: 'node-a', skill: S, armory: 'me', remove: [{ node: 'node-a', dir: 'claude' }, { node: 'node-a', dir: 'agents' }] });
  assert.equal(m.ok, true);
  assert.deepEqual(m.removed.map((y: any) => [y.dir, y.ok]), [['claude', true], ['agents', true]]);
  assert.equal(readFileSync(join(work, 'armory-me', 'skills', S, 'SKILL.md'), 'utf8'), md);
  assert.deepEqual(JSON.parse(readFileSync(join(work, 'armory-me', 'nodes', 'node-a.json'), 'utf8')).skills, ['other', S]);
  assert.ok(!existsSync(join(app, '.claude', 'skills', S)) && !existsSync(join(app, '.agents', 'skills', S)));
  await assert.rejects(J('/api/armory/project-skills/promote', { project: TID, node: 'node-a', skill: 'triage-tool', armory: 'me', name: S }), /already has a skill/);
  const hist = db.armoryHistory(50, {});
  assert.ok(hist.some((h: any) => h.action === 'projectSkill.promote'));
  assert.ok(hist.some((h: any) => h.action === 'projectSkill.link'));
});
