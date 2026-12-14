// 0.23.43: the file preview route - the panel reads a file the session named; service tokens and devices may not;
// nothing from the file can run on the panel's origin (headers).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAgent } from './fakeagent.mjs';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer, fileHeaders } from '../src/http.mjs';
import { PagePreviews, pageType, withShim, STORAGE_SHIM } from '../src/pagepreview.mjs';
import { deviceScope } from '../src/devices.mjs';
import type { ServerConfig } from '../src/config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..', '..', '..', 'collector');
const TOKEN = 'file-preview-token';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let fa: FakeAgent, db: Db, hub: Hub, srv: LonghallServer, base: string, web: string;
const calls: any[] = [];

before(async () => {
  fa = new FakeAgent('node-a');
  fa.handlers['sessions.file'] = (p: any) => {
    calls.push(p);
    if (p.path.startsWith('/site/')) {
      const body: Record<string, string> = { '/site/report.html': '<!doctype html><script src="app.js"></script>', '/site/app.js': 'fetch("data/x.json")', '/site/data/x.json': '{"a":1}' };
      if (!(p.path in body)) { const e: any = new Error(`no such file: ${p.path}`); e.code = -32004; throw e; }
      return { path: p.path, name: p.path.split('/').pop(), dir: p.path.replace(/\/[^/]*$/, ''), size: body[p.path].length, mtime: new Date().toISOString(), kind: 'text', mediaType: 'text/plain', tooLarge: false, ...(p.content ? { data: Buffer.from(body[p.path]).toString('base64') } : {}) };
    }
    // 0.27.7: a film of 10 000 bytes read in parts (as agent/src/files.mts readSessionRange, at most 4 000 a part here)
    if (p.path.endsWith('.mp4')) {
      const size = 10000, info = { path: p.path, name: 'promo.mp4', dir: '/w', size, mtime: new Date().toISOString(), kind: 'video', mediaType: 'video/mp4', tooLarge: false };
      if (!p.range) return info;
      const a = Number(p.range.start);
      if (a >= size) { const e: any = new Error(`range start ${a} outside the file (${size} bytes)`); e.code = -32602; throw e; }
      const b = Math.min(p.range.end ?? size - 1, size - 1, a + 3999);
      return { ...info, start: a, end: b, data: Buffer.alloc(b - a + 1, 7).toString('base64') };
    }
    if (p.path.includes('.ssh')) { const e: any = new Error(`not shown: ${p.path} is in a folder with keys or configuration`); e.code = -32001; throw e; }
    const kind = p.path.endsWith('.svg') ? 'image' : p.path.endsWith('.md') ? 'markdown' : p.path.endsWith('.pdf') ? 'pdf' : 'image';
    const mediaType = p.path.endsWith('.svg') ? 'image/svg+xml' : kind === 'markdown' ? 'text/markdown' : kind === 'pdf' ? 'application/pdf' : 'image/png';
    return { path: p.path, name: p.path.split('/').pop(), dir: '/w', size: 3, mtime: new Date().toISOString(), kind, mediaType, tooLarge: false, ...(p.content ? { data: Buffer.from('abc').toString('base64') } : {}) };
  };
  fa.handlers['sessions.reveal'] = (p: any) => { calls.push({ reveal: p }); return { ok: true }; };
  await fa.start();
  web = mkdtempSync(join(tmpdir(), 'longhall-web-'));
  writeFileSync(join(web, 'index.html'), '<!doctype html>');
  const cfg = { host: '127.0.0.1', port: 0, token: TOKEN, publicUrl: 'http://localhost', allowedHosts: [], dbPath: ':memory:', webDir: web, dataDir: collectorDir, pollMs: 200,
    machines: [{ name: 'node-a', type: 'local', socket: fa.sock }] } as unknown as ServerConfig;
  db = new Db(':memory:');
  hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  (cfg as any).port = (srv.http.address() as any).port;
  base = `http://127.0.0.1:${(cfg as any).port}`;
  hub.start();
  for (let i = 0; i < 200 && hub.get('node-a').conn.status !== 'online'; i++) await sleep(25);
});
after(async () => { hub?.stop(); srv?.close(); db?.close(); await fa?.stop(); fa?.cleanup(); rmSync(web, { recursive: true, force: true }); });

const get = (path: string, token = TOKEN) => fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
const F = '/api/machines/node-a/sessions/s1/file';

