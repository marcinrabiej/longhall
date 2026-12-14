// A measurement, run on demand (LONGHALL_PERF=1 node mobile-runner.mjs panel-perf): what the web panel costs in the
// browser with a long conversation open - load, requests and WebSocket traffic while idle, renderer CPU per key press
// and per idle second. Times depend on the machine: it prints numbers and asserts nothing about them.
import { test, expect, type Route } from '@playwright/test';
const token = 'synthetic-local-mobile-admin-token';
const HUB_ID = 'dddddddd-0000-0000-0000-000000000004';
const N = Number(process.env.LAT_ENTRIES || 600);
const ago = (min: number) => new Date(Date.now() - min * 60e3).toISOString();
const history = Array.from({ length: N }, (_, i) => {
  const base = { uuid: `u${i}`, parentUuid: null, rawType: null, timestamp: ago(N - i), isSidechain: false, line: i + 1 };
  if (i % 4 === 0) return { ...base, type: 'user', blocks: [{ kind: 'text', text: `Step ${i}: check the deploy log and report what changed since the last release.` }] };
  if (i % 4 === 1) return { ...base, type: 'assistant', messageId: `m${i}`, blocks: [{ kind: 'text', text: `## Result ${i}\n\nThe hub runs **0.26.19**; both agents answered.\n\n- \`server/src/hub.mts\` refreshed in 3 s\n- \`agent/src/server.mts\` kept the screen for 1.5 s\n\n| step | time |\n|---|---|\n| respond | 186 ms |\n| history | 175 ms |\n\n\`\`\`ts\nconst x = await api('/api/tree');\nconsole.log(x.machines.length);\n\`\`\`\n\nNext I will run the tests.` }, { kind: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `npm --prefix server test -- --test-name-pattern "case ${i}"` } }] };
  if (i % 4 === 2) return { ...base, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: `t${i - 1}`, content: `ok ${i} - passes\n`.repeat(20), isError: false }] };
  return { ...base, type: 'assistant', messageId: `m${i}`, blocks: [{ kind: 'text', text: `All ${i} checks pass. See [the report](https://example.org/report/${i}) and \`notes/run-${i}.md\`.` }] };
});

