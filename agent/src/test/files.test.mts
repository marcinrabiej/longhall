// File preview (0.23.43): what the panel may read for a session, and how a path is resolved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSessionFile, readSessionRange, previewFile, fileKind, refusal, allowedRoots, resolveSessionPath, MAX_TEXT, MAX_BINARY, MAX_RANGE } from '../files.mjs';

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

test('0.27.7 file preview: films and sound - any size, read in parts up to MAX_RANGE, the same refusals', async () => {
  const { h, dev, roots } = home();
  assert.deepEqual(fileKind('/a/Promo.MP4'), { kind: 'video', mediaType: 'video/mp4' });
  assert.equal(fileKind('/a/c.mov').mediaType, 'video/quicktime');
  assert.equal(fileKind('/a/v.mp3').kind, 'audio');
  // a film larger than the whole-file limit is not "too large": it plays in parts
  const big = Buffer.alloc(MAX_BINARY + 3 * MAX_RANGE + 5);
  for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) & 0xff;
  writeFileSync(join(dev, 'promo.mp4'), big);
  const info = readSessionFile(join(dev, 'promo.mp4'), roots, false);
  assert.equal(info.kind, 'video');
  assert.equal(info.tooLarge, false);
  const first = readSessionRange(join(dev, 'promo.mp4'), roots, 0, 1);
  assert.deepEqual([first.start, first.end, Buffer.from(first.data, 'base64').length], [0, 1, 2]);
  const open = readSessionRange(join(dev, 'promo.mp4'), roots, 4096 * 3, undefined);
  assert.equal(open.end - open.start + 1, MAX_RANGE, 'an open range is cut at MAX_RANGE');
  assert.equal(Buffer.from(open.data, 'base64')[0], 3, 'the bytes from the asked offset');
  const tail = readSessionRange(join(dev, 'promo.mp4'), roots, big.length - 10, big.length + 100);
  assert.deepEqual([tail.start, tail.end, tail.size], [big.length - 10, big.length - 1, big.length]);
  assert.throws(() => readSessionRange(join(dev, 'promo.mp4'), roots, big.length, undefined), /outside the file/);
  assert.throws(() => readSessionRange(join(dev, 'promo.mp4'), roots, -1, 5), /outside the file/);
  assert.throws(() => readSessionRange(join(dev, 'promo.mp4'), roots, 10, 5), /end before its start/);
  // only films and sound; never a refused place
  assert.throws(() => readSessionRange(join(dev, 'notes.txt'), roots, 0, 10), /only a film or a sound file/);
  writeFileSync(join(h, 'private', 'secret.mp4'), 'x');
  assert.throws(() => readSessionRange(join(h, 'private', 'secret.mp4'), roots, 0, 0), /not shown/);
  // through previewFile (the RPC path)
  const viaRpc = await previewFile(join(dev, 'promo.mp4'), roots, { range: { start: 2, end: 3 } });
  assert.deepEqual([viaRpc.start, viaRpc.end], [2, 3]);
  // the whole file (download) keeps the limit
  assert.throws(() => readSessionFile(join(dev, 'promo.mp4'), roots, true), /too large/);
});

