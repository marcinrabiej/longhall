// Library editing (slice B5), the pure part: every binding operation (create, extend, shrink, remove on the last
// machine, tool switch, mode switch, remove by id, add) and its refusals; the licence check; the provenance record
// (not in the skill's hash, never delivered to a machine, a role or a repository branch); the library row a pending
// change belongs to and the stable pending hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArmory, computeDesired, TreeFile, bindingsErrors, skillFilesHash, filesHash, resolveRoleSkills } from '../../agent/src/armory/model.mjs';
import { applyBindingOps, defaultTools, licenceOf, licenceKind, LICENCE_WARNINGS, sourceErrors, libraryKeyOf, pendingHash, desiredDigest, bindingsJson } from '../src/armory/libedit.mjs';

const file = (path: string, content: string): TreeFile => ({ path, content, encoding: 'utf8', size: Buffer.byteLength(content) });
const skill = (name: string, body = 'text') => file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`);
const load = (name: string, files: TreeFile[]) => parseArmory({ name, node: 'alpha', path: `~/dev/${name}`, autoCommit: false }, { root: '/x', files });
const SOURCE = { type: 'git', url: 'https://example.com/acme/skills.git', path: 'skills/release-notes', commit: 'abc', hash: 'h', at: '2026-11-23T10:00:00.000Z', by: 'web' };
const me = () => load('me', [
  file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['alpha', 'beta'] })),
  skill('notes'), skill('release-notes'), skill('claude-only'),
  file('skills/claude-only/longhall.json', JSON.stringify({ tools: { only: ['claude'] } })),
  file('skills/release-notes/longhall.json', JSON.stringify({ source: SOURCE })),
  file('roles/ops/ROLE.md', 'Run operations.\n'),
  file('roles/ops/longhall.json', JSON.stringify({ skills: ['me/release-notes'] })),
]);
const ENV = (projects: string[] | null = ['example.com/acme/app']) => ({ armories: [me()], machines: ['alpha', 'beta', 'gamma'], projects: projects ? new Set(projects) : null });
const NOTES = { section: 'me', kind: 'skill' as const, name: 'notes' };
const base = () => ({ version: 1, extra: 'kept', bindings: [
  { id: 'b_00000001', item: NOTES, target: { type: 'all' }, machines: ['alpha'], tools: ['claude', 'codex'] },
  { id: 'b_00000002', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['alpha', 'beta'], tools: ['claude', 'codex', 'antigravity'] },
] });

test('set: extend a record, create one, shrink, remove on the last machine; tools carried over; unknown keys kept', () => {
  let r = applyBindingOps(base(), [{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'beta', on: true }], ENV());
  assert.deepEqual([r.errors, r.changed, r.results[0].result, r.results[0].ids], [[], true, 'extended', ['b_00000001']]);
  assert.deepEqual(r.data.bindings[0].machines, ['alpha', 'beta']);
  assert.equal(r.data.extra, 'kept');
  assert.deepEqual(bindingsErrors(r.data, [me()], ['alpha', 'beta', 'gamma']), []);
  // the same tick again: unchanged
  r = applyBindingOps(r.data, [{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'beta', on: true }], ENV());
  assert.deepEqual([r.changed, r.results[0].result], [false, 'unchanged']);
  // a project row: a new record (mode link by default, the item's tools)
  r = applyBindingOps(r.data, [{ op: 'set', item: NOTES, target: { type: 'project', project: 'example.com/acme/app' }, machine: 'alpha', on: true }], ENV());
  assert.equal(r.results[0].result, 'created');
  const created = r.data.bindings.find((b: any) => b.id === r.results[0].ids[0]);
  assert.match(created.id, /^b_[0-9a-f]{8}$/);
  assert.deepEqual([created.target, created.machines, created.tools], [{ type: 'project', project: 'example.com/acme/app', mode: 'link' }, ['alpha'], ['claude', 'codex']]);
  // untick: shrink, then the last machine removes the record
  r = applyBindingOps(r.data, [{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'alpha', on: false }], ENV());
  assert.deepEqual([r.results[0].result, r.data.bindings[0].machines], ['shrunk', ['beta']]);
  r = applyBindingOps(r.data, [{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'beta', on: false }], ENV());
  assert.equal(r.results[0].result, 'removed');
  assert.ok(!r.data.bindings.some((b: any) => b.id === 'b_00000001'));
  // a skill with no binding yet: default tools follow its longhall.json
  r = applyBindingOps(base(), [{ op: 'set', item: { section: 'me', kind: 'skill', name: 'claude-only' }, target: { type: 'all' }, machine: 'gamma', on: true }], ENV());
  assert.deepEqual(r.data.bindings[2].tools, ['claude']);
  assert.deepEqual(defaultTools({ section: 'me', kind: 'role', name: 'ops' }, [me()]), ['claude', 'codex', 'antigravity']);
  // explicit tools: a covered machine needing more tools moves to a record with the union, the others keep theirs
  r = applyBindingOps({ ...base(), bindings: [{ ...base().bindings[0], machines: ['alpha', 'beta'] }] }, [{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'beta', on: true, tools: ['antigravity'] }], ENV());
  assert.deepEqual(r.data.bindings.map((b: any) => [b.machines, b.tools]), [[['alpha'], ['claude', 'codex']], [['beta'], ['claude', 'codex', 'antigravity']]]);
});

test('tool, mode, remove, add; refusals leave nothing applied', () => {
  const withProject = { ...base(), bindings: [...base().bindings, { id: 'b_00000003', item: NOTES, target: { type: 'project', project: 'example.com/acme/app', mode: 'link' }, machines: ['beta'], tools: ['claude'] }] };
  let r = applyBindingOps(withProject, [{ op: 'tool', item: NOTES, tool: 'antigravity', on: true }], ENV());
  assert.deepEqual(r.data.bindings.filter((b: any) => b.item.name === 'notes').map((b: any) => b.tools), [['claude', 'codex', 'antigravity'], ['claude', 'antigravity']]);
  r = applyBindingOps(r.data, [{ op: 'tool', item: NOTES, tool: 'codex', on: false }], ENV());
  assert.deepEqual(r.data.bindings[0].tools, ['claude', 'antigravity']);
  r = applyBindingOps(r.data, [{ op: 'mode', item: NOTES, project: 'example.com/acme/app', mode: 'repo' }], ENV());
  assert.deepEqual([r.results[0].result, r.data.bindings[2].target], ['changed', { type: 'project', project: 'example.com/acme/app', mode: 'repo' }]);
  r = applyBindingOps(r.data, [{ op: 'remove', id: 'b_00000003' }, { op: 'add', binding: { item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'project', project: 'example.com/acme/app', mode: 'repo' }, machines: ['beta', 'alpha'], tools: ['codex', 'claude'] } }], ENV());
  assert.deepEqual(r.results.map(x => x.result), ['removed', 'created']);
  const added = r.data.bindings.at(-1);
  assert.deepEqual([added.machines, added.tools], [['alpha', 'beta'], ['claude', 'codex']]);
  const bad = (ops: any, re: RegExp, env = ENV()) => { const x = applyBindingOps(withProject, ops, env); assert.equal(x.changed, false); assert.ok(x.errors.some(e => re.test(e)), `${JSON.stringify(ops)}: ${x.errors.join('; ')}`); };
  bad([{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'delta', on: true }], /machine: one of alpha, beta, gamma/);
  bad([{ op: 'set', item: { section: 'me', kind: 'skill', name: 'ghost' }, target: { type: 'all' }, machine: 'alpha', on: true }], /section me has no skill "ghost"/);
  bad([{ op: 'set', item: { section: 'nope', kind: 'skill', name: 'x' }, target: { type: 'all' }, machine: 'alpha', on: true }], /unknown section "nope"/);
  bad([{ op: 'set', item: NOTES, target: { type: 'project', project: 'example.com/acme/other' }, machine: 'alpha', on: true }], /unknown project example\.com\/acme\/other/);
  bad([{ op: 'set', item: NOTES, target: { type: 'directories', globs: ['~/x/**'] }, machine: 'alpha', on: true }], /target\.type/);
  bad([{ op: 'tool', item: { section: 'me', kind: 'skill', name: 'claude-only' }, tool: 'codex', on: true }], /excludes codex/);
  bad([{ op: 'tool', item: NOTES, tool: 'claude', on: false }], /claude is the only tool of binding b_00000003/);
  bad([{ op: 'tool', item: { section: 'me', kind: 'role', name: 'ops' }, tool: 'claude', on: false }], /a role is picked per session/);
  bad([{ op: 'mode', item: NOTES, project: 'example.com/acme/none', mode: 'repo' }], /has no binding to project/);
  bad([{ op: 'remove', id: 'b_99999999' }], /no binding "b_99999999"/);
  bad([{ op: 'replace', bindings: [] }], /op must be one of set, tool, mode, remove, add/);
  bad([], /ops: 1 to 100/);
  // the second op fails: nothing of the first is applied either (the caller writes nothing)
  bad([{ op: 'set', item: NOTES, target: { type: 'all' }, machine: 'gamma', on: true }, { op: 'remove', id: 'b_99999999' }], /no binding/);
  // an unreadable registry is not checked
  assert.deepEqual(applyBindingOps(withProject, [{ op: 'set', item: NOTES, target: { type: 'project', project: 'example.com/acme/other' }, machine: 'alpha', on: true }], ENV(null)).errors, []);
  assert.equal(bindingsJson({ version: 1, bindings: [] }), '{\n  "version": 1,\n  "bindings": []\n}\n');
});

test('provenance: not in the hash, never delivered (global skill, role copy), validated', () => {
  const a = me();
  const plain = load('me', [file('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal' })), skill('release-notes')]);
  assert.equal(a.skills['release-notes'].hash, plain.skills['release-notes'].hash, 'the source record does not change the hash');
  assert.equal(a.skills['release-notes'].hash, skillFilesHash([skill('release-notes')].map(f => ({ ...f, path: 'SKILL.md' }))));
  assert.deepEqual(a.skills['release-notes'].meta.source, SOURCE);
  assert.deepEqual(a.skills['release-notes'].files.map(f => f.path), ['SKILL.md']);
  const d = computeDesired('alpha', [a], { bindings: [{ id: 'b_00000001', item: { section: 'me', kind: 'skill', name: 'release-notes' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude', 'codex', 'antigravity'] }, { id: 'b_00000002', item: { section: 'me', kind: 'role', name: 'ops' }, target: { type: 'all' }, machines: ['alpha'], tools: ['claude'] }] });
  for (const t of ['claude', 'codex', 'antigravity']) {
    const s = d.tools![t].skills.find(x => x.name === 'release-notes')!;
    assert.deepEqual(s.files.map(f => f.path), ['SKILL.md'], `${t}: only the skill's files`);
    assert.ok(!JSON.stringify(s.files).includes('example.com/acme/skills.git'));
  }
  const role = d.dirs.find(x => x.rel === 'roles/ops')!;
  assert.ok(role.files.some(f => f.path === 'skills/release-notes/SKILL.md'));
  assert.ok(!role.files.some(f => f.path === 'skills/release-notes/longhall.json'), 'the role copy has no metadata');
  assert.ok(!JSON.stringify(role.files).includes('example.com/acme/skills.git'));
  assert.equal(resolveRoleSkills(a, 'ops', [a]).items[0].hash, plain.skills['release-notes'].hash);
  assert.deepEqual(sourceErrors(SOURCE), []);
  assert.deepEqual(sourceErrors({ type: 'ftp', hash: 1 }), ['source.type: one of project, node, git, url', 'source.hash: a string', 'source.at: a string', 'source.by: a string']);
  assert.deepEqual(sourceErrors('x'), ['source: {type, hash, at, by, ...} - where the skill was imported from']);
});

