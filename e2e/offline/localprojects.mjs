// Offline panel test of local projects (0.23.30): no hub, no agent - the built panel (web/dist) with a made-up hub that
// records every request body. Projects > Add project > Local folder: the folder picker (the agent's listing, one level
// at a time), an existing folder (exact body), a new folder with git init (bad names refused, exact body); a local
// project's row and workbench: rename, Add git remote (bad URL disabled, exact body), after which it is a project and
// its workbench shows. An old agent (no local-projects) is not offered. No horizontal scroll at 390 px. Chromium and WebKit.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/localprojects.mjs
//   LONGHALL_OFFLINE_SHOTS=/dir saves screenshots (the two dialog modes, the workbench, 390 px)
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

const M = 'studio', OLD = 'old-box';
const machine = (name, version) => ({ name, status: 'online', since: Date.now(), lastError: null, info: { version, features: [], platform: 'darwin' }, stale: false, sessionsAt: Date.now(), dirs: [], permissions: [] });
const TREE = [machine(M, '0.23.29'), machine(OLD, '0.20.0')];
const mach = (name, local) => ({ name, status: 'online', unavailable: null, home: `/Users/${name}`, roots: ['~/dev'], rootsFound: [{ path: '~/dev', exists: true }], folders: [], error: null, version: local ? '0.23.30' : '0.20.0', localProjects: local });
const okCell = path => ({ state: 'ok', path, repo: { path, url: null, remote: null, branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, changed: 0, worktreeOf: null }, worktrees: [], others: [], job: null, chosen: false, note: null, sessions: 0 });
const missCell = () => ({ state: 'missing', path: null, repo: null, worktrees: [], others: [], job: null, chosen: false, note: null, sessions: 0 });
const DIRS = {
  '~': [{ name: 'dev', path: '~/dev', git: false }, { name: 'notes', path: '~/notes', git: false }],
  '~/dev': [{ name: 'drafts', path: '~/dev/drafts', git: false }, { name: 'shop', path: '~/dev/shop', git: true }],
  '~/dev/drafts': [],
};

function state() {
  return {
    ov: {
      ready: true, found: [], noRemote: [],
      machines: [mach(M, true), mach(OLD, false)],
      projects: [{ id: 'github.com/ann/shop', name: 'shop', url: 'git@github.com:ann/shop.git', addedAt: '', cells: { [M]: okCell('~/dev/shop'), [OLD]: missCell() } }],
      locals: [{ id: 'local:ab12cd34', name: 'Notes', node: M, path: '~/notes', addedAt: '', state: 'ok', repo: null, sessions: 0 }],
    },
    caught: [],
  };
}

