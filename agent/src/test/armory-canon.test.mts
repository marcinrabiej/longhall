// One canon for all tools (0.12.0): inline conditional blocks in layers (render, assemble, map back), one shared skill
// list fanned out to every enrolled tool with per-skill exclusions in skills/<name>/longhall.json, canon MCP servers
// translated per tool (Claude ~/.claude.json, Codex config.toml, Antigravity mcp_config.json) with secrets resolved
// only on the node, adoption with secret extraction, TOML preservation, and the Antigravity adapter.
// All fixtures are synthetic (fake tokens).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderLayer, assemble, mapBack } from '../armory/layers.mjs';
import { parseArmory, computeDesired, TreeFile } from '../armory/model.mjs';
import { plan, apply, status, enroll, readManifest } from '../armory/node.mjs';
import { buildInventory } from '../armory/inventory.mjs';
import { translate, toCanon, extractSecrets, validateCanon, resolve, displayServer, sameServer } from '../armory/mcpcanon.mjs';
import { parseToml, editMcpServers } from '../armory/toml.mjs';
import { readSecrets, writeSecrets, parseSecrets } from '../armory/secrets.mjs';
import { mcpExtract } from '../armory/agentapi.mjs';
import { adapter } from '../armory/tools/index.mjs';
import { itemTool, appliesTo } from '../armory/toolmeta.mjs';

const f = (path: string, content: string): TreeFile => ({ path, encoding: 'utf8', content, size: Buffer.byteLength(content) });
const FAKE = 'sk-test-0000000000000000000000000000fake';

// ---------- inline blocks ----------

const COMMON = [
  '# Rules',
  '',
  'Canon paragraph.',
  '',
  '<!-- longhall:only claude -->',
  '## Claude only',
  '',
  'Delegate to subagents.',
  '<!-- longhall:end -->',
  '',
  '## Shared',
  '',
  'Wait at most 270 s.',
  '',
  '<!-- longhall:except codex,antigravity -->',
  'Not for Codex or Antigravity.',
  '<!-- longhall:end -->',
].join('\n') + '\n';

test('inline blocks: markers removed, tool-specific paragraphs kept or dropped with one blank line between paragraphs', () => {
  const c = renderLayer(COMMON, 'claude');
  assert.equal(c.text, '# Rules\n\nCanon paragraph.\n\n## Claude only\n\nDelegate to subagents.\n\n## Shared\n\nWait at most 270 s.\n\nNot for Codex or Antigravity.');
  assert.equal(c.errors.length, 0);
  const x = renderLayer(COMMON, 'codex');
  assert.equal(x.text, '# Rules\n\nCanon paragraph.\n\n## Shared\n\nWait at most 270 s.');
  assert.equal(renderLayer(COMMON, 'antigravity').text, x.text);
  // a layer that is one block only is empty for the other tools (skipped by assemble)
  const only = '<!-- longhall:only claude -->\n## Chrome\nclaude-in-chrome.\n<!-- longhall:end -->\n';
  assert.equal(renderLayer(only, 'codex').text, '');
  const a = assemble([{ armory: 'me', path: 'rules/common.md', content: COMMON }, { armory: 'me', path: 'rules/nodes/mac.md', content: only }], 'codex');
  assert.deepEqual(a.layers.map(l => l.path), ['rules/common.md']);
  // without markers the old behaviour is unchanged (no source map recorded)
  const plain = assemble([{ armory: 'me', path: 'rules/common.md', content: '# A\nb\n' }], 'claude');
  assert.equal(plain.layers[0].map, undefined);
  // nesting and malformed markers
  const nested = '<!-- longhall:except codex -->\nA\n<!-- longhall:only antigravity -->\nB\n<!-- longhall:end -->\nC\n<!-- longhall:end -->\n';
  assert.equal(renderLayer(nested, 'claude').text, 'A\nC');
  assert.equal(renderLayer(nested, 'antigravity').text, 'A\nB\nC');
  assert.equal(renderLayer(nested, 'codex').text, '');
  assert.ok(renderLayer('x <!-- longhall:only claude --> y\n', 'claude').errors.length === 1);
  assert.ok(renderLayer('<!-- longhall:only claude -->\nopen\n', 'claude').errors.some(e => /never closed/.test(e)));
  assert.ok(renderLayer('<!-- longhall:only cursor -->\nx\n<!-- longhall:end -->\n', 'claude').errors.some(e => /unknown tool cursor/.test(e)));
});

