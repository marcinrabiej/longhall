// 0.23.14: the coordinator's home directory and the Longhall MCP server the agent gives a Claude Code coordinator.
// Claude Code's own configuration is replaced by a stand-in (readClaudeJson), so the developer's real one never decides.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildClaudeArgs } from '../recipe.mjs';

const work = mkdtempSync(join(tmpdir(), 'lh-coord-'));
const share = join(work, 'share'), cfgDir = join(work, 'config'), state = join(work, 'state'), home = join(work, 'coordinator-home');
const keep: Record<string, string | undefined> = {};
let Agent: any, FEATURES: string[];
let claudeJson: any = {};

function agent(extra: any = {}) {
  const a = new Agent({ name: 't', directories: [], claudePath: 'claude', tmuxPath: 'tmux', nodePath: '/usr/bin/node', permissionWaitSec: 5, hooksSettings: '/x', rolesDir: '/x', roleMode: 'append', coordinatorDir: home, ...extra });
  a.log = () => {};
  a.readClaudeJson = () => claudeJson;
  return a;
}
const recipe = (x: any = {}) => ({ sessionId: '11111111-1111-4111-8111-111111111111', cwd: '/srv/acme', name: 'Chief', role: 'jarl', ...x });
const servers = (file: string) => JSON.parse(readFileSync(file, 'utf8')).mcpServers;

before(async () => {
  for (const [k, v] of Object.entries({ LONGHALL_HOME: share, LONGHALL_CONFIG_DIR: cfgDir, LONGHALL_STATE_DIR: state })) { keep[k] = process.env[k]; process.env[k] = v; }
  for (const k of ['LONGHALL_PREFIX']) { keep[k] = process.env[k]; delete process.env[k]; }
  for (const d of [share, cfgDir, state]) mkdirSync(d, { recursive: true });
  writeFileSync(join(share, 'mcp.mjs'), '// stand-in\n');
  writeFileSync(join(cfgDir, 'mcp-token'), 'lhs_dispatcher\n', { mode: 0o600 });
  ({ Agent, FEATURES } = await import('../server.mjs'));
});
after(() => {
  for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(work, { recursive: true, force: true });
});

test('the feature is announced', () => {
  assert.ok(FEATURES.includes('coordinator-home'));
});

test('a coordinator recipe without a directory starts in the home, which is made once with a note; other recipes are untouched', () => {
  const a = agent();
  assert.equal(existsSync(home), false);
  const other = { role: 'builder', name: 'x' };
  assert.equal(a.coordinatorRecipe(other), other, 'not a coordinator: as it is, also without cwd');
  assert.equal(existsSync(home), false);
  const named = { role: 'jarl', cwd: '/srv/acme', name: 'x' };
  assert.equal(a.coordinatorRecipe(named), named, 'a named directory is kept');
  assert.equal(existsSync(home), false, 'and the home is not made for it');
  for (const tool of [undefined, 'codex', 'antigravity']) {
    const r = a.coordinatorRecipe({ role: 'jarl', name: 'x', ...(tool ? { tool } : {}), cwd: tool === 'codex' ? '  ' : undefined });
    assert.equal(r.cwd, home, String(tool));
  }
  assert.ok(statSync(home).isDirectory());
  assert.match(readFileSync(join(home, 'README.md'), 'utf8'), /coordinator home/i);
  // what the user keeps there is never overwritten
  writeFileSync(join(home, 'README.md'), 'my notes\n');
  writeFileSync(join(home, 'CLAUDE.md'), 'mine\n');
  a.coordinatorRecipe({ role: 'jarl', name: 'y' });
  assert.equal(readFileSync(join(home, 'README.md'), 'utf8'), 'my notes\n');
  assert.equal(readFileSync(join(home, 'CLAUDE.md'), 'utf8'), 'mine\n');
  // the home named explicitly before it exists (the panel offers it): made too
  rmSync(home, { recursive: true, force: true });
  assert.equal(a.coordinatorRecipe({ role: 'jarl', name: 'z', cwd: home }).cwd, home);
  assert.ok(existsSync(home));
});

test('the default home is ~/longhall when agent.json names none', async () => {
  const { loadConfig } = await import('../config.mjs');
  const cfg = join(work, 'agent.json');
  const before = process.env.LONGHALL_CONFIG;
  process.env.LONGHALL_CONFIG = cfg;
  try {
    writeFileSync(cfg, JSON.stringify({ name: 'laptop' }));
    assert.match(loadConfig().coordinatorDir!, /\/longhall$/);
    writeFileSync(cfg, JSON.stringify({ name: 'laptop', coordinatorDir: '/srv/chief' }));
    assert.equal(loadConfig().coordinatorDir, '/srv/chief');
  } finally { if (before === undefined) delete process.env.LONGHALL_CONFIG; else process.env.LONGHALL_CONFIG = before; }
});

