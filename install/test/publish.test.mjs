import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishPlan, readEnvFile } from '../publish.mjs';

const latest = { version: '0.26.0', file: 'longhall-0.26.0.tar.gz', sha256: 'a'.repeat(64), node: '>=24' };

test('publish: latest.json goes last, after the archive (the bootstrap scripts belong to the website); archives are immutable', () => {
  const p = publishPlan('/out', latest);
  assert.deepEqual(p.uploads.map(u => u.key), ['releases/longhall-0.26.0.tar.gz', 'releases/longhall-0.26.0.tar.gz.sha256', 'releases/latest.json']);
  assert.equal(p.uploads[0].from, '/out/longhall-0.26.0.tar.gz');
  assert.match(p.uploads[0].cache, /immutable/);
  assert.match(p.uploads.at(-1).cache, /must-revalidate/);
  assert.deepEqual(p.invalidate, ['/releases/latest.json']);
  assert.throws(() => publishPlan('/out', { ...latest, file: '../evil.tar.gz' }), /unexpected file name/);
});

test('publish: the private env file', () => {
  assert.deepEqual(readEnvFile('# where\nLONGHALL_PUBLISH_BUCKET="b"\n\nAWS_PROFILE=site\nbad line\n'), { LONGHALL_PUBLISH_BUCKET: 'b', AWS_PROFILE: 'site' });
});
