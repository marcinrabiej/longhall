import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCodexHome } from './codex-fixtures.mjs';
import type { SessionSkillSnapshot } from '../sessionSkillTypes.mjs';

const root = mkdtempSync(join(tmpdir(), 'longhall-session-skills-'));
const cwd = join(root, 'project'), state = join(root, 'state');
process.env.LONGHALL_STATE_DIR = state;
process.env.LONGHALL_CONFIG_DIR = join(root, 'config');
process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
process.env.FAKE_CODEX_LOG = join(root, 'fake.log');
function put(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}
const { Agent } = await import('../server.mjs');
const { buildClaudeArgs } = await import('../recipe.mjs');
const { skillDirHash } = await import('../roles.mjs');
const { readSkillLaunch, skillReads } = await import('../sessionSkills.mjs');
const { normalizeCodex } = await import('../codex/rollout.mjs');
const { normalizeAgyStep } = await import('../antigravity/transcript.mjs');
const { normalizeEntry } = await import('../transcript.mjs');
const codex = join(root, 'codex');
put(codex, '#!/bin/sh\nexec "' + process.execPath + '" "' + join(dirname(fileURLToPath(import.meta.url)), 'fake-codex.mjs') + '" "$@"\n');
chmodSync(codex, 0o755);
put(join(cwd, '.git/config'), '[remote "origin"]\n url = https://example.test/project.git\n');
writeCodexHome(join(root, 'codex-home'), cwd);
const agent = new Agent({ name: 'sample', directories: [cwd], claudePath: '/bin/echo', tmuxPath: join(root, 'no-tmux'), nodePath: process.execPath, permissionWaitSec: 5, hooksSettings: '/stub', rolesDir: join(root, 'builtins'), roleMode: 'append',
  antigravity: { enabled: true, home: join(root, 'gemini', 'antigravity') }, codex: { enabled: true, path: codex, home: join(root, 'codex-home'), appServer: 'dedicated' } } as any);
after(() => agent.codex.stop());
const globalSkills = join(root, 'global');
const role = join(state, 'armory/roles/sample');
const lib: Record<string, any> = {};
for (const name of ['guide', 'duplicate', 'conflict']) {
  const dir = join(role, 'skills', name);
  put(join(dir, 'SKILL.md'), '# ' + name);
  put(join(dir, 'references/check.md'), 'Reference ' + name);
  lib[name] = { section: 'example', ref: 'example/' + name, hash: skillDirHash(dir) };
  if (name !== 'guide') {
    put(join(globalSkills, name, 'SKILL.md'), '# ' + name);
    put(join(globalSkills, name, 'references/check.md'), name === 'duplicate' ? 'Reference duplicate' : 'Locally edited reference');
  }
}
const projectSkill = join(cwd, '.claude/skills/project-guide');
put(join(projectSkill, 'SKILL.md'), 'Repository skill');
put(join(projectSkill, 'references/detail.md'), 'Repository reference');
put(join(cwd, '.claude/skills/.library.json'), JSON.stringify({ version: 1, skills: { 'project-guide': { section: 'example', name: 'project-guide', hash: skillDirHash(projectSkill) } } }));
put(join(cwd, 'CLAUDE.md'), 'Use `example/guide`, `example/duplicate`, `example/conflict` and `example/project-guide`. Missing: `skill:example/missing`.');
put(join(role, 'ROLE.md'), 'Sample role');
put(join(role, 'library.json'), JSON.stringify({ skills: lib, repo: [] }));
const global = { skills: { duplicate: { armory: 'example', hash: lib.duplicate.hash }, conflict: { armory: 'example', hash: lib.conflict.hash } } };
put(join(state, 'armory/manifest.json'), JSON.stringify({ tools: { claude: global, codex: global, antigravity: global } }));
const ctx = agent.roleSkillCtx.bind(agent);
agent.roleSkillCtx = (tool, path, notes) => ({ ...ctx(tool, path, notes), globalDirs: [globalSkills] });

