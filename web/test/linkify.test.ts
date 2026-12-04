// Links in decision forms (0.18.27). Run: npm test (node --test, Node 23.6+ strips the types).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkParts, safeHref } from '../src/linkify.ts';

const links = (t: string, o = {}) => linkParts(t, o).filter(p => p.href).map(p => [p.text, p.href]);
const joined = (t: string) => linkParts(t).map(p => p.text).join('');

test('bare http(s) addresses, without the sentence around them', () => {
  const drive = 'https://drive.google.com/file/d/1aB_c-D_/view?usp=sharing';
  assert.deepEqual(links(`Film: ${drive}.`), [[drive, drive]]);
  assert.equal(joined(`Film: ${drive}.`), `Film: ${drive}.`);
  assert.deepEqual(links('(see http://example.com/a), next'), [['http://example.com/a', 'http://example.com/a']]);
  assert.deepEqual(links('https://en.wikipedia.org/wiki/A_(b)'), [['https://en.wikipedia.org/wiki/A_(b)', 'https://en.wikipedia.org/wiki/A_(b)']]);
  assert.deepEqual(links('„https://example.com/x”'), [['https://example.com/x', 'https://example.com/x']]);
  assert.deepEqual(links('**https://example.com/x**'), [['https://example.com/x', 'https://example.com/x']]);
  assert.equal(links('one https://a.example/1\ntwo https://b.example/2').length, 2);
});

test('Markdown links', () => {
  assert.deepEqual(links('Zobacz [film](https://drive.google.com/x) teraz'), [['film', 'https://drive.google.com/x']]);
  assert.deepEqual(links('[a](https://example.com/w_(b) "tytuł")'), [['a', 'https://example.com/w_(b)']]);
  assert.equal(joined('Zobacz [film](https://drive.google.com/x) teraz'), 'Zobacz film teraz');
});

test('other schemes stay text as they were written', () => {
  for (const t of ['javascript:alert(1)', '[x](javascript:alert(1))', '[x](JaVaScRiPt:alert(1))', '[x](data:text/html,hi)', '[x](file:///etc/passwd)', 'view-source:https://example.com', 'blob:https://example.com/1', 'javascript:https://example.com', 'xhttp://example.com', 'mailto:a@example.com', 'ftp://example.com/a']) {
    assert.deepEqual(links(t), [], t);
    assert.equal(joined(t), t);
  }
  for (const u of ['javascript:alert(1)', 'data:text/html,x', 'https://', 'not a url']) assert.equal(safeHref(u), null, u);
});

test('an address that poses as another host is not a link to it', () => {
  assert.deepEqual(links('https://drive.google.com@evil.example/x'), []);
  assert.deepEqual(links('[https://drive.google.com/x](https://evil.example/y)'), [['https://evil.example/y', 'https://evil.example/y']]);
  assert.deepEqual(links('[drive.google.com](https://drive.google.com/x)'), [['drive.google.com', 'https://drive.google.com/x']]);
});

test('local addresses in the Mac app stay text (a link would replace the panel)', () => {
  assert.deepEqual(links('http://localhost:5173/a', { noLocal: true }), []);
  assert.deepEqual(links('[x](http://127.0.0.1:8740/)', { noLocal: true }), []);
  assert.equal(links('http://localhost:5173/a').length, 1);
});
