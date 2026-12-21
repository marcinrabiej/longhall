import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnLeadInfo, pickLead } from '../screen.mjs';

// 10.11.2026: the visible fullscreen screen shows only the tail of a long list above the question (no
// "⏺" line), so a read without enlarging the window finds no text; the read from the enlarged window a moment earlier
// (by the session list) has it whole and must win - the question card came without the list.
const side = (l: string) => l.padEnd(110) + '│' + 'pomiary/dev.json (untracked)';
const visible = [
  '     - made by a small shop, no battery',
  '     - https://example.test/oferta/1',
  '  2. Desk lamp B, 24 W - 79,90 zł',
  '     - https://example.test/oferta/2',
  '',
  '  For a small desk lamp A is the better choice.',
  '─'.repeat(110),
  '←  ☐ Lamps  ✔ Submit  →',
  '',
  '│ Które lampy wpisać do arkusza?',
  '',
  '❯ 1. [ ] Lamp A 49,90 (Recommended)',
  '  2. [ ] Lamp B 79,90',
  '  3. [ ] Type something',
  '     Submit',
  '─'.repeat(110),
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].map(side).join('\n');

const full = 'Znalazłem 6 lamp:\n\n  1. Desk lamp A, 12 W - 49,90 zł\n     - made by a small shop, no battery\n     - https://example.test/oferta/1\n  2. Desk lamp B, 24 W - 79,90 zł\n     - https://example.test/oferta/2\n\nFor a small desk lamp A is the better choice.';

test('the visible screen with the start of the text cut off gives no lead', () => {
  const r = turnLeadInfo(visible);
  assert.equal(r.text, null);
});

test('a lead read from the enlarged window a moment ago wins over an empty or cut visible read', () => {
  assert.equal(pickLead(null, full), full);
  assert.equal(pickLead('For a small desk lamp A is the better choice.', full), full);
  assert.equal(pickLead('nowy tekst', null), 'nowy tekst');
  assert.equal(pickLead(null, null), null);
});

test('a longer text on the screen now is not replaced by an unrelated shorter one', () => {
  const now = 'Zupełnie inny, dłuższy tekst nad nowym pytaniem, którego nie było w poprzednim odczycie.';
  assert.equal(pickLead(now, 'krótki stary'), now);
});
