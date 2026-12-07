// Library import from git (slice B5, armory.import.fetch) on throwaway local repositories (file:// with the internal
// allowFile option, never the network): one skill folder from the root or a path, a branch or tag, the files read
// from git objects (no checkout: a template hook and a smudge filter configured for the user never run), every
// refusal (credentials in the URL, protocols, refs, paths escaping the repository, a missing folder, no SKILL.md,
// the file count and size limits, a symbolic link pointing outside, a timeout), a link to a file inside read as that
// file, and the temporary clone directory gone after success and after every failure.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { importFetch, checkImportUrl, normPath, validRef, IMPORT_REFUSALS, IMPORT_LIMITS, LIBRARY_IMPORT_FEATURE } from '../armory/libimport.mjs';
import { skillFilesHash } from '../armory/model.mjs';
import { call } from '../armory/agentapi.mjs';
import { FEATURES } from '../server.mjs';
import type { NodeCtx } from '../armory/inventory.mjs';

const work = mkdtempSync(join(tmpdir(), 'longhall-libimport-'));
const TMP = join(work, 'clones');
const MARK = join(work, 'marks');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p: string, c: string | Buffer) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, c); };
const skillMd = (name: string, body = name) => `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const empty = () => !existsSync(TMP) || readdirSync(TMP).length === 0;
const opts = { allowFile: true, tmpRoot: TMP };
let n = 0;
/** a repository with the given files committed on main (null content = a symbolic link: [target]) */
function repo(files: Record<string, string | Buffer | [string]>, o: { tag?: string; branch?: Record<string, string> } = {}) {
  const dir = join(work, `r${++n}`);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q');
  for (const [p, c] of Object.entries(files)) { if (Array.isArray(c)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); symlinkSync(c[0], join(dir, p)); } else put(join(dir, p), c); }
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init');
  if (o.tag) git(dir, 'tag', o.tag);
  if (o.branch) { git(dir, 'checkout', '-q', '-b', 'next'); for (const [p, c] of Object.entries(o.branch)) put(join(dir, p), c); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'next'); git(dir, 'checkout', '-q', 'main'); }
  return { dir, url: `file://${dir}` };
}

