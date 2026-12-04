// Session names in the tree (0.14.0): directory aliases stripped for display, untitled rows, secondary labels without
// Longhall's generated tmux names, sub-project nesting, title suggestions for new sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripAlias, shownName, secondaryLabel, duplicates, dirTree, suggestTitle, defaultTitle, nameFromText } from '../src/names.ts';

const EA = ['exampleapp', 'EA', 'ExampleApp'];

test('stripAlias: a leading alias followed by " - ", ": " or a space; case-insensitive; longest alias first', () => {
  assert.equal(stripAlias('EA - manual tests', EA), 'manual tests');
  assert.equal(stripAlias('EA: release notes', EA), 'release notes');
  assert.equal(stripAlias('EA manual tests', EA), 'manual tests');
  assert.equal(stripAlias('exampleapp – helpdesk', EA), 'helpdesk');
  assert.equal(stripAlias('ExampleApp server', EA), 'server', 'same rest for ExampleApp and exampleapp');
  assert.equal(stripAlias('EA', EA), '');
  assert.equal(stripAlias('EA -', EA), '');
  assert.equal(stripAlias('ExampleApp-API', EA), 'ExampleApp-API', 'a hyphen without spaces is part of the name');
  assert.equal(stripAlias('EAI refactor', EA), 'EAI refactor', 'an alias must end at a separator');
  assert.equal(stripAlias('Regression-test', EA), 'Regression-test');
  assert.equal(stripAlias('manual tests', []), 'manual tests');
  assert.equal(stripAlias('a.b - x', ['a.b']), 'x', 'aliases are literal text, not patterns');
  assert.equal(stripAlias('Assistant 2 - vendor', ['Assistant']), 'Assistant 2 - vendor', 'a numbered name keeps its alias');
  assert.equal(stripAlias('EA 2 - MRR reporting', EA), 'EA 2 - MRR reporting');
});

test('shownName: the name exactly as given (no alias stripping), untitled only without a name', () => {
  assert.deepEqual(shownName({ name: 'EA - manual tests', sessionId: 'aaaaaaaa-1' }, EA), { text: 'EA - manual tests', full: 'EA - manual tests', untitled: false, shortId: 'aaaaaaaa', name: 'EA - manual tests' });
  // 0.15.7: a queued rename shows at once with "*"
  const q = shownName({ name: 'EA - old', sessionId: 'aaaaaaaa-1', pendingSet: { changes: { name: 'EA - new' }, at: '', waiting: null, failed: null } });
  assert.equal(q.text, 'EA - new *');
  assert.equal(q.name, 'EA - new');
  assert.equal(q.pending, true);
  assert.match(q.full, /renames when the current turn ends \(now: EA - old\)/);
  assert.equal(shownName({ name: 'EA - x', sessionId: 'a', pendingSet: { changes: { name: 'EA - x' }, at: '', waiting: null, failed: null } }).text, 'EA - x');
  assert.equal(shownName({ name: 'EA', sessionId: 'b' }, EA).text, 'EA');
  assert.equal(shownName({ name: 'ExampleApp API', sessionId: 'c' }, EA).text, 'ExampleApp API');
  assert.equal(shownName({ name: 'exampleapp', sessionId: 'd' }, EA).untitled, false);
  assert.equal(shownName({ name: null, sessionId: 'cccccccc-3' }, EA).untitled, true);
  assert.equal(shownName({ name: '  ', sessionId: 'e' }, EA).untitled, true);
});

test('secondary label: only the relative directory (duplicates get numbers, no ids)', () => {
  assert.equal(secondaryLabel({ relCwd: null }), null);
  assert.equal(secondaryLabel({ relCwd: 'web/' }), 'web/');
});

