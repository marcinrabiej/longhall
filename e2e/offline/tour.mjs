// Marketing screenshots of the panel for the product tour on longhall.ai - no hub, no agent: the built panel (web/dist)
// is served from a local port and its REST API and live connection are answered by this script with a made-up, busy
// workspace (three machines: studio, the hub; laptop; build-box, a Linux server; Claude Code, Codex and Antigravity
// sessions; routines, plan limits, account profiles, the Armory library, projects). Every name, address and account is
// fictional. Headless Chromium with its own profile; nothing is asserted beyond "the content is there".
//
//   cd web && npm run build && cd ../e2e && LONGHALL_TOUR_OUT=/tmp/tour node offline/tour.mjs
//   LONGHALL_PW=/path/to/node_modules/playwright/index.js LONGHALL_TOUR_OUT=/tmp/tour node offline/tour.mjs
//
// Writes NN-name.png (light) and NN-name-dark.png (dark) at 1440x900 CSS px, device scale 2, and boxes.json: for each
// screen the boxes {x, y, w, h} (CSS px) of a few elements a tour can point at. API paths the script does not answer are
// listed at the end (they should stay empty).
import '../../testing/tmpclean.mjs'; // removes the temp dirs this script creates (browser profiles included), on exit
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// the made-up times (schedules, resets) are computed and shown in one time zone
process.env.TZ = 'Europe/London';
const here = dirname(fileURLToPath(import.meta.url));
const DIST = process.env.LONGHALL_OFFLINE_DIST || join(here, '..', '..', 'web', 'dist');
if (!existsSync(join(DIST, 'index.html'))) { console.error('build the panel first: cd web && npm run build'); process.exit(2); }
const OUT = resolve(process.env.LONGHALL_TOUR_OUT || join(here, '..', 'tour-shots'));
mkdirSync(OUT, { recursive: true });
const pw = await import(process.env.LONGHALL_PW || 'playwright');
const { chromium } = pw.default || pw;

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

// ---------- time ----------
const NOW = Date.now();
const ago = (min) => new Date(NOW - min * 60e3).toISOString();
const ahead = (min) => new Date(NOW + min * 60e3).toISOString();
const TZ = 'Europe/London';
/** The next local time hh:mm (today or tomorrow), or that weekday's (0 = Sunday). */
const nextAt = (h, m, dow = null) => {
  const d = new Date(NOW); d.setSeconds(0, 0); d.setHours(h, m);
  while (d.getTime() <= NOW || (dow !== null && d.getDay() !== dow)) d.setDate(d.getDate() + 1);
  return d.toISOString();
};
const lastAt = (h, m, dow = null) => {
  const d = new Date(NOW); d.setSeconds(0, 0); d.setHours(h, m);
  while (d.getTime() > NOW || (dow !== null && d.getDay() !== dow)) d.setDate(d.getDate() - 1);
  return d.toISOString();
};

// ---------- the workspace ----------
const VERSION = '0.26.0';
const HOME = { studio: '/Users/ann', laptop: '/Users/ann', 'build-box': '/home/ann' };
const PLATFORM = { studio: 'darwin', laptop: 'darwin', 'build-box': 'linux' };
let n = 0;
const sid = () => `5e551011-0000-4000-8000-${String(++n).padStart(12, '0')}`;

/** A session node; `tool` claude | codex | antigravity. */
function sess(machine, tool, name, state, minAgo, x = {}) {
  const id = x.sessionId || sid();
  const model = tool === 'codex' ? 'gpt-5.5-codex' : tool === 'antigravity' ? 'gemini-3-pro' : 'claude-opus-5-5';
  return {
    sessionId: id, tool, name, cwd: null, kind: 'interactive', managed: true, adopted: false, writable: true,
    tmux: { session: `longhall-${id.slice(-4)}`, window: 0, pane: '%1' }, pid: 40000 + n, state, stateSource: 'hook',
    model, configuredModel: tool === 'claude' ? 'opus' : model, effort: tool === 'antigravity' ? null : 'high', permissionMode: tool === 'claude' ? 'default' : null,
    lastActivity: ago(minAgo), eventAt: ago(minAgo), remoteControl: null, claudeVersion: tool === 'claude' ? '2.3.1' : null, pending: 0, stale: false,
    role: null, orderId: null, dialog: null, draft: null, profile: 'default', unseen: false,
    context: { used: 61000, size: 200000, pct: 31, source: 'statusline', at: ago(minAgo) },
    codex: tool === 'codex' ? { originator: 'longhall', owner: 'longhall', sandbox: 'workspace-write', approvalPolicy: 'on-request', agentPath: null, agentNickname: null, loaded: true, version: '0.140.0' } : null,
    agy: tool === 'antigravity' ? { conversationId: `c0nv-${id.slice(-6)}`, mode: 'agent', title: name } : null,
    ...x,
  };
}
const dir = (machine, rel, sessions) => {
  const path = `${HOME[machine]}/${rel}`;
  const name = rel.split('/').pop();
  return { path, name, configured: true, exists: true, hasClaudeMd: true, markers: ['CLAUDE.md'], aliases: [name], parent: null, sessions: sessions.map(s => ({ ...s, cwd: path, groupCwd: path })) };
};

// sessions that the screens open or point at
const S_CHECKOUT = sess('studio', 'claude', 'Checkout: fix VAT rounding', 'working', 0.3);
const S_JARL = sess('studio', 'claude', 'Jarl', 'idle', 4, { role: 'jarl', rolePersona: 'Jarl', roleTitle: 'Coordinator' });
const S_RELNOTES = sess('studio', 'claude', 'Release notes 2.4', 'permission', 2, { pending: 1 });
const S_PUSH = sess('laptop', 'claude', 'Push notification opt-in', 'permission', 1, { pending: 1 });
const S_NIGHTLY = sess('build-box', 'claude', 'Nightly tests', 'working', 0.5);

const REQ_QUESTION = { id: 'req-question-1', sessionId: S_RELNOTES.sessionId, event: 'PermissionRequest', toolName: 'AskUserQuestion', permissionMode: 'default', cwd: `${HOME.studio}/dev/docs-site`, lead: null, suggestions: null,
  toolInput: { questions: [{ question: 'Version 2.4 has 14 merged pull requests. Which ones go into the public release notes?', header: 'Release notes', multiSelect: false,
    options: [{ label: 'User-facing changes only (Recommended)', description: 'New features and fixes customers notice: 9 entries. Internal refactors stay in the changelog.' },
      { label: 'Everything', description: 'All 14 pull requests, grouped by area.' },
      { label: 'Only the headline features', description: 'Saved carts and Apple Pay, one paragraph each.' }] }] },
  createdAt: ago(2), expiresAt: ahead(58) };
