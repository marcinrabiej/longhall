// 0.16.9: a window left enlarged by a stopped agent (captureExpanded interrupted) is restored at the next start.
// A throwaway tmux session on its own socket-less default server name; skipped without tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setExpandMarkerDir, restoreExpanded, paneGeometry, captureExpanded } from '../tmux.mjs';

const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

test('restoreExpanded: an enlarged window gets its size back, a resized-since one is left alone; markers removed', { skip: !hasTmux && 'no tmux' }, async () => {
  const name = `lh-test-expand-${process.pid}`;
  const pane = execFileSync('tmux', ['new-session', '-d', '-s', name, '-x', '120', '-y', '40', '-P', '-F', '#{pane_id}'], { encoding: 'utf8' }).trim();
  const dir = mkdtempSync(join(tmpdir(), 'lh-exp-'));
  setExpandMarkerDir(dir);
  try {
    // a normal expansion leaves no marker
    await captureExpanded(pane, { width: 300, height: 120, waitMs: 400 });
    assert.deepEqual(readdirSync(dir), []);
    assert.deepEqual([(await paneGeometry(pane))!.width, (await paneGeometry(pane))!.height], [120, 40]);
    // an agent that stopped in the middle: window at 300x120, marker left
    execFileSync('tmux', ['resize-window', '-t', pane, '-x', '300', '-y', '120']);
    writeFileSync(join(dir, `${pane}.json`), JSON.stringify({ target: pane, width: 120, height: 40, windowSize: null, to: { width: 300, height: 120 } }));
    assert.deepEqual(await restoreExpanded(), [pane]);
    const g = (await paneGeometry(pane))!;
    assert.deepEqual([g.width, g.height], [120, 40]);
    assert.deepEqual(readdirSync(dir), []);
    // a window resized by someone since: not touched, the marker dropped
    execFileSync('tmux', ['resize-window', '-t', pane, '-x', '150', '-y', '45']);
    writeFileSync(join(dir, `${pane}.json`), JSON.stringify({ target: pane, width: 120, height: 40, windowSize: null, to: { width: 300, height: 120 } }));
    assert.deepEqual(await restoreExpanded(), []);
    assert.equal((await paneGeometry(pane))!.width, 150);
    assert.deepEqual(readdirSync(dir), []);
  } finally { try { execFileSync('tmux', ['kill-session', '-t', `=${name}`]); } catch {} }
});