test('panel: load, idle traffic and typing cost with a long conversation', async ({ browser, baseURL }) => {
  test.skip(!process.env.LONGHALL_PERF, 'measurement: set LONGHALL_PERF=1');
  test.setTimeout(180000);
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await ctx.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const page = await ctx.newPage();
  // keep the panel's WebSocket reachable, to replay hub events into it
  await page.addInitScript(() => { const W = window.WebSocket; (window as any).WebSocket = class extends W { constructor(u: any, p?: any) { super(u, p); (window as any).__ws = this; } }; });
  const reqs: { url: string; t: number; bytes: number }[] = [];
  const ws: { dir: string; bytes: number; type: string; t: number }[] = [];
  const t0 = Date.now();
  page.on('response', async r => { const u = new URL(r.url()); if (!u.pathname.startsWith('/api/')) return; const b = await r.body().catch(() => Buffer.alloc(0)); reqs.push({ url: u.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':sid') + (u.search ? '?…' : ''), t: Date.now() - t0, bytes: b.length }); });
  page.on('websocket', s => { s.on('framereceived', f => { const p = String(f.payload); let type = '?'; try { type = JSON.parse(p).type || '?'; } catch { /* binary */ } ws.push({ dir: 'in', bytes: p.length, type, t: Date.now() - t0 }); }); });
  const historyCalls: string[] = [];
  await page.route(`**/sessions/${HUB_ID}/history*`, async (route: Route) => {
    const u = new URL(route.request().url()); historyCalls.push(u.search);
    // the first page brings the whole fixture (a conversation open all day has that many entries loaded: live entries
    // are never dropped); nothing is newer, older pages are empty
    const first = !u.searchParams.get('afterLine') && !u.searchParams.get('beforeLine');
    await route.fulfill({ json: { sessionId: HUB_ID, entries: first ? history : [], nextLine: history.length + 1, totalLines: history.length } });
  });
  const tree = await (await ctx.request.get('/api/tree')).json();
  const machine = tree.machines.find((m: any) => m.dirs.some((d: any) => d.sessions.some((s: any) => s.sessionId === HUB_ID))).name;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const cpu = async () => { const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x: any) => [x.name, x.value])); return { script: m.ScriptDuration, layout: m.LayoutDuration + m.RecalcStyleDuration, nodes: m.Nodes, heap: m.JSHeapUsedSize }; };
  const ms = (a: number, b: number) => Math.round((b - a) * 1000);

  await page.goto(`/#/s/${encodeURIComponent(machine)}/${HUB_ID}`);
  await expect(page.locator('textarea').first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(2500);
  const loaded = await cpu();
  const settle = async () => { let last = -1; for (let i = 0; i < 30; i++) { const n = await page.evaluate(() => document.querySelectorAll('*').length); if (n === last) return n; last = n; await page.waitForTimeout(1500); } return last; };
  const nav: any = await page.evaluate(() => { const n: any = performance.getEntriesByType('navigation')[0]; const res = performance.getEntriesByType('resource') as any[]; return { dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), js: res.filter(r => r.name.endsWith('.js')).map(r => [r.name.split('/').pop(), r.encodedBodySize, r.decodedBodySize]), dom: document.querySelectorAll('*').length }; });
  console.log(`[panel-perf] ${N} entries. load: DOMContentLoaded ${nav.dcl} ms, load ${nav.load} ms; script ${ms(0, loaded.script)} ms, style+layout ${ms(0, loaded.layout)} ms until the conversation is shown; DOM elements ${nav.dom}; heap ${Math.round(loaded.heap / 1e6)} MB`);
  console.log(`[panel-perf] js: ${nav.js.map((j: any) => `${j[0]} ${Math.round(j[1] / 1024)} kB over the wire (${Math.round(j[2] / 1024)} kB)`).join('; ')}`);
  console.log(`[panel-perf] history requests on open: ${historyCalls.length} (${historyCalls.join(' ')})`);
  const open = reqs.slice();
  console.log(`[panel-perf] API requests until shown: ${open.length}, ${Math.round(open.reduce((a, r) => a + r.bytes, 0) / 1024)} kB: ${Object.entries(open.reduce((a: any, r) => { a[r.url] = (a[r.url] || 0) + 1; return a; }, {})).map(([u, n]) => `${u}×${n}`).join(', ')}`);

  const settled = await settle(); const afterFill = await cpu();
  console.log(`[panel-perf] after the older pages are in: DOM elements ${settled}, total script ${ms(0, afterFill.script)} ms, style+layout ${ms(0, afterFill.layout)} ms, history requests ${historyCalls.length} (${historyCalls.join(' ')})`);
  // what moves while nothing happens: running animations, DOM mutations, timers
  if (process.env.LONGHALL_PROFILE) {
    const anim = await page.evaluate(() => document.getAnimations().map(a => `${(a as any).animationName || (a as any).transitionProperty || '?'} on ${(a.effect as any)?.target?.className || (a.effect as any)?.target?.tagName} [${a.playState}]`));
    console.log(`[panel-perf] running animations: ${anim.length}: ${[...new Set(anim)].slice(0, 12).join(' | ')}`);
    await page.evaluate(() => { const w = window as any; w.__mut = new Map(); new MutationObserver(list => { for (const m of list) { const el = (m.target.nodeType === 1 ? m.target : m.target.parentElement) as Element | null; const k = `${m.type}:${el?.className?.toString().slice(0, 40) || el?.tagName}`; w.__mut.set(k, (w.__mut.get(k) || 0) + 1); } }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); });
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start');
    await page.waitForTimeout(20000);
    const { profile } = await cdp.send('Profiler.stop');
    const self = new Map<string, number>(); const dt = profile.timeDeltas || []; const byId = new Map(profile.nodes.map((n: any) => [n.id, n]));
    (profile.samples || []).forEach((id: number, i: number) => { const n: any = byId.get(id); const k = `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
    const top = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 28).map(([k, v]) => `${Math.round(v / 1000)} ms ${k}`);
    console.log(`[panel-perf] 20 s idle CPU profile, self time:\n  ${top.join('\n  ')}`);
    const mut: [string, number][] = await page.evaluate(() => [...(window as any).__mut.entries()]);
    console.log(`[panel-perf] DOM mutations in 20 s idle: ${mut.sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, n]) => `${k}×${n}`).join(', ') || 'none'}`);
  }
  // idle for 30 s: what the open panel does on its own
  reqs.length = 0; ws.length = 0; historyCalls.length = 0;
  const a = await cpu();
  await page.waitForTimeout(30000);
  const b = await cpu();
  const by = (list: any[], key: (x: any) => string) => Object.entries(list.reduce((acc: any, r) => { const k = key(r); acc[k] ||= { n: 0, bytes: 0 }; acc[k].n++; acc[k].bytes += r.bytes; return acc; }, {})).map(([k, v]: any) => `${k}×${v.n} (${Math.round(v.bytes / 1024)} kB)`).join(', ');
  console.log(`[panel-perf] 30 s idle: script ${ms(a.script, b.script)} ms, style+layout ${ms(a.layout, b.layout)} ms`);
  console.log(`[panel-perf] 30 s idle HTTP: ${by(reqs, r => r.url) || 'none'}`);
  console.log(`[panel-perf] 30 s idle WebSocket in: ${by(ws, w => w.type) || 'none'}`);

  // a working session: 40 new transcript entries, one per 100 ms, as the hub sends them
  const loadedRows = await page.evaluate(() => document.querySelectorAll('.conv .msg, .conv [class*="tool"]').length);
  // LONGHALL_PROFILE: where the script time of the live entries goes (self time per function)
  const profile = async (stop: boolean) => {
    if (!process.env.LONGHALL_PROFILE) return;
    if (!stop) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); return; }
    const { profile: p } = await cdp.send('Profiler.stop');
    const self = new Map<string, number>(); const dt = p.timeDeltas || []; const byId = new Map(p.nodes.map((n: any) => [n.id, n]));
    (p.samples || []).forEach((id: number, i: number) => { const n: any = byId.get(id); const k = `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}:${n.callFrame.columnNumber}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
    console.log(`[panel-perf] live entries CPU profile, self time:\n  ${[...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 25).map(([k, v]) => `${Math.round(v / 1000)} ms ${k}`).join('\n  ')}`);
  };
  await profile(false);
  const e0 = await cpu();
  await page.evaluate(async ({ machine, sid, from }) => {
    const ws = (window as any).__ws;
    for (let i = 0; i < 40; i++) {
      const line = from + i + 1;
      const entry = i % 2 ? { uuid: `live${line}`, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, line, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: `live-t${line - 1}`, content: 'ok', isError: false }] }
        : { uuid: `live${line}`, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, line, type: 'assistant', messageId: `live-m${line}`, blocks: [{ kind: 'text', text: `Step ${line} done.` }, { kind: 'tool_use', id: `live-t${line}`, name: 'Bash', input: { command: `echo ${line}` } }] };
      ws.onmessage?.({ data: JSON.stringify({ type: 'transcript.entry', machine, sessionId: sid, entry }) });
      await new Promise(r => setTimeout(r, 100));
    }
  }, { machine, sid: HUB_ID, from: history.length });
  await page.waitForTimeout(500);
  const e1 = await cpu();
  await profile(true);
  const per40 = (v: number) => Math.round(v * 1000 / 40 * 10) / 10;
  console.log(`[panel-perf] per live transcript entry (${e1.nodes} DOM nodes, ${loadedRows} rows shown): ${per40(e1.script - e0.script)} ms script, ${per40(e1.layout - e0.layout)} ms style+layout`);
  // 40 machine snapshots where only one other session's lastActivity changed (what the hub sends every ~3 s)
  const node = tree.machines.find((m: any) => m.name === machine);
  const m0 = await cpu();
  await page.evaluate(async ({ node, sid }) => {
    const ws = (window as any).__ws;
    for (let i = 0; i < 40; i++) {
      const copy = JSON.parse(JSON.stringify(node));
      const other = copy.dirs.flatMap((d: any) => d.sessions).find((x: any) => x.sessionId !== sid);
      other.lastActivity = new Date(Date.now() + i).toISOString();
      ws.onmessage?.({ data: JSON.stringify({ type: 'machine', machine: copy }) });
      await new Promise(r => setTimeout(r, 100));
    }
  }, { node, sid: HUB_ID });
  await page.waitForTimeout(500);
  const m1 = await cpu();
  console.log(`[panel-perf] per machine event (${node.dirs.flatMap((d: any) => d.sessions).length} sessions in the tree): ${per40(m1.script - m0.script)} ms script, ${per40(m1.layout - m0.layout)} ms style+layout`);

  // typing 40 characters in the composer
  const box = page.locator('textarea').first();
  await box.click();
  await page.waitForTimeout(300);
  const c = await cpu();
  await page.keyboard.type('Check the deploy log now and tell me more', { delay: 30 });
  await page.waitForTimeout(300);
  const d = await cpu();
  const per = (v: number) => Math.round(v * 1000 / 40 * 10) / 10;
  console.log(`[panel-perf] per key press: ${per(d.script - c.script)} ms script, ${per(d.layout - c.layout)} ms style+layout`);

  // 0.26.23: the window of mounted rows. Revealing earlier rows keeps the row being read in place; scrolled up, new
  // entries do not move the view; followed at the bottom, the window shrinks back.
  const anchor = () => page.evaluate(() => {
    const el = document.querySelector('.conv-scroll')!; const top = el.getBoundingClientRect().top;
    const rows = [...document.querySelectorAll('.conv > .msg')];
    const r = rows.find(x => x.getBoundingClientRect().bottom > top + 5)!;
    return { text: (r.textContent || '').slice(0, 50), y: Math.round(r.getBoundingClientRect().top - top), rows: rows.length, dom: document.querySelectorAll('*').length, earlier: !!document.querySelector('[data-testid="show-earlier"]') };
  });
  const live = (from: number, n: number) => page.evaluate(async ({ machine, sid, from, n }) => {
    const ws = (window as any).__ws;
    for (let i = 0; i < n; i++) {
      const line = from + i + 1;
      ws.onmessage?.({ data: JSON.stringify({ type: 'transcript.entry', machine, sessionId: sid, entry: { uuid: `live${line}`, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, line, type: i % 2 ? 'assistant' : 'user', ...(i % 2 ? { messageId: `live-m${line}`, blocks: [{ kind: 'text', text: `Answer ${line}.` }] } : { blocks: [{ kind: 'text', text: `Prompt ${line}` }] }) } }) });
      await new Promise(r => setTimeout(r, 60));
    }
  }, { machine, sid: HUB_ID, from, n });
  const scroller = page.locator('.conv-scroll');
  await scroller.evaluate(el => { el.scrollTop = 400; });
  await page.waitForTimeout(600);
  const before = await anchor();
  if (before.earlier) {
    await page.evaluate(() => (document.querySelector('[data-testid="show-earlier"]') as HTMLElement).click());
    await page.waitForTimeout(600);
    const after = await anchor();
    console.log(`[panel-perf] show earlier: rows ${before.rows} -> ${after.rows}, anchor moved ${after.y - before.y} px`);
    expect(after.text).toBe(before.text);
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
    expect(after.rows).toBeGreaterThan(before.rows);
  }
  const up = await anchor();
  await live(history.length + 100, 10);
  await page.waitForTimeout(600);
  const up2 = await anchor();
  console.log(`[panel-perf] scrolled up, 10 live entries: anchor moved ${up2.y - up.y} px, rows ${up.rows} -> ${up2.rows}`);
  expect(up2.text).toBe(up.text);
  expect(Math.abs(up2.y - up.y)).toBeLessThanOrEqual(2);
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(600);
  await live(history.length + 200, 6);
  await page.waitForTimeout(600);
  const pinned = await scroller.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  const bottom = await anchor();
  console.log(`[panel-perf] followed at the bottom: ${pinned} px from the bottom, rows ${bottom.rows}, DOM elements ${bottom.dom}`);
  expect(pinned).toBeLessThan(5);
  await ctx.close();
});
