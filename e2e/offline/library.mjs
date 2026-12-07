// Offline panel test of Armory > Library (0.19.0 read-only view, 0.23.0 library layout): no hub, no agent - the built
// panel (web/dist) with a made-up library answered by this script. Runs headless in Chromium and WebKit with their own
// profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/library.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js LONGHALL_OFFLINE_BROWSERS=chromium node offline/library.mjs
//   LONGHALL_OFFLINE_SHOTS=/dir saves screenshots (Chromium: desktop dark and light, 390 px; skill and role selected)
//
// Covers: the Private section first and set apart, shared sections, project folders; navigation between sections and
// Skills / Roles; search; the skill detail (WHERE IT GOES with read-only checkboxes and "via All projects", the second
// copy note, TOOLS, IN ROLES, copies, SKILL.md on demand); the role detail (PROMPT, SKILLS IN THIS ROLE, the per-session
// note); controls not wired yet are disabled and the deploy bar is hidden; "Source: node mappings" -> "Use bindings.json"
// preview with zero differences -> confirm (exact POST bodies) -> "Source: bindings.json" with its notes; a preview with
// differences shows the hub's refusal and keeps confirm disabled; a confirm refused by the hub shows its message; an old
// agent hides the button; Visibility: an offline machine, save snapshot (exact body), compare and its differences; no
// horizontal scroll at 390 px.
// W2 (editing, a faked hub that records every request body): grid cells post exactly the expected `set` ops with the
// bindings hash, a project row added in each mode, the mode switched, a row removed, a tool switch, a stale hash
// ("Changed elsewhere, reloaded") and a refusal next to the grid; IN ROLES remove / Add to role, the role's Add skill,
// remove and the design's chips; Edit SKILL.md (files, save body, stale hash keeps the edits, the discard guard, focus
// back); the pending dot, chip, bar count, drawer and Deploy to all linked places with a failing machine and with a stale
// pending hash; Prepare branch (preview, confirm, instruction, Copy) and Accept into library; Import from a project
// folder, a machine (replace) and git (licence warning, refusal); Connect to library; a conflict place shows its
// reason; node mappings lock editing with the pointer; the old Skills screen points to Library with bindings.json;
// 390 px with the drawer and the import open. LONGHALL_OFFLINE_SHOTS also saves the w2-* screenshots.
// C1 (0.23.3, artificial delays on the library and pending routes): the first-load skeleton; the screen is usable before
// the pending list arrives ("Checking for changes to deploy"); a grid tick flips at once, only that control waits, and it
// rolls back when the hub refuses; no second library read after a write; Refresh sends fresh=1 to the library and the
// pending list; the age line from cachedAt; role rows under All projects and under their project (a project with roles
// only gets a row), ticking one posts the exact role-skills body; a role's Project posts the exact role-project body and
// moves the role under that project; IN ROLES is gone; copies: Show differences (diff view, truncated note), Take this
// version into the library (preview, confirm), Replace with the library version (dry run, refusal of a tracked copy,
// confirm, the pending bar); the old Skills screen reuses the source of the library view; 390 px; c1-* screenshots.
// C2 (0.23.4): View files and the editors in the large modal (at least 1000 px wide at 1440 px, full screen at 390 px,
// Escape, the focus trap and the focus back); the differences side by side and unified with nothing clipped; every copy
// row with its state label and its buttons inside the column; Remove from this project (dry-run dialogs for an untracked
// and a tracked copy, the commit option, exact bodies, the MANAGED refusal); the Built-in group (role detail, View
// prompt, Customize with its exact body and the layer in Private, Customize this skill, a local addition viewed and
// saved); role prompt editing, Replace the base prompt and the role settings with exact bodies. LONGHALL_OFFLINE_SHOTS_C2
// (or LONGHALL_OFFLINE_SHOTS) saves the c2-* screenshots.
// C3 (0.23.5): SKILLS IN THIS ROLE is one table: a column per machine, a state per cell (on the machine, with the role,
// not available), the legend, the remove button on the first line of every row, 390 px without a sideways page scroll.
// LONGHALL_OFFLINE_SHOTS_C3 (or LONGHALL_OFFLINE_SHOTS) saves c3-role-skills-desktop.png and c3-role-skills-390.png.
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const DIST = process.env.LONGHALL_OFFLINE_DIST || join(here, '..', '..', 'web', 'dist');
if (!existsSync(join(DIST, 'index.html'))) { console.error('build the panel first: cd web && npm run build'); process.exit(2); }
const pw = await import(process.env.LONGHALL_PW || 'playwright');
const { chromium, webkit } = pw.default || pw;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const server = createServer((req, res) => {
  const p = decodeURIComponent((req.url || '/').split('?')[0]);
  let f = join(DIST, p);
  if (!f.startsWith(DIST) || !existsSync(f) || statSync(f).isDirectory()) f = join(DIST, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const ALL = ['claude', 'codex', 'antigravity'];
const PROJECT = 'example.com/acme/app';
const bind = (id, section, kind, name, machines, tools = ALL, target = { type: 'all' }) => ({ id, item: { section, kind, name }, target, machines, tools });
const PROJECT_NOTE = `bindings.json: b_0a0b0c0d (skill personal/release-notes -> project ${PROJECT}): project targets are not delivered by this version`;
const ok = (places = 12) => ({ ok: true, places, count: 0, differences: [] });
const LIB = () => ({
  sections: [
    { id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/dev/armory', errors: [], roles: [
      { name: 'ops', title: 'Operations', description: 'Runs the release stack.', model: 'opus', effort: 'high', permissionMode: 'auto', extends: null, skills: ['release-notes', 'acme/code-review', 'deploy-notes'], errors: [], bindings: ['b_role'] },
    ], skills: [
      { name: 'release-notes', description: 'Write the release notes', hash: 'h1', files: 2, bindings: ['b_rn', 'b_0a0b0c0d'], copies: [
        { project: 'app', projectId: PROJECT, node: 'alpha', dir: 'claude', state: 'differs', git: 'untracked' },
        { project: 'app', projectId: PROJECT, node: 'beta', dir: 'agents', state: 'same', git: 'clean' },
      ] },
      { name: 'print', description: 'Print on the home printer', hash: 'h2', files: 1, bindings: ['b_print'], copies: [] },
    ] },
    { id: 'acme', title: 'acme', kind: 'team', node: 'alpha', path: '~/dev/acme-armory', errors: [], roles: [], skills: [
      { name: 'code-review', description: 'A team review procedure', hash: 'h3', files: 1, bindings: ['b_team'], copies: [] },
    ] },
  ],
  bindings: [
    bind('b_rn', 'personal', 'skill', 'release-notes', ['alpha']), bind('b_0a0b0c0d', 'personal', 'skill', 'release-notes', ['alpha', 'beta'], ['claude'], { type: 'project', project: PROJECT, mode: 'link' }),
    bind('b_print', 'personal', 'skill', 'print', ['alpha'], ['claude']),
    bind('b_role', 'personal', 'role', 'ops', ['alpha', 'beta']), bind('b_team', 'acme', 'skill', 'code-review', ['alpha'], ['claude'], { type: 'directories', globs: ['~/dev/app/**'] }),
  ],
  inProjects: [{ id: 'p2', name: 'Product', skills: [{ name: 'stripe', description: 'Payments procedure', copies: [
    { node: 'alpha', dir: 'claude', hash: 'a', git: 'clean', link: null }, { node: 'alpha', dir: 'agents', hash: 'a', git: 'clean', link: 'claude' }, { node: 'beta', dir: 'claude', hash: 'b', git: 'clean', link: null },
  ] }] }],
  nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }],
  tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
  check: { ...ok(), source: 'mappings', stored: null, mappings: ok(), delivery: null }, loadErrors: [], projectsError: null,
  source: 'mappings', sourceReason: 'no-file', sourceNote: 'no bindings.json yet: the node mappings decide (Use bindings.json writes one with exactly the same result)',
  bindingsFile: { armory: 'personal', path: 'bindings.json', present: false, valid: null, errors: [], notes: [], records: null }, deployBlocked: null,
});
const withFile = lib => ({ ...lib, source: 'bindings', sourceReason: null, sourceNote: null,
  bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [PROJECT_NOTE], records: lib.bindings },
  check: { ...ok(), source: 'bindings', stored: ok(), mappings: ok(), delivery: ok() } });
const PREVIEW = (x = {}) => ({ armory: 'personal', path: 'bindings.json', content: '{\n  "version": 1,\n  "bindings": []\n}\n', bindings: LIB().bindings,
  check: { mappings: ok(), delivery: ok() }, errors: [], mirror: [], notes: [], refused: null, written: false, commit: null, ...x });
const VIS = () => ({ at: '2026-11-23T13:57:16.285Z',
  machines: [{ node: 'alpha', state: 'ok', reason: null }, { node: 'beta', state: 'offline', reason: 'offline since 12:00' }],
  projects: [{ id: PROJECT, name: 'app' }], projectsError: null,
  places: [
    { node: 'alpha', tool: 'claude', project: null, projectName: null, state: 'ok', reason: null, skills: { 'release-notes': 'a', print: 'b' }, duplicates: [] },
    { node: 'alpha', tool: 'codex', project: null, projectName: null, state: 'ok', reason: null, skills: { 'release-notes': 'a' }, duplicates: ['release-notes'] },
    { node: 'alpha', tool: 'claude', project: PROJECT, projectName: 'app', state: 'ok', reason: null, skills: { 'release-notes': 'a', local: 'c' }, duplicates: [] },
    { node: 'alpha', tool: 'codex', project: PROJECT, projectName: 'app', state: 'missing', reason: 'no checkout', skills: null, duplicates: [] },
    { node: 'beta', tool: 'claude', project: null, projectName: null, state: 'offline', reason: 'offline since 12:00', skills: null, duplicates: [] },
  ] });
const SNAP = (id, note) => ({ id, at: '2026-11-23T13:57:16.321Z', actor: 'web', note, places: 5, readable: 3, unavailable: [{ node: 'beta', state: 'offline', reason: 'offline since 12:00' }] });
const OVERVIEW = { armories: [{ name: 'personal', node: 'alpha', path: '~/dev/armory', autoCommit: false, source: 'panel', kind: 'personal', title: 'Private', error: null, counts: {}, errors: [] }], nodes: [], tools: [] };

// ---------- W2: the library with bindings.json in use, and a hub that applies the edits ----------
const clone = x => JSON.parse(JSON.stringify(x));
const LOADED_ONCE = 'Already delivered through All projects on that machine, so the project gets no second copy.';
const PLACE = (x) => ({ binding: 'b_0a0b0c0d', project: PROJECT, projectName: 'app', mode: 'link', section: 'personal', kind: 'skill', name: 'release-notes', tools: ['claude'], node: 'alpha', state: 'linked', reason: null, places: [], repo: null, ...x });
const MS = (a, b, x = {}) => [{ node: 'alpha', role: true, global: a, ...x.alpha }, { node: 'beta', role: true, global: b, ...x.beta }];
const EDIT = () => {
  const l = withFile(LIB());
  l.bindings.push(bind('b_repo', 'personal', 'skill', 'handbook', ['alpha', 'beta'], ['claude'], { type: 'project', project: PROJECT, mode: 'repo' }));
  l.sections[0].skills.push({ name: 'handbook', description: 'A handbook kept in the repository', hash: 'h4', files: 1, bindings: ['b_repo'], copies: [] });
  Object.assign(l.sections[0].roles[0], { skills: [], skillList: ['private/release-notes', 'acme/code-review', `repo:${PROJECT}/app-guide`], settingsHash: 'rh1', skillRefs: [
    { ref: 'private/release-notes', name: 'release-notes', kind: 'library', section: 'personal', exists: true, hash: 'h1', status: 'with-role', alreadyOn: ['alpha'], conflictOn: [], machines: MS('same', null) },
    { ref: 'acme/code-review', name: 'code-review', kind: 'library', section: 'acme', exists: true, hash: 'h3', status: 'loaded-once', alreadyOn: ['alpha', 'beta'], conflictOn: [], machines: MS('same', 'same') },
    { ref: `repo:${PROJECT}/app-guide`, name: 'app-guide', kind: 'repo', project: PROJECT, exists: true, hash: null, status: 'in-project', alreadyOn: [], conflictOn: [], machines: MS(null, null, { alpha: { project: 'present' }, beta: { project: 'no-checkout' } }) },
  ] });
  l.bindingsFile = { ...l.bindingsFile, notes: [], records: l.bindings, hash: 'bh1' };
  l.projectPlaces = [
    PLACE({ node: 'alpha', state: 'loaded once', reason: LOADED_ONCE }),
    PLACE({ node: 'beta', state: 'conflict', reason: 'exists and is not managed by Longhall' }),
    PLACE({ binding: 'b_repo', name: 'handbook', mode: 'repo', node: 'alpha', state: 'library newer', reason: 'the library changed: prepare a branch to update the repository',
      repo: { path: '~/dev/app', base: 'origin/main', baseCommit: '0123456789abcdef', branch: null, branches: [], notes: [] } }),
    PLACE({ binding: 'b_repo', name: 'handbook', mode: 'repo', node: 'beta', state: 'changed in repo', reason: 'the skill in the working tree differs from what .library.json records: accept it into the library, or commit and merge it first',
      repo: { path: '~/dev/app', base: 'origin/main', baseCommit: '0123456789abcdef', branch: null, branches: [], notes: [] } }),
  ];
  return l;
};
const OFFLINE_NOTE = 'gamma is offline: what a deploy would change there is not known, and it is not deployed';
const PENDING = (x = {}) => ({
  at: '2026-11-23T15:21:02.175Z', count: 3, hash: 'ph1', source: 'bindings', blocked: null,
  items: [
    { key: 'alpha|skill:release-notes', node: 'alpha', item: 'skill:release-notes', kind: 'skill', tool: 'claude', action: 'create', path: '~/.claude/skills/release-notes', libraryKey: 'skill:personal/release-notes' },
    { key: 'alpha|codex-skill:release-notes', node: 'alpha', item: 'codex-skill:release-notes', kind: 'skill', tool: 'codex', action: 'update', path: '~/.codex/skills/release-notes', libraryKey: 'skill:personal/release-notes' },
    { key: 'beta|dir:roles/ops', node: 'beta', item: 'dir:roles/ops', kind: 'dir', tool: 'claude', action: 'update', path: '~/.local/state/longhall/armory/roles/ops', libraryKey: 'role:personal/ops' },
  ],
  keys: [{ key: 'role:personal/ops', count: 1, nodes: ['beta'], actions: ['update'] }, { key: 'skill:personal/release-notes', count: 2, nodes: ['alpha'], actions: ['create', 'update'] }],
  nodes: [{ node: 'alpha', state: 'ok', count: 2, reason: null, notes: [] }, { node: 'beta', state: 'ok', count: 1, reason: null, notes: [] }, { node: 'gamma', state: 'offline', count: 0, reason: OFFLINE_NOTE, notes: [] }],
  branches: [{ binding: 'b_repo', project: PROJECT, projectName: 'app', node: 'alpha', section: 'personal', name: 'handbook', libraryKey: 'skill:personal/handbook', state: 'library newer', reason: 'the library changed: prepare a branch to update the repository', path: '~/dev/app' }],
  notes: [OFFLINE_NOTE], ...x });
const NO_PENDING = () => PENDING({ count: 0, hash: 'ph0', items: [], keys: [], nodes: [{ node: 'alpha', state: 'ok', count: 0, reason: null, notes: [] }, { node: 'beta', state: 'ok', count: 0, reason: null, notes: [] }], branches: [], notes: [] });
const SKILL_READ = (name, hash = 'sh1', md = `---\nname: ${name}\n---\n\nWrite the notes.\n`) => ({ section: 'personal', kind: 'personal', name, description: 'Write the release notes', hash, libraryHash: 'lh1',
  files: [{ path: 'longhall.json', encoding: 'utf8', content: '{"tools":{"only":["claude","codex"]}}\n', size: 38 }, { path: 'SKILL.md', encoding: 'utf8', content: md, size: md.length },
    { path: 'logo.png', encoding: 'base64', content: 'iVBORw0KGgo=', size: 8 }, { path: 'template.md', encoding: 'utf8', content: '# Template\n', size: 11 }],
  meta: name === 'release-notes' ? { tools: { only: ['claude', 'codex'] } } : null, metaError: null, source: null });
const PROJECTS = { projects: [{ id: PROJECT, name: 'app' }, { id: 'example.com/acme/web', name: 'web' }, { id: 'example.com/acme/docs', name: 'docs' }] };
const INVENTORY = { nodes: { beta: { skills: [{ name: 'own-tool', scope: 'global', managed: false }, { name: 'release-notes', scope: 'global', managed: true }], tools: {} } } };
const NO_LICENCE = 'no licence file in the folder: make sure you may copy and share this skill before importing it';
const AGPL = 'LICENSE is not clearly MIT, Apache-2.0 or BSD: read the terms before importing and sharing this skill';
const IMPORT_PV = (x) => ({ dryRun: true, written: false, section: 'personal', name: 'stripe', from: {}, description: 'Payments procedure',
  files: [{ path: 'SKILL.md', size: 73, encoding: 'utf8' }], count: 1, bytes: 73, hash: 'e52e863f0123456789abcdef', exists: false, same: false, diff: null,
  licence: { files: [], kinds: [], kind: 'none', warning: NO_LICENCE }, source: {}, refused: null, notes: [], ...x });
const INSTRUCTION = `Longhall prepared a branch with library skills for app (${PROJECT}) on alpha.\nBranch: longhall/library-20261123-abc123\nWorktree: ~/dev/app/.longhall-worktrees/library-20261123-abc123\nCommit: feedfacefeedfacefeedfacefeedfacefeedface\nBase: origin/main (0123456789ab)\nSkills: handbook (personal)\nLonghall did not push. Review the commit, push the branch and merge it the usual way, then remove the worktree.`;
const err = (status, code, message, data) => [status, { error: { code, message, ...(data ? { data } : {}) } }];

/** Applies binding ops the way the hub does (enough for the panel to show the result), refreshes ids and the hash. */
function applyOps(l, ops) {
  const same = (b, it) => b.item.section === it.section && b.item.kind === it.kind && b.item.name === it.name;
  for (const o of ops) {
    if (o.op === 'set') {
      const recs = l.bindings.filter(b => same(b, o.item) && b.target.type === o.target.type && (o.target.type === 'all' || b.target.project === o.target.project));
      if (o.on) {
        if (recs.some(r => r.machines.includes(o.machine))) continue;
        if (recs.length) recs[0].machines.push(o.machine);
        else l.bindings.push({ id: `b_${String(l.bindings.length).padStart(8, '0')}`, item: o.item, target: o.target.type === 'all' ? { type: 'all' } : { type: 'project', project: o.target.project, mode: o.target.mode || 'link' }, machines: [o.machine], tools: ALL });
      } else for (const r of recs) r.machines = r.machines.filter(m => m !== o.machine);
      l.bindings = l.bindings.filter(b => b.machines.length);
    }
    if (o.op === 'remove') l.bindings = l.bindings.filter(b => b.id !== o.id);
    if (o.op === 'mode') for (const b of l.bindings) if (same(b, o.item) && b.target.project === o.project) b.target.mode = o.mode;
    if (o.op === 'tool') for (const b of l.bindings) if (same(b, o.item)) b.tools = o.on ? [...new Set([...b.tools, o.tool])] : b.tools.filter(t => t !== o.tool);
  }
  for (const sec of l.sections) for (const [kind, list] of [['skill', sec.skills], ['role', sec.roles]]) for (const x of list) x.bindings = l.bindings.filter(b => same(b, { section: sec.id, kind, name: x.name })).map(b => b.id);
  l.bindingsFile = { ...l.bindingsFile, records: l.bindings, hash: `bh${Number(l.bindingsFile.hash.slice(2)) + 1}` };
}
const addSkill = (l, section, name) => { const s = l.sections.find(x => x.id === section); if (!s.skills.some(k => k.name === name)) s.skills.push({ name, description: `About ${name}`, hash: 'hn', files: 1, bindings: [], copies: [] }); };

