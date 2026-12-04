// Armory > Library (0.23.0): the pure models the screen renders from. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkText, commitText, compareModel, initPreviewModel, matches, roleSkillTable, rolePlaceSummary, rolesUsingSkill, skillPlaceSummary,
  snapshotText, sourceModel, sourceNotesModel, readableNote, bindingText, isSourceNote, splitSections, toolSwitches, visibilityModel, whereGrid, itemStatus, itemKey, diffLine,
  type Binding, type LibraryData, type RoleSkillRef, type Visibility,
} from '../src/library.ts';

const ALL = ['claude', 'codex', 'antigravity'];
const bind = (id: string, section: string, kind: 'skill' | 'role', name: string, machines: string[], tools = ALL, target: any = { type: 'all' }): Binding => ({ id, item: { section, kind, name }, target, machines, tools });
const skill = (name: string, bindings: string[], extra: any = {}) => ({ name, description: `About ${name}`, hash: 'h', files: 1, bindings, copies: [], ...extra });

function lib(): LibraryData {
  return {
    sections: [
      { id: 'acme', title: 'acme', kind: 'team', node: 'alpha', path: '~/acme', errors: [], skills: [skill('code-review', ['b_cr'])], roles: [] },
      { id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/armory', errors: [],
        skills: [skill('release-notes', ['b_rn_all', 'b_rn_app']), skill('drafts', []), skill('notes', ['b_n'], { copies: [{ project: 'app', projectId: 'example.com/acme/app', node: 'alpha', dir: 'claude', state: 'same', git: 'clean' }] })],
        roles: [{ name: 'ops', title: 'Operations', description: 'Runs releases', model: null, effort: null, permissionMode: null, extends: null, skills: ['release-notes', 'acme/code-review', 'missing'], errors: [], bindings: ['b_ops'] }] },
    ],
    bindings: [
      bind('b_rn_all', 'personal', 'skill', 'release-notes', ['alpha']),
      bind('b_rn_app', 'personal', 'skill', 'release-notes', ['alpha', 'beta'], ['claude'], { type: 'project', project: 'example.com/acme/app', mode: 'link' }),
      bind('b_cr', 'acme', 'skill', 'code-review', ['alpha', 'beta'], ['claude', 'codex']),
      bind('b_n', 'personal', 'skill', 'notes', ['beta'], ['codex']),
      bind('b_ops', 'personal', 'role', 'ops', ['alpha', 'gamma']),
    ],
    inProjects: [], nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'offline' }],
    tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
    check: { ok: true, places: 6, count: 0, differences: [] }, loadErrors: [], projectsError: null,
    source: 'mappings', sourceReason: 'no-file', sourceNote: 'no bindings.json yet: the node mappings decide (Use bindings.json writes one with exactly the same result)',
    bindingsFile: { armory: 'personal', path: 'bindings.json', present: false, valid: null, errors: [], notes: [], records: null }, deployBlocked: null,
  };
}

test('sections: private first and apart, search over name and description', () => {
  const s = splitSections(lib().sections);
  assert.deepEqual(s.private.map(x => x.id), ['personal']);
  assert.deepEqual(s.shared.map(x => x.id), ['acme']);
  assert.equal(matches({ name: 'release-notes', description: 'Writes the changelog' }, 'CHANGELOG'), true);
  assert.equal(matches({ name: 'release-notes', description: null }, 'review'), false);
  assert.equal(matches({ name: 'x' }, '  '), true);
});

test('WHERE IT GOES: targets x machines, bound cells, a project covered by All projects', () => {
  const g = whereGrid(lib(), ['b_rn_all', 'b_rn_app']);
  assert.deepEqual(g.columns.map(c => [c.name, c.offline]), [['alpha', false], ['beta', true]]);
  assert.deepEqual(g.rows.map(r => r.label), ['All projects', 'app']);
  const [all, app] = g.rows;
  assert.equal(all.cells.alpha.bound, true); assert.equal(all.cells.beta.bound, false);
  assert.deepEqual(all.cells.alpha.tools, ALL);
  assert.equal(app.cells.alpha.bound, true); assert.equal(app.cells.alpha.covered, true, 'All projects already delivers on alpha');
  assert.equal(app.cells.beta.bound, true); assert.equal(app.cells.beta.covered, false);
  assert.deepEqual(app.cells.alpha.bindings, ['b_rn_app']);
  assert.equal(g.secondCopy, true);
  assert.equal(g.empty, false);
});

