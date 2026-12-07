import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composedValue } from '../src/dictation.ts';

test('composedValue: Chrome - the value already holds the composed text', () => {
  assert.equal(composedValue('Może my przeczytajmy', { data: 'przeczytajmy' }), 'Może my przeczytajmy');
});

test('composedValue: WebKit dictation - marked text outside the value counts', () => {
  assert.equal(composedValue('', { data: 'Może my przeczytajmy co on chciał.' }), 'Może my przeczytajmy co on chciał.');
  assert.equal(composedValue('Najpierw ', { data: 'zwrot' }), 'Najpierw zwrot');
});

test('composedValue: no composition - the value', () => {
  assert.equal(composedValue('abc', null), 'abc');
  assert.equal(composedValue('abc', { data: '' }), 'abc');
});
