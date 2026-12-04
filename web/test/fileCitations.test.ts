import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileCitations } from '../src/fileCitations.ts';
const directive = ':codex-file-citation{path="/tmp/CFM 3lata 10% ZMIENNA.pdf" purpose="source"}';
test('Codex file citations with spaces and percent signs render a readable path', () => {
  assert.equal(fileCitations(`Source: ${directive}`), 'Source: `/tmp/CFM 3lata 10% ZMIENNA.pdf`');
  assert.equal(fileCitations(':' + directive), '`/tmp/CFM 3lata 10% ZMIENNA.pdf`');
});
test('quoted citation examples, malformed directives and unsafe paths stay literal', () => {
  for (const text of [`\`${directive}\``, `\`\`\`text\n${directive}\n\`\`\``, `~~~\n${directive}\n~~~`, ':codex-file-citation{path="https://example.org"}', ':codex-file-citation{path="unfinished']) assert.equal(fileCitations(text), text);
});
