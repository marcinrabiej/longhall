import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadKey, leadInTranscript, leadMarkdown, boxTablesToMarkdown } from '../src/screenLead.ts';

test('screen lead: shown until the transcript has the same text (markdown and wrapping ignored)', () => {
  const lead = 'Draft 1\nFrom: test@example.com\nSubject: Status\n\nHi Alex, the pilot ran for six weeks.';
  assert.equal(leadInTranscript(lead, []), false);
  assert.equal(leadInTranscript(lead, ['Earlier text.']), false);
  assert.equal(leadInTranscript(lead, ['**Draft 1**\n\nFrom: `test@example.com`\nSubject: Status\n\nHi Alex,\nthe pilot ran for six weeks.']), true);
  assert.equal(leadInTranscript('ok', []), true);
  assert.equal(leadKey('Zażółć  **gęślą**'), 'zazołcgesla');
  assert.equal(leadMarkdown('a\n\n\n\nb\n'), 'a\n\nb');
});

test('a table drawn by the TUI becomes a markdown table again', () => {
  const drawn = [
    'Example:',
    '┌──────────────┬───────────────┬─────────────────┐',
    '│              │ Plain shop    │ Marketplace     │',
    '├──────────────┼───────────────┼─────────────────┤',
    '│ Who sells    │ one company   │ many companies  │',
    '├──────────────┼───────────────┼─────────────────┤',
    '│ Who ships    │ the owner     │ every seller    │',
    '│ and returns  │               │ on its own      │',
    '└──────────────┴───────────────┴─────────────────┘',
    'After the table.',
  ].join('\n');
  assert.equal(leadMarkdown(drawn), [
    'Example:',
    '',
    '|  | Plain shop | Marketplace |',
    '| --- | --- | --- |',
    '| Who sells | one company | many companies |',
    '| Who ships and returns | the owner | every seller on its own |',
    '',
    'After the table.',
  ].join('\n'));
  // a pipe inside a cell is escaped; text without a drawn table is untouched
  assert.match(boxTablesToMarkdown('┌───┬───┐\n│ a|b │ c │\n├───┼───┤\n│ d │ e │\n└───┴───┘'), /\| a\\\|b \| c \|/);
  assert.equal(boxTablesToMarkdown('- one\n- two | three'), '- one\n- two | three');
  // a frame that is not a table (one column) keeps its drawing in a code block
  const frame = '┌──────┐\n│ note │\n└──────┘';
  assert.equal(boxTablesToMarkdown(frame), '```\n' + frame + '\n```');
  // a border the terminal wrapped onto a second line is still a border
  assert.equal(boxTablesToMarkdown('┌───┬──\n─┐\n│ a │ b │\n├───┼──\n─┤\n│ c │ d │\n└───┴──\n─┘'), '| a | b |\n| --- | --- |\n| c | d |\n');
  // uneven rows: kept as drawn
  const odd = '┌───┬───┐\n│ a │ b │\n├───┼───┤\n│ only one │\n└───┴───┘';
  assert.equal(boxTablesToMarkdown(odd), '```\n' + odd + '\n```');
});
