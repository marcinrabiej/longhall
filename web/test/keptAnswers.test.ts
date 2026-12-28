// 0.29.8: answers kept for api({revalidate}) - the tag sent back, the kept value on 304, replaced by a changed answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keep, keptTag, keptValue } from '../src/keptAnswers.ts';

test('a kept answer is reused only for a 304 to the tag that was sent', () => {
  assert.equal(keptTag('/api/list'), undefined);
  assert.equal(keptValue('/api/list', 304, undefined), undefined, 'nothing kept: a 304 is not a hit');
  const v1 = { orders: [{ id: 1 }] };
  keep('/api/list', '"v1"', v1);
  assert.equal(keptTag('/api/list'), '"v1"');
  assert.equal(keptValue('/api/list', 304, '"v1"')!.value, v1, 'the same object');
  assert.equal(keptValue('/api/list', 200, '"v1"'), undefined);
  assert.equal(keptValue('/api/other', 304, '"v1"'), undefined, 'each path has its own');
  // a changed answer replaces it; a 304 to the old tag (a request sent before) is no hit
  const v2 = { orders: [{ id: 1 }, { id: 2 }] };
  keep('/api/list', '"v2"', v2);
  assert.equal(keptValue('/api/list', 304, '"v1"'), undefined);
  assert.equal(keptValue('/api/list', 304, '"v2"')!.value, v2);
  // an answer without a tag (another server, a cross-origin answer hiding the header) is not kept
  keep('/api/list', null, { orders: [] });
  assert.equal(keptTag('/api/list'), undefined);
});
