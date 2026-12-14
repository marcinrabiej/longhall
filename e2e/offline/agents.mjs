// Offline panel test of the Agents tab of Armory > Library (0.27.0): custom subagents as the third library item next to
// skills and roles. No hub, no agent: the built panel (web/dist) with a made-up library answered by this script, which
// records every POST body. Headless in Chromium and WebKit with their own profiles.
//
//   cd web && npm run build && cd ../e2e && node offline/agents.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js LONGHALL_OFFLINE_BROWSERS=chromium node offline/agents.mjs
//
// Covers: the Agents tab and its count in a section; the agent detail (description, the error box of an agent that cannot
// be delivered); HOW EACH TOOL SEES IT (three tools, an Antigravity error); Edit AGENT.md and save (exact body, a STALE
// answer keeps the edits); All projects for a machine and a tool in WHERE IT GOES post bindings ops with kind "agent";
// a project folder with agents only lists them without the Skills / Agents tabs, one with skills and agents shows both;
// Connect to library from a project agent and Import from a project folder on the Agents tab (exact bodies); no console
// errors; no sideways scroll at 390 px.
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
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
const clone = x => JSON.parse(JSON.stringify(x));
const err = (status, code, message, data) => [status, { error: { code, message, ...(data ? { data } : {}) } }];
const ok = (places = 4) => ({ ok: true, places, count: 0, differences: [] });
const bind = (id, section, kind, name, machines, tools = ALL, target = { type: 'all' }) => ({ id, item: { section, kind, name }, target, machines, tools });
const PRODUCT = 'p2', WEBP = 'example.com/acme/web';
const AG = { section: 'personal', kind: 'agent', name: 'ai-code-reviewer' };
const RESERVED = 'self is a built-in Antigravity agent name: rename the agent to deliver it to Antigravity';

const LIB = () => ({
  sections: [
    { id: 'personal', title: 'Private', kind: 'private', node: 'alpha', path: '~/dev/armory', errors: [], roles: [], skills: [
      { name: 'release-notes', description: 'Write the release notes', hash: 'h1', files: 1, bindings: [], copies: [] },
    ], agents: [
      { name: 'ai-code-reviewer', description: 'Reviews a diff for bugs and style', hash: 'ah1', files: 2, source: null, bindings: ['b_ag'], copies: [], errors: [] },
      { name: 'self', description: 'Uses a name Antigravity keeps for itself', hash: 'ah2', files: 1, source: { type: 'project', project: WEBP }, bindings: [], copies: [], errors: ['frontmatter: the description is empty'] },
    ] },
    { id: 'acme', title: 'acme', kind: 'team', node: 'alpha', path: '~/dev/acme-armory', errors: [], roles: [], skills: [], agents: [] },
  ],
  bindings: [bind('b_ag', 'personal', 'agent', 'ai-code-reviewer', ['beta'])],
  inProjects: [{ id: PRODUCT, name: 'Product', skills: [{ name: 'stripe', description: 'Payments procedure', copies: [{ node: 'alpha', dir: 'claude', hash: 'a', git: 'clean', link: null }] }] }],
  nodes: [{ name: 'alpha', status: 'online' }, { name: 'beta', status: 'online' }],
  tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
  check: { ...ok(), source: 'bindings', stored: ok(), mappings: ok(), delivery: ok() }, loadErrors: [], projectsError: null,
  source: 'bindings', sourceReason: null, sourceNote: null,
  bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], records: [], hash: 'bh1' },
  deployBlocked: null, projectPlaces: [],
});
const PROJECT_AGENTS = () => ({ agents: [
  { machine: 'alpha', project: PRODUCT, projectName: 'Product', checkout: '~/dev/product', name: 'triager', description: 'Sorts incoming tickets', path: '~/dev/product/.claude/agents/triager.md', hash: 'pa1' },
  { machine: 'alpha', project: WEBP, projectName: 'web', checkout: '~/dev/web', name: 'linter', description: 'Lints the web code', path: '~/dev/web/.claude/agents/linter.md', hash: 'pa2' },
  { machine: 'beta', project: WEBP, projectName: 'web', checkout: '~/dev/web', name: 'linter', description: 'Lints the web code', path: '~/dev/web/.claude/agents/linter.md', hash: 'pa2' },
], machines: [], errors: [], at: '2026-12-08T08:00:00.000Z' });

