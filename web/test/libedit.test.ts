// Armory > Library editing (0.23.0, W2): the pure models behind the Library's controls. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refsToSkill, rolesUsingSkill, whereGrid, itemKey, itemStatus, type Binding, type LibraryData, type ProjectPlace } from '../src/library.ts';
import {
  acceptBody, acceptModel, addProjectOps, allowedTools, barText, bindingsBody, bindingsEditable, bindingsHash, cellModel, cellOps, changedPaths, connectBody,
  connectMachines, connectPreviewModel, deployBody, deployResultLines, deploySummary, drawerModel, editorFiles, emptyImportForm, importBody, importPreviewModel,
  isStale, itemLabel, itemRef, libKey, loudPlaces, machineImportChoices, modeOps, pendingChip, pendingKeys, placeChip, placeNotes, prepareBody, prepareModel, projectChoices,
  projectImportChoices, removeRowOps, repoPlaces, roleChoices, roleSkillsBody, rowMode, skillChoices, skillSaveBody, toolOps, toolSwitchModels,
  type ImportPreview, type Pending, type SkillRead,
} from '../src/libedit.ts';

const ALL = ['claude', 'codex', 'antigravity'];
const APP = 'example.com/acme/app';
const bind = (id: string, section: string, kind: 'skill' | 'role', name: string, machines: string[], tools = ALL, target: any = { type: 'all' }): Binding => ({ id, item: { section, kind, name }, target, machines, tools });
const skill = (name: string, bindings: string[]) => ({ name, description: `About ${name}`, hash: 'h', files: 1, bindings, copies: [] });
const place = (x: Partial<ProjectPlace>): ProjectPlace => ({ binding: 'b_app', project: APP, projectName: 'app', mode: 'link', section: 'personal', kind: 'skill', name: 'release-notes', tools: ALL, node: 'alpha', state: 'linked', reason: null, ...x });

function lib(): LibraryData {
  return {
    sections: [
      { id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/armory', errors: [],
        skills: [skill('release-notes', ['b_all', 'b_app']), skill('code-review', [])],
        roles: [{ name: 'ops', title: 'Operations', description: null, model: null, effort: null, permissionMode: null, extends: null, skills: ['copied'], errors: [], bindings: [],
          skillList: ['private/release-notes', 'repo:example.com/acme/app/app-guide'], settingsHash: 'rh1', skillRefs: [] }] },
      { id: 'acme', title: 'acme', kind: 'team', node: 'alpha', path: '~/acme', errors: [], skills: [skill('code-review', [])],
        roles: [{ name: 'review', title: null, description: null, model: null, effort: null, permissionMode: null, extends: null, skills: [], errors: [], bindings: [], skillList: ['personal/release-notes'], settingsHash: 'rh2' }] },
    ],
    bindings: [
      bind('b_all', 'personal', 'skill', 'release-notes', ['alpha']),
      bind('b_app', 'personal', 'skill', 'release-notes', ['alpha', 'beta'], ['claude'], { type: 'project', project: APP, mode: 'link' }),
    ],
    inProjects: [{ id: APP, name: 'app', skills: [{ name: 'app-guide', description: null, copies: [
      { node: 'alpha', dir: 'claude', hash: 'a', git: 'clean', link: null }, { node: 'alpha', dir: 'agents', hash: 'a', git: 'clean', link: 'claude' }, { node: 'beta', dir: 'agents', hash: 'b', git: 'clean', link: null },
    ] }] }],
    nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }],
    tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
    check: { ok: true, places: 4, count: 0, differences: [] }, loadErrors: [], projectsError: null,
    source: 'bindings', sourceReason: null, sourceNote: null,
    bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], hash: 'bh1' }, deployBlocked: null,
    projectPlaces: [
      place({ node: 'alpha', state: 'loaded once', reason: 'Already delivered through All projects on that machine, so the project gets no second copy.' }),
      place({ node: 'beta', state: 'conflict', reason: 'tracked in git' }),
    ],
  };
}

