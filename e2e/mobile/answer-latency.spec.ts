// 0.26.21: what the phone shows after an answer, with the hub behaving as it does in production. The hub drops the
// request the moment the agent resolves it, but the session node keeps the terminal dialog of the same question until
// its next refresh (measured in the code path: 1.5-6 s). Before, the phone then mounted a new, fully expanded
// "Terminal question" card for the question just answered and kept it until its next 5 s poll. This spec replays that
// sequence (page.route on the disposable hub) and measures how long any expanded card is on screen after the tap.
// With LONGHALL_PERF=1 it also measures what typing costs in a long conversation (a measurement, not a pass/fail gate:
// times depend on the machine, so it is skipped in the normal run).
import { test, expect, type Page, type Route } from '@playwright/test';
import { shots } from './phone-helpers';
const token = 'synthetic-local-mobile-admin-token';
const VP = { width: 360, height: 740 };
const HUB_ID = 'dddddddd-0000-0000-0000-000000000004';
const HUB = 'Refactor the hub attention long-poll and the notification delivery for Android phones';

const ago = (min: number) => new Date(Date.now() - min * 60e3).toISOString();
const QUESTION = 'Longhall 0.26.21 is ready on the release branch and every test passes. I recommend deploying it on your machines now; the public repository waits for Monday.';
const OPTIONS = [
  { label: 'Merge, push and deploy (Recommended)', description: 'Push the release branch and main, deploy the hub, both agents and the APK.' },
  { label: 'Not yet', description: 'Everything stays on the local branch; you can say what to change.' },
];
const request = (id: string) => ({ id, sessionId: HUB_ID, event: 'PermissionRequest', toolName: 'AskUserQuestion', createdAt: ago(1), expiredAt: null, expiresAt: new Date(Date.now() + 3600e3).toISOString(),
  toolInput: { questions: [{ question: QUESTION, header: '0.26.21', multiSelect: false, options: OPTIONS }] } });
// the same question as the agent reads it from the terminal screen while the hook request waits
const terminalDialog = (id: string) => ({ id, baseId: id, kind: 'question', question: QUESTION, text: `${QUESTION}\n\n❯ 1. ${OPTIONS[0].label}\n  2. ${OPTIONS[1].label}\n  3. Type something.`,
  options: [{ key: '1', label: OPTIONS[0].label, selected: true }, { key: '2', label: OPTIONS[1].label, selected: false }, { key: '3', label: 'Type something.', selected: false, needsText: true }], footer: null });

interface Hub { perms: any[]; dialog: any | null; state: string; expiredRequest?: any; history: any[] }
let historyBytes = 0, historyCalls = 0;
async function stage(page: Page, hub: Hub, delays = { tree: 5, history: 175 }) {
  // 0.26.23: these tests change the list here, where the hub cannot see it, so the list is served without a version
  // (the phone then reads it every 5 s, as from an older hub) and a request that would wait is answered at once
  await page.route('**/api/tree*', async (route: Route) => {
    const res = await route.fetch({ url: route.request().url().replace(/\?.*$/, '') }).catch(() => null);
    const json = res && await res.json().catch(() => null);
    if (!res || !json?.machines) { await route.fallback().catch(() => {}); return; }
    delete json.version;
    for (const m of json.machines) {
      const mine = m.dirs.some((d: any) => d.sessions.some((s: any) => s.sessionId === HUB_ID));
      m.permissions = m.permissions.filter((p: any) => p.sessionId !== HUB_ID);
      if (mine) m.permissions.push(...hub.perms);
      for (const d of m.dirs) for (const s of d.sessions) if (s.sessionId === HUB_ID) Object.assign(s, { state: hub.state, dialog: hub.dialog, expiredRequest: hub.expiredRequest ?? null, pending: hub.perms.length });
    }
    await new Promise(r => setTimeout(r, delays.tree));
    await route.fulfill({ response: res, json }).catch(() => {});
  });
  await page.route(`**/sessions/${HUB_ID}/history*`, async (route: Route) => {
    await new Promise(r => setTimeout(r, delays.history));
    // like the hub: the last `limit` entries, the ones before a line, or (0.26.23) the ones after a line
    const q = new URL(route.request().url()).searchParams, limit = Number(q.get('limit')) || 80, after = Number(q.get('afterLine')), before = Number(q.get('beforeLine'));
    const entries = q.get('afterLine') ? hub.history.filter(e => e.line > after).slice(0, limit) : (q.get('beforeLine') ? hub.history.filter(e => e.line < before) : hub.history).slice(-limit);
    historyBytes += JSON.stringify(entries).length; historyCalls++;
    await route.fulfill({ json: { sessionId: '', entries, nextLine: hub.history.length + 1, totalLines: hub.history.length } }).catch(() => {});
  });
}

