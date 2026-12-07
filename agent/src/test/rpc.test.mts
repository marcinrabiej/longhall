import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LineSplitter, parseMessage, encode, errorResponse } from '../rpc.mjs';

test('LineSplitter: lines split into chunks and several lines in one chunk', () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push('{"a":1}\n{"b"'), ['{"a":1}']);
  assert.deepEqual(s.push(':2}\n{"c":3}\n'), ['{"b":2}', '{"c":3}']);
  assert.equal(s.end(), null);
});

test('LineSplitter: a multi-byte char cut between Buffer chunks', () => {
  const s = new LineSplitter();
  const b = Buffer.from('{"t":"cr\u00e8me \u017c\u00f3\u0142\u0107"}\n', 'utf8');
  const cut = b.indexOf(0xc3) + 1; // inside the 2-byte "\u00e8"
  assert.deepEqual(s.push(b.subarray(0, cut)), []);
  assert.deepEqual(s.push(b.subarray(cut)), ['{"t":"cr\u00e8me \u017c\u00f3\u0142\u0107"}']);
});

test('LineSplitter: U+2028 and U+2029 do not end a line', () => {
  const s = new LineSplitter();
  const line = JSON.stringify({ t: 'a b c' }).replace(/\\u2028/g, ' ').replace(/\\u2029/g, ' ');
  const out = s.push(Buffer.from(line + '\n'));
  assert.equal(out.length, 1);
  assert.equal(JSON.parse(out[0]).t, 'a b c');
});

test('LineSplitter: CRLF and a tail without \\n', () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push('x\r\ny'), ['x']);
  assert.equal(s.end(), 'y');
});

test('parseMessage and encoding', () => {
  assert.equal(parseMessage('').ok, false);
  assert.equal(parseMessage('[1]').ok, false);
  assert.equal(parseMessage('{bad').ok, false);
  const p = parseMessage('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.ok(p.ok && p.msg.method === 'ping');
  assert.equal(encode({ a: 1 }), '{"a":1}\n');
  assert.deepEqual(JSON.parse(errorResponse(3, -32601, 'x')), { jsonrpc: '2.0', id: 3, error: { code: -32601, message: 'x' } });
});