test('editing needs bindings.json: the line points to "Use bindings.json"; the hash comes from bindingsFile', () => {
  assert.deepEqual(bindingsEditable(lib()), { ok: true, note: null });
  assert.equal(bindingsHash(lib()), 'bh1');
  const m = { ...lib(), source: 'mappings' as const, sourceReason: 'no-file' as const, bindingsFile: { armory: 'personal', path: 'bindings.json', present: false, valid: null, errors: [], notes: [] } };
  const e = bindingsEditable(m);
  assert.equal(e.ok, false); assert.match(e.note!, /Use bindings.json/);
  assert.match(bindingsEditable({ ...m, sourceReason: 'agent-too-old' }).note!, /upgraded/);
  assert.equal(bindingsEditable({ ...lib(), source: undefined }).ok, false);
});

test('grid ops: tick and untick a cell, add a project row in each mode, switch mode, remove a row, a tool switch', () => {
  const l = lib();
  const item = itemRef('personal', 'skill', 'release-notes');
  const g = whereGrid(l, ['b_all', 'b_app']);
  const [all, app] = g.rows;
  assert.equal(app.project, APP); assert.deepEqual(app.ids, ['b_app']); assert.deepEqual(all.ids, ['b_all']);
  assert.deepEqual(cellOps(item, all, 'beta', true), [{ op: 'set', item, target: { type: 'all' }, machine: 'beta', on: true }]);
  assert.deepEqual(cellOps(item, app, 'alpha', false), [{ op: 'set', item, target: { type: 'project', project: APP }, machine: 'alpha', on: false }]);
  assert.deepEqual(cellOps(item, { type: 'directories' }, 'alpha', true), [], 'team mapping rows are not edited here');
  assert.deepEqual(addProjectOps(item, 'example.com/acme/web', 'repo', ['alpha', 'beta']), [
    { op: 'set', item, target: { type: 'project', project: 'example.com/acme/web', mode: 'repo' }, machine: 'alpha', on: true },
    { op: 'set', item, target: { type: 'project', project: 'example.com/acme/web', mode: 'repo' }, machine: 'beta', on: true },
  ]);
  assert.equal((addProjectOps(item, 'p', 'link', ['alpha'])[0] as any).target.mode, 'link');
  assert.deepEqual(modeOps(item, APP, 'repo'), [{ op: 'mode', item, project: APP, mode: 'repo' }]);
  assert.deepEqual(removeRowOps(app), [{ op: 'remove', id: 'b_app' }]);
  assert.deepEqual(toolOps(item, 'codex', false), [{ op: 'tool', item, tool: 'codex', on: false }]);
  assert.deepEqual(bindingsBody(l, toolOps(item, 'codex', true)), { expectHash: 'bh1', ops: [{ op: 'tool', item, tool: 'codex', on: true }] });
  assert.equal(rowMode(l, ['b_app']), 'link');
  assert.equal(rowMode({ bindings: [...l.bindings, bind('b_r', 'personal', 'skill', 'release-notes', ['beta'], ALL, { type: 'project', project: APP, mode: 'repo' })] }, ['b_app', 'b_r']), 'mixed');
  assert.deepEqual(projectChoices([{ id: 'example.com/acme/web', name: 'web' }, { id: APP, name: 'app' }], g.rows), [{ id: 'example.com/acme/web', name: 'web' }]);
});

test('cells: covered by All projects, place chips, accessible names, conflicts readable without hovering', () => {
  const l = lib();
  const item = itemRef('personal', 'skill', 'release-notes');
  const g = whereGrid(l, ['b_all', 'b_app']);
  const [all, app] = g.rows;
  const a = cellModel(l, item, app, 'alpha', app.cells.alpha, true);
  assert.equal(a.state, 'bound'); assert.equal(a.covered, true); assert.equal(a.editable, true);
  assert.deepEqual(a.chips.map(c => [c.label, c.tone]), [['loaded once', 'info']]);
  assert.equal(a.label, 'app on alpha: ticked, loaded once');
  const b = cellModel(l, item, app, 'beta', app.cells.beta, true);
  assert.equal(b.chips[0].loud, true); assert.equal(b.chips[0].reason, 'tracked in git');
  assert.equal(b.label, 'app on beta: ticked, conflict');
  const c = cellModel(l, item, all, 'beta', all.cells.beta, false);
  assert.equal(c.editable, false); assert.equal(c.label, 'All projects on beta: not ticked'); assert.equal(c.state, 'none');
  assert.deepEqual(loudPlaces(l, 'personal', 'release-notes').map(x => x.text), ['app on beta: conflict (tracked in git)']);
  assert.deepEqual(placeChip(place({ state: 'branch ready', mode: 'repo' })).tone, 'info');
});

