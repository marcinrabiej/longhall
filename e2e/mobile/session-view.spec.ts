// 0.25.2: the phone session view modelled on the Claude Code app - consecutive tool calls collapsed into one group row
// (summary, failure marker, spinner and current step while working, expandable to the single rows), Antigravity tool
// rows that read like Claude's (path targets, MCP calls, checklists, questions) and the Antigravity permission dialog
// answered with Allow once / Allow in this conversation / Deny through the confirmation sheet (POST agy-decision).
// The disposable hub (server/test/mobile-hub.mts) serves the sessions; this spec replaces the history of two sessions
// and the Antigravity dialog in the browser (page.route), so it does not depend on what other specs answered.
// Screenshots: LONGHALL_MOBILE_SHOTS (default screenshots/phone), files 0.25.2-*.png.
import { test, expect, type Page, type Route } from '@playwright/test';
import { fits, shots } from './phone-helpers';
const token = 'synthetic-local-mobile-admin-token';
const VP = { width: 360, height: 740 };
const HUB_ID = 'dddddddd-0000-0000-0000-000000000004';
const AGY_ID = 'ffffffff-0000-0000-0000-000000000006';
const HUB = 'Refactor the hub attention long-poll and the notification delivery for Android phones';
const AGY = 'Landing page copy review and accessibility pass for the pricing section';

const ago = (min: number) => new Date(Date.now() - min * 60e3).toISOString();
const L = (list: any[]) => list.map((e, i) => ({ uuid: null, parentUuid: null, rawType: null, timestamp: ago(20 - i * 0.1), isSidechain: false, ...e, line: i + 1 }));
const call = (id: string, name: string, input: any) => ({ kind: 'tool_use', id, name, input });
const done = (id: string, content: string, isError = false) => ({ type: 'user', blocks: [{ kind: 'tool_result', toolUseId: id, content, isError }] });
const asst = (messageId: string, ...blocks: any[]) => ({ type: 'assistant', messageId, blocks });

// a busy Claude turn: one checklist row, then 8 calls without text between them, the last one still running
const hubHistory = L([
  { type: 'user', blocks: [{ kind: 'text', text: 'Fix the flaky attention test and run the whole server suite.' }] },
  // 0.26.10: an image sent from the phone (its upload path) shows as a thumbnail
  { type: 'user', blocks: [{ kind: 'text', text: 'Attached image:\n/home/u/.local/state/longhall/uploads/2026-12-05T11-14-38-337Z-dddddddd-ccd82f.png' }] },
  asst('h1', { kind: 'text', text: 'I will track the work in a checklist and start with the failing test.' }, call('h-todo', 'TodoWrite', { todos: [{ status: 'completed', content: 'Reproduce the failure', activeForm: 'Reproducing' }, { status: 'in_progress', content: 'Fix the revoke wait', activeForm: 'Fixing' }, { status: 'pending', content: 'Run the suite', activeForm: 'Running' }] })),
  done('h-todo', 'Todos have been modified successfully.'),
  asst('h2', { kind: 'thinking', text: 'Hidden reasoning.' }, call('h-1', 'Bash', { command: 'npm --prefix server test -- --test-name-pattern "revoke"' })),
  done('h-1', 'not ok 1 - cancels the wait when the device is revoked', true),
  asst('h3', call('h-2', 'Read', { file_path: '/home/dev/longhall-engine/server/src/attention.mts' })),
  done('h-2', 'export class Attention {}'),
  asst('h4', call('h-3', 'Read', { file_path: '/home/dev/longhall-engine/server/src/devices.mts' })),
  done('h-3', 'export function revoke() {}'),
  asst('h5', call('h-4', 'Grep', { pattern: 'waits\\.', path: '/home/dev/longhall-engine/server/src' })),
  done('h-4', 'server/src/attention.mts'),
  asst('h6', call('h-5', 'Edit', { file_path: '/home/dev/longhall-engine/server/src/attention.mts', old_string: 'revoke(id) {}', new_string: 'revoke(id) { this.wake(id); }' })),
  done('h-5', 'The file has been updated.'),
  asst('h7', call('h-6', 'Edit', { file_path: '/home/dev/longhall-engine/server/src/devices.mts', old_string: 'revoke()', new_string: 'revoke(attention)' })),
  done('h-6', 'The file has been updated.'),
  asst('h8', call('h-7', 'Bash', { command: 'npm --prefix server run build' })),
  done('h-7', 'built'),
  asst('h9', call('h-8', 'Bash', { command: 'npm --prefix server test', description: 'Run the server suite' })),
]);