const REQ_BASH = { id: 'req-bash-1', sessionId: S_PUSH.sessionId, event: 'PermissionRequest', toolName: 'Bash', permissionMode: 'default', cwd: `${HOME.laptop}/dev/mobile-app`, suggestions: null,
  lead: 'The opt-in screen is done and the unit tests pass. I want to run the iOS UI tests on the simulator before I commit.',
  toolInput: { command: 'npx detox test --configuration ios.sim.release e2e/notifications.test.ts', description: 'Run the notification UI tests on the iOS simulator' },
  createdAt: ago(1), expiresAt: ahead(59) };

const machineNode = (name, dirs, permissions = []) => ({
  name, status: 'online', since: NOW - 3 * 86400e3, lastError: null, stale: false, sessionsAt: NOW,
  info: { version: VERSION, agentVersion: VERSION, protocol: 5, platform: PLATFORM[name], host: `${name}.local`, features: ['profiles', 'tools', 'codex', 'antigravity'],
    tools: { codex: { installed: true, enabled: true }, antigravity: { installed: true, enabled: true, cli: { installed: true } } } },
  claudeAuth: { state: 'ok', loggedIn: true, expiresAt: null, daysLeft: null, email: 'ann@example.com', checkedAt: ago(10), error: null },
  dirs, permissions,
});
const TREE = [
  machineNode('studio', [
    dir('studio', 'dev/shop', [S_CHECKOUT, sess('studio', 'codex', 'Cart API: pagination for orders', 'working', 1)]),
    dir('studio', 'dev/docs-site', [S_RELNOTES, sess('studio', 'antigravity', 'Docs search: typo-tolerant queries', 'idle', 22, { unseen: true })]),
    dir('studio', 'longhall', [S_JARL]),
  ], [REQ_QUESTION]),
  machineNode('laptop', [
    dir('laptop', 'dev/mobile-app', [S_PUSH, sess('laptop', 'antigravity', 'Onboarding screens redesign', 'working', 0.8)]),
    dir('laptop', 'dev/shop', [sess('laptop', 'claude', 'Review PR #214: saved carts', 'idle', 35, { profile: 'work', unseen: true })]),
  ], [REQ_BASH]),
  machineNode('build-box', [
    dir('build-box', 'dev/shop', [S_NIGHTLY]),
    dir('build-box', 'dev/docs-site', [sess('build-box', 'codex', 'Broken links sweep', 'idle', 48, { unseen: true })]),
    dir('build-box', 'dev/mobile-app', [sess('build-box', 'claude', 'Android release build 3.8.0', 'working', 2)]),
  ]),
];

// ---------- coordinator, orders, display ----------
const COORDINATOR = { selection: { machine: 'studio', sessionId: S_JARL.sessionId, name: 'Jarl', revision: 3, changedAt: ago(3000), changedBy: 'web' }, canChoose: true };
const order = (id, title, status, machine, rel, sessionId = null) => ({ id, title, brief: title, role: null, machine, cwd: `${HOME[machine]}/${rel}`, model: null, effort: null, permissionMode: null, worktreeMode: null,
  status, statusLabel: status.replace('_', ' '), sessionId, sessionCwd: null, worktree: null, result: null, resultAt: null, links: [], taskUrl: null, createdBy: 'dispatcher', actor: 'jarl', test: false,
  usage: null, lastState: null, error: null, createdAt: ago(240), updatedAt: ago(5), startedAt: ago(200), closedAt: null });
const ORDERS = [order(42, 'Fix VAT rounding on multi-item carts', 'in_progress', 'studio', 'dev/shop', S_CHECKOUT.sessionId),
  order(43, 'Release notes for 2.4', 'waiting', 'studio', 'dev/docs-site', S_RELNOTES.sessionId),
  order(41, 'Android release build 3.8.0', 'in_progress', 'build-box', 'dev/mobile-app')];

// ---------- the session conversation (02) ----------
const T0 = NOW - 14 * 60e3;
let line = 0;
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
const E = (type, sec, blocks, x = {}) => ({ line: ++line, uuid: `e${line}`, parentUuid: null, type, rawType: type, timestamp: at(sec), isSidechain: false, blocks, ...x });
const A = (sec, blocks) => E('assistant', sec, blocks, { messageId: `msg_${line + 1}`, model: 'claude-opus-5-5' });
const R = (sec, id, content) => E('user', sec, [{ kind: 'tool_result', toolUseId: id, content, isError: false }]);
const JARL_TEXT = 'From Jarl: order #42 - customers report that carts with several items show a VAT total one cent off the invoice. Find the cause in shop, fix it with a test, and send me the PR link when it is green.';
const TOTALS = `export function cartTotals(items: CartItem[], rate: number) {
  const net = items.reduce((a, i) => a + i.price * i.qty, 0);
  const vat = items.reduce((a, i) => a + round2(i.price * i.qty * rate), 0);
  return { net, vat, gross: net + vat };
}`;
const HISTORY = [
  E('user', 0, [{ kind: 'text', text: JARL_TEXT }]),
  A(6, [{ kind: 'text', text: 'I\'ll start where the cart computes VAT.' }, { kind: 'tool_use', id: 'tu1', name: 'Grep', input: { pattern: 'vat', path: 'src/cart', '-i': true, output_mode: 'files_with_matches' } }]),
  R(7, 'tu1', 'src/cart/totals.ts\nsrc/cart/totals.test.ts\nsrc/invoice/render.ts'),
  A(10, [{ kind: 'tool_use', id: 'tu2', name: 'Read', input: { file_path: `${HOME.studio}/dev/shop/src/cart/totals.ts` } }]),
  R(11, 'tu2', TOTALS),
  A(25, [{ kind: 'text', text: 'Found it. The cart rounds VAT **per line** and adds the rounded amounts, while the invoice rounds the **total** once. With three items at 19% the two can differ by a cent.\n\nI\'ll make the cart round once, like the invoice:' },
    { kind: 'tool_use', id: 'tu3', name: 'Edit', input: { file_path: `${HOME.studio}/dev/shop/src/cart/totals.ts`, old_string: '  const vat = items.reduce((a, i) => a + round2(i.price * i.qty * rate), 0);', new_string: '  const vat = round2(net * rate);' } }]),
  R(26, 'tu3', `The file ${HOME.studio}/dev/shop/src/cart/totals.ts has been updated.`),
  A(30, [{ kind: 'tool_use', id: 'tu4', name: 'Bash', input: { command: 'npm test -- src/cart', description: 'Run the cart tests' } }]),
  R(48, 'tu4', ' PASS  src/cart/totals.test.ts\n PASS  src/cart/discounts.test.ts\n\nTest Suites: 2 passed, 2 total\nTests:       31 passed, 31 total\nTime:        3.214 s'),
  A(55, [{ kind: 'text', text: 'All 31 cart tests pass. The cart and the invoice now use the same rounding, so the totals match.' }]),
  E('user', 120, [{ kind: 'text', text: 'Nice. Add a test with a three-item cart at 19% VAT that failed before, then open the PR.' }]),
  A(128, [{ kind: 'text', text: 'Adding a regression test for the exact case from the report.' },
    { kind: 'tool_use', id: 'tu5', name: 'Edit', input: { file_path: `${HOME.studio}/dev/shop/src/cart/totals.test.ts`, old_string: "describe('cartTotals', () => {", new_string: "describe('cartTotals', () => {\n  it('rounds VAT once for the whole cart', () => {\n    const items = [{ price: 3.33, qty: 1 }, { price: 3.33, qty: 1 }, { price: 3.33, qty: 1 }];\n    expect(cartTotals(items, 0.19).vat).toBe(1.9);\n  });" } }]),
  R(129, 'tu5', `The file ${HOME.studio}/dev/shop/src/cart/totals.test.ts has been updated.`),
  A(132, [{ kind: 'tool_use', id: 'tu6', name: 'Bash', input: { command: 'npm test -- src/cart && git checkout -b fix/vat-rounding && git commit -am "Round cart VAT once, like the invoice"', description: 'Test, branch and commit' } }]),
];
const SESSION_USAGE = { tokens: { in: 48200, out: 31800, cr: 2840000, cw5: 0, cw1h: 186000, think: 9400 }, main: { models: [{ model: 'claude-opus-5-5', lu: 512000, usd: 4.12 }] }, subagents: { models: [], lu: 0 },
  usd: 4.12, usdUnknown: false, messages: 38, lu: 512000, pctWeekLu: 0.7, luBy: { input: 48200, cacheWrite: 232000, cacheRead: 142000, output: 159000 }, profile: null,
  week: { lu: 512000, pctWeekLu: 0.7, since: ago(4 * 1440), messages: 38 }, weekEnd: ahead(3 * 1440 + 200), fiveHour: { lu: 512000, pctWeekLu: 0.7, start: ago(170), end: ahead(130), messages: 38 } };
