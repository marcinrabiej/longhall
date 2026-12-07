import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldPart, foldSummary, imageRef, withImageRef, withoutImageRef } from '../src/formFold.ts';
import { askedAnswer } from '../src/askedAnswer.ts';

test('0.26.1: an answered form folds to "header: answer" for each question', () => {
  const qs = [{ question: 'Release now or in the window?', header: 'Release' }, { question: 'Which branch goes out first, the website or the server?' }];
  assert.equal(foldSummary(qs, ['Now', 'Website']), 'Release: Now · Which branch goes out first, the website or the…: Website');
  assert.equal(foldSummary(qs, ['Now', '']), 'Release: Now · Which branch goes out first, the website or the…: (no answer)');
  assert.equal(foldSummary(qs, ['', ''], true), 'Release (+1)');
  assert.equal(foldSummary([], [], false), 'Answered');
});

test('0.26.1: an image in a free-text answer is one reference line, shown as [image] in the folded line', () => {
  const p = '/Users/x/.local/state/longhall/uploads/2026-12-04T07-00-00Z-abc-123456.png';
  const a = withImageRef('Like this one', p);
  assert.equal(a, `Like this one\n${imageRef(p)}`);
  assert.equal(withImageRef('', p), imageRef(p));
  assert.equal(foldPart({ question: 'Logo?', header: 'Logo' }, a), 'Logo: Like this one [image]');
  assert.equal(foldPart({ question: 'Logo?' }, withImageRef(a, p + 'x')), 'Logo?: Like this one [2 images]');
  assert.equal(withoutImageRef(a, p), 'Like this one');
  // the recorded answer still splits into picked options and the typed text with the reference
  assert.deepEqual(askedAnswer({ options: [{ label: 'Blue' }] }, a), { picked: [], other: a });
});

test('0.26.1: the field shows the typed text, the references follow it in the answer', async () => {
  const { splitImageRefs, joinImageRefs } = await import('../src/formFold.ts');
  const a = joinImageRefs('Line one\nline two', ['/u/a b.png', '/u/"q".png']);
  assert.equal(a, `Line one\nline two\n${imageRef('/u/a b.png')}\n${imageRef('/u/"q".png')}`);
  assert.deepEqual(splitImageRefs(a), { text: 'Line one\nline two', paths: ['/u/a b.png', '/u/"q".png'] });
  assert.deepEqual(splitImageRefs('plain'), { text: 'plain', paths: [] });
  assert.equal(joinImageRefs('', ['/u/x.png']), imageRef('/u/x.png'));
});
