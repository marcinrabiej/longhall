// Static guards for install/get.ps1 (published as https://longhall.ai/install.ps1) that run
// with the normal `node --test install/test/*.test.mjs`. The PowerShell parser, analyzer and
// Pester tests need Docker: install/test/ps1-check.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../get.ps1', import.meta.url), 'utf8');
const lines = src.split('\n');

test('get.ps1 runs only from its last line, so a truncated download runs nothing', () => {
  const nonEmpty = lines.filter(l => l.trim());
  assert.equal(nonEmpty.at(-1), '$null = Install-Longhall @PSBoundParameters');
  assert.equal(src.split('Install-Longhall @PSBoundParameters').length, 2, 'the entry call appears exactly once');
  assert.match(src, /^function Install-Longhall \{$/m);
  // Top level holds only comments, the param block, function definitions and the call.
  let depth = 0, inParam = false;
  for (const [i, line] of lines.entries()) {
    const t = line.trim();
    if (depth === 0 && !inParam && t && !t.startsWith('#')) {
      const ok = /^function [A-Za-z-]+ \{/.test(t) || t === '[CmdletBinding(PositionalBinding = $false)]' || t === 'param(' || t === '$null = Install-Longhall @PSBoundParameters';
      assert.ok(ok, `unexpected top-level statement on line ${i + 1}: ${t}`);
      if (t === 'param(') inParam = true;
    } else if (inParam && t === ')') { inParam = false; continue; }
    if (!inParam) depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
  }
  assert.equal(depth, 0, 'braces balance');
});

test('get.ps1 runs the Linux bootstrap from longhall.ai and stays ASCII', () => {
  assert.match(src, /DefaultInstallUrl = 'https:\/\/longhall\.ai\/install\.sh'/);
  assert.match(src, /PublishedUrl {6}= 'https:\/\/longhall\.ai\/install\.ps1'/);
  assert.match(src, /\$ErrorActionPreference = 'Stop'/);
  assert.match(src, /LONGHALL_INSTALL_URL/);
  // `irm` decodes a response without a charset as Latin-1; non-ASCII would be garbled.
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(src), 'ASCII only');
  // `exit` would close the user's PowerShell when run through `irm | iex`.
  assert.doesNotMatch(src, /^\s*exit\b/m);
});