// an Antigravity turn with the real tool names and input keys of a live session
const agyHistory = L([
  { type: 'user', blocks: [{ kind: 'text', text: 'Review the pricing section copy, file an issue for missing labels and run an accessibility check.' }] },
  asst('g1', { kind: 'text', text: 'Reading the component and the issue tracker first.' },
    call('g-1', 'read_file', { Path: '/home/dev/acme-site/src/components/Pricing.astro', StartLine: 10, EndLine: 160 }),
    call('g-2', 'call_mcp_tool', { ServerName: 'github', ToolName: 'create_issue', Arguments: { title: 'Pricing cards lack accessible names', labels: ['a11y'] } }),
    call('g-3', 'edit_file', { Path: '/home/dev/acme-site/src/components/Pricing.astro', Target: '<article class="plan">', Replacement: '<article class="plan" aria-labelledby="plan-title">' }),
    call('g-4', 'write_file', { Path: '/home/dev/acme-site/notes/a11y.md', Content: '# Accessibility notes\n\n- plan cards labelled', Overwrite: true })),
  done('g-1', '<section class="pricing">'), done('g-2', '{"number": 42}'), done('g-3', 'ok'), done('g-4', 'ok'),
  asst('g2', { kind: 'text', text: 'Labels added. Updating the plan and asking about the contrast fix.' },
    call('g-5', 'update_steps', { steps: [{ status: 'done', title: 'Read the component' }, { status: 'done', title: 'File the issue' }, { status: 'in_progress', title: 'Fix the contrast' }, { status: 'pending', title: 'Run Lighthouse' }, { status: 'pending', title: 'Report' }] }),
    call('g-6', 'AskUserQuestion', { questions: [{ question: 'Which contrast fix should I use for the plan prices?', header: 'Contrast fix', multiSelect: false, options: [{ label: 'Darker text' }, { label: 'Lighter background' }] }] })),
  done('g-5', 'ok'), done('g-6', 'Darker text'),
  asst('g3', { kind: 'text', text: 'Next: Lighthouse (waiting for your approval).' }, call('g-7', 'run_command', { CommandLine: 'npx lighthouse http://localhost:4321/pricing --only-categories=accessibility --output=json --quiet', BypassSandbox: false, WaitMsBeforeAsync: 500, toolSummary: 'Run Lighthouse' })),
]);

const agyDialog = { id: 'agy-dialog-252', kind: 'permission', question: 'Run this command?', text: 'npx lighthouse http://localhost:4321/pricing --only-categories=accessibility --output=json --quiet', options: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'Yes, for this conversation', selected: false }, { key: '3', label: 'No', selected: false }], footer: null };
const agyChoices = [{ decision: 'yes', key: '1', label: 'Allow once' }, { decision: 'session', key: '2', label: 'Allow npx in this conversation' }, { decision: 'no', key: '3', label: 'Deny' }];

const hub = { state: 'working' };
const extraPerms: any[] = [];
async function stage(page: Page, decisions: any[], replies: any[]) {
  // 0.26.23: the list is changed here, where the hub cannot see it, so it is served without a version (the phone then
  // reads it every 5 s, as from an older hub) and a request that would wait on the hub is answered at once
  await page.route('**/api/tree*', async (route: Route) => {
    // a request the page dropped (navigation, pairing reload) is just let go
    const res = await route.fetch({ url: route.request().url().replace(/\?.*$/, '') }).catch(() => null);
    const json = res && await res.json().catch(() => null);
    if (!res || !json?.machines) { await route.fallback().catch(() => {}); return; }
    delete json.version;
    for (const m of json.machines) for (const d of m.dirs) for (const s of d.sessions) {
      if (s.sessionId === HUB_ID) Object.assign(s, { state: hub.state, dialog: null });
      if (s.sessionId === AGY_ID) Object.assign(s, { state: 'waiting', dialog: agyDialog, agy: { ...s.agy, permissionChoices: agyChoices } });
    }
    for (const m of json.machines) m.permissions = m.permissions.filter((p: any) => p.sessionId !== HUB_ID && p.sessionId !== AGY_ID);
    for (const m of json.machines) if (m.dirs.some((d: any) => d.sessions.some((x: any) => x.sessionId === HUB_ID))) m.permissions.push(...extraPerms);
    await route.fulfill({ response: res, json }).catch(() => {});
  });
  // 0.26.23: like the hub, afterLine gives only the entries after that line
  const history = (entries: any[]) => async (route: Route) => { const after = new URL(route.request().url()).searchParams.get('afterLine'); return route.fulfill({ json: { sessionId: '', entries: after ? entries.filter(e => e.line > Number(after)) : entries, nextLine: entries.length + 1, totalLines: entries.length } }); };
  await page.route(`**/sessions/${HUB_ID}/history*`, history(hubHistory));
  await page.route(`**/sessions/${AGY_ID}/history*`, history(agyHistory));
  await page.route('**/image?upload=*', async (route: Route) => route.fulfill({ json: { mediaType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } }));
  await page.route('**/agy-decision', async (route: Route) => {
    decisions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await route.fulfill({ json: replies.shift() ?? { ok: true, closed: true } });
  });
}