test('0.29.2 file preview: the agents configuration, without login files, secret values masked', () => {
  const { h, roots } = home();
  const claude = join(h, '.claude');
  mkdirSync(join(claude, 'skills', 'demo'), { recursive: true });
  mkdirSync(join(claude, 'projects', '-w-app'), { recursive: true });
  mkdirSync(join(h, '.codex'), { recursive: true });
  mkdirSync(join(h, '.gemini', 'tool-cli'), { recursive: true });
  mkdirSync(join(h, '.local', 'share', 'longhall', 'profiles', 'work', 'claude'), { recursive: true });
  writeFileSync(join(claude, 'settings.json'), '{\n  "env": { "ACME_API_KEY": "sk-123", "MODE": "fast", "ACME_TOKEN_FILE": "/w/token.txt" },\n  "model": "x"\n}\n');
  writeFileSync(join(claude, 'settings.json.bak-2026-01-01'), '{ "env": { "PASSWORD": "hunter2" } }');
  writeFileSync(join(claude, 'CLAUDE.md'), '# Rules\n');
  writeFileSync(join(claude, 'skills', 'demo', 'SKILL.md'), '# Demo\n');
  writeFileSync(join(claude, 'projects', '-w-app', 's1.jsonl'), '{"type":"user","message":"the config is {\\"auth_token\\": \\"abc\\", \\"name\\": \\"Alex\\"}","usage":{"input_tokens":12}}\n');
  writeFileSync(join(claude, '.credentials.json'), '{}');
  writeFileSync(join(h, '.claude.json'), '{ "primaryApiKey": "sk-9", "userID": "u1" }');
  writeFileSync(join(h, '.codex', 'config.toml'), 'model = "m"\n[mcp_servers.acme]\nenv = { ACME_TOKEN = "t-1", REGION = "eu" }\n');
  writeFileSync(join(h, '.codex', 'auth.json'), '{}');
  writeFileSync(join(h, '.gemini', 'GEMINI.md'), '# G\n');
  writeFileSync(join(h, '.gemini', 'tool-cli', 'oauth_creds.json'), '{}');
  writeFileSync(join(h, '.gemini', 'tool-cli', 'tool-oauth-token'), 't');
  writeFileSync(join(h, '.local', 'share', 'longhall', 'profiles', 'work', 'claude', '.claude.json'), '{ "oauthAccount": { "emailAddress": "alex@example.com" } }');
  const text = (p: string) => Buffer.from(readSessionFile(p, roots, true).data!, 'base64').toString('utf8');

  const settings = text('~/.claude/settings.json');
  assert.match(settings, /"ACME_API_KEY": "••••"/);
  assert.match(settings, /"MODE": "fast"/);
  assert.match(settings, /"ACME_TOKEN_FILE": "\/w\/token\.txt"/, 'the path to a token file is not a secret');
  assert.ok(!settings.includes('sk-123'));
  assert.equal(readSessionFile('~/.claude/settings.json.bak-2026-01-01', roots, false).kind, 'text', 'a backup reads as the file it copies');
  assert.ok(!text('~/.claude/settings.json.bak-2026-01-01').includes('hunter2'));
  assert.equal(text('~/.claude/CLAUDE.md'), '# Rules\n');
  assert.equal(text('~/.claude/skills/demo/SKILL.md'), '# Demo\n');
  const transcript = text('~/.claude/projects/-w-app/s1.jsonl');
  assert.ok(!transcript.includes('abc'), 'JSON quoted inside a transcript line');
  assert.match(transcript, /Alex/);
  assert.match(transcript, /"input_tokens":12/, 'numbers are not secrets');
  const cj = text('~/.claude.json');
  assert.ok(!cj.includes('sk-9'));
  assert.match(cj, /"userID": "u1"/);
  const toml = text('~/.codex/config.toml');
  assert.match(toml, /ACME_TOKEN = "••••"/);
  assert.match(toml, /REGION = "eu"/);
  assert.match(toml, /model = "m"/);
  assert.equal(text('~/.gemini/GEMINI.md'), '# G\n');
  assert.match(text('~/.local/share/longhall/profiles/work/claude/.claude.json'), /alex@example\.com/);
  for (const p of ['~/.claude/.credentials.json', '~/.codex/auth.json', '~/.gemini/tool-cli/oauth_creds.json', '~/.gemini/tool-cli/tool-oauth-token'])
    assert.throws(() => readSessionFile(p, roots, false), /not shown/, p);
  // a working file is never masked
  writeFileSync(join(h, 'dev', 'app', 'fixture.json'), '{ "api_key": "visible-in-the-project" }');
  assert.match(text('fixture.json'), /visible-in-the-project/);
});
