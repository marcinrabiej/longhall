// Adding a machine from the panel: bootstrap over ssh. Checks node >= 22, tmux and claude (reports what is missing with an
// install hint, never installs system packages itself), uploads the agent bundle (tar over ssh), runs install.sh
// (optionally in an isolated LONGHALL_PREFIX), writes agent.json with the directories from the dialog, starts the agent
// (tmux or launchd) and registers an ssh connector. Removal = unregister and optionally uninstall.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { MachineDef } from './config.mjs';
import { shq } from './agentconn.mjs';

export interface AddMachineInput {
  name: string; host: string; user: string; keyPath?: string | null; port?: number | null; jump?: string | null;
  directories?: string[]; prefix?: string | null;
}

export type Runner = (args: string[], input?: Buffer | string, timeoutMs?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

/** Default runner: the real ssh (from PATH, so tests can substitute a fake). */
export const sshRunner: Runner = (args, input, timeoutMs = 120e3) => new Promise(resolve => {
  const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  const t = setTimeout(() => { child.kill('SIGKILL'); err += `\ntimed out after ${Math.round(timeoutMs / 1000)} s`; }, timeoutMs);
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { err = (err + d).slice(-8000); });
  child.stdin.on('error', () => {});
  child.on('error', e => { clearTimeout(t); resolve({ code: 127, stdout: out, stderr: String(e.message) }); });
  child.on('close', code => { clearTimeout(t); resolve({ code: code ?? 1, stdout: out, stderr: err }); });
  if (input !== undefined) child.stdin.end(input); else child.stdin.end();
});

