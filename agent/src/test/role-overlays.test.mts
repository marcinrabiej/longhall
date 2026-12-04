import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roleArgs } from '../roles.mjs';

test('local role overlay follows public prompt; immutable private snapshots on launch/resume', () => {
  const root = mkdtempSync(join(tmpdir(), 'longhall-role-overlay-'));
  try {
    const roles = join(root, 'plugins'), local = { overlays: join(root, 'config', 'roles'), prompts: join(root, 'state', 'prompts') };
    mkdirSync(join(roles, 'jarl'), { recursive: true });
    mkdirSync(local.overlays, { recursive: true });
    const source = join(roles, 'jarl', 'ROLE.md');
    writeFileSync(source, 'Public role');
    assert.deepEqual(roleArgs('jarl', roles, 'append', true, local), ['--plugin-dir', join(roles, 'jarl'), '--append-system-prompt-file', source]);
    writeFileSync(join(local.overlays, 'jarl.local.md'), 'Private defaults');
    const first = roleArgs('jarl', roles, 'append', true, local).at(-1)!;
    assert.match(readFileSync(first, 'utf8'), /^Public role[\s\S]*Private defaults$/);
    assert.equal(statSync(first).mode & 0o777, 0o600);
    assert.equal(readFileSync(source, 'utf8'), 'Public role');
    assert.equal(roleArgs('jarl', roles, 'append', true, local).at(-1), first);
    writeFileSync(join(local.overlays, 'jarl.local.md'), 'Updated private defaults');
    const second = roleArgs('jarl', roles, 'append', true, local).at(-1)!;
    assert.notEqual(first, second);
    assert.match(readFileSync(first, 'utf8'), /Private defaults$/);
    assert.match(readFileSync(second, 'utf8'), /Updated private defaults$/);
    for (const [mode, hasPrompt] of [['agent', true], ['append', false]] as const) {
      const args = roleArgs('jarl', roles, mode, hasPrompt, local);
      assert.deepEqual(args.slice(0, 5), ['--plugin-dir', join(roles, 'jarl'), '--agent', 'jarl:jarl', '--append-system-prompt-file']);
      const text = readFileSync(args.at(-1)!, 'utf8');
      assert.match(text, /Updated private defaults$/);
      assert.ok(!text.includes('Public role'), 'agent mode does not duplicate ROLE.md');
    }
    // Never silently discard a configured overlay that cannot be read.
    rmSync(join(local.overlays, 'jarl.local.md'));
    mkdirSync(join(local.overlays, 'jarl.local.md'));
    assert.throws(() => roleArgs('jarl', roles, 'append', true, local));
    assert.throws(() => roleArgs('../private', roles, 'append', true, local), /invalid role/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