test('tools: allowed by longhall.json, last tool locked, nothing bound locks all, mappings lock all', () => {
  assert.deepEqual(allowedTools({ tools: { only: ['claude'] } }), ['claude']);
  assert.deepEqual(allowedTools({ tools: { except: ['codex'] } }), ['claude', 'antigravity']);
  assert.deepEqual(allowedTools(null), ALL);
  const sw = [{ id: 'claude', label: 'Claude Code', on: true, machines: ['alpha'] }, { id: 'codex', label: 'Codex', on: false, machines: [] }, { id: 'antigravity', label: 'Antigravity', on: false, machines: [] }];
  const m = toolSwitchModels(sw, ['claude', 'antigravity'], true);
  assert.deepEqual(m.map(x => [x.id, x.disabled]), [['claude', true], ['codex', true], ['antigravity', false]]);
  assert.match(m[0].why, /only tool/); assert.match(m[1].why, /leaves Codex out/);
  assert.ok(toolSwitchModels(sw, null, false).every(x => x.disabled));
  assert.ok(toolSwitchModels(sw, null, true, false).every(x => x.disabled));
});

test('roles: references to a skill (private alias), Add to role, Add skill with project skills, the body with settingsHash', () => {
  const l = lib();
  const [ops] = l.sections[0].roles; const [review] = l.sections[1].roles;
  assert.deepEqual(refsToSkill(l, ops, 'personal', 'release-notes'), ['private/release-notes']);
  assert.deepEqual(refsToSkill(l, review, 'personal', 'release-notes'), ['personal/release-notes']);
  assert.deepEqual(rolesUsingSkill(l, 'personal', 'release-notes').map(r => [r.role.name, r.refs]), [['ops', ['private/release-notes']], ['review', ['personal/release-notes']]]);
  assert.deepEqual(rolesUsingSkill(l, 'personal', 'copied').map(r => [r.role.name, r.copy]), [['ops', true]]);
  assert.deepEqual(roleChoices(l, 'personal', 'code-review').map(c => c.value), ['personal/ops', 'acme/review']);
  assert.deepEqual(roleChoices(l, 'personal', 'release-notes'), []);
  assert.deepEqual(skillChoices(l, ops).map(c => c.value), ['personal/code-review', 'acme/code-review']);
  assert.deepEqual(skillChoices(l, review).map(c => [c.value, c.group]), [['personal/code-review', 'library'], ['acme/code-review', 'library'], ['repo:example.com/acme/app/app-guide', 'project']]);
  assert.deepEqual(roleSkillsBody('personal', ops, { remove: ['private/release-notes'] }), { section: 'personal', role: 'ops', remove: ['private/release-notes'], expectHash: 'rh1' });
  assert.deepEqual(roleSkillsBody('acme', review, { add: ['repo:example.com/acme/app/app-guide'] }), { section: 'acme', role: 'review', add: ['repo:example.com/acme/app/app-guide'], expectHash: 'rh2' });
});

function pending(): Pending {
  return {
    at: '2026-11-23T15:21:02.175Z', count: 3, hash: 'ph1', source: 'bindings', blocked: null,
    items: [
      { key: 'alpha|skill:release-notes', node: 'alpha', item: 'skill:release-notes', kind: 'skill', tool: 'claude', action: 'create', path: '~/.claude/skills/release-notes', libraryKey: 'skill:personal/release-notes' },
      { key: 'beta|dir:roles/ops', node: 'beta', item: 'dir:roles/ops', kind: 'dir', tool: 'claude', action: 'update', path: '~/state/roles/ops', libraryKey: 'role:personal/ops' },
      { key: `alpha|project:${APP}|.claude/skills/release-notes|main`, node: 'alpha', item: `project:${APP}|.claude/skills/release-notes|main`, kind: 'library-project', tool: 'claude', action: 'delete', path: '~/dev/app/.claude/skills/release-notes', libraryKey: 'skill:personal/release-notes' },
    ],
    keys: [{ key: 'role:personal/ops', count: 1, nodes: ['beta'], actions: ['update'] }, { key: 'skill:personal/release-notes', count: 2, nodes: ['alpha'], actions: ['create', 'delete'] }],
    nodes: [
      { node: 'alpha', state: 'ok', count: 2, reason: null, notes: ['project note'] }, { node: 'beta', state: 'ok', count: 1, reason: null, notes: [] },
      { node: 'gamma', state: 'offline', count: 0, reason: 'gamma is offline: what a deploy would change there is not known, and it is not deployed', notes: [] },
      { node: 'delta', state: 'error', count: 0, reason: 'delta could not be previewed: boom', notes: [] },
    ],
    branches: [{ binding: 'b_r', project: APP, projectName: 'app', node: 'alpha', section: 'personal', name: 'code-review', libraryKey: 'skill:personal/code-review', state: 'not in repo', reason: 'no .library.json entry in origin/main yet', path: '~/dev/app' }],
    notes: ['gamma is offline: what a deploy would change there is not known, and it is not deployed', 'another hub note'],
  };
}

