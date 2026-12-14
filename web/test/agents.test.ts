// Armory agents (0.27.0, Part C): the pure functions the Library uses for the third item kind. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agentPlaceSummary, agentsOf, itemKey, itemStatus, navProjects, projectAgentGroups, projectAgentSummary, readableNote, sectionCount, whereGrid,
  type Binding, type LibAgent, type LibraryData, type ProjectPlace, type Section,
} from '../src/library.ts';
import {
  acceptBody, acceptModel, agentChangedPaths, agentConnectMachines, agentEditorFiles, agentMetaError, agentSaveBody, AGENT_MODE_TEXT, cellModel, cellOps, connectBody,
  copyTakeBody, importBody, emptyImportForm, itemLabel, itemRef, libKey, loudPlaces, modeText, MODE_TEXT, placeNotes, placesOf, prepareBody,
  prepareModel, projectAgentImportChoices, renderedRows, repoPlaces, toolOps, toolSwitchModels, type AgentRead, type PreparePreview,
} from '../src/libedit.ts';
import { armoryItemLabel } from '../src/codex.ts';

const ALL = ['claude', 'codex', 'antigravity'];
const APP = 'example.com/acme/app';
const bind = (id: string, kind: 'skill' | 'agent', name: string, machines: string[], target: any = { type: 'all' }): Binding => ({ id, item: { section: 'personal', kind, name }, target, machines, tools: ALL });
const agent = (name: string, bindings: string[], errors: string[] = []): LibAgent => ({ name, description: `About ${name}`, hash: 'h', files: 1, bindings, copies: [], errors });
const place = (x: Partial<ProjectPlace>): ProjectPlace => ({ binding: 'b_x', project: APP, projectName: 'app', mode: 'repo', section: 'personal', kind: 'agent', name: 'reviewer', tools: ALL, node: 'alpha', state: 'in sync', reason: null, ...x });

function lib(): LibraryData {
  return {
    sections: [{ id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/armory', errors: [],
      skills: [{ name: 'reviewer', description: null, hash: 's', files: 1, bindings: ['b_skill'], copies: [] }], roles: [],
      agents: [agent('reviewer', ['b_all', 'b_app']), agent('broken', [], ['agents/broken/AGENT.md: no description'])] }],
    bindings: [
      bind('b_skill', 'skill', 'reviewer', ['beta']),
      bind('b_all', 'agent', 'reviewer', ['alpha']),
      bind('b_app', 'agent', 'reviewer', ['alpha', 'beta'], { type: 'project', project: APP, mode: 'repo' }),
    ],
    inProjects: [{ id: APP, name: 'app', skills: [{ name: 'guide', description: null, copies: [] }] }],
    nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }],
    tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
    check: { ok: true, places: 1, count: 0, differences: [] }, loadErrors: [], projectsError: null,
    source: 'bindings', bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], hash: 'bh1' },
    projectPlaces: [
      place({ binding: 'b_app', state: 'changed in repo', reason: 'the working tree differs: accept it into the library or prepare a branch' }),
      place({ binding: 'b_skillapp', kind: 'skill', state: 'conflict', reason: 'a skill place' }),
    ],
  };
}

test('keys: libKey and itemKey of an agent are agent:<section>/<name> (the hub libraryKeyOf)', () => {
  assert.equal(libKey('personal', 'agent', 'reviewer'), 'agent:personal/reviewer');
  assert.equal(itemKey('personal', 'agent', 'reviewer'), 'agent:personal/reviewer');
  assert.equal(itemStatus(new Set(['agent:personal/reviewer']), 'personal', 'agent', 'reviewer'), 'waiting');
  assert.equal(itemStatus(new Set(['skill:personal/reviewer']), 'personal', 'agent', 'reviewer'), 'up-to-date');
});

test('sections: agents count next to skills and roles; an older hub without agents counts 0', () => {
  const s = lib().sections[0];
  assert.equal(sectionCount(s), 3);
  const old = { ...s, agents: undefined } as Section;
  assert.equal(sectionCount(old), 1);
  assert.deepEqual(agentsOf(old), []);
});

