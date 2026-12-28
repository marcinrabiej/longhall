// Armory > Library 0.23.4 (contract C2) and "answer on another model": the pure functions of web/src/libc2.ts. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffParts, lineDiff } from '../src/libedit.ts';
import {
  ANSWER_ON_MODEL_HELP, answerBody, answerLabel, answerOnModelOffered, answerPhase, answerResult, builtinCustomizeBody, builtinFileUrl, builtinModel,
  builtinSkillCopyBody, COMMIT_LABEL, defaultDiffMode, extendsBuiltin, firstFile, modelLabel, overlayBody, overlayUrl, pendingModelText, removeBody, removedText,
  removeModel, roleOwnSkills, roleSaveBody, roleSettingsBody, roleSettingsForm, roleUrl, sideBySide, sideBySideLines, TRACKED_WARNING, viewerFiles,
  type BuiltinRole, type LibraryC2,
} from '../src/libc2.ts';

test('side by side: unchanged lines on both sides, a changed block paired in order, the longer side padded', () => {
  const lines = lineDiff('a\nb\nc\nd\n', 'a\nB\nC\nX\nd\n');
  const rows = sideBySideLines(lines);
  assert.deepEqual(rows.map(r => r.kind === 'line' ? [r.left.t, r.left.text, r.left.n, r.right.t, r.right.text, r.right.n] : r.count), [
    [' ', 'a', 1, ' ', 'a', 1],
    ['-', 'b', 2, '+', 'B', 2],
    ['-', 'c', 3, '+', 'C', 3],
    [null, '', null, '+', 'X', 4],
    [' ', 'd', 4, ' ', 'd', 5],
  ]);
  // only removed lines: the right side is empty
  const del = sideBySideLines(lineDiff('a\nb\n', 'a\n'));
  assert.deepEqual(del.map(r => r.kind === 'line' && [r.left.t, r.right.t]), [[' ', ' '], ['-', null]]);
});

test('side by side keeps the folded stretches as skip rows', () => {
  const a = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  const b = a.replace('line 10', 'line ten');
  const rows = sideBySide(diffParts(lineDiff(a, b)));
  assert.equal(rows[0].kind, 'skip');
  assert.equal((rows[0] as any).count, 7);
  const changed = rows.find(r => r.kind === 'line' && r.left.t === '-') as any;
  assert.deepEqual([changed.left.text, changed.right.text], ['line 10', 'line ten']);
  assert.equal(rows.at(-1)!.kind, 'skip');
  assert.equal(defaultDiffMode(1440), 'split');
  assert.equal(defaultDiffMode(390), 'unified');
});

test('viewer files: SKILL.md first, text from utf8 content, binary and large files say why, lazy files load later', () => {
  const fs = viewerFiles([
    { path: 'template.md', encoding: 'utf8', content: '# T\n', size: 4 },
    { path: 'logo.png', encoding: 'base64', content: 'xx', size: 8 },
    { path: 'SKILL.md', encoding: 'utf8', content: 'hello', size: 5 },
    { path: 'longhall.json', encoding: 'utf8', content: '{}', size: 2 },
  ], { hide: ['longhall.json'] });
  assert.deepEqual(fs.map(f => f.path), ['SKILL.md', 'logo.png', 'template.md']);
  assert.deepEqual(fs.map(f => [f.text, f.why, f.markdown, f.loaded]), [['hello', null, true, true], [null, 'binary file, not shown', false, true], ['# T\n', null, true, true]]);
  const lazy = viewerFiles([{ path: 'skills/a/SKILL.md', size: 10 }, { path: 'ROLE.md', size: 3 }, { path: 'big.md', size: 400 * 1024 }], { lazy: true });
  assert.deepEqual(lazy.map(f => [f.path, f.loaded, f.why, f.size]), [['ROLE.md', false, null, '3 B'], ['big.md', true, 'over 256 KB, not shown', '400 KB'], ['skills/a/SKILL.md', false, null, '10 B']]);
  assert.equal(firstFile(lazy, 'skills/a/SKILL.md'), 'skills/a/SKILL.md');
  assert.equal(firstFile(lazy, 'nope'), 'ROLE.md');
  assert.equal(firstFile([], null), null);
});