test('the panel gets the file with headers that keep it from running; info as JSON; refusals pass through', async () => {
  const r = await get(`${F}?path=${encodeURIComponent('/w/a.png')}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy') || '', /sandbox/);
  assert.equal(await r.text(), 'abc');
  assert.deepEqual(calls.at(-1), { sessionId: 's1', path: '/w/a.png', content: true });
  const i = await (await get(`${F}?info=1&path=${encodeURIComponent('docs/plan.md')}`)).json();
  assert.equal(i.kind, 'markdown');
  assert.deepEqual(calls.at(-1), { sessionId: 's1', path: 'docs/plan.md' });
  const md = await get(`${F}?path=${encodeURIComponent('/w/plan.md')}&download=1`);
  assert.equal(md.headers.get('content-type'), 'text/plain; charset=utf-8', 'Markdown and HTML never as HTML');
  assert.match(md.headers.get('content-disposition') || '', /^attachment; filename="plan.md"/);
  const no = await get(`${F}?path=${encodeURIComponent('~/.ssh/id_rsa.pub')}`);
  assert.equal(no.status, 409);
  assert.match((await no.json()).error.message, /not shown/);
});

test('0.24.1: the panel opens a file on the Mac (open / show in Finder) through the agent', async () => {
  const r = await fetch(`${base}/api/machines/node-a/sessions/s1/reveal`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ path: '/w/a.pdf', mode: 'open' }) });
  assert.equal(r.status, 200, await r.clone().text());
  assert.deepEqual(calls.at(-1), { reveal: { sessionId: 's1', path: '/w/a.pdf', mode: 'open' } });
});

test('service tokens and paired devices may not read files', async () => {
  const svc = db.createServiceToken('disp', ['read', 'sessions', 'routine']);
  assert.equal((await get(`${F}?path=/w/a.png`, svc)).status, 403);
  const rv = await fetch(`${base}/api/machines/node-a/sessions/s1/reveal`, { method: 'POST', headers: { authorization: `Bearer ${svc}`, 'content-type': 'application/json' }, body: JSON.stringify({ path: '/w/a.png' }) });
  assert.equal(rv.status, 403);
  assert.equal(deviceScope('GET', '/api/machines/:m/sessions/:sid/file'), null);
});

test('headers: SVG sandboxed, PDF without sandbox (browsers refuse their viewer in one), unknown types as bytes', () => {
  assert.equal(fileHeaders({ kind: 'image', mediaType: 'image/svg+xml', name: 'a.svg' }, false)['content-type'], 'image/svg+xml');
  assert.match(fileHeaders({ kind: 'image', mediaType: 'image/svg+xml' }, false)['content-security-policy'], /sandbox/);
  const pdf = fileHeaders({ kind: 'pdf', mediaType: 'application/pdf', name: 'r.pdf' }, false);
  assert.equal(pdf['content-type'], 'application/pdf');
  assert.equal(pdf['content-security-policy'], undefined);
  assert.equal(fileHeaders({ kind: 'image', mediaType: 'text/html' }, false)['content-type'], 'application/octet-stream');
  assert.match(fileHeaders({ kind: 'other', name: 'we"ird\nname.zip' }, true)['content-disposition'], /^attachment; filename="we_ird_name.zip"$/);
});

test('0.26.5: an .html file as a page: capability address, files next to it with their types, sandbox, folder scope', async () => {
  const post = (body: any, token = TOKEN) => fetch(base + '/api/machines/node-a/sessions/s1/page', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({ path: '/w/a.png' })).status, 400, 'only html');
  const r = await (await post({ path: '/site/report.html' })).json();
  assert.match(r.url, /^\/preview\/[A-Za-z0-9_-]{20,}\/site\/report\.html$/);
  // no cookie, no bearer: the token in the address is the credential
  const page = await fetch(base + r.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  const csp = page.headers.get('content-security-policy') || '';
  assert.match(csp, /^sandbox allow-scripts/); assert.ok(csp.includes(` http://127.0.0.1:${new URL(base).port} https://127.0.0.1:${new URL(base).port}`), csp); assert.doesNotMatch(csp, /allow-same-origin/); assert.match(csp, /frame-ancestors 'self'/);
  // 0.26.7 (M1): by default the page cannot reach the internet nor open popups (it could send its folder's files out)
  assert.equal(r.web, false); assert.doesNotMatch(csp, /https:(?!\/\/127)/); assert.doesNotMatch(csp, /allow-popups|allow-forms/);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await page.text(), '<!doctype html>' + STORAGE_SHIM + '<script src="app.js"></script>');
  assert.deepEqual(calls.at(-1), { sessionId: 's1', path: '/site/report.html', content: true, asset: true });
  const prefix = r.url.replace(/\/site\/report\.html$/, '');
  const js = await fetch(base + prefix + '/site/app.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8'); assert.equal(js.headers.get('access-control-allow-origin'), '*');
  assert.equal(await (await fetch(base + prefix + '/site/data/x.json')).text(), '{"a":1}');
  assert.equal((await fetch(base + prefix + '/site/missing.js')).status, 404);
  // outside the page's folder (also through ..) and an unknown or bad token are refused before the agent is asked
  const n = calls.length;
  assert.equal((await fetch(base + prefix + '/w/a.png')).status, 403);
  assert.equal((await fetch(base + prefix + '/site/%2e%2e/w/a.png')).status, 403);
  assert.equal((await fetch(base + '/preview/AAAAAAAAAAAAAAAAAAAAAAAA/site/report.html')).status, 410);
  assert.equal((await fetch(base + r.url, { method: 'POST' })).status, 405);
  assert.equal(calls.length, n);
  // devices and service tokens get no page addresses
  assert.equal((await post({ path: '/site/report.html' }, 'nope')).status, 401);
  // "Allow web resources": a new grant for this page with https: (CDNs) and popups
  const w = await (await post({ path: '/site/report.html', web: true })).json();
  assert.equal(w.web, true); assert.notEqual(w.url, r.url);
  const wcsp = (await fetch(base + w.url)).headers.get('content-security-policy') || '';
  assert.match(wcsp, / https: data:/); assert.match(wcsp, /allow-popups/);
  assert.equal((await post({ path: '/site/report.html', web: 'yes' })).status, 200); // anything but true = off
});

