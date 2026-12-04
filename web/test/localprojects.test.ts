// Local projects (0.23.30): the helpers of Projects > Add project (local folder) and the map rows. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseName, folderNameError, gitWords, joinPath, mapRows } from '../src/localProjects.ts';

test('a new folder name: one segment, not . or .., no control characters', () => {
  assert.equal(folderNameError('notes'), null);
  assert.equal(folderNameError(' My notes '), null);
  assert.match(folderNameError('')!, /name/);
  assert.match(folderNameError('a/b')!, /without "\/"/);
  assert.match(folderNameError('..')!, /"\.\."/);
  assert.match(folderNameError('a\u0001b')!, /control/);
  assert.match(folderNameError('x'.repeat(121))!, /120/);
});

test('joinPath and baseName', () => {
  assert.equal(joinPath('~', 'notes'), '~/notes');
  assert.equal(joinPath('~/dev/', ' notes '), '~/dev/notes');
  assert.equal(joinPath('/', 'srv'), '/srv');
  assert.equal(baseName('~/dev/notes/'), 'notes');
  assert.equal(baseName('~'), '~');
});

test('gitWords: no git, git without a remote, a remote', () => {
  assert.equal(gitWords(null), 'no git');
  assert.equal(gitWords({ remote: null, url: null, branch: 'main', changed: 0 }), 'git, no remote (main)');
  assert.equal(gitWords({ remote: 'github.com/a/b', url: 'git@github.com:a/b.git', branch: 'main', changed: 1 }), 'remote github.com/a/b');
});

test('map rows: projects and local projects by name, a project first on the same name', () => {
  const rows = mapRows([{ id: 'github.com/a/zeta', name: 'zeta' }, { id: 'github.com/a/notes', name: 'Notes' }], [{ id: 'local:1', name: 'alpha' }, { id: 'local:2', name: 'notes' }]);
  assert.deepEqual(rows.map(r => r.kind === 'project' ? `p:${r.p.name}` : `l:${r.l.name}`), ['l:alpha', 'p:Notes', 'l:notes', 'p:zeta']);
  assert.deepEqual(mapRows([], []), []);
});
