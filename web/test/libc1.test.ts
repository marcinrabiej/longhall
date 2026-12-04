// Armory > Library 0.23.3 (contract C1): roles in the WHERE IT GOES table, the role's project, copy actions, the line
// diff and the age of the view. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageText, groupedRoles, projectName, repoSkillRoleRows, roleGroup, roleRow, rolesByProject, skillGrid, type Binding, type LibraryData, type LibRole } from '../src/library.ts';
import {
  copyActions, copyDiffModel, copyDiffUrl, copyKey, copyReplaceBody, copyReplaceModel, copyTakeBody, copyTakeModel, diffParts, lineDiff, ROLE_PROJECT_HELP,
  roleProjectBody, roleProjectChoices, roleRowBody, targetRef, TAKE_WARNING, type CopyDiff, type ImportPreview,
} from '../src/libedit.ts';

const ALL = ['claude', 'codex', 'antigravity'];
const APP = 'example.com/acme/app', WEB = 'example.com/acme/web';
const bind = (id: string, section: string, kind: 'skill' | 'role', name: string, machines: string[], target: any = { type: 'all' }): Binding => ({ id, item: { section, kind, name }, target, machines, tools: ALL });
const role = (name: string, x: Partial<LibRole> = {}): LibRole => ({ name, title: null, description: null, model: null, effort: null, permissionMode: null, extends: null, skills: [], errors: [], bindings: [], skillList: [], settingsHash: `h-${name}`, project: null, projectName: null, ...x });
const skill = (name: string, bindings: string[]) => ({ name, description: null, hash: 'h', files: 1, bindings, copies: [] });

function lib(): LibraryData {
  return {
    sections: [
      { id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/armory', errors: [],
        skills: [skill('release-notes', ['b_rn', 'b_app']), skill('print', [])],
        roles: [
          role('ops', { skillList: ['private/release-notes'] }),
          role('reviewer'),
          role('app-release', { project: APP, projectName: 'app', skillList: ['personal/release-notes'] }),
          role('web-dev', { project: WEB, projectName: 'web' }),
          role('keeper', { skills: ['release-notes'] }),
        ] },
      { id: 'acme', title: 'acme', kind: 'team', node: 'alpha', path: '~/acme', errors: [], skills: [skill('code-review', [])],
        roles: [role('ops', { skillList: [] }), role('auditor', { settingsHash: undefined })] },
    ],
    bindings: [bind('b_rn', 'personal', 'skill', 'release-notes', ['alpha']), bind('b_app', 'personal', 'skill', 'release-notes', ['alpha'], { type: 'project', project: APP, mode: 'link' })],
    inProjects: [], nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }],
    tools: [], check: { ok: true, places: 0, count: 0, differences: [] }, loadErrors: [], projectsError: null,
  };
}

test('role rows: global roles under All projects (every section), project roles under their project, a placeholder row for a project with roles only', () => {
  const g = skillGrid(lib(), 'personal', 'release-notes', ['b_rn', 'b_app']);
  assert.deepEqual(g.rows.map(r => [r.key, !!r.placeholder]), [['all', false], [`project:${APP}`, false], [`project:${WEB}`, true]]);
  const [all, app, web] = g.rows;
  assert.deepEqual(all.roles.map(r => r.key), ['acme/auditor', 'personal/keeper', 'personal/ops', 'acme/ops', 'personal/reviewer']);
  assert.deepEqual(app.roles.map(r => r.role.name), ['app-release']);
  assert.deepEqual(web.roles.map(r => r.role.name), ['web-dev']);
  assert.equal(web.label, 'web', 'the role carries the project name');
  assert.equal(web.cells.alpha.bound, false); assert.equal(web.cells.alpha.covered, true, 'All projects delivers on alpha'); assert.equal(web.cells.beta.covered, false);
  assert.equal(g.roleCount, 7);
  const ops = all.roles.find(r => r.key === 'personal/ops')!;
  assert.equal(ops.inRole, true); assert.deepEqual(ops.refs, ['private/release-notes'], 'the private alias counts'); assert.equal(ops.testKey, 'personal/ops', 'two sections have an ops role');
  assert.equal(ops.otherSection, false);
  const acmeOps = all.roles.find(r => r.key === 'acme/ops')!;
  assert.equal(acmeOps.inRole, false); assert.equal(acmeOps.otherSection, true); assert.equal(acmeOps.sectionTitle, 'acme');
  const keeper = all.roles.find(r => r.key === 'personal/keeper')!;
  assert.deepEqual([keeper.inRole, keeper.copy, keeper.editable, keeper.testKey], [true, true, false, 'keeper']);
  const auditor = all.roles.find(r => r.key === 'acme/auditor')!;
  assert.equal(auditor.editable, false); assert.match(auditor.why!, /does not edit/);
  assert.equal(app.roles[0].inRole, true);
});