test('pending: dots, chips, bar, drawer grouped by machine with skipped machines, branches and notes', () => {
  const p = pending();
  assert.equal(libKey('personal', 'skill', 'release-notes'), itemKey('personal', 'skill', 'release-notes'));
  const dots = pendingKeys(p)!;
  assert.equal(itemStatus(dots, 'personal', 'skill', 'release-notes'), 'waiting');
  assert.equal(itemStatus(dots, 'personal', 'skill', 'code-review'), 'up-to-date', 'a branch to prepare is not a deploy');
  assert.equal(pendingKeys(null), null);
  assert.deepEqual(pendingChip(p, 'skill:personal/release-notes'), { waiting: true, text: 'waiting for deploy', title: '2 changes on alpha' });
  assert.equal(pendingChip(p, 'skill:personal/code-review')!.text, 'up to date');
  assert.equal(pendingChip(null, 'x'), null);
  assert.equal(barText(p), '3 changes waiting for deploy');
  assert.equal(barText({ ...p, count: 0 }), null);
  assert.equal(barText({ ...p, count: 0, blocked: 'bindings.json in personal is invalid' }), 'Nothing can be deployed now');
  const d = drawerModel(p);
  assert.deepEqual(d.machines.map(m => [m.node, m.count, m.items.map(i => i.text)]), [
    ['alpha', 2, ['add skill release-notes (Claude Code)', 'remove skill release-notes in app (.claude/skills)']],
    ['beta', 1, ['update role ops']],
  ]);
  assert.deepEqual(d.machines[0].notes, ['project note']);
  assert.deepEqual(d.skipped.map(s => s.text), ['gamma: offline (gamma is offline: what a deploy would change there is not known, and it is not deployed)', 'delta: not previewed (delta could not be previewed: boom)']);
  assert.deepEqual(d.branches.map(b => b.text), ['code-review -> app on alpha: not in repo']);
  assert.deepEqual(d.notes, ['another hub note'], 'the offline note is shown once, with the machine');
  assert.equal(d.canDeploy, true);
  assert.equal(drawerModel({ ...p, blocked: 'x' }).canDeploy, false);
  assert.deepEqual(deployBody(p), { confirm: true, expectHash: 'ph1' });
  assert.equal(itemLabel({ item: 'codex-skill:notes', kind: 'skill', tool: 'codex', action: 'update' }), 'update skill notes (Codex)');
  assert.equal(itemLabel({ item: 'mcp:claude:search', kind: 'mcp', tool: 'claude', action: 'unmanage' }), 'stop managing MCP server search (Claude Code)');
});

test('deploy results: per machine, a failure with its error, skipped machines', () => {
  const r = { ok: false, hash: 'ph1', count: 3, branches: [], notes: [],
    results: [{ node: 'alpha', ok: true, applied: 2, error: null, backupDir: null, changes: [], notes: [] }, { node: 'beta', ok: false, applied: 0, error: 'EACCES: permission denied', backupDir: null, changes: [], notes: [] }],
    skipped: [{ node: 'gamma', state: 'offline', reason: 'gamma is offline' }] };
  assert.deepEqual(deployResultLines(r).map(l => [l.ok, l.text]), [[true, 'alpha: 2 changes applied'], [false, 'beta: failed: EACCES: permission denied'], [false, 'gamma: not deployed (offline): gamma is offline']]);
  assert.equal(deploySummary(r), 'Deployed with problems: 1 of 2 machines failed.');
  assert.equal(deploySummary({ ...r, ok: true }), 'Deployed to 2 machines.');
  assert.equal(deploySummary({ ...r, results: [] }), 'Nothing to deploy.');
});