const BR = (x: Partial<BuiltinRole> = {}): BuiltinRole => ({
  name: 'jarl', title: 'Coordinator', description: 'Coordinates the sessions.', settings: { model: 'opus', effort: 'high' },
  machines: [{ node: 'alpha', present: true, hash: 'aaaaaaaaaaaa' }, { node: 'beta', present: true, hash: 'aaaaaaaaaaaa' }, { node: 'gamma', present: false, hash: null }],
  same: true, files: [{ path: 'ROLE.md', size: 100 }, { path: 'skills/orders/SKILL.md', size: 50 }, { path: 'skills/orders/ref.md', size: 10 }],
  skills: [{ name: 'orders', description: 'The order board', files: 2, hash: 'k1' }, { name: 'handoff', description: null, files: 1, hash: 'k2' }],
  layer: null, overlays: [{ node: 'beta', bytes: 120, hash: 'o1' }], ...x,
});

test('built-in role model: settings, machines and versions, the action, skills and local additions', () => {
  const m = builtinModel(BR());
  assert.deepEqual(m.facts, [['Model', 'opus'], ['Effort', 'high']]);
  assert.equal(m.versions, 'The same version on alpha, beta.');
  assert.deepEqual(m.machines.map(x => [x.node, x.present, x.text]), [['alpha', true, 'version aaaaaaaa'], ['beta', true, 'version aaaaaaaa'], ['gamma', false, 'not present or offline']]);
  assert.equal(m.action, 'customize');
  assert.equal(m.layer, null);
  assert.deepEqual(m.skills.map(s => [s.name, s.files, s.customized, s.canCustomize, s.paths]), [['orders', '2 files', false, false, ['skills/orders/SKILL.md', 'skills/orders/ref.md']], ['handoff', '1 file', false, false, []]]);
  assert.deepEqual(m.overlays, [{ node: 'alpha', exists: false, text: 'none' }, { node: 'beta', exists: true, text: '120 B' }]);
  assert.equal(m.promptMachine, 'alpha');
  // different versions and a layer
  const lib = { sections: [{ id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '', errors: [], skills: [], roles: [] }] } as any;
  const d = builtinModel(BR({ same: false, machines: [{ node: 'alpha', present: true, hash: 'aaaaaaaaaaaa' }, { node: 'beta', present: true, hash: 'bbbbbbbbbbbb' }],
    layer: { section: 'personal', role: 'jarl', replacePrompt: true, settingsHash: 'ls1', skills: ['orders'] } }), lib);
  assert.match(d.versions, /^Different versions: alpha aaaaaaaa, beta bbbbbbbb\./);
  assert.equal(d.action, 'open-layer');
  assert.deepEqual(d.layer, { section: 'personal', sectionTitle: 'Private', role: 'jarl', replacePrompt: true });
  assert.deepEqual(d.skills.map(s => [s.name, s.customized, s.canCustomize]), [['orders', true, false], ['handoff', false, true]]);
  assert.equal(builtinModel(BR({ machines: [{ node: 'beta', present: true, hash: null }] })).versions, 'Present on beta only.');
  assert.equal(builtinModel(BR({ machines: [{ node: 'beta', present: false, hash: null }], overlays: [] })).versions, 'Not present on any machine that answered.');
  assert.equal(builtinModel(BR({ title: null })).title, 'jarl');
});