test('role rows: no roles keeps the grid as it was; a project row without bindings is not added without roles', () => {
  const l = lib();
  for (const s of l.sections) s.roles = [];
  const g = skillGrid(l, 'personal', 'print', []);
  assert.deepEqual(g.rows.map(r => r.key), ['all']);
  assert.equal(g.roleCount, 0); assert.equal(g.empty, true);
});

test('roleRow: a copy in the role named by skillRefs, a repository skill', () => {
  const l = lib();
  const r = role('x', { skillRefs: [{ ref: null, name: 'release-notes', kind: 'copy', exists: true, status: 'with-role', alreadyOn: [], conflictOn: [] }] });
  const row = roleRow(l, 'personal', r, { kind: 'library', section: 'personal', name: 'release-notes' });
  assert.deepEqual([row.inRole, row.copy, row.editable], [true, true, false]);
  const repo = roleRow(l, 'personal', role('y', { skillList: [`repo:${APP}/guide`] }), { kind: 'repo', project: APP, name: 'guide' });
  assert.deepEqual([repo.inRole, repo.refs, repo.copy], [true, [`repo:${APP}/guide`], false]);
  const rows = repoSkillRoleRows(l, WEB, 'guide');
  assert.deepEqual(rows.project.map(x => x.role.name), ['web-dev']);
  assert.equal(rows.global.length, 5);
});

test('roleRowBody: tick adds the reference, untick removes the exact strings, built from the newest view', () => {
  const l = lib();
  const t = { kind: 'library' as const, section: 'personal', name: 'release-notes' };
  assert.deepEqual(roleRowBody(l, 'personal', 'reviewer', t, true), { section: 'personal', role: 'reviewer', add: ['personal/release-notes'], expectHash: 'h-reviewer' });
  assert.deepEqual(roleRowBody(l, 'personal', 'ops', t, false), { section: 'personal', role: 'ops', remove: ['private/release-notes'], expectHash: 'h-ops' });
  assert.equal(roleRowBody(l, 'personal', 'ops', t, true), null, 'already listed: nothing to send');
  assert.equal(roleRowBody(l, 'personal', 'ghost', t, true), null);
  assert.deepEqual(roleRowBody(l, 'acme', 'ops', t, true), { section: 'acme', role: 'ops', add: ['personal/release-notes'], expectHash: 'h-ops' });
  const repo = { kind: 'repo' as const, project: APP, name: 'guide' };
  assert.equal(targetRef(repo), `repo:${APP}/guide`);
  assert.deepEqual(roleRowBody(l, 'personal', 'reviewer', repo, true), { section: 'personal', role: 'reviewer', add: [`repo:${APP}/guide`], expectHash: 'h-reviewer' });
});

test('role project: body, choices with Global first and an unknown id, the help line', () => {
  assert.deepEqual(roleProjectBody('personal', role('ops'), APP), { section: 'personal', role: 'ops', project: APP, expectHash: 'h-ops' });
  assert.deepEqual(roleProjectBody('personal', role('ops'), ''), { section: 'personal', role: 'ops', project: null, expectHash: 'h-ops' });
  const projects = [{ id: WEB, name: 'web' }, { id: APP, name: 'app' }];
  assert.deepEqual(roleProjectChoices(projects, null).map(c => c.label), ['Global (no project)', 'app', 'web']);
  const unk = roleProjectChoices(projects, 'example.com/acme/ghost', null);
  assert.deepEqual(unk[3], { value: 'example.com/acme/ghost', label: 'example.com/acme/ghost (not registered)', unknown: true });
  assert.deepEqual(roleProjectChoices(null, APP, 'app').map(c => c.label), ['Global (no project)', 'app'], 'before the projects are read the current one is kept');
  assert.match(ROLE_PROJECT_HELP, /does not change where the role is delivered/);
});