test('a Claude Code coordinator without a longhall server in its configuration gets one from the agent, next to the team server', () => {
  claudeJson = {};
  const a = agent();
  // with the team server (the hub sent a session token)
  const r1: any = recipe();
  r1.workerMcp = a.writeWorkerMcp(r1.sessionId, { url: 'http://localhost:8740', token: 'lhs_abc' });
  assert.equal(a.syncCoordinatorMcp(r1, 'http://localhost:8740'), 'added');
  const s1 = servers(r1.workerMcp);
  assert.deepEqual(Object.keys(s1).sort(), ['longhall', 'longhall-team']);
  assert.deepEqual(s1.longhall, { type: 'stdio', command: '/usr/bin/node', args: [join(share, 'mcp.mjs')], env: { LONGHALL_URL: 'http://localhost:8740', LONGHALL_TOKEN_FILE: join(cfgDir, 'mcp-token') } });
  assert.equal(s1.longhall.env.LONGHALL_MCP_PROFILE, undefined, 'the dispatcher profile, not the worker one');
  assert.equal(s1['longhall-team'].env.LONGHALL_MCP_PROFILE, 'worker');
  assert.equal(statSync(r1.workerMcp).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(s1).includes('lhs_dispatcher'), false, 'the token itself is never in the file');
  assert.ok(buildClaudeArgs(r1, { claudePath: 'claude', settingsPath: '/x', rolesDir: '/x', resume: false, hasRolePrompt: () => false }).join(' ').includes(`--mcp-config ${r1.workerMcp}`));
  // again: nothing changes
  assert.equal(a.syncCoordinatorMcp(r1), null);
  // without a team server: a file of its own, the hub address taken from the default
  const r2: any = recipe({ sessionId: '22222222-2222-4222-8222-222222222222' });
  assert.equal(a.syncCoordinatorMcp(r2), 'added');
  assert.equal(r2.workerMcp, join(state, 'worker-mcp', `${r2.sessionId}.json`));
  assert.deepEqual(servers(r2.workerMcp), { longhall: { type: 'stdio', command: '/usr/bin/node', args: [join(share, 'mcp.mjs')], env: { LONGHALL_TOKEN_FILE: join(cfgDir, 'mcp-token') } } });
});

test('left out when Claude Code already has a longhall server here (user, local or project scope), for other roles and other tools', () => {
  const a = agent();
  const proj = join(work, 'proj'); mkdirSync(proj, { recursive: true });
  const cases: [string, any, string][] = [
    ['user scope', { mcpServers: { longhall: {} } }, '/srv/acme'],
    ['local scope of the project', { projects: { '/srv/acme': { mcpServers: { longhall: {} } } } }, '/srv/acme'],
  ];
  for (const [what, cj, cwd] of cases) {
    claudeJson = cj;
    const r: any = recipe({ cwd });
    assert.equal(a.syncCoordinatorMcp(r), null, what);
    assert.equal(r.workerMcp, undefined, what);
  }
  claudeJson = { projects: { '/srv/other': { mcpServers: { longhall: {} } } } };
  writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { longhall: { command: 'x' } } }));
  const rp: any = recipe({ cwd: proj });
  assert.equal(a.syncCoordinatorMcp(rp), null, 'project .mcp.json');
  // another project's local entry does not count
  const ro: any = recipe({ cwd: '/srv/acme' });
  assert.equal(a.syncCoordinatorMcp(ro), 'added');
  claudeJson = {};
  for (const x of [{ role: 'builder' }, { role: null }, { tool: 'codex' }, { tool: 'antigravity' }]) {
    const r: any = recipe({ sessionId: '33333333-3333-4333-8333-333333333333', ...x });
    assert.equal(a.syncCoordinatorMcp(r), null, JSON.stringify(x));
    assert.equal(r.workerMcp, undefined);
  }
});

test('without the dispatcher token file or the installed MCP nothing is added', () => {
  claudeJson = {};
  const a = agent();
  rmSync(join(cfgDir, 'mcp-token'));
  try {
    const r: any = recipe({ sessionId: '44444444-4444-4444-8444-444444444444' });
    assert.equal(a.syncCoordinatorMcp(r), null);
    assert.equal(r.workerMcp, undefined);
  } finally { writeFileSync(join(cfgDir, 'mcp-token'), 'lhs_dispatcher\n', { mode: 0o600 }); }
});

test('a session that is no coordinator any more loses the server; the team server stays', () => {
  claudeJson = {};
  const a = agent();
  const r: any = recipe({ sessionId: '55555555-5555-4555-8555-555555555555' });
  r.workerMcp = a.writeWorkerMcp(r.sessionId, { url: 'http://localhost:8740', token: 'lhs_abc' });
  a.syncCoordinatorMcp(r);
  r.role = 'builder';
  assert.equal(a.syncCoordinatorMcp(r), 'removed');
  assert.deepEqual(Object.keys(servers(r.workerMcp)), ['longhall-team']);
  // the dispatcher alone: no MCP config is passed at all
  const r2: any = recipe({ sessionId: '66666666-6666-4666-8666-666666666666' });
  a.syncCoordinatorMcp(r2);
  r2.role = null;
  assert.equal(a.syncCoordinatorMcp(r2), 'removed');
  assert.equal(r2.workerMcp, null);
  // a coordinator whose project gained its own entry meanwhile: the agent's copy goes away on the restart
  const r3: any = recipe({ sessionId: '77777777-7777-4777-8777-777777777777' });
  a.syncCoordinatorMcp(r3);
  claudeJson = { mcpServers: { longhall: {} } };
  assert.equal(a.syncCoordinatorMcp(r3), 'removed');
});

test('the bundled coordinator role allows the sessions tool of that server', () => {
  const j = JSON.parse(readFileSync(new URL('../../../roles/jarl/longhall.json', import.meta.url), 'utf8'));
  assert.deepEqual(j.permissions, { allow: ['mcp__longhall__sessions'] });
});
