// SSH authenticates the hub account. Provisioning issues and consumes a five-minute
// purpose=host code from the shared devices.mts store before creating an MCP token.
import { join } from 'node:path';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { start } from './services.mjs';
import { quote, run, api, readJson, json, nameCheck, hash, retry, environment, portCheck } from './core.mjs';

export function sshArgs(m) {
  if (!/^[a-zA-Z0-9_.@:[\]-]+$/.test(m.hub || '') || m.hub.startsWith('-')) throw new Error('Invalid SSH target; use user@host or an SSH config alias');
  return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', ...(m.key ? ['-i', m.key, '-o', 'IdentitiesOnly=yes'] : []), '-p', String(m.sshPort || 22)];
}
export function remote(m, op, body = {}) {
  const command = m.hubCommand ? quote(m.hubCommand) : '"$HOME/.local/share/longhall-managed/bin/longhall"';
  return JSON.parse(run('ssh', [...sshArgs(m), m.hub, `${command} hub-op ${quote(op)}`], { input: JSON.stringify(body), timeout: 90_000 }));
}
function serverCli(p, args, input) { return run(process.execPath, [join(p.share, 'server/server.mjs'), ...args], { env: environment(p), input }); }
function pairFile(p, name) { return join(p.config, 'paired-hosts', nameCheck(name) + '.json'); }
async function matching(p, b) {
  const pair = readJson(pairFile(p, b.name));
  if (!pair || pair.installId !== b.installId) throw new Error('Pairing identity differs. Remove the old host in the original installation before reusing its name.');
  return pair;
}
export async function hubOperation(p, m, op, b) {
  if (m.mode !== 'hub') throw new Error('This installation is not a hub');
  // version/name/importedFrom/complete since 0.21.0 (hub move checks the target with them)
  if (op === 'describe') return { port: readJson(join(p.config, 'server.json')).port, root: p.root, version: m.version, name: m.name, complete: !!m.complete, importedFrom: m.importedFrom?.exportId || null };
  if (op === 'onboarding-start') { // a hub the installer just set up on the user's server; older hubs lack the route
    try { await api(p, 'POST', '/api/onboarding/start', {}); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  }
  nameCheck(b.name);
  if (!/^[a-f0-9-]{36}$/.test(b.installId || '')) throw new Error('Invalid installation identity');
  const file = pairFile(p, b.name);
  if (op === 'provision') {
    const localPort = portCheck(b.localPort);
    const configFile = join(p.config, 'server.json');
    const config = readJson(configFile);
    const hosts = [`127.0.0.1:${localPort}`, `localhost:${localPort}`, `[::1]:${localPort}`];
    if (localPort !== config.port && hosts.some(h => !(config.allowedHosts || []).includes(h))) {
      if (m.service === 'none') throw new Error('Custom forwarding port needs allowedHosts in config/server.json and a manual hub restart first');
      config.allowedHosts = [...new Set([...(config.allowedHosts || []), ...hosts])];
      json(configFile, config);
      // Exact loopback hosts only; keep DNS-rebinding/Origin protection intact.
      start(p, 'hub', [process.execPath, join(p.share, 'installer/wizard.mjs'), '--prefix', p.root, 'run', 'hub'], m.service);
      await retry(() => api(p, 'GET', '/api/machines'), 'Waiting for hub after adding the tunnel port');
    }
    const existing = readJson(file);
    if (existing) { await matching(p, b); return existing; }
    // rehome: the computer expects the pairing its old hub had; never create a new one silently.
    if (b.rehome) throw new Error(`This hub has no pairing for ${b.name}. Was it moved from the hub ${b.name} was joined to? To add ${b.name} as a new computer, uninstall it there and join this hub instead.`);
    const machines = (await api(p, 'GET', '/api/machines')).machines;
    if (machines.some(x => x.name === b.name)) throw new Error('Machine name already exists on the hub; choose a new name');
    mkdirSync(join(p.state, 'paired'), { recursive: true, mode: 0o700 });
    const socket = join(p.state, 'paired', hash(b.installId) + '.sock');
    if (Buffer.byteLength(socket) > 100) throw new Error('Hub prefix is too long for a Unix socket (use a shorter --prefix)');
    // Existing pair files above retain their token. New hosts must use the shared
    // single-use code exchange; never fall back to direct token creation on failure.
    const grant = JSON.parse(serverCli(p, ['host-pairing', 'issue'], JSON.stringify({ name: b.name, installId: b.installId, mcp: !!b.mcp })));
    const { token, tokenName } = JSON.parse(serverCli(p, ['host-pairing', 'exchange'], JSON.stringify({ code: grant.code, name: b.name, installId: b.installId })));
    const pair = { name: b.name, installId: b.installId, socket, port: readJson(join(p.config, 'server.json')).port, tokenName, token, mcp: !!b.mcp };
    json(file, pair);
    return pair;
  }
  if (op === 'remove' && !existsSync(file)) {
    const machines = (await api(p, 'GET', '/api/machines')).machines;
    if (machines.some(x => x.name === b.name)) throw new Error('Host is no longer owned by this pairing; refusing removal');
    serverCli(p, ['service-token', '--revoke', 'wizard-' + hash(b.installId)]);
    rmSync(join(p.state, 'paired', hash(b.installId) + '.sock'), { force: true });
    return { ok: true }; // Retry after an interrupted local uninstall.
  }
  const pair = await matching(p, b);
  if (op === 'clear-socket') { rmSync(pair.socket, { force: true }); return { ok: true }; }
  if (op === 'finish') {
    const machines = (await api(p, 'GET', '/api/machines')).machines;
    if (!machines.some(x => x.name === b.name)) {
      await retry(async () => { if (!existsSync(pair.socket)) throw new Error('Reverse SSH socket is not ready'); }, 'Waiting for reverse tunnel');
      await api(p, 'POST', '/api/machines/attach', { name: b.name, socket: pair.socket });
    }
    await retry(async () => { const v = (await api(p, 'GET', '/api/machines')).machines.find(x => x.name === b.name); if (v?.status !== 'online') throw new Error(v?.lastError || 'agent offline'); }, 'Waiting for paired agent');
    for (const tool of b.enroll || []) {
      if (!['claude', 'codex', 'antigravity'].includes(tool)) throw new Error('Unknown tool');
      await api(p, 'POST', `/api/armory/nodes/${b.name}/enroll`, { tool, confirm: true });
    }
    return { ok: true };
  }
  if (op === 'remove') {
    const machines = (await api(p, 'GET', '/api/machines')).machines;
    if (machines.some(x => x.name === b.name)) {
      for (const tool of ['claude', 'codex', 'antigravity']) await api(p, 'POST', `/api/armory/nodes/${b.name}/unenroll`, { tool });
      await api(p, 'POST', `/api/machines/${b.name}/remove`, {});
    }
    serverCli(p, ['service-token', '--revoke', pair.tokenName]);
    rmSync(file, { force: true }); rmSync(pair.socket, { force: true });
    return { ok: true };
  }
  throw new Error('Unknown hub operation');
}
export function tunnel(p, m) {
  const pairing = readJson(join(p.config, 'pairing.json'));
  remote(m, 'clear-socket', { name: m.name, installId: m.installId });
  const args = [...sshArgs(m), '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'StreamLocalBindMask=0177', '-R', `${pairing.socket}:${join(p.state, 'agent.sock')}`, '-L', `127.0.0.1:${m.port}:127.0.0.1:${pairing.port}`, m.hub];
  const child = spawn('ssh', args, { stdio: 'inherit' });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
  child.on('error', e => { console.error(e.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code === 0 ? 1 : code || 1; });
}
