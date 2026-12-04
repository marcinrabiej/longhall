// Role skill references (0.23.0) through the server API with one REAL agent (agent/dist/agent.mjs) on a throwaway
// HOME: a library skill a role references (in any armory, "private" resolved) cannot be removed (409 IN_ROLES), by a
// direct removal or by accepting a proposal (seen with the rest of the proposal applied); a delivered role whose
// reference no longer resolves is a preview error and stays on the machine, and goes only once it is unbound.
// Needs `npm run build` in agent/.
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
import { KEEP_DIR_NOTE } from '../../agent/src/armory/node.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..', '..');
const AGENT = join(repo, 'agent', 'dist', 'agent.mjs');
const collectorDir = join(repo, 'collector');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function until(pred: () => boolean | Promise<boolean>, ms = 10000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await pred()) return; await sleep(30); } throw new Error('condition not met in time'); }
const TOKEN = 'roleref-test-token';
const work = mkdtempSync(join(tmpdir(), 'longhall-roleref-int-'));
const PERSONAL = join(work, 'personal-armory'), TEAM = join(work, 'acme-armory');
const root = join(work, 'alpha'), home = join(root, 'home'), state = join(root, 'state'), sock = join(state, 'agent.sock');
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${name}\n`;
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
let db: Db, hub: Hub, srv: LonghallServer, base: string, proc: ChildProcess | null = null;

async function req(path: string, body?: any): Promise<{ status: number; j: any }> {
  const r = await fetch(base + path, { method: body !== undefined ? 'POST' : 'GET', headers: { authorization: `Bearer ${TOKEN}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
}
async function J(path: string, body?: any): Promise<any> {
  const { status, j } = await req(path, body);
  if (status >= 400) throw new Error(`${status} ${j?.error?.code}: ${j?.error?.message}`);
  return j;
}
async function E(path: string, body?: any): Promise<{ status: number; code: string; message: string }> {
  const { status, j } = await req(path, body);
  assert.ok(status >= 400, `${path} should fail: ${JSON.stringify(j).slice(0, 300)}`);
  return { status, code: j?.error?.code, message: j?.error?.message };
}