/** The W2 routes; null = not one of them. Returns [status, body]. */
function editHub(st, method, url, body) {
  const p = url.pathname;
  const lib = () => clone(st.library);
  if (p === '/api/armory/library/pending') return st.pending ? [200, st.pending] : err(404, 'NOT_FOUND', 'no route');
  if (p === '/api/armory/library/skill' && method === 'GET') { const n = url.searchParams.get('name'); return [200, st.skills[n] || SKILL_READ(n)]; }
  if (p === '/api/projects') return [200, PROJECTS];
  if (p === '/api/inventory') return [200, INVENTORY];
  if (p === '/api/armory/library/copy-diff') { st.copyDiffQueries = [...(st.copyDiffQueries || []), Object.fromEntries(url.searchParams)]; return [200, st.copyDiff || COPY_DIFF()]; }
  // ---------- C2 (0.23.4): built-in roles, role files and settings, local additions, remove a copy ----------
  if (p === '/api/armory/library/builtin-file') {
    const q = Object.fromEntries(url.searchParams);
    (st.builtinReads ||= []).push(q);
    return [200, { role: q.role, path: q.path, text: `BUILTIN ${q.role} ${q.path} from ${q.machine}\n${'A long line of the built-in prompt that has to wrap inside the viewer. '.repeat(4)}`, size: 120, hash: 'bf1' }];
  }
  if (p === '/api/armory/library/role' && method === 'GET') {
    const k = `${url.searchParams.get('section')}/${url.searchParams.get('role')}`;
    const r = st.roles?.[k];
    if (!r) return err(404, 'NOT_FOUND', 'no such role in the offline test');
    const role = st.library.sections.find(x => x.id === url.searchParams.get('section')).roles.find(x => x.name === url.searchParams.get('role'));
    return [200, { section: k.split('/')[0], role: k.split('/')[1], hash: r.hash, settingsHash: role.settingsHash, settings: r.settings, files: r.files }];
  }
  if (p === '/api/armory/library/role-overlay' && method === 'GET') {
    const o = st.overlays?.[`${url.searchParams.get('role')}/${url.searchParams.get('machine')}`];
    return [200, { role: url.searchParams.get('role'), machine: url.searchParams.get('machine'), exists: !!o, text: o?.text ?? null, hash: o?.hash ?? null, bytes: o?.text.length ?? 0 }];
  }
  if (method === 'GET') return null;
  if (p === '/api/armory/library/builtin-customize') {
    if (body.expectHash !== st.library.bindingsFile.hash) return err(409, 'STALE', 'bindings.json changed since it was read', { hash: st.library.bindingsFile.hash });
    const b = st.library.builtin.roles.find(x => x.name === body.role);
    const sec = st.library.sections.find(x => x.id === 'personal');
    if (sec.roles.some(r => r.name === body.role)) return err(409, 'EXISTS', `personal already has a role ${body.role}`);
    sec.roles.push(ROLE(body.role, { description: null, extends: body.role, settingsHash: `${body.role.slice(0, 2)}s1` }));
    st.roles[`personal/${body.role}`] = { hash: `${body.role.slice(0, 2)}f1`, settings: { extends: body.role }, files: [{ path: 'longhall.json', size: 22, text: `{"extends":"${body.role}"}` }, { path: 'ROLE.md', size: 40, text: '<!-- your additions to the built-in role -->\n' }] };
    b.layer = { section: 'personal', role: body.role, replacePrompt: false, settingsHash: `${body.role.slice(0, 2)}s1`, skills: [] };
    st.library.bindings.push(bind(`b_layer_${body.role}`, 'personal', 'role', body.role, b.machines.filter(m => m.present).map(m => m.node)));
    applyOps(st.library, []);
    return [200, { ok: true, role: { section: 'personal', name: body.role }, hash: st.library.bindingsFile.hash, commit: null, library: lib() }];
  }
  if (p === '/api/armory/library/builtin-skill-copy') {
    const b = st.library.builtin.roles.find(x => x.name === body.role);
    if (!b.layer) return err(409, 'NO_LAYER', 'customize the role first');
    const role = st.library.sections.find(x => x.id === b.layer.section).roles.find(r => r.name === b.layer.role);
    if (body.expectHash !== role.settingsHash) return err(409, 'STALE', 'the layer changed since it was read');
    b.layer.skills.push(body.skill);
    const path = `skills/${body.skill}/SKILL.md`;
    const rf = st.roles[`${b.layer.section}/${b.layer.role}`];
    rf.files.push({ path, size: 30, text: `BUILTIN ${body.role} ${path} from ${body.machine}\n` });
    rf.hash = `${rf.hash.slice(0, -1)}${Number(rf.hash.slice(-1)) + 1}`;
    return [200, { ok: true, paths: [path], hash: rf.hash, library: lib() }];
  }
  if (p === '/api/armory/library/role') {
    const k = `${body.section}/${body.role}`;
    const rf = st.roles[k];
    if (body.expectHash !== rf.hash) return err(409, 'STALE', `${k} changed since it was read`, { current: null });
    for (const f of body.files) { const x = rf.files.find(y => y.path === f.path); if (x) { x.text = f.content; x.size = f.content.length; } else rf.files.push({ path: f.path, size: f.content.length, text: f.content }); }
    rf.hash = `${rf.hash.slice(0, -1)}${Number(rf.hash.slice(-1)) + 1}`;
    const role = st.library.sections.find(x => x.id === body.section).roles.find(r => r.name === body.role);
    return [200, { ok: true, hash: rf.hash, settingsHash: role.settingsHash, commit: { committed: true, head: 'c2c2c2c' }, library: lib() }];
  }
  if (p === '/api/armory/library/role-settings') {
    const role = st.library.sections.find(x => x.id === body.section).roles.find(r => r.name === body.role);
    if (body.expectHash !== role.settingsHash) return err(409, 'STALE', `${body.section}/${body.role} changed since it was read`);
    const rf = st.roles[`${body.section}/${body.role}`];
    for (const [k, v] of Object.entries(body.set)) { if (v === null) delete rf.settings[k]; else rf.settings[k] = v; if (['title', 'description', 'model', 'effort'].includes(k)) role[k] = v; }
    role.settingsHash = `${role.settingsHash.slice(0, -1)}${Number(role.settingsHash.slice(-1)) + 1}`;
    const b = st.library.builtin?.roles.find(x => x.layer?.role === body.role);
    if (b) Object.assign(b.layer, { settingsHash: role.settingsHash, replacePrompt: !!rf.settings.replacePrompt });
    return [200, { ok: true, settingsHash: role.settingsHash, settings: rf.settings, commit: null, library: lib() }];
  }
  if (p === '/api/armory/library/role-overlay') {
    const k = `${body.role}/${body.machine}`;
    const o = st.overlays[k];
    if ((o?.hash ?? null) !== body.expectHash) return err(409, 'STALE', 'the local addition changed since it was read');
    if (body.text === '') delete st.overlays[k]; else st.overlays[k] = { text: body.text, hash: `o${(Number(o?.hash?.slice(1)) || 0) + 1}` };
    const b = st.library.builtin.roles.find(x => x.name === body.role);
    b.overlays = Object.entries(st.overlays).filter(([x]) => x.startsWith(`${body.role}/`)).map(([x, v]) => ({ node: x.split('/')[1], bytes: v.text.length, hash: v.hash }));
    return [200, { ok: true, exists: body.text !== '', hash: st.overlays[k]?.hash ?? null, backup: o ? `~/.local/state/longhall/backups/roles/${body.role}.local.md.20261124` : null }];
  }
  if (p === '/api/armory/project-skills/remove') {
    const sk = st.library.sections.flatMap(x => x.skills).find(k => k.name === body.skill);
    const c = sk.copies.find(x => x.projectId === body.project && x.node === body.node && x.dir === body.dir);
    if (c.managed) return err(409, 'MANAGED', 'delivered by Longhall: untick the project in Where it goes instead');
    const path = `~/dev/app/${body.dir === 'claude' ? '.claude' : '.agents'}/skills/${body.skill}`;
    const backup = `~/.local/state/longhall/backups/project-skills/20261124T120000Z/${body.skill}`;
    if (!body.confirm) return [200, { dryRun: true, path, tracked: !!c.tracked, link: !!c.link, files: 2, backup, branch: 'main', dirty: !!c.tracked }];
    sk.copies = sk.copies.filter(x => x !== c);
    return [200, { removed: true, path, tracked: !!c.tracked, backup, committed: c.tracked && body.commit ? '9f8e7d6c5b4a39281706' : null, notes: [`removed ${path} on ${body.node}`] }];
  }
  if (p === '/api/armory/library/role-project') {
    const role = st.library.sections.find(x => x.id === body.section).roles.find(r => r.name === body.role);
    if (body.expectHash !== role.settingsHash) return err(409, 'STALE', `${body.section}/${body.role} changed since it was read`, { hash: role.settingsHash });
    const proj = body.project ? PROJECTS.projects.find(x => x.id === body.project) : null;
    if (body.project && !proj) return err(400, 'PARAMS', `project: ${body.project} is not in the projects registry`);
    role.project = body.project || null; role.projectName = proj?.name || null;
    role.settingsHash = `${role.settingsHash.slice(0, 2)}${Number(role.settingsHash.slice(2)) + 1}`;
    return [200, { ok: true, changed: true, role: { section: body.section, name: role.name, project: role.project, settingsHash: role.settingsHash }, commit: null, notes: [], library: lib() }];
  }
  if (p === '/api/armory/library/copy-replace') {
    const sk = st.library.sections.find(x => x.id === body.section).skills.find(k => k.name === body.name);
    const c = sk.copies.find(x => x.projectId === body.project && x.node === body.machine && x.dir === body.dir);
    const path = `~/dev/app/${body.dir === 'claude' ? '.claude' : '.agents'}/skills/${body.name}`;
    if (c.tracked) return [200, { dryRun: !body.confirm, refused: TRACKED, copy: { path, tracked: true, hash: 'c9' }, backup: null, binding: null, next: null }];
    if (body.expectHash !== st.library.bindingsFile.hash) return err(409, 'STALE', 'bindings.json changed since it was read', { hash: st.library.bindingsFile.hash });
    const binding = { result: 'updated', summary: `skill release-notes -> app (local link) on ${body.machine}` };
    if (!body.confirm) return [200, { dryRun: true, refused: null, copy: { path, tracked: false, hash: 'c1' }, backup: BACKUP, binding, next: REPLACE_NEXT }];
    sk.copies = sk.copies.filter(x => x !== c);
    applyOps(st.library, [{ op: 'set', item: { section: body.section, kind: 'skill', name: body.name }, target: { type: 'project', project: body.project, mode: 'link' }, machine: body.machine, on: true }]);
    const item = { key: `${body.machine}|project:${body.project}|claude/${body.name}|main`, node: body.machine, item: `project:${body.project}|claude/${body.name}|main`, kind: 'skill', tool: 'claude', action: 'create', path, libraryKey: `skill:${body.section}/${body.name}` };
    st.pending = { ...st.pending, count: st.pending.count + 1, hash: 'ph9', items: [...st.pending.items, item] };
    return [200, { written: true, backup: BACKUP, binding, hash: st.library.bindingsFile.hash, library: lib() }];
  }
  if (p === '/api/armory/library/bindings') {
    if (st.bindingsError) { const e = st.bindingsError; st.bindingsError = null; if (e.code === 'STALE') applyOps(st.library, []); return err(e.status, e.code, e.message, e.data); }
    if (body.expectHash !== st.library.bindingsFile.hash) return err(409, 'STALE', 'bindings.json changed since it was read: reload the library and make the change again', { hash: st.library.bindingsFile.hash });
    applyOps(st.library, body.ops);
    return [200, { ok: true, changed: true, hash: st.library.bindingsFile.hash, applied: [], commit: null, mirror: [], notes: [], library: lib() }];
  }
  if (p === '/api/armory/library/role-skills') {
    if (st.roleError) { const e = st.roleError; st.roleError = null; return err(e.status, e.code, e.message); }
    const role = st.library.sections.find(x => x.id === body.section).roles.find(r => r.name === body.role);
    if (body.expectHash !== role.settingsHash) return err(409, 'STALE', `${body.section}/${body.role} changed since it was read: reload the library and make the change again`);
    role.skillList = [...role.skillList.filter(x => !(body.remove || []).includes(x)), ...(body.add || [])];
    role.skillRefs = (role.skillRefs || []).filter(x => !(body.remove || []).includes(x.ref));
    for (const a of body.add || []) role.skillRefs.push({ ref: a, name: a.split('/').pop(), kind: a.startsWith('repo:') ? 'repo' : 'library', section: a.split('/')[0], exists: true, status: a.startsWith('repo:') ? 'in-project' : 'with-role', alreadyOn: [], conflictOn: [] });
    role.settingsHash = `${role.settingsHash.slice(0, 2)}${Number(role.settingsHash.slice(2)) + 1}`;
    return [200, { ok: true, changed: true, section: body.section, role: body.role, skills: role.skillList, settingsHash: role.settingsHash, commit: null, library: lib() }];
  }
  if (p === '/api/armory/library/skill') {
    const cur = st.skills[body.name] || SKILL_READ(body.name);
    if (st.skillStale) { st.skillStale = false; st.skills[body.name] = SKILL_READ(body.name, 'sh9', 'CHANGED ELSEWHERE'); return err(409, 'STALE', `personal/${body.name} changed since it was read: reload it and make the change again`, { current: st.skills[body.name] }); }
    if (body.expectHash !== cur.hash) return err(409, 'STALE', 'stale', { current: cur });
    const md = body.files.find(f => f.path === 'SKILL.md').content;
    st.skills[body.name] = SKILL_READ(body.name, 'sh2', md);
    return [200, { ok: true, changed: true, section: body.section, name: body.name, hash: 'sh2', libraryHash: 'lh2', paths: [`skills/${body.name}`], commit: { repo: true, action: 'commit', committed: true, head: 'b68be7d', files: [] } }];
  }
  if (p === '/api/armory/library/deploy') {
    if (body.expectHash !== st.pending.hash) return err(409, 'STALE', 'what a deploy would change is different from the list you reviewed: review it again', { pending: st.pending });
    if (st.pendingNext) { st.pending = st.pendingNext; st.pendingNext = null; return err(409, 'STALE', 'what a deploy would change is different from the list you reviewed: review it again', { pending: st.pending }); }
    st.pending = NO_PENDING();
    return [200, { ok: false, hash: body.expectHash, count: 3, branches: [], notes: [OFFLINE_NOTE],
      results: [{ node: 'alpha', ok: true, applied: 2, error: null, backupDir: null, changes: [], notes: st.deployNotes || [] }, { node: 'beta', ok: false, applied: 0, error: "EACCES: permission denied, mkdir '~/.local/state/longhall/armory/roles/ops'", backupDir: null, changes: [], notes: [] }],
      skipped: [{ node: 'gamma', state: 'offline', reason: OFFLINE_NOTE }] }];
  }
  if (p === '/api/armory/library/import') {
    const f = body.from || {};
    if (f.type === 'git' && !/^(https:|ssh:|git@)/.test(f.url)) return err(400, 'BAD_URL', `only https and ssh repository URLs are allowed: ${f.url.split('/')[0]}// is not allowed`);
    const pv = f.type === 'git' ? IMPORT_PV({ name: body.name || 'release-tool', section: body.section, from: f, files: [{ path: 'LICENSE', size: 44, encoding: 'utf8' }, { path: 'SKILL.md', size: 73, encoding: 'utf8' }], count: 2, bytes: 117, licence: { files: ['LICENSE'], kinds: ['other'], kind: 'other', warning: AGPL } })
      : f.type === 'node' ? IMPORT_PV({ name: body.name || f.name, section: body.section, from: f, exists: true, diff: { added: [], removed: [], changed: ['SKILL.md'] }, refused: `${body.section} already has a skill ${f.name} with other files: import it under another name, or replace it`, licence: { files: ['LICENSE'], kinds: ['MIT'], kind: 'MIT', warning: null } })
        : f.type === 'project' && body.replace ? IMPORT_PV({ name: f.name, section: body.section, from: f, exists: true, diff: { added: [], removed: [], changed: ['SKILL.md'] }, refused: `${body.section} already has a skill ${f.name} with other files: import it under another name, or replace it`, licence: { files: ['LICENSE'], kinds: ['MIT'], kind: 'MIT', warning: null } })
          : IMPORT_PV({ name: body.name || f.name, section: body.section, from: f });
    if (!body.confirm) return [200, pv];
    if (f.type === 'project' && body.replace) for (const k of st.library.sections.find(x => x.id === body.section).skills) for (const c of k.copies || []) if (k.name === f.name && c.projectId === f.project && c.node === f.machine && c.dir === f.dir) c.state = 'same';
    if (pv.exists && !body.replace) return err(409, 'EXISTS', pv.refused);
    addSkill(st.library, body.section, pv.name);
    return [200, { ...pv, dryRun: false, written: true, refused: null, paths: [`skills/${pv.name}`], commit: null, library: lib() }];
  }
  if (p === '/api/armory/library/connect') {
    const name = body.as || body.name;
    const record = { id: 'b_77777777', item: { section: body.section, kind: 'skill', name }, target: { type: 'project', project: body.project, mode: 'repo' }, machines: [body.machine], tools: ALL };
    const pv = { dryRun: true, written: false, import: IMPORT_PV({ name, section: body.section }), binding: { op: {}, result: { index: 0, op: 'set', result: 'created', ids: [record.id], summary: 'x' }, record }, bindingsHash: 'bh9', refused: null,
      next: 'the repository copy has no .library.json entry yet: Prepare branch (Armory > Library) writes it; until that branch is merged the place shows "not in repo"' };
    if (!body.confirm) return [200, pv];
    addSkill(st.library, body.section, name);
    st.library.bindings.push(record);
    applyOps(st.library, []);
    return [200, { ...pv, dryRun: false, written: true, hash: st.library.bindingsFile.hash, library: lib() }];
  }
  if (p === '/api/armory/library/repo/prepare') {
    // like the agent: a new random name on every call unless the body names the branch
    const branch = body.branch || `longhall/library-20261123-${['abc123', 'def456', '0f9e8d'][(st.prepareN = (st.prepareN || 0) + 1) - 1] || 'ffffff'}`;
    if (body.confirm && st.prepareRefuse) { st.prepareRefuse = false; return err(409, 'REFUSED', `the branch already exists: the branch ${branch} already exists in ~/dev/app`, { refused: 'the branch already exists', detail: `the branch ${branch} already exists in ~/dev/app`, cleanup: null }); }
    const pv = { project: body.project, projectName: 'app', machine: body.machine, path: '~/dev/app', dryRun: !body.confirm, refused: null, detail: null, branch,
      worktree: `~/dev/app/.longhall-worktrees/${branch.split('/').pop()}`, base: 'origin/main', baseCommit: '0123456789abcdef0123',
      skills: [{ name: 'handbook', section: 'personal', hash: 'h4', files: 1, change: 'update', added: [], removed: [], changed: ['SKILL.md'] }], written: !!body.confirm };
    return [200, body.confirm ? { ...pv, commit: 'feedfacefeedfacefeedfacefeedfacefeedface', pushed: false, files: ['.claude/skills/.library.json', '.claude/skills/handbook/SKILL.md'], instruction: INSTRUCTION } : pv];
  }
  if (p === '/api/armory/library/repo/accept') {
    return [200, { project: body.project, projectName: 'app', machine: body.machine, name: body.name, section: body.section, from: body.from, path: '~/dev/app', base: null, hash: 'x', libraryHash: 'h4', same: false,
      added: ['extra.md'], removed: [], changed: ['SKILL.md'], written: !!body.confirm, commit: body.confirm ? { repo: true, action: 'commit', committed: true, head: 'abc1234' } : null }];
  }
  return null;
}

