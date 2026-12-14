// Offline panel test of the file preview (0.23.43): paths in the conversation open in the right panel (images,
// Markdown with relative images, tables, refusals), flipping through the files of a message, the two widths, the tabs
// shared with the session panel, narrow windows and phones. No hub, no agent - the built panel with a made-up session.
//
//   cd web && npm run build && cd ../e2e && LONGHALL_PW=/path/to/playwright/index.js node offline/filepreview.mjs
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { PagePreviews, pageHeaders, withShim } from '../../server/build/server/src/pagepreview.mjs';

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

const M = 'testbox';
const SID = 'e2e00000-0000-4000-8000-000000000243';
const now = () => new Date().toISOString();
const D = '/Users/e2e/dev/app';
const session = { sessionId: SID, tool: 'claude', name: 'e2e-files', cwd: D, kind: 'interactive', managed: true, adopted: false, writable: true,
  tmux: { session: 'longhall-e2e', window: 0, pane: '%9' }, pid: 99999, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku', effort: 'low', permissionMode: 'default',
  lastActivity: now(), eventAt: now(), pending: 0, dialog: null, draft: null, recipe: null };
const machine = { name: M, status: 'online', since: Date.now(), lastError: null, info: { version: '0.23.43', platform: 'darwin', features: ['file-preview', 'media-stream'] }, stale: false, sessionsAt: Date.now(),
  dirs: [{ path: D, name: 'app', configured: true, sessions: [session] }], permissions: [] };
