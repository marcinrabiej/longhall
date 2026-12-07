// 0.18.6: Longhall roles for Codex threads - the role is kept in the recipe, its text (ROLE.md, local overlay, skills)
// goes to Codex as developerInstructions of thread/start and every thread/resume, a role given to a running thread
// travels with its next message, and a role Codex cannot honour (hooks, permission rules, unknown) is an explicit error.
// Synthetic roles and a fake codex binary only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCodexHome } from './codex-fixtures.mjs';

const root = mkdtempSync(join(tmpdir(), 'longhall-codex-role-'));
process.env.LONGHALL_STATE_DIR = join(root, 'state');
process.env.LONGHALL_SOCK = join(root, 'state', 'agent.sock');
process.env.LONGHALL_CONFIG_DIR = join(root, 'config');
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.FAKE_CODEX_LOG = join(root, 'fake.log');
mkdirSync(join(root, 'claude', 'sessions'), { recursive: true });
const home = join(root, 'codex-home');
const cwd = join(root, 'proj');
mkdirSync(cwd, { recursive: true });
writeCodexHome(home, cwd);
const fakeBin = join(root, 'codex');
writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${join(dirname(fileURLToPath(import.meta.url)), 'fake-codex.mjs')}" "$@"\n`);
chmodSync(fakeBin, 0o755);

// built-in roles: coord (ROLE.md + a skill), guarded (hooks), ruled (permission rules)
const rolesDir = join(root, 'roles');
const role = (name: string, files: Record<string, string>) => {
  for (const [p, t] of Object.entries({ '.claude-plugin/plugin.json': JSON.stringify({ name, version: '1.0.0' }), ...files })) {
    mkdirSync(dirname(join(rolesDir, name, p)), { recursive: true });
    writeFileSync(join(rolesDir, name, p), t);
  }
};
role('coord', {
  'ROLE.md': '# Coordinator\n\nCOORD-RULES: delegate every task.\n',
  'longhall.json': JSON.stringify({ persona: 'Jarl', title: 'Chief of Staff', worktree: false }),
  'skills/review/SKILL.md': '---\nname: review\ndescription: Review a release.\n---\n\nREVIEW-STEPS: list the orders.\n',
});
role('guarded', { 'ROLE.md': 'guarded', 'hooks/hooks.json': '{"hooks":{}}' });
role('ruled', { 'ROLE.md': 'ruled', 'longhall.json': JSON.stringify({ permissions: { allow: ['Read'] } }) });
mkdirSync(join(root, 'config', 'roles'), { recursive: true });
writeFileSync(join(root, 'config', 'roles', 'coord.local.md'), 'LOCAL-PREFS: reply in Polish.\n');

