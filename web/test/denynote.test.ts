import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickedNote, denyMessage, respondUi } from '../src/denyNote.ts';

const qs = [{ question: 'Co robi sesja Cena dalej?' }, { question: 'Kiedy?' }];

test('a Deny of a question card carries the picked answers and the typed note', () => {
  const note = pickedNote(qs, ['Prospekty na Dysk, Google Ads, powierzchnia jak w kartach lokali', '']);
  assert.ok(note);
  assert.match(note!, /"Co robi sesja Cena dalej\?": Prospekty na Dysk, Google Ads, powierzchnia/);
  assert.doesNotMatch(note!, /Kiedy/);
  assert.equal(denyMessage('', note), `The user clicked Deny in the Longhall panel.\n\n${note}`);
  assert.equal(denyMessage(' nie teraz ', note), `nie teraz\n\n${note}`);
});

test('nothing picked: the reason alone, or the agent default', () => {
  assert.equal(pickedNote(qs, ['', ' ']), null);
  assert.equal(denyMessage('', null), undefined);
  assert.equal(denyMessage(' powód ', null), 'powód');
});

test('the audit learns how the decision was sent', () => {
  assert.deepEqual(respondUi('enter', 3, ['abc ', '', undefined as any]), { via: 'enter', picked: 3, otherChars: 3 });
});
