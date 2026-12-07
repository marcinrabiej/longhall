// Contract C2 (0.23.4) through the server API with two REAL agents (libperf-fixture.mts): built-in roles in the
// library (per-machine content, fresh reads, a file, the layer with its binding and one commit, a copy of a built-in
// skill), role files and settings with their hash checks and validation, replacePrompt delivered only to agents that
// announce it, the machines' local additions, removing a copy from a project (dry run, commit, MANAGED) and the hub
// side of "answer on another model". Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { setupPerf, Perf, put, skillMd, pidOf, git } from './libperf-fixture.mjs';

let P: Perf;
const rolesOf = (n: string) => join(P.nodes[n].root, 'share', 'roles');
function bundled(node: string, name: string, text: string) {
  const d = join(rolesOf(node), name);
  put(join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, description: `The ${name} role` }));
  put(join(d, 'ROLE.md'), text);
  put(join(d, 'longhall.json'), JSON.stringify({ title: name === 'builder' ? 'Builder' : 'Coordinator' }));
  put(join(d, 'agents', `${name}.md`), `---\nname: ${name}\ndescription: The ${name} role\n---\n${name} agent`);
  put(join(d, 'skills', 'release-check', 'SKILL.md'), skillMd('release-check', 'built-in steps'));
  put(join(d, 'skills', 'release-check', 'notes.md'), 'notes\n');
}
before(async () => {
  P = await setupPerf('longhall-libc2-');
  for (const n of ['alpha', 'beta']) bundled(n, 'coord', 'Coordinator text.\n');
  bundled('alpha', 'builder', 'Builder text v2.\n');
  bundled('beta', 'builder', 'Builder text v1.\n');
}, { timeout: 180000 } as any);
after(async () => { await P?.teardown(); });

const lib = (fresh = false) => P.J(`/api/armory/library${fresh ? '?fresh=1' : ''}`);
const err = async (path: string, body?: any) => { const r = await P.req(path, body); assert.ok(r.status >= 400, JSON.stringify(r.j).slice(0, 300)); return { status: r.status, code: r.j?.error?.code, message: r.j?.error?.message, data: r.j?.error?.data }; };
const broles = (l: any) => Object.fromEntries(l.builtin.roles.map((r: any) => [r.name, r]));
async function withoutFeature<T>(node: string, feature: string, f: () => Promise<T>): Promise<T> {
  const m = P.hub.get(node);
  const features = m.conn.info.features;
  m.conn.info = { ...m.conn.info, features: features.filter((x: string) => x !== feature) };
  try { return await f(); } finally { m.conn.info = { ...m.conn.info, features }; }
}

test('builtin section: per-machine hashes, same, files, skills, notes; fresh=1 reads again; warm reads stay fast', async () => {
  const l = await lib(true);
  const b = broles(l);
  assert.deepEqual(Object.keys(b).sort(), ['builder', 'coord']);
  assert.equal(b.coord.same, true);
  assert.deepEqual(b.coord.machines.map((m: any) => [m.node, m.present]), [['alpha', true], ['beta', true]]);
  assert.equal(b.coord.machines[0].hash, b.coord.machines[1].hash);
  assert.equal(b.coord.title, 'Coordinator');
  assert.equal(b.coord.description, 'The coord role');
  assert.deepEqual(b.coord.settings, { title: 'Coordinator' });
  assert.ok(b.coord.files.some((f: any) => f.path === 'ROLE.md' && f.size === 18));
  assert.deepEqual(b.coord.skills.map((s: any) => [s.name, s.description, s.files]), [['release-check', 'About release-check', 2]]);
  assert.equal(b.coord.layer, null);
  assert.deepEqual(b.coord.overlays, []);
  assert.equal(b.builder.same, false, 'different content on the two machines is reported honestly');
  assert.notEqual(b.builder.machines[0].hash, b.builder.machines[1].hash);
  assert.ok(l.builtin.notes.some((n: string) => /builder differs between machines/.test(n)));
  // the same content on beta: seen with fresh=1
  bundled('beta', 'builder', 'Builder text v2.\n');
  assert.equal(broles(await lib(true)).builder.same, true);
  // warm reads: no slower than before (target well under 300 ms)
  await lib();
  const t0 = performance.now();
  for (let i = 0; i < 3; i++) await lib();
  const ms = (performance.now() - t0) / 3;
  assert.ok(ms < 300, `warm library read took ${ms.toFixed(0)} ms`);
});