async function openSession(browser: any, baseURL: string, hub: Hub, name: string) {
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: VP, colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
  const page: Page = await phone.newPage();
  await stage(page, hub);
  await page.goto(new URL(grant.webUrl).pathname + new URL(grant.webUrl).hash);
  await page.getByLabel('Device name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Pair this device' }).click();
  await page.locator('.m-row').filter({ hasText: HUB }).click();
  return { page, close: async () => { await admin.close(); await phone.close(); } };
}

/** Samples the dock every animation frame: for how long an expanded card (any kind) was on screen. */
async function watchCards(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__cards = { expandedMs: 0, kinds: [] as string[], first: 0, last: 0, t0: performance.now() };
    let prev = performance.now();
    const tick = () => {
      const now = performance.now();
      const card = document.querySelector('[data-testid="pinned-cards"] article.m-card');
      if (card) {
        w.__cards.expandedMs += now - prev;
        const kind = card.getAttribute('data-testid') || '';
        if (!w.__cards.kinds.includes(kind)) w.__cards.kinds.push(kind);
        w.__cards.first ||= now - w.__cards.t0; w.__cards.last = now - w.__cards.t0;
      }
      prev = now;
      w.__raf = requestAnimationFrame(tick);
    };
    w.__raf = requestAnimationFrame(tick);
  });
  return async () => page.evaluate(() => { const w = window as any; cancelAnimationFrame(w.__raf); return { expandedMs: Math.round(w.__cards.expandedMs), kinds: w.__cards.kinds, firstMs: Math.round(w.__cards.first), lastMs: Math.round(w.__cards.last) }; });
}

const baseHistory = [{ uuid: null, parentUuid: null, rawType: null, timestamp: ago(5), isSidechain: false, type: 'user', blocks: [{ kind: 'text', text: 'Release 0.26.21.' }], line: 1 }];

