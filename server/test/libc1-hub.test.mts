// Contract C1 (0.23.3) sections 1 and 2 through the server API with two REAL agents (libperf-fixture.mts): a role's
// project (library view, the role-project route with its hash check, refusals, a file write and a proposal, never
// delivered) and the actions on a hand-made copy of a library skill in a project folder (tracked and link on the
// copies, the file diff with its limits, copy-replace: dry run, the move into the backups, the link-mode binding,
// pending, the deploy with a clean git status, and every refusal leaving everything as it was; an agent too old).
// Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, lstatSync, symlinkSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setupPerf, Perf, put, skillMd, pidOf, git } from './libperf-fixture.mjs';
import { COPY_REFUSALS } from '../../agent/src/armory/libproj.mjs';

let P: Perf;
before(async () => { P = await setupPerf('longhall-libc1-'); }, { timeout: 180000 } as any);
after(async () => { await P?.teardown(); });

const lib = (fresh = false) => P.J(`/api/armory/library${fresh ? '?fresh=1' : ''}`);
const role = (l: any, name: string) => l.sections.find((s: any) => s.id === 'me').roles.find((r: any) => r.name === name);
const skill = (l: any, name: string) => l.sections.find((s: any) => s.id === 'me').skills.find((s: any) => s.name === name);
// the same on every machine: no global excludes file of the machine running the test. A project's
// .claude/settings.local.json (team settings from the armory) is personal and kept out of git by Claude Code's own
// global ignore, so it is not counted here (on CI there is no global ignore; on a developer's machine there is)
const statusOf = (dir: string) => git(dir, '-c', 'core.excludesFile=/dev/null', 'status', '--porcelain', '--untracked-files=all').split('\n').filter(l => l.trim() && !l.endsWith('.claude/settings.local.json')).join('\n').trim();
const err = async (path: string, body?: any) => { const r = await P.req(path, body); assert.ok(r.status >= 400, JSON.stringify(r.j).slice(0, 300)); return { status: r.status, code: r.j?.error?.code, message: r.j?.error?.message, data: r.j?.error?.data }; };
const APP = pidOf('app'), WEB = pidOf('web');

test('role project: shown on role items, written with the hash check, never delivered', async () => {
  const l0 = await lib();
  const ops0 = role(l0, 'ops');
  assert.deepEqual([ops0.project, ops0.projectName, ops0.projectNote], [null, null, null]);
  const w = await P.J('/api/armory/library/role-project', { section: 'me', role: 'ops', project: APP, expectHash: ops0.settingsHash });
  assert.deepEqual([w.ok, w.changed, w.role.section, w.role.name, w.role.project], [true, true, 'me', 'ops', APP]);
  assert.notEqual(w.role.settingsHash, ops0.settingsHash, 'the project is part of the settings hash');
  const r1 = role(w.library, 'ops');
  assert.deepEqual([r1.project, r1.projectName, r1.projectNote, r1.settingsHash], [APP, 'app', null, w.role.settingsHash]);
  const file = JSON.parse(readFileSync(join(P.personal, 'roles', 'ops', 'longhall.json'), 'utf8'));
  assert.deepEqual(file, { title: 'Ops', skills: ['me/skill-01', 'me/skill-07'], project: APP }, 'other keys kept');
  assert.match(git(P.personal, 'log', '-1', '--format=%s'), /Role ops: project example\.com\/acme\/app/);
  // the same again: unchanged; an older hash: STALE with the current one
  const same = await P.J('/api/armory/library/role-project', { section: 'me', role: 'ops', project: APP, expectHash: w.role.settingsHash });
  assert.equal(same.changed, false);
  const st = await err('/api/armory/library/role-project', { section: 'me', role: 'ops', project: null, expectHash: ops0.settingsHash });
  assert.deepEqual([st.status, st.code, st.data.current.settingsHash, st.data.current.project], [409, 'STALE', w.role.settingsHash, APP]);
  const unk = await err('/api/armory/library/role-project', { section: 'me', role: 'ops', project: 'example.com/acme/ghost', expectHash: w.role.settingsHash });
  assert.deepEqual([unk.status, unk.code], [400, 'PARAMS']);
  assert.match(unk.message, /unknown project example\.com\/acme\/ghost/);
  assert.equal((await err('/api/armory/library/role-project', { section: 'me', role: 'ops', project: 'not a project', expectHash: w.role.settingsHash })).code, 'PARAMS');
  assert.equal((await err('/api/armory/library/role-project', { section: 'me', role: 'nope', project: null, expectHash: 'x' })).status, 404);
  // delivered without the key (agents refuse unknown keys): a deploy of alpha
  const d = await P.J('/api/armory/deploy', { nodes: ['alpha'], confirm: true });
  assert.equal(d.results[0].ok, true, d.results[0].error);
  const delivered = JSON.parse(readFileSync(join(P.nodes.alpha.state, 'armory', 'roles', 'ops', 'longhall.json'), 'utf8'));
  assert.equal('project' in delivered, false);
  // back to a global role: the key goes
  const g = await P.J('/api/armory/library/role-project', { section: 'me', role: 'ops', project: null, expectHash: w.role.settingsHash });
  assert.deepEqual([g.changed, g.role.project, role(g.library, 'ops').project], [true, null, null]);
  assert.equal('project' in JSON.parse(readFileSync(join(P.personal, 'roles', 'ops', 'longhall.json'), 'utf8')), false);
});