test('WHERE IT GOES: no bindings is empty; a machine missing from the hub list still gets a column', () => {
  assert.equal(whereGrid(lib(), []).empty, true);
  const g = whereGrid(lib(), ['b_ops']);
  assert.deepEqual(g.columns.map(c => c.name), ['alpha', 'beta', 'gamma']);
  assert.equal(g.rows[0].cells.gamma.bound, true);
  assert.equal(g.secondCopy, false);
  const covered = whereGrid({ ...lib(), bindings: [bind('a', 'personal', 'skill', 'x', ['beta']), bind('d', 'personal', 'skill', 'x', ['alpha'], ALL, { type: 'directories', globs: ['~/dev/app/**'] })] }, ['a', 'd']);
  assert.equal(covered.rows[1].label, '~/dev/app/**');
  assert.equal(covered.rows[1].cells.beta.covered, true);
  assert.equal(covered.rows[1].cells.beta.bound, false);
  assert.equal(covered.secondCopy, false, 'covered but not bound is no second copy');
});

test('TOOLS: a switch per hub tool, on where some binding delivers it', () => {
  const t = toolSwitches(lib(), ['b_cr']);
  assert.deepEqual(t.map(x => [x.id, x.on]), [['claude', true], ['codex', true], ['antigravity', false]]);
  assert.deepEqual(t[0].machines, ['alpha', 'beta']);
  assert.equal(t[0].label, 'Claude Code');
});

test('place summaries: machines, project targets, roles and project copies', () => {
  const l = lib();
  const [rn, drafts, notes] = l.sections[1].skills;
  assert.equal(skillPlaceSummary(l, 'personal', rn), 'alpha · app · 1 role');
  assert.equal(skillPlaceSummary(l, 'personal', drafts), 'not delivered');
  assert.equal(skillPlaceSummary(l, 'personal', notes), 'beta · also in 1 project');
  assert.equal(skillPlaceSummary(l, 'acme', l.sections[0].skills[0]), 'both machines · 1 role');
  assert.equal(rolePlaceSummary(l, l.sections[1].roles[0]), '3 skills · pick per session · on alpha, gamma');
});

test('roles: which roles use a skill', () => {
  const l = lib();
  assert.deepEqual(rolesUsingSkill(l, 'acme', 'code-review').map(r => r.role.name), ['ops']);
  assert.deepEqual(rolesUsingSkill(l, 'personal', 'drafts'), []);
});

const ref = (x: Partial<RoleSkillRef>): RoleSkillRef => ({ ref: 'personal/release-notes', name: 'release-notes', kind: 'library', section: 'personal', exists: true, status: 'with-role', alreadyOn: [], conflictOn: [], ...x });
const mach = (node: string, global: 'same' | 'differs' | null, project?: 'present' | 'absent' | 'no-checkout' | 'unknown') => ({ node, role: true, global, ...(project ? { project } : {}) });
function tableLib(bindings: string[], refs: RoleSkillRef[], errors: string[] = []) {
  const l = lib();
  l.nodes = [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }];
  l.bindings.push(bind('b_ops2', 'personal', 'role', 'ops', ['beta', 'alpha']));
  l.inProjects = [{ id: 'example.com/acme/app', name: 'app', skills: [] }];
  Object.assign(l.sections[1].roles[0], { bindings, skillRefs: refs, errors });
  return { l, role: l.sections[1].roles[0] };
}
const states = (t: ReturnType<typeof roleSkillTable>) => t.rows.map(r => [r.key, ...t.columns.map(c => r.cells[c.name].state)]);

test('role skills table: one column per machine the role is bound to, every machine when it is bound nowhere', () => {
  const bound = tableLib(['b_ops2'], []);
  const t = roleSkillTable(bound.l, 'personal', bound.role);
  assert.deepEqual(t.columns.map(c => c.name), ['alpha', 'beta']); assert.equal(t.bound, true);
  const one = tableLib(['b_ops'], []);
  assert.deepEqual(roleSkillTable(one.l, 'personal', one.role).columns.map(c => [c.name, c.status]), [['alpha', 'online'], ['gamma', null]]);
  const none = tableLib([], []);
  const n = roleSkillTable(none.l, 'personal', none.role);
  assert.deepEqual(n.columns.map(c => c.name), ['alpha', 'beta']); assert.equal(n.bound, false);
});