before(async () => {
  assert.ok(existsSync(AGENT), `build the agent first (${AGENT})`);
  const gitcfg = join(work, 'gitconfig');
  writeFileSync(gitcfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = gitcfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'agent.json'), JSON.stringify({ name: 'alpha', directories: [], claudePath: '/usr/bin/true', limits: { agyPath: '/usr/bin/true' }, tmuxPath: join(root, 'no-tmux') }));
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha'] }),
    'skills/code-review/SKILL.md': skillMd('code-review'),
    'skills/spare/SKILL.md': skillMd('spare'),
    'roles/ops/ROLE.md': 'Run operations.\n',
    'roles/ops/longhall.json': JSON.stringify({ title: 'Ops', skills: ['private/code-review', 'acme/checklist'] }, null, 2) + '\n',
    'nodes/alpha.json': JSON.stringify({ skills: [], roles: ['ops'] }, null, 2) + '\n',
  })) put(join(PERSONAL, p), c);
  for (const [p, c] of Object.entries({
    'armory.json': JSON.stringify({ layout: 1, name: 'acme', kind: 'team' }),
    'skills/checklist/SKILL.md': skillMd('checklist'),
    'roles/lead/ROLE.md': 'Lead the team.\n',
    'roles/lead/longhall.json': JSON.stringify({ title: 'Lead', skills: ['me/code-review'] }, null, 2) + '\n',
  })) put(join(TEAM, p), c);
  for (const d of [PERSONAL, TEAM]) { git(d, 'init', '-q'); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'init'); }
  const env = { ...process.env, HOME: home, LONGHALL_STATE_DIR: state, LONGHALL_CONFIG: join(root, 'agent.json'), LONGHALL_SOCK: sock, LONGHALL_HOME: join(root, 'share') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'LONGHALL_PREFIX', 'LONGHALL_CONFIG_DIR', 'LONGHALL_SECRETS_FILE', 'CODEX_HOME']) delete (env as any)[k];
  proc = spawn(process.execPath, [AGENT, 'serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr!.on('data', () => {});
  await until(() => existsSync(sock));
  const web = mkdtempSync(join(work, 'web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg: ServerConfig = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200, routineTickMs: 1e9, timezone: 'UTC',
    machines: [{ name: 'alpha', type: 'local', socket: sock }],
    armories: [{ name: 'me', node: 'alpha', path: PERSONAL, autoCommit: true }, { name: 'acme', node: 'alpha', path: TEAM, autoCommit: true }] };
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  await until(() => hub.get('alpha').conn.status === 'online');
  await J('/api/armory/nodes/alpha/enroll', { confirm: true, tool: 'claude' });
});

after(async () => {
  hub?.stop(); srv?.close(); db?.close();
  proc?.kill('SIGTERM');
  await sleep(100);
  rmSync(work, { recursive: true, force: true });
});

test('a skill a role references cannot be removed: directly, its SKILL.md, across sections, through a proposal', async () => {
  let e = await E('/api/armory/armories/me/file/remove', { path: 'skills/code-review' });
  assert.deepEqual([e.status, e.code, e.message], [409, 'IN_ROLES', 'skill me/code-review is in the skills of roles acme/lead, me/ops: take it out of those roles in Armory > Library first - they would not be delivered; nothing was removed']);
  e = await E('/api/armory/armories/me/file/remove', { path: 'skills/code-review/SKILL.md' });
  assert.equal(e.code, 'IN_ROLES');
  e = await E('/api/armory/armories/acme/file/remove', { path: 'skills/checklist' });
  assert.deepEqual([e.status, e.code, e.message], [409, 'IN_ROLES', 'skill acme/checklist is in the skills of role me/ops: take it out of that role in Armory > Library first - it would not be delivered; nothing was removed']);
  assert.ok(existsSync(join(PERSONAL, 'skills', 'code-review', 'SKILL.md')) && existsSync(join(TEAM, 'skills', 'checklist', 'SKILL.md')));
  // other files of the skill and unreferenced skills are not guarded
  assert.equal((await J('/api/armory/armories/me/file/remove', { path: 'skills/spare' })).removed, true);

  // a proposal that removes the skill and takes it out of me/ops: acme/lead still references it
  const p = await J('/api/armory/proposals', { armory: 'me', title: 'Drop code-review', files: [
    { path: 'skills/code-review/SKILL.md', remove: true },
    { path: 'roles/ops/longhall.json', content: JSON.stringify({ title: 'Ops', skills: ['acme/checklist'] }, null, 2) + '\n' },
  ] });
  e = await E(`/api/armory/proposals/${p.id}/accept`, {});
  assert.deepEqual([e.status, e.code, e.message], [409, 'IN_ROLES', 'skill me/code-review is in the skills of role acme/lead: take it out of that role in Armory > Library first - it would not be delivered; nothing was removed']);
  assert.ok(existsSync(join(PERSONAL, 'skills', 'code-review', 'SKILL.md')), 'nothing of the proposal was written');
  assert.match(readFileSync(join(PERSONAL, 'roles', 'ops', 'longhall.json'), 'utf8'), /private\/code-review/);
  await J('/api/armory/armories/acme/file', { path: 'roles/lead/longhall.json', content: JSON.stringify({ title: 'Lead' }, null, 2) + '\n' });
  const ok = await J(`/api/armory/proposals/${p.id}/accept`, {});
  assert.equal(ok.status, 'accepted');
  assert.equal(existsSync(join(PERSONAL, 'skills', 'code-review', 'SKILL.md')), false);
});

test('a delivered role whose reference no longer resolves stays on the machine; unbound, it goes', async () => {
  const roleDir = join(state, 'armory', 'roles', 'ops');
  await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.ok(existsSync(join(roleDir, 'skills', 'checklist', 'SKILL.md')));
  const delivered = readFileSync(join(roleDir, 'library.json'), 'utf8');
  // a reference to a skill that does not exist (written by hand: only the shape is checked on a write)
  await J('/api/armory/armories/me/file', { path: 'roles/ops/longhall.json', content: JSON.stringify({ title: 'Ops', skills: ['acme/checklist', 'me/nope'] }, null, 2) + '\n' });
  const pv = await J('/api/armory/nodes/alpha/preview');
  assert.ok(pv.notes.includes('error: me: roles/ops: longhall.json: skills: me/nope: section me has no skill nope - the role is not delivered'), JSON.stringify(Object.keys(pv)) + JSON.stringify(pv.notes));
  const item = pv.changes.find((c: any) => c.item === 'dir:roles/ops');
  assert.deepEqual([item.action, item.notes], ['none', [KEEP_DIR_NOTE]]);
  await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(readFileSync(join(roleDir, 'library.json'), 'utf8'), delivered, 'the role on the machine is left as it was');
  // unbound: removed
  await J('/api/armory/armories/me/file', { path: 'nodes/alpha.json', content: JSON.stringify({ skills: [], roles: [] }, null, 2) + '\n' });
  const pv2 = await J('/api/armory/nodes/alpha/preview');
  assert.equal(pv2.changes.find((c: any) => c.item === 'dir:roles/ops').action, 'delete');
  await J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(existsSync(roleDir), false);
});