const CACHE = { status: 'warm', lastAt: ago(0.3), ttl: '1h', ttlMs: 3600e3, expiresAt: ahead(59.7), idleMs: 18000, remainingMs: 3582000, model: 'claude-opus-5-5', contextTokens: 61000, compactedIdle: null, rewrite: null, suggestClear: false, thresholdPct: 20, at: ago(0.1) };
const RELAYED = [{ at: at(0), actor: 'session:jarl', text: JARL_TEXT }];

// ---------- plan limits (01, 04, 05b) ----------
const SRC = { anthropic: { kind: 'statusline', machine: 'studio' }, openai: { kind: 'codex-appserver', machine: 'studio' }, google: { kind: 'probe', machine: 'laptop' } };
const lim = (provider, tool, account, limitId, label, kind, usedPct, resetMin, plan, group = null, models = []) => ({
  provider, account, tool, limitId, label, group, models, window: { minutes: kind === '5h' ? 300 : 10080, kind }, plan, order: 0,
  usedPct, resetsAt: ahead(resetMin), state: 'ok', value: { usedPct, at: ago(3), source: SRC[provider] }, fresh: { at: ago(3), source: SRC[provider] },
  ageSec: 180, stale: false, readings: 12, machines: ['studio', 'laptop', 'build-box'], last: null });
// the machine's own logins report under the account's address, an account profile as "profile:<id>"
const PERSONAL = 'ann@example.com', WORK = 'profile:work';
const LIMITS = {
  at: ago(1), probing: [], polledAt: ago(1), defaultLimitId: 'anthropic:week:all',
  machines: ['studio', 'laptop', 'build-box'].map(m => ({ machine: m, online: true, protocol: 5, readings: 12, error: null })),
  providers: [
    { provider: 'anthropic', label: 'Anthropic', tool: 'claude', probe: { provider: 'anthropic', machine: 'studio', enabled: true, running: false, status: 'ok', error: null, lastRunAt: ago(4), lastOkAt: ago(4), nextAllowedAt: null, why: null },
      limits: [
        lim('anthropic', 'claude', PERSONAL, 'anthropic:5h:all', 'Current session', '5h', 34, 130, 'max'),
        lim('anthropic', 'claude', PERSONAL, 'anthropic:week:all', 'Current week (all models)', 'week', 58, 3 * 1440 + 200, 'max'),
        lim('anthropic', 'claude', PERSONAL, 'anthropic:week:opus', 'Current week (Opus)', 'week', 71, 3 * 1440 + 200, 'max'),
        lim('anthropic', 'claude', WORK, 'anthropic:5h:all', 'Current session', '5h', 12, 210, 'team'),
        lim('anthropic', 'claude', WORK, 'anthropic:week:all', 'Current week (all models)', 'week', 41, 5 * 1440 + 30, 'team'),
        lim('anthropic', 'claude', WORK, 'anthropic:week:opus', 'Current week (Opus)', 'week', 86, 5 * 1440 + 30, 'team'),
      ] },
    { provider: 'openai', label: 'OpenAI', tool: 'codex', probe: { provider: 'openai', machine: 'studio', enabled: true, running: false, status: 'ok', error: null, lastRunAt: ago(6), lastOkAt: ago(6), nextAllowedAt: null, why: null },
      limits: [lim('openai', 'codex', 'ann@example.com', 'openai:5h:codex', '5-hour limit', '5h', 23, 95, 'pro'), lim('openai', 'codex', 'ann@example.com', 'openai:week:codex', 'Weekly limit', 'week', 47, 2 * 1440 + 400, 'pro')] },
    { provider: 'google', label: 'Google', tool: 'antigravity', probe: { provider: 'google', machine: 'laptop', enabled: true, running: false, status: 'ok', error: null, lastRunAt: ago(9), lastOkAt: ago(9), nextAllowedAt: null, why: null },
      limits: [lim('google', 'antigravity', 'ann@example.com', 'google:5h:pro', '5-hour limit (Gemini 3 Pro)', '5h', 18, 160, 'ai pro'), lim('google', 'antigravity', 'ann@example.com', 'google:week:pro', 'Weekly limit (Gemini 3 Pro)', 'week', 29, 4 * 1440, 'ai pro')] },
  ],
};
const CODEX_LIMITS = { at: ago(1), note: null, unsupported: [], machines: [{ machine: 'studio', installed: true, live: null, rollout: null, error: null, at: ago(1) }],
  meters: [{ key: 'codex', label: 'Codex', limitId: 'codex', planType: 'pro', primary: { usedPercent: 23, windowMinutes: 300, resetsAt: ahead(95) }, secondary: { usedPercent: 47, windowMinutes: 10080, resetsAt: ahead(2 * 1440 + 400) },
    credits: null, reached: null, source: 'live', asOf: ago(1), ageSec: 60, stale: false, machines: ['studio', 'build-box'], note: null }] };