test('role skills table: on the machine, with the role and differs per machine, short texts with a title', () => {
  const { l, role } = tableLib(['b_ops2'], [
    ref({ status: 'loaded-once', alreadyOn: ['alpha', 'beta'], machines: [mach('alpha', 'same'), mach('beta', 'same')] }),
    ref({ ref: 'acme/code-review', name: 'code-review', section: 'acme', machines: [mach('alpha', null), mach('beta', null)] }),
    ref({ ref: 'personal/print', name: 'print', alreadyOn: ['alpha'], machines: [mach('alpha', 'same'), mach('beta', null)] }),
    ref({ ref: 'personal/drafts', name: 'drafts', status: 'conflict', conflictOn: ['beta'], machines: [mach('alpha', null), mach('beta', 'differs')] }),
  ]);
  const t = roleSkillTable(l, 'personal', role);
  assert.deepEqual(states(t), [
    ['personal/release-notes', 'on-machine', 'on-machine'],
    ['acme/code-review', 'with-role', 'with-role'],
    ['personal/print', 'on-machine', 'with-role'],
    ['personal/drafts', 'with-role', 'differs'],
  ]);
  const [rn, cr, , dr] = t.rows;
  assert.deepEqual([rn.name, rn.section, rn.repo, rn.copy, rn.error], ['release-notes', { kind: 'private', title: 'Private' }, null, false, null]);
  assert.deepEqual(cr.section, { kind: 'team', title: 'acme' });
  assert.equal(rn.cells.alpha.text, 'global'); assert.match(rn.cells.alpha.title, /already delivered to every project on alpha .*adds nothing/);
  assert.equal(cr.cells.beta.text, 'role'); assert.match(cr.cells.beta.title, /only sessions with this role get it/);
  assert.equal(dr.cells.beta.text, 'differs'); assert.match(dr.cells.beta.title, /keeps that version/);
});

test('role skills table: without per-machine data alreadyOn and conflictOn decide', () => {
  const { l, role } = tableLib(['b_ops2'], [ref({ alreadyOn: ['alpha'], conflictOn: ['beta'] })]);
  assert.deepEqual(states(roleSkillTable(l, 'personal', role)), [['personal/release-notes', 'on-machine', 'differs']]);
});

test('role skills table: repository skills, copies in the role and missing references', () => {
  const { l, role } = tableLib(['b_ops2'], [
    ref({ ref: 'repo:example.com/acme/app/app-guide', name: 'app-guide', kind: 'repo', section: undefined, project: 'example.com/acme/app', status: 'in-project', machines: [mach('alpha', null, 'present'), mach('beta', null, 'no-checkout')] }),
    ref({ ref: 'repo:example.com/acme/app/app-notes', name: 'app-notes', kind: 'repo', section: undefined, project: 'example.com/acme/app', status: 'in-project', machines: [mach('alpha', null, 'absent'), mach('beta', null, 'unknown')] }),
    ref({ ref: null, name: 'keeper', kind: 'copy', note: 'copy in role', machines: [mach('alpha', null), mach('beta', null)] }),
    ref({ ref: 'personal/ghost', name: 'ghost', exists: false, status: 'missing' }),
    ref({ ref: 'nowhere/thing', name: 'thing', section: 'nowhere', exists: false, status: 'missing' }),
  ], ['skills: personal/ghost: section personal has no skill ghost']);
  const t = roleSkillTable(l, 'personal', role);
  assert.deepEqual(states(t), [
    ['repo:example.com/acme/app/app-guide', 'with-role', 'unavailable'],
    ['repo:example.com/acme/app/app-notes', 'unavailable', 'unavailable'],
    ['personal/keeper', 'with-role', 'with-role'],
    ['personal/ghost', 'missing', 'missing'],
    ['nowhere/thing', 'missing', 'missing'],
  ]);
  const [guide, notes, keeper, ghost, thing] = t.rows;
  assert.equal(guide.repo, 'in repository app'); assert.equal(guide.section, null);
  assert.equal(guide.cells.beta.text, 'not available'); assert.match(guide.cells.beta.title, /app has no checkout on beta/);
  assert.match(notes.cells.alpha.title, /checkout of app on alpha has no skill app-notes/);
  assert.match(notes.cells.beta.title, /was not read/);
  assert.equal(keeper.copy, true); assert.equal(keeper.ref, null); assert.match(keeper.cells.alpha.title, /its own copy/);
  assert.equal(ghost.error, 'skills: personal/ghost: section personal has no skill ghost'); assert.equal(ghost.cells.alpha.text, 'missing');
  assert.match(thing.error!, /no section nowhere/);
});