test('an answered question never comes back as an expanded terminal dialog while the hub catches up', async ({ browser, baseURL }) => {
  test.setTimeout(60000);
  const hub: Hub = { perms: [request('lat-q1')], dialog: terminalDialog('term-1'), state: 'permission', history: baseHistory };
  const { page, close } = await openSession(browser, baseURL!, hub, 'Latency phone');
  try {
    // the hub as in production: the answer takes ~190 ms, the request leaves the tree at once, the terminal dialog of
    // the same question stays on the session node for 3 s more (typical; 1.5-6 s), then the session works
    await page.route('**/permissions/lat-q1/respond', async (route: Route) => {
      await new Promise(r => setTimeout(r, 190));
      hub.perms = [];
      setTimeout(() => { hub.dialog = null; hub.state = 'working'; }, 3000);
      await route.fulfill({ json: { ok: true } });
    });
    const card = page.getByTestId('pinned-cards').getByTestId('wait-question');
    await expect(card).toBeVisible();
    await card.getByText(OPTIONS[0].label).click();
    const stop = await watchCards(page);
    await expect(page.getByTestId('answered-card')).toContainText(`0.26.21 → ${OPTIONS[0].label}`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${shots}/0.26.21-after-answer.png` });
    // two phone polls and the hub's own refresh pass
    await page.waitForTimeout(9500);
    const seen = await stop();
    console.log(`[answer-latency] expanded card on screen after the answer: ${seen.expandedMs} ms (${seen.kinds.join(', ') || 'none'}; from ${seen.firstMs} to ${seen.lastMs} ms after the tap)`);
    expect(seen.kinds).toEqual([]);
    expect(seen.expandedMs).toBe(0);
    // and the dock is gone once the hub has caught up
    await expect(page.getByTestId('pinned-cards')).toHaveCount(0);
  } finally { await close(); }
});

test('a terminal dialog Claude Code did not take, and a new question, still show after an answer', async ({ browser, baseURL }) => {
  test.setTimeout(60000);
  const hub: Hub = { perms: [request('lat-q2')], dialog: terminalDialog('term-2'), state: 'permission', history: baseHistory };
  const { page, close } = await openSession(browser, baseURL!, hub, 'Latency phone 2');
  try {
    // the answer is delivered, but the agent finds the dialog still open and reports it as unapplied
    await page.route('**/permissions/lat-q2/respond', async (route: Route) => {
      hub.perms = [];
      hub.expiredRequest = { ...request('lat-q2'), expiredAt: new Date().toISOString(), by: 'unapplied', unapplied: { decision: 'allow', message: null, answers: [OPTIONS[0].label], at: new Date().toISOString() } };
      await route.fulfill({ json: { ok: true } });
    });
    await page.getByTestId('pinned-cards').getByTestId('wait-question').getByText(OPTIONS[0].label).click();
    await expect(page.getByTestId('pinned-cards').getByTestId('wait-dialog')).toBeVisible({ timeout: 8000 });
    // another dialog in the terminal (not the answered one) is shown too
    hub.expiredRequest = null; hub.dialog = { ...terminalDialog('term-3'), question: 'Do you trust the files in this folder?', kind: 'permission' };
    await expect(page.getByTestId('pinned-cards').getByTestId('wait-dialog')).toContainText('Do you trust the files in this folder?', { timeout: 8000 });
    // and so is the next request of the session
    hub.dialog = null; hub.perms = [{ ...request('lat-q3'), toolInput: { questions: [{ question: 'Second confirmation: release outside the window?', header: 'Main 2/2', multiSelect: false, options: OPTIONS }] } }];
    await expect(page.getByTestId('pinned-cards').getByTestId('wait-question')).toContainText('Second confirmation', { timeout: 8000 });
  } finally { await close(); }
});

// 0.28.0 (owner, 9.12.2026, #10240): the mail to approve was in the option previews, but the phone showed no previews
// and sent the form with one tap. Now the mail is quoted above the options and the tap only picks.
test('0.28.0: a mail to approve is quoted on the phone; a tap on an option picks it, Send answer sends', async ({ browser, baseURL }) => {
  test.setTimeout(60000);
  const MAIL = 'Do: jordan@example.com\nBCC: contact-group@example.com\nTemat: Re: Support Request\n\nHello Jordan,\n\nthank you for the detailed report. We found the cause and it is on our side.\n\n- Messenger: fixed today\n- WhatsApp: next week\n\nBest regards\nAlex';
  const mail = { ...request('mail-q'), toolInput: { questions: [{ question: 'Ticket #10240: send this reply from Freshdesk?', header: 'Reply', multiSelect: false, options: [
    { label: 'Send, keep open (Recommended)', description: 'The reply goes out with BCC.', preview: MAIL }, { label: 'Send and resolve', description: 'The ticket is resolved.', preview: MAIL }, { label: 'Not yet', description: 'Nothing goes out.' }] }] } };
  const hub: Hub = { perms: [mail], dialog: null, state: 'permission', history: baseHistory };
  const { page, close } = await openSession(browser, baseURL!, hub, 'Mail phone');
  try {
    const sent: any[] = [];
    await page.route('**/permissions/mail-q/respond', async (route: Route) => { sent.push(route.request().postDataJSON()); hub.perms = []; await route.fulfill({ json: { ok: true } }); });
    const card = page.getByTestId('pinned-cards').getByTestId('wait-question');
    const quote = card.getByTestId('msg-quote');
    await expect(quote).toBeVisible();
    await expect(quote.locator('dt')).toHaveText(['Do', 'BCC', 'Temat']);
    await expect(quote.locator('.msg-body li')).toHaveText(['Messenger: fixed today', 'WhatsApp: next week']);
    await expect(card.getByTestId('opt-preview-quoted')).toHaveCount(2);
    await page.screenshot({ path: `${shots}/0.28.0-mail-quote.png`, fullPage: true });
    await card.getByText('Send and resolve').click();
    await page.waitForTimeout(800);
    expect(sent).toEqual([]);
    await card.getByRole('button', { name: 'Send answer' }).click();
    const sheet = page.getByRole('dialog');
    if (await sheet.isVisible().catch(() => false)) await sheet.getByRole('button', { name: /^(Send|Confirm|Yes)/ }).first().click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ decision: 'allow', answers: ['Send and resolve'] });
  } finally { await close(); }
});

// a long conversation: 600 entries, markdown answers and tool calls, like a release session after a few hours
const longHistory = Array.from({ length: Number(process.env.LAT_ENTRIES || 600) }, (_, i) => {
  const base = { uuid: null, parentUuid: null, rawType: null, timestamp: ago(600 - i), isSidechain: false, line: i + 1 };
  if (i % 4 === 0) return { ...base, type: 'user', blocks: [{ kind: 'text', text: `Step ${i}: check the deploy log and report what changed since the last release.` }] };
  if (i % 4 === 1) return { ...base, type: 'assistant', messageId: `m${i}`, blocks: [{ kind: 'text', text: `## Result ${i}\n\nThe hub runs **0.26.19**; both agents answered.\n\n- \`server/src/hub.mts\` refreshed in 3 s\n- \`agent/src/server.mts\` kept the screen for 1.5 s\n\n| step | time |\n|---|---|\n| respond | 186 ms |\n| history | 175 ms |\n\nNext I will run the tests.` }, { kind: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `npm --prefix server test -- --test-name-pattern "case ${i}"` } }] };
  if (i % 4 === 2) return { ...base, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: `t${i - 1}`, content: `ok ${i} - passes\n`.repeat(20), isError: false }] };
  return { ...base, type: 'assistant', messageId: `m${i}`, blocks: [{ kind: 'text', text: `All ${i} checks pass. See [the report](https://example.org/report/${i}) and \`notes/run-${i}.md\`.` }] };
});