const entry = (line, type, blocks) => ({ line, uuid: `u${line}`, parentUuid: null, type, rawType: type, timestamp: now(), isSidechain: false, blocks });
const TEXT = [
  'Three ad images and the notes:',
  `- \`${D}/ads/square.png\`: the square one`,
  `- \`~/dev/app/ads/wide.png\`: landscape`,
  `- \`ads/phone.png\`: relative to the session folder`,
  `- notes in [the plan](${D}/docs/plan.md) and the table \`data/leads.csv\``,
  `- the deck \`${D}/docs/deck.pdf\``,
  `- the slides \`${D}/docs/pitch.pptx\``,
  'Not files: `s.cwd`, `window.open(x)`, `--dry-run`, `https://example.com/a.png`; a web link: [example](https://example.com/page).',
  'Refused: `~/.ssh/id_ed25519.pub`.',
].join('\n');
const HISTORY = [
  entry(1, 'assistant', [{ kind: 'text', text: TEXT }]),
  entry(2, 'assistant', [{ kind: 'tool_use', id: 't1', name: 'Write', input: { file_path: `${D}/docs/plan.md`, content: '# Plan\n' } }]),
  entry(3, 'user', [{ kind: 'tool_result', toolUseId: 't1', content: 'ok', isError: false }]),
  entry(4, 'assistant', [{ kind: 'text', text: `The report: \`${D}/report/index.html\`` }]),
];
// 0.27.7: films (only in the film step's conversation) - a bare name with a film extension is a file link too
const FILMS = entry(5, 'assistant', [{ kind: 'text', text: `The films: \`promo.mp4\`, \`${D}/media/promo.webm\`, \`${D}/media/old.avi\`` }]);
// 2x1 and 1x2 PNGs: different shapes, so a test can tell which one is shown
const PNG = {
  square: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGioAAAAASUVORK5CYII=',
  wide: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR42mP8z8Dwn4EIwAgAG4IC/w1XJzsAAAAASUVORK5CYII=',
};
const FILES = {
  [`${D}/ads/square.png`]: { kind: 'image', mediaType: 'image/png', body: Buffer.from(PNG.square, 'base64') },
  [`${D}/ads/wide.png`]: { kind: 'image', mediaType: 'image/png', body: Buffer.from(PNG.wide, 'base64') },
  [`${D}/ads/phone.png`]: { kind: 'image', mediaType: 'image/png', body: Buffer.from(PNG.square, 'base64') },
  [`${D}/docs/plan.md`]: { kind: 'markdown', mediaType: 'text/markdown', body: Buffer.from('# The plan\n\nSee ![hero](img/hero.png) and [the leads](../data/leads.csv).\n\n```\ncode\n```\n') },
  [`${D}/docs/img/hero.png`]: { kind: 'image', mediaType: 'image/png', body: Buffer.from(PNG.wide, 'base64') },
  [`${D}/docs/deck.pdf`]: { kind: 'pdf', mediaType: 'application/pdf', body: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n') },
  [`${D}/docs/pitch.pptx`]: { kind: 'office', mediaType: 'application/pdf', body: Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 792 612]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'), notes: [{ slide: 1, text: 'Hi, we are Acme.' }, { slide: 2, text: '' }, { slide: 3, text: 'Ask for the pilot.' }] },
  // 0.26.5: a page with a script next to it, data fetched by a relative path, a button and a long body
  [`${D}/report/index.html`]: { kind: 'text', mediaType: 'text/plain', body: Buffer.from('<!doctype html><html><head><link rel="stylesheet" href="css/r.css"></head><body><h1 id="h">Ads per country</h1><button id="b">Count</button><p id="rows">loading</p><p id="iso"></p><div style="height:3000px"></div><p id="end">end</p><script src="app.js"></script></body></html>') },
  [`${D}/report/app.js`]: { kind: 'text', mediaType: 'text/plain', body: Buffer.from('fetch("data/rows.json").then(r => r.json()).then(d => { document.getElementById("rows").textContent = d.rows.join(","); });\nlocalStorage.setItem("seen", "1"); let n = Number(sessionStorage.getItem("n") || 0); document.getElementById("b").onclick = () => { document.getElementById("b").textContent = "Count " + (++n); };\nlet iso = "origin=" + self.origin; try { void parent.document.title; iso += " parent=readable"; } catch { iso += " parent=blocked"; } try { void document.cookie; iso += " cookie=readable"; } catch { iso += " cookie=blocked"; }\ndocument.getElementById("iso").textContent = iso + " storage=" + localStorage.getItem("seen");') },
  [`${D}/report/css/r.css`]: { kind: 'text', mediaType: 'text/plain', body: Buffer.from('h1 { color: rgb(200, 10, 10); }') },
  [`${D}/report/data/rows.json`]: { kind: 'text', mediaType: 'text/plain', body: Buffer.from('{"rows":["PL","DE","US"]}') },
  [`${D}/data/leads.csv`]: { kind: 'text', mediaType: 'text/plain', body: Buffer.from('name,city,"note, with comma"\nAnna,Kraków,"said ""yes"""\nJan,Gdańsk,-\n') },
};
// 0.27.7: real films (3 s, ~1 MB each) so the browsers really play and seek them; parts of at most 64 KB, as the hub
// answers the player's Range requests with the agent's parts (server/src/http.mts, agent/src/files.mts readSessionRange)
const MEDIA_DIR = mkdtempSync(join(tmpdir(), 'lh-e2e-media-'));
const ff = (out, args) => { execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x240:rate=25', ...args, join(MEDIA_DIR, out)]); return readFileSync(join(MEDIA_DIR, out)); };
FILES[`${D}/promo.mp4`] = { kind: 'video', mediaType: 'video/mp4', body: ff('promo.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', '2M', '-movflags', '+faststart']) };
FILES[`${D}/media/promo.webm`] = { kind: 'video', mediaType: 'video/webm', body: ff('promo.webm', ['-c:v', 'libvpx-vp9', '-b:v', '2M']) };
FILES[`${D}/media/old.avi`] = { kind: 'video', mediaType: 'video/x-msvideo', body: ff('old.avi', ['-c:v', 'mpeg4', '-b:v', '1M']) };
const PART = 16 << 10;
const resolveP = p => (p.startsWith('~/') ? '/Users/e2e' + p.slice(1) : p.startsWith('/') ? p : `${D}/${p}`);

async function open(browser, viewport, opts = {}) {
  const history = opts.films ? [...HISTORY, FILMS] : HISTORY;
  const ctx = await browser.newContext({ viewport, locale: 'en-GB', colorScheme: 'light', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const asked = [], reveals = [];
  const pages = new PagePreviews();
  // 0.26.5: the hub's page addresses with the hub's own headers (server/src/pagepreview.mts)
  await page.route(/\/preview\//, route => {
    const r = pages.resolve(new URL(route.request().url()).pathname);
    if ('status' in r) return route.fulfill({ status: r.status, body: r.message });
    const f = FILES[r.path];
    asked.push('page:' + r.path);
    return f ? route.fulfill({ status: 200, headers: pageHeaders(r.path, new URL(route.request().url()).host, r.grant.web), body: r.path.endsWith('.html') ? withShim(f.body) : f.body }) : route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'no such file' });
  });
  let peer = null;
  await page.routeWebSocket(/\/api\/ws/, ws => { peer = ws; ws.onMessage(() => {}); ws.send(JSON.stringify({ type: 'hello', tree: [machine] })); });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const json = (status, x) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    if (url.pathname === '/api/me') return json(200, { ok: true, user: 'e2e', kind: 'web' });
    if (url.pathname === '/api/health') return json(200, { ok: true, version: '0.23.43' });
    if (/\/file$/.test(url.pathname)) {
      const p = resolveP(url.searchParams.get('path'));
      asked.push(p);
      if (p.includes('/.ssh/')) return json(409, { error: { code: 'STATE', message: `not shown: ${p} is in a folder with keys or configuration` } });
      const f = FILES[p];
      if (!f) return json(404, { error: { code: 'NOT_FOUND', message: `no such file: ${p}` } });
      if (url.searchParams.get('info') === '1' && url.searchParams.get('prepare') === '1') { await new Promise(r => setTimeout(r, 300)); return json(200, { kind: f.kind, converter: true, pdfSize: f.body.length }); }
      if (url.searchParams.get('info') === '1') return json(200, { path: p, name: p.split('/').pop(), dir: p.replace(/\/[^/]*$/, ''), size: f.body.length, mtime: now(), kind: f.kind, mediaType: f.mediaType, tooLarge: false, ...(f.kind === 'office' ? { converter: true, hasNotes: true } : {}) });
      if (url.searchParams.get('notes') === '1') return json(200, { notes: f.notes || null });
      if (url.searchParams.get('stream') === '1') {
        const size = f.body.length, h = (await r.allHeaders()).range || '';
        const m = /^bytes=(\d*)-(\d*)$/.exec(h);
        let a = 0, b = null;
        if (m && !m[1] && m[2]) a = Math.max(0, size - Number(m[2])); else if (m) { a = Number(m[1] || 0); b = m[2] ? Number(m[2]) : null; }
        if (a >= size) return route.fulfill({ status: 416, body: 'range outside the file' });
        const end = Math.min(b ?? size - 1, size - 1, a + PART - 1);
        asked.push(`range:${a}-${end}`);
        return route.fulfill({ status: 206, headers: { 'content-type': f.mediaType, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${end}/${size}`, 'content-length': String(end - a + 1) }, body: f.body.subarray(a, end + 1) });
      }
      return route.fulfill({ status: 200, contentType: f.kind === 'image' || f.kind === 'pdf' || f.kind === 'office' ? f.mediaType : 'text/plain; charset=utf-8', body: f.body });
    }
    if (/\/page$/.test(url.pathname) && r.method() === 'POST') return json(200, pages.issue(M, SID, r.postDataJSON().path, r.postDataJSON().web === true));
    if (/\/reveal$/.test(url.pathname) && r.method() === 'POST') { reveals.push(r.postDataJSON()); return json(200, { ok: true }); }
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') return json(200, { ok: true });
    if (/\/history/.test(url.pathname)) return json(200, url.searchParams.get('afterLine') ? { entries: [], from: 0, total: 3, done: true } : { entries: history, from: 0, total: 3, done: true });
    const shape = { '/api/orders': { orders: [] }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] }, '/api/routines': { routines: [] } }[url.pathname];
    if (shape) return json(200, shape);
    if (/\/roles$/.test(url.pathname)) return json(200, { roles: [], roleMode: 'append' });
    if (/\/relayed$/.test(url.pathname)) return json(200, { messages: [] });
    if (/\/inbox$/.test(url.pathname)) return json(200, { items: [] });
    if (/\/sessions\/[^/]+$/.test(url.pathname)) return json(200, session);
    return json(404, { error: { code: 'NOT_FOUND', message: 'not in the offline test' } });
  });
  await page.goto(`${BASE}/#/s/${encodeURIComponent(M)}/${encodeURIComponent(SID)}`);
  await page.locator('.msg-assistant [data-testid="file-ref"]').first().waitFor({ timeout: 15000 });
  return { page, ctx, asked, reveals };
}

const results = [];
async function step(engine, name, fn) {
  try { await fn(); results.push(['ok', engine, name]); console.log(`  ✔ ${engine}: ${name}`); }
  catch (e) { results.push(['FAIL', engine, name, e]); console.log(`  ✖ ${engine}: ${name}\n    ${String(e?.stack || e).split('\n').slice(0, 5).join('\n    ')}`); }
}
const shot = async (page, n) => { if (process.env.LONGHALL_OFFLINE_SHOTS) await page.screenshot({ path: join(process.env.LONGHALL_OFFLINE_SHOTS, `${n}.png`) }); };
const imgSize = page => page.locator('[data-testid="fp-img"]').evaluate(async i => { if (!i.complete) await new Promise(r => { i.onload = r; i.onerror = r; }); return [i.naturalWidth, i.naturalHeight]; });

for (const [engine, type] of [['chromium', chromium], ['webkit', webkit]].filter(([e]) => !process.env.LONGHALL_OFFLINE_BROWSERS || process.env.LONGHALL_OFFLINE_BROWSERS.split(',').includes(e))) {
  const browser = await type.launch({ headless: true });
  console.log(`${engine} ${browser.version()}`);

  await step(engine, 'paths become links (code and links, relative too); code, options and URLs do not', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    const refs = await page.locator('.msg-assistant .md [data-testid="file-ref"]').evaluateAll(xs => xs.map(x => x.dataset.filePath));
    assert.deepEqual(refs, [`${D}/ads/square.png`, '~/dev/app/ads/wide.png', 'ads/phone.png', `${D}/docs/plan.md`, 'data/leads.csv', `${D}/docs/deck.pdf`, `${D}/docs/pitch.pptx`, '~/.ssh/id_ed25519.pub', `${D}/report/index.html`]);
    assert.equal(await page.locator('.md a[href="https://example.com/page"][target="_blank"]').count(), 1);
    await ctx.close();
  });

  await step(engine, 'an image opens on the right next to the conversation; ← → flip through the message; Escape closes', async () => {
    const { page, ctx, asked } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-file-path$="square.png"]').click();
    const rp = page.locator('[data-testid="right-panel"]');
    await rp.waitFor();
    assert.equal(await rp.getAttribute('data-stage'), 'normal');
    assert.deepEqual(await imgSize(page), [1, 1]);
    assert.equal((await page.locator('.fp-count').innerText()).trim(), '1 / 9');
    const conv = await page.locator('.conv-col').boundingBox(), box = await rp.boundingBox();
    assert.ok(box.x >= conv.x + conv.width - 2 && conv.width > 600, `side by side (${conv.width} + ${box.width})`);
    await shot(page, `fp-${engine}-normal`);
    await page.keyboard.press('ArrowRight');
    await page.locator('[data-testid="fp-img"]').waitFor();
    assert.deepEqual(await imgSize(page), [2, 1], 'the next file of the message');
    assert.ok(asked.includes('/Users/e2e/dev/app/ads/wide.png'), '~ resolved');
    await page.keyboard.press('ArrowRight');
    assert.equal((await page.locator('.fp-count').innerText()).trim(), '3 / 9');
    await page.keyboard.press('Escape');
    await rp.waitFor({ state: 'detached' });
    await ctx.close();
  });

  await step(engine, 'Markdown is formatted: its relative image and links point into its folder; source view', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    await page.locator('.md a[data-file-path$="plan.md"]').click();
    await page.locator('.fp-md h1').waitFor();
    assert.equal(await page.locator('.fp-md h1').innerText(), 'The plan');
    const src = await page.locator('.fp-md img').getAttribute('src');
    assert.ok(decodeURIComponent(src).includes(`path=${D}/docs/img/hero.png`), src);
    assert.equal(await page.locator('.fp-md [data-file-path]').evaluateAll(xs => xs.map(x => x.dataset.filePath)).then(x => x.includes(`${D}/data/leads.csv`)), true);
    await page.locator('[data-testid="fp-source"]').click();
    assert.match(await page.locator('[data-testid="fp-text"]').innerText(), /^# The plan/);
    // a link inside the Markdown opens that file in the same panel
    await page.locator('[data-testid="fp-source"]').click();
    await page.locator('.fp-md a[data-file-path$="leads.csv"]').click();
    await page.locator('[data-testid="fp-table"]').waitFor();
    assert.deepEqual(await page.locator('[data-testid="fp-table"] tr').evaluateAll(rs => rs.map(r => [...r.children].map(c => c.textContent))), [['name', 'city', 'note, with comma'], ['Anna', 'Kraków', 'said "yes"'], ['Jan', 'Gdańsk', '-']]);
    await ctx.close();
  });

  await step(engine, '0.26.5: an .html file renders as a page (script, CSS, relative fetch, clicks, scroll) in a sandbox; Source on demand', async () => {
    const { page, ctx, asked } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-testid="file-ref"][data-file-path$="report/index.html"]').click();
    const frame = page.frameLocator('[data-testid="fp-page"]');
    await frame.locator('#rows').filter({ hasText: 'PL,DE,US' }).waitFor({ timeout: 10000 });
    assert.equal(await frame.locator('h1').evaluate(h => getComputedStyle(h).color), 'rgb(200, 10, 10)');
    await frame.locator('#b').click(); await frame.locator('#b').click();
    assert.equal(await frame.locator('#b').innerText(), 'Count 2');
    await frame.locator('#end').scrollIntoViewIfNeeded();
    assert.ok(await frame.locator('#end').isVisible());
    // the page's scripts get an opaque origin: no panel document, no cookie
    assert.equal(await frame.locator('#iso').innerText(), 'origin=null parent=blocked cookie=blocked storage=1');
    assert.ok(['index.html', 'app.js', 'css/r.css', 'data/rows.json'].every(f => asked.includes(`page:${D}/report/${f}`)), asked.join(' '));
    assert.ok(await page.locator('[data-testid="fp-page-tab"]').isVisible());
    // 0.26.7 (M1): by default the page cannot reach the internet - a request out is a CSP violation
    // (watched at the network: WebKit does not always fire securitypolicyviolation in a sandboxed document)
    const leaks = [];
    await page.route('https://cdn.example.com/**', q => { leaks.push(q.request().url()); return q.fulfill({ status: 404, body: '' }); });
    const out = async () => { const n = leaks.length; await frame.locator('body').evaluate(() => new Promise(res => { const i = new Image(); i.onload = i.onerror = () => res(1); i.src = 'https://cdn.example.com/p.png?leak=1'; setTimeout(() => res(0), 1500); })); await page.waitForTimeout(200); return leaks.length > n ? 'sent' : 'blocked'; };
    assert.equal(await out(), 'blocked');
    await shot(page, `page-${engine}`);
    // "Allow web resources": the same page with the web allowed (a new address), the button gone
    const first = await page.locator('[data-testid="fp-page"]').getAttribute('src');
    await page.locator('[data-testid="fp-page-web"]').click();
    await page.waitForFunction(f => document.querySelector('[data-testid="fp-page"]')?.getAttribute('src') !== f, first);
    await frame.locator('#rows').filter({ hasText: 'PL,DE,US' }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('[data-testid="fp-page-web"]').count(), 0);
    assert.equal(await out(), 'sent');
    // Source: the file's text, loaded only now
    const before = asked.filter(a => a === `${D}/report/index.html`).length;
    await page.locator('[data-testid="fp-source"]').click();
    await page.locator('[data-testid="fp-text"]').filter({ hasText: '<h1 id="h">Ads per country</h1>' }).waitFor();
    assert.ok(asked.filter(a => a === `${D}/report/index.html`).length > before);
    await page.locator('[data-testid="fp-source"]').click();
    await frame.locator('#rows').filter({ hasText: 'PL,DE,US' }).waitFor();
    await ctx.close();
  });

  await step(engine, 'the session panel and the preview share the right side as two tabs', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    if (!(await page.locator('[data-testid="session-panel"]').count())) await page.locator('[data-testid="toggle-panel"]').click();
    await page.locator('[data-testid="session-panel"]').waitFor();
    await page.locator('[data-file-path$="square.png"]').click();
    await page.locator('[data-testid="file-preview"]').waitFor();
    assert.equal(await page.locator('[data-testid="session-panel"]').count(), 0, 'one thing at a time');
    await page.locator('[data-testid="rp-tab-session"]').click();
    await page.locator('[data-testid="session-panel"]').waitFor();
    await page.locator('[data-testid="rp-tab-file"]').click();
    await page.locator('[data-testid="file-preview"]').waitFor();
    // the header's panel button goes to the session tab, then closes the panel: the file stays
    await page.locator('[data-testid="toggle-panel"]').click();
    await page.locator('[data-testid="session-panel"]').waitFor();
    await page.locator('[data-testid="toggle-panel"]').click();
    await page.locator('[data-testid="file-preview"]').waitFor();
    assert.equal(await page.locator('[data-testid="rp-tab-session"]').count(), 0);
    // closing the file with the session panel open leaves the session panel
    await page.locator('[data-testid="toggle-panel"]').click();
    await page.locator('[data-testid="rp-tab-file"] .rp-tab-x').click();
    await page.locator('[data-testid="session-panel"]').waitFor();
    assert.equal(await page.locator('[data-testid="file-preview"]').count(), 0);
    await ctx.close();
  });

  await step(engine, 'two widths: wide keeps the conversation readable; the width is remembered', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-file-path$="square.png"]').click();
    const rp = page.locator('[data-testid="right-panel"]');
    const n = (await rp.boundingBox()).width;
    await page.locator('[data-testid="fp-stage"]').click();
    assert.equal(await rp.getAttribute('data-stage'), 'wide');
    const w = (await rp.boundingBox()).width, conv = (await page.locator('.conv-col').boundingBox()).width;
    assert.ok(w > n + 150 && conv >= 300, `wide ${w} > normal ${n}, conversation ${conv}`);
    await shot(page, `fp-${engine}-wide`);
    await page.keyboard.press('Escape');
    await page.locator('[data-file-path$="square.png"]').click();
    assert.equal(await rp.getAttribute('data-stage'), 'wide', 'remembered');
    await page.locator('[data-testid="fp-stage"]').click();
    await ctx.close();
  });

  await step(engine, 'a refused file says why; Open on the Mac asks the agent', async () => {
    const { page, ctx, reveals } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-file-path="~/.ssh/id_ed25519.pub"]').click();
    await page.locator('[data-testid="fp-error"]').waitFor();
    assert.match(await page.locator('[data-testid="fp-error"]').innerText(), /Not shown[\s\S]*keys/);
    await page.locator('[data-file-path$="square.png"]').click();
    await page.locator('[data-testid="fp-open-mac"]').click();
    await page.waitForFunction(() => true);
    for (let i = 0; i < 20 && !reveals.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(reveals, [{ path: `${D}/ads/square.png`, mode: 'open' }]);
    await ctx.close();
  });

  for (const [w, h] of [[1500, 900], [1000, 1400], [390, 844]]) await step(engine, `a PDF fills the panel's height (${w}x${h})`, async () => {
    const { page, ctx } = await open(browser, { width: w, height: h });
    await page.locator('[data-file-path$="deck.pdf"]').click();
    const f = page.locator('[data-testid="fp-pdf"]');
    await f.waitFor();
    const fb = await f.boundingBox(), body = await page.locator('[data-testid="fp-body"]').boundingBox(), foot = await page.locator('.fp-foot').boundingBox();
    if (process.env.DBG) console.log(await page.evaluate(() => ['.rp', '.fp', '.fp-body', '.sv', '.conv-col'].map(s => { const e = document.querySelector(s); if (!e) return s + ' none'; const c = getComputedStyle(e); return `${s} ${e.getBoundingClientRect().height} disp=${c.display} flex=${c.flex} pos=${c.position} align=${c.alignSelf}`; }).join('\n')));
    assert.ok(Math.abs(fb.height - body.height) <= 2, `the PDF frame fills the body (${fb.height} of ${body.height})`);
    assert.ok(foot.y + foot.height >= h - 2, `the footer sits at the bottom (${foot.y + foot.height} of ${h})`);
    await shot(page, `fp-${engine}-pdf-${w}`);
    await ctx.close();
  });

  await step(engine, 'a presentation shows as PDF with its speaker notes under it (remembered toggle)', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-file-path$="pitch.pptx"]').click();
    await page.locator('[data-testid="fp-converting"]').waitFor();
    await page.locator('[data-testid="fp-pdf"]').waitFor();
    assert.equal(await page.locator('[data-testid="fp-converting"]').count(), 0, 'the converting note goes when the PDF is ready');
    if (!(await page.locator('[data-testid="fp-notes"]').count())) await page.locator('[data-testid="fp-notes-toggle"]').click();
    await page.locator('[data-testid="fp-note"]').first().waitFor();
    const notes = await page.locator('[data-testid="fp-note"]').allInnerTexts();
    assert.equal(notes.length, 3);
    assert.match(notes[0], /slide 1\s+Hi, we are Acme\./i);
    assert.match(notes[1], /no notes/);
    const pdf = await page.locator('[data-testid="fp-pdf"]').boundingBox(), drawer = await page.locator('[data-testid="fp-notes"]').boundingBox();
    assert.ok(pdf.height > 250 && drawer.y >= pdf.y + pdf.height - 2, `slides above the notes (${pdf.height}, ${drawer.y})`);
    await shot(page, `fp-${engine}-pptx`);
    await page.locator('[data-testid="fp-notes-toggle"]').click();
    await page.locator('[data-testid="fp-notes"]').waitFor({ state: 'detached' });
    await ctx.close();
  });

  await step(engine, 'a narrow window: the preview lies over the conversation', async () => {
    const { page, ctx } = await open(browser, { width: 1000, height: 800 });
    await page.locator('[data-file-path$="square.png"]').click();
    const pos = await page.locator('[data-testid="right-panel"]').evaluate(e => getComputedStyle(e).position);
    assert.equal(pos, 'fixed');
    await shot(page, `fp-${engine}-1000`);
    await ctx.close();
  });

  await step(engine, 'a phone: the preview fills the screen, the arrow goes back', async () => {
    const { page, ctx } = await open(browser, { width: 390, height: 844 });
    await page.locator('[data-file-path$="square.png"]').click();
    const b = await page.locator('[data-testid="right-panel"]').boundingBox();
    assert.ok(Math.abs(b.width - 390) <= 1 && b.x <= 0.5, JSON.stringify(b));
    await shot(page, `fp-${engine}-390`);
    await page.getByLabel('Back to the conversation').click();
    await page.locator('[data-testid="right-panel"]').waitFor({ state: 'detached' });
    await ctx.close();
  });

  await step(engine, '0.27.7: a film plays in the panel from parts and seeks; a format the browser cannot play offers Open on the Mac', async () => {
    const { page, ctx, asked, reveals } = await open(browser, { width: 1500, height: 900 }, { films: true });
    // Playwright's Chromium has no H.264 (Chrome and Safari do): there the WebM plays, in WebKit (the Mac app) the MP4
    const film = engine === 'chromium' ? 'media/promo.webm' : 'promo.mp4';
    await page.locator(`[data-file-path$="${film}"]`).click();
    const v = page.locator('[data-testid="fp-video"]');
    await v.waitFor();
    await page.waitForFunction(() => { const e = document.querySelector('[data-testid="fp-video"]'); return e && e.readyState >= 1 && e.duration > 2; }, null, { timeout: 15000 });
    assert.ok(Math.abs(await v.evaluate(e => e.duration) - 3) < 0.3, 'the whole length is known');
    assert.match(await page.locator('.fp-foot').innerText(), /320 × 240/);
    await v.evaluate(e => new Promise((res, rej) => { e.addEventListener('seeked', res, { once: true }); e.addEventListener('error', () => rej(new Error('media error ' + e.error?.code)), { once: true }); e.currentTime = 2.5; }));
    await page.waitForFunction(() => document.querySelector('[data-testid="fp-video"]').readyState >= 2, null, { timeout: 15000 });
    assert.ok(asked.filter(a => a.startsWith('range:')).length >= 2, `the player read parts: ${asked.filter(a => a.startsWith('range:')).join(' ')}`);
    await shot(page, `fp-${engine}-video`);
    // AVI (MPEG-4 part 2) plays in neither: the panel says so and offers the Mac
    await page.locator('[data-file-path$="old.avi"]').click();
    await page.locator('[data-testid="fp-media-error"]').waitFor({ timeout: 15000 });
    assert.match(await page.locator('[data-testid="fp-media-error"]').innerText(), /does not play in the panel[\s\S]*video\/x-msvideo/);
    await page.locator('[data-testid="fp-media-open-mac"]').click();
    for (let i = 0; i < 20 && !reveals.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(reveals, [{ path: `${D}/media/old.avi`, mode: 'open' }]);
    await ctx.close();
  });

  await step(engine, 'the Write path of a tool call opens the file', async () => {
    const { page, ctx } = await open(browser, { width: 1500, height: 900 });
    await page.locator('[data-testid="tool-group"] .tgroup-head').click();
    await page.locator('.tool .tool-head').first().click();
    await page.locator('.tool [data-testid="file-ref"]').click();
    await page.locator('.fp-md h1').waitFor();
    await ctx.close();
  });
  await browser.close();
}
server.close();
const failed = results.filter(r => r[0] === 'FAIL').length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
