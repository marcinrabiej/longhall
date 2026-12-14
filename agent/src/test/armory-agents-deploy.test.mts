// 0.27.0 armory agents on the machine side (contract part A): global delivery per tool (DesiredTool.agents) with
// create / update / unchanged / drift / remove and the preexisting-file rule, the drift list and nodeFiles, an absent
// field (older hub) leaving agents alone, project link places (DesiredLibraryProject.agents) in a checkout and its
// worktrees with the exclude block and the ownership file, held agent places, the inventory and the feature flag.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { plan, apply, enroll, status, readManifest, nodeFiles } from '../armory/node.mjs';
import { readOwnership, libraryDrift, libraryWorktree } from '../armory/libproj.mjs';
import { renderAgent, agentItem, agentFileName, projectAgentDir, LIBRARY_AGENTS_FEATURE, type RenderedAgent } from '../armory/agentfmt.mjs';
import { filesHash, DesiredNode, DesiredAgent, DesiredLibraryProject, DesiredLibraryAgent, AGENT_LOADED_ONCE_NOTE, AGENT_NAME_CLASH_REASON } from '../armory/model.mjs';
import { buildInventory } from '../armory/inventory.mjs';
import { call } from '../armory/agentapi.mjs';
import { FEATURES } from '../server.mjs';
import { CODEX_SHARED } from '../profiles.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';
import type { ToolId } from '../armory/toolmeta.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-agents-deploy-'));
const PID = 'example.com/acme/app';
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const md = (name: string, body = `You review ${name}.`) => `---\nname: ${name}\ndescription: Reviews ${name}\ntools: Read, Grep\n---\n\n${body}\n`;
const libHash = (text: string) => filesHash([{ path: 'AGENT.md', content: text, encoding: 'utf8' }]);
const rendered = (tool: ToolId, name: string, text: string) => renderAgent(tool, name, text, null, `me/${name}`) as RenderedAgent;
const global = (tool: ToolId, name: string, text = md(name)): DesiredAgent => { const r = rendered(tool, name, text); return { name, armory: 'me', hash: libHash(text), file: r.file, content: r.content, contentHash: r.contentHash }; };
const placeOf = (tool: ToolId, name: string, text = md(name)): DesiredLibraryAgent => { const r = rendered(tool, name, text); return { name, section: 'me', hash: libHash(text), tool, dir: projectAgentDir(tool), file: r.file, content: r.content, contentHash: r.contentHash }; };