test('import: bodies from the three sources, form errors, choices', () => {
  const pick = JSON.stringify({ project: APP, machine: 'alpha', dir: 'claude', name: 'app-guide' });
  assert.deepEqual(importBody({ ...emptyImportForm('project'), pick }, 'personal'), { body: { from: { type: 'project', project: APP, machine: 'alpha', dir: 'claude', name: 'app-guide' }, section: 'personal' } });
  const node = JSON.stringify({ machine: 'beta', tool: 'codex', name: 'notes' });
  assert.deepEqual(importBody({ ...emptyImportForm('node'), pick: node, name: 'beta-notes' }, 'personal', { confirm: true }),
    { body: { from: { type: 'node', machine: 'beta', tool: 'codex', name: 'notes' }, section: 'personal', name: 'beta-notes', confirm: true } });
  assert.deepEqual(importBody({ ...emptyImportForm('git'), url: ' https://example.com/acme/skills.git ', ref: 'v1', path: '/skills/release-notes/' }, 'acme', { confirm: true, replace: true }),
    { body: { from: { type: 'git', url: 'https://example.com/acme/skills.git', ref: 'v1', path: 'skills/release-notes' }, section: 'acme', replace: true, confirm: true } });
  assert.match((importBody(emptyImportForm('git'), 'acme') as any).error, /repository URL/);
  assert.match((importBody(emptyImportForm('node'), 'acme') as any).error, /on a machine/);
  assert.match((importBody({ ...emptyImportForm('git'), url: 'https://x', name: '../x' }, 'acme') as any).error, /letters, digits/);
  assert.deepEqual(projectImportChoices(lib()).map(c => c.label), ['app-guide · app on alpha (.claude/skills)', 'app-guide · app on beta (.agents/skills)']);
  const inv = { nodes: { alpha: { skills: [{ name: 'own', scope: 'global', managed: false }, { name: 'delivered', scope: 'global', managed: true }, { name: 'proj', scope: 'project' }], tools: { codex: { skills: [{ name: 'cx', managed: false }, { name: 'sys', builtin: true }] } } } } };
  assert.deepEqual(machineImportChoices(inv).map(c => c.label), ['own · Claude Code on alpha', 'cx · Codex on alpha']);
});

test('import preview: licence warning, existing skill needs replace, refusal blocks confirm', () => {
  const base: ImportPreview = { dryRun: true, written: false, section: 'personal', name: 'release-notes', from: {}, description: null,
    files: [{ path: 'LICENSE', size: 44, encoding: 'utf8' }, { path: 'SKILL.md', size: 2048, encoding: 'utf8' }, { path: 'logo.png', size: 3000, encoding: 'base64' }], count: 3, bytes: 5092, hash: 'e52e863f0123456789',
    exists: false, same: false, diff: null, licence: { files: ['LICENSE'], kinds: ['other'], kind: 'other', warning: 'LICENSE is not clearly MIT, Apache-2.0 or BSD: read the terms before importing and sharing this skill' },
    source: {}, refused: null, notes: ['longhall.json: Longhall\'s own metadata file - not imported'] };
  const m = importPreviewModel(base, false);
  assert.equal(m.summary, '3 files, 5.0 KB, hash e52e863f0123');
  assert.match(m.licence!, /not clearly MIT/); assert.equal(m.canConfirm, true); assert.equal(m.confirmLabel, 'Import into personal');
  assert.deepEqual(m.files.map(f => [f.path, f.size, f.binary]), [['LICENSE', '44 B', false], ['SKILL.md', '2.0 KB', false], ['logo.png', '2.9 KB', true]]);
  const ex = { ...base, exists: true, diff: { added: ['guide.md'], removed: [], changed: ['SKILL.md'] }, refused: 'personal already has a skill release-notes with other files: import it under another name, or replace it' };
  const no = importPreviewModel(ex, false);
  assert.equal(no.canConfirm, false); assert.equal(no.needsReplace, true); assert.match(no.existing!, /changed SKILL.md; added guide.md/);
  const yes = importPreviewModel(ex, true);
  assert.equal(yes.canConfirm, true); assert.equal(yes.confirmLabel, 'Replace release-notes in personal');
  assert.equal(importPreviewModel({ ...base, refused: 'no SKILL.md in the folder' }, true).canConfirm, false);
  assert.match(importPreviewModel({ ...base, exists: true, same: true }, false).existing!, /same release-notes already/);
});