async function open(browser, st, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: 'en-GB', colorScheme: 'light' });
  const page = await ctx.newPage();
  await page.routeWebSocket(/\/api\/ws/, ws => { ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: TREE })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const body = r.postDataJSON?.() ?? null;
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.23.29' });
    if (url.pathname === '/api/projects') return json(200, st.ov);
    if (url.pathname === '/api/projects/dirs') {
      const node = url.searchParams.get('node'), path = url.searchParams.get('path') || '~';
      st.caught.push({ path: url.pathname, node, dir: path });
      if (!DIRS[path]) return json(400, { error: { code: 'AGENT', message: `path: ${path} does not exist` } });
      return json(200, { home: `/Users/${node}`, path, parent: path === '~' ? null : path.split('/').slice(0, -1).join('/') || '~', dirs: DIRS[path], truncated: false });
    }
    if (r.method() === 'POST') {
      st.caught.push({ path: url.pathname, body });
      if (url.pathname === '/api/projects/local/add') {
        const l = { id: `local:${st.caught.length}`, name: body.name || body.path.split('/').pop(), node: body.node, path: body.path, addedAt: '', state: 'ok', repo: body.gitInit ? { remote: null, url: null, branch: 'main', changed: 0 } : null, sessions: 0 };
        st.ov = { ...st.ov, locals: [...st.ov.locals, l] };
        return json(200, { ok: true, local: l });
      }
      if (url.pathname === '/api/projects/local/update') {
        st.ov = { ...st.ov, locals: st.ov.locals.map(l => l.id === body.id ? { ...l, name: body.name } : l) };
        return json(200, { ok: true });
      }
      if (url.pathname === '/api/projects/local/remote') {
        const l = st.ov.locals.find(x => x.id === body.id);
        const p = { id: 'github.com/ann/notes', name: l.name, url: body.url, addedAt: '', cells: { [M]: okCell(l.path), [OLD]: missCell() } };
        st.ov = { ...st.ov, locals: st.ov.locals.filter(x => x !== l), projects: [...st.ov.projects, p] };
        return json(200, { ok: true, project: { ...p, nodes: { [M]: { path: l.path } } }, created: true });
      }
      return json(200, { ok: true });
    }
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] }, '/api/limits/all': { providers: [] } }[url.pathname];
    if (shape) return json(200, shape);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/projects`);
  await page.getByTestId('projects-map').waitFor({ timeout: 15000 });
  return { page, ctx };
}

const SHOTS = process.env.LONGHALL_OFFLINE_SHOTS || null;
const shot = async (page, engine, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${engine}-local-${name}.png`) }); };
const posts = (st, path) => st.caught.filter(c => c.path === path && c.body).map(c => c.body);
const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 4).join('\n    ')}`); }
}

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'the map shows a local project as a row on its machine only, with "local" and "no git yet"', async () => {
    const st = state();
    const { page, ctx } = await open(browser, st);
    const row = page.getByTestId('local-row');
    await row.waitFor();
    assert.match(await row.textContent(), /Notes.*local.*no git yet/i);
    assert.equal(await row.getByTestId('local-cell').count(), 1, 'one cell: its machine');
    assert.match(await row.getByTestId('local-cell').textContent(), /~\/notes/);
    // projects and local projects by name: Notes before shop
    const names = await page.locator('[data-testid="projects-map"] tbody tr').evaluateAll(rs => rs.map(r => r.getAttribute('data-testid')));
    assert.deepEqual(names, ['local-row', 'project-row']);
    await ctx.close();
  });

  await step(engine, 'Add project > Local folder > existing: the picker walks the folders, an old agent is not offered, exact body', async () => {
    const st = state();
    const { page, ctx } = await open(browser, st);
    await page.getByTestId('projects-add').click();
    const dlg = page.getByTestId('add-project');
    await dlg.waitFor();
    assert.ok(await dlg.getByTestId('add-project-url').isVisible(), 'git remote first, as before');
    await dlg.getByTestId('add-kind-local').click();
    const opts = await dlg.getByTestId('add-local-node').locator('option').allTextContents();
    assert.deepEqual(opts, [M], 'only machines whose agent can do it');
    const items = dlg.getByTestId('dir-item');
    await items.first().waitFor();
    assert.deepEqual(await items.allTextContents(), ['dev', 'notes']);
    assert.ok(await dlg.getByTestId('add-project-submit').isDisabled(), 'not the home folder itself');
    await dlg.locator('[data-testid="dir-item"][data-path="~/dev"]').click();
    await dlg.locator('[data-testid="dir-item"][data-path="~/dev/drafts"]').waitFor();
    assert.match(await dlg.locator('[data-testid="dir-item"][data-path="~/dev/shop"]').textContent(), /git/);
    await dlg.locator('[data-testid="dir-item"][data-path="~/dev/drafts"]').click();
    await dlg.getByText('No folders inside ~/dev/drafts.').waitFor();
    assert.match(await dlg.getByTestId('add-local-target').textContent(), /Adds ~\/dev\/drafts on studio/);
    // up one folder and back
    await dlg.getByTestId('add-local-picker-up').click();
    await dlg.locator('[data-testid="dir-item"][data-path="~/dev/drafts"]').click();
    await dlg.getByText('No folders inside ~/dev/drafts.').waitFor();
    // a typed path that does not exist shows the agent's message
    await dlg.getByTestId('add-local-picker-path').fill('~/nope');
    await dlg.getByTestId('add-local-picker-path').press('Enter');
    await dlg.getByText('path: ~/nope does not exist').waitFor();
    await dlg.getByTestId('add-local-picker-path').fill('~/dev/drafts');
    await dlg.getByTestId('add-local-picker-path').press('Enter');
    await dlg.getByText('No folders inside ~/dev/drafts.').waitFor();
    await dlg.getByTestId('add-local-name').fill('Drafts');
    await shot(page, engine, 'existing');
    await dlg.getByTestId('add-project-submit').click();
    await dlg.waitFor({ state: 'detached' });
    assert.deepEqual(posts(st, '/api/projects/local/add'), [{ node: M, path: '~/dev/drafts', name: 'Drafts' }]);
    assert.ok(st.caught.every(c => c.path !== '/api/projects/dirs' || c.node === M));
    await page.locator('[data-testid="local-row"]', { hasText: 'Drafts' }).waitFor();
    await ctx.close();
  });

  await step(engine, 'Add project > Local folder > new: inside ~/dev by default, a bad name refused, git init ticked, exact body', async () => {
    const st = state();
    const { page, ctx } = await open(browser, st);
    await page.getByTestId('projects-add').click();
    const dlg = page.getByTestId('add-project');
    await dlg.getByTestId('add-kind-local').click();
    await dlg.getByTestId('add-local-new').click();
    await dlg.locator('[data-testid="dir-item"][data-path="~/dev/drafts"]').waitFor();
    assert.equal(await dlg.getByTestId('add-local-picker-path').inputValue(), '~/dev');
    assert.ok(await dlg.getByTestId('add-project-submit').isDisabled(), 'no name yet');
    await dlg.getByTestId('add-local-folder').fill('a/b');
    await dlg.getByText('One folder name, without "/"', { exact: false }).waitFor();
    assert.ok(await dlg.getByTestId('add-project-submit').isDisabled());
    await dlg.getByTestId('add-local-folder').fill('idea');
    assert.match(await dlg.getByTestId('add-local-target').textContent(), /Creates ~\/dev\/idea on studio/);
    await dlg.getByTestId('add-local-gitinit').check();
    await shot(page, engine, 'new');
    assert.match(await dlg.getByTestId('add-project-submit').textContent(), /Create folder and add/);
    await dlg.getByTestId('add-project-submit').click();
    await dlg.waitFor({ state: 'detached' });
    assert.deepEqual(posts(st, '/api/projects/local/add'), [{ node: M, path: '~/dev/idea', create: true, gitInit: true }]);
    const row = page.locator('[data-testid="local-row"]', { hasText: 'idea' });
    await row.waitFor();
    assert.match(await row.textContent(), /git, no remote yet/);
    await ctx.close();
  });

  await step(engine, 'a local project: rename, Add git remote (bad URL disabled, exact body), then it is a project', async () => {
    const st = state();
    const { page, ctx } = await open(browser, st);
    await page.getByTestId('local-cell').click();
    const wb = page.getByTestId('local-workbench');
    await wb.waitFor();
    assert.match(await wb.textContent(), /Folder~\/notes.*Gitno git/);
    // rename
    await wb.getByTestId('local-rename').click();
    await page.getByTestId('confirm-input').fill('Notebook');
    await page.getByTestId('confirm-input').press('Enter');
    await page.locator('[data-testid="local-row"]', { hasText: 'Notebook' }).waitFor();
    assert.deepEqual(posts(st, '/api/projects/local/update'), [{ id: 'local:ab12cd34', name: 'Notebook' }]);
    // a remote
    const btn = wb.getByTestId('local-add-remote');
    assert.ok(await btn.isDisabled(), 'no URL yet');
    await wb.getByTestId('local-remote-url').fill('/srv/notes.git');
    await wb.getByText('Not a git remote Longhall can name.').waitFor();
    assert.ok(await btn.isDisabled());
    await wb.getByTestId('local-remote-url').fill('git@github.com:ann/shop.git');
    await wb.getByText('is already the project shop', { exact: false }).waitFor();
    await wb.getByTestId('local-remote-url').fill('git@github.com:ann/notes.git');
    await wb.getByText('It becomes the project github.com/ann/notes', { exact: false }).waitFor();
    await shot(page, engine, 'workbench');
    await btn.click();
    await page.getByTestId('project-workbench').waitFor();
    assert.deepEqual(posts(st, '/api/projects/local/remote'), [{ id: 'local:ab12cd34', url: 'git@github.com:ann/notes.git' }]);
    assert.equal(await page.getByTestId('local-row').count(), 0, 'no longer a local project');
    assert.match(await page.locator('[data-testid="project-row"][data-id="github.com/ann/notes"]').textContent(), /Notebook/);
    await ctx.close();
  });

  await step(engine, '390 px: the map and the local-folder dialog without horizontal page scroll', async () => {
    const st = state();
    const { page, ctx } = await open(browser, st, { width: 390, height: 844 });
    await page.getByTestId('projects-add').click();
    const dlg = page.getByTestId('add-project');
    await dlg.getByTestId('add-kind-local').click();
    await dlg.getByTestId('dir-item').first().waitFor();
    await shot(page, engine, 'narrow');
    const over = await page.evaluate(() => { const d = document.documentElement; return d.scrollWidth - d.clientWidth; });
    assert.ok(over <= 0, `horizontal overflow ${over}px`);
    const box = await dlg.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 + 0.5, `dialog inside the viewport ${JSON.stringify(box)}`);
    await ctx.close();
  });

  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} ok`);
process.exit(failed.length ? 1 : 0);