test('Roles list: Global first, then by project name; projectName falls back to the role', () => {
  const l = lib();
  assert.deepEqual(groupedRoles(l, l.sections[0].roles).map(x => `${x.group}:${x.role.name}`), ['Global:keeper', 'Global:ops', 'Global:reviewer', 'app:app-release', 'web:web-dev']);
  assert.equal(roleGroup(l, { project: null }), 'Global');
  assert.equal(projectName(l, WEB), 'web');
  const { global, projects } = rolesByProject(l);
  assert.equal(global.length, 5); assert.deepEqual([...projects.keys()], [APP, WEB]);
});

test('copies: actions per state, keys, bodies', () => {
  assert.deepEqual(copyActions({ state: 'differs' }), { diff: true, take: true, replace: true });
  assert.deepEqual(copyActions({ state: 'same' }), { diff: false, take: false, replace: true });
  assert.deepEqual(copyActions({ state: 'link', link: true }), { diff: false, take: false, replace: true });
  const c = { projectId: APP, node: 'alpha', dir: 'claude' as const };
  assert.equal(copyKey(c), `${APP}-alpha-claude`);
  assert.equal(copyDiffUrl('personal', 'release-notes', c), `/api/armory/library/copy-diff?section=personal&name=release-notes&project=${encodeURIComponent(APP)}&machine=alpha&dir=claude`);
  assert.deepEqual(copyTakeBody('personal', 'release-notes', c), { from: { type: 'project', project: APP, machine: 'alpha', dir: 'claude', name: 'release-notes' }, section: 'personal', replace: true });
  assert.deepEqual(copyTakeBody('personal', 'release-notes', c, true).confirm, true);
  const l = { bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], hash: 'bh1' } };
  assert.deepEqual(copyReplaceBody(l, 'personal', 'release-notes', c), { section: 'personal', name: 'release-notes', project: APP, machine: 'alpha', dir: 'claude', expectHash: 'bh1' });
  assert.deepEqual(copyReplaceBody(l, 'personal', 'release-notes', c, true), { section: 'personal', name: 'release-notes', project: APP, machine: 'alpha', dir: 'claude', confirm: true, expectHash: 'bh1' });
});

test('copies: replace dry run and refusal, take preview', () => {
  const ok = copyReplaceModel({ dryRun: true, refused: null, copy: { path: '~/dev/app/.claude/skills/release-notes', tracked: false, hash: 'x' }, backup: '~/.local/state/longhall/backups/b1', binding: { result: 'created', summary: 'release-notes -> app on alpha (local link)' }, next: 'the link appears at the next deploy' });
  assert.equal(ok.move, '~/dev/app/.claude/skills/release-notes is moved to ~/.local/state/longhall/backups/b1 (never deleted).');
  assert.deepEqual([ok.canConfirm, ok.binding, ok.next, ok.tracked], [true, 'release-notes -> app on alpha (local link)', 'the link appears at the next deploy', false]);
  const no = copyReplaceModel({ dryRun: true, refused: 'tracked in git: Longhall never removes tracked files; keep this skill in the repository with the mode Copy in repository instead' });
  assert.deepEqual([no.canConfirm, no.tracked], [false, true]);
  const pv = (x: Partial<ImportPreview>): ImportPreview => ({ dryRun: true, written: false, section: 'personal', name: 'release-notes', from: {}, description: null, files: [], count: 2, bytes: 120, hash: 'h', exists: true, same: false,
    diff: { added: [], removed: [], changed: ['SKILL.md'] }, licence: null, source: {}, refused: 'personal already has a skill release-notes with other files', notes: [], ...x });
  const m = copyTakeModel(pv({}));
  assert.deepEqual([m.change, m.warning, m.refused, m.canConfirm, m.summary], ['In the library skill: changed SKILL.md.', TAKE_WARNING, null, true, '2 files, 120 B']);
  assert.equal(copyTakeModel(pv({ same: true, diff: null, refused: null })).canConfirm, false);
  assert.equal(copyTakeModel(pv({ exists: true, same: false, refused: 'x' })).refused, null, 'the "already exists" refusal is what replace answers');
  assert.equal(copyTakeModel(pv({ exists: false, refused: 'not a skill folder' })).refused, 'not a skill folder');
});

