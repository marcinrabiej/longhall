// Thin layer over tmux. Only execFile with an argument array (no shell).
import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let TMUX = 'tmux';
export function setTmuxPath(p: string) { TMUX = p; }

// Without a UTF-8 locale (e.g. an agent started by launchd) tmux replaces non-printable (tab -> "_") and non-ASCII
// chars (❯, ⏵) with "_" in its output, and a tmux server started by the agent would pass the missing locale on to
// Claude Code. Force UTF-8.
const ENV = { ...process.env, LANG: process.env.LANG && /utf-?8/i.test(process.env.LANG) ? process.env.LANG : 'en_US.UTF-8' };
const SEP = '|:|';

export function tmux(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(TMUX, args, { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 15000, env: ENV }, (err, stdout, stderr) => {
      if (err) reject(new Error(`tmux ${args[0]}: ${(stderr || err.message).trim()}`));
      else resolve(stdout);
    });
    if (input !== undefined) { child.stdin?.end(input); }
  });
}

export interface Pane { paneId: string; session: string; window: number; windowId: string; windowName: string; pane: number; panePid: number; path: string; command: string }

export async function listPanes(): Promise<Pane[]> {
  let out = '';
  try {
    out = await tmux(['list-panes', '-a', '-F', ['#{pane_id}', '#{session_name}', '#{window_index}', '#{window_id}', '#{window_name}', '#{pane_index}', '#{pane_pid}', '#{pane_current_path}', '#{pane_current_command}'].join(SEP)]);
  } catch { return []; } // no tmux server = no panes
  const res: Pane[] = [];
  for (const l of out.split('\n')) {
    const f = l.split(SEP);
    if (f.length < 9) continue;
    res.push({ paneId: f[0], session: f[1], window: +f[2], windowId: f[3], windowName: f[4], pane: +f[5], panePid: +f[6], path: f[7], command: f[8] });
  }
  return res;
}

export async function hasSession(name: string): Promise<boolean> {
  try { await tmux(['has-session', '-t', `=${name}`]); return true; } catch { return false; }
}

/** New session with a shell in cwd; returns the pane_id of the first pane. */
export async function newSession(name: string, cwd: string): Promise<string> {
  const out = await tmux(['new-session', '-d', '-s', name, '-c', cwd, '-x', '200', '-y', '50', '-P', '-F', '#{pane_id}']);
  return out.trim();
}

export async function newWindow(session: string, cwd: string, name?: string): Promise<string> {
  const args = ['new-window', '-d', '-t', `=${session}:`, '-c', cwd, '-P', '-F', '#{pane_id}'];
  if (name) args.push('-n', name);
  const out = await tmux(args);
  return out.trim();
}

/** Closes one pane (its tmux session ends with its last pane). */
export async function killPane(pane: string): Promise<void> { try { await tmux(['kill-pane', '-t', pane]); } catch {} }

export const sendKeys = (target: string, ...keys: string[]) => tmux(['send-keys', '-t', target, ...keys]);
export const sendLiteral = (target: string, text: string) => tmux(['send-keys', '-t', target, '-l', text]);

let pasteSeq = 0;
/**
 * Pastes text as a bracketed paste (-p), without Enter. Named buffer, deleted after pasting (-d). 0.23.39: the counter
 * keeps two pastes started in the same millisecond apart (they shared one buffer: the second found it gone, or could
 * have pasted the other session's text).
 */
export async function pasteText(target: string, text: string): Promise<void> {
  const buf = `longhall-${process.pid}-${Date.now()}-${++pasteSeq}`;
  await tmux(['load-buffer', '-b', buf, '-'], text);
  await tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', target]);
}

export async function capture(target: string, lines = 60): Promise<string> {
  return tmux(['capture-pane', '-p', '-J', '-t', target, '-S', `-${lines}`]);
}

/** Capture with SGR sequences (-e): needed to tell a dimmed placeholder from a typed draft. */
export async function captureEsc(target: string, lines = 60): Promise<string> {
  return tmux(['capture-pane', '-p', '-e', '-J', '-t', target, '-S', `-${lines}`]);
}

