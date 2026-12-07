// Test hygiene: removes the temporary directories a test process creates.
//
// Loaded before the tests (`node --import ../testing/tmpclean.mjs --test ...` in the package
// npm scripts, or imported first by plain test scripts). It wraps fs.mkdtemp / mkdtempSync /
// fs.promises.mkdtemp, records every directory they create inside the system temp dir and
// removes those directories when the process exits, whether the tests passed or failed.
// `node --test` forwards the flag to each test file's own process, so every file cleans up
// after itself. Directories that child processes create are not tracked here: tests point
// them inside a directory of their own (HOME, state dir, cwd), which goes with the parent.
//
// Only directories this process created are removed, nothing else in the temp dir.
// LONGHALL_KEEP_TMP=1 keeps them (for debugging a failing test).
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const fsp = require('node:fs/promises');

const KEY = Symbol.for('longhall.tmpclean');
if (!globalThis[KEY]) {
  const created = new Set();
  globalThis[KEY] = created;

  const roots = () => {
    const out = new Set();
    for (const t of [tmpdir(), process.env.TMPDIR].filter(Boolean)) {
      const r = resolve(t);
      out.add(r);
      try { out.add(fs.realpathSync.native(r)); } catch { /* temp dir missing: nothing to track */ }
    }
    return [...out];
  };
  const inTmp = (p) => {
    const abs = resolve(String(p));
    return roots().some(r => abs.startsWith(r.endsWith(sep) ? r : r + sep));
  };
  const note = (p) => { if (typeof p === 'string' && inTmp(p)) created.add(resolve(p)); return p; };

  const { mkdtempSync, mkdtemp } = fs;
  const pMkdtemp = fsp.mkdtemp;
  fs.mkdtempSync = function (...a) { return note(mkdtempSync.apply(this, a)); };
  fs.mkdtemp = function (...a) {
    const cb = a[a.length - 1];
    if (typeof cb !== 'function') return mkdtemp.apply(this, a);
    return mkdtemp.call(this, ...a.slice(0, -1), (err, dir) => { if (!err) note(dir); cb(err, dir); });
  };
  fsp.mkdtemp = async function (...a) { return note(await pMkdtemp.apply(this, a)); };
  syncBuiltinESMExports();

  process.on('exit', () => {
    if (process.env.LONGHALL_KEEP_TMP === '1') return;
    // newest first, so a directory created inside another tracked one goes before its parent
    for (const d of [...created].reverse()) {
      try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best effort: busy or already gone */ }
    }
  });
}
