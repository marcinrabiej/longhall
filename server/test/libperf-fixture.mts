// A realistic library setup for speed measurements (0.23.3, contract C1 section 3): two REAL agents
// (agent/dist/agent.mjs) on throwaway HOMEs, two armories held by the first machine (a personal one with 26 skills,
// three of them with twenty files, and two roles; a team one with 10 skills), nine registered projects as real git
// repositories cloned from local origins (some with worktrees, some with skills of their own, tracked and untracked,
// and hand-made copies of library skills), bindings.json with project bindings in modes link and repo. Every agent
// call can be timed per method and slowed down by a fixed latency to imitate a remote machine.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, ChildProcess, execFileSync } from 'node:child_process';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import type { ServerConfig } from '../src/config.mjs';
import { normalizeRemote, REGISTRY_KEY } from '../src/projects.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
export const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
export async function until(pred: () => boolean | Promise<boolean>, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
export const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
export const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
export const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const TOKEN = 'libperf-test-token';
export const PROJECTS = ['app', 'web', 'api', 'docs', 'cli', 'infra', 'mobile', 'site', 'tools'];
export const urlOf = (p: string) => `https://example.com/acme/${p}.git`;
export const pidOf = (p: string) => normalizeRemote(urlOf(p))!;

export interface PerfNode { name: string; root: string; home: string; state: string; sock: string; proc: ChildProcess | null }
export interface Perf {
  work: string; personal: string; team: string; nodes: Record<string, PerfNode>; hub: Hub; srv: LonghallServer; db: Db;
  J(path: string, body?: any): Promise<any>;
  req(path: string, body?: any): Promise<{ status: number; j: any }>;
  /** per agent method: calls and milliseconds since the last reset */
  calls: Map<string, { n: number; ms: number }>;
  resetCalls(): void;
  /** extra milliseconds added to every call to a machine (imitates a remote one) */
  latency: Record<string, number>;
  checkout(node: string, project: string): string;
  teardown(): Promise<void>;
}

function mkNode(work: string, name: string, dirs: string[]): PerfNode {
  const root = join(work, name), home = join(root, 'home'), state = join(root, 'state');
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  mkdirSync(join(home, '.codex', 'skills'), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name, directories: dirs.map(d => join(home, d)), claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  return { name, root, home, state, sock: join(state, 'agent.sock'), proc: null };
}
function startAgent(n: PerfNode) {
  const env = { ...process.env, HOME: n.home, LONGHALL_STATE_DIR: n.state, LONGHALL_CONFIG: join(n.root, 'agent.json'), LONGHALL_SOCK: n.sock, LONGHALL_HOME: join(n.root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE', 'CODEX_HOME']) delete (env as any)[k];
  n.proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  n.proc.stderr!.on('data', () => {});
}

/** Personal library skills: 26, three of them with twenty files. */
export const PERSONAL_SKILLS = Array.from({ length: 26 }, (_, i) => `skill-${String(i + 1).padStart(2, '0')}`);
export const BIG_SKILLS = ['skill-01', 'skill-02', 'skill-03'];
export const TEAM_SKILLS = Array.from({ length: 10 }, (_, i) => `team-${String(i + 1).padStart(2, '0')}`);

export async function setupPerf(prefix = 'longhall-libperf-'): Promise<Perf> {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const work = mkdtempSync(join(tmpdir(), prefix));
  const origins = join(work, 'origins');
  mkdirSync(origins, { recursive: true });
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[url "${origins}/"]\n\tinsteadOf = https://example.com/acme/\n`);
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  const onBeta = PROJECTS.slice(0, 5);
  const nodes: Record<string, PerfNode> = {
    alpha: mkNode(work, 'alpha', PROJECTS.map(p => `dev/${p}`)),
    beta: mkNode(work, 'beta', onBeta.map(p => `dev/${p}`)),
  };
  // nine projects: a bare origin each, seeded with a README and (some) skills of their own tracked in git
  for (const [i, p] of PROJECTS.entries()) {
    const seed = join(work, 'seed', p);
    put(join(seed, 'README.md'), `${p}\n`);
    if (i % 3 === 0) put(join(seed, '.claude', 'skills', `${p}-own`, 'SKILL.md'), skillMd(`${p}-own`));
    if (i === 1) put(join(seed, '.claude', 'skills', 'skill-05', 'SKILL.md'), skillMd('skill-05', 'tracked copy'));
    git(work, 'init', '-q', '--bare', join(origins, `${p}.git`));
    git(seed, 'init', '-q'); git(seed, 'add', '-A'); git(seed, 'commit', '-q', '-m', 'init'); git(seed, 'remote', 'add', 'origin', urlOf(p)); git(seed, 'push', '-q', 'origin', 'main');
    for (const n of i < 5 ? [nodes.alpha, nodes.beta] : [nodes.alpha]) {
      mkdirSync(join(n.home, 'dev'), { recursive: true });
      git(join(n.home, 'dev'), 'clone', '-q', urlOf(p), p);
    }
  }
  const co = (n: string, p: string) => join(nodes[n].home, 'dev', p);
  // worktrees on alpha, untracked copies of library skills (one the same, one changed), untracked own skills
  for (const p of ['app', 'web', 'api']) git(co('alpha', p), 'worktree', 'add', '-q', '-b', `feature-${p}`, join(nodes.alpha.home, 'dev', `${p}-feature`));
  put(join(co('alpha', 'app'), '.claude', 'skills', 'skill-04', 'SKILL.md'), skillMd('skill-04'));
  put(join(co('beta', 'api'), '.claude', 'skills', 'skill-06', 'SKILL.md'), skillMd('skill-06', 'changed by hand'));
  put(join(co('alpha', 'docs'), '.agents', 'skills', 'docs-helper', 'SKILL.md'), skillMd('docs-helper'));
  put(join(co('beta', 'cli'), '.claude', 'skills', 'cli-local', 'SKILL.md'), skillMd('cli-local'));
  // the armories, both held by alpha
  const personal = join(work, 'personal-armory'), team = join(work, 'team-armory');
  const pfiles: Record<string, string> = {
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] }),
    'rules/base.md': 'Be careful.\n',
    'roles/ops/ROLE.md': 'Run operations.\n',
    'roles/ops/longhall.json': JSON.stringify({ title: 'Ops', skills: ['me/skill-01', 'me/skill-07'] }, null, 2) + '\n',
    'roles/release/ROLE.md': 'Release the app.\n',
    'roles/release/longhall.json': JSON.stringify({ title: 'Release' }, null, 2) + '\n',
    'nodes/alpha.json': JSON.stringify({ skills: '*', roles: ['ops', 'release'] }, null, 2) + '\n',
    'nodes/beta.json': JSON.stringify({ skills: PERSONAL_SKILLS.slice(0, 12), roles: ['ops'] }, null, 2) + '\n',
  };
  for (const s of PERSONAL_SKILLS) {
    pfiles[`skills/${s}/SKILL.md`] = skillMd(s, `${s} body\n${'Some guidance text. '.repeat(40)}`);
    if (BIG_SKILLS.includes(s)) for (let k = 1; k < 20; k++) pfiles[`skills/${s}/ref/part-${k}.md`] = `# Part ${k}\n${'Reference material. '.repeat(200)}\n`;
  }
  for (const [p, c] of Object.entries(pfiles)) put(join(personal, p), c);
  git(personal, 'init', '-q'); git(personal, 'add', '-A'); git(personal, 'commit', '-q', '-m', 'init');
  const tfiles: Record<string, string> = {
    'armory.json': JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] }),
    'rules/common.md': 'Acme: run the linter.\n',
    'nodes/alpha.json': JSON.stringify({ directories: ['~/dev/app/**'] }),
    'nodes/beta.json': JSON.stringify({ directories: ['~/dev/app/**'] }),
  };
  for (const s of TEAM_SKILLS) tfiles[`skills/${s}/SKILL.md`] = skillMd(s, `${s} body`);
  for (const [p, c] of Object.entries(tfiles)) put(join(team, p), c);
  git(team, 'init', '-q'); git(team, 'add', '-A'); git(team, 'commit', '-q', '-m', 'init');
  startAgent(nodes.alpha); startAgent(nodes.beta);
  await until(() => existsSync(nodes.alpha.sock) && existsSync(nodes.beta.sock));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: nodes.alpha.sock }, { name: 'beta', type: 'local', socket: nodes.beta.sock }],
    armories: [{ name: 'me', node: 'alpha', path: personal, autoCommit: true }, { name: 'acme', node: 'alpha', path: team, autoCommit: false }] };
  const db = new Db(':memory:');
  db.kvSet(REGISTRY_KEY, { v: 1, projects: PROJECTS.map(p => ({ id: pidOf(p), name: p, url: urlOf(p), addedAt: '2026-11-01T00:00:00.000Z', nodes: Object.fromEntries((onBeta.includes(p) ? ['alpha', 'beta'] : ['alpha']).map(n => [n, { path: `~/dev/${p}` }])) })), nodes: {}, seededAt: '2026-11-01T00:00:00.000Z' });
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  const base = `http://127.0.0.1:${cfg.port}`;
  // time every agent call per method (and add a latency per machine when asked)
  const calls = new Map<string, { n: number; ms: number }>();
  const latency: Record<string, number> = {};
  const orig = hub.call.bind(hub);
  (hub as any).call = async (ctx: any, machine: string, method: string, params?: any) => {
    const t0 = performance.now();
    try { if (latency[machine]) await sleep(latency[machine]); return await orig(ctx, machine, method, params); }
    finally { const c = calls.get(method) || { n: 0, ms: 0 }; c.n++; c.ms += performance.now() - t0; calls.set(method, c); }
  };
  hub.start();
  await until(() => ['alpha', 'beta'].every(n => hub.get(n).conn.status === 'online'));
  const req = async (path: string, body?: any) => {
    const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: r.status, j: await r.json().catch(() => null) };
  };
  const J = async (path: string, body?: any) => {
    const { status, j } = await req(path, body);
    if (status >= 400) { const e: any = new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`); e.status = status; e.code = j?.error?.code; e.data = j?.error?.data; throw e; }
    return j;
  };
  for (const n of ['alpha', 'beta']) for (const tool of ['claude', 'codex', 'antigravity']) await J(`/api/armory/nodes/${n}/enroll`, { confirm: true, tool });
  await J('/api/armory/library/bindings/init', { confirm: true });
  // project bindings: three in mode link, two in mode repo
  const lib = await J('/api/armory/library');
  const sk = (name: string) => ({ section: 'me', kind: 'skill', name });
  const ops = [
    { op: 'set', item: sk('skill-08'), target: { type: 'project', project: pidOf('app'), mode: 'link' }, machine: 'alpha', on: true },
    { op: 'set', item: sk('skill-08'), target: { type: 'project', project: pidOf('app'), mode: 'link' }, machine: 'beta', on: true },
    { op: 'set', item: sk('skill-09'), target: { type: 'project', project: pidOf('web'), mode: 'link' }, machine: 'alpha', on: true },
    { op: 'set', item: sk('skill-10'), target: { type: 'project', project: pidOf('docs'), mode: 'link' }, machine: 'alpha', on: true },
    { op: 'set', item: sk('skill-11'), target: { type: 'project', project: pidOf('cli'), mode: 'repo' }, machine: 'alpha', on: true },
    { op: 'set', item: sk('skill-12'), target: { type: 'project', project: pidOf('infra'), mode: 'repo' }, machine: 'alpha', on: true },
  ];
  await J('/api/armory/library/bindings', { expectHash: lib.bindingsFile.hash, ops });
  return {
    work, personal, team, nodes, hub, srv, db, J, req, calls, latency,
    resetCalls: () => calls.clear(),
    checkout: (n, p) => co(n, p),
    teardown: async () => {
      hub.stop(); srv.close(); db.close();
      for (const n of Object.values(nodes)) n.proc?.kill('SIGTERM');
      await sleep(100);
      rmSync(work, { recursive: true, force: true });
    },
  };
}
