// bindings.json (0.23.0), pure: the records derived from the node mappings drive the deploy with exactly the same
// result; a bound team skill is delivered once; a bound team role is a session role; project targets are kept and
// not delivered; every validation error; the rollback mirror; the library's source and both check variants; the
// skill visibility per machine, tool and project and its comparison. Armories are parsed from in-memory trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, bindingsErrors, LoadedArmory, TreeFile, Binding, PROJECT_TARGET_NOTE } from '../../agent/src/armory/model.mjs';
import { buildLibrary, deriveBindings, expandBindings, desiredPlaces, compareBindings, deliveryPlaces, mirrorEdits, bindingsText, newBindingId, BindingsSource } from '../src/armory/library.mjs';
import { buildVisibility, compareVisibility, visibilityId } from '../src/armory/visibility.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const NODES = ['alpha', 'beta'];

const personal = (extra: TreeFile[] = []) => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: NODES })),
  file('rules/common.md', '# Rules\n'),
  skill('all-skill'), skill('list-skill'), skill('codex-free'), skill('alpha-only'), skill('synced'),
  file('skills/codex-free/longhall.json', JSON.stringify({ tools: { except: ['codex'] } })),
  // "*" = every skill and (no roles key) every role
  file('nodes/alpha.json', JSON.stringify({ skills: '*' })),
  // an explicit list, a role list and a tool switched off for skills
  file('nodes/beta.json', JSON.stringify({ skills: ['list-skill', 'codex-free'], roles: ['ops'], tools: { antigravity: { skills: false } } }, null, 2) + '\n'),
  file('roles/ops/ROLE.md', 'Run operations.'),
  file('roles/ops/longhall.json', JSON.stringify({ title: 'Ops', model: 'opus' })),
  file('roles/review/ROLE.md', 'Review changes.'),
  file('policies/guards/no-rm.json', JSON.stringify({ event: 'PreToolUse', matcher: 'Bash', script: 'no-rm.mjs' })),
  file('policies/guards/no-rm.mjs', 'process.exit(0)\n'),
  ...extra,
]);
const acme = () => load('acme', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
  file('rules/common.md', 'Acme: run the linter.\n'),
  skill('team-skill'), skill('other-team-skill'),
  file('roles/team-role/ROLE.md', 'Release the app.'),
  file('nodes/alpha.json', JSON.stringify({ directories: ['~/dev/acme/**'] })),
  file('nodes/beta.json', JSON.stringify({ directories: ['~/dev/acme/**'] })),
]);
const corp = () => load('corp', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'corp', kind: 'team', nodes: [] })),
  skill('corp-skill'),
  file('nodes/alpha.json', JSON.stringify({ global: true })),
]);
const all = () => [personal(), acme(), corp()];
// skills and roles are sets for the agent: the mappings list them in the order of nodes/<node>.json, the bindings by name
const byName = (xs: any[]) => [...xs].sort((x, y) => x.name.localeCompare(y.name));
const without = (d: any) => ({
  ...d, notes: [], skills: byName(d.skills), codexSkills: byName(d.codexSkills),
  // 0.27.0: agents are compared on their own (bindings give a list, maybe empty; the node mappings none)
  tools: Object.fromEntries(Object.entries<any>(d.tools).map(([t, { agents, ...x }]) => [t, { ...x, skills: byName(x.skills) }])),
  dirs: [...d.dirs].sort((x: any, y: any) => x.rel.localeCompare(y.rel)),
});
const desiredOf = (armories: LoadedArmory[], bindings?: Binding[] | null) => Object.fromEntries(NODES.map(n => [n, computeDesired(n, armories, { bindings })]));