const CODEX_USAGE = { days: 7, at: ago(1), machines: [], threads: [
  { machine: 'studio', sessionId: TREE[0].dirs[0].sessions[1].sessionId, name: 'Cart API: pagination for orders', cwd: `${HOME.studio}/dev/shop`, parentId: null, model: 'gpt-5.5-codex', originator: 'longhall', tokens: { input: 1840000, cachedInput: 1520000, output: 61000, total: 1901000 }, requests: 84, last: ago(1) },
  { machine: 'build-box', sessionId: TREE[2].dirs[1].sessions[0].sessionId, name: 'Broken links sweep', cwd: `${HOME['build-box']}/dev/docs-site`, parentId: null, model: 'gpt-5.5-codex', originator: 'longhall', tokens: { input: 620000, cachedInput: 480000, output: 22000, total: 642000 }, requests: 31, last: ago(48) }] };
const USAGE = { generatedAt: ago(2), cached: false, refreshing: false, records: 18240, durationMs: 4100, errors: {}, byDay: [], days: 7,
  total: { lu: 0, usd: 0, pctLu: 0, pctUsd: 0 }, calibration: null };

// ---------- account profiles (03) ----------
const login = (tool, account, plan) => ({ tool, installed: true, signedIn: true, account, detail: null, plan });
const PROFILES = {
  studio: [{ id: 'default', name: 'Personal', createdAt: null, isDefault: true, drift: [], logins: [login('claude', 'ann@example.com', 'Max'), login('codex', 'ann@example.com', 'Pro'), login('antigravity', 'ann@example.com', 'AI Pro')] },
    { id: 'work', name: 'Work', createdAt: ago(20 * 1440), isDefault: false, drift: [], logins: [login('claude', 'ann@acme.example', 'Team'), login('codex', 'ann@acme.example', 'Business'), login('antigravity', 'ann@acme.example', 'Workspace')] }],
  laptop: [{ id: 'default', name: 'Personal', createdAt: null, isDefault: true, drift: [], logins: [login('claude', 'ann@example.com', 'Max'), login('codex', 'ann@example.com', 'Pro'), login('antigravity', 'ann@example.com', 'AI Pro')] },
    { id: 'work', name: 'Work', createdAt: ago(20 * 1440), isDefault: false, drift: [], logins: [login('claude', 'ann@acme.example', 'Team'), login('codex', 'ann@acme.example', 'Business'), login('antigravity', 'ann@acme.example', 'Workspace')] }],
  'build-box': [{ id: 'default', name: 'Personal', createdAt: null, isDefault: true, drift: [], logins: [login('claude', 'ann@example.com', 'Max'), login('codex', 'ann@example.com', 'Pro'), login('antigravity', 'ann@example.com', 'AI Pro')] }],
};

// ---------- routines (05, 05b) ----------
const WEEK = 'anthropic:week:all', OPUS = 'anthropic:week:opus';
const rsession = (machine, rel, prompt, x = {}) => ({ machine, cwd: `${HOME[machine]}/${rel}`, model: 'sonnet', effort: 'medium', permissionMode: 'default', profile: null, skipPermissions: false,
  allowedTools: ['Read', 'Grep', 'Bash(npm test:*)'], disallowedTools: [], prompt: { armory: 'personal', path: `routines/${prompt}.md` }, env: {}, pre: null, post: null, postAlways: false, stepTimeoutMin: 15, ...x });
const run = (id, atIso, result, label, mins, x = {}) => ({ id, at: atIso, trigger: 'cron', result, resultLabel: label, reason: null, orderId: null, outcome: null, outcomeAt: null, machine: null, sessionId: null,
  startedAt: atIso, endedAt: new Date(Date.parse(atIso) + mins * 60e3).toISOString(), promptSha: 'a1b2c3d4e5', promptSource: 'file',
  usage: { lu: 410000, usd: 1.84, pctWeekLu: 0.6, model: 'claude-sonnet-5', messages: 42, at: atIso, tool: 'claude' }, summary: null, steps: null, data: null, ...x });
const routine = (o) => ({ tz: TZ, template: null, kind: 'session', maxAgeHours: null, lastOkAt: o.lastRunAt, enabled: true, maxConcurrent: 1, skipIfRunning: true, limitThresholdPct: 85, limitId: null,
  limitRules: [{ limitId: WEEK, skipAtPct: 85, stopAtPct: 95 }], limitRetryHours: 6, limitRetry: null, maxRuntimeMin: 45, closeSession: true, test: false, lastOrderId: null,
  createdBy: 'web', createdAt: ago(40 * 1440), updatedAt: ago(3 * 1440), approval: null, running: 0, runs: [], orders: [],
  prompt: { armory: 'personal', path: o.session ? o.session.prompt.path : null, sha: 'a1b2c3d4e5', readAt: ago(30), bytes: 1840 }, ...o });