const MD = (name, body = 'Review the diff.') => `---\nname: ${name}\ndescription: Reviews a diff for bugs and style\ntools: Read, Grep\n---\n\n${body}\n`;
const AGENT_READ = (name, hash = 'ah1', md = MD(name)) => ({ section: 'personal', kind: 'agent', name, description: name === 'self' ? '' : 'Reviews a diff for bugs and style', hash, libraryHash: hash,
  files: [{ path: 'AGENT.md', encoding: 'utf8', content: md, size: md.length }, ...(name === 'ai-code-reviewer' ? [{ path: 'longhall.json', encoding: 'utf8', content: '{"codex":{"model":"gpt-5"}}\n', size: 28 }] : [])],
  meta: name === 'ai-code-reviewer' ? { codex: { model: 'gpt-5' } } : null, metaError: null, errors: name === 'self' ? ['frontmatter: the description is empty'] : [], source: null,
  rendered: name === 'self'
    ? { claude: { file: 'self.md', dir: '.claude/agents', projectDir: '.claude/agents', content: md, contentHash: 'c1' }, codex: { file: 'self.toml', dir: '.codex/agents', projectDir: '.codex/agents', content: 'name = "self"\n', contentHash: 'c2' }, antigravity: { error: RESERVED } }
    : { claude: { file: `${name}.md`, dir: '.claude/agents', projectDir: '.claude/agents', content: md, contentHash: 'c1' },
      codex: { file: `${name}.toml`, dir: '.codex/agents', projectDir: '.codex/agents', content: `name = "${name}"\nmodel = "gpt-5"\ndeveloper_instructions = """Review the diff."""\n`, contentHash: 'c2' },
      antigravity: { file: `${name}.md`, dir: '.gemini/config/plugins/longhall/agents', projectDir: '.agents/agents', content: `---\nname: ${name}\nsubagent: true\nmainAgent: false\n---\n\nReview the diff.\n`, contentHash: 'c3' } } });

const PV = (x = {}) => ({ dryRun: true, written: false, section: 'personal', name: 'linter', from: {}, description: 'Lints the web code',
  files: [{ path: 'AGENT.md', size: 120, encoding: 'utf8' }], count: 1, bytes: 120, hash: 'a1b2c3d4e5f60718293a', exists: false, same: false, diff: null,
  licence: { files: [], kinds: [], kind: 'none', warning: null }, source: {}, refused: null, notes: [], ...x });

function applyOps(l, ops) {
  const same = (b, it) => b.item.section === it.section && b.item.kind === it.kind && b.item.name === it.name;
  for (const o of ops) {
    if (o.op === 'set') {
      const recs = l.bindings.filter(b => same(b, o.item) && b.target.type === 'all');
      if (o.on) { if (recs.length) { if (!recs[0].machines.includes(o.machine)) recs[0].machines.push(o.machine); } else l.bindings.push({ id: `b_${l.bindings.length}`, item: o.item, target: { type: 'all' }, machines: [o.machine], tools: ALL }); }
      else for (const r of recs) r.machines = r.machines.filter(m => m !== o.machine);
      l.bindings = l.bindings.filter(b => b.machines.length);
    }
    if (o.op === 'tool') for (const b of l.bindings) if (same(b, o.item)) b.tools = o.on ? [...new Set([...b.tools, o.tool])] : b.tools.filter(t => t !== o.tool);
  }
  for (const sec of l.sections) for (const a of sec.agents) a.bindings = l.bindings.filter(b => same(b, { section: sec.id, kind: 'agent', name: a.name })).map(b => b.id);
  l.bindingsFile = { ...l.bindingsFile, records: l.bindings, hash: `bh${Number(l.bindingsFile.hash.slice(2)) + 1}` };
}