// A measurement, run on demand: LONGHALL_PERF=1 node mobile-runner.mjs answer-latency -g "typing"
test('typing in a long conversation does not render the conversation again', async ({ browser, baseURL }) => {
  test.skip(!process.env.LONGHALL_PERF, 'measurement: set LONGHALL_PERF=1');
  test.setTimeout(120000);
  const hub: Hub = { perms: [], dialog: null, state: 'idle', history: longHistory };
  const { page, close } = await openSession(browser, baseURL!, hub, 'Latency phone 3');
  try {
    await expect(page.locator('.m-transcript .m-msg-assistant').first()).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const cpu = async () => { const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x: any) => [x.name, x.value])); return { script: m.ScriptDuration, layout: m.LayoutDuration + m.RecalcStyleDuration }; };
    const box = page.getByLabel('Message', { exact: true });
    await box.click();
    await page.waitForTimeout(300);
    // renderer CPU time for 40 key presses (no throttling: CPU time, not waiting time)
    const a = await cpu();
    await page.keyboard.type('Check the deploy log now and tell me more', { delay: 30 });
    await page.waitForTimeout(300);
    const b = await cpu();
    const perKey = (v: number) => Math.round(v * 1000 / 40 * 10) / 10;
    console.log(`[answer-latency] ${longHistory.length} entries: per key press ${perKey(b.script - a.script)} ms script, ${perKey(b.layout - a.layout)} ms style and layout`);
    // one idle poll cycle (history, inbox, tree): what the screen costs while nothing changes
    const c = await cpu();
    await page.waitForTimeout(10500);
    const d = await cpu();
    console.log(`[answer-latency] ${longHistory.length} entries: 10 s idle (two polls) ${Math.round((d.script - c.script) * 1000)} ms script, ${Math.round((d.layout - c.layout) * 1000)} ms style and layout`);
    // a working session: two new entries before every poll, for 20 s (four polls)
    const e = await cpu(); const calls0 = historyCalls, bytes0 = historyBytes;
    const grow = setInterval(() => { const n = hub.history.length; hub.history = [...hub.history,
      { uuid: null, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, line: n + 1, type: 'assistant', messageId: `g${n}`, blocks: [{ kind: 'text', text: `Step ${n} done.` }, { kind: 'tool_use', id: `g-t${n}`, name: 'Bash', input: { command: `echo ${n}` } }] },
      { uuid: null, parentUuid: null, rawType: null, timestamp: new Date().toISOString(), isSidechain: false, line: n + 2, type: 'user', blocks: [{ kind: 'tool_result', toolUseId: `g-t${n}`, content: 'ok', isError: false }] }]; }, 2500);
    await page.waitForTimeout(20500);
    clearInterval(grow);
    const f = await cpu();
    console.log(`[answer-latency] ${longHistory.length} entries: 20 s with new entries at every poll ${Math.round((f.script - e.script) * 1000)} ms script, ${Math.round((f.layout - e.layout) * 1000)} ms style and layout; history ${historyCalls - calls0} requests, ${Math.round((historyBytes - bytes0) / 1024)} kB; ${await page.locator('.m-transcript *').count()} elements in the conversation`);
  } finally { await close(); }
});