function observed(tool: SessionSkillSnapshot['tool'], file: string, at: string, error = false) {
  const content = readFileSync(file, 'utf8');
  if (tool === 'codex') return [
    normalizeCodex({ timestamp: at, type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'read-1', arguments: JSON.stringify({ cmd: 'cat ' + file }) } }, 1),
    normalizeCodex({ timestamp: at, type: 'response_item', payload: { type: 'function_call_output', call_id: 'read-1', output: error ? 'Exit code 1' : content } }, 2),
  ];
  if (tool === 'antigravity') return [
    normalizeAgyStep({ created_at: at, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'view_file', args: { AbsolutePath: file } }] }, 1),
    normalizeAgyStep({ created_at: at, type: 'GENERIC', content, status: error ? 'FAILED' : 'DONE' }, 2, 'agy-call-1-0'),
  ];
  return [
    normalizeEntry({ timestamp: at, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', id: 'read-1', input: { file_path: file } }] } }, 1),
    normalizeEntry({ timestamp: at, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content, is_error: error }] } }, 2),
  ];
}

for (const tool of ['claude', 'codex', 'antigravity'] as const) test(tool + ': launch and resume record the copy delivered, conflicts, and reads of instructions and references', async () => {
  const recipe: any = { name: 'Test', role: 'sample', tool, cwd, sessionId: randomUUID() };
  let first: string | undefined;
  let firstHash: string | null = null;
  for (const phase of ['start', 'resume'] as const) {
    const guide = join(role, 'skills/guide');
    put(join(guide, 'references/check.md'), tool + ' ' + phase);
    lib.guide.hash = skillDirHash(guide);
    put(join(role, 'library.json'), JSON.stringify({ skills: lib, repo: [] }));
    let prompt: string;
    if (tool === 'claude') {
      const args = buildClaudeArgs(recipe, agent.buildOpts(phase === 'resume'));
      assert.ok(args.includes(phase === 'start' ? '--session-id' : '--resume'));
      prompt = readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8');
      assert.ok(prompt.includes('Skill("sample:guide")'));
      agent.saveRecipe(recipe);
      if (phase === 'resume') {
        const hook = await agent.dispatch(null, 'hook.event', { event: 'SessionStart', payload: { source: 'resume', session_id: recipe.sessionId } });
        const current = hook.output.hookSpecificOutput.additionalContext;
        assert.ok(current.includes(readSkillLaunch(state, recipe.skillLaunch)!.skills.find(s => s.id === 'example/guide')!.directory));
      }
    } else if (tool === 'codex') {
      if (phase === 'start') {
        const created = await agent.dispatch(null, 'sessions.create', { recipe });
        recipe.sessionId = created.sessionId;
      } else await agent.dispatch(null, 'sessions.restart', { sessionId: recipe.sessionId });
      const details = await agent.dispatch(null, 'sessions.get', { sessionId: recipe.sessionId });
      recipe.skillLaunch = details.recipe.skillLaunch;
      const log = readFileSync(process.env.FAKE_CODEX_LOG!, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      const request = log.filter(r => r.method === 'thread/' + phase).at(-1);
      prompt = request.params.developerInstructions;
      assert.equal((await agent.dispatch(null, 'sessions.get', { sessionId: recipe.sessionId, skills: true })).snapshot.phase, phase);
      if (phase === 'resume') assert.ok(log.filter(r => r.method === 'thread/inject_items').at(-1).params.items[0].content[0].text.includes(prompt));
    } else {
      (agent.agy as any).prepare(recipe, null, phase);
      agent.agy.saveRecipe(recipe);
      const hook = await agent.dispatch(null, 'hook.event', { event: 'AgyPreInvocation', agySession: recipe.sessionId, payload: {} });
      prompt = hook.output.injectSteps[0].systemMessage.systemMessage;
    }
    const snap = readSkillLaunch(state, recipe.skillLaunch)!;
    assert.ok(snap);
    assert.equal(snap.tool, tool);
    assert.equal(snap.phase, phase);
    assert.deepEqual(snap.instructionsFrom, [join(cwd, 'CLAUDE.md')]);
    assert.match(snap.notes.join('\n'), /example\/missing: unavailable/);
    assert.ok(snap.skills.find(s => s.id === 'example/duplicate')!.skipped.some(n => n.startsWith('Duplicate')));
    assert.ok(snap.skills.find(s => s.id === 'example/conflict')!.skipped.some(n => n.startsWith('Version conflict')));
    assert.equal(snap.skills.filter(s => s.id === 'example/duplicate').length, 1);
    for (const id of ['example/guide', 'example/project-guide', 'example/duplicate', 'example/conflict']) {
      const copy = snap.skills.find(s => s.id === id)!;
      assert.equal(copy.hash, skillDirHash(copy.directory));
      assert.ok(prompt.includes(JSON.stringify(join(copy.directory, 'SKILL.md'))));
      assert.equal(copy.files.length, 2);
      for (const file of copy.files) {
        const path = join(copy.directory, file), at = new Date().toISOString();
        const entries = observed(tool, path, at);
        assert.deepEqual(skillReads(snap, entries).map(r => [r.file, r.line]), [[file, 2]]);
        assert.deepEqual(skillReads(snap, entries.slice(0, 1)), []);
        assert.deepEqual(skillReads(snap, observed(tool, path, at, true)), []);
        assert.deepEqual(skillReads(snap, observed(tool, path, '2000-01-01T00:00:00Z')), []);
      }
    }
    assert.equal(snap.skills.find(s => s.id === 'example/guide')!.delivery, tool === 'claude' ? 'plugin' : 'inline');
    if (first) {
      assert.notEqual(first, recipe.skillLaunch);
      assert.notEqual(firstHash, lib.guide.hash);
      const previous = readSkillLaunch(state, first)!;
      assert.equal(previous.phase, 'start');
      assert.equal(previous.skills.find(s => s.id === 'example/guide')!.hash, firstHash);
    }
    firstHash = lib.guide.hash;
    first = recipe.skillLaunch;
  }
  if (tool === 'codex') await agent.dispatch(null, 'sessions.kill', { sessionId: recipe.sessionId });
});

test('shared instructions name skills by plain name: mapped like library IDs, ambiguous names point to the ID', async () => {
  const { sessionSkills, skillInstructions } = await import('../sessionSkills.mjs');
  const plain = join(root, 'plain');
  put(join(plain, '.git/config'), '[remote "origin"]\n url = https://example.test/plain.git\n');
  const launch = () => sessionSkills({ tool: 'codex', role: 'sample', ctx: agent.roleSkillCtx('codex', plain), sources: (agent as any).roleSources(), state, phase: 'start' });
  put(join(plain, 'CLAUDE.md'), 'Use the `duplicate` skill. Run `npm test`.');
  const snap = launch();
  assert.deepEqual(snap.instructionsFrom, [join(plain, 'CLAUDE.md')]);
  assert.deepEqual(snap.notes.filter(n => n.includes('unavailable')), []);
  const text = skillInstructions(snap);
  assert.match(text, /by its plain name or by a library ID/);
  assert.ok(text.includes('"duplicate" = "example/duplicate" → '));
  assert.ok(text.includes('"guide" = "example/guide" → '));
  assert.doesNotMatch(text, /several copies/);
  put(join(plain, '.claude/skills/duplicate/SKILL.md'), 'Repository copy with other content');
  const both = skillInstructions(launch());
  assert.match(both, /"duplicate" = "example\/duplicate" \(several copies share this name: use the ID\) → /);
  assert.match(both, /"duplicate" = "repo:[^"]+\/duplicate" \(several copies share this name: use the ID\) → /);
  assert.doesNotMatch(both, /"guide" = "example\/guide" \(several/);
  put(join(plain, 'CLAUDE.md'), 'No skills here: `npm test`, `src/app.ts`.');
  assert.deepEqual(launch().instructionsFrom, []);
});