const nightlyRuns = [0, 1, 2, 3, 4, 5, 6].map(i => { const d = new Date(lastAt(2, 0)); d.setDate(d.getDate() - i); return run(900 - i, d.toISOString(), 'ok', 'ok', 31 + (i * 7) % 12, { machine: 'build-box', summary: i === 2 ? '412 tests, 1 flaky (checkout.spec: retried, passed). Report in reports/nightly.' : '412 tests passed. Report in reports/nightly.' }); });
const ROUTINES = {
  1: routine({ id: 1, name: 'nightly-tests', cron: '0 2 * * *', schedule: 'At 02:00 every day', session: rsession('build-box', 'dev/shop', 'nightly-tests', { model: 'sonnet' }),
    limitRules: [{ limitId: WEEK, skipAtPct: 85, stopAtPct: 95 }, { limitId: OPUS, skipAtPct: 80, stopAtPct: 92 }],
    nextRunAt: nextAt(2, 0), lastRunAt: lastAt(2, 0), lastResult: 'ok', runs7d: { ok: 7 }, runs: nightlyRuns,
    usage7d: { orders: 0, runs: 7, lu: 2870000, usd: 12.9, pctWeek: 4.1, pctPerRun: 0.6 } }),
  2: routine({ id: 2, name: 'dependency-review', cron: '0 9 * * 1', schedule: 'At 09:00 on Monday', session: rsession('studio', 'dev/shop', 'dependency-review', { model: 'opus', effort: 'high' }),
    nextRunAt: nextAt(9, 0, 1), lastRunAt: lastAt(9, 0, 1), lastResult: 'ok', runs7d: { ok: 1 }, usage7d: { orders: 0, runs: 1, lu: 980000, usd: 4.4, pctWeek: 1.4, pctPerRun: 1.4 } }),
  3: routine({ id: 3, name: 'inbox-triage', cron: '30 8 * * 1-5', schedule: 'At 08:30 on weekdays', session: rsession('laptop', 'dev/mobile-app', 'inbox-triage', { model: 'haiku', effort: 'low', profile: 'work' }),
    nextRunAt: nextAt(8, 30), lastRunAt: lastAt(8, 30), lastResult: 'ok', runs7d: { ok: 5 }, usage7d: { orders: 0, runs: 5, lu: 350000, usd: 1.1, pctWeek: 0.5, pctPerRun: 0.1 } }),
  4: routine({ id: 4, name: 'docs-link-check', cron: '0 18 * * 5', schedule: 'At 18:00 on Friday', session: rsession('build-box', 'dev/docs-site', 'docs-link-check', { model: 'sonnet', effort: 'low' }),
    nextRunAt: nextAt(18, 0, 5), lastRunAt: lastAt(18, 0, 5), lastResult: 'ok', runs7d: { ok: 1 }, usage7d: { orders: 0, runs: 1, lu: 210000, usd: 0.9, pctWeek: 0.3, pctPerRun: 0.3 } }),
};
const PROMPT = '# Nightly tests\n\nRun the full test suite of shop on build-box.\n\n1. `npm ci && npm test -- --reporter=json > reports/nightly/latest.json`\n2. If anything fails, find the cause and write a short note: test, error, the commit that likely broke it.\n3. Never push. Leave the report in reports/nightly.';

// ---------- Armory library (06) ----------
const NODES = ['studio', 'laptop', 'build-box'];
const ALL = ['claude', 'codex', 'antigravity'];
const bind = (id, section, kind, name, machines, tools = ALL, target = { type: 'all' }) => ({ id, item: { section, kind, name }, target, machines, tools });
const okc = (places = 18) => ({ ok: true, places, count: 0, differences: [] });
const LIBRARY = {
  sections: [
    { id: 'personal', title: 'Private', kind: 'private', node: 'studio', path: '~/dev/armory', errors: [], roles: [
      { name: 'jarl', title: 'Coordinator', description: 'Plans the work, hands orders to sessions and reports back.', model: 'opus', effort: 'high', permissionMode: 'default', extends: null, skills: ['release-notes', 'deploy-checklist'], errors: [], bindings: ['b_role_jarl'] },
      { name: 'reviewer', title: 'Reviewer', description: 'Reviews pull requests against the team checklist.', model: 'opus', effort: 'high', permissionMode: 'default', extends: null, skills: ['code-review'], errors: [], bindings: ['b_role_rev'] },
    ], skills: [
      { name: 'release-notes', description: 'Write release notes from merged pull requests', hash: 'h1', files: 3, bindings: ['b_rn'], copies: [] },
      { name: 'deploy-checklist', description: 'Step-by-step production deploy with rollback', hash: 'h2', files: 2, bindings: ['b_dc'], copies: [] },
      { name: 'inbox-triage', description: 'Sort the support inbox and draft replies', hash: 'h3', files: 1, bindings: ['b_it'], copies: [] },
      { name: 'flaky-test-hunter', description: 'Find and quarantine flaky tests', hash: 'h4', files: 2, bindings: ['b_ft'], copies: [] },
    ] },
    { id: 'team', title: 'team', kind: 'team', node: 'studio', path: '~/dev/team-armory', errors: [], roles: [], skills: [
      { name: 'code-review', description: 'The team code review procedure', hash: 'h5', files: 2, bindings: ['b_cr'], copies: [] },
      { name: 'pr-description', description: 'Pull request descriptions in the team format', hash: 'h6', files: 1, bindings: ['b_pr'], copies: [] },
    ] },
  ],
  bindings: [
    bind('b_rn', 'personal', 'skill', 'release-notes', ['studio', 'laptop', 'build-box']),
    bind('b_dc', 'personal', 'skill', 'deploy-checklist', ['studio', 'build-box'], ['claude', 'codex']),
    bind('b_it', 'personal', 'skill', 'inbox-triage', ['laptop'], ['claude']),
    bind('b_ft', 'personal', 'skill', 'flaky-test-hunter', ['build-box'], ['claude', 'codex']),
    bind('b_cr', 'team', 'skill', 'code-review', ['studio', 'laptop', 'build-box']),
    bind('b_pr', 'team', 'skill', 'pr-description', ['studio', 'laptop'], ['claude', 'codex']),
    bind('b_role_jarl', 'personal', 'role', 'jarl', ['studio']),
    bind('b_role_rev', 'personal', 'role', 'reviewer', ['studio', 'laptop']),
  ],
  inProjects: [],
  nodes: NODES.map(name => ({ name, status: 'online' })),
  tools: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'antigravity', label: 'Antigravity' }],
  check: { ...okc(), source: 'bindings', stored: okc(), mappings: okc(), delivery: okc() }, loadErrors: [], projectsError: null,
  source: 'bindings', sourceReason: null, sourceNote: null, projectPlaces: [],
  bindingsFile: { armory: 'personal', path: 'bindings.json', present: true, valid: true, errors: [], notes: [], records: null, hash: 'bh1' }, deployBlocked: null,
  cachedAt: ago(1),
};
LIBRARY.bindingsFile.records = LIBRARY.bindings;
const SKILL_MD = '---\nname: release-notes\ndescription: Write release notes from merged pull requests\n---\n\nCollect the pull requests merged since the last tag, group them by area and write the notes in the house style.\n';
const SKILL_READ = (name) => ({ section: 'personal', kind: 'personal', name, description: LIBRARY.sections.flatMap(s => s.skills).find(s => s.name === name)?.description || name, hash: 'sh1', libraryHash: 'lh1',
  files: [{ path: 'SKILL.md', encoding: 'utf8', content: SKILL_MD, size: SKILL_MD.length }, { path: 'template.md', encoding: 'utf8', content: '# {{version}}\n', size: 15 }], meta: null, metaError: null, source: null });
const ARMORY = { armories: [{ name: 'personal', node: 'studio', path: '~/dev/armory', autoCommit: true, source: 'panel', kind: 'personal', title: 'Private', error: null, counts: {}, errors: [] },
  { name: 'team', node: 'studio', path: '~/dev/team-armory', autoCommit: false, source: 'panel', kind: 'team', title: 'team', error: null, counts: {}, errors: [] }], nodes: [], tools: [] };