before(() => {
  mkdirSync(MARK, { recursive: true });
  // a user-level template hook and a smudge filter that would leave a mark if git ever ran them for the clone
  const tpl = join(work, 'template');
  put(join(tpl, 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${join(MARK, 'hook')}\n`);
  chmodSync(join(tpl, 'hooks', 'post-checkout'), 0o755);
  const cfg = join(work, 'gitconfig');
  writeFileSync(cfg, `[user]\n\tname = T\n\temail = t@example.test\n[init]\n\tdefaultBranch = main\n\ttemplateDir = ${tpl}\n[commit]\n\tgpgsign = false\n[filter "mark"]\n\tsmudge = touch ${join(MARK, 'filter')} && cat\n\tclean = cat\n`);
  process.env.GIT_CONFIG_GLOBAL = cfg; process.env.GIT_CONFIG_NOSYSTEM = '1';
});
after(() => rmSync(work, { recursive: true, force: true }));

test('the flag and the URL rules: https and ssh only, no credentials, file only with the internal option', () => {
  assert.ok(FEATURES.includes(LIBRARY_IMPORT_FEATURE));
  assert.deepEqual(checkImportUrl('https://example.com/acme/skills.git'), { ok: true, protocol: 'https' });
  assert.deepEqual(checkImportUrl('ssh://git@example.com/acme/skills.git'), { ok: true, protocol: 'ssh' });
  assert.deepEqual(checkImportUrl('git@example.com:acme/skills.git'), { ok: true, protocol: 'ssh' });
  for (const u of ['https://user:secret@example.com/acme/skills.git', 'https://token@example.com/acme/skills.git', 'ssh://git:pw@example.com/acme/skills.git']) {
    const r = checkImportUrl(u); assert.equal(r.ok, false); assert.equal((r as any).refused, IMPORT_REFUSALS.credentials, u);
  }
  for (const u of ['http://example.com/acme/skills.git', 'git://example.com/acme/skills.git', 'ext::sh -c touch% /tmp/x', 'file:///tmp/x', '/tmp/x', '../x', '-uhelp', 'https://example.com/a b', 'ftp://example.com/x', '']) {
    const r = checkImportUrl(u); assert.equal(r.ok, false, u); assert.equal((r as any).refused, IMPORT_REFUSALS.protocol, u);
  }
  assert.deepEqual(checkImportUrl('file:///tmp/x', true), { ok: true, protocol: 'file' });
  assert.equal(normPath('../x'), null); assert.equal(normPath('a/../b'), null); assert.equal(normPath('/abs'), null); assert.equal(normPath('a//b'), null); assert.equal(normPath('.git/hooks'), null);
  assert.equal(normPath('skills/notes/'), 'skills/notes'); assert.equal(normPath(''), '');
  assert.ok(validRef('main') && validRef('v1.2.0') && validRef('feature/x'));
  for (const r of ['-x', '--upload-pack=x', 'a..b', 'a b', 'x^', 'HEAD@{1}', 'a:b']) assert.equal(validRef(r), false, r);
});

test('a skill from the repository root and from a path, at a branch or a tag; read from git objects, nothing run', async () => {
  const r = repo({
    'SKILL.md': skillMd('root-skill'), 'tool.sh': '#!/bin/sh\necho hi\n', '.gitattributes': '*.md filter=mark\n',
    'skills/notes/SKILL.md': skillMd('notes'), 'skills/notes/ref/guide.md': '# Guide\n', 'skills/notes/longhall.json': '{"tools":{"only":["claude"]}}\n',
    'skills/notes/LICENSE': 'MIT License\n', 'skills/notes/node_modules/x.js': 'x\n',
  }, { tag: 'v1', branch: { 'skills/notes/SKILL.md': skillMd('notes', 'next version') } });
  chmodSync(join(r.dir, 'tool.sh'), 0o755); git(r.dir, 'add', '-A'); git(r.dir, 'commit', '-q', '-m', 'exec'); git(r.dir, 'tag', '-f', 'v1');
  // the marks the setup itself left (git init and checkout of the source repository use the template and the filter)
  for (const f of readdirSync(MARK)) rmSync(join(MARK, f));
  const a: any = await importFetch({ url: r.url }, opts);
  assert.equal(a.ok, true, a.detail);
  // only the skill's own top-level longhall.json is left out; node_modules never
  assert.deepEqual(a.files.map((f: any) => [f.path, f.mode ?? null]).sort(), [['.gitattributes', null], ['SKILL.md', null], ['skills/notes/LICENSE', null], ['skills/notes/SKILL.md', null], ['skills/notes/longhall.json', null], ['skills/notes/ref/guide.md', null], ['tool.sh', 0o755]]);
  assert.equal(a.name, 'root-skill');
  assert.match(a.commit, /^[0-9a-f]{40}$/);
  assert.equal(a.hash, skillFilesHash(a.files));
  const b: any = await importFetch({ url: r.url, path: 'skills/notes/' }, opts);
  assert.equal(b.ok, true, b.detail);
  assert.deepEqual(b.files.map((f: any) => f.path).sort(), ['LICENSE', 'SKILL.md', 'ref/guide.md'], 'longhall.json and node_modules are left out');
  assert.deepEqual([b.name, b.path, b.ref, b.description], ['notes', 'skills/notes', null, 'About notes']);
  assert.ok(b.notes.some((x: string) => x.startsWith('longhall.json:')));
  const c: any = await importFetch({ url: r.url, path: 'skills/notes', ref: 'next' }, opts);
  assert.match(c.files.find((f: any) => f.path === 'SKILL.md').content, /next version/);
  const d: any = await importFetch({ url: r.url, path: 'skills/notes', ref: 'v1' }, opts);
  assert.doesNotMatch(d.files.find((f: any) => f.path === 'SKILL.md').content, /next version/);
  assert.deepEqual(readdirSync(MARK), [], 'no template hook and no smudge filter ran');
  assert.ok(empty(), 'the temporary clones are gone');
});

test('refusals: ref, path, folder, SKILL.md, limits, links outside; a link to a file inside is read; the clone is always removed', async () => {
  const r = repo({
    'skills/notes/SKILL.md': skillMd('notes'), 'skills/notes/shared.md': ['../../common/shared.md'], 'common/shared.md': '# Shared\n',
    'skills/notes/dirlink': ['../../common'],
    'skills/evil/SKILL.md': skillMd('evil'), 'skills/evil/passwd': ['../../../etc/passwd'],
    'skills/abs/SKILL.md': skillMd('abs'), 'skills/abs/x': ['/etc/hosts'],
    'skills/empty/README.md': 'no skill here\n',
    'skills/big/SKILL.md': skillMd('big'), 'skills/big/blob.bin': Buffer.alloc(IMPORT_LIMITS.fileBytes + 1, 1),
    'linked': ['skills/notes'],
  });
  const ok: any = await importFetch({ url: r.url, path: 'skills/notes' }, opts);
  assert.equal(ok.ok, true, ok.detail);
  assert.deepEqual(ok.files.map((f: any) => [f.path, f.content]).sort(), [['SKILL.md', skillMd('notes')], ['shared.md', '# Shared\n']]);
  assert.ok(ok.notes.some((x: string) => /dirlink: a symbolic link to the folder common/.test(x)));
  const cases: [any, string, RegExp?][] = [
    [{ url: r.url, ref: '--upload-pack=touch /tmp/x' }, IMPORT_REFUSALS.badRef],
    [{ url: r.url, ref: 'nope' }, IMPORT_REFUSALS.clone, /git clone:/],
    [{ url: r.url, path: '../outside' }, IMPORT_REFUSALS.badPath],
    [{ url: r.url, path: 'missing' }, IMPORT_REFUSALS.badPath, /no folder missing/],
    [{ url: r.url, path: 'linked' }, IMPORT_REFUSALS.badPath, /symbolic link/],
    [{ url: r.url, path: 'skills/empty' }, IMPORT_REFUSALS.noSkill],
    [{ url: r.url, path: 'skills/evil' }, IMPORT_REFUSALS.outsideLink, /passwd -> \.\.\/\.\.\/\.\.\/etc\/passwd/],
    [{ url: r.url, path: 'skills/abs' }, IMPORT_REFUSALS.outsideLink, /x -> \/etc\/hosts/],
    [{ url: r.url, path: 'skills/big' }, IMPORT_REFUSALS.limits, /blob\.bin has 1048577 bytes/],
    [{ url: `file://${join(work, 'no-such-repo')}` }, IMPORT_REFUSALS.clone],
    [{ url: 'https://user:pw@example.com/a.git' }, IMPORT_REFUSALS.credentials],
    [{ url: r.url, path: 'skills/notes' }, IMPORT_REFUSALS.protocol],
  ];
  for (const [p, refused, detail] of cases) {
    const x: any = await importFetch(p, p.url === r.url && refused === IMPORT_REFUSALS.protocol ? { tmpRoot: TMP } : opts);
    assert.equal(x.ok, false, JSON.stringify(p));
    assert.equal(x.refused, refused, `${JSON.stringify(p)}: ${x.detail}`);
    if (detail) assert.match(x.detail, detail);
    assert.ok(empty(), `the clone is gone after ${JSON.stringify(p)}`);
  }
  // too many files
  const many: Record<string, string> = { 'SKILL.md': skillMd('many') };
  for (let i = 0; i < IMPORT_LIMITS.files; i++) many[`f/${i}.md`] = `${i}\n`;
  const m: any = await importFetch({ url: repo(many).url }, opts);
  assert.deepEqual([m.ok, m.refused, m.detail], [false, IMPORT_REFUSALS.limits, `${IMPORT_LIMITS.files + 1} files (at most ${IMPORT_LIMITS.files})`]);
  // a timeout (simulated with a 1 ms budget): refused, nothing left
  const t: any = await importFetch({ url: r.url, path: 'skills/notes' }, { ...opts, timeoutMs: 1 });
  assert.deepEqual([t.ok, t.refused], [false, IMPORT_REFUSALS.timeout]);
  assert.ok(empty(), 'the clone is gone after the timeout');
});

test('the RPC never takes allowFile from its parameters (file URLs only with LONGHALL_IMPORT_ALLOW_FILE=1 on the agent)', async () => {
  const r = repo({ 'SKILL.md': skillMd('rpc') });
  const ctx: NodeCtx = { name: 'alpha', home: join(work, 'home'), claudeDir: join(work, 'home', '.claude'), stateDir: join(work, 'state'), rolesDir: null, directories: [] };
  const prev = process.env.LONGHALL_IMPORT_ALLOW_FILE;
  delete process.env.LONGHALL_IMPORT_ALLOW_FILE;
  try {
    const x = await call(ctx, 'armory.import.fetch', { url: r.url, allowFile: true });
    assert.deepEqual([x.ok, x.refused], [false, IMPORT_REFUSALS.protocol]);
    process.env.LONGHALL_IMPORT_ALLOW_FILE = '1';
    const y = await call(ctx, 'armory.import.fetch', { url: r.url });
    assert.equal(y.ok, true, y.detail);
    assert.deepEqual(y.files.map((f: any) => f.path), ['SKILL.md']);
    assert.deepEqual(readdirSync(join(ctx.stateDir, 'armory', 'import-tmp')), [], 'the clone under the state directory is gone');
  } finally { if (prev === undefined) delete process.env.LONGHALL_IMPORT_ALLOW_FILE; else process.env.LONGHALL_IMPORT_ALLOW_FILE = prev; }
});