test('init derivation: zero differences for "*", a list, a tool exclusion, roles, a global team and a team mapped to directories', () => {
  const armories = all();
  const derived = deriveBindings(armories, NODES);
  const of = (name: string) => derived.filter(b => b.item.name === name);
  assert.deepEqual(of('codex-free').map(b => [b.machines, b.tools]).sort(), [[['alpha'], ['claude', 'antigravity']], [['beta'], ['claude']]]);
  assert.deepEqual(of('alpha-only').map(b => b.machines), [['alpha']]);
  assert.deepEqual(of('ops').map(b => b.machines), [['alpha', 'beta']]);
  assert.deepEqual(of('review').map(b => b.machines), [['alpha']]);
  assert.deepEqual(of('team-skill')[0].target, { type: 'directories', globs: ['~/dev/acme/**'] });
  assert.deepEqual(of('corp-skill').map(b => [b.target, b.machines]), [[{ type: 'all' }, ['alpha']]]);
  const fromMappings = desiredOf(armories);
  const fromFile = desiredOf(armories, derived);
  assert.deepEqual(compareBindings(expandBindings(derived, armories), desiredPlaces(fromMappings, armories)).differences, []);
  assert.deepEqual(compareBindings(deliveryPlaces(fromFile), deliveryPlaces(fromMappings)).differences, []);
  assert.deepEqual(bindingsErrors(JSON.parse(bindingsText(derived)), armories, NODES), []);
});

test('desired state from bindings.json equals the one from the node mappings (skills per tool, roles, everything else)', () => {
  const armories = all();
  const derived = deriveBindings(armories, NODES);
  for (const n of NODES) {
    const a = computeDesired(n, armories);
    const b = computeDesired(n, armories, { bindings: derived });
    assert.deepEqual(without(b), without(a), `node ${n}`);
    for (const t of ['claude', 'codex', 'antigravity']) assert.deepEqual(byName(b.tools![t].skills), byName(a.tools![t].skills));
    // 0.27.0: with bindings.json every tool has an agents list (here empty: Longhall removes only agents it owns); the mappings leave agents alone
    for (const t of ['claude', 'codex', 'antigravity']) { assert.deepEqual(b.tools![t].agents, []); assert.equal('agents' in a.tools![t], false); }
    assert.deepEqual(b.dirs.filter(d => d.rel.startsWith('roles/')).map(d => d.rel).sort(), a.dirs.filter(d => d.rel.startsWith('roles/')).map(d => d.rel).sort());
  }
  // and it really reads the file: the node lists no longer matter, the records do
  const changed = derived.filter(b => b.item.name !== 'all-skill');
  const d = computeDesired('alpha', armories, { bindings: changed });
  assert.equal(d.tools!.claude.skills.some(s => s.name === 'all-skill'), false);
  assert.equal(computeDesired('alpha', armories).tools!.claude.skills.some(s => s.name === 'all-skill'), true);
});

test('no bindings: exactly the behaviour of the node mappings', () => {
  const armories = all();
  for (const n of NODES) {
    assert.deepEqual(computeDesired(n, armories, { bindings: null }), computeDesired(n, armories));
    assert.deepEqual(computeDesired(n, armories, {}), computeDesired(n, armories));
  }
});