test('connect: body with the bindings hash, preview with the binding and next step, machines with a real folder', () => {
  const l = lib();
  assert.deepEqual(connectBody(l, { project: APP, machine: 'alpha', name: 'app-guide', section: 'personal', as: 'app-guide' }), { project: APP, machine: 'alpha', name: 'app-guide', section: 'personal', expectHash: 'bh1' });
  assert.deepEqual(connectBody(l, { project: APP, machine: 'alpha', name: 'app-guide', section: 'personal', as: 'guide' }, { confirm: true }), { project: APP, machine: 'alpha', name: 'app-guide', section: 'personal', as: 'guide', expectHash: 'bh1', confirm: true });
  assert.deepEqual(connectMachines(l.inProjects[0].skills[0].copies), ['alpha']);
  const imp: ImportPreview = { dryRun: true, written: false, section: 'personal', name: 'app-guide', from: {}, description: null, files: [{ path: 'SKILL.md', size: 10, encoding: 'utf8' }], count: 1, bytes: 10, hash: 'h', exists: false, same: false, diff: null,
    licence: { files: [], kinds: [], kind: 'none', warning: 'no licence file in the folder: make sure you may copy and share this skill before importing it' }, source: {}, refused: null, notes: [] };
  const c = connectPreviewModel({ dryRun: true, written: false, import: imp, refused: null, next: 'the repository copy has no .library.json entry yet',
    binding: { op: {}, result: null, record: bind('b_new', 'personal', 'skill', 'app-guide', ['alpha'], ALL, { type: 'project', project: APP, mode: 'repo' }) } }, false);
  assert.equal(c.binding, `personal/app-guide -> ${APP} (in repo) on alpha, Claude Code, Codex, Antigravity`);
  assert.match(c.licence!, /no licence file/); assert.equal(c.canConfirm, true);
  assert.equal(connectPreviewModel({ dryRun: true, written: false, import: imp, refused: 'refused', next: null, binding: { op: {}, result: null, record: null } }, false).canConfirm, false);
});

