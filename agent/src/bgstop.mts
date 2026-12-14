// 0.27.4: stopping the background work of an idle Claude Code session from the panel (owner, 9.12.2026: a session
// whose turn had ended still ran 2 agents and 3 shells; the panel showed a busy ring and no way to stop them, and
// Escape only interrupts the main turn). Claude Code 2.1.334 has two places for it, both driven here with `x`:
//  - the task list: Down from an empty input focuses the footer ("enter to view tasks"), Enter opens "Background" with
//    the shells / monitors / tasks (and the agents in their own section); a single task opens its detail view at once.
//    `x to stop` stops the row under the cursor without a confirmation.
//  - the agent selector: with only agents left, Down selects among "⏺ main" and the agent rows below the input box;
//    on an agent row `x to stop` stops it (the row then says "stopped" and the hint "x to clear").
// Every key is sent only when the screen shows exactly the view it belongs to: `x` only on a running row with "x to
// stop" on screen, Enter only with "enter to view tasks" in the footer, Down only from an EMPTY input box. Text in the
// input, any other dialog or an unknown view ends the run without a key. No prompt is ever typed or submitted.
// Stopping an agent sends Claude a task notification: Claude Code then starts a short turn by itself.
import { parseInput, parseBackground, BackgroundTask } from './screen.mjs';

export interface BgTty {
  capture(): Promise<string>;
  /** capture with SGR (tells a dimmed placeholder from a typed draft) */
  captureEsc(): Promise<string>;
  keys(...keys: string[]): Promise<void>;
}
export interface BgEnv { now(): number; sleep(ms: number): Promise<void>; deadlineMs?: number }
export interface BgStopResult {
  /** rows stopped, as shown on screen ("sleep 900", "disk search") */
  stopped: { kind: 'task' | 'agent'; name: string }[];
  /** background work still shown after the run */
  remaining: BackgroundTask[];
  /** why the run ended early (null = nothing left that can be stopped) */
  error: string | null;
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\r/g, '');
const lines = (s: string) => strip(s).split('\n').map(l => l.replace(/\s+$/, ''));

/** "↑/↓ to navigate · x to stop · Enter to view · Esc to close" (list) or "← to go back · x to stop · … · Esc to close" (detail) */
const LIST_HINT = /\bx to stop\b.*\bEsc to close\b/;
/** the agent selector below the input box: "enter to view · x to stop" / "enter to view · x to clear" / "↑/↓ to select" */
const SEL_HINT = /^\s*(?:enter to view · x to (?:stop|clear)|↑\/↓ to select)\s*$/;
const AGENT_ROW = /^(\s*)(❯\s*)?([⏺◯●○◉◎])\s+(\S+)(?:\s{2,}(.*?))?\s*$/;
const DONE_ROW = /(?:^|\s)(?:stopped|completed|failed|killed|cancell?ed|done)\s+·/i;

export type BgView =
  | { kind: 'list'; detail: boolean; cursor: { name: string; running: boolean; agent: boolean } | null; running: { name: string; agent: boolean }[]; count: string }
  | { kind: 'selector'; cursor: { name: string; main: boolean; running: boolean } | null; running: string[] }
  | { kind: 'footer' }
  | { kind: 'input'; draft: string | null; background: BackgroundTask[] }
  | { kind: 'other' };

/** What the screen shows, for the driver (plain capture for the views, SGR capture for the input draft). */
export function bgView(plain: string, esc: string): BgView {
  const L = lines(plain);
  const bottom = L.slice(-40);
  const hintAt = bottom.map(l => LIST_HINT.test(l)).lastIndexOf(true);
  if (hintAt >= 0) {
    // the dialog from its "Background" title (list) or its "Status:" line (detail) down to the hint
    const top = bottom.slice(0, hintAt).map(l => /^\s*Background\s*$/.test(l)).lastIndexOf(true);
    if (top >= 0) {
      const body = bottom.slice(top + 1, hintAt);
      const count = (body.find(l => l.trim()) || '').trim();
      let section = '';
      const running: { name: string; agent: boolean }[] = [];
      let cursor: { name: string; running: boolean; agent: boolean } | null = null;
      for (const l of body) {
        const t = l.trim();
        if (/^(Shells|Background agents|Monitors|Tasks|MCP tasks|Workflows)$/i.test(t) || /^Earlier in this session\b/i.test(t)) { section = t.toLowerCase(); continue; }
        const m = /^(❯\s*)?⏺\s+(.+?)\s{2,}(.+)$/.exec(t);
        if (!m || section.startsWith('earlier')) continue;
        const agent = section === 'background agents';
        const isRunning = /^running\b/i.test(m[3].trim());
        if (isRunning) running.push({ name: m[2].trim(), agent });
        if (m[1]) cursor = { name: m[2].trim(), running: isRunning, agent };
      }
      return { kind: 'list', detail: false, cursor, running, count };
    }
    const status = bottom.slice(0, hintAt).reverse().find(l => /^\s*Status:\s/.test(l));
    if (status) {
      const i = bottom.indexOf(status);
      // title two lines above the kind ("shell", "monitor", "agent") above "Status:"
      const kindLine = (bottom[i - 1] || '').trim().toLowerCase();
      const title = (bottom[i - 2] || '').trim();
      const isRunning = /Status:\s+running\b/i.test(status);
      const agent = /agent/.test(kindLine);
      const cmd = bottom.slice(i, hintAt).find(l => /^\s*Command:\s/.test(l));
      const name = cmd ? cmd.replace(/^\s*Command:\s+/, '').trim() : title;
      return { kind: 'list', detail: true, cursor: { name, running: isRunning, agent }, running: isRunning ? [{ name, agent }] : [], count: title };
    }
    return { kind: 'other' };
  }
  const selAt = bottom.map(l => SEL_HINT.test(l)).lastIndexOf(true);
  if (selAt >= 0) {
    let cursor: { name: string; main: boolean; running: boolean } | null = null;
    const running: string[] = [];
    for (const l of bottom.slice(selAt + 1)) {
      const m = AGENT_ROW.exec(l);
      if (!m) continue;
      const main = m[4] === 'main';
      const label = `${m[4]}${m[5] ? ` ${m[5].replace(/\s{2,}.*$/, '')}` : ''}`.trim();
      const isRunning = !main && !DONE_ROW.test(m[5] || '');
      if (isRunning) running.push(label);
      if (m[2]) cursor = { name: label, main, running: isRunning };
    }
    if (cursor || running.length) return { kind: 'selector', cursor, running };
  }
  if (bottom.some(l => /(?:^|·)\s*enter to view tasks\s*$/.test(l))) return { kind: 'footer' };
  const input = parseInput(esc);
  if (input.present) return { kind: 'input', draft: input.draft, background: parseBackground(plain) };
  return { kind: 'other' };
}