test('role project through a file write and a proposal; an unknown id is a note; a bad value is refused', async () => {
  const path = 'roles/release/longhall.json';
  await P.J('/api/armory/armories/me/file', { path, content: JSON.stringify({ title: 'Release', project: 'example.com/acme/ghost' }, null, 2) + '\n' });
  const r = role(await lib(), 'release');
  assert.deepEqual([r.project, r.projectName, r.projectNote], ['example.com/acme/ghost', null, 'project example.com/acme/ghost is not in the projects registry']);
  assert.deepEqual(r.errors, [], 'a note, not an error');
  const bad = await err('/api/armory/armories/me/file', { path, content: JSON.stringify({ title: 'Release', project: 42 }) });
  assert.equal(bad.code, 'BAD_ROLE');
  const pr = await P.J('/api/armory/proposals', { armory: 'me', title: 'Release belongs to web', files: [{ path, content: JSON.stringify({ title: 'Release', project: WEB }, null, 2) + '\n' }] });
  await P.J(`/api/armory/proposals/${pr.id}/accept`, {});
  const r2 = role(await lib(), 'release');
  assert.deepEqual([r2.project, r2.projectName], [WEB, 'web']);
});

test('copies carry tracked and link', async () => {
  const l = await lib(true);
  const c5 = skill(l, 'skill-05').copies.find((c: any) => c.projectId === WEB && c.node === 'alpha');
  assert.deepEqual([c5.dir, c5.tracked, c5.link, c5.state], ['claude', true, false, 'differs']);
  const c4 = skill(l, 'skill-04').copies.find((c: any) => c.projectId === APP && c.node === 'alpha');
  assert.deepEqual([c4.dir, c4.tracked, c4.link, c4.state], ['claude', false, false, 'differs']);
});

