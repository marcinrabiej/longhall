// Session list benchmark (0.26.23, not part of the test suite).
//
// Builds the agent's session list in-process against a temporary state dir that holds a COPY of a recipes directory,
// and times its parts: process list, tmux panes, recipes, Claude sessions (registry + recipes + transcripts), pane
// captures, Codex, Antigravity, the whole list and a resolve after a hub-style list.
//
//   npm run build && node bench/list-bench.mjs [--recipes <dir>] [--runs N] [--synthetic N]
//
// --recipes: the recipes directory to copy (default ~/.local/state/longhall/recipes, only read). --synthetic N:
// N generated recipes (ended, most older than 24 h) in place of a copy. Claude Code's registry, transcripts, tmux and
// Codex rollouts are the machine's real ones (only read). The agent's writing side effects that reach outside the
// temporary state dir (closing a diff panel, enlarging a pane for a dialog lead) are switched off here.
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const runs = Number(arg('--runs', 5));
const synthetic = arg('--synthetic', null);
const src = arg('--recipes', join(homedir(), '.local', 'state', 'longhall', 'recipes'));

const dir = mkdtempSync(join(tmpdir(), 'longhall-bench-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
process.env.LONGHALL_STATE_DIR = dir;
process.env.LONGHALL_SOCK = join(dir, 'agent.sock');
process.env.LONGHALL_CONFIG = join(dir, 'agent.json');
writeFileSync(process.env.LONGHALL_CONFIG, JSON.stringify({ name: 'bench', directories: [] }));
const recipes = join(dir, 'recipes');
if (synthetic) {
  mkdirSync(recipes, { recursive: true });
  for (let i = 0; i < Number(synthetic); i++) {
    const at = new Date(Date.now() - (i < 20 ? i * 3600e3 : (2 + i) * 86400e3)).toISOString();
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    writeFileSync(join(recipes, `${id}.json`), JSON.stringify({ sessionId: id, cwd: `/tmp/bench-${i % 30}`, name: `bench-${i}`, model: 'opus', createdAt: at, updatedAt: at, tmux: { session: `bench-${i}`, window: 0, pane: `%${9000 + i}` } }, null, 2));
  }
} else cpSync(src, recipes, { recursive: true });

const { Agent } = await import('../build/server.mjs');
const { listProcesses } = await import('../build/proc.mjs');
const tm = await import('../build/tmux.mjs');

const a = new Agent();
a.log = () => {};
a.closeDiffPanel = () => {}; // never types into a real session
a.dialogLeadFor = () => null; // never enlarges a real pane
a.states.load();

const sleep = ms => new Promise(r => setTimeout(r, ms));
const med = xs => { const s = [...xs].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const time = async (f) => { const t = performance.now(); const r = await f(); return [performance.now() - t, r]; };
const rows = [];
const bench = async (name, f, { pause = 0 } = {}) => {
  const ts = []; let r;
  for (let i = 0; i < runs; i++) { if (pause) await sleep(pause); const [t, x] = await time(f); ts.push(t); r = x; }
  rows.push({ name, median: med(ts), min: Math.min(...ts), max: Math.max(...ts) });
  return r;
};

// event-loop blocking during one hub-style list (how long timers are held up)
const blocked = async (f) => {
  let worst = 0, last = performance.now();
  const iv = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last - 5); last = n; }, 5);
  await f();
  clearInterval(iv);
  return worst;
};

const panes = await tm.listPanes();
const procs = listProcesses(true);
await bench('ps (listProcesses fresh)', () => listProcesses(true));
await bench('tmux list-panes', () => tm.listPanes());
const all = await bench('allRecipes()', () => a.allRecipes());
await bench('loadRecipe x all (second read)', () => { for (const r of all) a.loadRecipe(r.sessionId); });
await bench('claude list {} (24 h), screens cached', () => a.listClaudeSessions({}, { procs, panes }));
await bench('claude list {all}, screens cached', () => a.listClaudeSessions({ all: true }, { procs, panes }));
const live = (await a.listClaudeSessions({}, { procs, panes })).filter(s => s.tmux && s.pid && s.state !== 'ended');
await bench(`pane captures (${live.length} live, parallel)`, () => Promise.all(live.map(s => tm.captureEsc(s.tmux.pane, 60))));
await bench('codex list {}', () => a.codex.list({}));
await bench('codex list {all}', () => a.codex.list({ all: true }));
await bench('antigravity list {}', () => a.agy.list({}, panes, procs));
const hubKey = { tools: ['claude', 'codex', 'antigravity'] };
// the real cadence: the screen cache (1.5 s) and the process share (0.5 s) have expired before every list
const hub = await bench('listSessions hub key (cold caches)', () => a.listSessions(hubKey), { pause: 1600 });
await bench('listSessions {all} (cold caches)', () => a.listSessions({ all: true }), { pause: 1600 });
const target = hub.find(s => s.tool === 'claude' && s.pid) || hub[0];
// phone/panel: the hub's list is in the shared cache (< 3 s old), the all:true one is older than 1 s
{
  const ts = [];
  for (let i = 0; i < runs; i++) { a.sharedLists.clear(); await a.listShared(hubKey); await sleep(1100); const t = performance.now(); await (a.resolveRead ? a.resolveRead(target.sessionId, 3000) : a.resolve(target.sessionId)); ts.push(performance.now() - t); }
  rows.push({ name: 'history resolve 1.1 s after a hub list', median: med(ts), min: Math.min(...ts), max: Math.max(...ts) });
}
const worst = [];
for (let i = 0; i < runs; i++) { await sleep(1600); worst.push(await blocked(() => a.listSessions(hubKey))); }
rows.push({ name: 'event loop blocked (worst gap) in a hub list', median: med(worst), min: Math.min(...worst), max: Math.max(...worst) });

console.log(`recipes: ${all.length}${synthetic ? ' (synthetic)' : ''}, tmux panes: ${panes.length}, live tmux Claude sessions: ${live.length}, hub list: ${hub.length} sessions, runs: ${runs}`);
for (const r of rows) console.log(`${r.name.padEnd(48)} median ${r.median.toFixed(1).padStart(7)} ms   min ${r.min.toFixed(1).padStart(7)}   max ${r.max.toFixed(1).padStart(7)}`);
process.exit(0);