const PENDING_NONE = { at: ago(1), count: 0, hash: 'ph0', source: 'bindings', blocked: null, items: [], keys: [], nodes: NODES.map(node => ({ node, state: 'ok', count: 0, reason: null, notes: [] })), branches: [], notes: [] };

// ---------- setup guide (08), hub (09), projects (10) ----------
const JOIN = 'curl -fsSL https://studio.local:8740/install.sh | sh -s -- --join ann@studio.local --port 8740';
const onboarding = (pending) => ({ pending, startedAt: ago(30), finishedAt: pending ? null : ago(5 * 1440),
  steps: { engines: true, folders: true, phone: false, machines: false, session: false },
  hub: { version: VERSION, machine: 'studio', user: 'ann', host: 'studio.local', port: 8740, publicUrl: 'http://studio.local:8740' },
  join: { installUrl: 'https://studio.local:8740/install.sh', command: JOIN } });
const engine = (id, label, version, account) => ({ id, label, installed: true, enabled: true, version, binary: `/opt/homebrew/bin/${id === 'antigravity' ? 'agy' : id}`, signedIn: true, account, detail: null, state: 'ready',
  install: { commands: [], url: null }, signIn: { commands: [`${id} login`], note: null } });
const ENGINES = (m) => ({ machine: m, platform: PLATFORM[m], checkedAt: ago(0.2), engines: [engine('claude', 'Claude Code', '2.3.1', 'ann@example.com'), engine('codex', 'Codex', '0.140.0', 'ann@example.com'), engine('antigravity', 'Antigravity', '1.12.0', 'ann@example.com')] });
const PLACEMENT = { version: VERSION, machine: 'studio', host: 'studio.local', user: 'ann', platform: 'darwin', movable: true, reason: null, prefix: '/Users/ann/.local/share/longhall-managed', service: 'auto', importedFrom: null, log: [], started: null };
const PLAN = { target: 'ann@build-box.example', sshPort: 22, targetOs: 'Linux', targetName: 'build-box', version: VERSION, versionSource: 'local', source: 'studio', others: ['laptop'], warnings: [], blockers: [], key: null };
const repo = (path, branch = 'main', x = {}) => ({ path, url: null, remote: null, branch, upstream: `origin/${branch}`, ahead: 0, behind: 0, changed: 0, worktreeOf: null, ...x });
const ok = (path, x = {}, sessions = 0) => ({ state: 'ok', path, repo: repo(path, x.branch, x), worktrees: [], others: [], job: null, chosen: false, note: null, sessions });
const missing = () => ({ state: 'missing', path: null, repo: null, worktrees: [], others: [], job: null, chosen: false, note: null, sessions: 0 });
const excluded = () => ({ ...missing(), state: 'excluded' });
const mrow = (name) => ({ name, status: 'online', unavailable: null, home: HOME[name], roots: ['~/dev'], rootsFound: [{ path: '~/dev', exists: true }], folders: [], error: null, version: VERSION, localProjects: true });
const PROJECTS = { ready: true, found: [], noRemote: [], machines: NODES.map(mrow), locals: [],
  projects: [
    { id: 'github.com/ann/shop', name: 'shop', url: 'git@github.com:ann/shop.git', addedAt: ago(90 * 1440), cells: { studio: ok('~/dev/shop', { branch: 'fix/vat-rounding', changed: 2, ahead: 1 }, 2), laptop: ok('~/dev/shop', {}, 1), 'build-box': ok('~/dev/shop', { behind: 3 }, 1) } },
    { id: 'github.com/ann/docs-site', name: 'docs-site', url: 'git@github.com:ann/docs-site.git', addedAt: ago(80 * 1440), cells: { studio: ok('~/dev/docs-site', {}, 2), laptop: missing(), 'build-box': ok('~/dev/docs-site', {}, 1) } },
    { id: 'github.com/ann/mobile-app', name: 'mobile-app', url: 'git@github.com:ann/mobile-app.git', addedAt: ago(70 * 1440), cells: { studio: ok('~/dev/mobile-app', {}), laptop: ok('~/dev/mobile-app', { branch: 'feature/push-opt-in', changed: 5 }, 2), 'build-box': ok('~/dev/mobile-app', { branch: 'release/3.8' }, 1) } },
    { id: 'github.com/ann/design-tokens', name: 'design-tokens', url: 'git@github.com:ann/design-tokens.git', addedAt: ago(60 * 1440), cells: { studio: ok('~/dev/design-tokens', {}), laptop: ok('~/dev/design-tokens', {}), 'build-box': excluded() } },
    { id: 'github.com/ann/infra', name: 'infra', url: 'git@github.com:ann/infra.git', addedAt: ago(50 * 1440), cells: { studio: ok('~/dev/infra', {}), laptop: missing(), 'build-box': ok('~/dev/infra', {}) } },
  ] };

