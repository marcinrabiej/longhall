// File preview (0.23.43): what the panel may read for a session, and how a path is resolved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSessionFile, fileKind, refusal, allowedRoots, resolveSessionPath, MAX_TEXT } from '../files.mjs';

function home() {
  const h = realpathSync(mkdtempSync(join(tmpdir(), 'lh-files-home-')));
  const dev = join(h, 'dev', 'app');
  mkdirSync(join(dev, 'docs', 'img'), { recursive: true });
  mkdirSync(join(dev, '.git'), { recursive: true });
  mkdirSync(join(h, '.ssh'), { recursive: true });
  mkdirSync(join(h, 'private'), { recursive: true });
  mkdirSync(join(h, 'uploads'), { recursive: true });
  writeFileSync(join(dev, 'docs', 'plan.md'), '# Plan\n\n![x](img/a.png)\n');
  writeFileSync(join(dev, 'docs', 'img', 'a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(dev, 'notes.txt'), 'x'.repeat(MAX_TEXT + 10));
  writeFileSync(join(dev, '.env'), 'SECRET=1');
  writeFileSync(join(dev, 'server.pem'), 'k');
  writeFileSync(join(dev, '.git', 'config'), '[core]');
  writeFileSync(join(dev, 'data.bin'), 'x');
  writeFileSync(join(h, '.ssh', 'id_ed25519'), 'k');
  writeFileSync(join(h, 'private', 'diary.md'), 'no');
  symlinkSync(join(h, 'private', 'diary.md'), join(dev, 'link.md'));
  // 0.23.44: private config kept in a working folder and linked from ~/.config (as ~/.config/longhall -> ~/dev/armory)
  mkdirSync(join(h, 'dev', 'armory'), { recursive: true });
  mkdirSync(join(h, '.config', 'app'), { recursive: true });
  writeFileSync(join(h, 'dev', 'armory', 'machines.json'), '{}');
  writeFileSync(join(h, 'dev', 'armory', 'deploy.env'), 'X=1');
  writeFileSync(join(h, 'dev', 'armory', 'mcp-token'), 't');
  symlinkSync(join(h, 'dev', 'armory', 'machines.json'), join(h, '.config', 'app', 'machines.json'));
  return { h, dev, roots: { home: h, cwd: dev, uploads: join(h, 'uploads') } };
}

test('file preview: kinds by extension', () => {
  assert.deepEqual(fileKind('/a/B.PNG'), { kind: 'image', mediaType: 'image/png' });
  assert.equal(fileKind('/a/x.svg').mediaType, 'image/svg+xml');
  assert.equal(fileKind('/a/README.md').kind, 'markdown');
  assert.equal(fileKind('/a/r.pdf').kind, 'pdf');
  assert.equal(fileKind('/a/q.csv').kind, 'text');
  assert.equal(fileKind('/a/Makefile').kind, 'text');
  assert.equal(fileKind('/a/x.zip').kind, 'other');
});

test('file preview: paths as sessions write them (absolute, ~, relative to the session folder, file://)', () => {
  const { h, dev, roots } = home();
  assert.equal(resolveSessionPath('docs/plan.md', roots), join(dev, 'docs', 'plan.md'));
  assert.equal(resolveSessionPath('~/dev/app/notes.txt', roots), join(dev, 'notes.txt'));
  assert.equal(resolveSessionPath(`file://${dev}/docs/plan%20x.md`, roots), join(dev, 'docs', 'plan x.md'));
  assert.equal(resolveSessionPath(`${dev}/docs/../notes.txt`, roots), join(dev, 'notes.txt'));
  assert.throws(() => resolveSessionPath('', roots), /path/);
  assert.throws(() => resolveSessionPath('a\0b', roots), /path/);
  assert.throws(() => resolveSessionPath('docs/plan.md', { ...roots, cwd: null }), /relative/);
  assert.ok(h);
});

test('file preview: reads working files; text is cut at the limit; info without content', () => {
  const { dev, roots } = home();
  const md = readSessionFile('docs/plan.md', roots, true);
  assert.equal(md.kind, 'markdown');
  assert.equal(Buffer.from(md.data!, 'base64').toString(), '# Plan\n\n![x](img/a.png)\n');
  assert.equal(md.dir, join(dev, 'docs'));
  const img = readSessionFile(join(dev, 'docs', 'img', 'a.png'), roots, true);
  assert.equal(img.mediaType, 'image/png');
  assert.equal(Buffer.from(img.data!, 'base64').length, 4);
  const big = readSessionFile('notes.txt', roots, true);
  assert.equal(big.truncated, true);
  assert.equal(Buffer.from(big.data!, 'base64').length, MAX_TEXT);
  const info = readSessionFile('notes.txt', roots, false);
  assert.equal(info.data, undefined);
  assert.equal(info.size, MAX_TEXT + 10);
  assert.equal(info.truncated, true);
  assert.equal(readSessionFile('data.bin', roots, false).kind, 'other');
  assert.throws(() => readSessionFile('data.bin', roots, true), /no preview/);
  // 0.26.5: files a previewed page loads come whole and of any type; the same refusals hold
  const asset = readSessionFile('notes.txt', roots, true, true);
  assert.equal(Buffer.from(asset.data!, 'base64').length, MAX_TEXT + 10); assert.equal(asset.truncated, undefined);
  assert.ok(readSessionFile('data.bin', roots, true, true).data);
  assert.throws(() => readSessionFile('.env', roots, true, true), /not shown/);
  assert.throws(() => readSessionFile('~/.ssh/id_ed25519', roots, true, true), /not shown/);
});

test('file preview: never keys, environment files, git internals, links out of the working folders or other folders', () => {
  const { h, dev, roots } = home();
  for (const p of ['.env', 'server.pem', '.git/config']) assert.throws(() => readSessionFile(p, roots, false), /not shown/, p);
  assert.throws(() => readSessionFile(join(h, '.ssh', 'id_ed25519'), roots, false), /not shown/);
  assert.throws(() => readSessionFile(join(h, 'private', 'diary.md'), roots, false), /outside the working folders/);
  assert.throws(() => readSessionFile('link.md', roots, false), /outside the working folders/);
  assert.throws(() => readSessionFile('~/.config/app/machines.json', roots, false), /not shown/, 'a link from ~/.config into ~/dev');
  assert.equal(readSessionFile('~/dev/armory/machines.json', roots, false).kind, 'text', 'the same file at its own place is fine');
  assert.throws(() => readSessionFile('~/dev/armory/deploy.env', roots, false), /not shown/, 'any .env file');
  assert.throws(() => readSessionFile('~/dev/armory/mcp-token', roots, false), /not shown|no preview/, 'token files');
  assert.throws(() => readSessionFile('/etc/hosts', roots, false), /outside the working folders|no such file/);
  assert.throws(() => readSessionFile('missing.md', roots, false), /no such file/);
  assert.throws(() => readSessionFile('docs', roots, false), /folder/);
  // the home itself is never a root (only folders inside it)
  assert.ok(!allowedRoots({ ...roots, cwd: h }).includes(h));
  assert.equal(refusal(join(dev, 'docs', 'plan.md'), allowedRoots(roots)), null);
});
