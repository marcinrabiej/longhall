import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionItems, attentionState, requestTitle, requestDecision, dialogDecision, TurnWatch, AttentionWaiters, deskHold, panelKind, DESK_HOLD_LOG_MS } from '../src/attention.mjs';
import { PhoneAccessService, permissionHint, type Exec } from '../src/phoneaccess.mjs';
import { mobileFixture } from './mobile-fixture.mjs';
import { request as httpRequest } from 'node:http';

/** fetch cannot change Host; the phone origin check needs it. */
function hostCall(base: string, path: string, host: string, opts: { token?: string; body?: any; origin?: string } = {}): Promise<{ status: number; headers: any; json: any }> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? null : JSON.stringify(opts.body);
    const r = httpRequest(base + path, { method: data ? 'POST' : 'GET', headers: { host, ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.origin ? { origin: opts.origin } : {}), ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => { let j: any = null; try { j = JSON.parse(b); } catch {} resolve({ status: res.statusCode!, headers: res.headers, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

const sess = (id: string, extra: any = {}) => ({ sessionId: id, name: `S-${id}`, state: 'idle', tool: 'claude', ...extra });

test('attention items: requests, terminal dialogs and forms, same rules as Waiting', () => {
  const seen = new Map<string, number>();
  const machines = [{ name: 'mac', sessions: [
    sess('a'), sess('b', { dialog: { kind: 'question', id: 'd1', baseId: 'q', question: 'Proceed with the migration?', text: '', options: [] } }),
    sess('c', { tool: 'codex', codex: { openQuestionCount: 1 } }), sess('d', { openFormIds: ['f1', 'f2'] }),
    sess('e', { state: 'ended', dialog: { kind: 'question', id: 'x', question: 'old' } }),
    sess('f', { dialog: { kind: 'menu', id: 'm', question: 'Settings' } }),
  ], perms: [
    { id: 'r1', sessionId: 'a', toolName: 'Bash', toolInput: { command: 'npm test' }, createdAt: '2026-12-02T10:00:00.000Z' },
    { id: 'r2', sessionId: 'a', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which colour?' }] }, createdAt: '2026-12-02T10:00:01.000Z' },
  ] }];
  const items = attentionItems(machines, seen, Date.parse('2026-12-02T11:00:00Z'));
  assert.deepEqual(items.map(i => [i.key, i.kind, i.title]), [
    ['perm:mac:r1', 'permission', 'Bash: npm test'],
    ['perm:mac:r2', 'question', 'Which colour?'],
    ['dialog:mac:b:q', 'question', 'Proceed with the migration?'],
    ['form:mac:c:codex', 'form', 'Codex is asking you a question'],
    ['form:mac:d:f1', 'form', 'Fill in the form'],
    ['form:mac:d:f2', 'form', 'Fill in the form'],
  ]);
  assert.equal(items[0].session, 'S-a');
  assert.equal(items[3].tool, 'codex');
  // dialogs and forms keep their first-seen time; a resolved one is forgotten
  const again = attentionItems(machines, seen, Date.parse('2026-12-02T11:05:00Z'));
  assert.equal(again.find(i => i.key === 'dialog:mac:b:q')!.since, '2026-12-02T11:00:00.000Z');
  attentionItems([{ name: 'mac', sessions: [sess('b')], perms: [] }], seen);
  assert.equal(seen.size, 0);
  // the state changes with the set, not with titles
  assert.equal(attentionState(items), attentionState(items.map(i => ({ ...i, title: 'x' }))));
  assert.notEqual(attentionState(items), attentionState(items.slice(1)));
  assert.equal(requestTitle({ toolName: 'ExitPlanMode', toolInput: {} }), 'Approve the plan');
  assert.equal(requestTitle({ toolName: 'Edit', toolInput: { file_path: '/x/'.padEnd(200, 'y') } }).length, 90);
});

test('turn watch: one done per finished turn of at least 30 s, permission prompts in between keep the turn', () => {
  const w = new TurnWatch(30_000);
  const t0 = 1_000_000;
  assert.deepEqual(w.update('mac', [sess('a', { state: 'working' })], t0), []);
  assert.deepEqual(w.update('mac', [sess('a', { state: 'permission' })], t0 + 10_000), []);
  assert.deepEqual(w.update('mac', [sess('a', { state: 'working' })], t0 + 20_000), []);
  assert.deepEqual(w.update('mac', [sess('a', { state: 'idle' })], t0 + 40_000).map(s => s.sessionId), ['a']);
  assert.deepEqual(w.update('mac', [sess('a', { state: 'idle' })], t0 + 50_000), [], 'only once');
  // short turn, Codex (reports its own end), subagent thread, background agents still running
  w.update('mac', [sess('b', { state: 'working' }), sess('c', { state: 'working', tool: 'codex' }), sess('d', { state: 'working', parentId: 'x' }), sess('g', { state: 'working' })], t0);
  assert.deepEqual(w.update('mac', [sess('b', { state: 'idle' }), sess('c', { state: 'idle', tool: 'codex' }), sess('d', { state: 'idle', parentId: 'x' }), sess('g', { state: 'idle', background: [{ id: 1 }] })], t0 + 5_000), []);
  assert.deepEqual(w.update('mac', [sess('g', { state: 'idle' })], t0 + 60_000).map(s => s.sessionId), ['g']);
  // ended or gone: no notice
  w.update('mac', [sess('h', { state: 'working' })], t0);
  assert.deepEqual(w.update('mac', [sess('h', { state: 'ended' })], t0 + 90_000), []);
});

test('0.26.1 turn watch: an open question form or terminal dialog is not the end of the turn', () => {
  const w = new TurnWatch(30_000);
  const t0 = 1_000_000;
  w.update('mac', [sess('r', { state: 'working' })], t0);
  // the release session asks (AskUserQuestion through the hook): its state is idle or waiting, the request is open
  assert.deepEqual(w.update('mac', [sess('r', { state: 'waiting' })], t0 + 40_000, new Set(['r'])), [], 'a form is not "finished"');
  assert.deepEqual(w.update('mac', [sess('r', { state: 'working' })], t0 + 50_000), []);
  assert.deepEqual(w.update('mac', [sess('r', { state: 'idle', dialog: { id: 'd', kind: 'question' } })], t0 + 60_000), [], 'nor a terminal dialog');
  assert.deepEqual(w.update('mac', [sess('r', { state: 'idle' })], t0 + 70_000).map(s => s.sessionId), ['r'], 'the real end once');
});

test('waiters wake on events, time out, and stop on abort', async () => {
  const w = new AttentionWaiters();
  const t = Date.now();
  const p = w.wait(5000); assert.equal(w.size, 1); w.wake(); await p; assert.ok(Date.now() - t < 1000); assert.equal(w.size, 0);
  await w.wait(20); const ac = new AbortController(); const q = w.wait(5000, ac.signal); ac.abort(); await q; assert.equal(w.size, 0);
});

test('phone access: tailscale states, login link, serve on and off, operator hint', async () => {
  const kv = new Map<string, any>();
  const calls: string[][] = [];
  let status: any = { BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/abc', Version: '1.104.5-t' };
  let serve: any = {};
  let serveResult = { code: 0, stdout: '', stderr: '' };
  const exec: Exec = async (_f, args) => {
    calls.push(args);
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify(status), stderr: '' };
    if (args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: JSON.stringify(serve), stderr: '' };
    if (args[0] === 'serve' && args[1] === '--bg') { if (!serveResult.code) serve = { Web: { 'hub.tail1.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8740' } } } } }; return serveResult; }
    if (args[0] === 'serve' && args[2] === 'off') { serve = {}; return { code: 0, stdout: '', stderr: '' }; }
    return { code: 1, stdout: '', stderr: 'unknown' };
  };
  const ps = new PhoneAccessService(8740, { get: k => kv.get(k), set: (k, v) => kv.set(k, v) }, exec, () => '/usr/bin/tailscale', 'linux');
  let st = await ps.tailscale();
  assert.equal(st.backendState, 'NeedsLogin'); assert.equal(st.version, '1.104.5'); assert.equal(st.running, false);
  assert.deepEqual(await ps.login(), { authUrl: 'https://login.tailscale.com/a/abc', message: null });
  assert.match((await ps.enable()).message!, /log in/);
  status = { BackendState: 'Running', Self: { DNSName: 'hub.tail1.ts.net.', UserID: 7 }, User: { 7: { LoginName: 'me@example.com' } }, CertDomains: ['hub.tail1.ts.net'], CurrentTailnet: { Name: 'example.com' },
    Peer: { a: { HostName: 'laptop', OS: 'macOS', Online: true }, b: { HostName: 'Pixel 9', DNSName: 'pixel-9.tail1.ts.net.', OS: 'android', Online: false }, c: { HostName: 'Galaxy S26', OS: 'android', Online: true } } };
  assert.deepEqual((await ps.tailscale()).phones, [{ name: 'Galaxy S26', os: 'android', online: true }, { name: 'Pixel 9', os: 'android', online: false }], 'phones in the tailnet, online first; computers left out');
  serveResult = { code: 1, stdout: '', stderr: 'Access denied: serve config denied' };
  const denied = await ps.enable();
  assert.equal(denied.ok, false); assert.match(denied.message!, /sudo tailscale set --operator=\$USER/);
  serveResult = { code: 1, stdout: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=n123\n', stderr: '(timed out)' };
  assert.equal((await ps.enable()).consentUrl, 'https://login.tailscale.com/f/serve?node=n123');
  serveResult = { code: 0, stdout: '', stderr: '' };
  assert.deepEqual(await ps.enable(), { ok: true, origin: 'https://hub.tail1.ts.net', consentUrl: null, message: null });
  assert.deepEqual(calls.find(a => a[1] === '--bg'), ['serve', '--bg', '--yes', 'http://127.0.0.1:8740']);
  assert.equal(ps.origin(), 'https://hub.tail1.ts.net'); assert.equal(ps.host(), 'hub.tail1.ts.net');
  st = await ps.tailscale();
  assert.deepEqual(st.serve, { origin: 'https://hub.tail1.ts.net', target: 'http://127.0.0.1:8740' }); assert.equal(st.user, 'me@example.com'); assert.equal(st.https, true);
  assert.deepEqual(await ps.disable(), { ok: true, message: null });
  assert.ok(calls.some(a => a.join(' ') === 'serve --https=443 off'));
  assert.equal(ps.origin(), null);
  const missing = new PhoneAccessService(8740, { get: () => null, set: () => {} }, exec, () => null, 'darwin');
  assert.equal((await missing.tailscale()).installed, false);
  assert.match(permissionHint('access denied', 'darwin')!, /Tailscale app/);
  assert.equal(permissionHint('some other error', 'linux'), null);
});

test('device long-poll: first call at once, waits for a change, wakes on a new request; phone origin for pairing and Host', async () => {
  const f = await mobileFixture();
  try {
    const g = f.srv.devices.issue(true, 'test');
    const { token } = f.srv.devices.exchange({ code: g.code, name: 'Phone' });
    const get = (path: string, headers: Record<string, string> = {}) => fetch(f.base + path, { headers: { authorization: `Bearer ${token}`, ...headers } });
    const first = await (await get('/api/devices/attention?wait=50')).json();
    assert.ok(first.items.length >= 2, 'the fixture has waiting requests');
    assert.deepEqual(first.notices, []);
    // 0.25.5: a read-only phone gets the question but no answer buttons; a phone that may respond gets them
    assert.ok(first.items.every((i: any) => typeof i.text === 'string' && i.text && Array.isArray(i.actions) && i.actions.length === 0));
    const rw = f.srv.devices.exchange({ code: f.srv.devices.issue(false, 'test').code, name: 'Phone 2' });
    const full = await (await fetch(f.base + '/api/devices/attention', { headers: { authorization: `Bearer ${rw.token}` } })).json();
    assert.ok(full.items.some((i: any) => i.actions.length > 0 && i.actions.every((a: any) => a.body.confirm === true)));
    assert.match(first.state, /^[a-f0-9]{12}$/);
    // nothing changes: the call waits about `wait` seconds and returns the same state
    let t = Date.now();
    const same = await (await get(`/api/devices/attention?after=${first.cursor}&state=${first.state}&wait=1`)).json();
    assert.ok(Date.now() - t >= 900, 'waited'); assert.equal(same.state, first.state);
    // a new permission request wakes the waiting call
    t = Date.now();
    const pending = get(`/api/devices/attention?after=${first.cursor}&state=${first.state}&wait=30`).then(r => r.json());
    await new Promise(r => setTimeout(r, 200));
    f.fa.perms.push({ id: 'late-request', sessionId: f.sid, event: 'PermissionRequest', toolName: 'Write', toolInput: { file_path: 'notes.md' }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() });
    f.fa.notify('permissions.changed', {});
    const changed = await pending;
    assert.ok(Date.now() - t < 10000, 'answered on the change, not on the timeout');
    assert.ok(changed.items.some((i: any) => i.key === 'perm:test-node:late-request' && i.title === 'Write: notes.md'));
    // a notice newer than the cursor answers at once
    f.srv.notifier.notify({ kind: 'done', key: 'done:test', title: 'S: finished', url: '#/s/test-node/x' });
    const n = await (await get(`/api/devices/attention?after=${changed.cursor}&state=${changed.state}&wait=30`)).json();
    assert.deepEqual(n.notices.map((x: any) => x.kind), ['done']);
    // 0.26.4: input in the web panel makes a phone that asks with quiet=N hold its alerts; the long-poll answers when it ends
    const post = (headers: Record<string, string>) => fetch(f.base + '/api/desk/active', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
    assert.equal((await post({ authorization: `Bearer ${rw.token}` })).status, 403, 'a phone cannot report desk activity');
    const before = await (await get(`/api/devices/attention?quiet=2`)).json();
    assert.deepEqual(before.desk, { quiet: false }); assert.doesNotMatch(before.state, /-q$/);
    assert.equal((await get('/api/devices/attention')).status, 200);
    assert.equal((await (await get('/api/devices/attention')).json()).desk, undefined, 'no quiet asked: no desk field');
    const cookie = `longhall_sid=${f.db.createWebSession('synthetic panel')}`;
    assert.equal((await post({ cookie })).status, 200);
    const quiet = await (await get(`/api/devices/attention?quiet=2`)).json();
    assert.deepEqual(quiet.desk, { quiet: true }); assert.equal(quiet.state, `${before.state}-q`);
    t = Date.now();
    const ended = await (await get(`/api/devices/attention?after=${quiet.cursor}&state=${quiet.state}&quiet=2&wait=30`)).json();
    assert.ok(Date.now() - t < 4000, 'answered when the quiet time ended, not on the timeout');
    assert.deepEqual(ended.desk, { quiet: false }); assert.equal(ended.state, before.state);
    // the attention route is not written to the audit log on success
    assert.ok(!JSON.stringify(f.db.auditList(200)).includes('/api/devices/attention'));
    // phone origin: Host accepted, pairing links and the APK link use it
    assert.equal((await hostCall(f.base, '/api/devices/me', 'hub.tail1.ts.net', { token })).status, 421);
    (f.srv.phone as any).setOrigin('https://hub.tail1.ts.net');
    assert.equal((await hostCall(f.base, '/api/devices/me', 'hub.tail1.ts.net', { token })).status, 200);
    const pairing = await (await fetch(f.base + '/api/devices/pairing', { method: 'POST', headers: { authorization: 'Bearer synthetic-local-mobile-admin-token', 'content-type': 'application/json' }, body: JSON.stringify({ readonly: true }) })).json();
    assert.equal(pairing.hubUrl, 'https://hub.tail1.ts.net');
    assert.equal(new URL(pairing.appUrl).searchParams.get('url'), 'https://hub.tail1.ts.net');
    const ex = await hostCall(f.base, '/api/devices/exchange', 'hub.tail1.ts.net', { origin: 'https://hub.tail1.ts.net', body: { code: pairing.code, name: 'PWA', transport: 'cookie' } });
    assert.equal(ex.status, 200);
    assert.match(String(ex.headers['set-cookie']), /; Secure/);
    const access = await (await fetch(f.base + '/api/phone/access', { headers: { authorization: 'Bearer synthetic-local-mobile-admin-token' } })).json();
    assert.equal(access.deviceOrigin, 'https://hub.tail1.ts.net');
    assert.equal((await get('/api/phone/access')).status, 403, 'devices cannot manage phone access');
  } finally { await f.close(); }
});

test('0.25.5: a decision as one clear question with up to three one-tap answers', () => {
  const bash = requestDecision('mac', { id: 'r1', toolName: 'Bash', toolInput: { command: 'npm test' } });
  assert.equal(bash.text, 'Allow Bash: npm test?');
  assert.deepEqual(bash.actions.map(a => [a.label, a.path, a.body]), [
    ['Allow', '/api/machines/mac/permissions/r1/respond', { decision: 'allow', confirm: true }],
    ['Deny', '/api/machines/mac/permissions/r1/respond', { decision: 'deny', confirm: true }]]);
  const q = requestDecision('mac', { id: 'r2', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which colour?', options: [{ label: 'Blue' }, { label: 'Red' }] }] } });
  assert.equal(q.text, 'Which colour?');
  assert.deepEqual(q.actions.map(a => [a.label, a.body]), [['Blue', { decision: 'allow', answers: ['Blue'], confirm: true }], ['Red', { decision: 'allow', answers: ['Red'], confirm: true }]]);
  // more than three options, several questions or multi-select: no buttons, the notification opens the app
  const four = { label: 'x' };
  assert.equal(requestDecision('mac', { id: 'r3', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Q', options: [four, four, four, four] }] } }).actions.length, 0);
  assert.equal(requestDecision('mac', { id: 'r4', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Q', multiSelect: true, options: [four] }] } }).actions.length, 0);
  const two = requestDecision('mac', { id: 'r5', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'First?', options: [four] }, { question: 'Second?' }] } });
  assert.equal(two.text, 'First? (+1 more)'); assert.equal(two.actions.length, 0);
  // 0.26.1: a recommended option makes a button even then: one per question, or one for several questions
  const rec = (label: string) => ({ label });
  const many = requestDecision('mac', { id: 'r7', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Pick', options: [four, rec('Ship it (Recommended)'), four, four] }] } });
  assert.equal(many.text, 'Pick (4 options)');
  assert.deepEqual(many.actions.map(a => [a.label, a.body.answers]), [['Ship it', ['Ship it (Recommended)']]]);
  const release = requestDecision('mac', { id: 'r8', toolName: 'AskUserQuestion', toolInput: { questions: [
    { header: 'Commit/push', question: 'Commit and push?', options: [rec('Commit i push (Recommended)'), rec('Nie')] },
    { header: 'Wydania', question: 'Hand over?', options: [rec('Przekaż do wydań (Recommended)'), rec('Jeszcze nie')] }] } });
  assert.equal(release.text, 'Accept the recommended answers? Commit/push: Commit i push · Wydania: Przekaż do wydań');
  assert.deepEqual(release.actions.map(a => [a.label, a.body]), [['Accept recommended', { decision: 'allow', answers: ['Commit i push (Recommended)', 'Przekaż do wydań (Recommended)'], confirm: true }]]);
  // a question without a recommendation (or multi-select) among them: no button
  assert.equal(requestDecision('mac', { id: 'r9', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'A', options: [rec('Yes (Recommended)')] }, { question: 'B', options: [four] }] } }).actions.length, 0);
  assert.equal(requestDecision('mac', { id: 'r10', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'A', options: [rec('Yes (Recommended)')] }, { question: 'B', multiSelect: true, options: [rec('Yes (Recommended)')] }] } }).actions.length, 0);
  const plan = requestDecision('mac', { id: 'r6', toolName: 'ExitPlanMode', toolInput: { plan: '# Split the mobile UI\n\nSteps' } });
  assert.equal(plan.text, 'Approve the plan: Split the mobile UI?');
  assert.deepEqual(plan.actions.map(a => a.label), ['Approve', 'Keep planning']);
  // Antigravity permission dialog: its own decisions; a terminal dialog: its options (no text input)
  const agy = dialogDecision('mac', { sessionId: 's1', dialog: { id: 'd1', kind: 'permission', question: 'Run this command?', text: 'npx lighthouse\nmore', options: [] },
    agy: { permissionChoices: [{ decision: 'yes' }, { decision: 'session' }, { decision: 'no' }] } });
  assert.equal(agy.text, 'Run this command? · npx lighthouse');
  assert.deepEqual(agy.actions.map(a => [a.label, a.path, a.body]), [
    ['Allow once', '/api/machines/mac/sessions/s1/agy-decision', { dialogId: 'd1', decision: 'yes', confirm: true }],
    ['Allow in chat', '/api/machines/mac/sessions/s1/agy-decision', { dialogId: 'd1', decision: 'session', confirm: true }],
    ['Deny', '/api/machines/mac/sessions/s1/agy-decision', { dialogId: 'd1', decision: 'no', confirm: true }]]);
  const term = dialogDecision('mac', { sessionId: 's2', dialog: { id: 'd2', kind: 'question', question: 'Proceed?', options: [{ key: '1', label: 'Yes' }, { key: '2', label: 'No' }] } });
  assert.deepEqual(term.actions.map(a => [a.label, a.body]), [['Yes', { dialogId: 'd2', key: '1', confirm: true }], ['No', { dialogId: 'd2', key: '2', confirm: true }]]);
  assert.equal(dialogDecision('mac', { sessionId: 's3', dialog: { id: 'd3', kind: 'question', question: 'Name?', options: [{ key: '1', label: 'Type', needsText: true }] } }).actions.length, 0);
});

test('0.26.24 desk hold: phones stay quiet for as long as the panel has input; a long hold is only flagged for the log', () => {
  const now = Date.parse('2026-12-07T07:30:00Z');
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  // no quiet asked, or no recent input: not held
  assert.deepEqual(deskHold(now - 1000, 0, [{ since: at(5) }], now), { quiet: false, until: Infinity, overdue: false });
  assert.deepEqual(deskHold(now - 31_000, 30_000, [{ since: at(5) }], now), { quiet: false, until: Infinity, overdue: false });
  // input 2 s ago, an item 5 s old: held until the input is 30 s old
  assert.deepEqual(deskHold(now - 2000, 30_000, [{ since: at(5) }], now), { quiet: true, until: now + 28_000, overdue: false });
  // 7.12: the user typed 4 s ago, the question waits 61 s - still quiet (0.26.19 rang the phone here)
  assert.deepEqual(deskHold(now - 4000, 30_000, [{ since: at(61) }], now), { quiet: true, until: now + 26_000, overdue: false });
  // held past DESK_HOLD_LOG_MS: still quiet, flagged for the log
  assert.deepEqual(deskHold(now - 2000, 30_000, [{ since: at(5) }, { since: at(DESK_HOLD_LOG_MS / 1000) }], now), { quiet: true, until: now + 28_000, overdue: true });
  // nothing waiting: notices are quiet while at the desk, as before
  assert.deepEqual(deskHold(now - 2000, 30_000, [], now), { quiet: true, until: now + 28_000, overdue: false });
  assert.equal(panelKind('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Longhall/0.26'), 'Longhall.app');
  assert.equal(panelKind('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'), 'Chrome');
  assert.equal(panelKind('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko)'), 'WebKit view (Longhall.app?)');
});