test('0.26.5: page grants expire and stay bounded; types by extension', () => {
  let t = 1000;
  const p = new PagePreviews(() => t);
  const g = p.issue('m', 's', '/a/b/c.html');
  assert.ok('grant' in p.resolve(g.url.replace('/c.html', '/d/e.css')));
  assert.equal((p.resolve(g.url.replace('/a/b/c.html', '/a/x.html')) as any).status, 403);
  t += 3 * 3600e3;
  assert.equal((p.resolve(g.url) as any).status, 410);
  for (let i = 0; i < 250; i++) p.issue('m', 's', `/a/${i}.html`);
  assert.ok(p.size() <= 200);
  assert.equal(pageType('/x/y.woff2'), 'font/woff2'); assert.equal(pageType('/x/y.unknown'), 'application/octet-stream');
  assert.throws(() => p.issue('m', 's', '/a/b.png'));
  assert.equal(withShim(Buffer.from('<!DOCTYPE html><html lang="pl"><head><title>x</title>')).toString(), '<!DOCTYPE html><html lang="pl"><head>' + STORAGE_SHIM + '<title>x</title>');
  assert.equal(withShim(Buffer.from('<p>bare')).toString(), STORAGE_SHIM + '<p>bare');
});

test('0.27.7: a film plays in parts - Range in, 206 with Content-Range out; the last bytes; outside the file is 416', async () => {
  const mp4 = `${F}?stream=1&path=${encodeURIComponent('/w/promo.mp4')}`;
  const r = await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=0-1' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-type'), 'video/mp4');
  assert.equal(r.headers.get('accept-ranges'), 'bytes');
  assert.equal(r.headers.get('content-range'), 'bytes 0-1/10000');
  assert.equal(r.headers.get('content-length'), '2');
  assert.equal((await r.arrayBuffer()).byteLength, 2);
  assert.deepEqual(calls.at(-1), { sessionId: 's1', path: '/w/promo.mp4', range: { start: 0, end: 1 } });
  // an open range: the agent's part (cut at its limit)
  const open = await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=5000-' } });
  assert.equal(open.status, 206);
  assert.equal(open.headers.get('content-range'), 'bytes 5000-8999/10000');
  // no Range header: from the start
  const none = await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(none.headers.get('content-range'), 'bytes 0-3999/10000');
  // the last 100 bytes (Safari asks for them): size first, then the part
  const suffix = await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=-100' } });
  assert.equal(suffix.headers.get('content-range'), 'bytes 9900-9999/10000');
  assert.equal((await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=20000-' } })).status, 416);
  assert.equal((await fetch(base + mp4, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=9-3' } })).status, 416);
  assert.equal(fileHeaders({ kind: 'video', mediaType: 'video/mp4' }, false)['content-type'], 'video/mp4');
  assert.equal(fileHeaders({ kind: 'video', mediaType: 'text/html' }, false)['content-type'], 'application/octet-stream', 'only video/ and audio/ types');
});