const sig = (v: BgView) => JSON.stringify(v);

/**
 * Stops every background task and agent of the session in `tty`. The caller checks that the session is idle (no turn,
 * no permission dialog) first. Ends with the input box back (Escape out of the views it opened).
 */
export async function stopBackground(tty: BgTty, env: BgEnv): Promise<BgStopResult> {
  const deadline = env.now() + (env.deadlineMs ?? 60e3);
  const stopped: BgStopResult['stopped'] = [];
  let error: string | null = null;
  const view = async () => bgView(await tty.capture(), await tty.captureEsc());
  /** waits until the view differs from `before` (polls every 250 ms) */
  const changed = async (before: string, ms: number) => {
    const end = Math.min(env.now() + ms, deadline);
    for (;;) {
      await env.sleep(250);
      const v = await view();
      if (sig(v) !== before) return v;
      if (env.now() >= end) return null;
    }
  };
  /** attempts per row name (a row that does not stop after two is left alone) */
  const tries = new Map<string, number>();
  let downs = 0;
  for (let step = 0; step < 60 && env.now() < deadline; step++) {
    const v = await view();
    if (v.kind === 'input') {
      if (v.draft) { error = 'the input box holds text - not touched'; break; }
      if (!v.background.length) break;
      if (++downs > 6) { error = 'the background list did not open'; break; }
      await tty.keys('Down');
      if (!(await changed(sig(v), 2500))) { error = 'the background list did not open'; break; }
      continue;
    }
    if (v.kind === 'footer') {
      await tty.keys('Enter');
      if (!(await changed(sig(v), 2500))) { error = 'the background list did not open'; break; }
      continue;
    }
    if (v.kind === 'list') {
      const c = v.cursor;
      const tasks = v.running.filter(r => !r.agent && (tries.get(`t:${r.name}`) || 0) < 2);
      if (c && c.running && !c.agent && (tries.get(`t:${c.name}`) || 0) < 2) {
        tries.set(`t:${c.name}`, (tries.get(`t:${c.name}`) || 0) + 1);
        await tty.keys('x');
        const after = await changed(sig(v), 5000);
        const gone = !after || after.kind !== 'list' || !after.running.some(r => r.name === c.name && !r.agent)
          || (after.detail && !after.cursor?.running);
        if (after && gone) { stopped.push({ kind: 'task', name: c.name }); tries.delete(`t:${c.name}`); }
        continue;
      }
      if (!v.detail && tasks.length && (downs++ < 20)) { await tty.keys('Down'); await changed(sig(v), 1500); continue; }
      // agents are stopped in the agent selector (verified there); nothing more to do in this list
      await tty.keys('Escape');
      if (!(await changed(sig(v), 2500))) { error = 'the background list did not close'; break; }
      continue;
    }
    if (v.kind === 'selector') {
      const c = v.cursor;
      if (c && c.running && (tries.get(`a:${c.name}`) || 0) < 2) {
        tries.set(`a:${c.name}`, (tries.get(`a:${c.name}`) || 0) + 1);
        await tty.keys('x');
        const after = await changed(sig(v), 5000);
        if (after && (after.kind !== 'selector' || !after.running.includes(c.name))) { stopped.push({ kind: 'agent', name: c.name }); tries.delete(`a:${c.name}`); }
        continue;
      }
      const left = v.running.filter(n => (tries.get(`a:${n}`) || 0) < 2);
      if (left.length && downs++ < 20) { await tty.keys('Down'); await changed(sig(v), 1500); continue; }
      await tty.keys('Escape');
      if (!(await changed(sig(v), 2500))) { error = 'the agent selector did not close'; break; }
      continue;
    }
    error = 'an unknown view or a dialog is open - stopped without a key';
    break;
  }
  if (!error && env.now() >= deadline) error = 'timed out';
  // leave the views this run opened; the input box must be back
  for (let i = 0; i < 3; i++) {
    const v = await view();
    if (v.kind !== 'list' && v.kind !== 'selector' && v.kind !== 'footer') break;
    await tty.keys('Escape');
    await changed(sig(v), 2000);
  }
  const last = await view();
  const remaining = last.kind === 'input' ? last.background : [];
  if (!error && remaining.length) error = 'some background work is still shown';
  return { stopped, remaining, error };
}