test('licence: MIT, Apache-2.0, BSD only when clearly so; anything else or nothing warns', () => {
  const mit = 'MIT License\n\nCopyright (c) 2026 Acme\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software ...\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND\n';
  const apache = '                                 Apache License\n                           Version 2.0, January 2004\n';
  const bsd = 'Redistribution and use in source and binary forms, with or without\nmodification, are permitted provided that the following conditions are met:\n';
  const agpl = 'GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007\n';
  assert.deepEqual([licenceKind(mit), licenceKind('SPDX-License-Identifier: Apache-2.0'), licenceKind(bsd), licenceKind(agpl), licenceKind('All rights reserved.')], ['MIT', 'Apache-2.0', 'BSD', 'other', 'other']);
  assert.equal(licenceKind('Licensed under the Apache License, Version 2.0'), 'Apache-2.0');
  assert.deepEqual(licenceOf([file('SKILL.md', 'x'), file('LICENSE', mit)]), { files: ['LICENSE'], kinds: ['MIT'], kind: 'MIT', warning: null });
  assert.deepEqual(licenceOf([file('SKILL.md', 'x'), file('LICENSE.txt', apache)]).warning, null);
  assert.deepEqual(licenceOf([file('SKILL.md', 'x'), file('LICENSE.md', agpl)]), { files: ['LICENSE.md'], kinds: ['other'], kind: 'other', warning: LICENCE_WARNINGS.other(['LICENSE.md']) });
  assert.equal(LICENCE_WARNINGS.other(['LICENSE.md']), 'LICENSE.md is not clearly MIT, Apache-2.0 or BSD: read the terms before importing and sharing this skill');
  assert.deepEqual(licenceOf([file('SKILL.md', 'x'), file('docs/LICENSE', mit)]), { files: [], kinds: [], kind: 'none', warning: LICENCE_WARNINGS.none });
  assert.equal(LICENCE_WARNINGS.none, 'no licence file in the folder: make sure you may copy and share this skill before importing it');
  assert.equal(licenceOf([file('COPYING', bsd), file('LICENSE-MIT', mit)]).warning, null);
});