/** A page with the made-up hub; `st` holds the library and how init answers, `caught` the panel's writes. */
async function open(browser, st, contextOpts = {}, where = '#/armory/library', ready = 'armory-library') {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block', ...contextOpts });
  const page = await ctx.newPage();
  const caught = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    const body = r.method() === 'GET' ? null : (r.postDataJSON?.() ?? null);
    if (r.method() === 'GET') (st.gets ||= []).push(url.pathname + url.search);
    const wait = st.delay?.[r.method() === 'GET' ? url.pathname : `POST ${url.pathname}`];
    if (wait) await new Promise(res => setTimeout(res, wait));
    if (url.pathname === '/api/armory/library/bindings/init') {
      caught.push({ path: url.pathname, body });
      if (body?.confirm) {
        if (st.confirmError) return json(409, { error: { code: 'CHECK_FAILED', message: st.confirmError } });
        st.library = withFile(st.library);
        return json(200, PREVIEW({ written: true, commit: null }));
      }
      return json(200, st.preview || PREVIEW());
    }
    if (url.pathname === '/api/armory/library/visibility/snapshot') {
      caught.push({ path: url.pathname, body });
      const s = SNAP('20261123T140000Z', body?.note || null);
      st.snapshots = [s, ...st.snapshots];
      return json(200, { id: s.id, at: s.at, note: s.note, places: s.places, readable: s.readable, unavailable: s.unavailable });
    }
    const h = editHub(st, r.method(), url, body);
    if (h) { if (r.method() !== 'GET') caught.push({ path: url.pathname, body }); return json(h[0], h[1]); }
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') { caught.push({ path: url.pathname, body }); return json(200, { ok: true }); }
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.23.0' });
    if (url.pathname === '/api/tree') return json(200, { machines: [] });
    if (url.pathname === '/api/settings/display') return json(200, { names: 'norse' });
    if (url.pathname === '/api/armory') return json(200, st.overview || OVERVIEW);
    if (st.armoryDetail && url.pathname === '/api/armory/armories/personal') return json(200, st.armoryDetail);
    if (url.pathname === '/api/armory/drift') return json(200, { nodes: [] });
    if (url.pathname === '/api/armory/project-skills') return json(200, { projects: [], nodes: [] });
    if (url.pathname === '/api/armory/library') return json(200, st.library);
    if (url.pathname === '/api/armory/library/visibility/snapshots') return json(200, { snapshots: st.snapshots });
    if (url.pathname === '/api/armory/library/visibility') {
      const id = url.searchParams.get('compare');
      caught.push({ path: url.pathname, compare: id });
      const v = VIS();
      if (id) v.compare = { id, at: '2026-11-23T13:57:16.321Z', note: 'before', ok: false, count: 2,
        differences: [{ node: 'alpha', tool: 'claude', project: null, name: 'print', kind: 'added', before: null, after: 'b' },
          { node: 'alpha', tool: 'codex', project: null, name: 'release-notes', kind: 'duplicate-added', before: null, after: 'a' }],
        incomparable: [{ node: 'beta', tool: 'claude', project: null, before: 'ok', now: 'offline', reason: 'offline since 12:00' }] };
      return json(200, v);
    }
    if (url.pathname === '/api/armory/pending') return json(200, st.pendingDeploy || { nodes: [], total: 0, at: new Date().toISOString() });
    if (st.autoDeploy && url.pathname === '/api/armory/auto-deploy') return json(200, st.autoDeploy);
    if (url.pathname === '/api/armory/proposals') return json(200, { proposals: [] });
    if (/\/api\/armory\/armories\/[^/]+\/file$/.test(url.pathname)) return json(200, { path: url.searchParams.get('path'), encoding: 'utf8', content: `CONTENT OF ${url.searchParams.get('path')}` });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${where}`);
  await page.getByTestId(ready).waitFor({ timeout: 15000 });
  return { page, ctx, caught, errors };
}
const state = (x = {}) => ({ library: LIB(), preview: null, confirmError: null, snapshots: [SNAP('20261123T135716Z', 'before')], pending: null, skills: {}, ...x });
const editState = (x = {}) => state({ library: EDIT(), pending: PENDING(), ...x });
// C1: a global role in another section, project roles (one for a project the skill has no binding for), a role with
// its own copy, copies in project folders (one tracked in git), and the age of the view
const TRACKED = 'tracked in git: Longhall never removes tracked files; keep this skill in the repository with the mode Copy in repository instead';
const BACKUP = '~/.local/state/longhall/armory/backups/copies/20261124T100000Z/release-notes';
const REPLACE_NEXT = 'the link appears at the next deploy (it shows in the pending list)';
const WEBP = 'example.com/acme/web';
const ROLE = (name, x) => ({ name, title: null, description: `About ${name}`, model: null, effort: null, permissionMode: null, extends: null, skills: [], errors: [], bindings: [], skillList: [], skillRefs: [], project: null, projectName: null, ...x });
const C1 = () => {
  const l = EDIT();
  const [p, acme] = l.sections;
  Object.assign(p.roles[0], { project: null, projectName: null });
  p.roles.push(ROLE('app-release', { settingsHash: 'ar1', project: PROJECT, projectName: 'app' }), ROLE('web-dev', { settingsHash: 'wd1', project: WEBP, projectName: 'web' }),
    ROLE('keeper', { settingsHash: 'kp1', skills: ['release-notes'], skillRefs: [{ ref: null, name: 'release-notes', kind: 'copy', section: 'personal', exists: true, status: 'with-role', alreadyOn: [], conflictOn: [] }] }));
  acme.roles.push(ROLE('reviewer', { settingsHash: 'rr1' }));
  p.skills[0].copies = [
    { project: 'app', projectId: PROJECT, node: 'alpha', dir: 'claude', state: 'differs', git: 'untracked', tracked: false, link: false },
    { project: 'app', projectId: PROJECT, node: 'beta', dir: 'agents', state: 'same', git: 'clean', tracked: false, link: false },
    { project: 'app', projectId: PROJECT, node: 'beta', dir: 'claude', state: 'differs', git: 'clean', tracked: true, link: false },
  ];
  l.cachedAt = new Date(Date.now() - 3 * 60 * 1000 - 5000).toISOString();
  return l;
};
const COPY_DIFF = () => ({ library: { hash: 'h1', files: 3 }, copy: { hash: 'c1', files: 3, tracked: false, path: '~/dev/app/.claude/skills/release-notes' }, same: false, truncated: true,
  files: [
    { path: 'SKILL.md', state: 'changed', text: true, library: '---\nname: release-notes\n---\n\nWrite the notes.\nKeep them short.\n', copy: '---\nname: release-notes\n---\n\nWrite the notes by hand.\nKeep them short.\n' },
    { path: 'template.md', state: 'same', text: true },
    { path: 'local.md', state: 'only-copy', text: true, copy: 'local\n' },
  ] });
const c1State = (x = {}) => state({ library: C1(), pending: PENDING(), ...x });
const CP = c => `lib-copy-${PROJECT}-${c}`;
// C2 (0.23.4): the built-in roles jarl (no layer yet, a local addition on beta) and builder (with a layer in Private),
// role files the hub reads and writes, a copy delivered by Longhall (MANAGED)
const BUILTIN = () => ({ notes: [], roles: [
  { name: 'jarl', title: 'Coordinator', description: 'Coordinates the sessions and the order board.', settings: { model: 'opus', effort: 'high' },
    machines: [{ node: 'alpha', present: true, hash: 'aa11aa11aa11' }, { node: 'beta', present: true, hash: 'aa11aa11aa11' }], same: true,
    files: [{ path: 'ROLE.md', size: 900 }, { path: 'longhall.json', size: 40 }, { path: 'skills/orders/SKILL.md', size: 300 }, { path: 'skills/orders/reference.md', size: 120 }, { path: 'skills/handoff/SKILL.md', size: 200 }],
    skills: [{ name: 'orders', description: 'The order board', files: 2, hash: 'k1' }, { name: 'handoff', description: 'Hand work over', files: 1, hash: 'k2' }],
    layer: null, overlays: [{ node: 'beta', bytes: 31, hash: 'o1' }] },
  { name: 'builder', title: 'Builder', description: 'Builds one order.', settings: { model: 'sonnet' },
    machines: [{ node: 'alpha', present: true, hash: 'bb22bb22bb22' }, { node: 'beta', present: true, hash: 'cc33cc33cc33' }], same: false,
    files: [{ path: 'ROLE.md', size: 500 }], skills: [], layer: { section: 'personal', role: 'builder', replacePrompt: false, settingsHash: 'bl1', skills: [] }, overlays: [] },
] });
const C2 = () => {
  const l = C1();
  l.builtin = BUILTIN();
  l.sections[0].roles.push(ROLE('builder', { title: 'Builder', description: null, extends: 'builder', model: 'opus', settingsHash: 'bl1' }));
  l.sections[0].skills[0].copies[1].managed = true; // beta-agents: delivered by Longhall
  return l;
};
const c2State = (x = {}) => state({ library: C2(), pending: PENDING(),
  roles: { 'personal/builder': { hash: 'bf1', settings: { extends: 'builder', model: 'opus' }, files: [{ path: 'longhall.json', size: 40, text: '{"extends":"builder","model":"opus"}' }, { path: 'ROLE.md', size: 30, text: 'Builder additions.\n' }, { path: 'skills/notes/SKILL.md', size: 12, text: 'Own skill.\n' }] } },
  overlays: { 'jarl/beta': { text: 'On beta: check the backups.\n', hash: 'o1' } }, ...x });
const RM = '/api/armory/project-skills/remove', BC = '/api/armory/library/builtin-customize', BSC = '/api/armory/library/builtin-skill-copy', RF = '/api/armory/library/role', RSET = '/api/armory/library/role-settings', ROV = '/api/armory/library/role-overlay';
const LONG_LINE = `Keep this long line readable: ${'every word of it has to wrap inside its column and never run out of the window. '.repeat(5)}`;
/** the dialog box, and whether something inside it is wider than its scroll container */
const modalFit = (page, testid) => page.evaluate(id => {
  const d = document.querySelector(`[data-testid="${id}"]`);
  if (!d) return null;
  const r = d.getBoundingClientRect();
  const clipped = [...d.querySelectorAll('*')].filter(e => {
    const b = e.getBoundingClientRect();
    if (!b.width) return false;
    let p = e.parentElement;
    while (p && p !== d && getComputedStyle(p).overflowX === 'visible') p = p.parentElement;
    const c = (p || d).getBoundingClientRect();
    return b.right > c.right + 1.5 || b.left < c.left - 1.5;
  }).map(e => `${e.tagName}.${e.className}`).slice(0, 5);
  const body = d.querySelector('.modal-body');
  return { width: r.width, height: r.height, left: r.left, top: r.top, vw: innerWidth, vh: innerHeight, clipped, bodyScroll: body ? body.scrollWidth - body.clientWidth : 0 };
}, testid);
const writes = (caught, path) => caught.filter(c => c.path === path).map(c => c.body);
/** waits until the panel has posted `n` bodies to `path` */
async function posted(page, caught, path, n) {
  for (let i = 0; i < 100 && writes(caught, path).length < n; i++) await page.waitForTimeout(50);
  assert.equal(writes(caught, path).length, n, `${n} write(s) to ${path}`);
  return writes(caught, path)[n - 1];
}
const RN = { section: 'personal', kind: 'skill', name: 'release-notes' };
const B = '/api/armory/library/bindings', RS = '/api/armory/library/role-skills', RP = '/api/armory/library/role-project', CR = '/api/armory/library/copy-replace', IMP = '/api/armory/library/import';
const libGets = st => (st.gets || []).filter(g => g === '/api/armory/library' || g.startsWith('/api/armory/library?'));

const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
// the armory page scrolls inside .page, not the document: the window is made as tall as the page for the picture
const shot = async (page, engine, name) => {
  if (!SHOTS) return;
  const vp = page.viewportSize();
  const h = await page.evaluate(() => { const p = document.querySelector('.page'); return p ? p.scrollHeight + 40 : innerHeight; });
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(SHOTS, `${engine}-${name}.png`) });
  await page.setViewportSize(vp);
};
const noSideScroll = page => page.evaluate(() => {
  const docW = document.documentElement.clientWidth;
  const p = document.querySelector('.page');
  const wide = [...document.querySelectorAll('[data-testid="armory-library"] *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > docW + 1 || r.left < -1) && !e.closest('.lib-table') && !e.closest('.lib-udiff'); }).map(e => `${e.tagName}.${e.className}`).slice(0, 5);
  return { ok: document.documentElement.scrollWidth <= docW + 1 && (!p || p.scrollWidth <= p.clientWidth + 1) && !wide.length, wide };
});
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split("\n").slice(0, 14).join("\n    ")}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'private section first and apart; skill detail with WHERE IT GOES (role rows), TOOLS and copies; nothing writes; node mappings lock editing', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    const nav = page.getByLabel('Library sections');
    assert.deepEqual((await nav.getByRole('button').allInnerTexts()).map(t => t.split('\n')[0].trim()), ['Private', 'acme', 'Product']);
    assert.match(await nav.innerText(), /Shared sections/i);
    assert.match(await page.getByTestId('lib-section-personal').getAttribute('class'), /vault/);
    assert.doesNotMatch(await page.getByTestId('lib-section-acme').getAttribute('class'), /vault/);
    assert.match(await page.getByTestId('lib-check').innerText(), /12 places/);
    assert.match(await page.getByTestId('lib-item-release-notes').innerText(), /alpha · app · 1 role · also in 1 project/);
    const det = page.getByTestId('lib-detail');
    assert.match(await det.innerText(), /WHERE IT GOES/);
    const where = page.getByTestId('lib-where');
    assert.match(await where.innerText(), /All projects/); assert.match(await where.innerText(), /app/);
    assert.equal(await page.getByTestId('lib-cell-all-alpha').getAttribute('data-state'), 'bound');
    assert.equal(await page.getByTestId('lib-cell-all-beta').getAttribute('data-state'), 'none');
    assert.equal(await page.getByTestId(`lib-cell-project:${PROJECT}-alpha`).getAttribute('data-state'), 'bound');
    assert.equal(await page.getByTestId('lib-cell-all-alpha').locator('input').isChecked(), true);
    assert.equal(await page.getByTestId('lib-cell-all-alpha').locator('input').isDisabled(), true);
    assert.match(await page.getByTestId('lib-where-note').innerText(), /no second copy/);
    assert.equal(await page.getByTestId('lib-tool-codex').getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByTestId('lib-in-roles').count(), 0, 'no IN ROLES block: the roles are rows of the table');
    assert.match(await page.getByTestId('lib-role-row-ops').innerText(), /role\s+ops/);
    assert.equal(await page.getByTestId('lib-role-in-ops').isDisabled(), true, 'an old role without a settings hash is not edited');
    const copies = await page.getByTestId('lib-copies').innerText();
    assert.match(copies, /differs from library/); assert.match(copies, /same as library/);
    assert.equal(await page.getByTestId('lib-import').isDisabled(), false, 'Import does not need bindings.json');
    assert.match(await page.getByTestId('lib-use-bindings').innerText(), /Use bindings.json/);
    assert.equal(await page.getByTestId('lib-tool-codex').isDisabled(), true, 'tools need bindings.json');
    assert.equal(await page.getByTestId('lib-add-project').count(), 0);
    assert.equal(await page.getByTestId('lib-deploybar').count(), 0, 'no deploy bar without pending changes');
    assert.equal(await page.getByTestId('lib-dot-release-notes').count(), 0);
    await page.getByTestId('lib-item-print').click();
    assert.equal(await page.getByTestId('lib-tool-claude').getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByTestId('lib-tool-codex').getAttribute('aria-checked'), 'false');
    assert.equal(await page.getByTestId('lib-role-in-ops').isChecked(), false);
    await page.getByTestId('lib-section-acme').click();
    assert.equal(await page.getByTestId('lib-cell-dirs:~/dev/app/**-alpha').getAttribute('data-state'), 'bound');
    assert.deepEqual(caught, []); assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'tabs, role detail, file on demand and search', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    await page.getByTestId('lib-kind').getByText('Roles 1').click();
    const det = page.getByTestId('lib-detail');
    await det.getByText('Operations').waitFor();
    assert.match(await page.getByTestId('lib-item-ops').innerText(), /3 skills · pick per session · on both machines/);
    assert.match(await page.getByTestId('lib-role-prompt').innerText(), /Runs the release stack/);
    assert.equal(await page.getByTestId('lib-role-skill-release-notes-alpha').getAttribute('data-state'), 'on-machine');
    assert.equal(await page.getByTestId('lib-role-skill-release-notes-beta').getAttribute('data-state'), 'with-role');
    assert.match(await page.getByTestId('lib-role-skill-acme/code-review').innerText(), /acme/);
    assert.match(await page.getByTestId('lib-role-skill-deploy-notes').innerText(), /has no skill deploy-notes/);
    assert.equal(await page.getByTestId('lib-role-skill-deploy-notes-alpha').getAttribute('data-state'), 'missing');
    assert.match(await page.getByTestId('lib-role-note').innerText(), /Picked per session/);
    assert.match(await det.innerText(), /opus/);
    assert.equal(await page.getByTestId('lib-viewer').count(), 0, 'ROLE.md is read only when opened');
    // 0.23.4: View prompt opens the large viewer; a hub without the role route still shows the prompt (armory file route)
    assert.equal(await page.getByTestId('lib-role-edit-prompt').isDisabled(), true, 'no role route: no editing');
    await page.getByTestId('lib-role-view-prompt').click();
    await page.getByTestId('lib-viewer-text').getByText('CONTENT OF roles/ops/ROLE.md').waitFor();
    assert.equal(await page.getByTestId('lib-viewer-edit').count(), 0);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-viewer"]'));
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-role-view-prompt');
    await page.getByTestId('lib-kind').getByText('Skills 2').click();
    await page.getByTestId('lib-search').fill('printer');
    assert.equal(await page.getByTestId('lib-item-release-notes').count(), 0);
    assert.equal(await page.getByTestId('lib-item-print').count(), 1);
    await page.getByTestId('lib-search').fill('nothing-here');
    await page.getByText('Nothing matches.').waitFor();
    await page.getByTestId('lib-section-acme').click();
    assert.equal(await page.getByTestId('lib-search').inputValue(), '', 'search clears with the section');
    await page.getByTestId('lib-kind').getByText('Roles 0').click();
    await page.getByText('No roles in this section yet.').waitFor();
    assert.deepEqual(caught, []); assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'project-only skills are listed with where they live and a warning when copies differ', async () => {
    const { page, ctx, errors } = await open(browser, state());
    await page.getByTestId('lib-project-Product').click();
    assert.equal(await page.getByTestId('lib-kind').count(), 0);
    const det = page.getByTestId('lib-detail');
    await det.getByText('stripe').waitFor();
    assert.match(await page.getByTestId('lib-copies').innerText(), /link/);
    assert.match(await det.innerText(), /copies differ/);
    assert.match(await det.innerText(), /not a library item yet/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'a failed check and unreadable sources are visible', async () => {
    const lib = LIB();
    lib.check = { ...lib.check, ok: false, count: 1, differences: [{ node: 'beta', place: 'codex', name: 'release-notes', kind: 'missing' }] };
    lib.projectsError = 'beta is offline';
    lib.loadErrors = [{ name: 'other', error: 'cannot read the checkout' }];
    const { page, ctx } = await open(browser, state({ library: lib }));
    assert.match(await page.getByTestId('lib-check').innerText(), /1 difference from/);
    assert.match(await page.getByTestId('lib-diffs').innerText(), /missing: release-notes on beta \(Codex\)/);
    const text = await page.getByTestId('armory-library').innerText();
    assert.match(text, /beta is offline/); assert.match(text, /cannot read the checkout/);
    await ctx.close();
  });

  await step(engine, 'Use bindings.json: preview with zero differences, confirm, exact bodies, source becomes bindings.json', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st);
    assert.equal(await page.getByTestId('lib-source').innerText(), 'Source: node mappings');
    assert.match(await page.getByTestId('lib-source-note').innerText(), /no bindings.json yet/);
    await page.getByTestId('lib-init').click();
    const pv = page.getByTestId('lib-init-preview');
    await pv.waitFor();
    assert.equal(await page.getByTestId('lib-init-file').innerText(), 'personal/bindings.json');
    const checks = await page.getByTestId('lib-init-checks').innerText();
    assert.match(checks, /Same as the node mappings: 12 places, no differences/);
    assert.match(checks, /Same delivery as today: 12 places, no differences/);
    assert.equal(await page.getByTestId('lib-init-refused').count(), 0);
    assert.deepEqual(caught.map(c => c.body), [{}], 'the preview never confirms');
    await page.getByTestId('lib-init-confirm').click();
    await page.getByTestId('lib-init-done').waitFor();
    assert.match(await page.getByTestId('lib-init-done').innerText(), /Not committed: auto-commit is off/);
    assert.deepEqual(caught.filter(c => c.path === '/api/armory/library/bindings/init').map(c => c.body), [{}, { confirm: true }]);
    await page.getByTestId('lib-source').getByText('Source: bindings.json in personal').waitFor();
    assert.equal(await page.getByTestId('lib-init').count(), 0);
    assert.equal((await page.getByTestId('lib-source-notes-summary').innerText()).trim(), '1 note', 'the notes are one line until opened');
    await page.getByTestId('lib-source-notes-summary').click();
    assert.match(await page.getByTestId('lib-source-notes').innerText(), /skill release-notes -> app on alpha, beta: project targets are not delivered by this version/);
    assert.doesNotMatch(await page.getByTestId('armory-library').innerText(), /\bb_\w+/, 'no binding id on the screen');
    assert.match(await page.getByTestId('lib-check-delivery').innerText(), /no differences/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'a refusal is shown: preview with differences keeps confirm disabled; a refused confirm shows the hub message', async () => {
    const d = { node: 'beta', place: 'codex', name: 'release-notes', kind: 'missing' };
    const st = state({ preview: PREVIEW({ check: { mappings: ok(), delivery: { ok: false, places: 12, count: 1, differences: [d] } }, refused: 'check.delivery: 1 difference between bindings.json and the node mappings' }) });
    const { page, ctx, caught } = await open(browser, st);
    await page.getByTestId('lib-init').click();
    await page.getByTestId('lib-init-refused').waitFor();
    assert.match(await page.getByTestId('lib-init-refused').innerText(), /1 difference between/);
    assert.match(await page.getByTestId('lib-init-diffs').innerText(), /missing: release-notes on beta \(Codex\)/);
    assert.equal(await page.getByTestId('lib-init-confirm').isDisabled(), true);
    await page.getByTestId('lib-init-cancel').click();
    assert.equal(await page.getByTestId('lib-init-preview').count(), 0);
    assert.deepEqual(caught.map(c => c.body), [{}]);
    await ctx.close();
    const st2 = state({ confirmError: 'bindings.json was not written: an armory failed to load' });
    const p2 = await open(browser, st2);
    await p2.page.getByTestId('lib-init').click();
    await p2.page.getByTestId('lib-init-confirm').click();
    await p2.page.getByTestId('lib-init-error').waitFor();
    assert.match(await p2.page.getByTestId('lib-init-error').innerText(), /an armory failed to load/);
    assert.equal(await p2.page.getByTestId('lib-source').innerText(), 'Source: node mappings');
    await p2.ctx.close();
  });

  await step(engine, 'an agent too old: no Use bindings.json, the reason is shown; an invalid file blocks deploys', async () => {
    const lib = { ...LIB(), sourceReason: 'agent-too-old', sourceNote: 'the agent of the machine that holds personal does not read bindings.json (upgrade it to 0.23.0): the node mappings decide' };
    const { page, ctx } = await open(browser, state({ library: lib }));
    assert.equal(await page.getByTestId('lib-init').count(), 0);
    assert.match(await page.getByTestId('lib-source-note').innerText(), /upgrade it to 0.23.0/);
    assert.match(await page.getByTestId('lib-init-hidden').innerText(), /upgraded first/);
    await ctx.close();
    const bad = { ...withFile(LIB()), deployBlocked: 'bindings.json in personal is invalid: skills and roles are not deployed until it is fixed' };
    bad.bindingsFile = { ...bad.bindingsFile, valid: false, errors: ['bindings.json: bindings[0] (b_rn): unknown machine "gamma"'], notes: [] };
    const p2 = await open(browser, state({ library: bad }));
    assert.match(await p2.page.getByTestId('lib-blocked').innerText(), /not deployed until it is fixed/);
    assert.match(await p2.page.getByTestId('lib-source-errors').innerText(), /unknown machine "gamma"/);
    assert.match(await p2.page.getByTestId('lib-source').getAttribute('class'), /bad/);
    await p2.ctx.close();
  });

  await step(engine, 'Visibility: collapsed, offline machine, save snapshot, compare with differences', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st);
    assert.equal(caught.filter(c => c.path.includes('visibility')).length, 0, 'nothing is read while collapsed');
    await page.getByTestId('lib-vis').locator('summary').click();
    await page.getByTestId('lib-vis-machine-alpha').waitFor();
    const alpha = await page.getByTestId('lib-vis-machine-alpha').innerText();
    assert.match(alpha, /Outside projects/); assert.match(alpha, /2 skills/); assert.match(alpha, /missing/);
    assert.match(await page.getByTestId('lib-vis-dup').innerText(), /seen twice: release-notes/);
    assert.equal(await page.getByTestId('lib-vis-machine-beta').getAttribute('data-state'), 'offline');
    assert.match(await page.getByTestId('lib-vis-machine-beta').innerText(), /offline/);
    assert.match(await page.getByTestId('lib-vis-machine-beta').innerText(), /unknown, not empty/);
    await page.getByTestId('lib-vis-note').fill('before bindings');
    await page.getByTestId('lib-vis-save').click();
    await page.getByTestId('lib-vis-saved').waitFor();
    assert.match(await page.getByTestId('lib-vis-saved').innerText(), /3 of 5 places read, unavailable: beta \(offline\)/);
    assert.deepEqual(caught.filter(c => c.path.endsWith('/snapshot')).map(c => c.body), [{ note: 'before bindings' }]);
    await page.getByTestId('lib-vis-compare-20261123T140000Z').waitFor();
    await page.getByTestId('lib-vis-compare-20261123T135716Z').click();
    await page.getByTestId('lib-vis-compare').waitFor();
    assert.deepEqual(caught.filter(c => c.compare).map(c => c.compare), ['20261123T135716Z']);
    assert.match(await page.getByTestId('lib-vis-summary').innerText(), /2 differences, 1 not comparable/);
    const diffs = await page.getByTestId('lib-vis-diffs').innerText();
    assert.match(diffs, /alpha · Claude Code · Outside projects/); assert.match(diffs, /print: added/); assert.match(diffs, /release-notes: now seen twice/);
    assert.match(await page.getByTestId('lib-vis-incomparable').innerText(), /beta · Claude Code · Outside projects: online then, offline now/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'phone width: the areas stack, no sideways scroll; dark theme keeps the private section readable', async () => {
    const { page, ctx, errors } = await open(browser, state(), { viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
    let o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    const c = await page.getByTestId('lib-section-personal').evaluate(el => { const s = getComputedStyle(el); return [s.color, s.backgroundColor]; });
    assert.notEqual(c[0], c[1]);
    const nav = await page.getByTestId('lib-nav').boundingBox(), list = await page.getByTestId('lib-list').boundingBox();
    assert.ok(list.y >= nav.y + nav.height - 1, 'list below the sections');
    await page.getByTestId('lib-init').click();
    await page.getByTestId('lib-init-preview').waitFor();
    await page.getByTestId('lib-vis').locator('summary').click();
    await page.getByTestId('lib-vis-machine-alpha').waitFor();
    await page.getByTestId('lib-vis-compare-20261123T135716Z').click();
    await page.getByTestId('lib-vis-compare').waitFor();
    o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 grid: tick and untick post exactly one set op with the hash; covered cells; a conflict shows its reason', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    assert.equal(await page.getByTestId('lib-use-bindings').count(), 0);
    const app = page.getByTestId(`lib-cell-project:${PROJECT}-alpha`);
    assert.equal(await app.getAttribute('data-covered'), '1');
    assert.match(await app.innerText(), /via All projects/); assert.match(await app.innerText(), /loaded once/);
    assert.equal(await app.getByTestId('lib-place').getAttribute('title'), LOADED_ONCE);
    assert.equal(await page.getByTestId('lib-where-note').innerText(), LOADED_ONCE);
    assert.match(await page.getByTestId('lib-place-problems').innerText(), /app on beta: conflict \(exists and is not managed by Longhall\)/);
    const allBeta = page.getByTestId('lib-cell-all-beta').locator('input');
    assert.equal(await allBeta.getAttribute('aria-label'), 'All projects on beta: not ticked');
    assert.equal(await page.getByTestId(`lib-cell-project:${PROJECT}-beta`).locator('input').getAttribute('aria-label'), 'app on beta: ticked, conflict');
    await allBeta.click();
    assert.deepEqual(await posted(page, caught, B, 1), { expectHash: 'bh1', ops: [{ op: 'set', item: RN, target: { type: 'all' }, machine: 'beta', on: true }] });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-cell-all-beta"] input')?.checked === true);
    await page.getByTestId('lib-cell-all-alpha').locator('input').click();
    assert.deepEqual(await posted(page, caught, B, 2), { expectHash: 'bh2', ops: [{ op: 'set', item: RN, target: { type: 'all' }, machine: 'alpha', on: false }] });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-cell-all-alpha"] input')?.checked === false);
    await page.getByTestId(`lib-cell-project:${PROJECT}-beta`).locator('input').click();
    assert.deepEqual(await posted(page, caught, B, 3), { expectHash: 'bh3', ops: [{ op: 'set', item: RN, target: { type: 'project', project: PROJECT }, machine: 'beta', on: false }] });
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 project rows: add in each mode, switch the mode, remove a row', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-add-project').click();
    const form = page.getByTestId('lib-add-project-form');
    await form.getByText('Local link').waitFor();
    await page.getByTestId('lib-add-project-pick').waitFor();
    assert.match(await form.innerText(), /keeps it out of git/); assert.match(await form.innerText(), /Longhall never pushes/);
    assert.deepEqual(await page.getByTestId('lib-add-project-pick').locator('option').allInnerTexts(), ['Choose a project', 'docs (example.com/acme/docs)', 'web (example.com/acme/web)']);
    assert.equal(await page.getByTestId('lib-add-project-go').isDisabled(), true);
    await page.getByTestId('lib-add-project-pick').selectOption('example.com/acme/web');
    await page.getByTestId('lib-add-machine-alpha').check();
    await page.getByTestId('lib-add-project-go').click();
    assert.deepEqual(await posted(page, caught, B, 1), { expectHash: 'bh1', ops: [{ op: 'set', item: RN, target: { type: 'project', project: 'example.com/acme/web', mode: 'link' }, machine: 'alpha', on: true }] });
    await page.getByTestId('lib-cell-project:example.com/acme/web-alpha').waitFor();
    assert.equal(await page.getByTestId('lib-add-project-form').count(), 0);
    await page.getByTestId('lib-add-project').click();
    await page.getByTestId('lib-add-project-pick').selectOption('example.com/acme/docs');
    await page.getByTestId('lib-add-mode-repo').check();
    await page.getByTestId('lib-add-machine-alpha').check(); await page.getByTestId('lib-add-machine-beta').check();
    await page.getByTestId('lib-add-project-go').click();
    const docs = { type: 'project', project: 'example.com/acme/docs', mode: 'repo' };
    assert.deepEqual(await posted(page, caught, B, 2), { expectHash: 'bh2', ops: [{ op: 'set', item: RN, target: docs, machine: 'alpha', on: true }, { op: 'set', item: RN, target: docs, machine: 'beta', on: true }] });
    await page.getByTestId('lib-cell-project:example.com/acme/docs-beta').waitFor();
    assert.equal(await page.getByTestId('lib-mode-example.com/acme/docs').inputValue(), 'repo');
    await page.getByTestId('lib-mode-example.com/acme/web').selectOption('repo');
    assert.deepEqual(await posted(page, caught, B, 3), { expectHash: 'bh3', ops: [{ op: 'mode', item: RN, project: 'example.com/acme/web', mode: 'repo' }] });
    const webId = st.library.bindings.find(b => b.target.project === 'example.com/acme/web').id;
    await page.getByTestId('lib-row-remove-example.com/acme/web').click();
    assert.deepEqual(await posted(page, caught, B, 4), { expectHash: 'bh4', ops: [{ op: 'remove', id: webId }] });
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-cell-project:example.com/acme/web-alpha"]'));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 tools switch; a stale hash reloads with "Changed elsewhere, reloaded" and keeps the place; a refusal is shown at the grid', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-item-print').click();
    assert.equal(await page.getByTestId('lib-tool-claude').isDisabled(), true, 'the only tool cannot be switched off');
    assert.match(await page.getByTestId('lib-tool-claude').getAttribute('title'), /only tool/);
    await page.getByTestId('lib-item-release-notes').click();
    await page.getByTestId('lib-tool-codex').click();
    assert.deepEqual(await posted(page, caught, B, 1), { expectHash: 'bh1', ops: [{ op: 'tool', item: RN, tool: 'codex', on: false }] });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-tool-codex"]')?.getAttribute('aria-checked') === 'false');
    st.bindingsError = { status: 409, code: 'STALE', message: 'bindings.json changed since it was read: reload the library and make the change again' };
    await page.getByTestId('lib-cell-all-beta').locator('input').click();
    await page.getByTestId('lib-msg-grid').waitFor();
    assert.match(await page.getByTestId('lib-msg-grid').innerText(), /Changed elsewhere, reloaded/);
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'release-notes', 'the same item stays shown');
    st.bindingsError = { status: 400, code: 'BAD_OP', message: 'ops[0]: machine: one of alpha, beta, gamma' };
    await page.getByTestId('lib-cell-all-beta').locator('input').click();
    await page.getByTestId('lib-msg-grid').getByText('ops[0]: machine: one of alpha, beta, gamma').waitFor();
    await page.getByTestId('lib-cell-all-beta').locator('input').click();
    assert.equal((await posted(page, caught, B, 4)).expectHash, 'bh3', 'the next write uses the reloaded hash');
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-msg-grid"]'));
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 roles: untick and tick a role row of the table; role detail chips, Add skill (library and project), remove, a refusal', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    const inOps = page.getByTestId('lib-role-in-ops');
    assert.equal(await inOps.isChecked(), true);
    await inOps.click();
    assert.deepEqual(await posted(page, caught, RS, 1), { section: 'personal', role: 'ops', remove: ['private/release-notes'], expectHash: 'rh1' });
    await page.waitForFunction(() => { const e = document.querySelector('[data-testid="lib-role-in-ops"]'); return e && !e.checked && !e.disabled; });
    await inOps.click();
    assert.deepEqual(await posted(page, caught, RS, 2), { section: 'personal', role: 'ops', add: ['personal/release-notes'], expectHash: 'rh2' });
    await page.waitForFunction(() => { const e = document.querySelector('[data-testid="lib-role-in-ops"]'); return e && e.checked && !e.disabled; });
    await page.getByTestId('lib-kind').getByText('Roles 1').click();
    const acme = page.getByTestId('lib-role-skill-acme/code-review');
    await acme.waitFor();
    const cellState = id => page.getByTestId(id).getAttribute('data-state');
    assert.deepEqual([await cellState('lib-role-skill-acme/code-review-alpha'), await cellState('lib-role-skill-acme/code-review-beta')], ['on-machine', 'on-machine']);
    assert.equal(await page.getByTestId('lib-role-skill-acme/code-review-alpha').innerText(), 'global');
    assert.match(await page.getByTestId(`lib-role-skill-repo:${PROJECT}/app-guide`).innerText(), /in repository app/);
    assert.deepEqual([await cellState(`lib-role-skill-repo:${PROJECT}/app-guide-alpha`), await cellState(`lib-role-skill-repo:${PROJECT}/app-guide-beta`)], ['with-role', 'unavailable']);
    const opts = await page.getByTestId('lib-add-skill-pick').locator('option').allInnerTexts();
    assert.ok(opts.includes('Private / print') && opts.includes('Product (project) / stripe'), opts.join('|'));
    await page.getByTestId('lib-add-skill-pick').selectOption('personal/print');
    await page.getByTestId('lib-add-skill').click();
    assert.deepEqual(await posted(page, caught, RS, 3), { section: 'personal', role: 'ops', add: ['personal/print'], expectHash: 'rh3' });
    await page.getByTestId('lib-role-skill-personal/print').waitFor();
    assert.deepEqual([await cellState('lib-role-skill-personal/print-alpha'), await cellState('lib-role-skill-personal/print-beta')], ['with-role', 'with-role']);
    assert.equal(await page.getByTestId('lib-role-skill-personal/print-beta').innerText(), 'role');
    await page.getByTestId('lib-role-skill-remove-acme/code-review').click();
    assert.deepEqual(await posted(page, caught, RS, 4), { section: 'personal', role: 'ops', remove: ['acme/code-review'], expectHash: 'rh4' });
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-role-skill-acme/code-review"]'));
    st.roleError = { status: 400, code: 'BAD_REF', message: `skills: repo:example.com/acme/ghost/x: unknown project example.com/acme/ghost (not in the projects registry)` };
    await page.getByTestId('lib-add-skill-pick').selectOption('repo:p2/stripe');
    await page.getByTestId('lib-add-skill').click();
    await page.getByTestId('lib-msg-role-skills').getByText(/unknown project example.com\/acme\/ghost/).waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 Edit SKILL.md: files, save body with the hash, stale hash keeps the edit, discard guard and focus back', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-edit').click();
    const ed = page.getByTestId('lib-editor');
    await ed.waitFor();
    assert.equal(await page.getByTestId('lib-editor-file-longhall.json').count(), 0, 'longhall.json is not edited here');
    await page.getByTestId('lib-editor-file-logo.png').click();
    assert.match(await page.getByTestId('lib-editor-readonly').innerText(), /binary file, not editable here/);
    await page.getByTestId('lib-editor-file-SKILL.md').click();
    assert.equal(await page.getByTestId('lib-editor-save').isDisabled(), true);
    await page.getByTestId('lib-editor-text').fill('---\nname: release-notes\n---\n\nWrite better notes.\n');
    assert.match(await page.getByTestId('lib-editor-state').innerText(), /Changed: SKILL.md/);
    await page.getByTestId('lib-editor-save').click();
    const body = await posted(page, caught, '/api/armory/library/skill', 1);
    assert.deepEqual(body, { section: 'personal', name: 'release-notes', expectHash: 'sh1', files: [
      { path: 'SKILL.md', content: '---\nname: release-notes\n---\n\nWrite better notes.\n' }, { path: 'logo.png', content: 'iVBORw0KGgo=', encoding: 'base64' }, { path: 'template.md', content: '# Template\n' }] });
    await page.getByTestId('lib-edit-saved').waitFor();
    assert.match(await page.getByTestId('lib-edit-saved').innerText(), /committed b68be7d/);
    assert.equal(await page.getByTestId('lib-editor').count(), 0);
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-edit');
    st.skillStale = true;
    await page.getByTestId('lib-edit').click();
    await page.getByTestId('lib-editor-text').fill('my edit');
    await page.getByTestId('lib-editor-save').click();
    await page.getByTestId('lib-msg-editor').getByText(/Changed elsewhere, reloaded: your edits are kept/).waitFor();
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), 'my edit');
    await page.getByTestId('lib-editor-save').click();
    assert.equal((await posted(page, caught, '/api/armory/library/skill', 3)).expectHash, 'sh9');
    await page.getByTestId('lib-edit-saved').waitFor();
    await page.getByTestId('lib-edit').click();
    await page.getByTestId('lib-editor-text').fill('unsaved');
    await page.getByTestId('lib-editor-cancel').click();
    await page.getByRole('dialog').getByText('Discard the changes?').waitFor();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-editor"]'));
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-edit');
    assert.equal(writes(caught, '/api/armory/library/skill').length, 3, 'a discarded edit is not saved');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 pending: dot, chips, bar count, drawer; Deploy to all linked places with a failing machine', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-dot-release-notes').waitFor();
    assert.equal(await page.getByTestId('lib-dot-print').count(), 0);
    assert.equal(await page.getByTestId('lib-dot-handbook').count(), 0, 'a branch to prepare is not a deploy');
    assert.equal(await page.getByTestId('lib-status').innerText(), 'waiting for deploy');
    await page.getByTestId('lib-item-print').click();
    assert.equal(await page.getByTestId('lib-status').innerText(), 'up to date');
    assert.equal(await page.getByTestId('lib-deploy-count').innerText(), '3 changes waiting for deploy');
    { // 0.23.7: the bar sits above the three columns, the drawer opens under it
      const bar = await page.getByTestId('lib-deploybar').boundingBox(), detail = await page.getByTestId('lib-detail').boundingBox();
      assert.ok(bar.y + bar.height <= detail.y + 1, 'the deploy bar is above the columns');
    }
    await page.getByTestId('lib-deploy-review').click();
    {
      const bar = await page.getByTestId('lib-deploybar').boundingBox(), drawer = await page.getByTestId('lib-deploy-drawer').boundingBox(), detail = await page.getByTestId('lib-detail').boundingBox();
      assert.ok(bar.y < drawer.y && drawer.y + drawer.height <= detail.y + 1, 'the drawer is between the bar and the columns');
    }
    const dr = page.getByTestId('lib-deploy-drawer');
    assert.match(await page.getByTestId('lib-drawer-machine-alpha').innerText(), /add skill release-notes \(Claude Code\)[\s\S]*update skill release-notes \(Codex\)/);
    assert.match(await page.getByTestId('lib-drawer-machine-beta').innerText(), /update role ops/);
    assert.match(await page.getByTestId('lib-drawer-skipped').innerText(), /gamma: offline \(gamma is offline/);
    assert.match(await page.getByTestId('lib-drawer-branches').innerText(), /handbook -> app on alpha: library newer/);
    assert.match(await page.getByTestId('lib-drawer-note').innerText(), /Running sessions keep their role and skills until a restart/);
    assert.equal(await dr.getByText(OFFLINE_NOTE).count(), 1, 'the offline note is shown once');
    await page.getByTestId('lib-deploy-go').click();
    assert.deepEqual(await posted(page, caught, '/api/armory/library/deploy', 1), { confirm: true, expectHash: 'ph1' });
    const res = page.getByTestId('lib-deploy-results');
    await res.waitFor();
    const t = await res.innerText();
    assert.match(t, /Deployed with problems: 1 of 2 machines failed/); assert.match(t, /alpha: 2 changes applied/); assert.match(t, /beta: failed: EACCES: permission denied/); assert.match(t, /gamma: not deployed \(offline\)/);
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-dot-release-notes"]'));
    assert.match(await page.getByTestId('lib-deploy-count').innerText(), /Deployed with problems/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 deploy with a stale pending hash: the drawer shows the new list and asks again', async () => {
    const st = editState({ pendingNext: PENDING({ hash: 'ph2', count: 1, items: [PENDING().items[2]], keys: [PENDING().keys[0]] }) });
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-deploy-review').click();
    await page.getByTestId('lib-deploy-go').click();
    await page.getByTestId('lib-msg-deploy').getByText(/review it again/).waitFor();
    assert.equal(await page.getByTestId('lib-deploy-results').count(), 0);
    assert.equal(await page.getByTestId('lib-drawer-machine-alpha').count(), 0);
    assert.equal(await page.getByTestId('lib-deploy-count').innerText(), '1 change waiting for deploy');
    await page.getByTestId('lib-deploy-go').click();
    assert.deepEqual(await posted(page, caught, '/api/armory/library/deploy', 2), { confirm: true, expectHash: 'ph2' });
    await page.getByTestId('lib-deploy-results').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 repository: Prepare branch preview, confirm, instruction and Copy; Accept into library', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    if (engine === 'chromium') await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    await page.getByTestId('lib-item-handbook').click();
    const a = page.getByTestId('lib-repo-alpha');
    assert.equal(await a.getByTestId('lib-repo-state').innerText(), 'library newer');
    assert.match(await page.getByTestId('lib-repo-beta').innerText(), /changed in repo[\s\S]*working tree differs/);
    await a.getByTestId('lib-prepare').click();
    const pv = page.getByTestId('lib-prepare-preview');
    await pv.waitFor();
    assert.match(await pv.innerText(), /longhall\/library-20261123-abc123/); assert.match(await pv.innerText(), /handbook \(personal\): updated: changed SKILL.md/);
    assert.deepEqual(writes(caught, '/api/armory/library/repo/prepare'), [{ project: PROJECT, machine: 'alpha', skills: ['handbook'] }]);
    await page.getByTestId('lib-prepare-confirm').click();
    await page.getByTestId('lib-prepare-result').waitFor();
    assert.deepEqual(writes(caught, '/api/armory/library/repo/prepare')[1], { project: PROJECT, machine: 'alpha', skills: ['handbook'], branch: 'longhall/library-20261123-abc123', confirm: true }, 'the confirm names the previewed branch');
    assert.match(await page.getByTestId('lib-prepare-result').innerText(), /longhall\/library-20261123-abc123/, 'the branch prepared is the one the preview showed');
    assert.equal(await page.getByTestId('lib-prepare-instruction').innerText(), INSTRUCTION);
    assert.match(await page.getByTestId('lib-prepare-result').innerText(), /feedfacefeedface/);
    const copy = page.getByTestId('lib-prepare-copy');
    if (await copy.count()) {
      await copy.click();
      if (engine === 'chromium') { await copy.getByText('Copied').waitFor(); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), INSTRUCTION); }
    }
    await page.getByTestId('lib-repo-beta').getByTestId('lib-accept').click();
    await page.getByTestId('lib-accept-diff').waitFor();
    assert.equal(await page.getByTestId('lib-accept-diff').innerText(), 'From the library skill to the repository copy: changed SKILL.md; added extra.md.');
    await page.getByTestId('lib-accept-confirm').click();
    await page.getByTestId('lib-accept-done').waitFor();
    assert.match(await page.getByTestId('lib-accept-done').innerText(), /Accepted into personal. Committed as abc1234/);
    assert.deepEqual(writes(caught, '/api/armory/library/repo/accept'), [
      { project: PROJECT, machine: 'beta', name: 'handbook', section: 'personal', from: 'worktree' },
      { project: PROJECT, machine: 'beta', name: 'handbook', section: 'personal', from: 'worktree', confirm: true }]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 import: project folder, machine (replace), git with a licence warning and a refusal', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    const I = '/api/armory/library/import';
    await page.getByTestId('lib-import').click();
    const pop = page.getByTestId('lib-import-pop');
    assert.match(await pop.innerText(), /Import into Private/); assert.match(await pop.innerText(), /From a project folder, a machine or a catalog/);
    await page.getByTestId('lib-import-pick').selectOption({ label: 'stripe · Product on alpha (.claude/skills)' });
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-preview').waitFor();
    assert.deepEqual(writes(caught, I)[0], { from: { type: 'project', project: 'p2', machine: 'alpha', dir: 'claude', name: 'stripe' }, section: 'personal' });
    assert.match(await page.getByTestId('lib-import-summary').innerText(), /1 file, 73 B, hash e52e863f0123/);
    assert.match(await page.getByTestId('lib-import-licence').innerText(), /no licence file in the folder/);
    await page.getByTestId('lib-import-confirm').click();
    await page.getByTestId('lib-import-done').waitFor();
    assert.deepEqual(writes(caught, I)[1], { from: { type: 'project', project: 'p2', machine: 'alpha', dir: 'claude', name: 'stripe' }, section: 'personal', confirm: true });
    assert.equal(await page.getByTestId('lib-import-pop').count(), 0);
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'stripe', 'the imported skill is shown');
    await page.getByTestId('lib-import').click();
    await page.getByTestId('lib-import-source').getByText('Machine').click();
    await page.getByTestId('lib-import-pick').selectOption({ label: 'own-tool · Claude Code on beta' });
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-existing').waitFor();
    assert.match(await page.getByTestId('lib-import-existing').innerText(), /has a different own-tool: changed SKILL.md/);
    assert.match(await page.getByTestId('lib-import-refused').innerText(), /import it under another name, or replace it/);
    assert.equal(await page.getByTestId('lib-import-licence').count(), 0, 'MIT: no warning');
    assert.equal(await page.getByTestId('lib-import-confirm').isDisabled(), true);
    await page.getByTestId('lib-import-replace').check();
    await page.getByTestId('lib-import-confirm').click();
    await page.getByTestId('lib-import-done').waitFor();
    assert.deepEqual(writes(caught, I)[3], { from: { type: 'node', machine: 'beta', tool: 'claude', name: 'own-tool' }, section: 'personal', replace: true, confirm: true });
    await page.getByTestId('lib-import').click();
    await page.getByTestId('lib-import-source').getByText('Git repository').click();
    await page.getByTestId('lib-import-url').fill('https://example.com/acme/skills.git');
    await page.getByTestId('lib-import-path').fill('skills/release-tool');
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-licence').waitFor();
    assert.match(await page.getByTestId('lib-import-licence').innerText(), /LICENSE is not clearly MIT, Apache-2.0 or BSD/);
    assert.deepEqual(writes(caught, I)[4], { from: { type: 'git', url: 'https://example.com/acme/skills.git', path: 'skills/release-tool' }, section: 'personal' });
    await page.getByTestId('lib-import-url').fill('http://example.com/acme/skills.git');
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-msg-import').getByText('only https and ssh repository URLs are allowed: http:// is not allowed').waitFor();
    assert.equal(await page.getByTestId('lib-import-preview').count(), 0);
    await page.getByTestId('lib-import-cancel').click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-import');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 Connect to library: one preview (import + binding + next step), confirm, the skill is shown in its section', async () => {
    const st = editState();
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-project-Product').click();
    await page.getByTestId('lib-connect').click();
    await page.getByTestId('lib-connect-preview-go').click();
    await page.getByTestId('lib-connect-preview').waitFor();
    assert.deepEqual(writes(caught, '/api/armory/library/connect')[0], { project: 'p2', machine: 'alpha', name: 'stripe', section: 'personal', expectHash: 'bh1' });
    assert.match(await page.getByTestId('lib-connect-binding').innerText(), /personal\/stripe -> p2 \(in repo\) on alpha, Claude Code, Codex, Antigravity/);
    assert.match(await page.getByTestId('lib-connect-next').innerText(), /Prepare branch/);
    assert.match(await page.getByTestId('lib-connect-preview').innerText(), /no licence file/);
    await page.getByTestId('lib-connect-confirm').click();
    await page.getByTestId('lib-import-done').waitFor();
    assert.deepEqual(writes(caught, '/api/armory/library/connect')[1], { project: 'p2', machine: 'alpha', name: 'stripe', section: 'personal', expectHash: 'bh1', confirm: true });
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'stripe');
    assert.match(await page.getByTestId('lib-section-personal').getAttribute('class'), /cur/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 node mappings: editing that needs bindings.json is locked with the pointer; roles and SKILL.md stay editable', async () => {
    const { page, ctx, errors } = await open(browser, state({ pending: NO_PENDING() }));
    assert.match(await page.getByTestId('lib-use-bindings').innerText(), /press "Use bindings.json" above/);
    assert.equal(await page.getByTestId('lib-cell-all-beta').locator('input').isDisabled(), true);
    assert.equal(await page.getByTestId('lib-tool-claude').isDisabled(), true);
    assert.equal(await page.getByTestId(`lib-mode-${PROJECT}`).evaluate(e => e.tagName), 'SPAN', 'the mode is shown, not switchable');
    assert.equal(await page.getByTestId(`lib-row-remove-${PROJECT}`).count(), 0);
    assert.equal(await page.getByTestId('lib-edit').isDisabled(), false);
    await page.getByTestId('lib-project-Product').click();
    assert.equal(await page.getByTestId('lib-connect').isDisabled(), true);
    assert.equal(await page.getByTestId('lib-deploybar').count(), 0, 'nothing waits');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'W2 old Skills screen: with bindings.json it points to Library instead of the machine switches; with node mappings the switches stay', async () => {
    const overview = { ...OVERVIEW, nodes: [{ name: 'alpha', status: 'online', agentVersion: '0.23.0', protocol: 3, platform: 'darwin', available: true, reason: null, enrolled: true, enrolledAt: null, enrolledBy: null, tools: {} }] };
    const armoryDetail = { name: 'personal', kind: 'personal', skills: [{ name: 'release-notes', description: 'Write the release notes', hash: 'h1', tools: null, meta: null }], nodes: { alpha: { skills: ['release-notes'] } }, manifest: { nodes: ['alpha'] }, layers: [] };
    for (const [library, pointer] of [[EDIT(), true], [LIB(), false]]) {
      const { page, ctx, caught, errors } = await open(browser, state({ library, overview, armoryDetail }), {}, '#/armory/skills', 'armory-skills');
      await page.locator('[data-testid="skill-row"][data-skill="release-notes"] td').first().click();
      await page.getByTestId('skills-workbench').waitFor();
      if (pointer) {
        await page.getByTestId('skills-assigned-in-library').waitFor();
        assert.match(await page.getByTestId('skills-assigned-in-library').innerText(), /Assigned in Library/);
        assert.equal(await page.getByTestId('skill-map').count(), 0, 'no machine switch writes the node list');
        assert.equal(await page.getByTestId('skill-map-state').count(), 1);
      } else {
        await page.getByTestId('skill-map').first().waitFor();
        assert.equal(await page.getByTestId('skills-assigned-in-library').count(), 0);
      }
      assert.deepEqual(caught, []); assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  await step(engine, 'W2 Prepare branch refused because the name was taken: the hub text, Preview again, the new name is sent', async () => {
    const st = editState({ prepareRefuse: true });
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-item-handbook').click();
    await page.getByTestId('lib-repo-alpha').getByTestId('lib-prepare').click();
    await page.getByTestId('lib-prepare-preview').getByText('longhall/library-20261123-abc123').waitFor();
    await page.getByTestId('lib-prepare-confirm').click();
    const msg = page.getByTestId('lib-repo-alpha').getByTestId('lib-msg-repo:b_repo|alpha');
    await msg.waitFor();
    assert.equal((await msg.innerText()).trim(), 'the branch already exists: the branch longhall/library-20261123-abc123 already exists in ~/dev/app');
    assert.equal(await page.getByTestId('lib-prepare-result').count(), 0);
    await page.getByTestId('lib-prepare-again').click();
    await page.getByTestId('lib-prepare-preview').getByText('longhall/library-20261123-def456').waitFor();
    assert.equal(await page.getByTestId('lib-prepare-again').count(), 0, 'the message is gone with the new preview');
    await page.getByTestId('lib-prepare-confirm').click();
    await page.getByTestId('lib-prepare-result').waitFor();
    assert.deepEqual(writes(caught, '/api/armory/library/repo/prepare'), [
      { project: PROJECT, machine: 'alpha', skills: ['handbook'] },
      { project: PROJECT, machine: 'alpha', skills: ['handbook'], branch: 'longhall/library-20261123-abc123', confirm: true },
      { project: PROJECT, machine: 'alpha', skills: ['handbook'] },
      { project: PROJECT, machine: 'alpha', skills: ['handbook'], branch: 'longhall/library-20261123-def456', confirm: true }]);
    assert.match(await page.getByTestId('lib-prepare-result').innerText(), /longhall\/library-20261123-def456/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // P1-P3: quiet notes without binding ids, neutral tool chips, a refusal with an unknown code, a note on a loaded once place
  const NOTES_ID = 'b_1a2b3c4d';
  const REPO_NOTE = `bindings.json: b_repo (skill personal/handbook -> project ${PROJECT}): mode "repo" keeps the skill as files in the project repository: a deploy never writes it, Longhall prepares a branch to merge on request`;
  const GHOST_NOTE = `bindings.json: ${NOTES_ID} (skill personal/print -> project example.com/acme/ghost): unknown project (not in the projects registry) - nothing is delivered`;
  const HELD_NOTE = `project ${PROJECT}: print (Claude Code): Already delivered through All projects on that machine, so the project gets no second copy.`;
  const HAND = '~/dev/app/.claude/skills/release-notes is a folder made by hand with the same name: Longhall leaves it as it is';
  const notesState = () => {
    const st = editState();
    const l = st.library;
    l.bindingsFile.notes = [REPO_NOTE, GHOST_NOTE];
    // the hub's shape: the folder's notes and the row's one-line note
    l.projectPlaces[0] = { ...l.projectPlaces[0], note: HAND, places: [{ key: `project:${PROJECT}|.claude/skills/release-notes|main`, dir: '.claude/skills', worktree: 'main', path: '~/dev/app/.claude/skills/release-notes', state: 'skipped', reason: LOADED_ONCE, notes: [HAND] }] };
    l.bindings.push(bind('b_team2', 'acme', 'skill', 'code-review', ['alpha'], ALL, { type: 'project', project: PROJECT, mode: 'repo' }));
    l.sections[1].skills[0].bindings.push('b_team2');
    st.pending.nodes[0].notes = [REPO_NOTE, HELD_NOTE];
    st.pending.notes = [...st.pending.notes, GHOST_NOTE];
    st.deployNotes = [REPO_NOTE, GHOST_NOTE, HELD_NOTE];
    return st;
  };
  const noIds = async page => assert.doesNotMatch(await page.getByTestId('armory-library').innerText(), /\bb_\w+/, 'no binding id on the screen');

  await step(engine, 'notes: one line over the source notes, no binding ids anywhere, source notes not repeated in the drawer and the deploy result', async () => {
    const st = notesState();
    const { page, ctx, errors } = await open(browser, st);
    const sum = page.getByTestId('lib-source-notes-summary');
    assert.equal((await sum.innerText()).trim(), '2 notes');
    assert.equal(await page.getByTestId('lib-source-notes').evaluate(e => e.open), false, 'closed at first');
    await noIds(page);
    await sum.click();
    const notes = await page.getByTestId('lib-source-notes').innerText();
    assert.match(notes, /skill handbook -> app on alpha, beta: mode "repo" keeps the skill/);
    assert.match(notes, /skill print -> ghost: unknown project/);
    await noIds(page);
    await page.getByTestId('lib-deploy-review').click();
    const dr = page.getByTestId('lib-deploy-drawer');
    await dr.waitFor();
    const dt = await dr.innerText();
    assert.doesNotMatch(dt, /keeps the skill as files/, 'a source note is not repeated in the drawer');
    assert.doesNotMatch(dt, /unknown project/);
    assert.match(dt, /print \(Claude Code\): Already delivered through All projects/, 'a note about this deploy stays');
    await noIds(page);
    await page.getByTestId('lib-deploy-go').click();
    const res = page.getByTestId('lib-deploy-results');
    await res.waitFor();
    const rt = await res.innerText();
    assert.doesNotMatch(rt, /keeps the skill as files|unknown project/, 'nor in the deploy result');
    assert.match(rt, /Already delivered through All projects/);
    await noIds(page);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'a 409 with a code the panel does not know shows the hub text at the control; a note on a loaded once place is shown with it; tool chips are neutral', async () => {
    const st = notesState();
    const { page, ctx, caught, errors } = await open(browser, st);
    const pn = page.getByTestId('lib-place-notes');
    await pn.waitFor();
    assert.equal((await pn.innerText()).trim(), `app on alpha: ${HAND}`);
    assert.equal(await page.getByTestId(`lib-cell-project:${PROJECT}-alpha`).getAttribute('data-covered'), '1');
    assert.match(await page.getByTestId(`lib-cell-project:${PROJECT}-alpha`).innerText(), /loaded once/);
    st.bindingsError = { status: 409, code: 'ROLE_REFERENCES', message: 'personal/release-notes is used by the role ops (b_0a0b0c0d): remove it from the role first; nothing was removed' };
    await page.getByTestId(`lib-row-remove-${PROJECT}`).click();
    const m = page.getByTestId('lib-msg-grid');
    await m.waitFor();
    assert.equal((await m.innerText()).trim(), `personal/release-notes is used by the role ops (skill release-notes -> app on alpha, beta): remove it from the role first; nothing was removed`);
    assert.equal(await m.getAttribute('role'), 'alert');
    await page.getByTestId('lib-section-acme').click();
    await page.getByTestId('lib-item-code-review').click();
    const chip = page.getByTestId('lib-cell-dirs:~/dev/app/**-alpha').locator('.lib-tool');
    assert.equal((await chip.innerText()).trim(), 'Claude Code');
    const look = await chip.evaluate(e => { const c = getComputedStyle(e); return { bg: c.backgroundColor, color: c.color }; });
    const bad = await page.evaluate(() => { const e = document.createElement('span'); e.className = 'lib-chip bad'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; });
    assert.equal(look.bg, 'rgba(0, 0, 0, 0)', 'no tinted background');
    assert.notEqual(look.color, bad, 'not the conflict colour');
    assert.equal(writes(caught, B).length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  if (engine === 'chromium' && SHOTS) await step(engine, 'fix screenshots: source notes closed and open, directories row chip, loaded once note, dark and light', async () => {
    for (const theme of ['dark', 'light']) {
      const { page, ctx } = await open(browser, notesState(), { colorScheme: theme });
      await page.getByTestId('lib-place-notes').waitFor();
      await shot(page, 'fix', `${theme}-notes-closed-loaded-once`);
      await page.getByTestId('lib-source-notes-summary').click();
      await shot(page, 'fix', `${theme}-notes-open`);
      await page.getByTestId('lib-section-acme').click();
      await page.getByTestId('lib-item-code-review').click();
      await page.getByTestId('lib-cell-dirs:~/dev/app/**-alpha').locator('.lib-tool').waitFor();
      await shot(page, 'fix', `${theme}-directories-chip`);
      await ctx.close();
    }
  });

  await step(engine, 'W2 phone width with editing open: grid, repository places, drawer and import without sideways scroll', async () => {
    const { page, ctx, errors } = await open(browser, editState(), { viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
    let o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    await page.getByTestId('lib-add-project').click();
    await page.getByTestId('lib-add-project-form').getByText('Local link').waitFor();
    await page.getByTestId('lib-deploy-review').click();
    await page.getByTestId('lib-drawer-machine-alpha').waitFor();
    o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    await page.getByTestId('lib-item-handbook').click();
    await page.getByTestId('lib-repo-alpha').getByTestId('lib-prepare').click();
    await page.getByTestId('lib-prepare-confirm').click();
    await page.getByTestId('lib-prepare-instruction').waitFor();
    await page.getByTestId('lib-import').click();
    await page.getByTestId('lib-import-source').getByText('Git repository').click();
    await page.getByTestId('lib-import-url').fill('https://example.com/acme/skills.git');
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-licence').waitFor();
    o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  if (engine === 'chromium' && SHOTS) await step(engine, 'W2 screenshots', async () => {
    const w2 = async (page, name) => { const vp = page.viewportSize(); const h = await page.evaluate(() => { const p = document.querySelector('.page'); return p ? p.scrollHeight + 40 : innerHeight; });
      await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) }); await page.waitForTimeout(150); await page.screenshot({ path: join(SHOTS, `w2-${name}.png`) }); await page.setViewportSize(vp); };
    for (const [name, opts] of [['skill-desktop-dark', { colorScheme: 'dark' }], ['skill-desktop-light', { colorScheme: 'light' }], ['skill-phone', { colorScheme: 'light', viewport: { width: 390, height: 800 } }]]) {
      const { page, ctx } = await open(browser, editState(), opts);
      await page.getByTestId('lib-place-problems').waitFor();
      await page.getByTestId('lib-dot-release-notes').waitFor();
      await w2(page, name);
      await ctx.close();
    }
    const { page, ctx } = await open(browser, editState(), { colorScheme: 'dark' });
    await page.getByTestId('lib-kind').getByText('Roles 1').click();
    await page.getByTestId('lib-role-skills').waitFor();
    await w2(page, 'role');
    await page.getByTestId('lib-kind').getByText('Skills 3').click();
    await page.getByTestId('lib-edit').click();
    await page.getByTestId('lib-editor-text').fill('---\nname: release-notes\n---\n\nWrite better notes.\n');
    await page.screenshot({ path: join(SHOTS, 'w2-editor.png') });
    await page.getByTestId('lib-editor-cancel').click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.getByTestId('lib-import').click();
    await page.getByTestId('lib-import-source').getByText('Git repository').click();
    await page.getByTestId('lib-import-url').fill('https://example.com/acme/skills.git');
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-licence').waitFor();
    await w2(page, 'import-licence');
    await page.getByTestId('lib-import-cancel').click();
    await page.getByTestId('lib-deploy-review').click();
    await page.getByTestId('lib-drawer-machine-alpha').waitFor();
    await w2(page, 'deploy-drawer');
    await page.getByTestId('lib-deploy-review').click();
    await page.getByTestId('lib-item-handbook').click();
    await page.getByTestId('lib-repo-alpha').getByTestId('lib-prepare').click();
    await page.getByTestId('lib-prepare-confirm').click();
    await page.getByTestId('lib-prepare-instruction').waitFor();
    await w2(page, 'prepare-branch');
    await ctx.close();
  });

  if (engine === 'chromium' && SHOTS) await step(engine, 'screenshots: desktop dark and light, 390 px, skill and role', async () => {
    for (const [name, opts] of [['desktop-dark', { colorScheme: 'dark' }], ['desktop-light', { colorScheme: 'light' }], ['phone', { colorScheme: 'light', viewport: { width: 390, height: 800 } }]]) {
      const { page, ctx } = await open(browser, state(), opts);
      await page.getByTestId('lib-where').waitFor();
      await shot(page, engine, `${name}-skill`);
      await page.getByTestId('lib-kind').getByText('Roles 1').click();
      await page.getByTestId('lib-role-skills').waitFor();
      await shot(page, engine, `${name}-role`);
      await ctx.close();
    }
  });
  // ---------- C1 (0.23.3) ----------
  const c1shot = async (page, name) => {
    if (!SHOTS) return;
    const vp = page.viewportSize();
    const h = await page.evaluate(() => { const p = document.querySelector('.page'); return p ? p.scrollHeight + 40 : innerHeight; });
    await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, h) });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(SHOTS, `c1-${name}.png`) });
    await page.setViewportSize(vp);
  };

  await step(engine, 'C1 first load: a skeleton of the three columns, then the library', async () => {
    const st = c1State({ delay: { '/api/armory/library': 1200 } });
    const { page, ctx, errors } = await open(browser, st, { colorScheme: 'dark' }, '#/armory/library', 'lib-skeleton');
    assert.equal(await page.getByTestId('armory-library').count(), 0);
    assert.match(await page.getByTestId('lib-skeleton').innerText(), /Reading the library/);
    assert.equal(await page.getByTestId('lib-skeleton').locator('.lib-skel-bar').count() > 10, true);
    if (engine === 'chromium') await c1shot(page, 'skeleton');
    await page.getByTestId('armory-library').waitFor();
    assert.equal(await page.getByTestId('lib-skeleton').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 the screen is usable before the pending list arrives; its marks come later', async () => {
    const st = c1State({ delay: { '/api/armory/library': 300, '/api/armory/library/pending': 2500 } });
    const { page, ctx, errors } = await open(browser, st);
    assert.match(await page.getByTestId('lib-pending-checking').innerText(), /Checking for changes to deploy/);
    assert.equal(await page.getByTestId('lib-dot-release-notes').count(), 0);
    await page.getByTestId('lib-item-print').click();
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'print', 'another item opens while the pending list is read');
    assert.equal(await page.getByTestId('lib-pending-checking').count(), 1);
    await page.getByTestId('lib-dot-release-notes').waitFor({ timeout: 6000 });
    assert.equal(await page.getByTestId('lib-pending-checking').count(), 0);
    assert.equal(await page.getByTestId('lib-deploy-count').innerText(), '3 changes waiting for deploy');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 a grid tick flips at once (only that cell waits), no second library read; a refused write rolls back', async () => {
    const st = c1State({ delay: { [`POST ${B}`]: 900 } });
    const { page, ctx, caught, errors } = await open(browser, st);
    await page.getByTestId('lib-dot-release-notes').waitFor();
    const before = libGets(st).length;
    assert.equal(before, 1);
    const pendBefore = st.gets.filter(g => g.startsWith('/api/armory/library/pending')).length;
    await page.getByTestId('lib-cell-all-beta').locator('input').click();
    const beta = page.getByTestId('lib-cell-all-beta').locator('input');
    assert.equal(await beta.isChecked(), true, 'ticked at once');
    assert.equal(await beta.isDisabled(), true, 'this cell waits for its write');
    assert.equal(writes(caught, B).length <= 1, true);
    assert.equal(await page.getByTestId('lib-cell-all-alpha').locator('input').isDisabled(), false, 'other cells stay usable');
    assert.equal(await page.getByTestId('lib-tool-codex').isDisabled(), false, 'tool switches stay usable');
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-cell-all-beta"] input')?.disabled === false);
    assert.equal(await beta.isChecked(), true);
    assert.deepEqual(await posted(page, caught, B, 1), { expectHash: 'bh1', ops: [{ op: 'set', item: RN, target: { type: 'all' }, machine: 'beta', on: true }] });
    for (let i = 0; i < 40 && st.gets.filter(g => g.startsWith('/api/armory/library/pending')).length < pendBefore + 1; i++) await page.waitForTimeout(50);
    assert.equal(st.gets.filter(g => g.startsWith('/api/armory/library/pending')).length, pendBefore + 1, 'the pending list is read once after the write');
    assert.equal(libGets(st).length, before, 'the write answered with the library view: no second read');
    // two quick ticks queue: the second is sent with the hash the first one answered
    await page.getByTestId('lib-cell-all-alpha').locator('input').click();
    await page.getByTestId(`lib-cell-project:${PROJECT}-beta`).locator('input').click();
    assert.equal(await page.getByTestId('lib-cell-all-alpha').locator('input').isChecked(), false);
    assert.equal(await page.getByTestId(`lib-cell-project:${PROJECT}-beta`).locator('input').isChecked(), false);
    assert.deepEqual((await posted(page, caught, B, 3)).expectHash, 'bh3');
    assert.equal(writes(caught, B)[1].expectHash, 'bh2');
    await page.waitForFunction(() => !document.querySelector('[data-testid="armory-library"] .lib-saving'));
    // a refusal: the tick rolls back with the hub's message
    st.bindingsError = { status: 400, code: 'BAD_OP', message: 'ops[0]: machine: one of alpha, beta, gamma' };
    await beta.click();
    assert.equal(await beta.isChecked(), false, 'unticked at once');
    await page.getByTestId('lib-msg-grid').getByText('ops[0]: machine: one of alpha, beta, gamma').waitFor();
    assert.equal(await beta.isChecked(), true, 'rolled back');
    assert.equal(await beta.isDisabled(), false);
    assert.equal(libGets(st).length, before, 'still one library read');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 Refresh sends fresh=1 to the library and the pending list; the age of the view', async () => {
    const st = c1State();
    const { page, ctx, errors } = await open(browser, st);
    assert.equal(await page.getByTestId('lib-age').innerText(), 'as of 3 min ago');
    await page.getByTestId('lib-dot-release-notes').waitFor();
    st.library = { ...st.library, cachedAt: new Date().toISOString() };
    await page.getByTestId('armory-refresh').click();
    for (let i = 0; i < 60 && !(st.gets.includes('/api/armory/library?fresh=1') && st.gets.includes('/api/armory/library/pending?fresh=1')); i++) await page.waitForTimeout(50);
    assert.ok(st.gets.includes('/api/armory/library?fresh=1'), st.gets.join(' '));
    assert.ok(st.gets.includes('/api/armory/library/pending?fresh=1'), st.gets.join(' '));
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-age"]'));
    assert.equal(st.gets.filter(g => g.includes('refresh=1')).length, 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 role rows: global roles under All projects, project roles under their project, ticking posts the exact role-skills body', async () => {
    const st = c1State();
    const { page, ctx, caught, errors } = await open(browser, st);
    assert.equal(await page.getByTestId('lib-in-roles').count(), 0, 'the IN ROLES block is gone');
    assert.equal(await page.getByTestId('lib-add-role-pick').count(), 0);
    // row order: All projects, its roles, then each project row with its roles
    const order = await page.getByTestId('lib-where').locator('tbody tr').evaluateAll(trs => trs.map(t => t.getAttribute('data-row') || t.getAttribute('data-testid')));
    assert.deepEqual(order, ['all', 'lib-role-row-keeper', 'lib-role-row-ops', 'lib-role-row-reviewer', `project:${PROJECT}`, 'lib-role-row-app-release', `project:${WEBP}`, 'lib-role-row-web-dev']);
    assert.match(await page.getByTestId('lib-role-row-reviewer').innerText(), /role\s+reviewer[\s\S]*acme/, 'a role of another section shows its section');
    assert.doesNotMatch(await page.getByTestId('lib-role-row-ops').innerText(), /Private/, 'same section: no section chip');
    assert.equal(await page.getByTestId(`lib-cell-project:${WEBP}-alpha`).getAttribute('data-state'), 'covered', 'a project with roles only gets a row with empty cells');
    assert.equal(await page.getByTestId(`lib-mode-${WEBP}`).count(), 0, 'no mode for a row without bindings');
    assert.equal(await page.getByTestId('lib-role-in-ops').isChecked(), true);
    assert.equal(await page.getByTestId('lib-role-in-keeper').isChecked(), true);
    assert.equal(await page.getByTestId('lib-role-in-keeper').isDisabled(), true);
    assert.match(await page.getByTestId('lib-role-row-keeper').innerText(), /copy in role/);
    await page.getByTestId('lib-role-in-reviewer').click();
    assert.equal(await page.getByTestId('lib-role-in-reviewer').isChecked(), true, 'ticked at once');
    assert.deepEqual(await posted(page, caught, RS, 1), { section: 'acme', role: 'reviewer', add: ['personal/release-notes'], expectHash: 'rr1' });
    await page.getByTestId('lib-role-in-app-release').click();
    assert.deepEqual(await posted(page, caught, RS, 2), { section: 'personal', role: 'app-release', add: ['personal/release-notes'], expectHash: 'ar1' });
    await page.waitForFunction(() => { const e = document.querySelector('[data-testid="lib-role-in-app-release"]'); return e && e.checked && !e.disabled; });
    await page.getByTestId('lib-role-in-reviewer').click();
    assert.deepEqual(await posted(page, caught, RS, 3), { section: 'acme', role: 'reviewer', remove: ['personal/release-notes'], expectHash: 'rr2' });
    st.roleError = { status: 409, code: 'REFUSED', message: 'personal/app-release: the skills list is locked' };
    await page.getByTestId('lib-role-in-app-release').click();
    await page.getByTestId('lib-msg-roles').getByText('the skills list is locked', { exact: false }).waitFor();
    assert.equal(await page.getByTestId('lib-role-in-app-release').isChecked(), true, 'rolled back');
    assert.equal(libGets(st).length, 1, 'role writes answer with the library view');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 a role\'s Project: exact role-project body, the role moves under that project, the Roles list groups', async () => {
    const st = c1State();
    const { page, ctx, caught, errors } = await open(browser, st);
    if (engine === 'chromium') { for (const [n, o] of [['skill-desktop-dark', { colorScheme: 'dark' }], ['skill-desktop-light', { colorScheme: 'light' }]]) { const x = await open(browser, c1State(), o); await x.page.getByTestId('lib-dot-release-notes').waitFor(); await c1shot(x.page, n); await x.ctx.close(); } }
    await page.getByTestId('lib-kind').getByText('Roles 4').click();
    const groups = await page.getByTestId('lib-list').locator('.lib-group').allInnerTexts();
    assert.deepEqual(groups.map(g => g.trim().toLowerCase()), ['global', 'app', 'web']);
    await page.getByTestId('lib-item-ops').click();
    const sel = page.getByTestId('lib-role-project');
    await sel.locator('option', { hasText: 'web' }).first().waitFor({ state: 'attached' });
    assert.equal(await sel.inputValue(), '');
    assert.deepEqual(await sel.locator('option').allInnerTexts(), ['Global (no project)', 'app', 'docs', 'web']);
    assert.equal(await page.getByTestId('lib-role-project-help').innerText(), "A project role is listed under its project in every skill's table. It does not change where the role is delivered.");
    await sel.selectOption(PROJECT);
    assert.deepEqual(await posted(page, caught, RP, 1), { section: 'personal', role: 'ops', project: PROJECT, expectHash: 'rh1' });
    await page.waitForFunction(p => document.querySelector('[data-testid="lib-role-project"]')?.value === p && !document.querySelector('[data-testid="lib-role-project"]').disabled, PROJECT);
    if (engine === 'chromium') await c1shot(page, 'role-project');
    await page.getByTestId('lib-role-group-Global').waitFor();
    const rows = await page.getByTestId('lib-list').locator('.lib-group, .lib-row .n').allInnerTexts();
    assert.deepEqual(rows.map(t => t.trim().toLowerCase()), ['global', 'keeper', 'app', 'app-release', 'ops', 'web', 'web-dev']);
    await page.getByTestId('lib-kind').getByText('Skills 3').click();
    await page.getByTestId('lib-item-release-notes').click();
    const order = await page.getByTestId('lib-where').locator('tbody tr').evaluateAll(trs => trs.map(t => t.getAttribute('data-row') || t.getAttribute('data-testid')));
    assert.deepEqual(order, ['all', 'lib-role-row-keeper', 'lib-role-row-reviewer', `project:${PROJECT}`, 'lib-role-row-app-release', 'lib-role-row-ops', `project:${WEBP}`, 'lib-role-row-web-dev']);
    // back to global
    await page.getByTestId('lib-kind').getByText('Roles 4').click();
    await page.getByTestId('lib-item-ops').click();
    await page.getByTestId('lib-role-project').selectOption('');
    assert.deepEqual(await posted(page, caught, RP, 2), { section: 'personal', role: 'ops', project: null, expectHash: 'rh2' });
    assert.equal(libGets(st).length, 1);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 copies: actions per copy, Show differences, Take into the library, Replace (refused when tracked, then confirmed)', async () => {
    const st = c1State();
    const { page, ctx, caught, errors } = await open(browser, st, { colorScheme: 'dark' });
    await page.getByTestId('lib-dot-release-notes').waitFor();
    assert.equal(await page.getByTestId('lib-copies-help').innerText(), 'A folder in the project that Longhall did not write.');
    const a = page.getByTestId(CP('alpha-claude')), same = page.getByTestId(CP('beta-agents')), tracked = page.getByTestId(CP('beta-claude'));
    assert.match(await a.innerText(), /differs from library/);
    assert.equal(await a.getByTestId('lib-copy-diff').count(), 1); assert.equal(await a.getByTestId('lib-copy-take').count(), 1); assert.equal(await a.getByTestId('lib-copy-replace').count(), 1);
    assert.match(await same.innerText(), /same as library/);
    assert.equal(await same.getByTestId('lib-copy-diff').count(), 0); assert.equal(await same.getByTestId('lib-copy-take').count(), 0); assert.equal(await same.getByTestId('lib-copy-replace').count(), 1);
    // Show differences (0.23.4: in the large modal, unified view on demand)
    await a.getByTestId('lib-copy-diff').click();
    const dv = page.getByTestId('lib-copy-diffview');
    await dv.waitFor();
    assert.deepEqual(st.copyDiffQueries, [{ section: 'personal', name: 'release-notes', project: PROJECT, machine: 'alpha', dir: 'claude' }]);
    assert.match(await dv.getByTestId('lib-copy-diff-summary').innerText(), /3 files: 1 changed, 1 only in the copy/);
    assert.match(await dv.getByTestId('lib-copy-diff-truncated').innerText(), /Not every file is shown/);
    assert.equal(await dv.getByTestId('lib-copy-file-template.md').getAttribute('data-state'), 'same');
    assert.match(await dv.getByTestId('lib-copy-file-local.md').innerText(), /only in the copy/);
    await dv.getByTestId('lib-diff-mode').getByText('Unified').click();
    const ud = await dv.getByTestId('lib-copy-udiff').innerText();
    assert.match(ud, /^- Write the notes\.$/m); assert.match(ud, /^\+ Write the notes by hand\.$/m); assert.match(ud, /^  Keep them short\.$/m);
    if (engine === 'chromium') await c1shot(page, 'copies-diff');
    await dv.getByTestId('lib-copy-diff-close').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-copy-diffview"]'));
    // Take this version into the library
    await a.getByTestId('lib-copy-take').click();
    const tp = a.getByTestId('lib-copy-take-preview');
    await tp.waitFor();
    assert.equal(await a.getByTestId('lib-copy-take-change').innerText(), 'In the library skill: changed SKILL.md.');
    assert.equal(await a.getByTestId('lib-copy-take-warn').innerText(), 'Every place that gets this skill will receive this version at the next deploy.');
    assert.equal(await a.getByTestId('lib-copy-refused').count(), 0);
    const from = { type: 'project', project: PROJECT, machine: 'alpha', dir: 'claude', name: 'release-notes' };
    assert.deepEqual(writes(caught, IMP), [{ from, section: 'personal', replace: true }], 'the preview writes nothing');
    await a.getByTestId('lib-copy-take-confirm').click();
    await page.getByTestId('lib-copy-done').waitFor();
    assert.deepEqual(writes(caught, IMP)[1], { from, section: 'personal', replace: true, confirm: true });
    assert.match(await a.getByTestId('lib-copy-state').innerText(), /same as library/, 'the view the import answered with is shown');
    assert.equal(await a.getByTestId('lib-copy-take').count(), 0);
    // Replace: a tracked copy is refused with the hub's reason
    await tracked.getByTestId('lib-copy-replace').click();
    await tracked.getByTestId('lib-copy-refused').waitFor();
    assert.equal((await tracked.getByTestId('lib-copy-refused').innerText()).trim(), TRACKED);
    assert.equal(await tracked.getByTestId('lib-copy-replace-confirm').count(), 0);
    await tracked.getByTestId('lib-copy-cancel').click();
    // Replace: dry run, then confirm; the pending bar shows the change
    await a.getByTestId('lib-copy-replace').click();
    await a.getByTestId('lib-copy-replace-preview').waitFor();
    assert.equal(await a.getByTestId('lib-copy-replace-move').innerText(), `~/dev/app/.claude/skills/release-notes is moved to ${BACKUP} (never deleted).`);
    assert.match(await a.getByTestId('lib-copy-replace-binding').innerText(), /skill release-notes -> app \(local link\) on alpha/);
    assert.equal(await a.getByTestId('lib-copy-replace-next').innerText(), REPLACE_NEXT);
    const cb = { section: 'personal', name: 'release-notes', project: PROJECT, machine: 'alpha', dir: 'claude' };
    assert.deepEqual(writes(caught, CR).at(-1), { ...cb, expectHash: 'bh1' });
    await a.getByTestId('lib-copy-replace-confirm').click();
    await page.getByTestId('lib-copy-done').getByText(BACKUP, { exact: false }).waitFor();
    assert.deepEqual(writes(caught, CR).at(-1), { ...cb, confirm: true, expectHash: 'bh1' });
    assert.deepEqual(writes(caught, CR).map(b => b.machine), ['beta', 'alpha', 'alpha']);
    await page.getByTestId('lib-deploy-count').getByText('4 changes').waitFor();
    assert.equal(await page.getByTestId(CP('alpha-claude')).count(), 0, 'the copy is gone from the list');
    assert.equal(libGets(st).length, 1, 'every write answered with the library view');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 the old Skills screen reuses the source of the library view this page read', async () => {
    const overview = { ...OVERVIEW, nodes: [{ name: 'alpha', status: 'online', agentVersion: '0.23.0', protocol: 3, platform: 'darwin', available: true, reason: null, enrolled: true, enrolledAt: null, enrolledBy: null, tools: {} }] };
    const armoryDetail = { name: 'personal', kind: 'personal', skills: [{ name: 'release-notes', description: 'Write the release notes', hash: 'h1', tools: null, meta: null }], nodes: { alpha: { skills: ['release-notes'] } }, manifest: { nodes: ['alpha'] }, layers: [] };
    const st = c1State({ overview, armoryDetail });
    const { page, ctx, errors } = await open(browser, st);
    assert.equal(libGets(st).length, 1);
    await page.evaluate(() => { location.hash = '#/armory/skills'; });
    await page.getByTestId('armory-skills').waitFor();
    await page.locator('[data-testid="skill-row"][data-skill="release-notes"] td').first().click();
    await page.getByTestId('skills-assigned-in-library').waitFor();
    assert.equal(libGets(st).length, 1, 'no second read of the library view');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C1 phone width: role rows, the role project and the diff view without sideways scroll', async () => {
    const { page, ctx, errors } = await open(browser, c1State(), { viewport: { width: 390, height: 800 }, colorScheme: 'light' });
    await page.getByTestId('lib-role-row-reviewer').waitFor();
    let o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    if (engine === 'chromium') await c1shot(page, 'skill-390');
    await page.getByTestId(CP('alpha-claude')).getByTestId('lib-copy-diff').click();
    await page.getByTestId('lib-copy-diffview').waitFor();
    o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    await page.getByTestId('lib-copy-diff-close').click();
    await page.getByTestId('lib-kind').getByText('Roles 4').click();
    await page.getByTestId('lib-item-ops').click();
    await page.getByTestId('lib-role-project').waitFor();
    o = await noSideScroll(page);
    assert.ok(o.ok, `sideways scroll: ${o.wide.join(', ')}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });


  // ---------- C2 (0.23.4) ----------
  const C2SHOTS = process.env.LONGHALL_OFFLINE_SHOTS_C2 || SHOTS;
  const c2shot = async (page, name) => { if (C2SHOTS && engine === 'chromium') { mkdirSync(C2SHOTS, { recursive: true }); await page.waitForTimeout(150); await page.screenshot({ path: join(C2SHOTS, `c2-${name}.png`) }); } };
  const WIDE = { viewport: { width: 1440, height: 900 } }, PHONE = { viewport: { width: 390, height: 800 } };
  const copyDiffLong = () => { const d = COPY_DIFF(); d.files[0].library += `${LONG_LINE}\nend\n`; d.files[0].copy += `${LONG_LINE.replace('readable', 'readable too')}\nend\n`; return d; };

  await step(engine, 'C2 View files and the editor open in the large modal; Escape closes, the focus goes back; full screen at 390 px', async () => {
    const st = c2State();
    const { page, ctx, caught, errors } = await open(browser, st, { ...WIDE, colorScheme: 'dark' });
    await page.getByTestId('lib-files-view').click();
    const v = page.getByTestId('lib-viewer');
    await v.waitFor();
    let f = await modalFit(page, 'lib-viewer');
    assert.ok(f.width >= 1000, `viewer ${f.width} px wide`);
    assert.ok(f.height >= 800, `viewer ${f.height} px high`);
    assert.deepEqual(await v.locator('[data-testid^="lib-viewer-file-"]').evaluateAll(xs => xs.map(x => x.dataset.testid)),
      ['lib-viewer-file-SKILL.md', 'lib-viewer-file-logo.png', 'lib-viewer-file-longhall.json', 'lib-viewer-file-template.md']);
    assert.match(await page.getByTestId('lib-viewer-text').innerText(), /Write the notes\./);
    await page.getByTestId('lib-viewer-file-logo.png').click();
    assert.match(await page.getByTestId('lib-viewer-none').innerText(), /binary file, not shown/);
    await page.getByTestId('lib-viewer-file-template.md').click();
    assert.match(await page.getByTestId('lib-viewer-text').innerText(), /^# Template\n?$/);
    await c2shot(page, 'files-viewer');
    // Tab stays inside the dialog
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="lib-viewer"]')), true, 'the focus stays in the viewer');
    await page.getByTestId('lib-viewer-edit').click();
    const em = page.getByTestId('lib-editor-modal');
    await em.waitFor();
    f = await modalFit(page, 'lib-editor-modal');
    assert.ok(f.width >= 1000, `editor ${f.width} px wide`);
    assert.equal(await page.getByTestId('lib-editor-file-template.md').getAttribute('aria-current'), 'true', 'the editor opens on the file the viewer showed');
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), '# Template\n');
    await c2shot(page, 'editor');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-editor-modal"]'));
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-files-view');
    // with unsaved changes Escape asks first
    await page.getByTestId('lib-edit').click();
    await page.getByTestId('lib-editor-text').fill('changed');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').getByText('Discard the changes?').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.body.innerText.includes('Discard the changes?'));
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), 'changed', 'Escape on the question keeps the editor and the edit');
    await page.getByTestId('lib-editor-cancel').click();
    await page.getByRole('button', { name: 'Discard' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-editor-modal"]'));
    assert.deepEqual(writes(caught, '/api/armory/library/skill'), []);
    // phone: full screen
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByTestId('lib-files-view').click();
    await page.getByTestId('lib-viewer').waitFor();
    f = await modalFit(page, 'lib-viewer');
    assert.ok(Math.abs(f.width - 390) <= 1 && Math.abs(f.height - 800) <= 1 && f.left === 0 && f.top === 0, `full screen at 390 px: ${JSON.stringify(f)}`);
    assert.deepEqual(f.clipped, []);
    await page.getByTestId('lib-viewer-close').click();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C2 differences: side by side (library left, copy right), unified on demand, long lines wrap, nothing clipped', async () => {
    for (const [scheme, vp] of [['dark', WIDE], ['light', WIDE], ['light', PHONE]]) {
      const st = c2State({ copyDiff: copyDiffLong() });
      const { page, ctx, errors } = await open(browser, st, { ...vp, colorScheme: scheme });
      await page.getByTestId(CP('alpha-claude')).getByTestId('lib-copy-diff').click();
      const dv = page.getByTestId('lib-copy-diffview');
      await dv.waitFor();
      const phone = vp === PHONE;
      if (!phone) {
        assert.ok((await modalFit(page, 'lib-copy-diffview')).width >= 1000);
        assert.equal(await dv.getByTestId('lib-diff-mode').locator('[aria-pressed="true"]').innerText(), 'Side by side');
        const sbs = dv.getByTestId('lib-copy-sbs');
        assert.match(await sbs.locator('[role="columnheader"]').first().innerText(), /^Library version$/);
        assert.match(await sbs.locator('[role="columnheader"]').nth(1).innerText(), /^Copy in app on alpha, Claude Code folder$/);
        const pair = await sbs.locator('.lib-sbs-row').evaluateAll(rows => rows.map(r => [...r.querySelectorAll('[data-side]')].map(c => `${c.dataset.side}:${c.className.includes('d-del') ? '-' : c.className.includes('d-add') ? '+' : ' '}:${c.querySelector('.tx').textContent}`)).filter(x => x.length));
        assert.ok(pair.some(x => x[0] === 'library:-:Write the notes.' && x[1] === 'copy:+:Write the notes by hand.'), 'the changed line is paired, library left and copy right');
        assert.ok(pair.some(x => x[0] === 'library: :Keep them short.' && x[1] === 'copy: :Keep them short.'));
        const tall = await sbs.locator('.lib-sbs-cell.d-del .tx').filter({ hasText: 'long line readable:' }).evaluate(e => e.getBoundingClientRect().height);
        assert.ok(tall > 30, 'the long line wraps');
        await c2shot(page, `diff-side-by-side-${scheme}`);
      } else {
        assert.equal(await dv.getByTestId('lib-diff-mode').locator('[aria-pressed="true"]').innerText(), 'Unified', 'a phone starts unified');
        const f = await modalFit(page, 'lib-copy-diffview');
        assert.ok(Math.abs(f.width - 390) <= 1, 'full screen');
        await c2shot(page, 'diff-390');
        await dv.getByTestId('lib-diff-mode').getByText('Side by side').click();
      }
      let f = await modalFit(page, 'lib-copy-diffview');
      assert.deepEqual(f.clipped, [], 'nothing wider than its scroll container');
      assert.ok(f.bodyScroll <= 1, 'no sideways scroll in the dialog');
      await dv.getByTestId('lib-diff-mode').getByText(phone ? 'Unified' : 'Unified').click();
      await dv.getByTestId('lib-copy-udiff').waitFor();
      assert.match(await dv.getByTestId('lib-copy-udiff').innerText(), /^- Write the notes\.$/m);
      f = await modalFit(page, 'lib-copy-diffview');
      assert.deepEqual(f.clipped, []);
      assert.ok(f.bodyScroll <= 1);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('[data-testid="lib-copy-diffview"]'));
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  await step(engine, 'C2 copy rows: every row has its state label, the buttons stay inside the column', async () => {
    for (const width of [1440, 1240, 1100, 390]) {
      const { page, ctx, errors } = await open(browser, c2State(), { viewport: { width, height: 900 } });
      await page.getByTestId('lib-copies').waitFor();
      const rows = await page.getByTestId('lib-copies').locator(':scope > li').evaluateAll(lis => lis.map(li => {
        const r = li.getBoundingClientRect(), col = document.querySelector('[data-testid="lib-detail"]').getBoundingClientRect();
        const outside = [...li.querySelectorAll('button')].filter(b => { const x = b.getBoundingClientRect(); return x.right > r.right + 1 || x.left < r.left - 1; }).length;
        return { width: Math.round(col.width), state: li.querySelector('[data-testid="lib-copy-state"]')?.textContent || '', outside, inCol: r.right <= col.right + 1 && r.left >= col.left - 1, remove: !!li.querySelector('[data-testid="lib-copy-remove"]') };
      }));
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map(r => r.state), ['differs from library', 'same as library', 'differs from library'], `labels at ${width}`);
      assert.ok(rows.every(r => r.outside === 0 && r.inCol && r.remove), `buttons inside at ${width}: ${JSON.stringify(rows)}`);
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });

  await step(engine, 'C2 Remove from this project: dry run dialogs (untracked, tracked with the commit option), exact bodies, MANAGED refusal', async () => {
    const st = c2State();
    const { page, ctx, caught, errors } = await open(browser, st, WIDE);
    const a = page.getByTestId(CP('alpha-claude'));
    const dry = { project: PROJECT, skill: 'release-notes', node: 'alpha', dir: 'claude' };
    await a.getByTestId('lib-copy-remove').click();
    const dlg = page.getByTestId('lib-copy-remove-dialog');
    await dlg.waitFor();
    assert.deepEqual(writes(caught, RM), [dry]);
    assert.match(await dlg.innerText(), /Remove release-notes from app on alpha\?/);
    assert.deepEqual(await dlg.getByTestId('lib-copy-remove-line').allInnerTexts(), [
      'Folder: ~/dev/app/.claude/skills/release-notes on alpha, 2 files.',
      'It is first copied to ~/.local/state/longhall/backups/project-skills/20261124T120000Z/release-notes, then removed.',
      'The checkout is on the branch main.']);
    assert.equal(await dlg.getByTestId('lib-copy-remove-tracked').count(), 0);
    assert.equal(await dlg.getByTestId('lib-copy-remove-commit').count(), 0);
    assert.equal(await dlg.getByTestId('lib-copy-remove-dirty').count(), 0);
    await dlg.getByTestId('lib-copy-remove-confirm').click();
    await page.getByTestId('lib-copy-done').waitFor();
    assert.deepEqual(writes(caught, RM)[1], { ...dry, confirm: true });
    assert.match(await page.getByTestId('lib-copy-done').innerText(), /release-notes was removed from app on alpha\. A copy is kept in .*removed ~\/dev\/app\/\.claude\/skills\/release-notes on alpha/);
    await page.waitForFunction(id => !document.querySelector(`[data-testid="${id}"]`), CP('alpha-claude'));
    for (let i = 0; i < 100 && !libGets(st).some(g => g.includes('fresh=1')); i++) await page.waitForTimeout(50);
    assert.ok(libGets(st).some(g => g.includes('fresh=1')), 'the library is read again, fresh');
    // tracked: the warning, the commit option, other uncommitted changes
    const t = page.getByTestId(CP('beta-claude'));
    await t.getByTestId('lib-copy-remove').click();
    await dlg.waitFor();
    assert.equal((await dlg.getByTestId('lib-copy-remove-tracked').innerText()).trim(), 'This folder is tracked in git: the removal will show in git status of that checkout.');
    assert.match(await dlg.getByTestId('lib-copy-remove-dirty').innerText(), /other uncommitted changes/);
    assert.match(await dlg.innerText(), /Commit the removal there \(local commit, no push\)/);
    await dlg.getByTestId('lib-copy-remove-commit').check();
    await c2shot(page, 'remove-tracked');
    await dlg.getByTestId('lib-copy-remove-confirm').click();
    await page.getByTestId('lib-copy-done').getByText(/Committed locally as 9f8e7d6c5b4a/).waitFor();
    assert.deepEqual(writes(caught, RM).slice(2), [{ project: PROJECT, skill: 'release-notes', node: 'beta', dir: 'claude' }, { project: PROJECT, skill: 'release-notes', node: 'beta', dir: 'claude', confirm: true, commit: true }]);
    // delivered by Longhall: the hub refuses with MANAGED, its message is shown at the row
    const m = page.getByTestId(CP('beta-agents'));
    await m.getByTestId('lib-copy-remove').click();
    await m.getByTestId('lib-copy-msg').getByText('delivered by Longhall: untick the project in Where it goes instead').waitFor();
    assert.equal(await page.getByTestId('lib-copy-remove-dialog').count(), 0);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C2 Built-in: the group, role detail, View prompt, Customize (exact body, the layer in Private), Customize this skill, a local addition', async () => {
    const st = c2State();
    const { page, ctx, caught, errors } = await open(browser, st, WIDE);
    const nav = page.getByLabel('Library sections');
    assert.match(await nav.innerText(), /Built-in/i);
    await page.getByTestId('lib-builtin-jarl').click();
    const d = page.getByTestId('lib-builtin-detail');
    await d.waitFor();
    assert.equal(await page.getByTestId('lib-builtin-intro').locator('p').innerText(), 'Built-in roles ship with Longhall and are replaced by every update. Your changes live in a role of the same name in your Private section that extends the built-in one.');
    assert.match(await page.getByTestId('lib-builtin-settings').innerText(), /opus[\s\S]*high/);
    assert.equal(await page.getByTestId('lib-builtin-versions').innerText(), 'The same version on alpha, beta.');
    assert.equal(await page.getByTestId('lib-builtin-layer').count(), 0);
    assert.equal(await page.getByTestId('lib-builtin-skill-customize-orders').count(), 0, 'no layer: no skill to customize yet');
    await c2shot(page, 'builtin-role');
    // View prompt: the large viewer, read from a machine
    await page.getByTestId('lib-builtin-prompt').click();
    await page.getByTestId('lib-viewer-text').getByText('BUILTIN jarl ROLE.md from alpha').waitFor();
    assert.ok((await modalFit(page, 'lib-viewer')).width >= 1000);
    assert.equal(await page.getByTestId('lib-viewer-edit').count(), 0, 'built-in files are not edited in place');
    await page.getByTestId('lib-viewer-file-skills/orders/reference.md').click();
    await page.getByTestId('lib-viewer-text').getByText('BUILTIN jarl skills/orders/reference.md from alpha').waitFor();
    assert.deepEqual(st.builtinReads.map(q => q.path), ['ROLE.md', 'skills/orders/reference.md']);
    await page.keyboard.press('Escape');
    await page.getByTestId('lib-builtin-skill-view-handoff').click();
    await page.getByTestId('lib-viewer-text').getByText('BUILTIN jarl skills/handoff/SKILL.md from alpha').waitFor();
    await page.keyboard.press('Escape');
    // Customize
    await page.getByTestId('lib-builtin-customize').click();
    await page.getByTestId('lib-builtin-layer').waitFor();
    assert.deepEqual(writes(caught, BC), [{ role: 'jarl', expectHash: 'bh1' }]);
    assert.match(await page.getByTestId('lib-builtin-layer-line').innerText(), /Your layer: jarl in Private, added after the base prompt/);
    // Customize this skill: copied into the layer, opened in the editor through the role routes
    await page.getByTestId('lib-builtin-skill-customize-orders').click();
    await page.getByTestId('lib-editor-modal').waitFor();
    assert.deepEqual(writes(caught, BSC), [{ role: 'jarl', skill: 'orders', machine: 'alpha', expectHash: 'jas1' }]);
    assert.equal(await page.getByTestId('lib-editor-file-skills/orders/SKILL.md').getAttribute('aria-current'), 'true');
    await page.getByTestId('lib-editor-text').fill('My orders procedure.\n');
    await page.getByTestId('lib-editor-save').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="lib-editor-modal"]'));
    assert.deepEqual(writes(caught, RF), [{ section: 'personal', role: 'jarl', files: [{ path: 'skills/orders/SKILL.md', content: 'My orders procedure.\n' }], expectHash: 'jaf2' }]);
    await page.getByTestId('lib-builtin-skill-orders').getByText('customized in your layer').waitFor();
    // a local addition: view, then edit and save
    await page.getByTestId('lib-builtin-overlay-view-beta').click();
    await page.getByTestId('lib-viewer-text').getByText('On beta: check the backups.').waitFor();
    assert.match(await page.getByTestId('lib-viewer').innerText(), /Local addition on beta: appended last to the role text on that machine only\./);
    await page.getByTestId('lib-viewer-edit').click();
    await page.getByTestId('lib-editor-text').fill('On beta: check the backups twice.\n');
    await page.getByTestId('lib-editor-save').click();
    await page.getByTestId('lib-builtin-overlay-saved').waitFor();
    assert.deepEqual(writes(caught, ROV), [{ role: 'jarl', machine: 'beta', text: 'On beta: check the backups twice.\n', expectHash: 'o1' }]);
    assert.match(await page.getByTestId('lib-builtin-overlay-saved').innerText(), /Saved the local addition on beta; the previous text is kept in/);
    // alpha has none: Add opens an empty editor
    await page.getByTestId('lib-builtin-overlay-edit-alpha').click();
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), '');
    await page.getByTestId('lib-editor-cancel').click();
    // Open your layer: the role in Private, with the line back to the built-in role
    await page.getByTestId('lib-builtin-layer').click();
    await page.getByTestId('lib-role-extends').waitFor();
    assert.match(await page.getByTestId('lib-role-extends').innerText(), /Extends the built-in role\s+jarl/);
    assert.equal(await page.getByTestId('lib-section-personal').getAttribute('aria-current'), 'true');
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'C2 role prompt: Edit prompt in the large editor, Replace the base prompt, settings, own skills, exact bodies', async () => {
    const st = c2State();
    const { page, ctx, caught, errors } = await open(browser, st, WIDE);
    await page.getByTestId('lib-kind').getByText(/^Roles/).click();
    await page.getByTestId('lib-item-builder').click();
    await page.getByTestId('lib-role-extends-link').waitFor();
    const sw = page.getByTestId('lib-role-replace-prompt');
    await page.getByTestId('lib-role-settings').waitFor();
    assert.equal(await sw.isChecked(), false);
    assert.equal(await page.getByTestId('lib-role-replace-help').innerText(), 'Off: your text is added after the built-in prompt. On: only your text is used; the built-in skills, agents and hooks still apply.');
    await sw.click();
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-role-replace-prompt"]')?.checked && !document.querySelector('[data-testid="lib-role-replace-prompt"]')?.disabled);
    assert.deepEqual(writes(caught, RSET), [{ section: 'personal', role: 'builder', set: { replacePrompt: true }, expectHash: 'bl1' }]);
    await c2shot(page, 'role-replace-switch');
    // Edit prompt
    await page.getByTestId('lib-role-edit-prompt').click();
    await page.getByTestId('lib-editor-modal').waitFor();
    assert.ok((await modalFit(page, 'lib-editor-modal')).width >= 1000);
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), 'Builder additions.\n');
    assert.equal(await page.getByTestId('lib-editor-file-longhall.json').count(), 0, 'longhall.json is changed through the settings');
    await page.getByTestId('lib-editor-text').fill('Only this text.\n');
    await c2shot(page, 'role-prompt-editor');
    await page.getByTestId('lib-editor-save').click();
    await page.getByTestId('lib-role-saved').waitFor();
    assert.deepEqual(writes(caught, RF), [{ section: 'personal', role: 'builder', files: [{ path: 'ROLE.md', content: 'Only this text.\n' }], expectHash: 'bf1' }]);
    assert.match(await page.getByTestId('lib-role-saved').innerText(), /committed c2c2c2c/);
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'lib-role-edit-prompt');
    // settings: model and effort (an empty field removes the key)
    await page.getByTestId('lib-role-model').selectOption('fable');
    await page.getByTestId('lib-role-effort').selectOption('max');
    await page.getByTestId('lib-role-title').fill('Builder of one order');
    await page.getByTestId('lib-role-settings-save').click();
    await posted(page, caught, RSET, 2);
    assert.deepEqual(writes(caught, RSET)[1], { section: 'personal', role: 'builder', set: { title: 'Builder of one order', model: 'fable', effort: 'max' }, expectHash: 'bl2' });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-role-settings-save"]')?.disabled);
    await page.getByTestId('lib-role-model').selectOption('');
    await page.getByTestId('lib-role-settings-save').click();
    assert.deepEqual(await posted(page, caught, RSET, 3), { section: 'personal', role: 'builder', set: { model: null }, expectHash: 'bl3' });
    // the skills the role carries itself
    await page.getByTestId('lib-role-own-view-notes').click();
    await page.getByTestId('lib-viewer-text').getByText('Own skill.').waitFor();
    await page.getByTestId('lib-viewer-edit').click();
    assert.equal(await page.getByTestId('lib-editor-file-skills/notes/SKILL.md').getAttribute('aria-current'), 'true');
    await page.getByTestId('lib-editor-cancel').click();
    // the link to the built-in entry
    await page.getByTestId('lib-role-extends-link').click();
    await page.getByTestId('lib-builtin-detail').waitFor();
    assert.match(await page.getByTestId('lib-builtin-versions').innerText(), /^Different versions: alpha bb22bb22, beta cc33cc33\./);
    assert.match(await page.getByTestId('lib-builtin-layer-line').innerText(), /replacing the base prompt/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  // ---------- C3 (0.23.5): SKILLS IN THIS ROLE as one table ----------
  const C3SHOTS = process.env.LONGHALL_OFFLINE_SHOTS_C3 || SHOTS;
  for (const [vpName, opts] of [['desktop', { colorScheme: 'light' }], ['390', { colorScheme: 'light', viewport: { width: 390, height: 800 } }]]) {
    await step(engine, `C3 role skills table (${vpName}): a column per machine, cell states, legend, remove on the first line${vpName === '390' ? ', no sideways page scroll' : ''}`, async () => {
      const { page, ctx, errors } = await open(browser, editState(), opts);
      await page.getByTestId('lib-kind').getByText('Roles 1').click();
      const table = page.getByTestId('lib-role-skills');
      await table.waitFor();
      const heads = await table.locator('thead th:not(:first-child):not(:last-child)').allInnerTexts();
      assert.deepEqual(heads.map(x => x.trim()), ['alpha', 'beta']);
      const st = async (key, m) => [await page.getByTestId(`lib-role-skill-${key}-${m}`).getAttribute('data-state'), await page.getByTestId(`lib-role-skill-${key}-${m}`).innerText()];
      // global on both machines, global on alpha only, only with the role, a repository skill without a checkout on beta
      assert.deepEqual([await st('acme/code-review', 'alpha'), await st('acme/code-review', 'beta')], [['on-machine', 'global'], ['on-machine', 'global']]);
      assert.deepEqual([await st('private/release-notes', 'alpha'), await st('private/release-notes', 'beta')], [['on-machine', 'global'], ['with-role', 'role']]);
      assert.deepEqual([await st(`repo:${PROJECT}/app-guide`, 'alpha'), await st(`repo:${PROJECT}/app-guide`, 'beta')], [['with-role', 'role'], ['unavailable', 'not available']]);
      assert.match(await page.getByTestId('lib-role-skill-private/release-notes-beta').locator('[title]').getAttribute('title'), /only sessions with this role get it/);
      assert.match(await page.getByTestId('lib-role-skill-private/release-notes-alpha').locator('[title]').getAttribute('title'), /role adds nothing/);
      assert.equal(await page.getByTestId('lib-role-skills-legend').innerText(), 'Global: every session on that machine already has this skill, the role adds nothing. Role: only sessions with this role get it there.');
      assert.equal(await page.getByTestId('lib-role-skills-unbound').count(), 0);
      // the remove button sits on the first line of every row, next to the skill name
      const rows = table.locator('tbody tr');
      assert.equal(await rows.count(), 3);
      for (let i = 0; i < 3; i++) {
        const row = rows.nth(i);
        const name = await row.locator('code').boundingBox();
        const x = await row.locator('button.lib-x').boundingBox();
        assert.ok(x && name && Math.abs((x.y + x.height / 2) - (name.y + name.height / 2)) <= 6, `row ${i}: remove at ${x?.y}, name at ${name?.y}`);
      }
      if (vpName === '390') {
        const side = await noSideScroll(page);
        assert.ok(side.ok, side.wide.join(', '));
        const box = await table.boundingBox();
        assert.ok(box && box.x >= 0 && box.x + box.width <= 391, 'the table stays inside the screen and scrolls in its own container');
      }
      if (C3SHOTS && engine === 'chromium') {
        mkdirSync(C3SHOTS, { recursive: true });
        await page.getByTestId('lib-role-skills-block').scrollIntoViewIfNeeded();
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(C3SHOTS, `c3-role-skills-${vpName}.png`) });
      }
      assert.deepEqual(errors, []);
      await ctx.close();
    });
  }

  await step(engine, 'C3 role skills table: a role bound nowhere lists every machine with a note', async () => {
    const st = editState();
    st.library.sections[0].roles[0].bindings = [];
    const { page, ctx, errors } = await open(browser, st);
    await page.getByTestId('lib-kind').getByText('Roles 1').click();
    await page.getByTestId('lib-role-skills').waitFor();
    assert.match(await page.getByTestId('lib-role-skills-unbound').innerText(), /not delivered to any machine yet/);
    assert.deepEqual((await page.getByTestId('lib-role-skills').locator('thead th:not(:first-child):not(:last-child)').allInnerTexts()).map(x => x.trim()), ['alpha', 'beta']);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Deploy: changes the automatic deploy takes are "on the way" without a call to act; only the others count and ask for a click (0.23.13)', async () => {
    const it = (item, action, auto) => ({ item, action, tool: null, kind: item.startsWith('dir:') ? 'dir' : 'skill', ...(auto ? { auto: true } : {}) });
    const autoDeploy = { enabled: true, changedAt: '2026-11-23T12:00:00.000Z', changedBy: 'web:e2e', intervalSec: 120, last: [] };
    const pend = nodes => ({ nodes, total: nodes.reduce((a, x) => a + x.count, 0), autoTotal: nodes.reduce((a, x) => a + x.auto, 0), autoDeploy: { enabled: true, intervalSec: 120 }, at: new Date().toISOString() });
    // every pending change is taken by the automatic deploy
    const st = state({ autoDeploy, pendingDeploy: pend([{ node: 'alpha', count: 1, auto: 1, items: [it('dir:roles/reviewer', 'update', true)] }, { node: 'beta', count: 2, auto: 2, items: [it('dir:roles/reviewer', 'update', true), it('skill:release-notes', 'create', true)] }]) });
    const { page, ctx, errors } = await open(browser, st, {}, '#/armory/deploy', 'auto-deploy-toggle');
    await page.getByTestId('undeployed-auto').first().waitFor();
    assert.equal(await page.getByTestId('undeployed-auto').count(), 2);
    assert.equal(await page.getByTestId('undeployed').count(), 0, 'no box that asks for a deploy');
    const line = (await page.locator('[data-testid="undeployed-auto"][data-node="beta"]').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(line, /beta: 2 changes on the way, no click needed/);
    assert.match(line, /update dir:roles\/reviewer, create skill:release-notes/);
    assert.match(line, /Deployed automatically 2 to 4 minutes after the last edit\./);
    assert.equal(await page.getByRole('button', { name: /^Deploy/ }).count(), 0, 'no Deploy button while nothing waits for a click');
    assert.equal(await page.getByTestId('tab-count-deploy').count(), 0, 'the tab shows no count');
    assert.equal(await page.getByTestId('deploy-nothing-for-you').count(), 1);
    assert.match((await page.getByTestId('auto-deploy-toggle').locator('xpath=ancestor::label').innerText()).replace(/\s+/g, ' '), /2 to 4 minutes after the last edit/);
    assert.deepEqual(errors, []);
    await ctx.close();
    // one machine has a change that needs the click too
    const st2 = state({ autoDeploy, pendingDeploy: pend([{ node: 'alpha', count: 3, auto: 1, items: [it('claudeMd', 'update'), it('settings', 'update'), it('skill:release-notes', 'update', true)] }, { node: 'beta', count: 1, auto: 1, items: [it('skill:release-notes', 'update', true)] }]) });
    const o2 = await open(browser, st2, {}, '#/armory/deploy', 'auto-deploy-toggle');
    await o2.page.getByTestId('undeployed').waitFor();
    assert.equal((await o2.page.getByTestId('tab-count-deploy').innerText()).trim(), '2', 'only the changes that need a click are counted');
    const box = (await o2.page.locator('[data-testid="undeployed"][data-node="alpha"] > .row').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(box, /alpha: 2 changes not deployed \(update claudeMd, update settings\)/);
    assert.match((await o2.page.getByTestId('undeployed-auto-part').innerText()).replace(/\s+/g, ' ').trim(), /^1 more is deployed automatically 2 to 4 minutes after the last edit \(update skill:release-notes\)\.$/);
    assert.equal(await o2.page.locator('[data-testid="undeployed-auto"][data-node="beta"]').count(), 1);
    assert.equal(await o2.page.getByTestId('deploy-nothing-for-you').count(), 0);
    if (SHOTS && engine === 'chromium') await shot(o2.page, engine, 'deploy-auto-mixed');
    assert.deepEqual(o2.errors, []);
    await o2.ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