test('builtin-file: a file of a built-in role, strict paths', async () => {
  const f = await P.J('/api/armory/library/builtin-file?role=coord&path=ROLE.md&machine=beta');
  assert.deepEqual([f.role, f.path, f.text, f.size], ['coord', 'ROLE.md', 'Coordinator text.\n', 18]);
  assert.match(f.hash, /^[0-9a-f]{64}$/);
  const any = await P.J('/api/armory/library/builtin-file?role=coord&path=skills/release-check/notes.md');
  assert.equal(any.text, 'notes\n');
  for (const p of ['../builder/ROLE.md', 'hooks/hooks.json', '.claude-plugin/plugin.json', 'skills/../ROLE.md']) assert.equal((await err(`/api/armory/library/builtin-file?role=coord&path=${encodeURIComponent(p)}&machine=alpha`)).status, 400, p);
  assert.equal((await err('/api/armory/library/builtin-file?role=..%2Fx&path=ROLE.md&machine=alpha')).status, 400);
  assert.equal((await err('/api/armory/library/builtin-file?role=ghost&path=ROLE.md&machine=alpha')).status, 404);
  const old = await withoutFeature('alpha', 'roles-read', () => err('/api/armory/library/builtin-file?role=coord&path=ROLE.md&machine=alpha'));
  assert.deepEqual([old.status, old.code], [501, 'UNSUPPORTED']);
});