test('built-in routes and bodies', () => {
  assert.equal(builtinFileUrl('jarl', 'skills/orders/SKILL.md', 'alpha'), '/api/armory/library/builtin-file?role=jarl&path=skills%2Forders%2FSKILL.md&machine=alpha');
  assert.deepEqual(builtinCustomizeBody({ bindingsFile: { hash: 'bh1' } as any }, 'jarl'), { role: 'jarl', expectHash: 'bh1' });
  assert.deepEqual(builtinSkillCopyBody(BR({ layer: { section: 'personal', role: 'jarl', replacePrompt: false, settingsHash: 'ls1', skills: [] } }), 'orders', 'alpha'), { role: 'jarl', skill: 'orders', machine: 'alpha', expectHash: 'ls1' });
  assert.equal(overlayUrl('jarl', 'beta'), '/api/armory/library/role-overlay?role=jarl&machine=beta');
  assert.deepEqual(overlayBody('jarl', 'beta', '', 'o1'), { role: 'jarl', machine: 'beta', text: '', expectHash: 'o1' });
  const lib = { sections: [], builtin: { roles: [BR()], notes: [] } } as unknown as LibraryC2;
  assert.equal(extendsBuiltin(lib, { extends: 'jarl' })?.name, 'jarl');
  assert.equal(extendsBuiltin(lib, { extends: 'other' }), null);
  assert.equal(extendsBuiltin(lib, { extends: null }), null);
});

test('role files and settings bodies', () => {
  assert.equal(roleUrl('personal', 'ops'), '/api/armory/library/role?section=personal&role=ops');
  const read = { section: 'personal', role: 'ops', hash: 'r1', files: [{ path: 'ROLE.md', size: 3, text: 'old' }, { path: 'skills/a/SKILL.md', size: 1, text: 'a' }] };
  assert.deepEqual(roleSaveBody(read, { 'ROLE.md': 'new', 'skills/a/SKILL.md': 'a', 'longhall.json': '{}' }), { section: 'personal', role: 'ops', files: [{ path: 'ROLE.md', content: 'new' }], expectHash: 'r1' });
  const before = roleSettingsForm({ title: 'Ops', model: 'opus', extends: 'jarl' });
  assert.deepEqual(before, { title: 'Ops', description: '', model: 'opus', effort: '' });
  assert.deepEqual(roleSettingsBody('personal', 'ops', 's1', before, { title: 'Ops', model: '', effort: 'high', description: ' Runs it ' }),
    { section: 'personal', role: 'ops', set: { model: null, effort: 'high', description: 'Runs it' }, expectHash: 's1' });
  assert.deepEqual(roleSettingsBody('personal', 'jarl', 's2', before, { replacePrompt: true }), { section: 'personal', role: 'jarl', set: { replacePrompt: true }, expectHash: 's2' });
  assert.deepEqual(roleOwnSkills([{ path: 'ROLE.md' }, { path: 'skills/b/x.md' }, { path: 'skills/b/SKILL.md' }, { path: 'skills/a/SKILL.md' }]),
    [{ name: 'a', paths: ['skills/a/SKILL.md'] }, { name: 'b', paths: ['skills/b/SKILL.md', 'skills/b/x.md'] }]);
});

test('remove from a project: bodies, the dialog from the dry run, the result line', () => {
  const c = { project: 'app', projectId: 'example.com/acme/app', node: 'beta', dir: 'claude' as const };
  assert.deepEqual(removeBody(c, 'release-notes'), { project: 'example.com/acme/app', skill: 'release-notes', node: 'beta', dir: 'claude' });
  assert.deepEqual(removeBody(c, 'release-notes', { confirm: true }), { project: 'example.com/acme/app', skill: 'release-notes', node: 'beta', dir: 'claude', confirm: true });
  assert.deepEqual(removeBody(c, 'release-notes', { confirm: true, commit: true }), { project: 'example.com/acme/app', skill: 'release-notes', node: 'beta', dir: 'claude', confirm: true, commit: true });
  assert.deepEqual(removeBody(c, 'release-notes', { commit: true }), { project: 'example.com/acme/app', skill: 'release-notes', node: 'beta', dir: 'claude' }, 'a dry run never commits');
  const dry = { dryRun: true as const, path: '~/dev/app/.claude/skills/release-notes', tracked: true, link: false, files: 2, backup: '~/backups/x', branch: 'main', dirty: true };
  const m = removeModel(dry, c, 'release-notes');
  assert.equal(m.title, 'Remove release-notes from app on beta?');
  assert.deepEqual(m.lines, ['Folder: ~/dev/app/.claude/skills/release-notes on beta, 2 files.', 'It is first copied to ~/backups/x, then removed.', 'The checkout is on the branch main.']);
  assert.equal(m.tracked, TRACKED_WARNING);
  assert.equal(m.offerCommit, true);
  assert.match(m.dirty!, /other uncommitted changes: a commit takes only this folder/);
  assert.equal(COMMIT_LABEL, 'Commit the removal there (local commit, no push)');
  const u = removeModel({ ...dry, tracked: false, dirty: false, branch: null, link: true }, c, 'release-notes');
  assert.equal(u.tracked, null); assert.equal(u.offerCommit, false); assert.equal(u.dirty, null);
  assert.match(u.lines[0], /a link: only the link is removed/);
  assert.equal(u.lines.length, 2);
  assert.equal(removedText({ removed: true, path: 'x', tracked: true, backup: '~/b', committed: 'abcdef1234567890', notes: ['note one'] }, c, 'release-notes'),
    'release-notes was removed from app on beta. A copy is kept in ~/b. Committed locally as abcdef123456 (not pushed). note one');
  assert.equal(removedText({ removed: true, path: 'x', tracked: true, backup: null, committed: null, notes: [] }, c, 'r'), 'r was removed from app on beta. The removal shows in git status of that checkout.');
});