test('agentPlaceSummary: where it goes like a skill, and "cannot be delivered" with errors', () => {
  const l = lib();
  assert.equal(agentPlaceSummary(l, l.sections[0].agents![0]), 'alpha · app');
  assert.equal(agentPlaceSummary(l, l.sections[0].agents![1]), 'cannot be delivered · not delivered');
});

test('itemLabel: agent deploy ids per tool and agent project places', () => {
  assert.equal(itemLabel({ item: 'agent:reviewer', kind: 'agent', tool: 'claude', action: 'create' }), 'add agent reviewer (Claude Code)');
  assert.equal(itemLabel({ item: 'codex-agent:reviewer', kind: 'codexAgent', tool: 'codex', action: 'update' }), 'update agent reviewer (Codex)');
  assert.equal(itemLabel({ item: 'antigravity-agent:reviewer', kind: 'antigravityAgent', tool: 'antigravity', action: 'delete' }), 'remove agent reviewer (Antigravity)');
  assert.equal(itemLabel({ item: `project:${APP}|.claude/agents/reviewer.md|main`, kind: 'library-project', tool: 'claude', action: 'create' }), 'add agent reviewer in app (.claude/agents)');
  assert.equal(itemLabel({ item: `project:${APP}|.codex/agents/reviewer.toml|feat-x`, kind: 'library-project', tool: 'codex', action: 'update' }), 'update agent reviewer in app (.codex/agents, worktree feat-x)');
  assert.equal(itemLabel({ item: `project:${APP}|.agents/agents/reviewer.md|main`, kind: 'library-project', tool: 'antigravity', action: 'create' }), 'add agent reviewer in app (.agents/agents)');
  // skill places are unchanged, .agents/skills included
  assert.equal(itemLabel({ item: `project:${APP}|.agents/skills/guide|main`, kind: 'library-project', tool: 'codex', action: 'create' }), 'add skill guide in app (.agents/skills)');
  assert.equal(armoryItemLabel('codex-agent:reviewer'), 'Codex agent reviewer');
  assert.equal(armoryItemLabel('agent:reviewer'), 'Claude Code agent reviewer');
});

test('grid: an agent has its own rows and places; a skill of the same name does not see them', () => {
  const l = lib();
  const g = whereGrid(l, l.sections[0].agents![0].bindings);
  assert.deepEqual(g.rows.map(r => r.key), ['all', `project:${APP}`]);
  assert.equal(g.secondCopy, true);
  const item = itemRef('personal', 'agent', 'reviewer');
  const m = cellModel(l, item, g.rows[1], 'alpha', g.rows[1].cells.alpha, true);
  assert.deepEqual(m.chips.map(c => c.state), ['changed in repo']);
  const sk = cellModel(l, itemRef('personal', 'skill', 'reviewer'), g.rows[1], 'alpha', g.rows[1].cells.alpha, true);
  assert.deepEqual(sk.chips.map(c => c.state), ['conflict']);
  assert.equal(placesOf(l, 'personal', 'reviewer', APP, undefined, 'agent').length, 1);
  assert.equal(placesOf(l, 'personal', 'reviewer', APP).length, 1);
  assert.deepEqual(loudPlaces(l, 'personal', 'reviewer', 'agent').map(x => x.key), ['b_app|alpha']);
  assert.deepEqual(loudPlaces(l, 'personal', 'reviewer').map(x => x.key), ['b_skillapp|alpha']);
  assert.deepEqual(placeNotes(l, 'personal', 'reviewer', 'agent'), []);
  assert.deepEqual(cellOps(item, g.rows[0], 'beta', true), [{ op: 'set', item: { section: 'personal', kind: 'agent', name: 'reviewer' }, target: { type: 'all' }, machine: 'beta', on: true }]);
  assert.deepEqual(toolOps(item, 'codex', false), [{ op: 'tool', item: { section: 'personal', kind: 'agent', name: 'reviewer' }, tool: 'codex', on: false }]);
  assert.match(toolSwitchModels([{ id: 'codex', label: 'Codex', on: false, machines: [] }], ['claude'], true, true, 'agent')[0].why, /longhall\.json of this agent leaves Codex out/);
  assert.equal(modeText('agent'), AGENT_MODE_TEXT);
  assert.equal(modeText('skill'), MODE_TEXT);
});

