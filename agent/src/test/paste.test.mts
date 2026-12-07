// 0.23.39: pastes started in the same millisecond must not share a tmux buffer (a message reached the wrong session).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pasteText, setTmuxPath } from '../tmux.mjs';

test('pasteText: every paste has its own buffer, also in the same millisecond', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-paste-'));
  const bin = join(dir, 'tmux');
  // a stand-in for tmux: buffers are files, paste -d removes the buffer and appends its text to the target's file
  writeFileSync(bin, `#!/bin/sh
if [ "$1" = load-buffer ]; then cat > "${dir}/buf-$3"; exit 0; fi
[ -f "${dir}/buf-$5" ] || { echo "no buffer $5" >&2; exit 1; }
cat "${dir}/buf-$5" >> "${dir}/out-$7"; rm "${dir}/buf-$5"
`);
  chmodSync(bin, 0o755);
  const now = Date.now;
  const at = now();
  Date.now = () => at;
  setTmuxPath(bin);
  try {
    const ids = [1, 2, 3, 4, 5, 6];
    await Promise.all(ids.map(i => pasteText(`t${i}`, `message for session ${i}`)));
    for (const i of ids) assert.equal(readFileSync(join(dir, `out-t${i}`), 'utf8'), `message for session ${i}`);
  } finally { Date.now = now; setTmuxPath('tmux'); rmSync(dir, { recursive: true, force: true }); }
});
