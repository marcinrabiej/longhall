import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeEntry, readHistory, LineIndex, TranscriptFollower, tailInfo, parseLine, sessionUsage, readImage, readSentFile, sentFiles, collectImages } from '../transcript.mjs';
import { mkdirSync } from 'node:fs';

const raw = (o: any) => JSON.stringify(o).replace(/\\u2028/g, ' ').replace(/\\u2029/g, ' ');

test('normalizeEntry: assistant with thinking, text and tool_use', () => {
  const e = normalizeEntry({ type: 'assistant', uuid: 'u1', parentUuid: 'u0', timestamp: 'T', isSidechain: false, message: { id: 'msg_1', model: 'claude-haiku-4-5', stop_reason: 'tool_use', usage: { input_tokens: 3 }, content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'date' } }] } }, 7);
  assert.equal(e.line, 7);
  assert.equal(e.type, 'assistant');
  assert.equal(e.messageId, 'msg_1');
  assert.equal(e.model, 'claude-haiku-4-5');
  assert.deepEqual(e.blocks, [{ kind: 'thinking', text: 'hm' }, { kind: 'text', text: 'ok' }, { kind: 'tool_use', id: 't1', name: 'Bash', input: { command: 'date' } }]);
  assert.deepEqual(e.usage, { input_tokens: 3 });
});

test('normalizeEntry: user - text, tool_result (array), image', () => {
  const u = normalizeEntry({ type: 'user', message: { content: 'hello' } }, 1);
  assert.deepEqual(u.blocks, [{ kind: 'text', text: 'hello' }]);
  const r = normalizeEntry({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'boom' }] }, { type: 'image', source: { media_type: 'image/png' } }] } }, 2);
  assert.deepEqual(r.blocks, [{ kind: 'tool_result', toolUseId: 't1', content: 'boom', isError: true }, { kind: 'image', mediaType: 'image/png', n: 0 }]);
});

test('normalizeEntry: system, attachment, api-request, other', () => {
  assert.equal(normalizeEntry({ type: 'system', subtype: 'turn_duration' }, 1).subtype, 'turn_duration');
  const a = normalizeEntry({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'p' } }, 2);
  assert.equal(a.type, 'attachment'); assert.equal(a.subtype, 'queued_command'); assert.equal(a.text, 'p');
  const q = normalizeEntry({ type: 'api-request', querySource: 'repl_main_thread', params: { model: 'claude-sonnet-5-5', output_config: { effort: 'low' } } }, 3);
  assert.deepEqual(q.request, { model: 'claude-sonnet-5-5', effort: 'low', querySource: 'repl_main_thread' });
  assert.equal(normalizeEntry({ type: 'custom-title', customTitle: 'X' }, 4).text, 'X');
  assert.equal(parseLine('{broken', 5).rawType, 'parse-error');
});

test('file with a literal U+2028: line index, history, tail, follow', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-t-'));
  const f = join(dir, 's.jsonl');
  const lines = [
    raw({ type: 'user', uuid: 'a', message: { content: 'line with a paragraph separator' } }),
    raw({ type: 'api-request', querySource: 'repl_main_thread', params: { model: 'claude-haiku-4-5', output_config: { effort: 'low' } } }),
    raw({ type: 'assistant', uuid: 'b', message: { id: 'm1', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'reply' }] } }),
    raw({ type: 'custom-title', customTitle: 'Test' }),
  ];
  assert.ok(lines[0].includes(' '));
  writeFileSync(f, lines.join('\n') + '\n' + '{"type":"user","message":{"content":"incomple');
  const ix = new LineIndex(f);
  assert.equal(ix.update(), 4); // an incomplete tail is not a line
  const h = readHistory(f, { limit: 10 });
  // custom-title is a technical entry: skipped by default, visible with includeNoise 'tech'
  assert.equal(h.entries.length, 3);
  assert.equal((h.entries[0].blocks[0] as any).text, 'line with a paragraph separator');
  assert.equal(h.nextLine, 3);
  assert.equal(readHistory(f, { limit: 10, includeNoise: 'tech' }).entries.length, 4);
  assert.deepEqual(readHistory(f, { afterLine: 2, limit: 10 }).entries.map(e => e.line), [3]);
  const h2 = readHistory(f, { afterLine: 2, limit: 10, includeNoise: 'tech' });
  assert.deepEqual(h2.entries.map(e => e.line), [3, 4]);
  const h3 = readHistory(f, { beforeLine: 3, limit: 1 });
  assert.deepEqual(h3.entries.map(e => e.line), [2]);
  assert.deepEqual(tailInfo(f), { model: 'claude-haiku-4-5', effort: 'low', title: 'Test', mode: null, modelAt: null, lastAt: null });
  const got: number[] = [];
  const fl = new TranscriptFollower(f, e => got.push(e.line), undefined, 20);
  appendFileSync(f, 'te"}}\n' + raw({ type: 'assistant', uuid: 'c', message: { id: 'm2', content: [{ type: 'text', text: 'x y' }] } }) + '\n');
  fl.poll();
  assert.deepEqual(got, [5, 6]);
  fl.stop();
});