function hub(st, method, url, body) {
  const p = url.pathname;
  const lib = () => clone(st.library);
  if (p === '/api/armory/library/project-agents') return [200, st.projectAgents];
  if (p === '/api/armory/library/agent' && method === 'GET') {
    const n = url.searchParams.get('name');
    return [200, st.agents[n] || AGENT_READ(n)];
  }
  if (p === '/api/armory/library/agent' && method === 'POST') {
    if (st.agentStale) { st.agentStale = false; st.agents[body.name] = AGENT_READ(body.name, 'ah9', MD(body.name, 'CHANGED ELSEWHERE')); return err(409, 'STALE', `personal/${body.name} changed since it was read: reload it and make the change again`, { current: st.agents[body.name] }); }
    return [200, { ok: true, changed: true, created: false, section: body.section, name: body.name, hash: 'ah2x', libraryHash: 'ah2x', paths: [`agents/${body.name}/AGENT.md`], commit: { repo: true, action: 'commit', committed: true, head: 'b68be7d' } }];
  }
  if (p === '/api/armory/library/bindings') {
    if (body.expectHash !== st.library.bindingsFile.hash) return err(409, 'STALE', 'bindings.json changed since it was read', { hash: st.library.bindingsFile.hash });
    applyOps(st.library, body.ops);
    return [200, { ok: true, changed: true, hash: st.library.bindingsFile.hash, applied: [], commit: null, mirror: [], notes: [], library: lib() }];
  }
  if (p === '/api/armory/library/import') {
    const pv = PV({ name: body.name || body.from.name, from: body.from });
    if (!body.confirm) return [200, pv];
    st.library.sections.find(s => s.id === body.section).agents.push({ name: pv.name, description: pv.description, hash: 'ahn', files: 1, source: { type: 'project' }, bindings: [], copies: [], errors: [] });
    return [200, { ...pv, dryRun: false, written: true, paths: [`agents/${pv.name}`], commit: null, library: lib() }];
  }
  if (p === '/api/armory/library/connect') {
    const name = body.as || body.name;
    const record = { id: 'b_77777777', item: { section: body.section, kind: 'agent', name }, target: { type: 'project', project: body.project, mode: 'repo' }, machines: [body.machine], tools: ALL };
    const pv = { dryRun: true, written: false, import: PV({ name, section: body.section }), binding: { op: {}, result: { index: 0, op: 'set', result: 'created', ids: [record.id], summary: 'x' }, record }, bindingsHash: 'bh1', refused: null,
      next: 'the repository copy has no .library.json entry yet: Prepare branch (Armory > Library) writes it' };
    if (!body.confirm) return [200, pv];
    st.library.sections.find(s => s.id === body.section).agents.push({ name, description: 'Sorts incoming tickets', hash: 'ahn', files: 1, source: { type: 'project' }, bindings: [record.id], copies: [], errors: [] });
    st.library.bindings.push(record);
    st.projectAgents.agents.forEach(a => { if (a.name === body.name) a.section = body.section; });
    applyOps(st.library, []);
    return [200, { ...pv, dryRun: false, written: true, hash: st.library.bindingsFile.hash, library: lib() }];
  }
  return null;
}

const OVERVIEW = { armories: [{ name: 'personal', node: 'alpha', path: '~/dev/armory', autoCommit: false, source: 'panel', kind: 'personal', title: 'Private', error: null, counts: {}, errors: [] }], nodes: [], tools: [] };
const state = (x = {}) => ({ library: LIB(), projectAgents: PROJECT_AGENTS(), agents: {}, gets: [], ...x });

async function open(browser, st, contextOpts = {}, where = '#/armory/library') {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block', ...contextOpts });
  const page = await ctx.newPage();
  const caught = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // the faked 404s (no pending list) and the STALE 409 are logged by the browser as failed loads: those are expected
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text()}`); });
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    const body = r.method() === 'GET' ? null : (r.postDataJSON?.() ?? null);
    if (r.method() === 'GET') st.gets.push(url.pathname + url.search);
    const h = hub(st, r.method(), url, body);
    if (h) { if (r.method() !== 'GET') caught.push({ path: url.pathname, body }); return json(h[0], h[1]); }
    if (url.pathname === '/api/desk/active') return json(200, { ok: true });
    if (r.method() !== 'GET') { caught.push({ path: url.pathname, body }); return json(200, { ok: true }); }
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.27.0' });
    if (url.pathname === '/api/tree') return json(200, { machines: [] });
    if (url.pathname === '/api/settings/display') return json(200, { names: 'norse' });
    if (url.pathname === '/api/armory') return json(200, OVERVIEW);
    if (url.pathname === '/api/armory/drift') return json(200, { nodes: [] });
    if (url.pathname === '/api/armory/project-skills') return json(200, { projects: [], nodes: [] });
    if (url.pathname === '/api/armory/library') return json(200, st.library);
    if (url.pathname === '/api/armory/library/pending') return json(404, { error: { code: 'NOT_FOUND', message: 'no route' } });
    if (url.pathname === '/api/armory/library/visibility/snapshots') return json(200, { snapshots: [] });
    if (url.pathname === '/api/armory/pending') return json(200, { nodes: [], total: 0, at: new Date().toISOString() });
    if (url.pathname === '/api/armory/proposals') return json(200, { proposals: [] });
    if (url.pathname === '/api/projects') return json(200, { projects: [{ id: PRODUCT, name: 'Product' }, { id: WEBP, name: 'web' }] });
    if (url.pathname === '/api/inventory') return json(200, { nodes: {} });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/${where}`);
  await page.getByTestId('armory-library').waitFor({ timeout: 15000 });
  return { page, ctx, caught, errors };
}

