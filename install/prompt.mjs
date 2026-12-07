// Terminal prompts for the interactive installer: one arrow-key select, a text
// question and a yes/no confirmation. The pure parts (key decoding, the select
// state machine, name sanitising, browser choice, summary text) are exported for tests.
import { openSync, closeSync, existsSync, readFileSync } from 'node:fs';
import { ReadStream, WriteStream } from 'node:tty';
import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';

/** Decodes a chunk of raw terminal input into key names; unknown bytes are dropped. */
export function decodeKeys(chunk) {
  const s = String(chunk), keys = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\x1b' && (s[i + 1] === '[' || s[i + 1] === 'O') && 'ABCD'.includes(s[i + 2] || '')) {
      keys.push({ A: 'up', B: 'down', C: 'right', D: 'left' }[s[i + 2]]); i += 2;
    } else if (c === '\x1b') keys.push('escape');
    else if (c === '\r' || c === '\n') keys.push('enter');
    else if (c === '\x03') keys.push('ctrl-c');
    else if (c === '\x04') keys.push('ctrl-d');
    else if (c === 'k' || c === 'j' || /[1-9]/.test(c)) keys.push(c);
  }
  return keys;
}

/** Select state machine: returns the next state; `done` or `cancelled` ends the prompt. */
export function selectStep(state, key, count) {
  const index = state.index;
  if (key === 'up' || key === 'k') return { index: (index - 1 + count) % count };
  if (key === 'down' || key === 'j') return { index: (index + 1) % count };
  if (/^[1-9]$/.test(key) && Number(key) <= count) return { index: Number(key) - 1 };
  if (key === 'enter') return { index, done: true };
  if (key === 'ctrl-c' || key === 'ctrl-d' || key === 'escape') return { index, cancelled: true };
  return { index };
}

/** The installer's default machine name: the short hostname reduced to the name rule, or '' when nothing usable is left. */
export function sanitizeName(host) {
  const n = String(host || '').split('.')[0].toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 31);
  return /^[a-z0-9][a-z0-9_-]{1,30}$/.test(n) ? n : '';
}

export const isWsl = procVersion => /microsoft|wsl/i.test(procVersion || '');

/** The command that opens a URL in the user's browser, or null when there is no way (headless Linux). */
export function browserCommand(url, { platform = process.platform, env = process.env, procVersion = '', has = () => false } = {}) {
  if (platform === 'darwin') return ['open', url];
  if (platform !== 'linux') return null;
  if (isWsl(procVersion)) return has('wslview') ? ['wslview', url] : has('cmd.exe') ? ['cmd.exe', '/c', 'start', url.replaceAll('&', '^&')] : null;
  if ((env.DISPLAY || env.WAYLAND_DISPLAY) && has('xdg-open')) return ['xdg-open', url];
  return null;
}

export function commandExists(name) {
  return (process.env.PATH || '').split(':').some(d => d && existsSync(`${d}/${name}`));
}

/** Opens the URL without waiting; returns false when no opener is available. */
export function openBrowser(url) {
  if (process.env.LONGHALL_NO_BROWSER) return false; // tests and headless use
  let procVersion = '';
  try { procVersion = readFileSync('/proc/version', 'utf8'); } catch {}
  const cmd = browserCommand(url, { procVersion, has: commandExists });
  if (!cmd) return false;
  try {
    const child = spawn(cmd[0], cmd.slice(1), { stdio: 'ignore', detached: true, cwd: cmd[0] === 'cmd.exe' && existsSync('/mnt/c') ? '/mnt/c' : undefined });
    child.on('error', () => {}); child.unref();
    return true;
  } catch { return false; }
}