test('sessionUsage: dedup by message.id, subagents, incremental', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-u-'));
  const sid = '11111111-2222-3333-4444-555555555555';
  const f = join(dir, `${sid}.jsonl`);
  const a = (id: string, out: number, model = 'claude-haiku-5-5', extra: any = {}) => raw({ type: 'assistant', timestamp: '2026-11-02T10:00:00Z', message: { id, model, usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_creation: { ephemeral_1h_input_tokens: 60 }, cache_read_input_tokens: 1000, output_tokens: out, ...extra }, content: [] } });
  writeFileSync(f, [a('m1', 5), a('m1', 50), raw({ type: 'user', message: { content: 'x' } }), a('m2', 7, 'claude-sonnet-5-5')].join('\n') + '\n');
  let u = sessionUsage(f);
  assert.equal(u.messages, 2);
  assert.deepEqual(u.main['claude-haiku-5-5'], { msgs: 1, in: 10, cw5: 40, cw1h: 60, cr: 1000, out: 50, think: 0 });
  assert.equal(u.main['claude-sonnet-5-5'].out, 7);
  // appending: an incomplete line is not counted, after it is completed - it is
  appendFileSync(f, a('m3', 3).slice(0, 20));
  u = sessionUsage(f);
  assert.equal(u.messages, 2);
  appendFileSync(f, a('m3', 3).slice(20) + '\n' + raw({ type: 'assistant', message: { id: 'syn', model: '<synthetic>', usage: { output_tokens: 0 }, content: [] } }) + '\n');
  u = sessionUsage(f);
  assert.equal(u.messages, 3);
  assert.equal(u.main['claude-haiku-5-5'].msgs, 2);
  // subagent: a message copied from the main thread is not counted twice
  mkdirSync(join(dir, sid, 'subagents'), { recursive: true });
  writeFileSync(join(dir, sid, 'subagents', 'agent-x.jsonl'), [a('m1', 2), a('s1', 9)].join('\n') + '\n');
  u = sessionUsage(f);
  assert.equal(u.messages, 4);
  assert.equal(u.subagentFiles, 1);
  assert.deepEqual(Object.keys(u.subagents), ['claude-haiku-5-5']);
  assert.equal(u.subagents['claude-haiku-5-5'].out, 9);
});

test('images: numbering n in blocks and readImage', () => {
  const content = [{ type: 'text', text: 'a' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } }, { type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'r' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBB' } }] }];
  const e = normalizeEntry({ type: 'user', message: { content } }, 1);
  assert.deepEqual(e.blocks[1], { kind: 'image', mediaType: 'image/png', n: 0 });
  assert.deepEqual((e.blocks[2] as any).images, [{ n: 1, mediaType: 'image/jpeg' }]);
  assert.equal(collectImages(content).length, 2);
  const dir = mkdtempSync(join(tmpdir(), 'longhall-i-'));
  const f = join(dir, 's.jsonl');
  writeFileSync(f, raw({ type: 'user', message: { content: 'x' } }) + '\n' + raw({ type: 'user', message: { content } }) + '\n');
  assert.deepEqual(readImage(f, 2, 1), { mediaType: 'image/jpeg', data: 'BBB' });
  assert.equal(readImage(f, 1, 0), null);
  assert.equal(readImage(f, 9, 0), null);
});

test('compact_boundary: context size before and after compaction (0.7.0, idle compaction)', () => {
  const e = normalizeEntry({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-10-15T18:07:43.102Z', content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 224516, postTokens: 7901, durationMs: 1 } }, 3);
  assert.deepEqual(e.compact, { trigger: 'auto', preTokens: 224516, postTokens: 7901 });
  assert.equal(normalizeEntry({ type: 'system', subtype: 'informational', content: 'Compacted while idle, before the prompt cache expired' }, 4).compact, undefined);
});

test('normalizeEntry: a queued message with a pasted image (content blocks) keeps its text and image blocks', async () => {
  const { normalizeEntry } = await import('../transcript.mjs');
  const a = normalizeEntry({ type: 'attachment', attachment: { type: 'queued_command', prompt: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'look at this' }] } }, 7);
  assert.equal(a.subtype, 'queued_command');
  assert.equal(a.text, 'look at this');
  assert.deepEqual(a.blocks, [{ kind: 'image', mediaType: 'image/png', n: 0 }]);
});

test('tailInfo.lastAt: the last conversation entry, not the bookkeeping lines appended later (0.14.2)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-t-'));
  const f = join(dir, 's.jsonl');
  const lines = [
    { type: 'user', timestamp: '2026-11-03T13:52:57.346Z', message: { role: 'user', content: 'hi' } },
    { type: 'system', subtype: 'local_command', timestamp: '2026-11-03T13:52:57.549Z', content: '' },
    { type: 'attachment', timestamp: '2026-11-03T13:52:59.431Z', attachment: { type: 'date' } },
    { type: 'user', timestamp: '2026-11-03T13:52:57.567Z', isMeta: true, message: { role: 'user', content: 'x' } },
    { type: 'bridge-session', sessionId: 's', bridgeSessionId: 'cse_x', lastSequenceNum: 98 },
    { type: 'cost-state', sessionId: 's', totalCostUSD: 1 },
    { type: 'frame-link', sessionId: 's', timestamp: '2026-11-03T17:56:02.000Z' },
    { type: 'file-history-snapshot', snapshot: { timestamp: '2026-11-03T17:57:00.000Z' } },
  ];
  writeFileSync(f, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  assert.equal(tailInfo(f).lastAt, '2026-11-03T13:52:59.431Z');
});