test('pending: the library row of a change; the hash is stable and follows the content', () => {
  const sec = (_t: string, n: string) => (n === 'notes' ? 'me' : null);
  const role = (n: string) => (n === 'ops' ? 'me' : null);
  assert.equal(libraryKeyOf({ item: 'skill:notes', kind: 'skill' }, sec, role), 'skill:me/notes');
  assert.equal(libraryKeyOf({ item: 'codex-skill:notes', kind: 'codexSkill' }, sec, role), 'skill:me/notes');
  assert.equal(libraryKeyOf({ item: 'antigravity-skill:notes', kind: 'antigravitySkill' }, sec, role), 'skill:me/notes');
  assert.equal(libraryKeyOf({ item: 'dir:roles/ops', kind: 'dir' }, sec, role), 'role:me/ops');
  assert.equal(libraryKeyOf({ item: 'project:example.com/acme/app|.claude/skills/notes|main', kind: 'library-project', place: { section: 'acme', name: 'notes' } }, sec, role), 'skill:acme/notes');
  for (const item of ['claudeMd', 'settings', 'mcp:claude:tracker', 'dir:guards/x', 'skill:unknown']) assert.equal(libraryKeyOf({ item }, sec, role), null, item);
  const items = [{ key: 'alpha|skill:notes', action: 'create', tool: 'claude' }, { key: 'beta|dir:roles/ops', action: 'update', tool: 'claude' }];
  const nodes = [{ node: 'alpha', state: 'ok' }, { node: 'beta', state: 'ok' }, { node: 'gamma', state: 'offline' }];
  const d1 = computeDesired('alpha', [me()]);
  const h = pendingHash(items, nodes, { alpha: desiredDigest(d1) });
  assert.equal(h, pendingHash([...items].reverse(), [...nodes].reverse(), { alpha: desiredDigest(computeDesired('alpha', [me()])) }), 'order and recomputation do not matter');
  assert.equal(desiredDigest({ ...d1, notes: ['x'] }), desiredDigest(d1), 'notes do not count');
  assert.notEqual(h, pendingHash(items, [...nodes.slice(0, 2), { node: 'gamma', state: 'ok' }], { alpha: desiredDigest(d1) }));
  assert.notEqual(h, pendingHash(items, nodes, { alpha: desiredDigest(computeDesired('alpha', [load('me', [...[...me().files.values()].filter(f => f.path !== 'skills/notes/SKILL.md'), skill('notes', 'changed')])])) }));
  assert.equal(filesHash([]), filesHash([]));
});