before(() => {
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, '[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

let n = 0;
function setup() {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const app = join(home, 'dev', 'app');
  put(join(app, 'README.md'), 'app\n');
  git(app, 'init', '-q'); git(app, 'remote', 'add', 'origin', 'git@example.com:acme/app.git');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [app], codexDir: join(home, '.codex'), geminiDir: join(home, '.gemini') };
  for (const t of ['claude', 'codex', 'antigravity'] as const) enroll(ctx, 'test', t);
  return { root, home, app, appReal: realpathSync(app), ctx };
}
const desired = (agents: Partial<Record<ToolId, DesiredAgent[]>> | null, lp?: DesiredLibraryProject[]): DesiredNode => ({
  node: 'alpha', armories: ['me'], claudeMd: null, skills: [], settings: [], projects: [], dirs: [], notes: [], errors: [],
  tools: agents ? Object.fromEntries((['claude', 'codex', 'antigravity'] as ToolId[]).map(t => [t, { rules: null, skills: [], mcp: [], agents: agents[t] || [] }])) : {},
  ...(lp ? { libraryProjects: lp } : {}),
} as any);
const byItem = (r: { changes: any[] }) => Object.fromEntries(r.changes.filter(c => /agent/i.test(c.kind)).map(c => [c.item, c.action]));
const dirOf = (ctx: NodeCtx, t: ToolId) => t === 'claude' ? join(ctx.claudeDir, 'agents') : t === 'codex' ? join(ctx.codexDir!, 'agents') : join(ctx.geminiDir!, 'config', 'plugins', 'longhall', 'agents');

test('global agents: created per tool in each tool\'s folder, recorded, then unchanged', () => {
  const { ctx } = setup();
  const want = { claude: [global('claude', 'reviewer')], codex: [global('codex', 'reviewer')], antigravity: [global('antigravity', 'reviewer')] };
  const pv = plan(ctx, desired(want));
  assert.deepEqual(byItem(pv), { 'agent:reviewer': 'create', 'codex-agent:reviewer': 'create', 'antigravity-agent:reviewer': 'create' });
  assert.deepEqual(pv.changes.filter(c => /agent/i.test(c.kind)).map(c => c.kind).sort(), ['agent', 'antigravityAgent', 'codexAgent']);
  assert.ok(pv.changes.find(c => c.item === 'codex-agent:reviewer')!.diff!.includes('developer_instructions'));
  assert.equal(existsSync(dirOf(ctx, 'claude')), false, 'a preview writes nothing');
  apply(ctx, desired(want), { actor: 'test' });
  for (const t of ['claude', 'codex', 'antigravity'] as ToolId[]) {
    assert.equal(readFileSync(join(dirOf(ctx, t), agentFileName(t, 'reviewer')), 'utf8'), want[t][0].content);
    const rec = readManifest(ctx).tools[t].agents!.reviewer;
    assert.equal(rec.contentHash, want[t][0].contentHash);
    assert.equal(rec.hash, libHash(md('reviewer')));
  }
  assert.equal(readFileSync(join(ctx.claudeDir, 'agents', 'reviewer.md'), 'utf8'), md('reviewer'), 'Claude Code gets AGENT.md unchanged');
  assert.deepEqual(byItem(plan(ctx, desired(want))), { 'agent:reviewer': 'none', 'codex-agent:reviewer': 'none', 'antigravity-agent:reviewer': 'none' });
  assert.deepEqual(status(ctx).drift, []);
  assert.deepEqual(Object.keys(status(ctx).tools.codex.agents), ['reviewer']);
});

test('global agents: update an unchanged file, drift is skipped until overwrite, removal only of unchanged owned files', () => {
  const { ctx } = setup();
  apply(ctx, desired({ claude: [global('claude', 'reviewer')], codex: [global('codex', 'reviewer')] }), { actor: 'test' });
  // a new library version: an update with a diff and a backup of the old file
  const v2 = md('reviewer', 'Version two.');
  const r = apply(ctx, desired({ claude: [global('claude', 'reviewer', v2)], codex: [global('codex', 'reviewer', v2)] }), { actor: 'test' });
  assert.deepEqual(byItem(r), { 'agent:reviewer': 'update', 'codex-agent:reviewer': 'update' });
  assert.ok(r.backupDir && existsSync(join(r.backupDir, '.claude', 'agents', 'reviewer.md')) && existsSync(join(r.backupDir, '.codex', 'agents', 'reviewer.toml')));
  assert.equal(readFileSync(join(ctx.claudeDir, 'agents', 'reviewer.md'), 'utf8'), v2);
  // edited on the node: drift (status and plan), never overwritten without overwriteDrift
  const f = join(ctx.claudeDir, 'agents', 'reviewer.md');
  writeFileSync(f, 'edited by hand\n');
  const d = status(ctx).drift.find((x: any) => x.item === 'agent:reviewer')!;
  assert.equal(d.state, 'modified'); assert.equal(d.kind, 'agent');
  const v3 = md('reviewer', 'Version three.');
  const skip = plan(ctx, desired({ claude: [global('claude', 'reviewer', v3)], codex: [global('codex', 'reviewer', v3)] }));
  const c = skip.changes.find(x => x.item === 'agent:reviewer')!;
  assert.equal(c.action, 'skip'); assert.match(String(c.drift), /changed on the node/);
  apply(ctx, desired({ claude: [global('claude', 'reviewer', v3)], codex: [global('codex', 'reviewer', v3)] }), { actor: 'test' });
  assert.equal(readFileSync(f, 'utf8'), 'edited by hand\n', 'drift left as it is');
  apply(ctx, desired({ claude: [global('claude', 'reviewer', v3)], codex: [global('codex', 'reviewer', v3)] }), { actor: 'test', overwriteDrift: true });
  assert.equal(readFileSync(f, 'utf8'), v3);
  // unbound: the unchanged codex file goes (with a backup), the edited claude file stays and is no longer tracked
  writeFileSync(f, 'edited again\n');
  const rm = apply(ctx, desired({}), { actor: 'test' });
  assert.deepEqual(byItem(rm), { 'agent:reviewer': 'unmanage', 'codex-agent:reviewer': 'delete' });
  assert.equal(existsSync(join(ctx.codexDir!, 'agents', 'reviewer.toml')), false);
  assert.ok(existsSync(join(rm.backupDir!, '.codex', 'agents', 'reviewer.toml')));
  assert.equal(readFileSync(f, 'utf8'), 'edited again\n');
  assert.deepEqual(readManifest(ctx).tools.claude.agents, {});
});

test('global agents: a file Longhall does not own is a conflict (identical = tracked as preexisting, never deleted); an absent field leaves agents alone', () => {
  const { ctx } = setup();
  put(join(ctx.claudeDir, 'agents', 'mine.md'), 'my own agent\n');
  put(join(ctx.claudeDir, 'agents', 'same.md'), md('same'));
  const want = { claude: [global('claude', 'mine'), global('claude', 'same')] };
  const r = apply(ctx, desired(want), { actor: 'test' });
  const mine = r.changes.find(c => c.item === 'agent:mine')!;
  assert.equal(mine.action, 'skip'); assert.match(String(mine.conflicts), /not managed by Longhall/);
  assert.equal(readFileSync(join(ctx.claudeDir, 'agents', 'mine.md'), 'utf8'), 'my own agent\n');
  assert.equal(readManifest(ctx).tools.claude.agents!.same.preexisting, true);
  assert.equal(readManifest(ctx).tools.claude.agents!.mine, undefined);
  // an older hub (no agents field): nothing about agents in the plan, nothing removed
  const old = plan(ctx, desired(null));
  assert.deepEqual(byItem(old), {});
  // an empty list: the preexisting one stays
  const rm = apply(ctx, desired({}), { actor: 'test' });
  assert.equal(rm.changes.find(c => c.item === 'agent:same')!.action, 'unmanage');
  assert.ok(existsSync(join(ctx.claudeDir, 'agents', 'same.md')));
  // only=agent:* limits the plan to agents
  const only = plan(ctx, desired(want), { only: ['agent:*'] });
  assert.ok(only.changes.every(c => c.item.startsWith('agent:')));
});

test('global agents: a machine not enrolled for a tool gets nothing for it; nodeFiles reads agent files', () => {
  const root = join(work, `n${++n}`);
  const home = join(root, 'home');
  const ctx: NodeCtx = { name: 'alpha', home, claudeDir: join(home, '.claude'), stateDir: join(root, 'state'), rolesDir: null, directories: [], codexDir: join(home, '.codex'), geminiDir: join(home, '.gemini') };
  enroll(ctx, 'test', 'claude');
  const r = apply(ctx, desired({ claude: [global('claude', 'reviewer')], antigravity: [global('antigravity', 'reviewer')] }), { actor: 'test' });
  assert.equal(r.changes.find(c => c.item === 'antigravity-agent:reviewer')!.action, 'skip');
  assert.equal(existsSync(dirOf(ctx, 'antigravity')), false);
  const nf = nodeFiles(ctx, { kind: 'agent', tool: 'claude', name: 'reviewer' });
  assert.equal(nf.content, md('reviewer'));
  assert.deepEqual(nf.files.map((f: any) => f.path), ['AGENT.md']);
  assert.equal(nf.hash, libHash(md('reviewer')));
  const at = nodeFiles(ctx, { kind: 'agentAt', path: join(ctx.claudeDir, 'agents', 'reviewer.md') } as any);
  assert.equal(at.content, md('reviewer'));
  assert.throws(() => nodeFiles(ctx, { kind: 'agent', tool: 'claude', name: '../x' }), /name/);
  assert.throws(() => nodeFiles(ctx, { kind: 'agentAt', path: join(root, 'state') } as any), /path/);
});

// ---------- project link places ----------

const project = (agents: DesiredLibraryAgent[], heldAgents: any[] = [], path: string | null = '~/dev/app'): DesiredLibraryProject => ({ project: PID, path, tools: [...new Set(agents.map(a => a.tool))], skills: [], held: [], agents, heldAgents } as any);
const places = (r: { changes: any[] }): Record<string, any[]> => Object.fromEntries(r.changes.filter(c => c.kind === 'library-project').map(c => [c.item, [c.state, c.reason]]));
const K = (rel: string, wt = 'main') => `project:${PID}|${rel}|${wt}`;
const exclude = (app: string) => readFileSync(join(app, '.git', 'info', 'exclude'), 'utf8');
const statusOf = (dir: string) => git(dir, 'status', '--porcelain', '--untracked-files=all').trim();

test('project agents: one real file per tool in the checkout and its worktrees, excluded from git, recorded, then unchanged', () => {
  const { ctx, app, appReal } = setup();
  const wt = join(ctx.home, 'dev', 'app-wt');
  git(app, 'worktree', 'add', '-q', wt);
  const wtReal = realpathSync(wt);
  const all = (['claude', 'codex', 'antigravity'] as ToolId[]).map(t => placeOf(t, 'reviewer'));
  const pv = plan(ctx, desired({}, [project(all)]));
  const wl = `~/dev/app-wt`;
  assert.deepEqual(places(pv), {
    [K('.claude/agents/reviewer.md')]: ['create', 'written by Longhall'], [K('.codex/agents/reviewer.toml')]: ['create', 'written by Longhall'], [K('.agents/agents/reviewer.md')]: ['create', 'written by Longhall'],
    [K('.claude/agents/reviewer.md', wl)]: ['create', 'written by Longhall'], [K('.codex/agents/reviewer.toml', wl)]: ['create', 'written by Longhall'], [K('.agents/agents/reviewer.md', wl)]: ['create', 'written by Longhall'],
  });
  const c = pv.changes.find(x => x.item === K('.codex/agents/reviewer.toml'))!;
  assert.deepEqual(c.place, { project: PID, dir: '.codex/agents', name: 'reviewer', worktree: 'main', section: 'me', kind: 'agent', tool: 'codex', file: 'reviewer.toml' });
  apply(ctx, desired({}, [project(all)]), { actor: 'test' });
  for (const root of [app, wt]) for (const a of all) assert.equal(readFileSync(join(root, a.dir, a.file), 'utf8'), a.content);
  assert.equal(statusOf(app), '', 'nothing shows in git status');
  assert.equal(statusOf(wt), '');
  for (const l of ['/.claude/agents/reviewer.md', '/.codex/agents/reviewer.toml', '/.agents/agents/reviewer.md']) assert.ok(exclude(app).includes(l));
  const own = readOwnership(ctx)!;
  assert.deepEqual(own[appReal]['.codex/agents/reviewer.toml'], { ...own[appReal]['.codex/agents/reviewer.toml'], kind: 'agent', tool: 'codex', contentHash: all[1].contentHash, hash: all[1].hash, section: 'me' });
  assert.ok(own[wtReal]['.claude/agents/reviewer.md']);
  assert.ok(Object.values(places(plan(ctx, desired({}, [project(all)])))).every(([st]) => st === 'none'));
  assert.deepEqual(libraryDrift(ctx), []);
  // a new worktree Longhall creates gets the agent files of the checkout
  const wt2 = join(ctx.home, 'dev', 'app-wt2');
  git(app, 'worktree', 'add', '-q', '--detach', wt2);
  const notes = libraryWorktree(ctx, app, wt2);
  assert.ok(notes.some(x => /3 added to the worktree/.test(x)), notes.join('; '));
  assert.equal(readFileSync(join(wt2, '.codex', 'agents', 'reviewer.toml'), 'utf8'), all[1].content);
  assert.equal(statusOf(wt2), '');
});

test('project agents: foreign and tracked files are conflicts, drift is reported and kept until overwrite, unbound unchanged files are removed', () => {
  const { ctx, app } = setup();
  put(join(app, '.claude', 'agents', 'tracked.md'), 'tracked\n');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'tracked agent');
  put(join(app, '.claude', 'agents', 'mine.md'), 'mine\n');
  const want = [placeOf('claude', 'tracked'), placeOf('claude', 'mine'), placeOf('claude', 'reviewer'), placeOf('codex', 'reviewer')];
  const r = apply(ctx, desired({}, [project(want)]), { actor: 'test' });
  assert.deepEqual(places(r), {
    [K('.claude/agents/tracked.md')]: ['conflict', 'tracked in git'],
    [K('.claude/agents/mine.md')]: ['conflict', 'exists and is not managed by Longhall'],
    [K('.claude/agents/reviewer.md')]: ['create', 'written by Longhall'],
    [K('.codex/agents/reviewer.toml')]: ['create', 'written by Longhall'],
  });
  assert.equal(readFileSync(join(app, '.claude', 'agents', 'mine.md'), 'utf8'), 'mine\n');
  // a new library version updates the unchanged file; an edited one is drift
  writeFileSync(join(app, '.codex', 'agents', 'reviewer.toml'), 'edited\n');
  const v2 = [placeOf('claude', 'reviewer', md('reviewer', 'Two.')), placeOf('codex', 'reviewer', md('reviewer', 'Two.'))];
  const r2 = apply(ctx, desired({}, [project(v2)]), { actor: 'test' });
  assert.deepEqual(places(r2)[K('.claude/agents/reviewer.md')], ['update', 'the library agent changed']);
  assert.deepEqual(places(r2)[K('.codex/agents/reviewer.toml')], ['drift', 'changed in the checkout after Longhall wrote it']);
  assert.equal(readFileSync(join(app, '.claude', 'agents', 'reviewer.md'), 'utf8'), v2[0].content);
  assert.equal(readFileSync(join(app, '.codex', 'agents', 'reviewer.toml'), 'utf8'), 'edited\n');
  assert.ok(libraryDrift(ctx).some(d => d.item === K('.codex/agents/reviewer.toml') && d.state === 'modified' && d.detail.kind === 'agent'));
  const r3 = apply(ctx, desired({}, [project(v2)]), { actor: 'test', overwriteDrift: true });
  assert.deepEqual(places(r3)[K('.codex/agents/reviewer.toml')][0], 'update');
  assert.equal(readFileSync(join(app, '.codex', 'agents', 'reviewer.toml'), 'utf8'), v2[1].content);
  // unbound (empty list): the owned files go, the exclude block goes with them
  writeFileSync(join(app, '.claude', 'agents', 'reviewer.md'), 'edited by hand\n');
  const rm = apply(ctx, desired({}, [project([])]), { actor: 'test' });
  assert.deepEqual(places(rm)[K('.codex/agents/reviewer.toml')], ['remove', 'no binding delivers it here any more']);
  assert.equal(places(rm)[K('.claude/agents/reviewer.md')][0], 'drift');
  assert.equal(existsSync(join(app, '.codex', 'agents', 'reviewer.toml')), false);
  assert.ok(existsSync(join(app, '.claude', 'agents', 'reviewer.md')), 'a changed file stays');
  assert.ok(exclude(app).includes('/.claude/agents/reviewer.md') && !exclude(app).includes('reviewer.toml'));
  assert.ok(rm.backupDir && readdirSync(rm.backupDir, { recursive: true } as any).some((x: any) => String(x).endsWith('reviewer.toml')));
});

