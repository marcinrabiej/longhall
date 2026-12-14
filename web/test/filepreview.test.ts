// File preview (0.23.43): which text in the conversation is a file path, links inside a previewed Markdown file,
// flipping through the files of a message. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filePathOf, relativeTo, fileUrl, openFile, stepFile, closeFile, filePreviewState, parseTable } from '../src/filePreview.ts';

test('paths: absolute, ~, relative with a folder, bare names with a known extension; line suffixes dropped', () => {
  for (const [raw, want] of [
    ['/home/dev/project/tmp/images/photo.jpg', '/home/dev/project/tmp/images/photo.jpg'],
    ['~/dev/app/README.md', '~/dev/app/README.md'],
    ['tmp/releases/przekazanie-CL-2615.md', 'tmp/releases/przekazanie-CL-2615.md'],
    ['agent/src/files.mts:42', 'agent/src/files.mts'],
    ['web/src/App.tsx:10:3', 'web/src/App.tsx'],
    ['report.md', 'report.md'],
    ['hero.png', 'hero.png'],
    ['./docs/plan.md', './docs/plan.md'],
    ['/home/dev/Library/Application Support/x/notes.txt', '/home/dev/Library/Application Support/x/notes.txt'],
    ['file:///home/dev/a%20b.png', '/home/dev/a b.png'],
    ['/w/x.weird', '/w/x.weird'],
  ] as const) assert.equal(filePathOf(raw), want, raw);
});

test('not paths: code, options, URLs, globs, folders, prose', () => {
  for (const raw of ['s.cwd', 'window.open(x)', '--dry-run', 'https://example.com/a.png', 'http://localhost:8000/x.md', 'src/**/*.ts', '/home/dev/dev/', 'npm run build',
    'a.b', 'foo.bar.baz', 'x = y.md', 'two words.md', 'mailto:a@b.pl', '`x`.md', 'docs/a b.md', '1.5', 'v0.23.43', 'package']) assert.equal(filePathOf(raw), null, raw);
});

test('links and images inside a previewed Markdown file point into its folder', () => {
  assert.equal(relativeTo('/w/docs', 'img/a.png'), '/w/docs/img/a.png');
  assert.equal(relativeTo('/w/docs', '../data/leads.csv'), '/w/data/leads.csv');
  assert.equal(relativeTo('/w/docs', './b.md?x=1'), '/w/docs/b.md');
  assert.equal(relativeTo('/w/docs', '/abs/c.md'), '/abs/c.md');
  assert.equal(relativeTo('/w/docs', 'https://example.com/a.png'), null);
  assert.equal(fileUrl('mac', 's1', '/w/a b.png', { info: true }), '/api/machines/mac/sessions/s1/file?path=%2Fw%2Fa+b.png&info=1');
});

test('flipping through the files of a message wraps around; closing clears the file', () => {
  openFile({ machine: 'mac', sessionId: 's', path: 'b.png', list: ['a.png', 'b.png', 'c.md'] });
  stepFile(1); assert.equal(filePreviewState().file?.path, 'c.md');
  stepFile(1); assert.equal(filePreviewState().file?.path, 'a.png');
  stepFile(-1); assert.equal(filePreviewState().file?.path, 'c.md');
  openFile({ machine: 'mac', sessionId: 's', path: 'z.md', list: ['a.png'] });
  assert.deepEqual(filePreviewState().file?.list, ['z.md', 'a.png'], 'the clicked file is always in the list');
  closeFile(); assert.equal(filePreviewState().file, null);
});

test('CSV and TSV tables: quotes, doubled quotes, CRLF; a single column is not a table', () => {
  assert.deepEqual(parseTable('a,b\r\n"x, y","say ""hi"""\n', false), [['a', 'b'], ['x, y', 'say "hi"']]);
  assert.deepEqual(parseTable('a\tb\n1\t2', true), [['a', 'b'], ['1', '2']]);
  assert.equal(parseTable('just\nlines\n', false), null);
});

test('0.27.7: films and sound are file links by name too; a version number or a sentence end is not', () => {
  for (const [raw, want] of [['promo.mp4', 'promo.mp4'], ['out/clip.MOV', 'out/clip.MOV'], ['voice.m4a', 'voice.m4a'], ['film/intro.webm', 'film/intro.webm'], ['~/dev/a/x.mkv', '~/dev/a/x.mkv']] as const) assert.equal(filePathOf(raw), want, raw);
  for (const raw of ['h264.mp4x', 'video mp4', 'mp4']) assert.equal(filePathOf(raw), null, raw);
});