test('repo places, prepare and accept of an agent carry kind "agent"', () => {
  const l = lib();
  const rp = repoPlaces(l, 'personal', 'reviewer', 'agent');
  assert.equal(rp.length, 1);
  assert.equal(rp[0].canAccept, true);
  assert.equal(rp[0].acceptFrom, 'worktree');
  assert.deepEqual(repoPlaces(l, 'personal', 'reviewer').map(p => p.row.binding), ['b_skillapp']);
  assert.deepEqual(prepareBody(APP, 'alpha', ['reviewer'], true, 'longhall/x', 'agent'), { project: APP, machine: 'alpha', kind: 'agent', agents: ['reviewer'], branch: 'longhall/x', confirm: true });
  assert.deepEqual(prepareBody(APP, 'alpha', ['guide']), { project: APP, machine: 'alpha', skills: ['guide'] });
  assert.deepEqual(acceptBody(APP, 'alpha', 'personal', 'reviewer', 'default', false, 'agent'), { project: APP, machine: 'alpha', name: 'reviewer', section: 'personal', from: 'default', kind: 'agent' });
  const pv = { project: APP, projectName: 'app', machine: 'alpha', path: '/w/app', dryRun: true, refused: null, detail: null, branch: 'b', worktree: null, base: null, baseCommit: null, skills: [],
    agents: [{ name: 'reviewer', section: 'personal', hash: 'h', files: 3, change: 'add', added: ['.claude/agents/reviewer.md'], removed: [], changed: [] }], written: false } as PreparePreview;
  const pm = prepareModel(pv);
  assert.equal(pm.canConfirm, true);
  assert.equal(pm.skills[0].text, 'reviewer (personal): added to the repository');
  const am = acceptModel({ project: APP, projectName: 'app', machine: 'alpha', name: 'reviewer', section: 'personal', from: 'worktree', path: '/w', base: null, hash: 'a', libraryHash: 'b', same: false, added: [], removed: [], changed: ['AGENT.md'], written: false, commit: null }, 'agent');
  assert.match(am.diff, /library agent/);
});

test('import and connect bodies with kind "agent"', () => {
  const pick = JSON.stringify({ project: APP, machine: 'alpha', name: 'reviewer' });
  assert.deepEqual(importBody({ ...emptyImportForm('project'), pick }, 'personal', { kind: 'agent' }), { body: { kind: 'agent', from: { type: 'project', project: APP, machine: 'alpha', name: 'reviewer' }, section: 'personal' } });
  assert.deepEqual(importBody({ ...emptyImportForm('git'), url: 'https://x/y.git', path: '/.claude/agents/r.md' }, 'personal', { kind: 'agent', confirm: true }),
    { body: { kind: 'agent', from: { type: 'git', url: 'https://x/y.git', path: '.claude/agents/r.md' }, section: 'personal', confirm: true } });
  assert.deepEqual(importBody(emptyImportForm('project'), 'personal', { kind: 'agent' }), { error: 'Pick an agent in a project folder.' });
  // a skill import is unchanged (no kind)
  assert.equal('kind' in (importBody({ ...emptyImportForm('git'), url: 'https://x' }, 'personal') as any).body, false);
  assert.deepEqual(connectBody(lib(), { project: APP, machine: 'alpha', name: 'reviewer', section: 'personal', as: 'reviewer' }, { kind: 'agent' }),
    { kind: 'agent', project: APP, machine: 'alpha', name: 'reviewer', section: 'personal', expectHash: 'bh1' });
  assert.deepEqual(copyTakeBody('personal', 'reviewer', { projectId: APP, node: 'beta', dir: 'claude' }, true, 'agent'),
    { kind: 'agent', from: { type: 'project', project: APP, machine: 'beta', name: 'reviewer' }, section: 'personal', replace: true, confirm: true });
});

