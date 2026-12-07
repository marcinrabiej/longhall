import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedAnswer } from '../src/askedAnswer.ts';

const q = (labels: string[], multiSelect = false) => ({ options: labels.map(label => ({ label })), multiSelect });

test('0.23.9: a recorded answer is split back into picked options and typed text', () => {
  assert.deepEqual(askedAnswer(q(['Red', 'Blue']), 'Blue'), { picked: ['Blue'], other: '' });
  assert.deepEqual(askedAnswer(q(['Red', 'Blue']), 'Something else, entirely'), { picked: [], other: 'Something else, entirely' });
  assert.deepEqual(askedAnswer(q(['Red', 'Blue', 'Green'], true), 'Green, Red'), { picked: ['Red', 'Green'], other: '' });
  assert.deepEqual(askedAnswer(q(['Red', 'Blue'], true), 'Red, and a note'), { picked: ['Red'], other: 'and a note' });
  // a label that contains ", " and one that starts another
  assert.deepEqual(askedAnswer(q(['Push, then deploy', 'Push'], true), 'Push, then deploy'), { picked: ['Push, then deploy'], other: '' });
  assert.deepEqual(askedAnswer(q(['Push, then deploy', 'Push'], true), 'Push, then deploy, Push'), { picked: ['Push, then deploy', 'Push'], other: '' });
  // single choice: one option at most, the rest is the typed text
  assert.deepEqual(askedAnswer(q(['Yes', 'No']), 'Yes, No'), { picked: ['Yes'], other: 'No' });
  assert.deepEqual(askedAnswer(q(['Yes', 'No']), undefined), { picked: [], other: '' });
  assert.deepEqual(askedAnswer(q([]), 'Free text'), { picked: [], other: 'Free text' });
});

test('0.23.26: a label with a comma is matched although the recorded answer adds a space after it', () => {
  const labels = ['Cache (~2,7 GB) (Recommended)', 'Artefakty buildów (~1,5 GB)', 'Stare profile', 'Zatrzymane kontenery'];
  const answer = 'Cache (~2, 7 GB) (Recommended), Artefakty buildów (~1, 5 GB), Stare profile, Zatrzymane kontenery';
  assert.deepEqual(askedAnswer(q(labels, true), answer), { picked: labels, other: '' });
  assert.deepEqual(askedAnswer(q(labels, true), 'Artefakty buildów (~1, 5 GB), a note'), { picked: ['Artefakty buildów (~1,5 GB)'], other: 'a note' });
  assert.deepEqual(askedAnswer(q(['A,B', 'C']), 'A, B'), { picked: ['A,B'], other: '' });
});