/** Window size, alternate screen (fullscreen TUI) and attached clients of a pane. */
export async function paneGeometry(target: string): Promise<{ width: number; height: number; alt: boolean; attached: number; windowSize: string | null } | null> {
  try {
    const out = (await tmux(['display-message', '-p', '-t', target, ['#{window_width}', '#{window_height}', '#{alternate_on}', '#{session_attached}'].join(SEP)])).trim().split(SEP);
    let windowSize: string | null = null;
    try { windowSize = (await tmux(['show-options', '-wqv', '-t', target, 'window-size'])).trim() || null; } catch {}
    return { width: Number(out[0]) || 0, height: Number(out[1]) || 0, alt: out[2] === '1', attached: Number(out[3]) || 0, windowSize };
  } catch { return null; }
}

const expanding = new Set<string>();

/**
 * 0.16.9: a marker per window being enlarged (its own size and window-size), removed once it is restored. An agent that
 * stopped in the middle (a restart during a deploy) left a window at 800x800, its dialog drawn in the middle with
 * hundreds of blank rows under it (6.11.2026); the next agent restores such windows at the start.
 */
let markerDir: string | null = null;
export function setExpandMarkerDir(dir: string) { markerDir = dir; }
const markerFile = (target: string) => markerDir ? join(markerDir, `${target.replace(/[^\w%.-]/g, '_')}.json`) : null;

/** Restores windows a stopped agent left enlarged (only when they still have the enlarged size). Returns the targets. */
export async function restoreExpanded(): Promise<string[]> {
  if (!markerDir) return [];
  let files: string[] = [];
  try { files = readdirSync(markerDir).filter(f => f.endsWith('.json')); } catch { return []; }
  const done: string[] = [];
  for (const f of files) {
    const p = join(markerDir, f);
    try {
      const m = JSON.parse(readFileSync(p, 'utf8'));
      const g = await paneGeometry(m.target);
      if (g && g.width === m.to.width && g.height === m.to.height) {
        await tmux(['resize-window', '-t', m.target, '-x', String(m.width), '-y', String(m.height)]);
        if (m.windowSize) await tmux(['set-option', '-w', '-t', m.target, 'window-size', m.windowSize]); else await tmux(['set-option', '-wu', '-t', m.target, 'window-size']);
        done.push(m.target);
      }
    } catch { /* a broken marker or a pane that is gone */ }
    try { unlinkSync(p); } catch {}
  }
  return done;
}

/**
 * 0.16.3: a capture of a fullscreen TUI (alternate screen: no tmux scrollback, only the visible rows) with the window
 * made large for a moment - the TUI redraws more of the conversation above a dialog, and wider (fewer wrapped lines).
 * The window gets its size back right after, and its own window-size option is restored (resize-window sets it to
 * "manual"), so an attached client resizes it again. `done(plain)` ends the wait early once the text is there.
 * Nothing is typed into the pane. null when the pane is gone or another expansion of it runs.
 */
export async function captureExpanded(target: string, opts: { width?: number; height?: number; waitMs?: number; done?: (plain: string) => boolean } = {}): Promise<string | null> {
  if (expanding.has(target)) return null;
  const g = await paneGeometry(target);
  if (!g || !g.width || !g.height) return null;
  expanding.add(target);
  const width = Math.max(g.width, opts.width ?? 800), height = Math.max(g.height, opts.height ?? 800);
  let best: string | null = null;
  const mf = markerFile(target);
  try {
    if (mf) { try { mkdirSync(markerDir!, { recursive: true }); writeFileSync(mf, JSON.stringify({ target, width: g.width, height: g.height, windowSize: g.windowSize ?? null, to: { width, height }, at: new Date().toISOString() })); } catch {} }
    await tmux(['resize-window', '-t', target, '-x', String(width), '-y', String(height)]);
    const t0 = Date.now();
    let prev = '';
    while (Date.now() - t0 < (opts.waitMs ?? 2500)) {
      await new Promise(r => setTimeout(r, 200));
      const cur = await capture(target, height);
      best = cur;
      if (opts.done?.(cur)) break;
      if (cur === prev && Date.now() - t0 > 600) break; // redrawn and stable
      prev = cur;
    }
  } catch { /* the pane may have gone */ }
  finally {
    try { await tmux(['resize-window', '-t', target, '-x', String(g.width), '-y', String(g.height)]); } catch {}
    try { if (g.windowSize) await tmux(['set-option', '-w', '-t', target, 'window-size', g.windowSize]); else await tmux(['set-option', '-wu', '-t', target, 'window-size']); } catch {}
    if (mf) { try { unlinkSync(mf); } catch {} }
    expanding.delete(target);
  }
  return best;
}

export const killSession = (name: string) => tmux(['kill-session', '-t', `=${name}`]);