test('a bound team skill is delivered once: as a global skill, not again in the team plugin', () => {
  const armories = all();
  const b: Binding[] = [...deriveBindings(armories, NODES), { id: 'b_00000001', item: { section: 'acme', kind: 'skill', name: 'team-skill' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude', 'codex'] }];
  const alpha = computeDesired('alpha', armories, { bindings: b });
  assert.deepEqual(alpha.tools!.claude.skills.filter(s => s.name === 'team-skill').map(s => s.armory), ['acme']);
  assert.deepEqual(alpha.tools!.codex.skills.filter(s => s.name === 'team-skill').map(s => s.armory), ['acme']);
  assert.equal(alpha.tools!.antigravity.skills.some(s => s.name === 'team-skill'), false);
  const plugin = alpha.dirs.find(d => d.rel === 'marketplaces/acme')!;
  assert.equal(plugin.files.some(f => f.path.includes('/skills/team-skill/')), false, 'not in the plugin on alpha');
  assert.ok(plugin.files.some(f => f.path.includes('/skills/other-team-skill/')));
  assert.ok(alpha.armories.includes('acme'));
  // beta has no binding of it: the plugin still carries it there
  const beta = computeDesired('beta', armories, { bindings: b });
  assert.ok(beta.dirs.find(d => d.rel === 'marketplaces/acme')!.files.some(f => f.path.includes('/skills/team-skill/')));
  assert.equal(beta.tools!.claude.skills.some(s => s.name === 'team-skill'), false);
});

test('a bound team role is a session role like a personal one (same directory, same checks)', () => {
  const team = load('acme', [
    file('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team', nodes: [] })),
    file('roles/team-role/ROLE.md', 'Release the app.'),
    file('roles/team-role/longhall.json', JSON.stringify({ model: 'sonnet' })),
    file('roles/bad-role/ROLE.md', 'x'),
    file('roles/bad-role/hooks/hooks.json', '{}'),
  ]);
  const armories = [personal(), team];
  const b: Binding[] = [
    { id: 'b_00000002', item: { section: 'acme', kind: 'role', name: 'team-role' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude', 'codex', 'antigravity'] },
    { id: 'b_00000003', item: { section: 'acme', kind: 'role', name: 'bad-role' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] },
  ];
  const d = computeDesired('alpha', armories, { bindings: b });
  const r = d.dirs.find(x => x.rel === 'roles/team-role')!;
  assert.equal(r.armory, 'acme');
  assert.deepEqual(r.files.map(f => f.path).sort(), ['ROLE.md', 'longhall.json']);
  assert.equal(d.dirs.some(x => x.rel === 'roles/bad-role'), false);
  assert.ok(d.errors.some(e => e.startsWith('acme: roles/bad-role: hooks/hooks.json')));
  // the personal roles are not bound in this file: not delivered
  assert.equal(d.dirs.some(x => x.rel === 'roles/ops'), false);
  // the team is not mapped on alpha at all, yet it contributes the bound role (and only that)
  assert.ok(d.armories.includes('acme'));
  assert.equal(d.dirs.some(x => x.rel === 'marketplaces/acme'), false);
});

test('project targets: kept, reported as not delivered, never expanded or mirrored', () => {
  const armories = all();
  const project: Binding = { id: 'b_0000000a', item: { section: 'me', kind: 'skill', name: 'alpha-only' }, target: { type: 'project', project: 'example.com/acme/app', mode: 'repo' }, machines: ['alpha', 'beta'], tools: ['claude'] };
  const records = [...deriveBindings(armories, NODES), project];
  assert.deepEqual(bindingsErrors({ version: 1, bindings: records }, armories, NODES), []);
  const beta = computeDesired('beta', armories, { bindings: records });
  assert.ok(beta.notes.some(n => n.includes('b_0000000a') && n.includes(PROJECT_TARGET_NOTE)));
  assert.equal(beta.tools!.claude.skills.some(s => s.name === 'alpha-only'), false);
  assert.equal([...expandBindings([project], armories).keys()].length, 0);
  assert.deepEqual(mirrorEdits(armories[0], [project], NODES).edits.map(e => [e.path, e.skills]), [['nodes/alpha.json', []], ['nodes/beta.json', []]]);
  // the library shows the records as read, the project one untouched
  const src: BindingsSource = { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [`bindings.json: b_0000000a: ${PROJECT_TARGET_NOTE}`] };
  const lib = buildLibrary({ armories, desired: desiredOf(armories, records), desiredMappings: desiredOf(armories), bindings: src, nodes: NODES.map(name => ({ name, status: 'online' })) });
  assert.deepEqual(lib.bindings.find(b => b.id === 'b_0000000a'), project);
  assert.ok(lib.bindingsFile.notes[0].includes(PROJECT_TARGET_NOTE));
  // the text Longhall writes keeps every record and key as given
  const text = bindingsText(records);
  assert.equal(bindingsText(JSON.parse(text).bindings), text);
  assert.ok(text.includes(JSON.stringify(project, null, 2).split('\n').join('\n    ')));
});

test('validation: every problem is named and nothing else', () => {
  const armories = all();
  const ok: Binding = { id: 'b_12345678', item: { section: 'me', kind: 'skill', name: 'all-skill' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] };
  const errs = (bindings: any[], extra: any = {}) => bindingsErrors({ version: 1, bindings, ...extra }, armories, NODES, [{ name: 'gone', error: 'alpha is offline' }]);
  assert.deepEqual(errs([ok]), []);
  assert.deepEqual(bindingsErrors(null, armories, NODES), ['bindings.json: must be a JSON object {"version": 1, "bindings": [...]}']);
  assert.deepEqual(bindingsErrors([], armories, NODES), ['bindings.json: must be a JSON object {"version": 1, "bindings": [...]}']);
  assert.deepEqual(bindingsErrors({ version: 2, bindings: [] }, armories, NODES), ['bindings.json: "version" must be 1']);
  assert.deepEqual(bindingsErrors({ version: 1 }, armories, NODES), ['bindings.json: "bindings" must be a list']);
  const cases: [any, RegExp][] = [
    ['x', /bindings\[0\]: must be an object/],
    [{ ...ok, id: 'b_xyz' }, /"id" must be b_ and 8 hex digits/],
    [{ ...ok, item: null }, /"item" must be/],
    [{ ...ok, item: { section: 'nope', kind: 'skill', name: 'x' } }, /unknown section "nope" \(armories: me, acme, corp\)/],
    [{ ...ok, item: { section: 'gone', kind: 'skill', name: 'x' } }, /unknown section "gone" \(the armory could not be loaded: alpha is offline\)/],
    [{ ...ok, item: { section: 'me', kind: 'skill', name: 'missing' } }, /section me has no skill "missing"/],
    [{ ...ok, item: { section: 'me', kind: 'role', name: 'all-skill' } }, /section me has no role "all-skill"/],
    // 0.27.0: agents are a binding kind; an unknown one is named like a missing skill
    [{ ...ok, item: { section: 'me', kind: 'agent', name: 'x' } }, /section me has no agent "x"/],
    [{ ...ok, item: { section: 'me', kind: 'subagent', name: 'x' } }, /item.kind must be "skill", "role" or "agent"/],
    [{ ...ok, target: { type: 'everywhere' } }, /target.type must be one of all, directories, project/],
    [{ ...ok, target: { type: 'directories', globs: [] } }, /target.globs must be a list of directory globs/],
    [{ ...ok, target: { type: 'project', mode: 'link' } }, /target.project must be a project id/],
    [{ ...ok, target: { type: 'project', project: 'example.com/acme/app', mode: 'copy' } }, /target.mode must be one of link, repo/],
    [{ ...ok, machines: ['gamma'] }, /unknown machine "gamma"/],
    [{ ...ok, machines: 'alpha' }, /"machines" must be a list of machine names/],
    [{ ...ok, tools: ['claude', 'vim'] }, /"tools" must be a list of claude, codex, antigravity/],
  ];
  for (const [b, re] of cases) {
    const e = errs([b]);
    assert.equal(e.length, 1, `${JSON.stringify(b)}: ${e.join(' | ')}`);
    assert.match(e[0], re);
    assert.ok(e[0].startsWith('bindings.json: bindings[0]'));
  }
  assert.deepEqual(errs([ok, { ...ok }]), ['bindings.json: bindings[1] (b_12345678): id b_12345678 is used twice']);
  assert.deepEqual(bindingsErrors({ version: 1, bindings: [{ ...ok, machines: ['gamma'] }] }, armories, null), [], 'machines not checked without a machine list');
});

test('rollback mirror: personal lists follow the "all" bindings; same sets untouched; uncovered nodes only noted', () => {
  const [me] = all();
  const derived = deriveBindings(all(), NODES);
  // the same selection as the mappings: nothing to write ("*" on alpha stays "*")
  assert.deepEqual(mirrorEdits(me, derived, NODES).edits, []);
  const changed: Binding[] = [
    ...derived.filter(b => !(b.item.section === 'me' && b.item.name === 'list-skill')),
    { id: 'b_000000aa', item: { section: 'me', kind: 'skill', name: 'alpha-only' }, target: { type: 'all' }, machines: ['beta', 'gamma'], tools: ['claude'] },
    { id: 'b_000000ab', item: { section: 'me', kind: 'role', name: 'review' }, target: { type: 'all' }, machines: ['beta'], tools: ['claude', 'codex', 'antigravity'] },
  ];
  const m = mirrorEdits(me, changed, NODES);
  const beta = m.edits.find(e => e.path === 'nodes/beta.json')!;
  assert.deepEqual([beta.skills, beta.roles], [['alpha-only', 'codex-free'], ['ops', 'review']]);
  const json = JSON.parse(beta.content);
  assert.deepEqual(json.tools, { antigravity: { skills: false } }, 'other keys of the node file are kept');
  assert.ok(beta.content.endsWith('}\n') && beta.content.includes('\n  "skills"'), 'formatting of the original file');
  const alpha = m.edits.find(e => e.path === 'nodes/alpha.json')!;
  assert.deepEqual(alpha.skills, ['all-skill', 'alpha-only', 'codex-free', 'synced']);
  assert.ok(m.notes.some(n => n.includes('does not cover gamma')));
  assert.equal(m.edits.some(e => e.path === 'nodes/gamma.json'), false, 'no new node file: it would cover the node with layers too');
  // per-tool choices a node list cannot express are named
  assert.ok(m.notes.some(n => n.includes('alpha-only on beta') && n.includes('claude, codex')));
});

test('library: source marker, both check variants and the delivery difference', () => {
  const armories = all();
  const nodes = NODES.map(name => ({ name, status: 'online' }));
  const plain = buildLibrary({ armories, desired: desiredOf(armories), nodes });
  assert.equal(plain.source, 'mappings');
  assert.equal(plain.check.ok, true);
  assert.equal(plain.check.stored, null);
  assert.deepEqual(plain.bindings, plain.derivedBindings);
  const derived = deriveBindings(armories, NODES);
  const records = derived.filter(b => b.item.name !== 'list-skill');
  const src: BindingsSource = { source: 'bindings', reason: null, armory: 'me', present: true, records, errors: [], notes: [] };
  const lib = buildLibrary({ armories, desired: desiredOf(armories, records), desiredMappings: desiredOf(armories), bindings: src, nodes });
  assert.equal(lib.source, 'bindings');
  assert.equal(lib.sourceNote, null);
  assert.equal(lib.check.ok, true, 'the file describes what the deploy computes from it');
  assert.equal(lib.check.stored!.ok, true);
  assert.equal(lib.check.mappings.ok, true);
  assert.deepEqual(lib.check.delivery!.differences.map(d => `${d.node}|${d.place}|${d.name}|${d.kind}`).sort(), ['alpha|antigravity|list-skill|missing', 'alpha|claude|list-skill|missing', 'alpha|codex|list-skill|missing', 'beta|claude|list-skill|missing', 'beta|codex|list-skill|missing']);
  const bad = buildLibrary({ armories, desired: desiredOf(armories), bindings: { ...src, errors: ['bindings.json: bindings[0]: unknown machine "gamma"'] }, nodes });
  assert.match(bad.deployBlocked!, /invalid/);
  assert.equal(bad.bindingsFile.valid, false);
  assert.deepEqual(bad.bindings, bad.derivedBindings);
  const old = buildLibrary({ armories, desired: desiredOf(armories), bindings: { source: 'mappings', reason: 'agent-too-old', armory: 'me', present: false, records: null, errors: [], notes: [] }, nodes });
  assert.match(old.sourceNote!, /does not read bindings.json/);
  assert.match(newBindingId(['b_00000000']), /^b_[0-9a-f]{8}$/);
});

// ---------- visibility ----------

const inv = (claude: Record<string, string>, codex: Record<string, string>, agy: Record<string, string>, readsClaude: boolean | undefined) => ({
  skills: [],
  tools: {
    claude: { skills: Object.entries(claude).map(([name, hash]) => ({ name, hash })) },
    codex: { skills: [{ name: '.system', builtin: true, hash: null }, ...Object.entries(codex).map(([name, hash]) => ({ name, hash }))], extra: readsClaude === undefined ? {} : { readsClaudeSkills: readsClaude } },
    antigravity: { skills: Object.entries(agy).map(([name, hash]) => ({ name, hash })) },
  },
});
const projects = (alphaCell: any) => ({ projects: [{ id: 'example.com/acme/app', name: 'app', cells: { alpha: alphaCell, beta: { state: 'missing', path: null } } }] });

test('visibility: two machines, the ~/.agents/skills link counted once for Codex, project folders, offline machines', () => {
  const v = buildVisibility({
    nodes: ['alpha', 'beta', 'gamma'],
    inventories: {
      alpha: inv({ notes: 'h1', drafts: 'h2' }, { drafts: 'h2' }, { notes: 'h1' }, true),
      beta: inv({ notes: 'h1' }, { notes: 'h9' }, {}, false),
      gamma: { node: 'gamma', error: 'gamma: machine is offline', code: 'OFFLINE' },
    },
    projects: projects({ state: 'ok', path: '~/dev/app', skills: { local: { hash: 'p1' } }, agents: { local: { hash: 'p1' } }, agy: [{ path: '~/x', skills: { extra: 'p2' } }], agentsFolder: 'claude' }),
  });
  const at = (node: string, tool: string, project: string | null = null) => v.places.find(p => p.node === node && p.tool === tool && p.project === project)!;
  assert.deepEqual(at('alpha', 'codex').skills, { drafts: 'h2', notes: 'h1' }, 'own copy + the Claude folder through the link');
  assert.deepEqual(at('alpha', 'codex').duplicates, ['drafts'], 'an own copy next to the link: Codex shows it twice');
  assert.deepEqual(at('beta', 'codex').skills, { notes: 'h9' }, 'no link: only its own folder');
  assert.deepEqual(at('alpha', 'claude', 'example.com/acme/app').skills, { drafts: 'h2', local: 'p1', notes: 'h1' });
  assert.deepEqual(at('alpha', 'antigravity', 'example.com/acme/app').skills, { extra: 'p2', local: 'p1', notes: 'h1' });
  assert.equal(at('beta', 'claude', 'example.com/acme/app').state, 'missing');
  for (const p of v.places.filter(x => x.node === 'gamma')) { assert.equal(p.state, 'offline'); assert.equal(p.skills, null); }
  assert.deepEqual(v.machines.map(m => [m.node, m.state]), [['alpha', 'ok'], ['beta', 'ok'], ['gamma', 'offline']]);
  // an agent before 0.23.0 (no readsClaudeSkills): the inventory's own merged list
  const older = buildVisibility({ nodes: ['alpha'], inventories: { alpha: { tools: { ...inv({ a: '1' }, {}, {}, undefined).tools, codex: { skills: [{ name: 'a', hash: '1', via: '~/.agents/skills' }] } } } }, projects: { projects: [] } });
  assert.deepEqual(older.places.find(p => p.tool === 'codex')!.skills, { a: '1' });
  // an agent too old for the armory: reported, not empty
  const old = buildVisibility({ nodes: ['alpha'], inventories: { alpha: { error: 'agent 0.9.0 does not support the armory', code: 'UNSUPPORTED' } }, projects: null, projectsError: 'boom' });
  assert.ok(old.places.every(p => p.skills === null && p.state !== 'ok'));
  assert.ok(old.places.some(p => p.state === 'old-agent'));
});

test('visibility compare: added, removed, changed and duplicates; unreadable places are not differences', () => {
  const cell = { state: 'ok', path: '~/dev/app', skills: { local: { hash: 'p1' } }, agents: {}, agentsFolder: null };
  const before = buildVisibility({ nodes: ['alpha', 'beta'], inventories: { alpha: inv({ notes: 'h1', drafts: 'h2' }, {}, {}, true), beta: inv({ notes: 'h1' }, {}, {}, false) }, projects: projects(cell) });
  assert.deepEqual(compareVisibility(before, before), { ok: true, count: 0, differences: [], incomparable: [] });
  const after = buildVisibility({ nodes: ['alpha', 'beta'], inventories: { alpha: inv({ notes: 'h3', extra: 'h4' }, { notes: 'h3' }, {}, true), beta: { error: 'offline', code: 'OFFLINE' } }, projects: projects(cell) });
  const c = compareVisibility(before, after);
  assert.equal(c.ok, false);
  const d = (k: string) => c.differences.filter(x => `${x.node}|${x.tool}|${x.project ?? ''}` === k).map(x => `${x.name}:${x.kind}`).sort();
  assert.deepEqual(d('alpha|claude|'), ['drafts:removed', 'extra:added', 'notes:changed']);
  assert.deepEqual(d('alpha|codex|'), ['drafts:removed', 'extra:added', 'notes:changed', 'notes:duplicate-added']);
  assert.ok(c.incomparable.every(x => x.node === 'beta' && x.now === 'offline'));
  assert.deepEqual(c.incomparable.map(x => x.before).sort(), ['missing', 'missing', 'missing', 'ok', 'ok', 'ok']);
  assert.equal(c.incomparable.length, 6);
  assert.match(visibilityId(new Date('2026-11-23T10:15:00.123Z')), /^20261123T101500Z$/);
});
