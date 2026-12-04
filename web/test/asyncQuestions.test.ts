import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asyncAnswerText, asyncDenialText, answeredAsyncQuestions } from '../src/asyncQuestions.ts';
import { buildItems } from '../src/items.ts';
import { foldItems } from '../src/fold.ts';
import type { Entry, Block } from '../src/types.ts';

const q: Extract<Block, { kind: 'async_question' }> = { kind: 'async_question', id: 'call_question', questions: [{ title: 'Which scope?', options: ['Local only', 'Defer'] }, { title: 'Any constraints?', options: [] }] };
const entry = (type: Entry['type'], blocks: Block[], line = 1): Entry => ({ type, blocks, line, uuid: null, parentUuid: null, rawType: 'event_msg:item_completed', timestamp: null, isSidechain: false });

test('async questions remain standalone even between completed tool calls', () => {
  const entries = [entry('assistant', [{ kind: 'tool_use', name: 'request_user_input_async', id: q.id, input: { questions: q.questions } }]), entry('assistant', [q], 2), entry('user', [{ kind: 'tool_result', toolUseId: q.id, content: '{"accepted":true}', isError: false }], 3)];
  const { items } = buildItems(entries);
  const rows = foldItems(items);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'turn');
  if (rows[0].kind === 'turn') assert.ok(rows[0].segs.some(s => s.kind === 'part' && s.part.b.kind === 'async_question'));
  assert.equal(answeredAsyncQuestions(entries).size, 0);
});

test('answers preserve each question and free text; only explicit user replies mark history', () => {
  assert.throws(() => asyncAnswerText(q, ['Local only', '']), /each question/);
  const text = asyncAnswerText(q, ['Local only', ' No restart\nKeep services running ']);
  assert.match(text, /Which scope\?\nAnswer: Local only/);
  assert.match(text, /Any constraints\?\nAnswer: No restart\nKeep services running/);
  assert.deepEqual([...answeredAsyncQuestions([entry('user', [{ kind: 'text', text }])])], [q.id]);
  assert.equal(answeredAsyncQuestions([entry('assistant', [{ kind: 'text', text }])]).size, 0);
  assert.equal(answeredAsyncQuestions([{ ...entry('user', [{ kind: 'text', text }]), isMeta: true }]).size, 0);
});

test('denial identifies the form, preserves the reason and stays answered after reload', () => {
  const text = asyncDenialText(q, 'Change the scope first');
  assert.match(text, /user declined/);
  assert.match(text, /Reason: Change the scope first/);
  assert.deepEqual([...answeredAsyncQuestions([entry('user', [{ kind: 'text', text }])])], [q.id]);
  assert.match(asyncDenialText(q, ''), /user declined/);
});