test('duplicates per directory node on the shown text; sub-project nodes nested under their parent', () => {
  const sess = (id: string, name: string) => ({ sessionId: id, name }) as any;
  const tree = [{ name: 'hub', dirs: [
    { path: '/d/exampleapp', name: 'exampleapp', aliases: EA, sessions: [sess('a', 'EA - review'), sess('b', 'review'), sess('c', 'other')] },
    { path: '/d/exampleapp/support', name: 'support', parent: '/d/exampleapp', aliases: ['support', ...EA], sessions: [sess('d', 'review')] },
    { path: '/d/notes', name: 'notes', sessions: [] },
  ] }] as any;
  assert.deepEqual([...duplicates(tree)].sort(), []);
  const t2 = [{ name: 'hub', dirs: [{ path: '/d/x', name: 'x', sessions: [sess('b', 'EA'), sess('a', 'EA'), sess('c', 'other')] }] }] as any;
  assert.deepEqual([...duplicates(t2)].sort(), [['hub/a', 1], ['hub/b', 2]]);
  assert.deepEqual(dirTree(tree[0].dirs).map(x => [x.dir.name, x.children.map(c => c.name)]), [['exampleapp', ['support']], ['notes', []]]);
  // a parent the server did not send (older server or filtered list): the node stays top-level
  assert.deepEqual(dirTree([{ path: '/x/y', name: 'y', parent: '/x', sessions: [] } as any]).map(x => x.dir.name), ['y']);
});

test('new session titles: suggestion from role and directory, the directory name when empty, names from a message', () => {
  assert.equal(suggestTitle('/d/exampleapp/support', 'builder', 'Builder'), 'Builder - support');
  assert.equal(suggestTitle('/d/exampleapp/', null), 'exampleapp');
  assert.equal(suggestTitle('', null), '');
  assert.equal(defaultTitle('/d/exampleapp/support/'), 'support');
  assert.equal(nameFromText('/plan Fix the checkout total rounding\nmore details'), 'Fix the checkout total rounding');
  assert.equal(nameFromText('Please review the onboarding emails for the hotel clients and draft fixes'), 'Please review the onboarding emails for the…');
  assert.equal(nameFromText(''), '');
});

test('0.15.2: New session dialog - the directory node wins for every tool, Codex and agy starts are remembered', async () => {
  const { initialDir, rememberChoice } = await import('../src/names.ts');
  const dirs = [{ path: '/d/exampleapp' }, { path: '/d/Assistant' }];
  assert.equal(initialDir('/d/Assistant', '/d/exampleapp', dirs), '/d/Assistant');
  assert.equal(initialDir(null, '/d/Assistant', dirs), '/d/Assistant');
  assert.equal(initialDir(null, '/gone', dirs), '/d/exampleapp');
  assert.equal(initialDir(undefined, null, []), '');
  const p = rememberChoice({ machine: 'mac', tool: 'claude', dirs: { mac: '/d/exampleapp', hub: '/x' } } as any, 'mac', 'codex', '/d/Assistant');
  assert.deepEqual(p, { machine: 'mac', tool: 'codex', dirs: { mac: '/d/Assistant', hub: '/x' } });
  assert.deepEqual(rememberChoice({}, 'mac', 'antigravity', '__custom', { rc: true } as any), { rc: true, machine: 'mac', tool: 'antigravity', dirs: {} });
});

test('coordinatorDirChoice (0.23.14): the coordinator role moves the directory to its home and back; a chosen directory is kept', async () => {
  const { coordinatorDirChoice } = await import('../src/names.ts');
  const H = '/home/dev/longhall';
  // picking the coordinator: to the home, the previous directory remembered
  assert.deepEqual(coordinatorDirChoice('jarl', '/d/exampleapp', H, null), { dir: H, before: '/d/exampleapp' });
  // picked again while there: nothing changes
  assert.deepEqual(coordinatorDirChoice('jarl', H, H, '/d/exampleapp'), { dir: H, before: '/d/exampleapp' });
  // another role while still in the home: back to where it was
  assert.deepEqual(coordinatorDirChoice('builder', H, H, '/d/exampleapp'), { dir: '/d/exampleapp', before: null });
  assert.deepEqual(coordinatorDirChoice('', H, H, '/d/exampleapp'), { dir: '/d/exampleapp', before: null });
  // the user chose another directory for the coordinator and then another role: their choice stays
  assert.deepEqual(coordinatorDirChoice('builder', '/d/other', H, '/d/exampleapp'), { dir: '/d/other', before: '/d/exampleapp' });
  // opened in the home itself (nothing to go back to): stays
  assert.deepEqual(coordinatorDirChoice('builder', H, H, null), { dir: H, before: null });
  // an agent without a coordinator home: the role never moves the directory
  assert.deepEqual(coordinatorDirChoice('jarl', '/d/exampleapp', null, null), { dir: '/d/exampleapp', before: null });
});