test('role skills table: a hub without skillRefs resolves the role skills by name', () => {
  const l = lib();
  const t = roleSkillTable(l, 'personal', l.sections[1].roles[0]);
  assert.deepEqual(t.columns.map(c => c.name), ['alpha', 'gamma']);
  assert.deepEqual(states(t), [['release-notes', 'on-machine', 'with-role'], ['acme/code-review', 'on-machine', 'with-role'], ['missing', 'missing', 'missing']]);
  assert.match(t.rows[2].error!, /has no skill missing/);
});

test('source marker: node mappings with Use bindings.json, old agent, bindings.json, invalid file', () => {
  const m = sourceModel(lib());
  assert.equal(m.label, 'Source: node mappings'); assert.equal(m.canInit, true); assert.match(m.note!, /no bindings.json yet/);
  const old = sourceModel({ ...lib(), sourceReason: 'agent-too-old', sourceNote: 'the agent of the machine that holds personal does not read bindings.json (upgrade it to 0.23.0): the node mappings decide' });
  assert.equal(old.canInit, false); assert.match(old.initHidden!, /upgraded/); assert.match(old.note!, /upgrade it to 0.23.0/);
  const note = 'bindings.json: b_rn_app (skill personal/release-notes -> project example.com/acme/app): project targets are not delivered by this version';
  const on = sourceModel({ ...lib(), source: 'bindings', sourceReason: null, sourceNote: null, bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [note] } });
  assert.equal(on.label, 'Source: bindings.json in personal'); assert.equal(on.tone, 'ok'); assert.equal(on.canInit, false);
  assert.deepEqual(on.notes, ['skill release-notes -> app on alpha, beta: project targets are not delivered by this version'], 'no binding id');
  const bad = sourceModel({ ...lib(), source: 'bindings', sourceReason: null, deployBlocked: 'bindings.json in personal is invalid: skills and roles are not deployed until it is fixed', sourceNote: 'same',
    bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: false, errors: ['bindings.json: bindings[0] (b_rn_app): unknown machine "gamma"'], notes: [] } });
  assert.equal(bad.tone, 'bad'); assert.match(bad.blocked!, /invalid/); assert.equal(bad.note, null); assert.deepEqual(bad.errors, ['bindings.json: bindings[0] (skill release-notes -> app on alpha, beta): unknown machine "gamma"']);
  const older = sourceModel({ ...lib(), source: undefined, sourceReason: undefined, bindingsFile: undefined });
  assert.equal(older.label, 'Source: node mappings'); assert.equal(older.canInit, false);
});

test('bindings.json preview: confirm only without refusal and errors; differences counted', () => {
  const base = { armory: 'personal', path: 'bindings.json', content: '{}', bindings: lib().bindings, errors: [], mirror: [{ path: 'nodes/beta.json', skills: ['notes'], roles: [] }], notes: [], refused: null, written: false, commit: null,
    check: { mappings: { ok: true, places: 6, count: 0, differences: [] }, delivery: { ok: true, places: 6, count: 0, differences: [] } } };
  const ok = initPreviewModel(base);
  assert.equal(ok.canConfirm, true); assert.equal(ok.records, 5); assert.equal(ok.differenceCount, 0); assert.equal(ok.file, 'personal/bindings.json');
  assert.deepEqual(ok.mirror, ['nodes/beta.json: skills notes; roles none']);
  assert.equal(ok.lines[0].text, 'Same as the node mappings: 6 places, no differences');
  const diff = { node: 'beta', place: 'codex', name: 'notes', kind: 'missing' };
  const no = initPreviewModel({ ...base, refused: 'check.delivery is not ok', check: { ...base.check, delivery: { ok: false, places: 6, count: 1, differences: [diff] } } });
  assert.equal(no.canConfirm, false); assert.equal(no.differenceCount, 1); assert.equal(no.lines[1].text, 'Same delivery as today: 1 difference');
  assert.equal(diffLine(diff, lib()), 'missing: notes on beta (Codex)');
  assert.equal(initPreviewModel({ ...base, errors: ['x'] }).canConfirm, false);
  assert.equal(checkText({ ok: false, places: 3, count: 2, differences: [] }, 'X'), 'X: 2 differences');
  assert.match(commitText(null), /auto-commit is off/);
  assert.equal(commitText({ committed: true, head: '28ff493' }), 'Committed as 28ff493.');
});