test('inline blocks: accept into canon maps edits back around hidden lines, into the right block', () => {
  for (const tool of ['claude', 'codex']) {
    const a = assemble([{ armory: 'me', path: 'rules/common.md', content: COMMON }], tool);
    const r = a.layers[0];
    assert.ok(r.map && r.source);
    // unchanged file -> unchanged layer source
    const same = mapBack(a.text, a.layers, a.text);
    assert.ok(same.ok && same.layers[0].content === COMMON && !same.layers[0].changed);
  }
  const a = assemble([{ armory: 'me', path: 'rules/common.md', content: COMMON }], 'claude');
  // add a line at the end of the Claude-only paragraph -> lands inside the block
  const cur = a.text.replace('Delegate to subagents.\n', 'Delegate to subagents.\nVerify the result.\n');
  const mb = mapBack(a.text, a.layers, cur);
  assert.ok(mb.ok);
  assert.ok(mb.layers[0].content.includes('Delegate to subagents.\nVerify the result.\n<!-- longhall:end -->'), mb.ok ? mb.layers[0].content : '');
  // a new paragraph after the blank line (outside the block) stays shared
  const cur2 = a.text.replace('## Shared\n', 'New shared line.\n\n## Shared\n');
  const mb2 = mapBack(a.text, a.layers, cur2);
  assert.ok(mb2.ok && mb2.layers[0].content.includes('<!-- longhall:end -->\n\nNew shared line.\n\n## Shared'));
  // edit seen in the Codex file: the hidden Claude block stays untouched
  const cx = assemble([{ armory: 'me', path: 'rules/common.md', content: COMMON }], 'codex');
  const mb3 = mapBack(cx.text, cx.layers, cx.text.replace('Wait at most 270 s.', 'Wait at most 270 s, in chunks.'));
  assert.ok(mb3.ok);
  const c3 = mb3.layers[0].content;
  assert.ok(c3.includes('Wait at most 270 s, in chunks.') && c3.includes('<!-- longhall:only claude -->\n## Claude only\n\nDelegate to subagents.\n<!-- longhall:end -->') && c3.includes('Not for Codex or Antigravity.'));
  // re-rendering the result for Claude shows the edit there too
  assert.ok(renderLayer(c3, 'claude').text.includes('in chunks.'));
  // deleting a line inside the block
  const mb4 = mapBack(a.text, a.layers, a.text.replace('Delegate to subagents.\n', ''));
  assert.ok(mb4.ok && !mb4.layers[0].content.includes('Delegate') && mb4.layers[0].content.includes('<!-- longhall:only claude -->\n## Claude only\n\n<!-- longhall:end -->'));
});

// ---------- armory, skills fan-out ----------