test('repository places: prepare and accept choices, bodies, previews and the instruction', () => {
  const l = { projectPlaces: [
    place({ mode: 'repo', node: 'alpha', state: 'library newer', reason: 'the library changed: prepare a branch to update the repository' }),
    place({ mode: 'repo', node: 'beta', state: 'changed in repo', reason: 'the skill in the working tree differs from what .library.json records: accept it into the library, or commit and merge it first' }),
    place({ mode: 'repo', node: 'gamma', state: 'branch ready', reason: 'branch longhall/library-1 is ready to merge', repo: { path: '~/dev/app', base: 'origin/main', baseCommit: 'c', branch: { branch: 'longhall/library-1', worktree: '~/dev/app/.longhall-worktrees/library-1', commit: 'abc', merged: false } } }),
    place({ mode: 'link', node: 'alpha' }),
  ] };
  const r = repoPlaces(l, 'personal', 'release-notes');
  assert.deepEqual(r.map(x => [x.row.node, x.canPrepare, x.canAccept, x.acceptFrom]), [['alpha', true, false, 'default'], ['beta', true, true, 'worktree'], ['gamma', false, false, 'default']]);
  assert.equal(r[2].branch!.branch, 'longhall/library-1');
  assert.deepEqual(prepareBody(APP, 'alpha', ['release-notes']), { project: APP, machine: 'alpha', skills: ['release-notes'] });
  assert.deepEqual(prepareBody(APP, 'alpha', ['release-notes'], true), { project: APP, machine: 'alpha', skills: ['release-notes'], confirm: true });
  assert.deepEqual(prepareBody(APP, 'alpha', ['release-notes'], true, 'longhall/library-20261123-565e92'), { project: APP, machine: 'alpha', skills: ['release-notes'], branch: 'longhall/library-20261123-565e92', confirm: true }, 'the confirm names the previewed branch');
  assert.deepEqual(prepareBody(APP, 'alpha', ['release-notes'], false, 'longhall/library-20261123-565e92'), { project: APP, machine: 'alpha', skills: ['release-notes'] }, 'a preview never names a branch');
  assert.deepEqual(acceptBody(APP, 'beta', 'personal', 'release-notes', 'worktree', true), { project: APP, machine: 'beta', name: 'release-notes', section: 'personal', from: 'worktree', confirm: true });
  const pv = { project: APP, projectName: 'app', machine: 'alpha', path: '~/dev/app', dryRun: true, refused: null, detail: null, branch: 'longhall/library-1', worktree: '~/dev/app/.longhall-worktrees/library-1', base: 'origin/main', baseCommit: '0123456789abcdef',
    skills: [{ name: 'release-notes', section: 'personal', hash: 'h', files: 2, change: 'add', added: ['SKILL.md', 'template.md'], removed: [], changed: [] }], written: false };
  const m = prepareModel(pv);
  assert.equal(m.where, 'app on alpha (~/dev/app)'); assert.equal(m.base, 'origin/main (0123456789ab)');
  assert.deepEqual(m.skills.map(s => [s.text, s.files]), [['release-notes (personal): added to the repository', 'added SKILL.md, template.md']]);
  assert.equal(m.canConfirm, true);
  assert.equal(prepareModel({ ...pv, refused: 'the branch already exists', detail: 'the branch main already exists in ~/dev/app' }).refused, 'the branch already exists: the branch main already exists in ~/dev/app');
  assert.equal(prepareModel({ ...pv, skills: [{ ...pv.skills[0], change: 'none' }] }).canConfirm, false);
  assert.equal(prepareModel({ ...pv, dryRun: false, written: true, commit: 'abc', instruction: 'Longhall prepared a branch' }).instruction, 'Longhall prepared a branch');
  const a = acceptModel({ project: APP, projectName: 'app', machine: 'beta', name: 'release-notes', section: 'personal', from: 'worktree', path: '~/dev/app', base: null, hash: 'x', libraryHash: 'y', same: false, added: ['extra.md'], removed: [], changed: ['SKILL.md'], written: false, commit: null });
  assert.equal(a.from, 'the working tree of ~/dev/app on beta');
  assert.equal(a.diff, 'From the library skill to the repository copy: changed SKILL.md; added extra.md.');
  assert.equal(a.canConfirm, true);
});

test('SKILL.md editor: files listed (binary and large not editable), save body keeps every file and longhall.json out', () => {
  const read: SkillRead = { section: 'personal', kind: 'personal', name: 'release-notes', description: null, hash: 'sh1', libraryHash: 'lh1', meta: null, metaError: null, source: null,
    files: [
      { path: 'longhall.json', encoding: 'utf8', content: '{}', size: 2 }, { path: 'SKILL.md', encoding: 'utf8', content: 'old', size: 3 },
      { path: 'run.sh', encoding: 'utf8', content: 'echo', size: 4, mode: 493 }, { path: 'a/logo.png', encoding: 'base64', content: 'AAAA', size: 3 },
      { path: 'big.md', encoding: 'utf8', content: 'x', size: 300 * 1024 },
    ] };
  assert.deepEqual(editorFiles(read.files).map(f => [f.path, f.editable]), [['SKILL.md', true], ['a/logo.png', false], ['big.md', false], ['run.sh', true]]);
  assert.match(editorFiles(read.files)[1].why!, /binary/);
  assert.deepEqual(changedPaths(read, { 'SKILL.md': 'old' }), []);
  assert.deepEqual(changedPaths(read, { 'SKILL.md': 'new' }), ['SKILL.md']);
  assert.deepEqual(skillSaveBody(read, { 'SKILL.md': 'new' }), { section: 'personal', name: 'release-notes', expectHash: 'sh1', files: [
    { path: 'SKILL.md', content: 'new' }, { path: 'run.sh', content: 'echo', mode: 493 }, { path: 'a/logo.png', content: 'AAAA', encoding: 'base64' }, { path: 'big.md', content: 'x' },
  ] });
  assert.equal(isStale({ status: 409, code: 'STALE' }), true);
  assert.equal(isStale({ status: 409, code: 'NO_BINDINGS' }), false);
});

