// `longhall login` (0.16.32): a one-time panel login link from any machine with Longhall, opened in the browser.
// On the hub it asks the local server; on a machine joined through the ssh tunnel (tunnel.env) or set up to deploy the hub
// (deploy.env) it asks the hub over ssh and rewrites the link to the local panel port. The code is never logged.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { HOME, configDir, installDir } from './paths.mjs';

export interface HubRoute { kind: 'local'; server: string }
export interface SshRoute { kind: 'ssh'; target: string; sshOpts: string[]; port: number }

/** KEY=VALUE lines of a shell env file; quotes stripped, $HOME / ~ expanded. Comments and other lines are ignored. */
export function parseEnvFile(text: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/.exec(raw);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    v = v.replace(/\$\{HOME\}|\$HOME/g, HOME).replace(/(^|\s)~\//g, `$1${HOME}/`);
    r[m[1]] = v;
  }
  return r;
}

/** How to reach the hub from this machine, or null when nothing says where it is. */
export function hubRoute(dir = configDir(), share = installDir()): HubRoute | SshRoute | null {
  const server = join(share, 'server', 'server.mjs');
  if (existsSync(server)) return { kind: 'local', server };
  const read = (f: string) => { const p = join(dir, f); return existsSync(p) ? parseEnvFile(readFileSync(p, 'utf8')) : null; };
  const t = read('tunnel.env');
  if (t?.LONGHALL_REMOTE) {
    return { kind: 'ssh', target: t.LONGHALL_REMOTE, sshOpts: t.LONGHALL_KEY ? ['-i', t.LONGHALL_KEY] : [], port: Number(t.LONGHALL_LOCAL_PORT) || 8740 };
  }
  const d = read('deploy.env');
  if (d?.LONGHALL_SERVER_TARGET) {
    return { kind: 'ssh', target: d.LONGHALL_SERVER_TARGET, sshOpts: (d.LONGHALL_SERVER_SSH_OPTS || '').split(/\s+/).filter(Boolean), port: Number(d.LONGHALL_SERVER_PORT) || 8740 };
  }
  return null;
}

/** The hub prints its own publicUrl; through a tunnel the panel is on this machine's local port. */
export function localLink(link: string, port: number): string {
  const u = new URL(link.trim());
  u.protocol = 'http:'; u.hostname = 'localhost'; u.port = String(port);
  return u.toString();
}

export async function loginCli(flags: Record<string, string | boolean>): Promise<number> {
  const route = hubRoute();
  if (!route) {
    console.error('longhall login: this machine does not know where the Longhall hub is (no server here, no tunnel.env or deploy.env in ' + configDir() + ').\nRun it on the hub, or on a machine that joined the hub.');
    return 1;
  }
  let link: string;
  try {
    if (route.kind === 'local') link = execFileSync(process.execPath, [route.server, 'login-link', '--hours', '1'], { encoding: 'utf8' }).trim();
    else {
      const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ...route.sshOpts, route.target,
        'node ~/.local/share/longhall/server/server.mjs login-link --hours 1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      link = localLink(out.split('\n').find(l => l.includes('/login?code=')) || '', route.port);
    }
  } catch (e: any) {
    const why = String(e.stderr || e.message || e).trim().split('\n').slice(-2).join(' ');
    console.error(`longhall login: could not get a link from the hub${route.kind === 'ssh' ? ` (${route.target})` : ''}: ${why}`);
    return 1;
  }
  if (!/\/login\?code=/.test(link)) { console.error('longhall login: the hub gave no link'); return 1; }
  console.log(link);
  const opener = process.platform === 'darwin' ? 'open' : process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? 'xdg-open' : null;
  if (opener && !flags['no-open']) {
    spawn(opener, [link], { stdio: 'ignore', detached: true }).unref();
    console.error('Opened in the browser. The link works once, for one hour.');
  } else console.error('Open it in the browser where you use the panel. It works once, for one hour.');
  return 0;
}