// ---------- the made-up hub ----------
const unknown = new Set();
const findSession = id => TREE.flatMap(m => m.dirs.flatMap(d => d.sessions)).find(s => s.sessionId === id);
async function open(browser, hash, { dark = false, setupPending = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'en-GB', timezoneId: TZ, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  // the Recent section collapsed (a remembered choice), so the machine groups show in the sidebar
  // remembered layout choices: Recent collapsed (the machine groups show), a wider sidebar, the routine page with the
  // prompt folded and the run policies open
  await page.addInitScript(() => { try {
    localStorage.setItem('longhall-tree', JSON.stringify({ recent: true, 'routine:prompt': true, 'routine:policies': false, 'routine:runs': false }));
    localStorage.setItem('longhall-side-w', '340');
  } catch {} });
  const st = { checks: [{ ok: true, plan: PLAN }], profileCalls: 0 };
  await page.routeWebSocket(/\/api\/ws/, ws => {
    ws.onMessage(m => { try { const j = JSON.parse(String(m)); if (j.type === 'ping') ws.send(JSON.stringify({ type: 'pong' })); } catch {} });
    ws.send(JSON.stringify({ type: 'hello', tree: TREE }));
  });
  await page.route(/\/api\//, async route => {
    const r = route.request();
    const url = new URL(r.url());
    const p = url.pathname;
    const json = (x, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(x) });
    let m;
    if (p === '/api/me') return json({ ok: true, user: 'ann', kind: 'web' });
    if (p === '/api/health') return json({ ok: true, version: VERSION });
    if (p === '/api/onboarding') return json(onboarding(setupPending));
    if (p === '/api/settings/coordinator') return json(COORDINATOR);
    if (p === '/api/settings/display') return json({ names: 'norse', recent: 10 });
    if (p === '/api/settings/dispatcher') return json({ enabled: true });
    if (p === '/api/settings/sessions') return json({});
    if (p === '/api/hub/placement') return json(PLACEMENT);
    if (p === '/api/hub/move/check') return json(st.checks[0]);
    // after the profiles, so the limits are labelled with the profile names
    if (p === '/api/limits/all') { await new Promise(res => setTimeout(res, 900)); return json(LIMITS); }
    if (p === '/api/codex/limits') return json(CODEX_LIMITS);
    if (p === '/api/codex/usage') return json(CODEX_USAGE);
    if (p === '/api/usage') return json(USAGE);
    // the panel's parallel profile loads each write their own copy of the list: answered one after another, none is lost
    if (p === '/api/profiles/active') { await new Promise(res => setTimeout(res, 250 * st.profileCalls++)); return json({ active: { studio: 'default', laptop: 'default', 'build-box': 'default' } }); }
    if ((m = /^\/api\/machines\/([^/]+)\/profiles$/.exec(p))) { const name = decodeURIComponent(m[1]); const logins = url.searchParams.get('logins') === '1';
      return json({ platform: PLATFORM[name], active: 'default', profiles: PROFILES[name].map(x => logins ? x : { ...x, logins: undefined }) }); }
    if ((m = /^\/api\/machines\/([^/]+)\/engines$/.exec(p))) return json(ENGINES(decodeURIComponent(m[1])));
    if (/\/codex\/models$/.test(p)) return json({ models: [{ id: 'gpt-5.5-codex', displayName: 'GPT-5.5 Codex', description: null, isDefault: true, hidden: false, defaultEffort: 'high', efforts: ['low', 'medium', 'high'] }] });
    if (/\/antigravity\/models$/.test(p)) return json({ installed: true, models: [{ id: 'gemini-3-pro', displayName: 'Gemini 3 Pro' }], error: null });
    if (/\/roles$/.test(p)) return json({ roles: [], roleMode: 'append' });
    if (p === '/api/projects') return json(PROJECTS);
    if (p === '/api/routines') return json({ routines: Object.values(ROUTINES), limit: { pct: 58, at: ago(3), machine: 'studio', resetsAt: null, source: 'statusline' }, tz: TZ });
    if (p === '/api/routines/cron') return json({ ok: true, schedule: 'At 02:00 every day', next: [], error: null, tz: TZ });
    if ((m = /^\/api\/routines\/(\d+)\/prompt$/.exec(p))) return json({ armory: 'personal', path: ROUTINES[m[1]].session.prompt.path, content: PROMPT, sha: 'a1b2c3d4e5', source: 'file', readAt: ago(30), node: 'studio', online: true, exists: true });
    if ((m = /^\/api\/routines\/(\d+)$/.exec(p))) return json({ routine: ROUTINES[m[1]] });
    if (p === '/api/armory') return json(ARMORY);
    if (p === '/api/armory/library') return json(LIBRARY);
    if (p === '/api/armory/library/skill') return json(SKILL_READ(url.searchParams.get('name')));
    if (p === '/api/armory/pending' || p === '/api/armory/library/pending') return json(PENDING_NONE);
    if (p === '/api/armory/proposals') return json({ proposals: [] });
    if (p === '/api/armory/drift') return json({ nodes: [] });
    if (p === '/api/armory/project-skills') return json({ projects: [], nodes: [] });
    if (p === '/api/armory/auto-deploy') return json({ enabled: true });
    if (p === '/api/inventory') return json({ nodes: {} });
    if ((m = /^\/api\/machines\/([^/]+)\/sessions\/([^/]+)(\/.*)?$/.exec(p))) {
      const s = findSession(decodeURIComponent(m[2]));
      const rest = m[3] || '';
      const mine = s?.sessionId === S_CHECKOUT.sessionId;
      if (rest === '/history') return json(mine && !url.searchParams.get('afterLine') ? { entries: HISTORY, from: 0, total: HISTORY.length, totalLines: HISTORY.length, nextLine: HISTORY.length, done: true } : { entries: [], from: 0, total: 0, totalLines: mine ? HISTORY.length : 0, done: true });
      if (rest === '/relayed') return json({ messages: mine ? RELAYED : [] });
      if (rest === '/usage') return json(SESSION_USAGE);
      if (rest === '/cache') return json(CACHE);
      if (rest === '/inbox') return json({ messages: [] });
      if (rest === '' && r.method() === 'GET') return json(s || {});
    }
    if (url.pathname === '/api/desk/active') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }); // 0.26.4: panel activity, not a write
    if (r.method() !== 'GET') return json({ ok: true });
    const shape = { '/api/orders': { orders: ORDERS }, '/api/pins': { pins: [] }, '/api/notifications': { notifications: [], sinks: [] }, '/api/machines': { machines: [] } }[p];
    if (shape) return json(shape);
    unknown.add(`${r.method()} ${p}${url.search}`);
    return json({ error: { code: 'NOT_FOUND', message: 'not in the tour' } }, 404);
  });
  await page.goto(`${BASE}/${hash}`);
  return { page, ctx };
}

// ---------- the screens ----------
const boxes = {};
// fonts loaded, the live connection shown as open (the dot next to the logo), then a moment for the last paint
const settle = async page => {
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.side-head .conn-dot.online').waitFor({ timeout: 8000 }).catch(async () => console.log(`    (live connection dot: ${await page.locator('.side-head .conn-dot').getAttribute('class').catch(() => '?')})`));
  await page.waitForTimeout(300);
};
/** Boxes {x, y, w, h} (CSS px, rounded) of the first visible match of each selector. */
async function measure(page, sels) {
  const out = {};
  for (const [label, sel] of Object.entries(sels)) {
    const b = await page.evaluate(sel => {
      const el = [...document.querySelectorAll(sel)].find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const x = Math.max(0, r.left), y = Math.max(0, r.top), right = Math.min(innerWidth, r.right), bottom = Math.min(innerHeight, r.bottom);
      return { x: Math.round(x), y: Math.round(y), w: Math.round(right - x), h: Math.round(bottom - y) };
    }, sel);
    if (!b || b.w <= 0 || b.h <= 0) console.log(`    (no visible box for ${label}: ${sel})`);
    else out[label] = b;
  }
  return out;
}