export function validateAdd(i: AddMachineInput, existing: string[]): string | null {
  if (!i || typeof i.name !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(i.name)) return 'name: 2-40 characters [a-z0-9-]';
  if (existing.includes(i.name)) return `machine ${i.name} is already registered`;
  if (typeof i.host !== 'string' || !/^[A-Za-z0-9.:_-]+$/.test(i.host)) return 'host: name or address';
  if (typeof i.user !== 'string' || !/^[a-z_][a-z0-9_.-]{0,31}$/i.test(i.user)) return 'user: account name';
  if (i.port != null && (!Number.isInteger(i.port) || i.port < 1 || i.port > 65535)) return 'port: 1-65535';
  if (i.keyPath != null && i.keyPath !== '' && (typeof i.keyPath !== 'string' || !/^[~/][^\s'"`$;&|]*$/.test(i.keyPath))) return 'key: path without spaces or special characters';
  if (i.jump != null && i.jump !== '' && (typeof i.jump !== 'string' || !/^[A-Za-z0-9@.:_,-]+$/.test(i.jump))) return 'jump: user@host[:port]';
  if (i.prefix != null && i.prefix !== '' && (typeof i.prefix !== 'string' || !/^~\/\.?[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(i.prefix))) return 'prefix: ~/<dir> (isolated install)';
  if (i.directories !== undefined && (!Array.isArray(i.directories) || i.directories.some(d => typeof d !== 'string' || !/^[~/]/.test(d) || /["'`$;&|\n]/.test(d)))) return 'directories: paths ~/... or /...';
  return null;
}

/** ssh arguments: key, port, jump, Longhall known_hosts (TOFU accept-new), target. */
export function sshArgs(i: Pick<AddMachineInput, 'host' | 'user' | 'keyPath' | 'port' | 'jump'>, knownHosts?: string | null): string[] {
  const a: string[] = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];
  if (knownHosts) a.push('-o', `UserKnownHostsFile=${knownHosts} ~/.ssh/known_hosts`, '-o', 'StrictHostKeyChecking=accept-new');
  if (i.keyPath) a.push('-i', i.keyPath, '-o', 'IdentitiesOnly=yes');
  if (i.port && i.port !== 22) a.push('-p', String(i.port));
  if (i.jump) a.push('-J', i.jump);
  a.push(`${i.user}@${i.host}`);
  return a;
}

/** Machine probe script (sh, installs nothing). Output: key=value lines. */
export const PROBE = `
echo "home=$HOME"
echo "os=$(uname -s)"
echo "arch=$(uname -m)"
for c in "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.local/bin/node"; do
  if [ -n "$c" ] && [ -x "$c" ]; then echo "node=$c"; echo "node_version=$("$c" -v 2>/dev/null)"; break; fi
done
for c in "$(command -v tmux 2>/dev/null)" /opt/homebrew/bin/tmux /usr/local/bin/tmux /usr/bin/tmux; do
  if [ -n "$c" ] && [ -x "$c" ]; then echo "tmux=$c"; echo "tmux_version=$("$c" -V 2>/dev/null)"; break; fi
done
for c in "$(command -v claude 2>/dev/null)" "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
  if [ -n "$c" ] && [ -x "$c" ]; then echo "claude=$c"; echo "claude_version=$("$c" --version 2>/dev/null | head -1)"; break; fi
done
command -v tar >/dev/null 2>&1 && echo "tar=yes"
`;

export interface Probe { home: string | null; os: string | null; arch: string | null; node: string | null; nodeVersion: string | null; tmux: string | null; tmuxVersion: string | null; claude: string | null; claudeVersion: string | null; tar: boolean }

export function parseProbe(out: string): Probe {
  const kv: Record<string, string> = {};
  for (const l of out.split('\n')) { const i = l.indexOf('='); if (i > 0) kv[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return { home: kv.home || null, os: kv.os || null, arch: kv.arch || null, node: kv.node || null, nodeVersion: kv.node_version || null, tmux: kv.tmux || null, tmuxVersion: kv.tmux_version || null, claude: kv.claude || null, claudeVersion: kv.claude_version || null, tar: kv.tar === 'yes' };
}

/** Missing requirements with install hints (Longhall never installs system packages itself). */
export function missing(p: Probe): { what: string; hint: string }[] {
  const mac = p.os === 'Darwin';
  const out: { what: string; hint: string }[] = [];
  const major = p.nodeVersion ? Number(/^v?(\d+)/.exec(p.nodeVersion)?.[1] || 0) : 0;
  if (!p.node) out.push({ what: 'node (>= 22)', hint: mac ? 'brew install node' : 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs' });
  else if (major < 22) out.push({ what: `node >= 22 (found ${p.nodeVersion})`, hint: mac ? 'brew upgrade node' : 'curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs' });
  if (!p.tmux) out.push({ what: 'tmux', hint: mac ? 'brew install tmux' : 'sudo apt-get install -y tmux' });
  if (!p.claude) out.push({ what: 'claude (Claude Code)', hint: 'curl -fsSL https://claude.ai/install.sh | bash   (then once: claude, log in)' });
  if (!p.tar) out.push({ what: 'tar', hint: mac ? 'part of the system' : 'sudo apt-get install -y tar' });
  return out;
}

/** Agent bundle files required for install (from deploy.sh: agent/dist + roles.tar + mcp.mjs). */
export const BUNDLE_FILES = ['agent.mjs', 'hook.mjs', 'statusline.mjs', 'collect.mjs', 'hooks.json', 'hooks-test.json', 'hooks-test-short.json', 'install.sh'];

export function bundleOk(dir: string | undefined): string | null {
  if (!dir || !existsSync(dir)) return `no agent bundle (${dir || 'agentBundleDir'}) - deploy the server with server/deploy.sh`;
  const have = readdirSync(dir);
  const lack = BUNDLE_FILES.filter(f => !have.includes(f));
  return lack.length ? `agent bundle incomplete (${dir}): missing ${lack.join(', ')}` : null;
}

/** tar of the bundle (stdout as a Buffer). */
export function tarBundle(dir: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const files = readdirSync(dir).filter(f => !f.startsWith('._') && f !== '.DS_Store');
    const child = spawn('tar', ['-C', dir, '-cf', '-', ...files], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const chunks: Buffer[] = [];
    let err = '';
    child.stdout.on('data', d => chunks.push(d));
    child.stderr.on('data', d => { err += d; });
    child.on('close', code => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`tar: ${err.trim() || code}`)));
  });
}

export interface BootstrapStep { step: string; status: 'running' | 'ok' | 'failed' | 'skipped'; message: string; at: string; detail?: any }
export interface BootstrapJob { id: string; machine: string; status: 'running' | 'ok' | 'failed'; steps: BootstrapStep[]; startedAt: string; finishedAt: string | null; missing?: { what: string; hint: string }[]; def?: MachineDef; error?: string }

/** Install paths on the target machine (from HOME in the probe). */
export function targetPaths(home: string, prefix: string | null | undefined) {
  if (prefix) {
    const p = prefix.replace(/^~(?=\/)/, home).replace(/\/+$/, '');
    return { prefix: p, inst: `${p}/share`, incoming: `${p}/incoming`, state: `${p}/state` };
  }
  return { prefix: null, inst: `${home}/.local/share/longhall`, incoming: `${home}/.local/share/longhall/.incoming`, state: `${home}/.local/state/longhall` };
}

export class Bootstrapper {
  constructor(private bundleDir: string | undefined, private knownHosts: string | null, private run: Runner = sshRunner) {}

  /**
   * Full bootstrap. onStep receives every step (the panel polls the job state). Returns the ssh connector definition to register.
   * Nothing is installed system-wide; missing node/tmux/claude = an error with hints.
   */
  async install(i: AddMachineInput, onStep: (s: BootstrapStep) => void): Promise<{ def: MachineDef; probe: Probe }> {
    const step = (name: string, status: BootstrapStep['status'], message: string, detail?: any) => onStep({ step: name, status, message, at: new Date().toISOString(), detail });
    const args = sshArgs(i, this.knownHosts);
    const b = bundleOk(this.bundleDir);
    if (b) { step('bundle', 'failed', b); throw new Error(b); }

    step('probe', 'running', `ssh ${i.user}@${i.host}: checking node, tmux, claude`);
    const pr = await this.run([...args, 'sh -s'], PROBE, 60e3);
    if (pr.code !== 0) { const m = `ssh failed (code ${pr.code}): ${(pr.stderr || pr.stdout).trim().split('\n').slice(-3).join(' | ')}`; step('probe', 'failed', m); throw new Error(m); }
    const probe = parseProbe(pr.stdout);
    const lack = missing(probe);
    if (!probe.home) { step('probe', 'failed', 'could not read the home directory'); throw new Error('no HOME'); }
    if (lack.length) {
      const m = `missing: ${lack.map(x => x.what).join(', ')} - install and try again`;
      step('probe', 'failed', m, { probe, missing: lack });
      const e: any = new Error(m); e.missing = lack; e.probe = probe; throw e;
    }
    step('probe', 'ok', `${probe.os} ${probe.arch}, node ${probe.nodeVersion}, ${probe.tmuxVersion}, claude ${probe.claudeVersion}`, { probe });

    const tp = targetPaths(probe.home, i.prefix);
    step('upload', 'running', `uploading the agent bundle to ${tp.incoming}`);
    const tar = await tarBundle(this.bundleDir!);
    const up = await this.run([...args, `rm -rf ${shq(tp.incoming)} && mkdir -p ${shq(tp.incoming)} && tar -C ${shq(tp.incoming)} -xf -`], tar, 120e3);
    if (up.code !== 0) { const m = `upload failed: ${(up.stderr || '').trim().slice(-300)}`; step('upload', 'failed', m); throw new Error(m); }
    step('upload', 'ok', `${Math.round(tar.length / 1024)} KB`);

    const dirs = JSON.stringify((i.directories || []).map(d => d.trim()).filter(Boolean));
    const cmd = [`bash ${shq(tp.incoming + '/install.sh')} local --from ${shq(tp.incoming)} --agent-name ${shq(i.name)} --dirs ${shq(dirs)}`, tp.prefix ? `--prefix ${shq(tp.prefix)}` : ''].join(' ');
    step('install', 'running', tp.prefix ? `install.sh in isolated prefix ${tp.prefix}` : 'install.sh (default install)');
    const ins = await this.run([...args, cmd], undefined, 180e3);
    if (ins.code !== 0) { const m = `install.sh failed (code ${ins.code}): ${(ins.stderr || ins.stdout).trim().split('\n').slice(-4).join(' | ')}`; step('install', 'failed', m, { stdout: ins.stdout.slice(-2000) }); throw new Error(m); }
    step('install', 'ok', ins.stdout.trim().split('\n').filter(l => /agent:|role:|roles:|agent.json|answers|responds/.test(l)).join(' | ').slice(0, 400), { stdout: ins.stdout.slice(-2000) });

    const def: MachineDef = {
      // the connector adds BatchMode, ServerAlive and the Longhall known_hosts itself (AgentConnection)
      name: i.name, type: 'ssh', ssh: stripKnownHosts(args),
      agentPath: `${tp.inst}/agent.mjs`, node: probe.node!,
      ...(tp.prefix ? { env: { LONGHALL_PREFIX: tp.prefix } } : {}),
      bootstrap: { prefix: tp.prefix, agentName: i.name, host: i.host, user: i.user, port: i.port ?? null, keyPath: i.keyPath ?? null, jump: i.jump ?? null, home: probe.home, platform: probe.os, directories: i.directories || [], at: new Date().toISOString() },
    };
    return { def, probe };
  }

  /** Uninstall: stops the agent (tmux / launchd) and removes its files; without a prefix the caller must confirm explicitly. */
  async uninstall(def: MachineDef): Promise<{ ok: boolean; output: string }> {
    const bs = def.bootstrap;
    if (!bs) throw new Error('machine without bootstrap data - uninstall manually');
    const args = sshArgs({ host: bs.host, user: bs.user, keyPath: bs.keyPath, port: bs.port, jump: bs.jump }, this.knownHosts);
    const inst = bs.prefix ? `${bs.prefix}/share` : `${bs.home}/.local/share/longhall`;
    const cmd = `bash ${shq(inst + '/install.sh')} uninstall --agent-name ${shq(bs.agentName)}${bs.prefix ? ` --prefix ${shq(bs.prefix)}` : ''}`;
    const r = await this.run([...args, cmd], undefined, 60e3);
    return { ok: r.code === 0, output: (r.stdout + r.stderr).trim().slice(-1000) };
  }
}

function stripKnownHosts(a: string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < a.length; k++) {
    if (a[k] === '-o' && /^(UserKnownHostsFile|StrictHostKeyChecking|BatchMode|ConnectTimeout)=/.test(a[k + 1] || '')) { k++; continue; }
    out.push(a[k]);
  }
  return out;
}