test('builtin-customize: the layer, an all binding on every machine with the role, one commit; refusals', async () => {
  const l0 = await lib(true);
  const h0 = l0.bindingsFile.hash;
  assert.equal((await err('/api/armory/library/builtin-customize', { role: 'coord', expectHash: 'old' })).code, 'STALE');
  assert.equal((await err('/api/armory/library/builtin-customize', { role: 'ghost', expectHash: h0 })).status, 404);
  const c = await P.J('/api/armory/library/builtin-customize', { role: 'coord', expectHash: h0 });
  assert.deepEqual([c.ok, c.role.section, c.role.name], [true, 'me', 'coord']);
  assert.notEqual(c.hash, h0);
  assert.deepEqual(JSON.parse(readFileSync(join(P.personal, 'roles', 'coord', 'longhall.json'), 'utf8')), { extends: 'coord' });
  const roleMd = readFileSync(join(P.personal, 'roles', 'coord', 'ROLE.md'), 'utf8');
  assert.equal(roleMd.trim().split('\n').length, 1);
  assert.match(roleMd, /^<!-- .* -->\n$/);
  const rec = c.library.bindings.find((x: any) => x.item.kind === 'role' && x.item.name === 'coord');
  assert.deepEqual([rec.item.section, rec.target.type, rec.machines], ['me', 'all', ['alpha', 'beta']]);
  const files = git(P.personal, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
  assert.ok(files.includes('roles/coord/longhall.json') && files.includes('roles/coord/ROLE.md') && files.includes('bindings.json'), files.join(','));
  // the rollback mirror lists the role on both machines
  for (const n of ['alpha', 'beta']) assert.ok(JSON.parse(readFileSync(join(P.personal, 'nodes', `${n}.json`), 'utf8')).roles.includes('coord'), n);
  assert.deepEqual(broles(c.library).coord.layer, { section: 'me', role: 'coord', replacePrompt: false, settingsHash: broles(c.library).coord.layer.settingsHash, skills: [] });
  const again = await err('/api/armory/library/builtin-customize', { role: 'coord', expectHash: c.hash });
  assert.deepEqual([again.status, again.code], [409, 'EXISTS']);
  // bindings.json not the source: NO_BINDINGS
  const bf = join(P.personal, 'bindings.json');
  renameSync(bf, `${bf}.off`);
  try {
    const nb = await err('/api/armory/library/builtin-customize', { role: 'builder', expectHash: c.hash });
    assert.deepEqual([nb.status, nb.code], [409, 'NO_BINDINGS']);
    assert.ok(!existsSync(join(P.personal, 'roles', 'builder')));
  } finally { renameSync(`${bf}.off`, bf); }
});

test('builtin-skill-copy: the bundled skill becomes the layer\'s own (layer.skills); NO_LAYER, STALE, EXISTS', async () => {
  const l = await lib(true);
  const layer = broles(l).coord.layer;
  assert.equal((await err('/api/armory/library/builtin-skill-copy', { role: 'builder', skill: 'release-check', machine: 'alpha', expectHash: 'x' })).code, 'NO_LAYER');
  assert.equal((await err('/api/armory/library/builtin-skill-copy', { role: 'coord', skill: 'release-check', machine: 'alpha', expectHash: 'old' })).code, 'STALE');
  const r = await P.J('/api/armory/library/builtin-skill-copy', { role: 'coord', skill: 'release-check', machine: 'alpha', expectHash: layer.settingsHash });
  assert.deepEqual(r.paths, ['roles/coord/skills/release-check']);
  assert.equal(readFileSync(join(P.personal, 'roles', 'coord', 'skills', 'release-check', 'notes.md'), 'utf8'), 'notes\n');
  assert.deepEqual(broles(r.library).coord.layer.skills, ['release-check']);
  const role = r.library.sections.find((s: any) => s.id === 'me').roles.find((x: any) => x.name === 'coord');
  assert.deepEqual(role.skills, ['release-check']);
  assert.equal((await err('/api/armory/library/builtin-skill-copy', { role: 'coord', skill: 'release-check', machine: 'alpha', expectHash: layer.settingsHash })).code, 'EXISTS');
  const g = await P.J('/api/armory/library/role?section=me&role=coord');
  assert.equal(g.hash, r.hash);
});

test('role files: read, write with the hash check, removal, refusals leave everything as it was', async () => {
  const g = await P.J('/api/armory/library/role?section=me&role=coord');
  assert.deepEqual([g.section, g.role, g.settings.extends], ['me', 'coord', 'coord']);
  assert.ok(g.files.some((f: any) => f.path === 'ROLE.md' && typeof f.text === 'string'));
  const w = await P.J('/api/armory/library/role', { section: 'me', role: 'coord', expectHash: g.hash, files: [{ path: 'ROLE.md', content: 'Layer text for acme.\n' }, { path: 'skills/release-check/SKILL.md', content: skillMd('release-check', 'my steps') }] });
  assert.equal(w.ok, true);
  assert.notEqual(w.hash, g.hash);
  assert.equal(w.settingsHash, g.settingsHash);
  assert.equal(readFileSync(join(P.personal, 'roles', 'coord', 'ROLE.md'), 'utf8'), 'Layer text for acme.\n');
  assert.match(git(P.personal, 'log', '-1', '--format=%s'), /Role coord: 2 files/);
  const head = git(P.personal, 'rev-parse', 'HEAD');
  const st = await err('/api/armory/library/role', { section: 'me', role: 'coord', expectHash: g.hash, files: [{ path: 'ROLE.md', content: 'x' }] });
  assert.deepEqual([st.status, st.code, st.data.current.hash], [409, 'STALE', w.hash]);
  for (const [files, code] of [
    [[{ path: 'longhall.json', content: '{}' }], 'BAD_ROLE'],
    [[{ path: 'hooks/hooks.json', content: '{}' }], 'BAD_ROLE'],
    [[{ path: '../x/ROLE.md', content: 'x' }], 'PARAMS'],
    [[{ path: 'skills/release-check/SKILL.md', remove: true }], 'BAD_ROLE'],
    [[{ path: 'ROLE.md', content: 'a' }, { path: 'ROLE.md', content: 'b' }], 'PARAMS'],
  ] as const) {
    const e = await err('/api/armory/library/role', { section: 'me', role: 'coord', expectHash: w.hash, files });
    if (code) assert.equal(e.code, code, JSON.stringify(files));
    else assert.equal(e.status, 400);
  }
  assert.equal(git(P.personal, 'rev-parse', 'HEAD'), head, 'nothing written by a refusal');
  assert.ok(existsSync(join(P.personal, 'roles', 'coord', 'skills', 'release-check', 'SKILL.md')));
  // a whole skill goes
  const rm = await P.J('/api/armory/library/role', { section: 'me', role: 'coord', expectHash: w.hash, files: [{ path: 'skills/release-check', remove: true }] });
  assert.ok(!existsSync(join(P.personal, 'roles', 'coord', 'skills', 'release-check')));
  assert.deepEqual(broles(rm.library).coord.layer.skills, []);
});

test('role settings: replacePrompt and the other keys; delivered only to agents that announce role-replace-prompt', async () => {
  const g = await P.J('/api/armory/library/role?section=me&role=coord');
  const s = await P.J('/api/armory/library/role-settings', { section: 'me', role: 'coord', expectHash: g.settingsHash, set: { replacePrompt: true, model: 'sonnet', title: 'Coordinator (acme)' } });
  assert.deepEqual(s.settings, { extends: 'coord', replacePrompt: true, model: 'sonnet', title: 'Coordinator (acme)' });
  assert.equal(broles(s.library).coord.layer.replacePrompt, true);
  assert.equal((await err('/api/armory/library/role-settings', { section: 'me', role: 'coord', expectHash: g.settingsHash, set: { model: null } })).code, 'STALE');
  assert.equal((await err('/api/armory/library/role-settings', { section: 'me', role: 'coord', expectHash: s.settingsHash, set: { worktree: true } })).status, 400);
  assert.equal((await err('/api/armory/library/role-settings', { section: 'me', role: 'coord', expectHash: s.settingsHash, set: { effort: 'huge' } })).code, 'BAD_ROLE');
  const rel = await P.J('/api/armory/library/role?section=me&role=release');
  assert.equal((await err('/api/armory/library/role-settings', { section: 'me', role: 'release', expectHash: rel.settingsHash, set: { replacePrompt: true } })).code, 'BAD_ROLE');
  const s2 = await P.J('/api/armory/library/role-settings', { section: 'me', role: 'coord', expectHash: s.settingsHash, set: { model: null } });
  assert.deepEqual(s2.settings, { extends: 'coord', replacePrompt: true, title: 'Coordinator (acme)' });
  // alpha announces the feature: delivered with the key; beta without it: the key is left out and the preview says so
  const d = await P.J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(d.results[0].ok, true, d.results[0].error);
  assert.equal(JSON.parse(readFileSync(join(P.nodes.alpha.state, 'armory', 'roles', 'coord', 'longhall.json'), 'utf8')).replacePrompt, true);
  await withoutFeature('beta', 'role-replace-prompt', async () => {
    const pv = await P.J('/api/armory/nodes/beta/preview');
    assert.ok(pv.notes.some((n: string) => /roles\/coord: the agent on beta does not apply replacePrompt/.test(n)), pv.notes.join('\n'));
    const db = await P.J('/api/armory/deploy', { nodes: ['beta'], confirm: true });
    assert.equal(db.results[0].ok, true, db.results[0].error);
    assert.equal('replacePrompt' in JSON.parse(readFileSync(join(P.nodes.beta.state, 'armory', 'roles', 'coord', 'longhall.json'), 'utf8')), false);
  });
  // the roles the agents list: the layer resolves on both
  const roles = await P.J('/api/machines/alpha/roles');
  const coord = roles.roles.find((r: any) => r.name === 'coord');
  assert.deepEqual([coord.source, coord.chain, coord.error ?? null], ['armory', ['builtin:coord', 'armory:coord'], null]);
});

test('role overlay: read, write with expectHash and a backup, shown in the builtin section, removal; old agent 501', async () => {
  const r0 = await P.J('/api/armory/library/role-overlay?role=coord&machine=alpha');
  assert.deepEqual(r0, { role: 'coord', machine: 'alpha', exists: false, text: null, hash: null, bytes: 0 });
  const w = await P.J('/api/armory/library/role-overlay', { role: 'coord', machine: 'alpha', text: 'Local note for alpha.\n', expectHash: null });
  assert.deepEqual([w.ok, w.exists, w.backup], [true, true, null]);
  const file = join(P.nodes.alpha.home, '.config', 'longhall', 'roles', 'coord.local.md');
  assert.equal(readFileSync(file, 'utf8'), 'Local note for alpha.\n');
  const l = await lib();
  assert.deepEqual(broles(l).coord.overlays, [{ node: 'alpha', bytes: 22, hash: w.hash }], 'the write refreshed the cached builtin facts');
  const st = await err('/api/armory/library/role-overlay', { role: 'coord', machine: 'alpha', text: 'x', expectHash: null });
  assert.deepEqual([st.status, st.code, st.data.current.text], [409, 'STALE', 'Local note for alpha.\n']);
  const rm = await P.J('/api/armory/library/role-overlay', { role: 'coord', machine: 'alpha', text: '', expectHash: w.hash });
  assert.equal(rm.exists, false);
  assert.ok(rm.backup && readFileSync(rm.backup, 'utf8') === 'Local note for alpha.\n');
  assert.ok(!existsSync(file));
  for (const role of ['../x', 'a/b', '']) assert.equal((await err('/api/armory/library/role-overlay', { role, machine: 'alpha', text: 'x', expectHash: null })).status, 400);
  const old = await withoutFeature('beta', 'role-overlay-rw', () => err('/api/armory/library/role-overlay?role=coord&machine=beta'));
  assert.deepEqual([old.status, old.code], [501, 'UNSUPPORTED']);
});

test('remove a copy from a project: dry run, MANAGED for a delivered link, commit of only that folder; old agent', async () => {
  const APP = pidOf('app');
  const app = P.checkout('alpha', 'app');
  const dry = await P.J('/api/armory/project-skills/remove', { project: APP, skill: 'app-own', node: 'alpha', dir: 'claude' });
  assert.deepEqual([dry.dryRun, dry.tracked, dry.link, dry.files, dry.branch, dry.dirty], [true, true, false, 1, 'main', false]);
  assert.ok(existsSync(join(app, '.claude', 'skills', 'app-own', 'SKILL.md')));
  // skill-13 bound to app in mode link on beta (not a global skill there): after a deploy beta has Longhall's link
  const appB = P.checkout('beta', 'app');
  const h = (await lib()).bindingsFile.hash;
  await P.J('/api/armory/library/bindings', { expectHash: h, ops: [{ op: 'set', item: { section: 'me', kind: 'skill', name: 'skill-13' }, target: { type: 'project', project: APP, mode: 'link' }, machine: 'beta', on: true }] });
  const dep = await P.J('/api/armory/deploy', { nodes: ['beta'], confirm: true });
  assert.equal(dep.results[0].ok, true, dep.results[0].error);
  assert.ok(lstatSync(join(appB, '.claude', 'skills', 'skill-13')).isSymbolicLink());
  for (const confirm of [false, true]) {
    const managed = await err('/api/armory/project-skills/remove', { project: APP, skill: 'skill-13', node: 'beta', confirm });
    assert.deepEqual([managed.status, managed.code, managed.message], [409, 'MANAGED', 'delivered by Longhall: untick the project in Where it goes instead']);
  }
  assert.ok(lstatSync(join(appB, '.claude', 'skills', 'skill-13')).isSymbolicLink());
  const head = git(app, 'rev-parse', 'HEAD').trim();
  const r = await P.J('/api/armory/project-skills/remove', { project: APP, skill: 'app-own', node: 'alpha', confirm: true, commit: true });
  assert.deepEqual([r.removed, r.tracked], [true, true]);
  assert.match(r.committed, /^[0-9a-f]{40}$/);
  assert.equal(git(app, 'rev-parse', 'HEAD~1').trim(), head);
  assert.deepEqual(git(app, 'show', '--name-status', '--format=', 'HEAD').split('\n').filter(Boolean), ['D\t.claude/skills/app-own/SKILL.md']);
  assert.equal(git(app, 'log', '-1', '--format=%s').trim(), 'Remove skill app-own');
  assert.notEqual(git(app, 'rev-parse', 'origin/main').trim(), r.committed, 'not pushed');
  await withoutFeature('beta', 'project-skills-remove-plan', async () => {
    const old = await err('/api/armory/project-skills/remove', { project: APP, skill: 'app-own', node: 'beta' });
    assert.deepEqual([old.status, old.code], [501, 'UNSUPPORTED']);
  });
});

test('answer on another model: the hub refuses an agent without answer-on-model and bad values; passes it on otherwise', async () => {
  const old = await withoutFeature('alpha', 'answer-on-model', () => err('/api/machines/alpha/permissions/abcd1234/respond', { decision: 'allow', answers: ['1'], model: 'sonnet' }));
  assert.deepEqual([old.status, old.code], [501, 'UNSUPPORTED']);
  assert.equal((await err('/api/machines/alpha/permissions/abcd1234/respond', { decision: 'allow', answers: ['1'], model: 42 })).code, 'PARAMS');
  const nf = await err('/api/machines/alpha/permissions/abcd1234/respond', { decision: 'allow', answers: ['1'], model: 'sonnet' });
  assert.deepEqual([nf.status, nf.code], [404, 'NOT_FOUND']);
});