test('project agents: grouped per project and name, connect machines, import choices, nav', () => {
  const l = lib();
  const groups = projectAgentGroups(l, [
    { machine: 'alpha', project: APP, checkout: '/w/app', name: 'reviewer', description: 'Reviews', path: '/w/app/.claude/agents/reviewer.md', hash: 'h1' },
    { machine: 'beta', project: APP, checkout: '/b/app', name: 'reviewer', description: null, path: '/b/app/.claude/agents/reviewer.md', hash: 'h1', section: 'personal' },
    { machine: 'alpha', project: 'example.com/acme/tools', checkout: '/w/tools', name: 'helper', description: null, path: '/w/tools/.claude/agents/helper.md', hash: 'h2' },
  ]);
  assert.deepEqual(groups.map(g => [g.id, g.name, g.agents.map(a => a.name)]), [[APP, 'app', ['reviewer']], ['example.com/acme/tools', 'tools', ['helper']]]);
  const r = groups[0].agents[0];
  assert.equal(r.description, 'Reviews');
  assert.equal(r.section, 'personal');
  assert.deepEqual(agentConnectMachines(r), ['alpha', 'beta']);
  assert.equal(projectAgentSummary(r), 'in library (personal) · alpha, beta');
  assert.equal(projectAgentSummary(groups[1].agents[0]), 'in repo · alpha');
  assert.deepEqual(projectAgentImportChoices(groups[0].agents, () => 'app').map(c => c.label), ['reviewer · app on alpha (.claude/agents)', 'reviewer · app on beta (.claude/agents)']);
  assert.deepEqual(JSON.parse(projectAgentImportChoices(groups[0].agents)[0].value), { project: APP, machine: 'alpha', name: 'reviewer' });
  assert.deepEqual(navProjects(l.inProjects, groups), [{ id: APP, name: 'app', count: 2 }, { id: 'example.com/acme/tools', name: 'tools', count: 1 }]);
  assert.deepEqual(navProjects(l.inProjects, null), [{ id: APP, name: 'app', count: 1 }]);
});

test('agent editor: AGENT.md and longhall.json, save body, JSON check', () => {
  const read: AgentRead = { section: 'personal', name: 'reviewer', hash: 'H', meta: null, errors: [], rendered: {},
    files: [{ path: 'AGENT.md', encoding: 'utf8', content: '---\nname: reviewer\n---\nBody', size: 30 }] };
  assert.deepEqual(agentEditorFiles(read).map(f => [f.path, f.exists]), [['AGENT.md', true], ['longhall.json', false]]);
  assert.deepEqual(agentChangedPaths(read, { 'longhall.json': '  ' }), []);
  assert.deepEqual(agentChangedPaths(read, { 'AGENT.md': '---\nname: reviewer\n---\nBody' }), []);
  assert.deepEqual(agentSaveBody(read, { 'AGENT.md': 'new' }), { section: 'personal', name: 'reviewer', expectHash: 'H', files: [{ path: 'AGENT.md', content: 'new' }] });
  assert.deepEqual(agentSaveBody(read, { 'longhall.json': '{"codex":{"model":"m"}}' }).files.map(f => f.path), ['AGENT.md', 'longhall.json']);
  assert.equal(agentMetaError(''), null);
  assert.equal(agentMetaError('{"a":1}'), null);
  assert.match(agentMetaError('[1]')!, /JSON object/);
  assert.match(agentMetaError('{')!, /not valid JSON/);
});

test('rendered rows: a file per tool, or the reason a tool gets none', () => {
  const rows = renderedRows({ rendered: { claude: { file: 'reviewer.md', content: 'x' }, codex: { file: 'reviewer.toml', content: 'name = "reviewer"' }, antigravity: { error: '"review-agent" is a built-in Antigravity agent' } } }, lib().tools);
  assert.deepEqual(rows.map(r => [r.tool, r.file, r.error]), [['claude', 'reviewer.md', null], ['codex', 'reviewer.toml', null], ['antigravity', null, '"review-agent" is a built-in Antigravity agent']]);
  assert.equal(renderedRows({ rendered: {} }, [{ id: 'codex', label: 'Codex' }])[0].error, 'The hub did not render it for this tool.');
  assert.equal(renderedRows(null, [])[0].error, null);
});

test('readableNote: an agent binding note reads like a skill note', () => {
  const l = lib();
  assert.equal(readableNote(l, `bindings.json: b_app (agent personal/reviewer -> project ${APP}): not delivered`), 'agent reviewer -> app on alpha, beta: not delivered');
});