const SCREENS = [
  { name: '01-overview', hash: '#/', ready: async page => { await page.getByTestId('overview').waitFor(); await page.locator('.ov-limit').first().waitFor(); await page.locator('[data-testid="active-coordinator"] .sess').first().waitFor(); },
    boxes: { 'machine group studio': '.machine[data-machine="studio"]', 'recently active': '.ov-recent', 'waiting for you': '.ov-col .ov-card:nth-child(1)', 'plan limits': '.ov-col .ov-card:nth-child(3)', 'active jarl': '[data-testid="active-coordinator"]' } },
  { name: '02-session', hash: `#/s/studio/${S_CHECKOUT.sessionId}`, ready: async page => { await page.getByTestId('relayed').first().waitFor(); await page.getByText('All 31 cart tests pass').waitFor(); await page.locator('textarea[data-session-key]').waitFor();
    await page.locator('[data-testid="provider-limits-anthropic"] [data-testid="plan-limit"]').first().waitFor();
    await page.locator('[data-testid="tool-group"] .tgroup-head').nth(1).click(); // the Edit (a diff) and the test run
    await page.locator('.tgroup.open').waitFor(); },
    boxes: { 'message from jarl': '[data-testid="relayed"]', 'tool calls': '.tgroup.open', composer: '.composer', 'session panel': '.panel' } },
  { name: '03-accounts', hash: '#/settings/accounts', ready: async page => { await page.getByTestId('pf-login-work-claude').first().waitFor(); },
    boxes: { 'studio profiles': '[data-testid="pf-machine-studio"]', 'personal profile': '[data-testid="pf-machine-studio"] [data-testid="pf-card-default"]', 'work profile': '[data-testid="pf-machine-studio"] [data-testid="pf-card-work"]' } },
  { name: '04-usage', hash: '#/usage', ready: async page => { await page.getByTestId('plan-card-anthropic').waitFor(); await page.getByTestId('plan-card-google').waitFor(); },
    boxes: { 'claude limits': '[data-testid="plan-card-anthropic"]', 'work account': '[data-testid="plan-account-profile:work"]', 'codex limits': '[data-testid="plan-card-openai"]', 'antigravity limits': '[data-testid="plan-card-google"]' } },
  { name: '05-routines', hash: '#/routines', ready: async page => { await page.locator('[data-testid="session-routine"][data-routine="nightly-tests"]').waitFor(); },
    boxes: { 'first routine': '[data-testid="session-routine"]', schedule: '[data-testid="session-routine"] .rgrid > div:first-child', 'run now': '[data-testid="session-routine"] [data-testid="routine-run"]' } },
  { name: '05b-routine', hash: '#/routines/1', ready: async page => {
    await page.getByTestId('routine-page').waitFor();
    await page.getByTestId('routine-limits').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="routine-limit-id-0"]')?.selectedOptions?.[0]?.textContent?.startsWith('Anthropic'));
  }, boxes: { schedule: '[data-testid="routine-general"]', 'limit rules': '[data-testid="routine-limits"]', 'run policies': '[data-testid="routine-policies"]' } },
  { name: '06-armory', hash: '#/armory/library', ready: async page => {
    await page.getByTestId('armory-library').waitFor();
    await page.getByTestId('lib-item-release-notes').click();
    await page.getByTestId('lib-where').waitFor();
  }, boxes: { sections: '[aria-label="Library sections"]', 'skill list': '[data-testid="lib-item-release-notes"]', 'where it goes': '[data-testid="lib-where"]' } },
  { name: '07-waiting', hash: '#/waiting', ready: async page => { await page.getByTestId('waiting-page').waitFor(); await page.getByText('Which ones go into the public release notes').first().waitFor(); },
    boxes: { 'question card': '[data-testid="waiting-page"] [data-perm="req-question-1"]', 'permission card': '[data-testid="waiting-page"] [data-perm="req-bash-1"]', 'sidebar waiting': '[data-testid="nav-waiting"]' } },
  { name: '08-setup', hash: '#/welcome', setupPending: true, ready: async page => { await page.getByTestId('wl-engine').nth(2).waitFor(); await page.getByTestId('wl-folders').waitFor(); },
    boxes: { engines: '[data-testid="step-engines"]', progress: '[data-testid="wl-progress"]', 'claude code': '[data-engine="claude"]' } },
  { name: '09-hub', hash: '#/settings/hub', ready: async page => {
    await page.getByTestId('hub-target').waitFor();
    await page.getByTestId('hub-target').fill('ann@build-box.example');
    await page.getByTestId('hub-check').click();
    await page.getByTestId('hub-plan').waitFor();
  }, boxes: { 'where it runs': '[data-testid="hub-where"]', 'move plan': '[data-testid="hub-plan"]', 'move button': '[data-testid="hub-move-btn"]' } },
  { name: '10-projects', hash: '#/projects', ready: async page => { await page.getByTestId('project-cell').nth(10).waitFor(); },
    boxes: { 'projects table': '.pj-table', 'a checkout': '[data-testid="project-cell"]', 'clone cell': '[data-testid="project-cell"][data-state="missing"]' } },
];

const only = process.env.LONGHALL_TOUR_ONLY ? process.env.LONGHALL_TOUR_ONLY.split(',') : null;
const browser = await chromium.launch({ headless: true });
console.log(`chromium ${browser.version()} -> ${OUT}`);
let failed = 0;
for (const sc of SCREENS.filter(s => !only || only.some(o => s.name.startsWith(o)))) {
  for (const dark of [false, true]) {
    const file = `${sc.name}${dark ? '-dark' : ''}.png`;
    const { page, ctx } = await open(browser, sc.hash, { dark, setupPending: !!sc.setupPending });
    try {
      page.setDefaultTimeout(15000);
      await sc.ready(page);
      await settle(page);
      await page.mouse.move(0, 899); // no hover state
      await page.waitForTimeout(150);
      if (!dark) boxes[sc.name] = await measure(page, sc.boxes);
      await page.screenshot({ path: join(OUT, file) });
      console.log(`  ✔ ${file}`);
    } catch (e) {
      failed++;
      console.log(`  ✖ ${file}: ${String(e?.message || e).split('\n').slice(0, 4).join(' | ')}`);
      await page.screenshot({ path: join(OUT, `FAILED-${file}`) }).catch(() => {});
    }
    await ctx.close();
  }
}
await browser.close();
server.close();
const prev = (() => { try { return JSON.parse(readFileSync(join(OUT, 'boxes.json'), 'utf8')); } catch { return {}; } })();
writeFileSync(join(OUT, 'boxes.json'), JSON.stringify({ ...prev, ...boxes }, null, 2) + '\n');
if (unknown.size) console.log(`API paths not answered (404):\n  ${[...unknown].sort().join('\n  ')}`);
console.log(failed ? `${failed} screenshot(s) failed` : 'all screenshots written');
process.exit(failed ? 1 : 0);
