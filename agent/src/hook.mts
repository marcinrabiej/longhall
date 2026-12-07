// longhall-hook <Event> [--wait S]: the Claude Code hook script.
// Reads JSON from stdin and forwards it to the agent over the socket (connect max 300 ms). No agent = exit 0 without
// output (nothing slows down and nothing decides). For blocking events it waits for the agent, which returns a ready
// hook output or null (then also exit 0 without output = the normal dialog in the terminal and the app).
// "Statusline" mode: forwards status line data to the agent (no waiting) and prints the Longhall status line.
// 0.16.9: a blocking hook survives an agent restart (every deploy): when the connection drops before an answer, it
// connects again for up to RECONNECT_MS and sends the same request with the same key and the time left; the new agent
// keeps the request id, so the panel shows the same card. Before, the hook ended at once and the rich card fell back to
// the terminal dialog.
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sockPath } from './paths.mjs';
import { BLOCKING_HOOK_TIMEOUT_SEC } from './hooksjson.mjs';

const BLOCKING = new Set(['PermissionRequest', 'PreToolUse', 'Elicitation', 'AgyPreToolUse']);
const CONNECT_TIMEOUT_MS = 300;
export const RECONNECT_MS = Number(process.env.LONGHALL_HOOK_RECONNECT_MS) || 90_000;
const RETRY_MS = 1000;

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] ?? null : null;
}

function readStdin(): string {
  try { return readFileSync(0, 'utf8'); } catch { return ''; }
}

let finished = false;
const done = (out?: any) => {
  if (finished) return;
  finished = true;
  if (out) process.stdout.write(JSON.stringify(out), () => process.exit(0));
  else process.exit(0);
};

function statusline(input: string) {
  // fire-and-forget to the agent
  try {
    const s = connect(sockPath());
    const t = setTimeout(() => s.destroy(), 150);
    s.on('connect', () => {
      s.end(JSON.stringify({ jsonrpc: '2.0', method: 'hook.statusline', params: { payload: safeParse(input), ppid: process.ppid } }) + '\n');
    });
    s.on('error', () => {});
    s.on('close', () => clearTimeout(t));
  } catch {}
  let text = '';
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const r = spawnSync(process.execPath, [join(here, 'statusline.mjs')], { input, encoding: 'utf8', timeout: 3000 });
    text = r.stdout || '';
  } catch {}
  process.stdout.write(text, () => setTimeout(() => process.exit(0), 150));
}

function safeParse(s: string): any { try { return JSON.parse(s || '{}'); } catch { return { _unparsed: s.slice(0, 2000) }; } }

function main() {
  const event = process.argv[2] || 'unknown';
  const input = readStdin();
  if (event === 'Statusline') return statusline(input);
  const payload = safeParse(input);
  const waitSec = arg('--wait') ? Number(arg('--wait')) : null;
  const blocking = BLOCKING.has(event);
  // 0.16.9: without --wait the agent's limit applies (default 24 h); Claude Code's hook timeout ends it anyway
  const guardMs = blocking ? ((waitSec ?? BLOCKING_HOOK_TIMEOUT_SEC) + 5) * 1000 : 3000;
  const guard = setTimeout(() => done(), guardMs);
  guard.unref?.();

  // blocking: a key and the start time, sent again when the hook reconnects after an agent restart
  const key = blocking ? randomBytes(8).toString('hex') : null;
  const startedAt = Date.now();
  let lostAt: number | null = null;
  let tries = 0;
  let connected = false; // reconnect only after a lost connection, never when there is no agent at all
  const attempt = () => {
    tries++;
    let sock: ReturnType<typeof connect>;
    let answered = false;
    const retry = () => {
      if (answered || finished) return;
      if (!blocking || !connected) return done();
      if (lostAt === null) lostAt = Date.now();
      const left = (waitSec ?? BLOCKING_HOOK_TIMEOUT_SEC) * 1000 - (Date.now() - startedAt);
      if (Date.now() - lostAt > RECONNECT_MS || left < 2000) return done();
      setTimeout(attempt, RETRY_MS);
    };
    try { sock = connect(sockPath()); } catch { return retry(); }
    const ct = setTimeout(() => { sock.destroy(); }, CONNECT_TIMEOUT_MS);
    let buf = '';
    sock.on('connect', () => {
      clearTimeout(ct);
      connected = true;
      lostAt = null;
      const params: any = { event, payload, ppid: process.ppid, waitSec };
      if (event.startsWith('Agy')) params.agySession = process.env.LONGHALL_AGY_SESSION || null; // 0.18.29: the plugin's hooks
      if (key) Object.assign(params, { requestKey: key, startedAt, resumed: tries > 1 });
      sock.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hook.event', params }) + '\n');
    });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const i = buf.indexOf('\n');
      if (i === -1) return;
      answered = true;
      let out: any = null;
      try { out = JSON.parse(buf.slice(0, i))?.result?.output ?? null; } catch {}
      sock.end();
      done(out || undefined);
    });
    sock.on('error', () => {});
    sock.on('close', () => { clearTimeout(ct); retry(); });
  };
  attempt();
}

main();