test('copy-diff: file states, contents of text files, the limits', async () => {
  const q = (name: string, project: string, machine: string, dir = 'claude') => `/api/armory/library/copy-diff?section=me&name=${name}&project=${encodeURIComponent(project)}&machine=${machine}&dir=${dir}`;
  const d = await P.J(q('skill-04', APP, 'alpha'));
  assert.equal(d.same, false);
  assert.deepEqual([d.library.files, d.copy.files, d.copy.tracked, d.truncated], [1, 1, false, false]);
  assert.match(d.copy.path, /dev\/app\/\.claude\/skills\/skill-04$/);
  assert.deepEqual(d.files.map((f: any) => [f.path, f.state, f.text]), [['SKILL.md', 'changed', true]]);
  assert.equal(d.files[0].copy, skillMd('skill-04'));
  assert.match(d.files[0].library, /skill-04 body/);
  // a copy of a big skill: same files carry no content, a file over 64 KB none either (truncated), one only in the copy
  const big = join(P.checkout('alpha', 'cli'), '.claude', 'skills', 'skill-01');
  for (const f of readdirSync(join(P.personal, 'skills', 'skill-01'), { recursive: true }) as string[]) {
    const src = join(P.personal, 'skills', 'skill-01', f);
    if (lstatSync(src).isFile()) put(join(big, f), readFileSync(src, 'utf8'));
  }
  put(join(big, 'ref', 'part-2.md'), 'x'.repeat(70 * 1024));
  put(join(big, 'mine.md'), 'only here\n');
  const d2 = await P.J(q('skill-01', pidOf('cli'), 'alpha'));
  const by = Object.fromEntries(d2.files.map((f: any) => [f.path, f]));
  assert.equal(d2.files.length, 21);
  assert.equal(by['SKILL.md'].state, 'same');
  assert.equal('library' in by['SKILL.md'], false);
  assert.equal(by['ref/part-2.md'].state, 'changed');
  assert.equal('copy' in by['ref/part-2.md'], false, 'over 64 KB: no content');
  assert.deepEqual([by['mine.md'].state, by['mine.md'].copy], ['only-copy', 'only here\n']);
  assert.equal(d2.truncated, true);
  assert.equal((await err(q('skill-01', pidOf('cli'), 'alpha', 'nope'))).code, 'PARAMS');
  assert.equal((await err(q('nope', APP, 'alpha'))).status, 404);
});