test('session view: grouped tool calls, Antigravity tool rows, Antigravity permission buttons', async ({ browser, baseURL }) => {
  test.setTimeout(90000);
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: VP, colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    const page = await phone.newPage();
    const decisions: any[] = [];
    const replies: any[] = [{ ok: true, closed: true }, { ok: true, closed: false }];
    await stage(page, decisions, replies);
    await page.goto(new URL(grant.webUrl).pathname + new URL(grant.webUrl).hash);
    await page.getByLabel('Device name', { exact: true }).fill('Session view test phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await expect(page.getByRole('heading', { name: /^Sessions/ })).toBeVisible();

    // Claude, working: the checklist keeps its own row; 8 calls collapse into one group with the current step
    await page.locator('.m-row').filter({ hasText: HUB }).click();
    await expect(page.locator('.m-head-session h1')).toHaveText(HUB);
    const sentImage = page.getByTestId('sent-image');
    await expect(sentImage).toHaveCount(1);
    await expect(sentImage).toHaveAttribute('src', /^data:image\/png;base64,/);
    await expect(page.getByText('Attached image:')).toHaveCount(0);
    // 0.26.11: the session menu - stats like the panel, Restart confirmed in the sheet (Close is not offered)
    const restarts: any[] = [];
    await page.route(`**/sessions/${HUB_ID}/restart`, async (route: Route) => { restarts.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); });
    await page.getByTestId('session-menu-open').click();
    const menu = page.getByTestId('session-menu');
    await expect(menu).toContainText('Folder');
    await expect(menu).toContainText('~/longhall-engine');
    await expect(menu).toContainText('Machine');
    // 0.26.12: the panel's whole session panel - usage tiles, Info rows - and Close
    await expect(menu.getByText('Usage', { exact: true })).toBeVisible();
    await expect(menu.getByTestId('usage-tiles').or(menu.getByText('No token counts in this session yet.'))).toBeVisible();
    await expect(menu).toContainText('State from');
    await expect(menu).toContainText(HUB_ID);
    await expect(menu.getByTestId('menu-kill')).toBeVisible();
    await fits(page);
    await page.screenshot({ path: `${shots}/0.26.11-session-menu.png` });
    await menu.getByTestId('menu-restart').click();
    await expect(page.getByRole('heading', { name: 'Restart this session?' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Restart', exact: true }).click();
    await expect.poll(() => restarts.length).toBe(1);
    expect(restarts[0]).toEqual({ confirm: true });
    await expect(page.getByTestId('session-menu')).toHaveCount(0);
    await expect(page.locator('.m-tool[data-tool="TodoWrite"] .m-tool-head')).toContainText('Todos · 1/3 done · Fix the revoke wait');
    const groups = page.getByTestId('tool-group');
    await expect(groups).toHaveCount(1);
    const group = groups.first();
    const head = group.locator(':scope > .m-tool-head');
    await expect(group).toHaveAttribute('data-count', '8');
    await expect(head.locator('.m-tgroup-sum')).toHaveText('Ran 3 commands, read 2 files, ran a search, edited 2 files');
    await expect(head.locator('.m-tgroup-fail')).toHaveText('1');
    await expect(head.getByTestId('tool-group-step')).toHaveText('Bash · npm --prefix server test');
    await expect(head.locator('.m-spin')).toHaveCount(1);
    await expect(group.locator('.m-tgroup-body')).toHaveCount(0);
    await expect(page.getByText('Hidden reasoning.')).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: `${shots}/0.25.2-1-group-collapsed.png` });

    // tap: the single rows, each still expandable; the running call keeps its spinner
    await head.click();
    const rows = group.locator('.m-tgroup-body > .m-tool');
    await expect(rows).toHaveCount(8);
    await expect(rows.nth(0)).toHaveClass(/m-tool-err/);
    await expect(rows.nth(4).locator('.m-tool-head')).toContainText('Edit · ~/longhall-engine/server/src/attention.mts');
    await expect(rows.nth(7).locator('.m-spin')).toHaveCount(1);
    await rows.nth(4).locator('.m-tool-head').click();
    await expect(rows.nth(4).locator('.m-tool-body')).toContainText('+ revoke(id) { this.wake(id); }');
    // only the opened row turns its caret, not the other rows inside the open group
    expect(await rows.nth(5).locator('.m-tool-caret').evaluate(el => getComputedStyle(el).transform)).toBe('none');
    await fits(page);
    await group.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${shots}/0.25.2-2-group-expanded.png` });
    await head.click();
    await expect(group.locator('.m-tgroup-body')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to sessions' }).click();

    // Antigravity: tool rows read like Claude's, never raw JSON
    await page.locator('.m-row').filter({ hasText: AGY }).click();
    await expect(page.locator('.m-head-session h1')).toHaveText(AGY);
    const agyGroup = page.getByTestId('tool-group').first();
    await expect(agyGroup.locator('.m-tgroup-sum')).toHaveText('Read a file, made an MCP call, edited a file, wrote a file');
    await agyGroup.locator(':scope > .m-tool-head').click();
    const read = agyGroup.locator('.m-tool[data-tool="read_file"]');
    await expect(read.locator('.m-tool-head')).toHaveText(/Read · ~\/acme-site\/src\/components\/Pricing\.astro/);
    await expect(read.locator('.m-tool-head')).not.toContainText('EndLine');
    await read.locator('.m-tool-head').click();
    await expect(read.locator('.m-tool-body')).toContainText('(lines 10-160)');
    const mcp = agyGroup.locator('.m-tool[data-tool="call_mcp_tool"]');
    await expect(mcp.locator('.m-tool-head')).toContainText('github · create_issue');
    await expect(mcp.locator('.m-tool-head')).not.toContainText('{');
    await mcp.locator('.m-tool-head').click();
    await expect(mcp.locator('.m-tool-body')).toContainText('"title": "Pricing cards lack accessible names"');
    await expect(agyGroup.locator('.m-tool[data-tool="edit_file"] .m-tool-head')).toContainText('Edit · ~/acme-site/src/components/Pricing.astro');
    await expect(agyGroup.locator('.m-tool[data-tool="write_file"] .m-tool-head')).toContainText('Write · ~/acme-site/notes/a11y.md');
    await expect(page.locator('.m-tool[data-tool="update_steps"] .m-tool-head')).toContainText('Plan · 2/5 done · Fix the contrast');
    const question = page.locator('.m-tool[data-tool="AskUserQuestion"]');
    await expect(question).toContainText('Question · Contrast fix');
    await expect(question).toContainText('→ Darker text');
    // no answer buttons on an answered question (its folding header is a button since 0.26.1)
    await expect(question.locator('button:not(.m-tool-head)')).toHaveCount(0);
    await expect(page.locator('.m-tool[data-tool="run_command"] .m-tool-head')).toContainText('Bash · npx lighthouse');

    await agyGroup.locator(':scope > .m-tool-head').click();
    // the permission dialog: three buttons, each sent at once (0.25.4, no sheet), POST agy-decision with confirm:true
    const card = page.getByTestId('pinned-cards').getByTestId('wait-dialog');
    await expect(card.getByTestId('agy-allow-once')).toHaveText('Allow once');
    await expect(card.getByTestId('agy-allow-session')).toHaveText('Allow in this conversation');
    await expect(card.getByTestId('agy-deny')).toHaveText('Deny');
    await expect(card).toContainText('npx lighthouse http://localhost:4321/pricing');
    await expect(card).not.toContainText('must be answered in the terminal');
    await expect(card.locator('.m-btn-option')).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: `${shots}/0.25.2-3-antigravity-permission.png` });
    await card.getByTestId('agy-allow-once').click();
    // 0.26.9: the answered card hides at once, without a "Response sent" toast
    await expect(card).toHaveCount(0);
    await expect(page.getByText('Response sent.')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => decisions.length).toBe(1);
    expect(decisions[0].url).toContain(`/api/machines/test-node/sessions/${AGY_ID}/agy-decision`);
    expect(decisions[0].body).toEqual({ dialogId: 'agy-dialog-252', decision: 'yes', confirm: true });
    // agy did not take the answer: the phone says so and the card comes back (the synthetic dialog stays: reopen it)
    await page.getByRole('button', { name: 'Back to sessions' }).click();
    await page.locator('.m-row').filter({ hasText: AGY }).click();
    await card.getByTestId('agy-deny').click();
    await expect(page.getByRole('alert')).toHaveText('Sent, but Antigravity still shows the dialog - answer it on the computer');
    await expect(card.getByTestId('agy-deny')).toBeVisible();
    expect(decisions[1].body).toEqual({ dialogId: 'agy-dialog-252', decision: 'no', confirm: true });

    // 0.25.4: screenshots in a message - pasted and picked, uploaded first, then sent as paths (Claude)
    hub.state = 'idle';
    const uploads: any[] = [], sends: any[] = [];
    await page.route(`**/sessions/${HUB_ID}/upload`, async (route: Route) => { uploads.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true, path: `/home/u/.local/state/longhall/uploads/shot-${uploads.length}.png`, bytes: 68 } }); });
    await page.route(`**/sessions/${HUB_ID}/send`, async (route: Route) => { sends.push(route.request().postDataJSON()); await route.fulfill({ json: { ok: true } }); });
    await page.getByRole('button', { name: 'Back to sessions' }).click();
    await page.locator('.m-row').filter({ hasText: HUB }).click();
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await page.getByLabel('Message', { exact: true }).evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, PNG);
    await page.getByTestId('image-picker').setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
    await expect(page.getByTestId('attachments').locator('img')).toHaveCount(2);
    await fits(page);
    await page.screenshot({ path: `${shots}/0.25.4-composer-images.png` });
    await page.getByLabel('Message', { exact: true }).fill('Look at this');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => sends.length).toBe(1);
    expect(uploads.map(u => u.mediaType)).toEqual(['image/png', 'image/png']);
    expect(sends[0]).toEqual({ text: 'Look at this\n\n/home/u/.local/state/longhall/uploads/shot-1.png\n/home/u/.local/state/longhall/uploads/shot-2.png', confirm: true });
    await expect(page.getByTestId('attachments')).toHaveCount(0);
    // 0.26.9: an image without text is sent too (a bare path starts with "/" and the hub refused it as a slash command)
    await page.getByTestId('image-picker').setInputFiles({ name: 'only.png', mimeType: 'image/png', buffer: Buffer.from(PNG, 'base64') });
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect.poll(() => sends.length).toBe(2);
    expect(sends[1]).toEqual({ text: 'Attached image:\n/home/u/.local/state/longhall/uploads/shot-3.png', confirm: true });
    // 0.26.9: one frame: the focused text area draws no square ring inside the rounded box, which takes the accent
    const composer = page.getByLabel('Message', { exact: true });
    await composer.focus();
    expect(await composer.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('none');
    expect(await page.locator('.m-compose-box').evaluate(el => getComputedStyle(el).borderTopColor)).toBe('rgb(217, 119, 87)');

    const me = await (await page.request.get('/api/devices/me', { headers: { 'x-longhall-client': 'device' } })).json();
    expect((await admin.request.post(`/api/devices/${me.device.id}/revoke`, { data: {} })).ok()).toBe(true);
  } finally { await Promise.allSettled([admin.close(), phone.close()]); }
});

// 0.26.14 (owner, 6.12): a long question stays compact (two lines, options in view, one tap answers and collapses it);
// a send while the machine is away for a moment waits it out; a refused send stays in the conversation with Retry/Edit
test('session view: compact long question, send retried while the machine is away, failed send keeps the keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(90000);
  const admin = await browser.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  await admin.addCookies([{ name: 'longhall_sid', value: 'synthetic-mobile-panel-session', url: baseURL!, httpOnly: true, sameSite: 'Strict' }]);
  const phone = await browser.newContext({ baseURL, viewport: VP, colorScheme: 'dark', hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const grant = await (await admin.request.post('/api/devices/pairing', { data: { readonly: false } })).json();
    const page = await phone.newPage();
    const long = 'Longhall 0.26.13 is ready on the release branch and every test passes except two pairing tests that fail on main as well. The phone gets a Usage screen opened from Settings, with a card per provider and its plan, every account under its own name and a large percentage with a coloured bar. I recommend deploying it on your machines now; the public repository waits for Monday.';
    extraPerms.length = 0;
    extraPerms.push({ id: 'long-q', sessionId: HUB_ID, event: 'PermissionRequest', toolName: 'AskUserQuestion', createdAt: ago(1), expiresAt: new Date(Date.now() + 3600e3).toISOString(),
      toolInput: { questions: [{ question: long, header: '0.26.13', multiSelect: false, options: [
        { label: 'Merge, push and deploy (Recommended)', description: 'Push the release branch and main, deploy the hub, both agents and the APK; the phone shows the update banner.' },
        { label: 'Not yet', description: 'Everything stays on the local branch and keeps running 0.26.12; you can say what to change.' }] }] } });
    const answers: any[] = [];
    await stage(page, [], []);
    await page.route('**/permissions/long-q/respond', async (route: Route) => { answers.push(route.request().postDataJSON()); extraPerms.length = 0; await route.fulfill({ json: { ok: true } }); });
    await page.goto(new URL(grant.webUrl).pathname + new URL(grant.webUrl).hash);
    await page.getByLabel('Device name', { exact: true }).fill('Compact test phone');
    await page.getByRole('button', { name: 'Pair this device' }).click();
    await page.locator('.m-row').filter({ hasText: HUB }).click();
    const card = page.getByTestId('pinned-cards').getByTestId('wait-question');
    await expect(card).toBeVisible();
    // 0.26.19 (owner, 7.12): the whole question, never clamped; long option notes one line until "Show all"
    const legend = card.locator('legend');
    const lines = await legend.evaluate(el => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight || '20')));
    expect(lines).toBeGreaterThan(3);
    expect(await legend.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    const note = card.locator('.m-option-desc').first();
    expect(await note.evaluate(el => el.scrollHeight > el.clientHeight + 1)).toBe(true);
    await expect(card.getByTestId('question-more')).toHaveText('Show all');
    await page.screenshot({ path: `${shots}/0.26.19-whole-question.png` });
    await card.getByTestId('question-more').click();
    expect(await note.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    expect(await legend.evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await card.getByTestId('question-more').click();
    await card.getByText('Merge, push and deploy (Recommended)').scrollIntoViewIfNeeded();
    // one tap answers and the card collapses to one line at once
    await card.getByText('Merge, push and deploy (Recommended)').click();
    await expect(page.getByTestId('answered-card')).toContainText('0.26.13 → Merge, push and deploy (Recommended)');
    await expect.poll(() => answers.length).toBe(1);
    expect(answers[0].answers).toEqual(['Merge, push and deploy (Recommended)']);

    // the machine away for a moment (an agent restart): the message waits in the conversation and then goes
    let offline = 2;
    const sent: string[] = [];
    await page.route(`**/sessions/${HUB_ID}/send`, async (route: Route) => {
      const body = route.request().postDataJSON();
      if (body.text === 'refuse me') { await route.fulfill({ status: 400, json: { error: { code: 'PARAMS', message: 'Send a plain message' } } }); return; }
      if (offline-- > 0) { await route.fulfill({ status: 503, json: { error: { code: 'OFFLINE', message: 'machine mac is offline (connection closed)' } } }); return; }
      sent.push(body.text); await route.fulfill({ json: { ok: true } });
    });
    const box = page.getByLabel('Message', { exact: true });
    await box.fill('Check the deploy log');
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(box).toHaveValue('');
    await expect(page.getByTestId('pending-msg').filter({ hasText: 'Check the deploy log' })).toContainText('Waiting for the machine…');
    await expect.poll(() => sent, { timeout: 15000 }).toEqual(['Check the deploy log']);
    await expect(box).toHaveValue('');
    // a refused send: the message stays in the conversation with Retry and Edit; the box and its focus are untouched
    await box.fill('refuse me');
    await page.getByRole('button', { name: 'Send message' }).click();
    const failed = page.getByTestId('pending-msg').filter({ hasText: 'refuse me' });
    await expect(failed).toHaveAttribute('data-status', 'failed');
    await expect(failed).toContainText('Not sent: Send a plain message');
    await expect(box).toHaveValue('');
    expect(await box.evaluate(el => document.activeElement === el)).toBe(true);
    await page.screenshot({ path: `${shots}/0.26.14-failed-send.png` });
    await failed.getByTestId('pending-edit').click();
    await expect(box).toHaveValue('refuse me');
    await expect(failed).toHaveCount(0);
  } finally { extraPerms.length = 0; await admin.close(); await phone.close(); }
});