test('lineDiff: unchanged, removed, added with line numbers; removed before added in a block', () => {
  const d = lineDiff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n');
  assert.deepEqual(d.map(l => `${l.t}${l.text}`), [' a', '-b', '+B', ' c', ' d', '+e']);
  assert.deepEqual(d.map(l => [l.a, l.b]), [[1, 1], [2, null], [null, 2], [3, 3], [4, 4], [null, 5]]);
  assert.deepEqual(lineDiff('same', 'same').map(l => l.t), [' ']);
  assert.deepEqual(lineDiff('', 'x\ny').map(l => `${l.t}${l.text}`), ['+x', '+y']);
  assert.deepEqual(lineDiff('x\r\ny', 'x\ny').map(l => l.t), [' ', ' '], 'CRLF and LF lines compare equal');
  const mid = lineDiff('1\n2\nX\n3\n4', '1\n2\n3\nY\n4');
  assert.deepEqual(mid.map(l => `${l.t}${l.text}`), [' 1', ' 2', '-X', ' 3', '+Y', ' 4']);
});

test('diffParts folds long unchanged stretches, keeping context around changes', () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`);
  const b = [...a]; b[10] = 'changed';
  const parts = diffParts(lineDiff(a.join('\n'), b.join('\n')), 2);
  assert.deepEqual(parts.map(p => p.kind === 'skip' ? `skip ${p.count}` : `lines ${p.lines.length}`), ['skip 8', 'lines 6', 'skip 7']);
  assert.deepEqual(diffParts(lineDiff('a', 'a')), [{ kind: 'skip', count: 1 }]);
});

test('copyDiffModel: summary, changed text files with a diff, binary and missing contents noted, truncated', () => {
  const d: CopyDiff = {
    library: { hash: 'l', files: 3 }, copy: { hash: 'c', files: 3, tracked: false, path: '~/dev/app/.claude/skills/release-notes' }, same: false, truncated: true,
    files: [
      { path: 'template.md', state: 'same', text: true },
      { path: 'SKILL.md', state: 'changed', text: true, library: 'a\nb\n', copy: 'a\nc\n' },
      { path: 'logo.png', state: 'changed', text: false },
      { path: 'big.md', state: 'changed', text: true },
      { path: 'extra.md', state: 'only-copy', text: true, copy: 'x' },
      { path: 'old.md', state: 'only-library', text: true },
    ],
  };
  const m = copyDiffModel(d);
  assert.equal(m.summary, '6 files: 3 changed, 1 only in the library, 1 only in the copy.');
  assert.deepEqual(m.files.map(f => `${f.path}:${f.stateText}`), ['big.md:changed', 'extra.md:only in the copy', 'logo.png:changed', 'old.md:only in the library', 'SKILL.md:changed', 'template.md:same']);
  const sk = m.files.find(f => f.path === 'SKILL.md')!;
  assert.deepEqual([sk.added, sk.removed, sk.note], [1, 1, null]);
  assert.match(m.files.find(f => f.path === 'logo.png')!.note!, /binary/);
  assert.match(m.files.find(f => f.path === 'big.md')!.note!, /not included/);
  assert.match(m.truncated!, /cut/);
  assert.equal(copyDiffModel({ ...d, same: true, truncated: false, files: [] }).summary, 'The copy is the same as the library skill.');
});

test('ageText: nothing under a minute, minutes, hours, days; bad input is null', () => {
  const now = Date.parse('2026-11-24T12:00:00Z');
  assert.equal(ageText('2026-11-24T11:59:30Z', now), null);
  assert.equal(ageText('2026-11-24T11:57:00Z', now), 'as of 3 min ago');
  assert.equal(ageText('2026-11-24T09:30:00Z', now), 'as of 2 h ago');
  assert.equal(ageText('2026-11-22T12:00:00Z', now), 'as of 2 days ago');
  assert.equal(ageText(null, now), null); assert.equal(ageText('nonsense', now), null);
});