test('item status is unknown without pending data', () => {
  assert.equal(itemStatus(null, 'personal', 'skill', 'notes'), null);
  assert.equal(itemStatus(new Set([itemKey('personal', 'skill', 'notes')]), 'personal', 'skill', 'notes'), 'waiting');
  assert.equal(itemStatus(new Set(), 'personal', 'skill', 'notes'), 'up-to-date');
});

function vis(): Visibility {
  const place = (node: string, tool: string, project: string | null, skills: Record<string, string> | null, state = 'ok', duplicates: string[] = []) =>
    ({ node, tool, project, projectName: project ? 'app' : null, state, reason: state === 'ok' ? null : 'offline', skills, duplicates });
  return {
    at: '2026-11-23T13:57:16.285Z',
    machines: [{ node: 'alpha', state: 'ok', reason: null }, { node: 'beta', state: 'offline', reason: 'offline since 12:00' }],
    projects: [{ id: 'example.com/acme/app', name: 'app' }], projectsError: null,
    places: [
      place('alpha', 'codex', null, { notes: 'a', drafts: 'b' }, 'ok', ['notes']), place('alpha', 'claude', null, { notes: 'a' }),
      place('alpha', 'claude', 'example.com/acme/app', { notes: 'a', local: 'c' }), place('alpha', 'codex', 'example.com/acme/app', null, 'missing'),
      place('beta', 'claude', null, null, 'offline'),
    ],
  };
}

test('visibility: per machine rows (outside projects first) x tools; offline machine has no rows', () => {
  const m = visibilityModel(vis());
  assert.equal(m[0].node, 'alpha');
  assert.deepEqual(m[0].tools, ['claude', 'codex']);
  assert.deepEqual(m[0].rows.map(r => r.label), ['Outside projects', 'app']);
  assert.equal(m[0].rows[0].cells.claude!.text, '1 skill');
  assert.equal(m[0].rows[0].cells.codex!.text, '2 skills');
  assert.deepEqual(m[0].rows[0].cells.codex!.duplicates, ['notes']);
  assert.equal(m[0].rows[1].cells.codex!.text, 'missing');
  assert.equal(m[1].stateText, 'offline'); assert.deepEqual(m[1].rows, []);
});

test('visibility compare: differences grouped by place, incomparable places named, snapshot text', () => {
  const v = vis();
  v.compare = { id: '20261123T135716Z', at: v.at, note: 'before', ok: false, count: 3,
    differences: [
      { node: 'alpha', tool: 'claude', project: null, name: 'drafts', kind: 'added', before: null, after: 'd' },
      { node: 'alpha', tool: 'claude', project: null, name: 'old', kind: 'removed', before: 'o', after: null },
      { node: 'alpha', tool: 'codex', project: 'example.com/acme/app', name: 'notes', kind: 'duplicate-added', before: null, after: 'a' },
    ],
    incomparable: [{ node: 'beta', tool: 'claude', project: null, before: 'ok', now: 'offline', reason: 'offline since 12:00' }] };
  const c = compareModel(v, lib())!;
  assert.equal(c.summary, '3 differences, 1 not comparable');
  assert.deepEqual(c.groups.map(g => g.place), ['alpha · Claude Code · Outside projects', 'alpha · Codex · app']);
  assert.deepEqual(c.groups[0].items.map(i => i.text), ['drafts: added', 'old: removed']);
  assert.equal(c.groups[1].items[0].text, 'notes: now seen twice');
  assert.equal(c.incomparable[0].text, 'beta · Claude Code · Outside projects: online then, offline now (offline since 12:00)');
  assert.equal(compareModel(vis()), null);
  const same = vis(); same.compare = { id: 'x', at: '', note: null, ok: true, count: 0, differences: [], incomparable: [] };
  assert.equal(compareModel(same)!.summary, 'Same skills everywhere as in the snapshot.');
  assert.equal(snapshotText({ id: 'x', at: '', note: null, places: 12, readable: 9, unavailable: [{ node: 'beta', state: 'offline', reason: null }] }), '9 of 12 places read, unavailable: beta (offline)');
});

