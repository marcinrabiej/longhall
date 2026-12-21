import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureClaudePrefs, prefsToFix } from '../claudeprefs.mjs';
import { diffPanelOpen } from '../screen.mjs';

const dir = () => mkdtempSync(join(tmpdir(), 'lh-prefs-'));

test('diffSidebarOpen: false is set once, other keys stay, the mode is kept', () => {
  const p = join(dir(), '.claude.json');
  writeFileSync(p, JSON.stringify({ theme: 'light', projects: { '/x': { a: 1 } } }, null, 2));
  chmodSync(p, 0o600);
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), ['diffSidebarOpen']);
  const c = JSON.parse(readFileSync(p, 'utf8'));
  assert.equal(c.diffSidebarOpen, false);
  assert.equal(c.theme, 'light');
  assert.deepEqual(c.projects, { '/x': { a: 1 } });
  assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), []);
  // /diff opened the panel again (true): set back
  writeFileSync(p, JSON.stringify({ ...c, diffSidebarOpen: true }));
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), ['diffSidebarOpen']);
});

test('a fresh lock of Claude Code, a missing or broken file: nothing written', () => {
  const d = dir(), p = join(d, '.claude.json');
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), []);
  writeFileSync(p, '{ broken');
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), []);
  writeFileSync(p, '{}');
  mkdirSync(`${p}.lock`);
  assert.deepEqual(ensureClaudePrefs({ diffSidebarOpen: false }, p), []);
  assert.equal(readFileSync(p, 'utf8'), '{}');
  assert.deepEqual(prefsToFix({ diffSidebarOpen: false }, {}), []);
});

test('the diff panel on the right of the screen is recognized, a plain screen is not', () => {
  const row = (l: string, r: string) => l.padEnd(110) + '│' + r;
  const lines = [row('  - small local shop', '                ✕'), row('  - about 3 h', '4 files changed                      source: Current ▾'), row('', '')];
  for (let i = 0; i < 20; i++) lines.push(row(`  linia ${i}`, i % 3 ? `pomiary/${i}.json` : ''));
  assert.equal(diffPanelOpen(lines.join('\n')), true);
  assert.equal(diffPanelOpen(lines.map(l => l.slice(0, 110)).join('\n')), false);
  // a message that only mentions "files changed" in the conversation is not the panel
  assert.equal(diffPanelOpen(['⏺ 4 files changed, source: Current ▾ in the report', ...Array(20).fill('  tekst rozmowy, długi wiersz bez kolumny po prawej stronie ekranu')].join('\n')), false);
});

test('the terminal view is cut at the diff panel column; a screen without the panel stays as it is', async () => {
  const { withoutDiffPanel } = await import('../screen.mjs');
  const row = (l: string, r: string) => l.padEnd(110) + '│' + r;
  const lines = ['', row('  wiek 8+. To tor', '                ✕'), row('  Lego.', '4 files changed                      source: Current ▾')];
  for (let i = 0; i < 20; i++) lines.push(row(`  linia ${i}`, i % 3 ? `pomiary/${i}.json` : ''));
  lines.push('─'.repeat(100) + ' Wishlista ─│');
  const out = withoutDiffPanel(lines.join('\n')).split('\n');
  assert.equal(out[2], '  Lego.');
  assert.ok(out.every(l => !l.includes('pomiary') && !l.includes('source:')));
  const plain = 'linia 1\nlinia 2';
  assert.equal(withoutDiffPanel(plain), plain);
});
