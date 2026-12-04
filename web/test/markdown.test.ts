import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixNumberedLists, shellCommand } from '../src/mdfix.ts';

test('markdown: a numbered list right under a text line gets a blank line (not inside code fences)', () => {
  assert.equal(fixNumberedLists('Ranking:\n2. a\n3. b'), 'Ranking:\n\n2. a\n3. b');
  assert.equal(fixNumberedLists('Intro\n\n1. a\n2. b'), 'Intro\n\n1. a\n2. b');
  assert.equal(fixNumberedLists('```\nx\n2. not a list\n```'), '```\nx\n2. not a list\n```');
  assert.equal(fixNumberedLists('1. a\n   more\n2. b'), '1. a\n   more\n2. b');
  assert.equal(fixNumberedLists('- x\n2. y'), '- x\n2. y');
});

test('shellCommand: one-line "! command" blocks get Run, nothing else does (0.15.8)', () => {
  assert.equal(shellCommand('! bash tools/example-service/host/cutover.sh\n'), '! bash tools/example-service/host/cutover.sh');
  assert.equal(shellCommand('  !ls -la  '), '!ls -la');
  assert.equal(shellCommand('!'), null);
  assert.equal(shellCommand('! echo a\n! echo b'), null);
  assert.equal(shellCommand('bash cutover.sh'), null);
  assert.equal(shellCommand('echo "!"'), null);
});
