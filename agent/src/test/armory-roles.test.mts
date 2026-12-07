// 0.16.29: roles from a personal armory - extends, composition at launch, settings limits, delivery in the desired state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listRoles, resolveRole, roleArgs, rolePermissions, roleSettingsErrors, roleFileErrors, roleLabel } from '../roles.mjs';
import { buildClaudeArgs, sessionSettings } from '../recipe.mjs';
import { parseArmory, computeDesired, TreeFile } from '../armory/model.mjs';

const here = dirname(fileURLToPath(import.meta.url));        // agent/build/test
const repoRoles = join(here, '..', '..', '..', 'roles');      // <repo>/roles

function put(p: string, text: string) { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); }

/** A node: built-in roles (jarl, builder-like "maker" with a hook) and delivered armory roles. */
function node() {
  const root = mkdtempSync(join(tmpdir(), 'longhall-armory-roles-'));
  const builtin = join(root, 'share', 'roles'), armory = join(root, 'state', 'armory', 'roles');
  const local = { overlays: join(root, 'config', 'roles'), prompts: join(root, 'state', 'role-prompts'), plugins: join(root, 'state', 'role-plugins') };
  put(join(builtin, 'jarl', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'jarl', description: 'Chief of Staff' }));
  put(join(builtin, 'jarl', 'ROLE.md'), 'Public Jarl text');
  put(join(builtin, 'jarl', 'agents', 'jarl.md'), '---\nname: jarl\ndescription: Chief of Staff\nmodel: opus\neffort: high\n---\nJarl agent prompt');
  put(join(builtin, 'jarl', 'longhall.json'), JSON.stringify({ worktree: false, model: 'opus', effort: 'high' }));
  put(join(builtin, 'jarl', 'skills', 'release-review', 'SKILL.md'), '---\nname: release-review\n---\nbuilt-in review');
  put(join(builtin, 'maker', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'maker' }));
  put(join(builtin, 'maker', 'ROLE.md'), 'Maker text');
  put(join(builtin, 'maker', 'longhall.json'), JSON.stringify({ worktree: true, reportMarker: '## Report' }));
  put(join(builtin, 'maker', 'hooks', 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs"' }] }] } }));
  put(join(builtin, 'maker', 'hooks', 'guard.mjs'), 'process.exit(0)');
  // armory: jarl extends the built-in jarl (former jarl.local.md), assistant, support extends assistant
  put(join(armory, 'jarl', 'ROLE.md'), 'Private Jarl rules');
  put(join(armory, 'jarl', 'longhall.json'), JSON.stringify({ extends: 'jarl' }));
  put(join(armory, 'jarl', 'skills', 'wydania', 'SKILL.md'), '---\nname: wydania\n---\nprivate release review');
  put(join(armory, 'assistant', 'ROLE.md'), 'Assistant text');
  put(join(armory, 'assistant', 'longhall.json'), JSON.stringify({ description: 'Personal assistant', model: 'opus', effort: 'high', permissionMode: 'auto', permissions: { deny: ['mcp__gmail-work__send_email'] } }));
  put(join(armory, 'assistant', 'skills', 'offer-follow-up', 'SKILL.md'), 'follow-up v1');
  put(join(armory, 'assistant', 'skills', 'offer-follow-up', 'template.md'), 'assistant template');
  put(join(armory, 'assistant', 'skills', 'lead-review', 'SKILL.md'), 'review v1');
  put(join(armory, 'support', 'ROLE.md'), 'Support text');
  put(join(armory, 'support', 'longhall.json'), JSON.stringify({ extends: 'assistant', description: 'Support (Helpdesk)', effort: 'xhigh', permissions: { allow: ['Bash(python3 tools/hd_api.py get:*)'], deny: ['Bash(python3 tools/reply_ticket.py send:*)'] } }));
  put(join(armory, 'support', 'skills', 'helpdesk', 'SKILL.md'), 'helpdesk');
  put(join(armory, 'support', 'skills', 'offer-follow-up', 'SKILL.md'), 'follow-up support version');
  return { root, src: { builtin, armory }, local, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('armory roles: list, extends chain, settings inheritance, skills, permissions', () => {
  const n = node();
  try {
    const roles = listRoles(n.src);
    assert.deepEqual(roles.map(r => r.name), ['assistant', 'jarl', 'maker', 'support']);
    const jarl = roles.find(r => r.name === 'jarl')!;
    assert.equal(jarl.source, 'armory');
    assert.equal(jarl.extends, 'jarl');
    assert.deepEqual(jarl.chain, ['builtin:jarl', 'armory:jarl']);
    assert.equal(jarl.model, 'opus');
    assert.equal(jarl.effort, 'high');
    assert.equal(jarl.description, 'Chief of Staff');
    assert.equal(jarl.hasAgent, true);
    assert.deepEqual(jarl.skills, ['release-review', 'wydania']);
    const sup = roles.find(r => r.name === 'support')!;
    assert.deepEqual(sup.chain, ['armory:assistant', 'armory:support']);
    assert.equal(sup.description, 'Support (Helpdesk)');
    assert.equal(sup.model, 'opus', 'inherited');
    assert.equal(sup.effort, 'xhigh', 'own setting wins');
    assert.equal(sup.defaultPermissionMode, 'auto', 'inherited');
    assert.equal(sup.hasAgent, false);
    assert.equal(sup.hasRolePrompt, true);
    assert.deepEqual(sup.skills, ['helpdesk', 'lead-review', 'offer-follow-up']);
    assert.deepEqual(sup.permissions, { allow: ['Bash(python3 tools/hd_api.py get:*)'], deny: ['mcp__gmail-work__send_email', 'Bash(python3 tools/reply_ticket.py send:*)'] });
    assert.deepEqual(rolePermissions(n.src, 'support'), sup.permissions);
    assert.equal(rolePermissions(n.src, 'maker'), null);
    // the built-in role alone is unchanged (no armory layer)
    const maker = roles.find(r => r.name === 'maker')!;
    assert.equal(maker.source, 'builtin');
    assert.equal(maker.chain, undefined);
    // a plain string source = built-in roles only (older call sites)
    assert.deepEqual(listRoles(n.src.builtin).map(r => r.name), ['jarl', 'maker']);
  } finally { n.done(); }
});

test('armory roles: composed plugin - texts in chain order, overlay last, skill override, immutable snapshot', () => {
  const n = node();
  try {
    put(join(n.local.overlays, 'jarl.local.md'), 'Machine-local overlay');
    const args = roleArgs('jarl', n.src, 'append', true, n.local);
    assert.equal(args[0], '--plugin-dir');
    const dir = args[1];
    assert.ok(dir.startsWith(n.local.plugins + '/jarl-'), dir);
    assert.deepEqual(args.slice(2), ['--append-system-prompt-file', join(dir, 'ROLE.md')]);
    const text = readFileSync(join(dir, 'ROLE.md'), 'utf8');
    assert.match(text, /^Public Jarl text\n\nPrivate Jarl rules\n\n# Local role preferences \(jarl\)\n\nMachine-local overlay\n$/);
    assert.equal(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'jarl');
    assert.ok(existsSync(join(dir, 'skills', 'release-review', 'SKILL.md')));
    assert.ok(existsSync(join(dir, 'skills', 'wydania', 'SKILL.md')));
    assert.match(readFileSync(join(dir, 'agents', 'jarl.md'), 'utf8'), /^---\nname: jarl\n/);
    assert.equal(statSync(join(dir, 'ROLE.md')).mode & 0o077, 0, 'private to the owner');
    // the source files stay untouched; the same content gives the same directory
    assert.equal(readFileSync(join(n.src.builtin, 'jarl', 'ROLE.md'), 'utf8'), 'Public Jarl text');
    assert.equal(roleArgs('jarl', n.src, 'append', true, n.local)[1], dir);
    // agent mode: the base agent under the role's name + only the texts after it
    const ag = roleArgs('jarl', n.src, 'agent', true, n.local);
    assert.deepEqual(ag.slice(0, 4), ['--plugin-dir', dir, '--agent', 'jarl:jarl']);
    const app = readFileSync(ag[5], 'utf8');
    assert.ok(!app.includes('Public Jarl text'));
    assert.match(app, /Private Jarl rules[\s\S]*Machine-local overlay/);
    // a change in the armory gives a new snapshot, the old one stays for running sessions
    put(join(n.src.armory, 'jarl', 'ROLE.md'), 'Private Jarl rules v2');
    const dir2 = roleArgs('jarl', n.src, 'append', true, n.local)[1];
    assert.notEqual(dir2, dir);
    assert.ok(existsSync(dir));
    // support: assistant's skills + own, own offer-follow-up replaces the base one as a whole (its template is gone)
    const s = roleArgs('support', n.src, 'append', true, n.local);
    const sd = s[1];
    assert.match(readFileSync(join(sd, 'ROLE.md'), 'utf8'), /^Assistant text\n\nSupport text\n$/);
    assert.equal(readFileSync(join(sd, 'skills', 'offer-follow-up', 'SKILL.md'), 'utf8'), 'follow-up support version');
    assert.ok(!existsSync(join(sd, 'skills', 'offer-follow-up', 'template.md')));
    assert.ok(existsSync(join(sd, 'skills', 'lead-review', 'SKILL.md')));
    assert.ok(existsSync(join(sd, 'skills', 'helpdesk', 'SKILL.md')));
    assert.ok(!existsSync(join(sd, 'agents')));
    // no agent to run: agent mode falls back to append
    assert.deepEqual(roleArgs('support', n.src, 'agent', true, n.local).slice(2), ['--append-system-prompt-file', join(sd, 'ROLE.md')]);
    // no leftovers of the temp directories
    assert.ok(readdirSync(n.local.plugins).every(x => !x.includes('.tmp-')));
  } finally { n.done(); }
});

test('armory roles: extending a built-in role keeps its hooks (enforcement is inherited)', () => {
  const n = node();
  try {
    put(join(n.src.armory, 'mymaker', 'ROLE.md'), 'My maker');
    put(join(n.src.armory, 'mymaker', 'longhall.json'), JSON.stringify({ extends: 'maker', model: 'sonnet' }));
    const r = resolveRole(n.src, 'mymaker');
    assert.equal(r.hasHooks, true);
    assert.equal(r.worktree, true, 'inherited from the built-in longhall.json');
    assert.equal(r.model, 'sonnet');
    const dir = roleArgs('mymaker', n.src, 'append', true, n.local)[1];
    assert.ok(existsSync(join(dir, 'hooks', 'hooks.json')));
    assert.ok(existsSync(join(dir, 'hooks', 'guard.mjs')));
    assert.match(readFileSync(join(dir, 'ROLE.md'), 'utf8'), /^Maker text\n\nMy maker\n$/);
  } finally { n.done(); }
});

test('armory roles: errors - cycle, missing base, forbidden modes and allow rules, files', () => {
  const n = node();
  try {
    put(join(n.src.armory, 'a', 'longhall.json'), JSON.stringify({ extends: 'b' }));
    put(join(n.src.armory, 'b', 'longhall.json'), JSON.stringify({ extends: 'a' }));
    assert.throws(() => resolveRole(n.src, 'a'), /extends cycle/);
    put(join(n.src.armory, 'orphan', 'ROLE.md'), 'x');
    put(join(n.src.armory, 'orphan', 'longhall.json'), JSON.stringify({ extends: 'nope' }));
    assert.throws(() => resolveRole(n.src, 'orphan'), /base role nope not found/);
    put(join(n.src.armory, 'loose', 'ROLE.md'), 'x');
    put(join(n.src.armory, 'loose', 'longhall.json'), JSON.stringify({ permissionMode: 'dontAsk' }));
    assert.throws(() => resolveRole(n.src, 'loose'), /permissionMode/);
    assert.throws(() => roleArgs('loose', n.src, 'append', true, n.local), /permissionMode/);
    const listed = listRoles(n.src);
    for (const x of ['a', 'b', 'orphan', 'loose']) assert.ok(listed.find(r => r.name === x)?.error, `${x} listed with an error`);
    assert.ok(!listed.find(r => r.name === 'support')?.error);
    // chain length
    for (let i = 0; i < 6; i++) put(join(n.src.armory, `c${i}`, 'longhall.json'), JSON.stringify(i ? { extends: `c${i - 1}` } : {}));
    assert.throws(() => resolveRole(n.src, 'c5'), /longer than/);
    assert.equal(resolveRole(n.src, 'c4').chain!.length, 5);
    assert.throws(() => resolveRole(n.src, '../x'), /invalid role/);
  } finally { n.done(); }
});

test('role settings: never above the dispatcher (modes, allow rules), known keys, files', () => {
  assert.deepEqual(roleSettingsErrors({ extends: 'assistant', model: 'opus', effort: 'high', permissionMode: 'auto', worktree: false, permissions: { allow: ['Bash(gh pr view:*)', 'mcp__notes-mcp__search'], deny: ['Bash(git push:*)'] } }), []);
  for (const m of ['dontAsk', 'bypassPermissions', 'yolo']) assert.match(roleSettingsErrors({ permissionMode: m }).join(), /permissionMode/);
  for (const a of ['Bash', 'Bash(*)', 'Bash(:*)', '*', 'Bash( * )']) assert.match(roleSettingsErrors({ permissions: { allow: [a] } }).join(), /every command|not a permission rule/, a);
  assert.deepEqual(roleSettingsErrors({ permissions: { deny: ['Bash'] } }), [], 'a broad deny is fine');
  assert.match(roleSettingsErrors({ skipPermissions: true }).join(), /unknown key skipPermissions/);
  assert.match(roleSettingsErrors({ permissions: { allow: ['rm -rf /'] } }).join(), /not a permission rule/);
  assert.match(roleSettingsErrors({ extends: '../jarl' }).join(), /extends/);
  assert.match(roleSettingsErrors([]).join(), /object/);
  assert.equal(roleFileErrors('ROLE.md'), null);
  assert.equal(roleFileErrors('skills/helpdesk/SKILL.md'), null);
  assert.equal(roleFileErrors('skills/helpdesk/scripts/x.py'), null);
  assert.match(roleFileErrors('hooks/hooks.json')!, /hooks and agents/);
  assert.match(roleFileErrors('agents/x.md')!, /hooks and agents/);
  assert.match(roleFileErrors('.claude-plugin/plugin.json')!, /ROLE.md/);
});

test('recipe: role args from built-in and armory roles; role permissions join the session settings', () => {
  const n = node();
  try {
    const base = { sessionId: '00000000-0000-4000-8000-000000000001', cwd: '/tmp', name: 'x', role: 'support' };
    // buildClaudeArgs goes through roleArgs with the default local dirs - point them into the temp node
    process.env.LONGHALL_STATE_DIR = join(n.root, 'state');
    process.env.LONGHALL_CONFIG_DIR = join(n.root, 'config');
    const a = buildClaudeArgs(base as any, { claudePath: 'claude', settingsPath: '/s.json', rolesDir: n.src.builtin, armoryRolesDir: n.src.armory, resume: false });
    const i = a.indexOf('--plugin-dir');
    assert.ok(a[i + 1].startsWith(join(n.root, 'state', 'role-plugins', 'support-')));
    // without the armory dir only built-in roles are looked at (sessions.create rejects an unknown role before this)
    const old = buildClaudeArgs(base as any, { claudePath: 'claude', settingsPath: '/s.json', rolesDir: n.src.builtin, resume: false });
    assert.equal(old[old.indexOf('--plugin-dir') + 1], join(n.src.builtin, 'support'));
    const m = buildClaudeArgs({ ...base, role: 'maker' } as any, { claudePath: 'claude', settingsPath: '/s.json', rolesDir: n.src.builtin, armoryRolesDir: n.src.armory, resume: false });
    assert.deepEqual(m.slice(m.indexOf('--plugin-dir'), m.indexOf('--plugin-dir') + 4), ['--plugin-dir', join(n.src.builtin, 'maker'), '--append-system-prompt-file', join(n.src.builtin, 'maker', 'ROLE.md')]);
    const rp = rolePermissions(n.src, 'support')!;
    const s = sessionSettings({ hooks: { Stop: [] }, permissions: { deny: ['Bash(rm:*)'] } }, { permissions: rp });
    assert.deepEqual(s.permissions.deny, ['Bash(rm:*)', 'mcp__gmail-work__send_email', 'Bash(python3 tools/reply_ticket.py send:*)']);
    assert.deepEqual(s.permissions.allow, ['Bash(python3 tools/hd_api.py get:*)']);
    assert.deepEqual(s.hooks, { Stop: [] });
  } finally { delete process.env.LONGHALL_STATE_DIR; delete process.env.LONGHALL_CONFIG_DIR; n.done(); }
});

test('persona: built-in persona and title, inherited and overridden along extends, no persona = no label', () => {
  const n = node();
  try {
    put(join(n.src.builtin, 'jarl', 'longhall.json'), JSON.stringify({ persona: 'Jarl', title: 'Chief of Staff', worktree: false, model: 'opus', effort: 'high' }));
    put(join(n.src.builtin, 'maker', 'longhall.json'), JSON.stringify({ persona: 'Sindri', worktree: true, reportMarker: '## Report' }));
    // support extends assistant (no persona) and sets its own; reviewer extends maker and renames only the function
    put(join(n.src.armory, 'support', 'longhall.json'), JSON.stringify({ extends: 'assistant', persona: 'Bragi', title: 'Support' }));
    put(join(n.src.armory, 'reviewer', 'longhall.json'), JSON.stringify({ extends: 'maker', title: 'Reviewer' }));
    const roles = Object.fromEntries(listRoles(n.src).map(r => [r.name, r]));
    assert.equal(roles.jarl.source, 'armory');
    assert.deepEqual([roles.jarl.persona, roles.jarl.title, roles.jarl.label], ['Jarl', 'Chief of Staff', 'Jarl · Chief of Staff'], 'inherited from the shipped role');
    assert.equal(roles.maker.label, 'Sindri · maker', 'without a title the function is the role id');
    assert.equal(roles.reviewer.label, 'Sindri · Reviewer', 'persona inherited, own title');
    assert.equal(roles.support.label, 'Bragi · Support');
    assert.deepEqual([roles.assistant.persona, roles.assistant.title, roles.assistant.label], [null, null, null], 'a role without a persona shows as before');
    assert.equal(roleLabel({ name: 'x', persona: null, title: 'X' }), null);
  } finally { n.done(); }
});

test('role settings: persona without diacritics, title one short line', () => {
  assert.deepEqual(roleSettingsErrors({ persona: 'Sindri', title: 'Builder' }), []);
  assert.deepEqual(roleSettingsErrors({ persona: "Nott", title: 'Night shift' }), []);
  for (const p of ['Nótt', 'Þor', '', ' Jarl', 'Jarl ', 'a'.repeat(41), 'Jarl\nX', 42]) assert.match(roleSettingsErrors({ persona: p }).join(), /persona/, String(p));
  for (const t of ['', ' ', 'x'.repeat(61), 'a\nb', 7]) assert.match(roleSettingsErrors({ title: t }).join(), /title/, String(t));
});

test('the repo roles still resolve as built-in roles', () => {
  const r = resolveRole({ builtin: repoRoles, armory: join(tmpdir(), 'longhall-no-such-dir') }, 'builder');
  assert.equal(r.source, 'builtin');
  assert.equal(r.hasHooks, true);
  assert.equal(r.label, 'Sindri · Builder');
  assert.equal(resolveRole({ builtin: repoRoles, armory: null }, 'jarl').label, 'Jarl · Chief of Staff');
});

// ---------- desired state ----------

const f = (path: string, content: string): TreeFile => ({ path, encoding: 'utf8', content, size: Buffer.byteLength(content) });
const ref = (name: string) => ({ name, node: null, path: `/${name}`, autoCommit: false });

test('desired state: personal armory roles become Longhall-owned dirs; invalid roles are errors; node selection', () => {
  const files = [
    f('armory.json', JSON.stringify({ layout: 1, name: 'me', kind: 'personal', nodes: ['mac', 'hub'] })),
    f('roles/assistant/ROLE.md', 'Assistant'),
    f('roles/assistant/longhall.json', JSON.stringify({ permissionMode: 'auto' })),
    f('roles/assistant/skills/offer-follow-up/SKILL.md', 'x'),
    f('roles/support/ROLE.md', 'Support'),
    f('roles/support/longhall.json', JSON.stringify({ extends: 'assistant' })),
    f('roles/bad/ROLE.md', 'x'),
    f('roles/bad/longhall.json', JSON.stringify({ permissionMode: 'dontAsk' })),
    f('roles/hooky/ROLE.md', 'x'),
    f('roles/hooky/hooks/hooks.json', '{}'),
    f('nodes/hub.json', JSON.stringify({ roles: ['support', 'nope'] })),
  ];
  const d = computeDesired('mac', [parseArmory(ref('me'), { root: '/me', files })]);
  const roleDirs = d.dirs.filter(x => x.rel.startsWith('roles/'));
  assert.deepEqual(roleDirs.map(x => x.rel), ['roles/assistant', 'roles/support']);
  assert.deepEqual(roleDirs[0].files.map(x => x.path).sort(), ['ROLE.md', 'longhall.json', 'skills/offer-follow-up/SKILL.md']);
  assert.equal(roleDirs[0].armory, 'me');
  assert.ok(d.errors.some(e => /roles\/bad: longhall.json: permissionMode/.test(e)), d.errors.join('\n'));
  assert.ok(d.errors.some(e => /roles\/hooky: hooks\/hooks.json/.test(e)), d.errors.join('\n'));
  const h = computeDesired('hub', [parseArmory(ref('me'), { root: '/me', files })]);
  assert.deepEqual(h.dirs.filter(x => x.rel.startsWith('roles/')).map(x => x.rel), ['roles/support']);
  assert.ok(h.notes.some(n => /lists role "nope"/.test(n)));
  // a team armory's roles stay in the team plugin, never in the node's role directory
  const team = parseArmory(ref('acme'), { root: '/acme', files: [f('armory.json', JSON.stringify({ layout: 1, name: 'acme', kind: 'team' })), f('roles/rev/agents/rev.md', '---\nname: rev\n---\nx'), f('nodes/mac.json', JSON.stringify({ directories: ['~/dev/acme/**'] }))] });
  const t = computeDesired('mac', [team]);
  assert.ok(!t.dirs.some(x => x.rel.startsWith('roles/')));
  // two personal armories with the same role: the later one wins
  const other = parseArmory(ref('two'), { root: '/two', files: [f('armory.json', JSON.stringify({ layout: 1, name: 'two', kind: 'personal', nodes: ['mac'] })), f('roles/assistant/ROLE.md', 'Other')] });
  const two = computeDesired('mac', [parseArmory(ref('me'), { root: '/me', files }), other]);
  assert.equal(two.dirs.filter(x => x.rel === 'roles/assistant').length, 1);
  assert.equal(two.dirs.find(x => x.rel === 'roles/assistant')!.armory, 'two');
});

// 0.18.17: a role's autoCompactWindow reaches the session settings; validated; inherited
test('roles: autoCompactWindow - validated, inherited along extends, written into the session settings', async () => {
  const { roleAutoCompactWindow } = await import('../roles.mjs');
  assert.deepEqual(roleSettingsErrors({ autoCompactWindow: 250000 }), []);
  assert.match(roleSettingsErrors({ autoCompactWindow: 50000 }).join(), /autoCompactWindow: whole tokens from 100000/);
  assert.match(roleSettingsErrors({ autoCompactWindow: '250k' }).join(), /autoCompactWindow/);
  const n = node();
  try {
    put(join(n.src.builtin, 'jarl', 'longhall.json'), JSON.stringify({ worktree: false, model: 'opus', effort: 'high', autoCompactWindow: 250000 }));
    assert.equal(resolveRole(n.src, 'jarl').autoCompactWindow, 250000, 'the armory jarl extends the built-in one');
    assert.equal(roleAutoCompactWindow(n.src, 'jarl'), 250000);
    assert.equal(roleAutoCompactWindow(n.src, 'assistant'), null);
    assert.equal(roleAutoCompactWindow(n.src, 'nope'), null);
    put(join(n.src.armory, 'jarl', 'longhall.json'), JSON.stringify({ extends: 'jarl', autoCompactWindow: 300000 }));
    assert.equal(roleAutoCompactWindow(n.src, 'jarl'), 300000, 'the later layer wins');
  } finally { n.done(); }
  const hooks = { hooks: { Stop: [] } };
  assert.equal(sessionSettings(hooks, {}), null);
  assert.deepEqual(sessionSettings(hooks, { autoCompactWindow: 250000 }), { hooks: { Stop: [] }, autoCompactWindow: 250000 });
  // the shipped Jarl compacts at 250k
  assert.equal(JSON.parse(readFileSync(join(repoRoles, 'jarl', 'longhall.json'), 'utf8')).autoCompactWindow, 250000);
});