test('copy-replace: dry run, refusals with nothing written, confirm moves the copy and binds; the deploy links it', async () => {
  const hashNow = async () => (await lib()).bindingsFile.hash as string;
  const body = (name: string, project: string, dir = 'claude', machine = 'alpha') => ({ section: 'me', name, project, machine, dir });
  // beta: skill-13 is not a global skill there (alpha has every skill globally: a copy there would be loaded once)
  const appB = P.checkout('beta', 'app');
  put(join(appB, '.claude', 'skills', 'skill-13', 'SKILL.md'), skillMd('skill-13', 'hand-made'));
  // refusals: tracked, a foreign link, a linked skills folder - 200 with refused, nothing changes, with or without confirm
  const api = P.checkout('alpha', 'api');
  mkdirSync(join(api, '.claude', 'skills'), { recursive: true });
  put(join(P.nodes.alpha.home, 'elsewhere', 'skill-06', 'SKILL.md'), skillMd('skill-06'));
  symlinkSync(join(P.nodes.alpha.home, 'elsewhere', 'skill-06'), join(api, '.claude', 'skills', 'skill-06'));
  // docs: .agents/skills itself is a link to a folder elsewhere
  const docs = P.checkout('alpha', 'docs');
  const moved = join(P.nodes.alpha.home, 'docs-agents');
  put(join(moved, 'skills', 'skill-09', 'SKILL.md'), skillMd('skill-09'));
  rmSync(join(docs, '.agents'), { recursive: true });
  mkdirSync(join(docs, '.agents'));
  symlinkSync(join(moved, 'skills'), join(docs, '.agents', 'skills'));
  for (const [b, why] of [[body('skill-05', WEB), COPY_REFUSALS.tracked], [body('skill-06', pidOf('api')), COPY_REFUSALS.foreignLink], [body('skill-09', pidOf('docs'), 'agents'), COPY_REFUSALS.folderLink]] as const) {
    for (const confirm of [false, true]) {
      const h = await hashNow();
      const r = await P.J('/api/armory/library/copy-replace', { ...b, expectHash: h, confirm });
      assert.equal(r.dryRun, true);
      assert.equal(r.refused, why, `${b.name}: ${r.refused}`);
      assert.equal(await hashNow(), h, 'bindings.json unchanged');
    }
  }
  assert.equal(COPY_REFUSALS.tracked, 'tracked in git: Longhall never removes tracked files; keep this skill in the repository with the mode Copy in repository instead');
  assert.ok(existsSync(join(P.checkout('alpha', 'web'), '.claude', 'skills', 'skill-05', 'SKILL.md')));
  assert.ok(lstatSync(join(api, '.claude', 'skills', 'skill-06')).isSymbolicLink());
  assert.ok(existsSync(join(moved, 'skills', 'skill-09', 'SKILL.md')));
  // a stale hash, an agent too old
  assert.equal((await err('/api/armory/library/copy-replace', { ...body('skill-04', APP), expectHash: 'old' })).code, 'STALE');
  const m = P.hub.get('beta');
  const features = m.conn.info.features;
  try {
    m.conn.info = { ...m.conn.info, features: features.filter((f: string) => f !== 'library-copy-replace') };
    const old = await err('/api/armory/library/copy-replace', { ...body('skill-04', APP, 'claude', 'beta'), expectHash: await hashNow() });
    assert.deepEqual([old.status, old.code], [501, 'UNSUPPORTED']);
    assert.match(old.message, /too old/);
  } finally { m.conn.info = { ...m.conn.info, features }; }
  // alpha has skill-04 as a global skill: replacing its copy there says it is loaded once
  const g = await P.J('/api/armory/library/copy-replace', { ...body('skill-04', APP), expectHash: await hashNow() });
  assert.deepEqual([g.refused, g.copy.tracked], [null, false]);
  assert.match(g.next, /global skill on alpha already/);
  // the dry run of an untracked copy
  const h0 = await hashNow();
  const dry = await P.J('/api/armory/library/copy-replace', { ...body('skill-13', APP, 'claude', 'beta'), expectHash: h0 });
  assert.deepEqual([dry.dryRun, dry.refused, dry.copy.tracked, dry.binding.result], [true, null, false, 'created']);
  assert.match(dry.copy.path, /dev\/app\/\.claude\/skills\/skill-13$/);
  assert.match(dry.backup, /armory\/backups\/[^/]+\/projects\/dev__app\/claude\/skill-13$/);
  assert.match(dry.next, /next deploy of beta puts the library version there/);
  assert.equal(await hashNow(), h0, 'a dry run writes nothing');
  assert.ok(existsSync(join(appB, '.claude', 'skills', 'skill-13', 'SKILL.md')));
  // confirm
  const w = await P.J('/api/armory/library/copy-replace', { ...body('skill-13', APP, 'claude', 'beta'), expectHash: h0, confirm: true });
  assert.equal(w.written, true);
  assert.equal(existsSync(join(appB, '.claude', 'skills', 'skill-13')), false, 'moved away');
  const backup = w.backup.replace(/^~/, P.nodes.beta.home);
  assert.equal(readFileSync(join(backup, 'SKILL.md'), 'utf8'), skillMd('skill-13', 'hand-made'), 'kept in the backups');
  const rec = w.library.bindings.find((b: any) => b.item.name === 'skill-13' && b.target.type === 'project');
  assert.deepEqual([rec.target, rec.machines, rec.tools], [{ type: 'project', project: APP, mode: 'link' }, ['beta'], ['claude']]);
  assert.equal(w.hash, w.library.bindingsFile.hash);
  assert.equal(skill(w.library, 'skill-13').copies.filter((c: any) => c.projectId === APP && c.node === 'beta').length, 0, 'the copy is gone from the view');
  const place = w.library.projectPlaces.find((x: any) => x.name === 'skill-13' && x.node === 'beta');
  assert.equal(place.state, 'pending');
  const p = await P.J('/api/armory/library/pending');
  assert.ok(p.items.some((i: any) => i.node === 'beta' && i.item === `project:${APP}|.claude/skills/skill-13|main` && i.action === 'create'), 'pending shows the place to create');
  const d = await P.J('/api/armory/library/deploy', { confirm: true, expectHash: p.hash });
  assert.ok(d.ok, JSON.stringify(d.results.map((r: any) => r.error)));
  const link = join(appB, '.claude', 'skills', 'skill-13');
  assert.ok(lstatSync(link).isSymbolicLink(), 'the deploy links the library copy');
  assert.equal(readFileSync(join(link, 'SKILL.md'), 'utf8'), readFileSync(join(P.personal, 'skills', 'skill-13', 'SKILL.md'), 'utf8'));
  assert.equal(statusOf(appB), '', 'git status stays clean');
  // now Longhall manages it: refused
  const again = await P.J('/api/armory/library/copy-replace', { ...body('skill-13', APP, 'claude', 'beta'), expectHash: await hashNow() });
  assert.equal(again.refused, COPY_REFUSALS.owned);
});