function tree(extra: TreeFile[] = []): TreeFile[] {
  return [
    f('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['mac', 'hub'] })),
    f('rules/common.md', COMMON),
    f('rules/nodes/mac.md', '<!-- longhall:only claude -->\n## Chrome\nclaude-in-chrome profile.\n<!-- longhall:end -->\n'),
    f('rules/tools/codex.md', '# Codex exception\nKeep Codex files under ~/.codex.\n'),
    f('skills/shared/SKILL.md', '---\ndescription: shared\n---\nshared\n'),
    f('skills/chrome-only/SKILL.md', '---\ndescription: claude-in-chrome\n---\nchrome\n'),
    f('skills/chrome-only/longhall.json', JSON.stringify({ tools: { only: ['claude'] } })),
    f('mcp/tracker.json', JSON.stringify({ type: 'stdio', command: 'npx', args: ['-y', 'tracker-mcp'], env: { TRACKER_TOKEN: '${secret:TRACKER_TOKEN}', TRACKER_URL: 'https://tracker.example.com' } })),
    f('mcp/docs.json', JSON.stringify({ type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${secret:DOCS_TOKEN}' } })),
    f('mcp/docs.longhall.json', JSON.stringify({ tools: { except: ['antigravity'] }, overrides: { codex: { startup_timeout_sec: 30, tools: { search: { approval_mode: 'approve' } } } } })),
    f('mcp/legacy-sse.json', JSON.stringify({ type: 'sse', url: 'https://sse.example.com/sse' })),
    f('mcp/local.json', JSON.stringify({ command: '~/bin/local-mcp', args: ['~/data'] })),
    f('nodes/mac.json', JSON.stringify({ skills: ['shared', 'chrome-only'], mcp: ['tracker', 'docs', 'legacy-sse', 'local'] })),
    f('nodes/hub.json', JSON.stringify({ skills: ['shared'], tools: { antigravity: { skills: false } } })),
    ...extra,
  ];
}
const load = (t: TreeFile[]) => parseArmory({ name: 'me', node: null, path: '/x', autoCommit: false }, { root: '/x', files: t });

test('desired: one canon, per-tool rules, skills and MCP servers', () => {
  const d = computeDesired('mac', [load(tree())]);
  const t = d.tools!;
  assert.ok(t.claude.rules!.content.includes('Delegate to subagents.') && t.claude.rules!.content.includes('claude-in-chrome profile.'));
  assert.ok(!t.codex.rules!.content.includes('Delegate') && !t.codex.rules!.content.includes('claude-in-chrome') && t.codex.rules!.content.includes('Keep Codex files'));
  assert.ok(!t.antigravity.rules!.content.includes('Delegate') && !t.antigravity.rules!.content.includes('Keep Codex files'));
  assert.ok(t.antigravity.rules!.content.startsWith('<!-- Generated by Longhall from armory layers (me:rules/common.md) for Antigravity.'));
  assert.ok(!t.claude.rules!.content.includes('longhall:'), 'markers never reach the files');
  assert.deepEqual(t.claude.skills.map(s => s.name), ['shared', 'chrome-only']);
  assert.deepEqual(t.codex.skills.map(s => s.name), ['shared']);
  assert.deepEqual(t.antigravity.skills.map(s => s.name), ['shared']);
  // legacy mirror for 0.11 agents
  assert.equal(d.claudeMd, t.claude.rules);
  assert.deepEqual(d.codexSkills!.map(s => s.name), ['shared']);
  // MCP: claude gets the canon object, codex the TOML shape with overrides, antigravity serverUrl; SSE skipped where unsupported
  const byName = (tool: string) => Object.fromEntries(t[tool].mcp.map(m => [m.name, m]));
  assert.deepEqual(byName('claude').docs.native, { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer ${secret:DOCS_TOKEN}' } });
  assert.deepEqual(byName('codex').docs.native, { url: 'https://docs.example.com/mcp', http_headers: { Authorization: 'Bearer ${secret:DOCS_TOKEN}' }, startup_timeout_sec: 30, tools: { search: { approval_mode: 'approve' } } });
  assert.equal(byName('antigravity').docs, undefined, 'docs is excluded from Antigravity by its metadata');
  assert.deepEqual(byName('antigravity').tracker.native, { command: 'npx', args: ['-y', 'tracker-mcp'], env: { TRACKER_TOKEN: '${secret:TRACKER_TOKEN}', TRACKER_URL: 'https://tracker.example.com' } });
  assert.deepEqual(byName('codex').tracker.secrets, ['TRACKER_TOKEN']);
  assert.ok(byName('claude')['legacy-sse'] && !byName('codex')['legacy-sse'] && !byName('antigravity')['legacy-sse']);
  assert.ok(d.notes.some(n => /SSE/.test(n)));
  const hub = computeDesired('hub', [load(tree())]);
  assert.deepEqual(hub.tools!.antigravity.skills, [], 'tools.antigravity.skills: false');
  assert.deepEqual(hub.tools!.claude.mcp, [], 'MCP servers are opt-in per node (default none)');
});

test('canon validation refuses literal credentials', () => {
  assert.ok(validateCanon('x', { command: 'npx', env: { API_TOKEN: FAKE } }).some(e => /env\.API_TOKEN looks like a credential/.test(e)));
  assert.ok(validateCanon('x', { type: 'http', url: 'https://x', headers: { Authorization: 'Bearer abc' } }).some(e => /headers\.Authorization/.test(e)));
  assert.ok(validateCanon('x', { command: 'npx', args: ['--api-key', 'abcdefghijkl'] }).some(e => /args\[1\]/.test(e)));
  assert.deepEqual(validateCanon('x', { command: 'node', args: ['/srv/x.js'], env: { API_TOKEN: '${secret:X_API_TOKEN}', MODE: 'prod' } }), []);
  const a = load(tree([f('mcp/bad.json', JSON.stringify({ command: 'npx', env: { TOKEN: FAKE } }))]));
  assert.ok(a.mcp.bad.errors.length > 0);
});

test('translate / toCanon round trip per tool; tool-only keys become overrides', () => {
  const canon = { type: 'stdio', command: 'node', args: ['a.js'], env: { K: 'v' } };
  for (const tool of ['claude', 'codex', 'antigravity']) {
    const n = translate(tool, canon).native;
    const back = toCanon(tool, n);
    assert.deepEqual(back.server, canon, tool);
    assert.deepEqual(back.overrides, {});
  }
  const cx = toCanon('codex', { command: 'python3', args: ['s.py'], env: { DRIVE_ACCOUNT: 'work' }, startup_timeout_sec: 20, tools: { list_recent: { approval_mode: 'approve' } } });
  assert.deepEqual(cx.server, { type: 'stdio', command: 'python3', args: ['s.py'], env: { DRIVE_ACCOUNT: 'work' } });
  assert.deepEqual(cx.overrides, { startup_timeout_sec: 20, tools: { list_recent: { approval_mode: 'approve' } } });
  const ag = toCanon('antigravity', { serverUrl: 'https://x/mcp', headers: { 'X-Key': 'k' }, disabledTools: ['a'] });
  assert.deepEqual(ag.server, { type: 'http', url: 'https://x/mcp', headers: { 'X-Key': 'k' } });
  assert.deepEqual(ag.overrides, { disabledTools: ['a'] });
  // Codex "always allow" approvals added by the user do not count as a difference
  assert.ok(sameServer('codex', { command: 'node', args: ['a.js'], env: { K: 'v' }, tools: { t1: { approval_mode: 'approve' } } }, translate('codex', canon).native));
  assert.ok(sameServer('claude', { command: 'node', args: ['a.js'], env: { K: 'v' } }, canon), 'a missing type means stdio');
});

test('secret extraction: credentials move to the node store, placeholders stay in the canon', () => {
  const server = { type: 'stdio', command: 'npx', args: ['-y', 'x-mcp', '--api-key', FAKE, 'GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123'], env: { API_TOKEN: 'plain-but-secret-name', MODE: 'prod', CONFIG_PATH: '/Users/me/x.json' } };
  const ex = extractSecrets('x', server);
  assert.deepEqual(ex.server.env, { API_TOKEN: '${secret:X_API_TOKEN}', MODE: 'prod', CONFIG_PATH: '/Users/me/x.json' });
  assert.equal(ex.server.args[3], '${secret:X_ARG_3}');
  assert.equal(ex.server.args[4], 'GITHUB_TOKEN=${secret:X_ARG_GITHUB_TOKEN}');
  assert.deepEqual(ex.secrets.map(s => s.name).sort(), ['X_API_TOKEN', 'X_ARG_3', 'X_ARG_GITHUB_TOKEN']);
  assert.equal(JSON.stringify(ex.server).includes(FAKE), false);
  const http = extractSecrets('docs', { type: 'http', url: 'https://u:pw123456@docs.example.com/mcp?api_key=abc123def456', headers: { Authorization: 'Bearer tok-123456789', 'X-Team': 'blue' } });
  assert.equal(http.server.headers.Authorization, 'Bearer ${secret:DOCS_HEADER_AUTHORIZATION}');
  assert.equal(http.server.headers['X-Team'], '${secret:DOCS_HEADER_X_TEAM}', 'every header value is treated as a secret');
  assert.ok(!http.server.url.includes('pw123456') && !http.server.url.includes('abc123def456'), http.server.url);
  // forced env keys
  assert.equal(extractSecrets('x', server, { secretEnv: ['MODE'] }).server.env.MODE, '${secret:X_MODE}');
  // resolve + display: the value is used on the node, the display shows the placeholder again
  const r = resolve(ex.server, { home: '/home/me', secrets: Object.fromEntries(ex.secrets.map(s => [s.name, s.value])), env: {} });
  assert.equal(r.missing.length, 0);
  assert.equal(r.value.args[3], FAKE);
  const shown = JSON.stringify(displayServer(r.value, Object.fromEntries(ex.secrets.map(s => [s.name, s.value])), ex.server));
  assert.ok(!shown.includes(FAKE) && shown.includes('${secret:X_ARG_3}'));
  assert.deepEqual(resolve({ command: '~/bin/x', args: ['${env:NOPE}'] }, { home: '/home/me', secrets: {}, env: {} }), { value: { command: '/home/me/bin/x', args: [''] }, missing: ['env:NOPE'] });
});

test('secret store: parse, write with mode 0600, refuse a world-readable file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'longhall-secrets-'));
  const p = join(dir, 'longhall', 'secrets.env');
  writeSecrets(p, { A_TOKEN: 'abc', B_VALUE: 'with space # and "quote"' });
  assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.deepEqual(readSecrets(p).values, { A_TOKEN: 'abc', B_VALUE: 'with space # and "quote"' });
  writeSecrets(p, { A_TOKEN: 'xyz' });
  assert.deepEqual(readSecrets(p).values, { A_TOKEN: 'xyz', B_VALUE: 'with space # and "quote"' });
  assert.ok(readFileSync(p, 'utf8').startsWith('# Longhall node-local secrets'));
  assert.deepEqual(parseSecrets("export X=1\n# c\nY='two'\n"), { X: '1', Y: 'two' });
  const open = join(dir, 'open.env');
  writeFileSync(open, 'X=1\n', { mode: 0o644 });
  const r = readSecrets(open);
  assert.equal(r.ok, false);
  assert.match(r.error!, /chmod 600/);
});

// ---------- TOML ----------

const CONFIG = `model = "gpt-test"
notify = [
    "/Applications/X.app/bin/client",
    "turn-ended",
]

# my plugins
[plugins."figma@official"]
enabled = true

[desktop]
"ambient-suggestions-enabled" = false

[mcp_servers.node_repl]
args = []
command = "/x/node_repl"
startup_timeout_sec = 120

[mcp_servers.node_repl.env]
NODE_REPL_NODE_PATH = "/x/node"

[mcp_servers.computer-use]
command = "/x/cu"
args = ["mcp"]
enabled = false

[mcp_servers.drive]
command = "python3"
args = ["/srv/drive.py"]

[mcp_servers.drive.env]
DRIVE_ACCOUNT = "private"

[mcp_servers.drive.tools.list_recent]
approval_mode = "approve"

# projects follow
[projects."/Users/me/dev"]
trust_level = "trusted"

[features]
memories = true
literal = 'C:\\path'
multi = """
line one
line two"""
`;

test('TOML: reads what Codex writes', () => {
  const v = parseToml(CONFIG).value;
  assert.equal(v.model, 'gpt-test');
  assert.deepEqual(v.notify, ['/Applications/X.app/bin/client', 'turn-ended']);
  assert.equal(v.plugins['figma@official'].enabled, true);
  assert.equal(v.desktop['ambient-suggestions-enabled'], false);
  assert.equal(v.mcp_servers.node_repl.startup_timeout_sec, 120);
  assert.deepEqual(v.mcp_servers.drive.tools.list_recent, { approval_mode: 'approve' });
  assert.equal(v.features.literal, 'C:\\path');
  assert.equal(v.features.multi, 'line one\nline two');
  assert.deepEqual(parseToml('a = { b = 1, c.d = "x" }\narr = [ [1, 2], ["a"] ] # c\n').value, { a: { b: 1, c: { d: 'x' } }, arr: [[1, 2], ['a']] });
  assert.throws(() => parseToml('a = \n'));
});

test('TOML: editing one server leaves every other byte alone (comments, order, other servers, Codex approvals)', () => {
  // replace drive: its own tables are rewritten, the Codex approval table that the new definition does not set stays
  const r = editMcpServers(CONFIG, [{ name: 'drive', native: { command: 'python3', args: ['/srv/drive.py', '--v2'], env: { DRIVE_ACCOUNT: 'private' } } }]);
  assert.deepEqual(r.errors, []);
  const before = CONFIG.split('\n'), after = r.text.split('\n');
  assert.ok(r.text.includes('args = ["/srv/drive.py", "--v2"]'));
  assert.ok(r.text.includes('[mcp_servers.drive.tools.list_recent]\napproval_mode = "approve"'));
  for (const keep of ['# my plugins', '[plugins."figma@official"]', '"ambient-suggestions-enabled" = false', '[mcp_servers.node_repl.env]', 'enabled = false', '# projects follow', 'multi = """']) assert.ok(r.text.includes(keep), keep);
  assert.equal(after.slice(0, 22).join('\n'), before.slice(0, 22).join('\n'), 'everything before the edited server is identical');
  assert.equal(r.text.slice(r.text.indexOf('# projects follow')), CONFIG.slice(CONFIG.indexOf('# projects follow')), 'everything after it too');
  assert.deepEqual(parseToml(r.text).value.mcp_servers.node_repl, parseToml(CONFIG).value.mcp_servers.node_repl);
  // add a new server: after the last mcp_servers table, before the next comment block
  const add = editMcpServers(CONFIG, [{ name: 'tracker', native: { command: 'npx', args: ['-y', 'tracker'], env: { TRACKER_TOKEN: 'v' }, startup_timeout_sec: 30 } }]);
  const v = parseToml(add.text).value;
  assert.deepEqual(v.mcp_servers.tracker, { command: 'npx', args: ['-y', 'tracker'], env: { TRACKER_TOKEN: 'v' }, startup_timeout_sec: 30 });
  assert.ok(add.text.indexOf('[mcp_servers.tracker]') > add.text.indexOf('[mcp_servers.drive.tools.list_recent]') && add.text.indexOf('[mcp_servers.tracker]') < add.text.indexOf('# projects follow'));
  // remove it again -> the original text, byte for byte
  assert.equal(editMcpServers(add.text, [{ name: 'tracker', native: null }]).text, CONFIG);
  // a quoted name and an empty file
  const q = editMcpServers('', [{ name: 'my.server', native: { url: 'https://x/mcp', http_headers: { Authorization: 'Bearer t' } } }]);
  assert.deepEqual(parseToml(q.text).value.mcp_servers['my.server'], { url: 'https://x/mcp', http_headers: { Authorization: 'Bearer t' } });
  // inline definitions are refused for that server
  const inl = editMcpServers('mcp_servers.x.command = "a"\n', [{ name: 'x', native: { command: 'b' } }]);
  assert.match(inl.errors[0], /defined inline/);
});

// ---------- node: MCP per tool, skills fan-out, Antigravity ----------

function node(name = 'mac') {
  const root = mkdtempSync(join(tmpdir(), 'longhall-canon-'));
  const home = join(root, 'home');
  const ctx: any = { root, name, home, claudeDir: join(home, '.claude'), codexDir: join(home, '.codex'), geminiDir: join(home, '.gemini'), stateDir: join(root, 'state'), rolesDir: null, directories: [] as string[], secretsFile: join(home, '.config', 'longhall', 'secrets.env'), env: { HOME: home }, antigravityApps: [join(root, 'Antigravity.app')], agyBins: [join(root, 'agy')] };
  mkdirSync(join(ctx.claudeDir, 'skills'), { recursive: true });
  mkdirSync(join(ctx.codexDir, 'skills'), { recursive: true });
  mkdirSync(join(ctx.geminiDir, 'antigravity', 'builtin', 'skills', 'agy-customizations'), { recursive: true });
  writeFileSync(join(ctx.geminiDir, 'antigravity', 'builtin', 'skills', 'agy-customizations', 'SKILL.md'), '---\ndescription: built-in\n---\n');
  mkdirSync(join(ctx.geminiDir, 'config'), { recursive: true });
  writeFileSync(join(ctx.geminiDir, 'GEMINI.md'), '');
  // Claude ~/.claude.json: many unrelated keys and one hand-made server with the same name as a canon one
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ numStartups: 7, projects: { '/p': { mcpServers: { local1: { command: 'x' } } } }, mcpServers: { mine: { type: 'stdio', command: 'node', args: ['/m.js'], env: {} }, docs: { type: 'http', url: 'https://other.example.com/mcp' } }, zzz: [1, 2] }, null, 2));
  writeFileSync(join(ctx.codexDir, 'config.toml'), CONFIG);
  writeFileSync(join(ctx.geminiDir, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { whatsapp: { command: 'python3', args: ['/w.py'] } } }, null, 2) + '\n');
  symlinkSync(join(ctx.geminiDir, 'config', 'mcp_config.json'), join(ctx.geminiDir, 'antigravity', 'mcp_config.json'));
  writeSecrets(ctx.secretsFile, { TRACKER_TOKEN: FAKE });
  return ctx;
}

test('node: canon MCP servers written per tool with secrets resolved on the node; conflicts need takeOver', () => {
  const ctx = node();
  const d = computeDesired('mac', [load(tree())]);
  enroll(ctx, 't'); enroll(ctx, 't', 'codex'); enroll(ctx, 't', 'antigravity');
  const p = plan(ctx, d);
  const ch = (item: string) => p.changes.find(c => c.item === item)!
  assert.equal(ch('mcp:claude:tracker').action, 'create');
  assert.equal(ch('mcp:claude:docs').action, 'skip', 'docs is missing its secret');
  assert.match(ch('mcp:claude:docs').notes!.join(' '), /secret:DOCS_TOKEN/);
  assert.equal(ch('mcp:codex:tracker').action, 'create');
  assert.equal(ch('mcp:antigravity:tracker').action, 'create');
  assert.equal(ch('mcp:claude:local').action, 'create');
  assert.ok(ch('mcp:codex:legacy-sse') === undefined);
  // previews never contain secret values
  assert.equal(JSON.stringify(p.changes).includes(FAKE), false);
  assert.ok(ch('mcp:codex:tracker').after!.includes('TRACKER_TOKEN = "${secret:TRACKER_TOKEN}"'));
  // add the missing secret: docs now conflicts with the hand-made Claude server
  writeSecrets(ctx.secretsFile, { DOCS_TOKEN: 'docs-secret-value-123456' });
  const p2 = plan(ctx, d);
  const docs = p2.changes.find(c => c.item === 'mcp:claude:docs')!;
  assert.equal(docs.action, 'skip');
  assert.ok(docs.mcp!.takeOver && docs.conflicts!.length);
  assert.ok(docs.before!.includes('other.example.com') && docs.after!.includes('${secret:DOCS_TOKEN}') && !docs.after!.includes('docs-secret-value'));
  const r = apply(ctx, d, { actor: 't' });
  assert.ok(r.backupDir && existsSync(join(r.backupDir, '.claude.json')) && existsSync(join(r.backupDir, '.codex', 'config.toml')));
  const cj = JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8'));
  assert.equal(cj.numStartups, 7);
  assert.deepEqual(Object.keys(cj), ['numStartups', 'projects', 'mcpServers', 'zzz'], 'key order kept');
  assert.equal(cj.mcpServers.tracker.env.TRACKER_TOKEN, FAKE, 'resolved on the node');
  assert.equal(cj.mcpServers.local.command, join(ctx.home, 'bin/local-mcp'), '~ expanded on the node');
  assert.equal(cj.mcpServers.docs.url, 'https://other.example.com/mcp', 'the conflict is left alone');
  assert.deepEqual(cj.mcpServers.mine.args, ['/m.js']);
  const toml = readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8');
  assert.equal(parseToml(toml).value.mcp_servers.tracker.env.TRACKER_TOKEN, FAKE);
  assert.ok(toml.startsWith(CONFIG.slice(0, CONFIG.indexOf('[mcp_servers.drive.tools'))), 'config.toml untouched before the new server');
  const docsCodex = parseToml(toml).value.mcp_servers.docs;
  assert.deepEqual(docsCodex, { url: 'https://docs.example.com/mcp', startup_timeout_sec: 30, http_headers: { Authorization: 'Bearer docs-secret-value-123456' }, tools: { search: { approval_mode: 'approve' } } });
  const ag = JSON.parse(readFileSync(join(ctx.geminiDir, 'config', 'mcp_config.json'), 'utf8'));
  assert.deepEqual(Object.keys(ag.mcpServers), ['whatsapp', 'tracker', 'local']);
  // skills fan-out and rules per tool
  assert.ok(existsSync(join(ctx.codexDir, 'skills', 'shared', 'SKILL.md')) && !existsSync(join(ctx.codexDir, 'skills', 'chrome-only')));
  assert.ok(existsSync(join(ctx.geminiDir, 'config', 'skills', 'shared', 'SKILL.md')) && !existsSync(join(ctx.geminiDir, 'config', 'skills', 'chrome-only')));
  assert.ok(existsSync(join(ctx.claudeDir, 'skills', 'chrome-only', 'SKILL.md')));
  assert.ok(!existsSync(join(ctx.claudeDir, 'skills', 'chrome-only', 'longhall.json')));
  assert.ok(readFileSync(join(ctx.geminiDir, 'GEMINI.md'), 'utf8').startsWith('<!-- Generated by Longhall'));
  // deploying twice changes nothing
  const again = apply(ctx, d, { actor: 't' });
  assert.equal(again.applied, 0, JSON.stringify(again.changes.filter(c => !['none', 'skip'].includes(c.action)).map(c => c.item)));
  // takeOver of the hand-made Claude docs server
  const t = apply(ctx, d, { actor: 't', only: ['mcp:claude:docs'], takeOver: true });
  assert.equal(t.changes.find(c => c.item === 'mcp:claude:docs')!.action, 'update');
  assert.equal(JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8')).mcpServers.docs.headers.Authorization, 'Bearer docs-secret-value-123456');
  assert.equal(readManifest(ctx).tools.claude.mcp.docs.takenOver, true);
  // drift: the user edits a managed server in Codex; a Codex approval added by the user is not drift
  writeFileSync(join(ctx.codexDir, 'config.toml'), editMcpServers(readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8'), [{ name: 'tracker', native: { ...parseToml(readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8')).value.mcp_servers.tracker, tools: { create: { approval_mode: 'approve' } } } }]).text);
  assert.equal(status(ctx).drift.filter(x => x.kind === 'mcp').length, 0, 'user approvals are not drift');
  writeFileSync(join(ctx.codexDir, 'config.toml'), readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8').replace('args = ["-y", "tracker-mcp"]', 'args = ["-y", "tracker-mcp@2"]'));
  const dr = status(ctx).drift.find(x => x.item === 'mcp:codex:tracker')!;
  assert.equal(dr.state, 'modified');
  assert.equal(plan(ctx, d).changes.find(c => c.item === 'mcp:codex:tracker')!.action, 'skip');
  // removing the server from the canon removes only what Longhall added; the taken-over one stays
  const d2 = computeDesired('mac', [load(tree().map(x => (x.path === 'nodes/mac.json' ? f(x.path, JSON.stringify({ skills: ['shared'], mcp: [] })) : x)))]);
  const r2 = apply(ctx, d2, { actor: 't', overwriteDrift: true });
  const cj2 = JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8'));
  assert.equal(cj2.mcpServers.tracker, undefined);
  assert.ok(cj2.mcpServers.docs, 'taken over -> left in place');
  assert.equal(r2.changes.find(c => c.item === 'mcp:claude:docs')!.action, 'unmanage');
  assert.equal(parseToml(readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8')).value.mcp_servers.tracker.args[1], 'tracker-mcp@2', 'changed on the node -> left, unmanaged');
  assert.equal(JSON.parse(readFileSync(join(ctx.geminiDir, 'config', 'mcp_config.json'), 'utf8')).mcpServers.tracker, undefined);
});

test('node: a tool target is written only when enrolled; not enrolled = notes in the preview', () => {
  const ctx = node();
  writeSecrets(ctx.secretsFile, { DOCS_TOKEN: 'x-123456789' });
  const d = computeDesired('mac', [load(tree())]);
  enroll(ctx, 't');
  const p = plan(ctx, d);
  assert.ok(p.changes.find(c => c.item === 'antigravityMd')!.notes!.some(n => /not enrolled for Antigravity/.test(n)));
  apply(ctx, d, { actor: 't' });
  assert.equal(readFileSync(join(ctx.geminiDir, 'GEMINI.md'), 'utf8'), '');
  assert.equal(parseToml(readFileSync(join(ctx.codexDir, 'config.toml'), 'utf8')).value.mcp_servers.tracker, undefined);
  assert.ok(JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8')).mcpServers.tracker);
});

test('adoption: extract a server from a tool, secrets into the store, names only in the result', () => {
  const ctx = node();
  const cj = JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8'));
  cj.mcpServers.gh = { type: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: 'ghp_abcdefghijklmnopqrstuvwxyz0123', DATA: join(ctx.home, 'data') } };
  writeFileSync(join(ctx.home, '.claude.json'), JSON.stringify(cj, null, 2));
  const dry = mcpExtract(ctx, { tool: 'claude', name: 'gh' }, false);
  assert.deepEqual(dry.canon, { type: 'stdio', command: 'npx', args: ['-y', 'gh-mcp'], env: { GITHUB_TOKEN: '${secret:GH_GITHUB_TOKEN}', DATA: '~/data' } });
  assert.deepEqual(dry.secrets, [{ name: 'GH_GITHUB_TOKEN', from: 'env.GITHUB_TOKEN', status: 'new' }]);
  assert.equal(JSON.stringify(dry).includes('ghp_'), false);
  assert.equal(readSecrets(ctx.secretsFile).values.GH_GITHUB_TOKEN, undefined, 'a dry run writes nothing');
  const real = mcpExtract(ctx, { tool: 'claude', name: 'gh' }, true);
  assert.equal(real.written, true);
  assert.equal(readSecrets(ctx.secretsFile).values.GH_GITHUB_TOKEN, 'ghp_abcdefghijklmnopqrstuvwxyz0123');
  // the same value again reuses the name; a Codex-only server brings its overrides
  assert.equal(mcpExtract(ctx, { tool: 'claude', name: 'gh' }, false).secrets[0].status, 'existing');
  const drive = mcpExtract(ctx, { tool: 'codex', name: 'drive' }, false);
  assert.deepEqual(drive.canon, { type: 'stdio', command: 'python3', args: ['/srv/drive.py'], env: { DRIVE_ACCOUNT: 'private' } });
  assert.deepEqual(drive.overrides, { tools: { list_recent: { approval_mode: 'approve' } } });
  // hint: an unchanged server returns the canon as it is
  assert.equal(mcpExtract(ctx, { tool: 'claude', name: 'gh', hint: { server: dry.canon } }, false).unchanged, true);
});

test('inventory: every tool through its adapter, MCP redacted with sameAs, Antigravity paths and built-ins', () => {
  const ctx = node();
  const cj = JSON.parse(readFileSync(join(ctx.home, '.claude.json'), 'utf8'));
  cj.mcpServers.whatsapp = { type: 'stdio', command: 'python3', args: ['/w.py'] };
  cj.mcpServers.drive = { type: 'stdio', command: 'python3', args: ['/srv/drive.py'], env: { DRIVE_ACCOUNT: 'other' } };
  writeFileSync(join(ctx.home, '.claude.json'), JSON.stringify(cj, null, 2));
  mkdirSync(join(ctx.geminiDir, 'config', 'skills', 'hand-made'), { recursive: true });
  writeFileSync(join(ctx.geminiDir, 'config', 'skills', 'hand-made', 'SKILL.md'), '---\ndescription: mine\n---\n');
  const inv: any = buildInventory(ctx, { manifest: readManifest(ctx) });
  const t = inv.tools;
  assert.deepEqual(Object.keys(t), ['claude', 'codex', 'antigravity']);
  assert.equal(t.antigravity.rules.path, join(ctx.geminiDir, 'GEMINI.md'));
  assert.equal(t.antigravity.skillsDir, join(ctx.geminiDir, 'config', 'skills'));
  assert.equal(t.antigravity.mcp.path, join(ctx.geminiDir, 'config', 'mcp_config.json'));
  assert.ok(t.antigravity.extra.legacyMcp.symlink, 'the legacy IDE path is a symlink to the config file');
  assert.deepEqual(t.antigravity.extra.builtinSkills.names, ['agy-customizations']);
  assert.equal(t.antigravity.skills.find((s: any) => s.name === 'hand-made').adoptable, true);
  assert.equal(t.antigravity.detected.installed, true);
  const wa = t.claude.mcp.servers.find((s: any) => s.name === 'whatsapp');
  assert.deepEqual(wa.sameAs, { antigravity: true });
  const drv = t.claude.mcp.servers.find((s: any) => s.name === 'drive');
  assert.deepEqual(drv.sameAs, { codex: false });
  assert.deepEqual(t.codex.mcp.servers.map((s: any) => s.name), ['node_repl', 'computer-use', 'drive']);
  assert.deepEqual(t.codex.mcp.servers.find((s: any) => s.name === 'drive').overrides, ['tools']);
  assert.deepEqual(t.claude.projectMcp.map((x: any) => x.servers.map((s: any) => s.name)), [], 'projects unknown in this fixture');
  assert.equal(inv.secrets.ok, true);
  assert.deepEqual(inv.secrets.names, ['TRACKER_TOKEN']);
  assert.equal(JSON.stringify(inv).includes(FAKE), false, 'no secret value in the inventory');
  assert.equal(adapter('antigravity').meta.rulesFile, '~/.gemini/GEMINI.md');
});

test('antigravity detection: the agy CLI alone (Linux server, no app bundle, no ~/.gemini yet) counts as installed', () => {
  const root = mkdtempSync(join(tmpdir(), 'lh-agy-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const ctx: any = { root, home, geminiDir: join(home, '.gemini'), antigravityApps: [join(root, 'Antigravity.app')], agyBins: [join(root, 'agy')] };
  const ag = adapter('antigravity');
  assert.equal(ag.detect(ctx).installed, false);
  writeFileSync(join(root, 'agy'), '#!/bin/sh\n');
  const d = ag.detect(ctx);
  assert.equal(d.installed, true);
  assert.match(d.detail || "", /Antigravity CLI/);
});

test('item ids and per-item tool selection', () => {
  assert.deepEqual(itemTool('mcp:codex:drive'), { tool: 'codex', kind: 'mcp', name: 'drive' });
  assert.deepEqual(itemTool('antigravity-skill:x'), { tool: 'antigravity', kind: 'skill', name: 'x' });
  assert.deepEqual(itemTool('skill:x'), { tool: 'claude', kind: 'skill', name: 'x' });
  assert.deepEqual(itemTool('antigravityMd'), { tool: 'antigravity', kind: 'rules' });
  assert.equal(appliesTo({ tools: { except: ['codex'] } }, 'codex'), false);
  assert.equal(appliesTo({ tools: { only: ['claude'] } }, 'antigravity'), false);
  assert.equal(appliesTo(undefined, 'antigravity'), true);
});
