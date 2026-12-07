// 0.16.30: role and function names per the names setting (norse default, english), compact view with a hint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameOf, nameStyleOf, sessionRoleName } from '../src/naming.ts';

const sindri = { id: 'builder', persona: 'Sindri', title: 'Builder' };
const jarl = { id: 'jarl', persona: 'Jarl', title: 'Chief of Staff' };

test('norse (default): the persona with the function; compact = the persona with the full name as the hint', () => {
  assert.deepEqual(nameOf(sindri, 'norse'), { text: 'Sindri · Builder', hint: null });
  assert.deepEqual(nameOf(jarl, 'norse'), { text: 'Jarl · Chief of Staff', hint: null });
  assert.deepEqual(nameOf(sindri, 'norse', true), { text: 'Sindri', hint: 'Sindri · Builder' });
  assert.equal(nameOf({ id: 'maker', persona: 'Sindri' }, 'norse').text, 'Sindri · maker', 'the function never disappears: the role id');
});

test('english: the function only, also when compact', () => {
  assert.deepEqual(nameOf(sindri, 'english'), { text: 'Builder', hint: null });
  assert.deepEqual(nameOf(jarl, 'english', true), { text: 'Chief of Staff', hint: null });
});

test('without a persona: as before (the picker fallback, else the id); a title alone names the function', () => {
  for (const st of ['norse', 'english'] as const) {
    assert.deepEqual(nameOf({ id: 'assistant' }, st), { text: 'assistant', hint: null });
    assert.deepEqual(nameOf({ id: 'assistant', fallback: 'Longhall - Assistant' }, st, true), { text: 'Longhall - Assistant', hint: null });
    assert.equal(nameOf({ id: 'support', title: 'Support' }, st).text, 'Support');
  }
});

test('setting values: anything but english is norse; a session role from the tree fields', () => {
  assert.deepEqual(['english', 'norse', undefined, 'x'].map(nameStyleOf), ['english', 'norse', 'norse', 'norse']);
  assert.equal(sessionRoleName({ role: 'builder', rolePersona: 'Sindri', roleTitle: 'Builder' }, 'norse').text, 'Sindri · Builder');
  assert.equal(sessionRoleName({ role: 'builder', rolePersona: 'Sindri', roleTitle: 'Builder' }, 'english').text, 'Builder');
  assert.equal(sessionRoleName({ role: 'assistant' }, 'norse').text, 'assistant', 'an older hub without the fields');
  assert.equal(sessionRoleName({ role: null }, 'norse').text, '');
});
