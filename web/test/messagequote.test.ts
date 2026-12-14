// 0.28.0: a message to approve in a form's option preview is recognised and quoted (headers, then the formatted text)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, quotedPreview } from '../src/messageQuote.ts';

const MAIL = 'Do: jordan@example.com\nBCC: contact-group@example.com\nTemat: Re: Support Request\n\nHello Jordan,\n\nthank you for the report.\n\n- Messenger: fixed\n- WhatsApp: next week\n\nBest regards\nAlex Smith\nAcme';

test('a mail or Freshdesk reply: header lines (Polish and English) then the text', () => {
  const m = parseMessage(MAIL)!;
  assert.deepEqual(m.headers, [['Do', 'jordan@example.com'], ['BCC', 'contact-group@example.com'], ['Temat', 'Re: Support Request']]);
  assert.match(m.body, /^Hello Jordan,\n\nthank you/);
  assert.deepEqual(parseMessage('From: a@b.pl\nTo: c@d.pl\nSubject: Hi\nAttachments: x.pdf\nHello')!.headers.map(h => h[0]), ['From', 'To', 'Subject', 'Attachments']);
  assert.ok(parseMessage('\n\nDo: Anna (WhatsApp)\n\nHej, jutro o 10?'), 'one addressing line is enough');
});

test('not a message: no addressing line, no text, plain previews', () => {
  for (const t of ['', 'Line 1\nLine 2', 'CC: x@y.pl\n\nText', 'Do: x@y.pl\nTemat: t\n\n', 'Plan:\n1. a\n2. b', 'const to = 1;\nTo: be done']) assert.equal(parseMessage(t), null, t);
});

test('the first message among the options is the quoted one', () => {
  assert.equal(quotedPreview([{ preview: 'x' }, { preview: MAIL }, {}])?.text, MAIL);
  assert.equal(quotedPreview([{ preview: 'plain' }, {}]), null);
  assert.equal(quotedPreview(undefined), null);
});