test('notes: binding ids in words, a one-line summary over the source notes, source notes told apart', () => {
  const l = lib();
  const repo = 'bindings.json: b_rn_app (skill personal/release-notes -> project example.com/acme/app): mode "repo" keeps the skill as files in the project repository: a deploy never writes it, Longhall prepares a branch to merge on request';
  const ghost = 'bindings.json: b_1a2b3c4d (skill personal/notes -> project example.com/acme/ghost): unknown project (not in the projects registry) - nothing is delivered';
  assert.equal(bindingText(l, 'b_cr'), 'skill code-review -> all projects on alpha, beta');
  assert.equal(bindingText(l, 'b_nope'), null);
  assert.equal(readableNote(l, repo), 'skill release-notes -> app on alpha, beta: mode "repo" keeps the skill as files in the project repository: a deploy never writes it, Longhall prepares a branch to merge on request');
  assert.equal(readableNote(l, ghost), 'skill notes -> ghost: unknown project (not in the projects registry) - nothing is delivered', 'an unknown id: item and target from the note itself');
  assert.equal(readableNote(l, 'skill personal/notes has bindings (b_n): remove them in Armory > Library first'), 'skill personal/notes has bindings (skill notes -> all projects on beta): remove them in Armory > Library first');
  assert.equal(readableNote(l, 'refused: b_x1, b_n'), 'refused: a binding, skill notes -> all projects on beta');
  assert.equal(readableNote(l, 'a plain note about lib_b_x'), 'a plain note about lib_b_x');
  for (const n of [readableNote(l, repo), readableNote(l, ghost)]) assert.doesNotMatch(n, /\bb_\w+/);

  assert.deepEqual(sourceNotesModel(l), { summary: null, items: [] });
  const on = { ...l, source: 'bindings' as const, bindingsFile: { ...l.bindingsFile!, present: true, valid: true, notes: [repo, ghost, repo] } };
  const m = sourceNotesModel(on);
  assert.equal(m.summary, '2 notes');
  assert.equal(m.items.length, 2); assert.match(m.items[0], /^skill release-notes -> app on alpha, beta: mode "repo"/);
  assert.equal(sourceNotesModel({ ...on, bindingsFile: { ...on.bindingsFile, notes: [ghost] } }).summary, '1 note');

  assert.equal(isSourceNote(on, repo), true, 'the same text');
  assert.equal(isSourceNote(on, 'bindings.json: b_1a2b3c4d (skill personal/notes -> project example.com/acme/ghost): unknown project example.com/acme/ghost (not in the projects registry) - nothing is delivered'), true, 'the preview wording of a binding the source notes name');
  assert.equal(isSourceNote(on, 'bindings.json: b_cr (skill acme/code-review -> project example.com/acme/app): a role is picked per session'), false, 'a binding the source bar does not name');
  assert.equal(isSourceNote(on, 'project example.com/acme/app: print (Claude Code): Already delivered through All projects on that machine, so the project gets no second copy.'), false);
  assert.equal(isSourceNote(null, repo), false);
});

test('comparison with the old node mappings is information once bindings are the source', async () => {
  const { mappingsCompareText } = await import('../src/library.ts');
  assert.equal(mappingsCompareText({ ok: true, places: 12, count: 0, differences: [] } as any), 'Compared with the node mappings: 12 places, no differences');
  assert.equal(mappingsCompareText({ ok: false, places: 91, count: 35, differences: [] } as any), 'Differs from the old node mappings in 35 places. Expected after changes made in the library: the mappings are no longer the source.');
  assert.equal(mappingsCompareText({ ok: false, places: 5, count: 1, differences: [] } as any), 'Differs from the old node mappings in 1 place. Expected after changes made in the library: the mappings are no longer the source.');
});
