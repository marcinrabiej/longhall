// 0.28.5: the sessionId -> account profile map the usage collector tags records with. Synthetic ids only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProfileSessionIndex, profileSessionsFromRateLog, profileSessionMap, ownProfileRoots } from '../profilesessions.mjs';

test('profile session index: notes profile sessions only, persists them, writes only on news', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lh-psi-'));
  const file = join(dir, 'profile-sessions.json');
  const ix = new ProfileSessionIndex(file);
  const NOW = Date.parse('2026-12-10T10:00:00Z');
  ix.note([{ sessionId: 'a', profile: 'work' }, { sessionId: 'b', profile: 'default' }, { sessionId: 'c', profile: null }, { sessionId: 'd', profile: '../x' }], NOW);
  assert.deepEqual(ix.entries(), { a: 'work' });
  const m1 = statSync(file).mtimeMs;
  ix.note([{ sessionId: 'a', profile: 'work' }], NOW + 60e3);
  assert.equal(statSync(file).mtimeMs, m1, 'nothing new: no write');
  // a fresh instance (agent restart) reads the file
  assert.deepEqual(new ProfileSessionIndex(file).entries(), { a: 'work' });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).sessions.a.profile, 'work');
  // entries older than 120 days are dropped on load
  const old = new ProfileSessionIndex(join(dir, 'old.json'));
  old.note([{ sessionId: 'z', profile: 'work' }], Date.now() - 121 * 86400e3);
  assert.deepEqual(new ProfileSessionIndex(join(dir, 'old.json')).entries(), {});
});

test('profile session map: status line log, recipes and the index (index > recipes > log)', () => {
  const log = [
    JSON.stringify({ ts: 'x', session_id: 's1', profile: 'work', seven_day_pct: 3 }),
    JSON.stringify({ ts: 'x', session_id: 'o1', seven_day_pct: 40 }), // the owner's line: no profile
    '{"torn": "profile"',
    JSON.stringify({ ts: 'x', session_id: 's2', profile: 'work' }),
  ].join('\n');
  assert.deepEqual(profileSessionsFromRateLog(log), { s1: 'work', s2: 'work' });
  const m = profileSessionMap({ s3: 'home' }, [{ sessionId: 's2', profile: 'home' }, { sessionId: 'o2', profile: null }], log);
  assert.deepEqual(m, { s1: 'work', s2: 'home', s3: 'home' });
});

test('own profile roots: a profile whose projects link to the shared root is not scanned twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lh-roots-'));
  const shared = join(dir, 'home', '.claude', 'projects');
  mkdirSync(shared, { recursive: true });
  const linked = join(dir, 'profiles', 'work', 'claude');
  mkdirSync(linked, { recursive: true });
  symlinkSync(shared, join(linked, 'projects'));
  const own = join(dir, 'profiles', 'solo', 'claude');
  mkdirSync(join(own, 'projects'), { recursive: true });
  const none = join(dir, 'profiles', 'empty', 'claude');
  mkdirSync(none, { recursive: true });
  assert.deepEqual(ownProfileRoots([{ id: 'work', claudeDir: linked }, { id: 'solo', claudeDir: own }, { id: 'empty', claudeDir: none }, { id: 'default', claudeDir: null }], shared), [{ profile: 'solo', root: join(own, 'projects') }]);
});