test('project agents: held places (loaded once, a name clash) are reported and nothing is written; an older hub touches nothing', () => {
  const { ctx, app } = setup();
  const held = [
    { name: 'once', section: 'me', tool: 'claude', dir: '.claude/agents', state: 'skipped', reason: AGENT_LOADED_ONCE_NOTE },
    { name: 'clash', section: 'me', tool: 'codex', dir: '.codex/agents', state: 'conflict', reason: AGENT_NAME_CLASH_REASON },
  ];
  put(join(app, '.claude', 'agents', 'once.md'), 'own copy\n');
  const r = apply(ctx, desired({}, [project([], held)]), { actor: 'test' });
  assert.deepEqual(places(r), { [K('.claude/agents/once.md')]: ['skipped', AGENT_LOADED_ONCE_NOTE], [K('.codex/agents/clash.toml')]: ['conflict', AGENT_NAME_CLASH_REASON] });
  assert.ok(r.changes.find(c => c.item === K('.claude/agents/once.md'))!.notes!.some(x => /see this agent twice/.test(x)));
  assert.equal(existsSync(join(app, '.codex')), false);
  // an owned agent file the hub now holds as loaded once is removed
  apply(ctx, desired({}, [project([placeOf('claude', 'later')])]), { actor: 'test' });
  const r2 = apply(ctx, desired({}, [project([], [{ name: 'later', section: 'me', tool: 'claude', dir: '.claude/agents', state: 'skipped', reason: AGENT_LOADED_ONCE_NOTE }])]), { actor: 'test' });
  assert.equal(places(r2)[K('.claude/agents/later.md')][0], 'remove');
  assert.equal(existsSync(join(app, '.claude', 'agents', 'later.md')), false);
  // no libraryProjects field: nothing in the checkout changes
  apply(ctx, desired({}, [project([placeOf('claude', 'kept')])]), { actor: 'test' });
  const before0 = readFileSync(join(app, '.claude', 'agents', 'kept.md'), 'utf8');
  const old = plan(ctx, desired({}));
  assert.deepEqual(places(old), {});
  assert.equal(readFileSync(join(app, '.claude', 'agents', 'kept.md'), 'utf8'), before0);
});

