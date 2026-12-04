import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnLeadInfo, pickLead } from '../screen.mjs';

// 10.11.2026: the visible fullscreen screen shows only the tail of a long list above the question (no
// "⏺" line), so a read without enlarging the window finds no text; the read from the enlarged window a moment earlier
// (by the session list) has it whole and must win - the question card came without the list.
const side = (l: string) => l.padEnd(110) + '│' + 'pomiary/dev.json (untracked)';
const visible = [
  '     - polska firma, bez kleju',
  '     - https://example.test/oferta/1',
  '  2. Tor kulkowy Parkour, 254 el. - 141,89 zł',
  '     - https://example.test/oferta/2',
  '',
  '  Do samodzielnej zabawy lepszy jest starter 8+.',
  '─'.repeat(110),
  '←  ☐ Budowanie  ✔ Submit  →',
  '',
  '│ Które zestawy wpisać do arkusza?',
  '',
  '❯ 1. [ ] Wooden 89,90 (Recommended)',
  '  2. [ ] Parkour 141,89',
  '  3. [ ] Type something',
  '     Submit',
  '─'.repeat(110),
  '  4. Chat about this',
  '',
  'Enter to select · ↑/↓ to navigate · Esc to cancel',
].map(side).join('\n');

const full = 'Znalazłem 6 zestawów:\n\n  1. Wooden Tor kulkowy, 128 el. - 89,90 zł\n     - polska firma, bez kleju\n     - https://example.test/oferta/1\n  2. Tor kulkowy Parkour, 254 el. - 141,89 zł\n     - https://example.test/oferta/2\n\nDo samodzielnej zabawy lepszy jest starter 8+.';

test('the visible screen with the start of the text cut off gives no lead', () => {
  const r = turnLeadInfo(visible);
  assert.equal(r.text, null);
});

test('a lead read from the enlarged window a moment ago wins over an empty or cut visible read', () => {
  assert.equal(pickLead(null, full), full);
  assert.equal(pickLead('Do samodzielnej zabawy lepszy jest starter 8+.', full), full);
  assert.equal(pickLead('nowy tekst', null), 'nowy tekst');
  assert.equal(pickLead(null, null), null);
});

test('a longer text on the screen now is not replaced by an unrelated shorter one', () => {
  const now = 'Zupełnie inny, dłuższy tekst nad nowym pytaniem, którego nie było w poprzednim odczycie.';
  assert.equal(pickLead(now, 'krótki stary'), now);
});