test('0.16.21: a thinking update (thinkingDisplay "updates") is marked to show; the answers of AskUserQuestion come with the result', () => {
  const a = normalizeEntry({ type: 'assistant', thinkingDisplay: 'updates', message: { id: 'm', content: [{ type: 'thinking', thinking: 'Polecam PRO Vertical z Windą.' }, { type: 'thinking', thinking: '' }, { type: 'tool_use', id: 't', name: 'AskUserQuestion', input: {} }] } }, 1);
  assert.deepEqual(a.blocks.slice(0, 2), [{ kind: 'thinking', text: 'Polecam PRO Vertical z Windą.', shown: true }, { kind: 'thinking', text: '' }]);
  const plain = normalizeEntry({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'long raw reasoning' }] } }, 2);
  assert.equal((plain.blocks[0] as any).shown, undefined);
  const u = normalizeEntry({ type: 'user', toolUseResult: { questions: [], answers: { 'Które zestawy?': 'Te drewniane są kiepskie.' } }, message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'The user answered: …' }] } }, 3);
  assert.deepEqual((u.blocks[0] as any).answers, { 'Które zestawy?': 'Te drewniane są kiepskie.' });
});

test('0.18.24: SendUserFile - files in the tool result and readSentFile serves only those images', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-sf-'));
  const png = join(dir, 'a.png');
  writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]));
  const fakePng = join(dir, 'secret.png'); // named like an image, but not one
  writeFileSync(fakePng, 'PRIVATE KEY');
  const other = join(dir, 'notes.txt');
  writeFileSync(other, 'hello');
  const tur = { caption: 'c', attachments: [
    { path: png, size: 11, isImage: true, media_type: 'image/png', file_uuid: 'x' },
    { path: other, size: 5, isImage: false },
    { path: fakePng, size: 11, isImage: true, media_type: 'image/png' },
    { path: 'rel/b.png', isImage: true },
  ] };
  const result = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '4 files delivered to user.' }] }, toolUseResult: tur };
  const e = normalizeEntry(result, 1);
  assert.deepEqual((e.blocks[0] as any).files, [
    { k: 0, path: png, size: 11, mediaType: 'image/png', isImage: true },
    { k: 1, path: other, size: 5, mediaType: null, isImage: false },
    { k: 2, path: fakePng, size: 11, mediaType: 'image/png', isImage: true },
    { k: 3, path: 'rel/b.png', size: null, mediaType: null, isImage: true },
  ]);
  assert.equal(sentFiles({}), null);
  assert.equal(sentFiles({ attachments: [] }), null);
  const f = join(dir, 's.jsonl');
  writeFileSync(f, raw({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'SendUserFile', input: { files: [png] } }] }, toolUseResult: tur }) + '\n' + raw(result) + '\n');
  assert.deepEqual(readSentFile(f, 2, 0), { mediaType: 'image/png', data: readFileSync(png).toString('base64') });
  assert.equal(readSentFile(f, 2, 1), null, 'not an image');
  assert.equal(readSentFile(f, 2, 2), null, 'bytes are not an image');
  assert.equal(readSentFile(f, 2, 3), null, 'relative path');
  assert.equal(readSentFile(f, 2, 9), null, 'no such file number');
  assert.equal(readSentFile(f, 1, 0), null, 'only a user (tool result) line');
  assert.equal(readSentFile(f, 7, 0), null);
});