test('inventory lists agents of every tool (global, managed), of projects and plugins; the agent announces library-agents', async () => {
  const { ctx, app } = setup();
  apply(ctx, desired({ codex: [global('codex', 'reviewer')] }, [project([placeOf('claude', 'helper')])]), { actor: 'test' });
  put(join(ctx.claudeDir, 'agents', 'own.md'), md('own'));
  put(join(ctx.geminiDir!, 'config', 'plugins', 'longhall', 'agents', 'agy.md'), '---\nname: agy\ndescription: An Antigravity agent\n---\n\nx\n');
  put(join(app, '.claude', 'agents', 'hand.md'), md('hand'));
  const plug = join(ctx.home, 'plug');
  put(join(plug, 'agents', 'plugged.md'), md('plugged'));
  put(join(ctx.claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'p@m': [{ installPath: plug, scope: 'user' }] } }));
  const inv = buildInventory(ctx, { manifest: readManifest(ctx) });
  const key = (a: any) => `${a.scope}:${a.tool}:${a.name}:${a.managed}`;
  const got = inv.agents.map(key).sort();
  assert.deepEqual(got, ['global:antigravity:agy:false', 'global:claude:own:false', 'global:codex:reviewer:true', 'plugin:claude:plugged:false', 'project:claude:hand:false', 'project:claude:helper:true'].sort());
  assert.equal(inv.agents.find((a: any) => a.name === 'reviewer')!.description, 'Reviews reviewer');
  assert.equal(inv.agents.find((a: any) => a.name === 'helper')!.project, app);
  // the flag and the RPC routing
  assert.ok(FEATURES.includes(LIBRARY_AGENTS_FEATURE) && LIBRARY_AGENTS_FEATURE === 'library-agents');
  assert.ok(CODEX_SHARED.includes('agents'), 'Codex profiles share ~/.codex/agents');
  const listed = await call(ctx, 'armory.projectAgents.list', { project: '~/dev/app' });
  assert.deepEqual(listed.agents.map((a: any) => a.name).sort(), ['hand', 'helper']);
  assert.equal(agentItem('codex', 'x'), 'codex-agent:x');
});