const home = s => s.replace(/^\/(Users|home)\/[^/]+/, '~');
/** The short summary shown before the single "Install now?" confirmation. */
export function summary({ choice, name, hub, root, port, service }) {
  const where = choice === 'hub' ? `on this computer (panel at http://localhost:${port})`
    : choice === 'server' ? `installed on ${hub} over SSH; this computer then joins it`
    : `${hub}; this computer joins it over SSH`;
  return [
    `  Hub:       ${where}`,
    `  Machine:   ${name} (this computer's name in the panel)`,
    `  Files:     ${home(root)}`,
    `  Services:  ${service === 'none' ? 'not installed; you start them yourself' : 'start automatically when you log in'}`,
  ].join('\n');
}

/** The terminal for prompts: stdin when it is a TTY, else /dev/tty (curl | bash). Null without a terminal. */
export function openTerminal() {
  if (process.stdin.isTTY) return { input: process.stdin, output: process.stderr.isTTY ? process.stderr : process.stdout, stdinFd: 'inherit', close() {} };
  let fd;
  try { fd = openSync('/dev/tty', 'r+'); } catch { return null; }
  const input = new ReadStream(fd), output = new WriteStream(fd);
  return { input, output, stdinFd: fd, close() { try { input.destroy(); output.destroy(); } catch {} try { closeSync(fd); } catch {} } };
}

export class Cancelled extends Error { constructor() { super('Installation cancelled'); } }

/** Arrow-key select. Falls back to a numbered question when raw mode is unavailable. Resolves to the chosen index. */
export async function select(io, question, choices, initial = 0) {
  const { input, output } = io;
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    output.write(`${question}\n${choices.map((c, i) => `  ${i + 1}) ${c.label}${c.hint ? ` - ${c.hint}` : ''}`).join('\n')}\n`);
    for (;;) {
      const answer = await text(io, 'Choose a number', String(initial + 1));
      const n = Number(answer);
      if (Number.isInteger(n) && n >= 1 && n <= choices.length) return n - 1;
      output.write(`Please type a number from 1 to ${choices.length}.\n`);
    }
  }
  let state = { index: initial }, drawn = 0;
  const draw = () => {
    if (drawn) output.write(`\x1b[${drawn}A`);
    const lines = [`${question}  (Up/Down, Enter)`, ...choices.map((c, i) => `${i === state.index ? '\x1b[36m> ' : '  '}${c.label}\x1b[0m${c.hint ? `\x1b[2m  ${c.hint}\x1b[0m` : ''}`)];
    output.write(lines.map(l => `\x1b[2K${l}\n`).join(''));
    drawn = lines.length;
  };
  return new Promise((resolve, reject) => {
    const restore = () => { try { input.setRawMode(false); } catch {} input.removeListener('data', onData); input.pause(); process.removeListener('exit', restore); };
    const onData = chunk => {
      for (const key of decodeKeys(chunk)) {
        state = selectStep(state, key, choices.length);
        if (state.cancelled) { restore(); output.write('\n'); reject(new Cancelled()); return; }
        draw();
        if (state.done) { restore(); output.write(`\x1b[${drawn}A\x1b[J${question} ${choices[state.index].label}\n`); resolve(state.index); return; }
      }
    };
    process.on('exit', restore);
    input.setRawMode(true); input.resume(); input.on('data', onData);
    draw();
  });
}

export function text(io, question, fallback = '') {
  const rl = createInterface({ input: io.input, output: io.output, terminal: !!io.input.isTTY });
  // Ctrl-C (SIGINT on the interface) and Ctrl-D/EOF (close) cancel; a settled promise ignores the later close.
  return new Promise((resolve, reject) => {
    rl.on('SIGINT', () => { reject(new Cancelled()); rl.close(); });
    rl.on('close', () => reject(new Cancelled()));
    rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `).then(a => resolve(a.trim() || fallback), () => reject(new Cancelled()));
  }).finally(() => rl.close());
}

export async function confirm(io, question, yes = true) {
  for (;;) {
    const a = (await text(io, `${question} (${yes ? 'Y/n' : 'y/N'})`)).toLowerCase();
    if (!a) return yes;
    if (['y', 'yes'].includes(a)) return true;
    if (['n', 'no'].includes(a)) return false;
  }
}