test('place notes: every note of a project place is kept, a loaded once place included; loud reasons not repeated', () => {
  const LOADED = 'Already delivered through All projects on that machine, so the project gets no second copy.';
  const HAND = '~/dev/app/.claude/skills/release-notes exists and was made by hand: Longhall leaves it as it is';
  const l = { ...lib(), projectPlaces: [
    place({ node: 'alpha', state: 'loaded once', reason: LOADED, notes: [HAND] }),
    place({ node: 'beta', state: 'loaded once', reason: `${LOADED} ${HAND}` }),
    place({ binding: 'b_c', node: 'alpha', state: 'conflict', reason: 'exists and is not managed by Longhall', notes: ['exists and is not managed by Longhall'],
      places: [{ key: 'k', dir: '.claude/skills', worktree: 'main', path: '~/dev/app/.claude/skills/release-notes', state: 'conflict', reason: 'exists and is not managed by Longhall', notes: ['a folder note'] }] }),
    place({ binding: 'b_l', node: 'beta', state: 'linked', reason: null, places: [{ key: 'k2', dir: '.claude/skills', worktree: 'main', path: 'p', state: 'none', reason: 'linked and up to date' }] }),
    place({ binding: 'b_r', mode: 'repo', node: 'alpha', state: 'in sync', reason: 'the default branch has the library version', repo: { path: '~/dev/app', base: 'origin/main', baseCommit: 'x', notes: ['git fetch origin failed: offline - the status uses what is known locally'] } }),
    place({ name: 'other', notes: ['not this skill'] }),
    place({ binding: 'b_n', node: 'gamma', state: 'loaded once', reason: LOADED, note: 'a row note' }),
    place({ binding: 'b_m', node: 'gamma', state: 'loaded once', reason: LOADED, note: 'joined', places: [{ key: 'k3', dir: '.claude/skills', worktree: 'main', path: 'p', state: 'skipped', reason: LOADED, notes: ['joined'] }] }),
  ] };
  assert.deepEqual(placeNotes(l, 'personal', 'release-notes').map(n => n.text), [
    `app on alpha: ${HAND}`,
    `app on beta: ${LOADED} ${HAND}`,
    'app on alpha: a folder note',
    'app on alpha: git fetch origin failed: offline - the status uses what is known locally',
    'app on gamma: a row note',
    'app on gamma: joined',
  ]);
  assert.equal(new Set(placeNotes(l, 'personal', 'release-notes').map(n => n.key)).size, 6, 'keys are unique');
  assert.deepEqual(placeNotes({ ...lib(), projectPlaces: [place({ state: 'loaded once', reason: LOADED })] }, 'personal', 'release-notes'), [], 'the usual loaded once line is the grid note');
});

test('drawer and deploy result: notes only about bindings.json stay in the source bar, the rest is readable', () => {
  const SRC = 'bindings.json: b_app (skill personal/release-notes -> project example.com/acme/app): project targets in mode "repo" are not delivered by this version';
  const OTHER = 'bindings.json: b_all (skill personal/release-notes -> project example.com/acme/web): something else';
  const HELD = 'project example.com/acme/app: release-notes (Claude Code): Already delivered through All projects on that machine, so the project gets no second copy.';
  const l = { ...lib(), bindingsFile: { ...lib().bindingsFile!, notes: [SRC] } };
  const p = { ...pending(), nodes: pending().nodes.map(n => n.node === 'alpha' ? { ...n, notes: [SRC, HELD, OTHER] } : n), notes: [...pending().notes, SRC] };
  const d = drawerModel(p, l);
  assert.deepEqual(d.machines[0].notes, [HELD, 'skill release-notes -> web on alpha: something else']);
  assert.deepEqual(d.notes, ['another hub note']);
  assert.ok(drawerModel(p).machines[0].notes.includes(SRC), 'without the library nothing is dropped');
  const r = { ok: true, hash: 'ph1', count: 1, branches: [], notes: [], skipped: [],
    results: [{ node: 'alpha', ok: true, applied: 1, error: null, backupDir: null, changes: [], notes: [SRC, HELD, SRC] }] };
  assert.deepEqual(deployResultLines(r, l)[0].notes, [HELD]);
});