test('answer on another model: when it is offered, labels and the request body', () => {
  const base = { tool: 'claude', features: ['answer-on-model'], toolName: 'AskUserQuestion', event: 'PermissionRequest', canSet: true };
  assert.equal(answerOnModelOffered(base), true);
  assert.equal(answerOnModelOffered({ ...base, features: [] }), false);
  assert.equal(answerOnModelOffered({ ...base, features: null }), false);
  assert.equal(answerOnModelOffered({ ...base, tool: 'codex' }), false);
  assert.equal(answerOnModelOffered({ ...base, tool: 'antigravity' }), false);
  assert.equal(answerOnModelOffered({ ...base, toolName: 'Bash' }), false, 'not for a permission prompt');
  assert.equal(answerOnModelOffered({ ...base, event: 'CodexApproval' }), false);
  assert.equal(answerOnModelOffered({ ...base, canSet: false }), false);
  assert.equal(modelLabel('fable'), 'Fable');
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(modelLabel('claude-opus-5-6'), 'Opus 5.6');
  assert.equal(modelLabel('claude-sonnet-5-6[1m]'), 'Sonnet 5.6 1M');
  assert.equal(pendingModelText('opus', 'fable'), 'Opus -> Fable, when you answer');
  assert.equal(answerLabel('fable'), 'Answer on Fable');
  assert.equal(answerLabel(null), 'Send answer');
  assert.deepEqual(answerBody(['Yes'], { via: 'button' }, 'fable'), { decision: 'allow', answers: ['Yes'], ui: { via: 'button' }, model: 'fable' });
  assert.deepEqual(answerBody(['Yes'], null, null), { decision: 'allow', answers: ['Yes'] });
  assert.match(ANSWER_ON_MODEL_HELP, /^The turn is interrupted/);
});

test('answer on another model: the progress line and the result from steps', () => {
  assert.equal(answerPhase(0), 'Interrupting…');
  assert.equal(answerPhase(2000), 'Switching model…');
  assert.equal(answerPhase(6000), 'Sending answers…');
  const ok = answerResult({ mode: 'resent', model: 'fable', steps: [{ step: 'interrupt', ok: true }, { step: 'idle', ok: true }, { step: 'model', ok: true }, { step: 'message', ok: true }] }, 'fable');
  assert.equal(ok.tone, 'ok');
  assert.match(ok.text, /^Answered on Fable/);
  assert.deepEqual(ok.steps, ['Interrupting: done', 'Waiting for the session: done', 'Switching model: done', 'Sending answers: done']);
  const same = answerResult({ mode: 'resent-same-model', model: 'opus', steps: [{ step: 'interrupt', ok: true }, { step: 'model', ok: false, detail: 'not in the /model menu' }, { step: 'message', ok: true }] }, 'fable');
  assert.equal(same.tone, 'warn');
  assert.equal(same.text, 'The model could not be switched to Fable (not in the /model menu): your answers were sent on the current model.');
  assert.equal(same.steps[1], 'Switching model: failed (not in the /model menu)');
});