const writes = (caught, path) => caught.filter(c => c.path === path).map(c => c.body);
async function posted(page, caught, path, n) {
  for (let i = 0; i < 100 && writes(caught, path).length < n; i++) await page.waitForTimeout(50);
  assert.equal(writes(caught, path).length, n, `${n} write(s) to ${path}`);
  return writes(caught, path)[n - 1];
}
const B = '/api/armory/library/bindings', AGP = '/api/armory/library/agent', IMP = '/api/armory/library/import', CON = '/api/armory/library/connect';
const noSideScroll = page => page.evaluate(() => {
  const docW = document.documentElement.clientWidth;
  const p = document.querySelector('.page');
  const wide = [...document.querySelectorAll('[data-testid="armory-library"] *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > docW + 1 || r.left < -1) && !e.closest('.lib-table') && !e.closest('.lib-udiff'); }).map(e => `${e.tagName}.${e.className}`).slice(0, 5);
  return { ok: document.documentElement.scrollWidth <= docW + 1 && (!p || p.scrollWidth <= p.clientWidth + 1) && !wide.length, wide };
});
const agentsTab = page => page.getByTestId('lib-kind').getByText(/^Agents/);
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 14).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'Agents tab with its count; detail with the description; an agent with errors shows the error box; nothing writes', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    const kinds = page.getByTestId('lib-kind');
    assert.match(await kinds.innerText(), /Skills 1/); assert.match(await kinds.innerText(), /Agents 2/);
    assert.equal(await page.getByTestId('lib-item-ai-code-reviewer').count(), 0, 'the Skills tab does not list agents');
    await agentsTab(page).click();
    assert.deepEqual((await page.getByTestId('lib-list').locator('[data-testid^="lib-item-"]').allInnerTexts()).map(t => t.split('\n')[0].trim()), ['ai-code-reviewer', 'self']);
    assert.match(await page.getByTestId('lib-item-self').innerText(), /cannot be delivered/);
    await page.getByTestId('lib-item-ai-code-reviewer').click();
    const det = page.getByTestId('lib-detail');
    await det.getByText('Reviews a diff for bugs and style').first().waitFor();
    assert.equal(await det.locator('h3').innerText(), 'ai-code-reviewer');
    assert.equal(await page.getByTestId('lib-agent-errors').count(), 0);
    assert.equal(await page.getByTestId('lib-agent-blocked').count(), 0);
    await page.getByTestId('lib-agent-edit').waitFor();
    await page.getByTestId('lib-item-self').click();
    await page.getByTestId('lib-agent-errors').waitFor();
    assert.match(await page.getByTestId('lib-agent-errors').innerText(), /not delivered until these are fixed/);
    assert.match(await page.getByTestId('lib-agent-errors').innerText(), /frontmatter: the description is empty/);
    assert.match(await page.getByTestId('lib-agent-blocked').innerText(), /not delivered/);
    assert.match(await det.innerText(), /imported from a project/);
    await page.getByTestId('lib-section-acme').click();
    assert.match(await page.getByTestId('lib-kind').innerText(), /Agents 0/);
    await agentsTab(page).click();
    await page.getByText('No agents in this section yet.').waitFor();
    assert.deepEqual(caught, []); assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'HOW EACH TOOL SEES IT: three tools with their files, Antigravity error for a reserved name', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    await agentsTab(page).click();
    await page.getByTestId('lib-item-ai-code-reviewer').click();
    await page.getByTestId('lib-agent-tools').waitFor();
    const rows = page.getByTestId('lib-agent-tools').locator('li');
    assert.equal(await rows.count(), 3);
    assert.match(await page.getByTestId('lib-agent-tool-claude').innerText(), /Claude Code\s+ai-code-reviewer\.md/);
    assert.match(await page.getByTestId('lib-agent-tool-codex').innerText(), /Codex\s+ai-code-reviewer\.toml/);
    assert.match(await page.getByTestId('lib-agent-tool-antigravity').innerText(), /Antigravity\s+ai-code-reviewer\.md/);
    await page.getByTestId('lib-agent-tool-codex').locator('summary').click();
    assert.match(await page.getByTestId('lib-agent-tool-codex').getByTestId('lib-agent-tool-text').innerText(), /model = "gpt-5"/);
    assert.equal(await page.getByTestId('lib-agent-tool-error').count(), 0);
    await page.getByTestId('lib-item-self').click();
    await page.getByTestId('lib-agent-tool-error').waitFor();
    assert.equal(await page.getByTestId('lib-agent-tool-error').count(), 1, 'only Antigravity fails');
    assert.match(await page.getByTestId('lib-agent-tool-antigravity').innerText(), /not delivered/);
    assert.match(await page.getByTestId('lib-agent-tool-antigravity').getByTestId('lib-agent-tool-error').innerText(), /built-in Antigravity agent name/);
    assert.equal(await page.getByTestId('lib-agent-tool-claude').locator('summary').count(), 1);
    assert.deepEqual(caught, []); assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Edit AGENT.md: exact save body with the hash, STALE keeps the edits and retries with the new hash', async () => {
    const st = state();
    const { page, ctx, caught, errors } = await open(browser, st);
    await agentsTab(page).click();
    await page.getByTestId('lib-item-ai-code-reviewer').click();
    await page.getByTestId('lib-agent-edit').click();
    await page.getByTestId('lib-editor').waitFor();
    assert.equal(await page.getByTestId('lib-editor-save').isDisabled(), true);
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), MD('ai-code-reviewer'));
    const next = MD('ai-code-reviewer', 'Review the diff and name every risk.');
    await page.getByTestId('lib-editor-text').fill(next);
    assert.match(await page.getByTestId('lib-editor-state').innerText(), /Changed: AGENT.md/);
    await page.getByTestId('lib-editor-save').click();
    assert.deepEqual(await posted(page, caught, AGP, 1), { section: 'personal', name: 'ai-code-reviewer', expectHash: 'ah1', files: [{ path: 'AGENT.md', content: next }] });
    await page.getByTestId('lib-edit-saved').waitFor();
    assert.match(await page.getByTestId('lib-edit-saved').innerText(), /Saved personal\/ai-code-reviewer, committed b68be7d/);
    assert.equal(await page.getByTestId('lib-editor').count(), 0);
    st.agentStale = true;
    await page.getByTestId('lib-agent-edit').click();
    await page.getByTestId('lib-editor-text').fill('my edit');
    await page.getByTestId('lib-editor-save').click();
    await page.getByTestId('lib-msg-agent-editor').getByText(/Changed elsewhere, reloaded: your edits are kept/).waitFor();
    assert.equal(await page.getByTestId('lib-editor-text').inputValue(), 'my edit', 'the edit stays in the editor');
    assert.equal(writes(caught, AGP).length, 2);
    await page.getByTestId('lib-editor-save').click();
    const third = await posted(page, caught, AGP, 3);
    assert.equal(third.expectHash, 'ah9'); assert.deepEqual(third.files, [{ path: 'AGENT.md', content: 'my edit' }]);
    await page.getByTestId('lib-edit-saved').waitFor();
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'WHERE IT GOES: All projects on a machine and a tool switch post bindings ops with kind "agent"', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    await agentsTab(page).click();
    await page.getByTestId('lib-item-ai-code-reviewer').click();
    await page.getByTestId('lib-where').waitFor();
    assert.equal(await page.getByTestId('lib-cell-all-beta').getAttribute('data-state'), 'bound');
    assert.equal(await page.getByTestId('lib-cell-all-alpha').getAttribute('data-state'), 'none');
    await page.getByTestId('lib-cell-all-alpha').locator('input').click();
    assert.deepEqual(await posted(page, caught, B, 1), { expectHash: 'bh1', ops: [{ op: 'set', item: AG, target: { type: 'all' }, machine: 'alpha', on: true }] });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-cell-all-alpha"] input')?.checked === true);
    assert.equal(await page.getByTestId('lib-tool-codex').getAttribute('aria-checked'), 'true');
    await page.getByTestId('lib-tool-codex').click();
    const body = await posted(page, caught, B, 2);
    assert.equal(body.expectHash, 'bh2');
    assert.equal(body.ops.length, 1);
    assert.deepEqual(body.ops[0], { op: 'tool', item: AG, tool: 'codex', on: false });
    await page.waitForFunction(() => document.querySelector('[data-testid="lib-tool-codex"]')?.getAttribute('aria-checked') === 'false');
    await page.getByTestId('lib-cell-all-beta').locator('input').click();
    assert.deepEqual((await posted(page, caught, B, 3)).ops, [{ op: 'set', item: AG, target: { type: 'all' }, machine: 'beta', on: false }]);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'project folders: agents only = a list without tabs; skills and agents = both tabs', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    assert.match(await page.getByTestId('lib-nav').innerText(), /Product/);
    await page.getByTestId('lib-project-web').click();
    await page.getByTestId('lib-item-linter').waitFor();
    assert.equal(await page.getByTestId('lib-kind').count(), 0, 'agents only: no Skills / Agents tabs');
    assert.deepEqual((await page.getByTestId('lib-list').locator('[data-testid^="lib-item-"]').allInnerTexts()).map(t => t.split('\n')[0].trim()), ['linter']);
    assert.match(await page.getByTestId('lib-item-linter').innerText(), /in repo · alpha, beta/);
    await page.getByTestId('lib-item-linter').click();
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'linter');
    assert.equal(await page.getByTestId('lib-copies').locator('li').count(), 2, 'one line per machine');
    await page.getByTestId('lib-project-Product').click();
    const kinds = page.getByTestId('lib-kind');
    await kinds.waitFor();
    assert.match(await kinds.innerText(), /Skills 1/); assert.match(await kinds.innerText(), /Agents 1/);
    await page.getByTestId('lib-item-stripe').waitFor();
    assert.equal(await page.getByTestId('lib-item-triager').count(), 0);
    await agentsTab(page).click();
    await page.getByTestId('lib-item-triager').waitFor();
    assert.equal(await page.getByTestId('lib-item-stripe').count(), 0);
    assert.deepEqual(caught, []); assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Connect to library from a project agent: exact preview and confirm bodies, then it shows in its section', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    await page.getByTestId('lib-project-Product').click();
    await agentsTab(page).click();
    await page.getByTestId('lib-item-triager').click();
    await page.getByTestId('lib-connect').click();
    await page.getByTestId('lib-connect-preview-go').click();
    await page.getByTestId('lib-connect-preview').waitFor();
    assert.deepEqual(writes(caught, CON)[0], { kind: 'agent', project: PRODUCT, machine: 'alpha', name: 'triager', section: 'personal', expectHash: 'bh1' });
    assert.match(await page.getByTestId('lib-connect-binding').innerText(), /personal\/triager -> p2 \(in repo\) on alpha, Claude Code, Codex, Antigravity/);
    assert.match(await page.getByTestId('lib-connect-next').innerText(), /Prepare branch/);
    await page.getByTestId('lib-connect-confirm').click();
    await page.getByTestId('lib-import-done').waitFor();
    assert.match(await page.getByTestId('lib-import-done').innerText(), /Connected the agent triager to the library/);
    assert.deepEqual(writes(caught, CON)[1], { kind: 'agent', project: PRODUCT, machine: 'alpha', name: 'triager', section: 'personal', expectHash: 'bh1', confirm: true });
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'triager');
    assert.match(await page.getByTestId('lib-section-personal').getAttribute('class'), /cur/);
    assert.match(await page.getByTestId('lib-kind').innerText(), /Agents 3/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'Import on the Agents tab from a project folder: only agents offered, exact preview and confirm bodies, imported agent shown', async () => {
    const { page, ctx, caught, errors } = await open(browser, state());
    await agentsTab(page).click();
    await page.getByTestId('lib-import').click();
    const pop = page.getByTestId('lib-import-pop');
    assert.match(await pop.innerText(), /Import an agent into Private/);
    assert.match(await pop.innerText(), /From a project folder or a catalog/);
    assert.equal(await pop.getByTestId('lib-import-source').getByText('Machine').count(), 0, 'no machine source for agents');
    const labels = await page.getByTestId('lib-import-pick').locator('option').allInnerTexts();
    assert.deepEqual(labels, ['Choose an agent', 'triager · Product on alpha (.claude/agents)', 'linter · web on alpha (.claude/agents)', 'linter · web on beta (.claude/agents)']);
    await page.getByTestId('lib-import-pick').selectOption({ label: 'linter · web on alpha (.claude/agents)' });
    await page.getByTestId('lib-import-preview-go').click();
    await page.getByTestId('lib-import-preview').waitFor();
    assert.deepEqual(writes(caught, IMP)[0], { kind: 'agent', from: { type: 'project', project: WEBP, machine: 'alpha', name: 'linter' }, section: 'personal' });
    assert.match(await page.getByTestId('lib-import-files').innerText(), /AGENT.md/);
    await page.getByTestId('lib-import-confirm').click();
    await page.getByTestId('lib-import-done').waitFor();
    assert.deepEqual(writes(caught, IMP)[1], { kind: 'agent', from: { type: 'project', project: WEBP, machine: 'alpha', name: 'linter' }, section: 'personal', confirm: true });
    assert.equal(await page.getByTestId('lib-import-pop').count(), 0);
    assert.equal(await page.getByTestId('lib-detail').locator('h3').innerText(), 'linter');
    assert.match(await page.getByTestId('lib-kind').innerText(), /Agents 3/);
    // the Skills tab imports skills: the popover is for skills there
    await page.getByTestId('lib-kind').getByText(/^Skills/).click();
    await page.getByTestId('lib-import').click();
    assert.match(await page.getByTestId('lib-import-pop').innerText(), /Import into Private/);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await step(engine, 'no sideways scroll at 390 px: agent detail, editor, import and project agent', async () => {
    const { page, ctx, errors } = await open(browser, state(), { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await agentsTab(page).click();
    await page.getByTestId('lib-item-ai-code-reviewer').click();
    await page.getByTestId('lib-agent-tools').waitFor();
    await page.getByTestId('lib-agent-tool-codex').locator('summary').click();
    let s = await noSideScroll(page); assert.ok(s.ok, `agent detail: ${JSON.stringify(s)}`);
    await page.getByTestId('lib-item-self').click();
    await page.getByTestId('lib-agent-errors').waitFor();
    s = await noSideScroll(page); assert.ok(s.ok, `agent with errors: ${JSON.stringify(s)}`);
    await page.getByTestId('lib-agent-edit').click();
    await page.getByTestId('lib-editor').waitFor();
    const box = await page.getByTestId('lib-editor-modal').boundingBox();
    assert.ok(box.x >= -1 && box.x + box.width <= 391, `editor fits: ${JSON.stringify(box)}`);
    await page.getByTestId('lib-editor-cancel').click();
    await page.getByTestId('lib-import').click();
    await page.getByTestId('lib-import-pick').waitFor();
    s = await noSideScroll(page); assert.ok(s.ok, `import: ${JSON.stringify(s)}`);
    await page.getByTestId('lib-import-cancel').click();
    await page.getByTestId('lib-project-web').click();
    await page.getByTestId('lib-item-linter').click();
    await page.getByTestId('lib-connect').click();
    await page.getByTestId('lib-connect-form').waitFor();
    s = await noSideScroll(page); assert.ok(s.ok, `project agent: ${JSON.stringify(s)}`);
    assert.deepEqual(errors, []);
    await ctx.close();
  });

  await browser.close();
}
await new Promise(r => server.close(r));
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `, ${failed.length} FAILED` : ''}`);
process.exit(failed.length ? 1 : 0);