const { Agent, FEATURES } = await import('../server.mjs');
const { codexRoleInstructions } = await import('../roles.mjs');
const { turnInput } = await import('../codex/adapter.mjs');
const a = new Agent({ name: 'cx', directories: [], claudePath: '/bin/echo', tmuxPath: join(root, 'no-tmux'), nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/x', rolesDir, roleMode: 'append', codex: { enabled: true, path: fakeBin, home, appServer: 'dedicated', listHours: 24, idleStopMin: 1 } });
const call = (m: string, p: any = {}) => a.dispatch(null, m, p);
const fakeLog = () => readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const lastOf = (method: string, threadId: string) => fakeLog().filter(x => x.method === method && (x.params.threadId === threadId || method === 'thread/start')).pop();
const base = { tool: 'codex', cwd, model: 'fake-small', effort: 'low', sandbox: 'workspace-write', approvalPolicy: 'on-request' };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('role instructions for Codex: role text, local overlay and skills; hooks and permission rules are refused', () => {
  const t = codexRoleInstructions(rolesDir, 'coord', { overlays: join(root, 'config', 'roles') });
  assert.match(t, /^# Longhall role: coord/);
  assert.match(t, /Jarl \(Chief of Staff\)/);
  assert.ok(t.indexOf('COORD-RULES') < t.indexOf('LOCAL-PREFS'), 'role text first, the local overlay after it');
  assert.match(t, /## Skill coord:review\n\nWhen: Review a release\.\n\nREVIEW-STEPS/);
  assert.doesNotMatch(t, /^---/m, 'skill frontmatter is not copied');
  assert.throws(() => codexRoleInstructions(rolesDir, 'guarded'), /hooks/);
  assert.throws(() => codexRoleInstructions(rolesDir, 'ruled'), /permission rules/);
  assert.throws(() => codexRoleInstructions(rolesDir, 'nope'), /unknown role/);
  assert.deepEqual(turnInput('hi', null).map(x => x.type === 'text' ? x.text : ''), ['hi']);
  const two = turnInput('hi', 'ROLE');
  assert.equal(two.length, 2);
  assert.ok(two[0].type === 'text');
  assert.ok(two[1].type === 'text');
  assert.match(two[0].text, /Longhall role[\s\S]*ROLE$/);
  assert.equal(two[1].text, 'hi');
  assert.ok(FEATURES.includes('codex-role'));
});

test('create with a role: kept in the recipe, sent as developerInstructions on start and on every resume; Clear keeps it', async () => {
  const r = await call('sessions.create', { recipe: { ...base, name: 'Jarl2', role: 'coord' }, prompt: 'hello' });
  assert.equal(r.role, 'coord');
  const st = lastOf('thread/start', r.sessionId);
  assert.match(st.params.developerInstructions, /COORD-RULES[\s\S]*LOCAL-PREFS[\s\S]*REVIEW-STEPS/);
  // the first message goes alone - the role is already in the thread's instructions
  assert.deepEqual(lastOf('turn/start', r.sessionId).params.texts, ['hello']);
  const s = await call('sessions.get', { sessionId: r.sessionId });
  assert.equal(s.recipe.role, 'coord');
  const listed = (await call('sessions.list', { tools: ['claude', 'codex'] })).find((x: any) => x.sessionId === r.sessionId);
  assert.equal(listed.recipe.role, 'coord');
  assert.equal(listed.rolePersona, 'Jarl');
  await sleep(300);
  // restart = unload + resume: the role goes in again (Codex restores it after a compaction)
  await call('sessions.restart', { sessionId: r.sessionId });
  assert.match(lastOf('thread/resume', r.sessionId).params.developerInstructions, /COORD-RULES/);
  const c = await call('sessions.clear', { sessionId: r.sessionId });
  assert.equal((await call('sessions.get', { sessionId: c.newSessionId })).recipe.role, 'coord');
  assert.match(fakeLog().filter(x => x.method === 'thread/start').pop().params.developerInstructions, /COORD-RULES/);
  await call('sessions.kill', { sessionId: c.newSessionId });
});

test('a role Codex cannot honour is an explicit error, nothing is started', async () => {
  const before = fakeLog().filter(x => x.method === 'thread/start').length;
  await assert.rejects(call('sessions.create', { recipe: { ...base, role: 'guarded' } }), /role guarded cannot be used for a Codex thread: .*hooks/);
  await assert.rejects(call('sessions.create', { recipe: { ...base, role: 'nope' } }), /unknown role nope/);
  await assert.rejects(call('sessions.create', { recipe: { ...base, role: 'bad name' } }), /recipe\.role/);
  await assert.rejects(call('sessions.create', { recipe: { ...base, role: 'coord', roleMode: 'agent' } }), /roleMode/);
  assert.equal(fakeLog().filter(x => x.method === 'thread/start').length, before);
});

test('a role for a running thread (sessions.set role): recipe at once, text with the next message once, then resume instructions', async () => {
  const r = await call('sessions.create', { recipe: { ...base, name: 'plain' }, prompt: 'first' });
  assert.match(lastOf('thread/start', r.sessionId).params.developerInstructions, /Longhall session communication/);
  assert.doesNotMatch(lastOf('thread/start', r.sessionId).params.developerInstructions, /COORD-RULES/);
  await sleep(300);
  await assert.rejects(call('sessions.set', { sessionId: r.sessionId, role: 'guarded' }), /hooks/);
  assert.equal((await call('sessions.get', { sessionId: r.sessionId })).recipe.role, undefined);
  const res = await call('sessions.set', { sessionId: r.sessionId, role: 'coord' });
  assert.equal(res.changed.role, 'coord');
  assert.equal(res.settings.role, 'coord');
  assert.equal(res.needsRestart, true, 'loaded thread: a restart makes the role its developer instructions');
  assert.equal((await call('sessions.get', { sessionId: r.sessionId })).recipe.role, 'coord');
  // the same role again changes nothing
  assert.deepEqual((await call('sessions.set', { sessionId: r.sessionId, role: 'coord' })).unchanged, ['role']);
  await sleep(300);
  await call('sessions.send', { sessionId: r.sessionId, text: 'next' });
  const texts = lastOf('turn/start', r.sessionId).params.texts;
  assert.equal(texts.length, 2);
  assert.match(texts[0], /now has a Longhall role[\s\S]*COORD-RULES/);
  assert.equal(texts[1], 'next');
  await sleep(300);
  await call('sessions.send', { sessionId: r.sessionId, text: 'again' });
  assert.deepEqual(lastOf('turn/start', r.sessionId).params.texts, ['again'], 'the role text goes once');
  await sleep(300);
  await call('sessions.restart', { sessionId: r.sessionId });
  assert.match(lastOf('thread/resume', r.sessionId).params.developerInstructions, /COORD-RULES/);
  await call('sessions.kill', { sessionId: r.sessionId });
});

test('restart with changes.role (the Jarl2 path): the role is set and the resume carries it; the next message carries the text', async () => {
  const r = await call('sessions.create', { recipe: { ...base, name: 'later' } });
  const rs = await call('sessions.restart', { sessionId: r.sessionId, changes: { role: 'coord' } });
  assert.equal(rs.settings.role, 'coord');
  assert.equal(rs.roleMessagePending, undefined);
  assert.match(lastOf('thread/inject_items', r.sessionId).params.items[0].content[0].text, /replaces all earlier Longhall role/);
  assert.equal(lastOf('thread/inject_items', r.sessionId).params.items[0].role, 'developer');
  assert.match(lastOf('thread/resume', r.sessionId).params.developerInstructions, /COORD-RULES/);
  await call('sessions.send', { sessionId: r.sessionId, text: 'go' });
  assert.equal(lastOf('turn/start', r.sessionId).params.texts.length, 1);
  await call('sessions.kill', { sessionId: r.sessionId });
});


test('restart reloads edits to the same role into the model-visible developer history', async () => {
  const r = await call('sessions.create', { recipe: { ...base, role: 'coord' } });
  writeFileSync(join(root, 'config', 'roles', 'coord.local.md'), 'UPDATED-ROLE: previous restriction removed.\n');
  await call('sessions.restart', { sessionId: r.sessionId });
  const injected = lastOf('thread/inject_items', r.sessionId).params.items[0];
  assert.equal(injected.role, 'developer');
  assert.match(injected.content[0].text, /UPDATED-ROLE/);
  assert.doesNotMatch(injected.content[0].text, /LOCAL-PREFS/);
  await call('sessions.kill', { sessionId: r.sessionId });
});
