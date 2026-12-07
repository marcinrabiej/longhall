#!/usr/bin/env node
import { existsSync, readFileSync, mkdirSync, cpSync, readdirSync, rmSync, renameSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { spawn, spawnSync } from 'node:child_process';
import { paths, readJson, json, write, quote, run, environment, nameCheck, portCheck, api, retry } from './core.mjs';
import { start, stop, status, servicePreflight } from './services.mjs';
import { detect, configureMcp, removeMcp, verifyMcp } from './tools.mjs';
import { remote, hubOperation, tunnel, sshArgs } from './pairing.mjs';
import { openTerminal, select, text, confirm, summary, sanitizeName, openBrowser, commandExists, Cancelled } from './prompt.mjs';
import { downloadBase, installScriptUrl, fetchLatest, downloadRelease, sourceVersion, isPrebuilt, compareVersions } from './release.mjs';
import { hubMove, undoMove, rehome, importHub, verifyImport, discardCheck, moveDoctor, checkMove, appendLog, moveLogFile } from './move.mjs';

const HELP = `Longhall installation wizard (macOS / Linux, Node.js 24+)
  curl -fsSL https://longhall.ai/install.sh | bash   download a release and run this wizard
  ./install.sh                         interactive first installation (asks where the hub lives)
  ./install.sh hub --yes [options]     install this hub and its local agent
  ./install.sh join --hub user@host --yes [options]
  <prefix>/bin/longhall doctor         diagnose services, hub, agent and MCP
  <prefix>/bin/longhall login          print a one-hour, one-time panel login link
  <prefix>/bin/longhall update         download, verify and install the latest release
  <prefix>/bin/longhall update --source /path/to/checkout-or-unpacked-release
  <prefix>/bin/longhall uninstall [--purge]
  <prefix>/bin/longhall finish          retry pairing/enrollment/MCP after interruption
  <prefix>/bin/longhall run agent|hub|tunnel  foreground service (manual supervision)
  <prefix>/bin/longhall hub move user@server [--key FILE] [--ssh-port N] [--name NAME] [--trust-host SHA256:...] [--yes] [--accept-manual-work]
                                       move this hub with all its data to another computer;
                                       this computer stays in the panel under its name.
                                       A hub installed from a release sends that release along
                                       (no download); the log is kept in <prefix>/state/hub-move.log
  <prefix>/bin/longhall hub move user@server --check [--json] [same options]
                                       only check (no changes; creates config/ssh/hub_ed25519
                                       when key login is missing); --json prints one JSON object
  <prefix>/bin/longhall hub move --undo [--force]  bring a moved hub back to this computer
  <prefix>/bin/longhall rehome user@server [--key FILE] [--ssh-port N] [--yes]
                                       on a joined computer: connect to the server its hub moved to
  <prefix>/bin/longhall <agent-command>      existing agent CLI (list, roles, ...)
Options:
  --prefix DIR       dedicated install directory (default ~/.local/share/longhall-managed)
  --name NAME        unique machine name (2-31 lowercase letters/digits/_/-)
  --dirs JSON        project directories, e.g. '["~/projects"]'
  --access local|ssh hub panel access (always binds 127.0.0.1)
  --port PORT        hub listen port / joining host's local tunnel port (default 8740)
  --hub USER@HOST    existing SSH account on the hub; verify its host key first
  --key FILE         SSH private key, already authorized on the hub
  --ssh-port PORT    SSH port (default 22)
  --hub-command FILE absolute path of the hub's bin/longhall for a custom prefix
  --mcp detected|none     register global MCP for detected tools (default none)
  --enroll detected|none  opt into armory management for detected tools (default none)
  --service auto|none     launchd/systemd; none prints foreground commands
  --install-deps     install Node.js 24 and system prerequisites (shell entry only)
  --yes              accept noninteractive setup; MCP and enroll still need explicit options
  --import FILE      (used by hub move) start a new hub with the data exported from another hub
  --discard-import ID  (used by hub move --undo) uninstall a hub created by that move although it has paired hosts
  --trust-host SHA256:...  (hub move) add the server's host key to ~/.ssh/known_hosts, only if it has this fingerprint
No provider CLI or account is installed. Authenticate coding CLIs separately.
`;
const stringOptions = ['prefix','name','dirs','access','port','hub','key','ssh-port','hub-command','mcp','enroll','service','source','import','discard-import','trust-host'];
const booleanOptions = ['yes','help','purge','install-deps','undo','force','accept-manual-work','check','json'];
const { values: o, positionals } = parseArgs({ allowPositionals: true, strict: false, options: { ...Object.fromEntries(stringOptions.map(k => [k, { type: 'string' }])), ...Object.fromEntries(booleanOptions.map(k => [k, { type: 'boolean' }])) } });
let command = positionals[0];
let p;
try { p = paths(o.prefix || process.env.LONGHALL_INSTALL_ROOT); }
catch (e) { console.error(`Longhall: ${e.message}\nChoose another directory with --prefix. Use --help for options.`); process.exit(1); }
const installed = readJson(p.manifest);
const env = environment(p);
let logFile = null; // hub move: the human log is also appended to <prefix>/state/hub-move.log
const log = s => { console.error(s); if (logFile) appendLog(logFile, s); };
const save = m => json(p.manifest, m);
const agent = args => run(process.execPath, [join(p.share, 'agent.mjs'), ...args], { env });
const server = args => run(process.execPath, [join(p.share, 'server/server.mjs'), ...args], { env });
const serviceArgs = role => [process.execPath, join(p.share, 'installer/wizard.mjs'), '--prefix', p.root, 'run', role];
function roles(m) { return ['agent', ...(m.mode === 'hub' ? ['hub'] : ['tunnel'])]; }
function selected(m) { return detect().filter(t => t.installed); }
// Interactive mode: one question (where the hub lives), defaults for everything else,
// a summary and one confirmation. Project directories, MCP and armory are set in the panel.
let tty = null, remoteHubInstalled = false;
const validName = n => { try { nameCheck(n); return true; } catch { return false; } };
const keyPath = k => k ? resolve(k.replace(/^~\//, homedir() + '/')) : undefined;
const sshTarget = () => ({ hub: o.hub, key: keyPath(o.key), sshPort: Number(o['ssh-port'] || 22), hubCommand: o['hub-command'] });
const onTty = { stdio: () => [tty.stdinFd, 'inherit', 'inherit'] };
async function interactive() {
  tty = openTerminal();
  if (!tty) throw new Error('No terminal: choose hub or join and pass --yes. Use --help for options.');
  let choice = command;
  if (!['hub', 'join'].includes(command)) {
    choice = ['hub', 'join', 'server'][await select(tty, 'Where should your hub live?', [
      { label: 'This computer', hint: 'hub and agent here' },
      { label: 'I already have a hub', hint: 'connect this computer to it over SSH' },
      { label: 'On a server I own', hint: 'install the hub there over SSH, then connect this computer' },
    ])];
  }
  o.name ||= sanitizeName(hostname());
  while (!validName(o.name)) o.name = await text(tty, 'Name of this computer in the panel (2-31 lowercase letters, digits, _ or -)');
  while (choice !== 'hub' && !(o.hub && (() => { try { sshArgs({ hub: o.hub }); return true; } catch { return false; } })())) {
    if (o.hub) tty.output.write('Use user@host (or an SSH config alias).\n');
    o.hub = await text(tty, choice === 'server' ? 'SSH login to your server (user@host)' : 'SSH login to the hub (user@host)');
  }
  tty.output.write(`\nLonghall will be set up like this:\n${summary({ choice, name: o.name, hub: o.hub, root: p.root, port: Number(o.port || 8740), service: o.service || 'auto' })}\n\n`);
  if (!await confirm(tty, 'Install now?')) throw new Cancelled();
  if (choice !== 'hub') await sshSetup();
  if (choice === 'server') await installRemoteHub();
  command = choice === 'hub' ? 'hub' : 'join';
}
// Make SSH work the way a person expects: OpenSSH's own fingerprint prompt for an
// unknown host (never auto-accepted), and an optional dedicated key for the tunnel.
async function sshSetup() {
  const t = sshTarget();
  const probe = () => spawnSync('ssh', [...sshArgs(t), t.hub, 'true'], { encoding: 'utf8', timeout: 60_000 });
  let r = probe();
  if (r.status === 0) return;
  let err = r.stderr || r.error?.message || '';
  if (/HAS CHANGED|has changed/.test(err)) throw new Error(`The SSH host key of ${t.hub} has changed since this computer last connected. Ask whoever runs the server whether that is expected, fix ~/.ssh/known_hosts, then run the installer again.`);
  if (/Host key verification failed|No .*host key is known/i.test(err)) {
    if (!tty) throw new Error(`This computer has not connected to ${t.hub} before. Run the command in a terminal (to check the server's key fingerprint), connect once with: ssh ${t.hub}${command === 'hub' ? ', or pass --trust-host with the fingerprint you checked (longhall hub move --check --json lists it)' : ''}`);
    log(`\nThis computer has not connected to ${t.hub} before. SSH will show the server's key fingerprint;\nanswer yes only if it matches the server (ask its administrator, or check your hosting console).`);
    spawnSync('ssh', ['-o', 'StrictHostKeyChecking=ask', '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'ConnectTimeout=15', ...(t.key ? ['-i', t.key, '-o', 'IdentitiesOnly=yes'] : []), '-p', String(t.sshPort), t.hub, 'true'], { stdio: [tty.stdinFd, 'inherit', 'pipe'], encoding: 'utf8' }).stderr
      ?.split('\n').filter(l => l.trim() && !/Permission denied/.test(l)).forEach(l => log(l)); // only the key was wanted here
    r = probe(); err = r.stderr || '';
    if (r.status === 0) return;
    if (/Host key verification failed|No .*host key is known/i.test(err)) throw new Error(`The host key of ${t.hub} was not accepted, so Longhall cannot connect to it.`);
  }
  if (!/Permission denied|Too many authentication failures/i.test(err)) throw new Error(`Cannot connect to ${t.hub} over SSH: ${err.trim().split('\n').pop() || 'exit ' + r.status}`);
  const keyFile = join(p.config, 'ssh', 'hub_ed25519');
  // The key Longhall created earlier (by a previous run or for the panel's hub move) may already be authorized.
  if (!t.key && existsSync(keyFile) && spawnSync('ssh', [...sshArgs({ ...t, key: keyFile }), t.hub, 'true'], { encoding: 'utf8', timeout: 60_000 }).status === 0) { o.key = keyFile; return; }
  if (!tty) throw new Error(`This computer cannot log in to ${t.hub} with an SSH key. Run the command in a terminal to set up a key, or pass --key FILE with a key that works there.`);
  log(`\nThis computer cannot log in to ${t.hub} with an SSH key yet, and the services need a key that works without a password.`);
  if (!await confirm(tty, `Create a key for Longhall and add it to ${t.hub}? You type your password for ${t.hub} once`)) {
    throw new Error(`Set up key login first (this must work: ssh -o BatchMode=yes ${t.hub} true), or pass --key FILE, then run the installer again.`);
  }
  mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
  if (!existsSync(keyFile)) run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `longhall-${installed?.name || o.name}`, '-f', keyFile]);
  if (!commandExists('ssh-copy-id')) throw new Error(`ssh-copy-id is not installed. Add this line to ~/.ssh/authorized_keys on ${t.hub}, then run the installer again with --key ${keyFile}:\n${readFileSync(keyFile + '.pub', 'utf8').trim()}`);
  const copy = spawnSync('ssh-copy-id', ['-i', keyFile + '.pub', '-p', String(t.sshPort), '-o', 'StrictHostKeyChecking=yes', t.hub], { stdio: onTty.stdio() });
  t.key = keyFile;
  if (copy.status !== 0 || probe().status !== 0) throw new Error(`The new key ${keyFile} does not work on ${t.hub}. Check that the server allows key login, then run the installer again with --key ${keyFile}.`);
  o.key = keyFile;
  log('SSH key login works.');
}
// "On a server I own": run the bootstrap there over SSH (with a terminal for sudo).
async function installRemoteHub() {
  const t = sshTarget();
  try { remote(t, 'describe'); log(`${t.hub} already runs a Longhall hub; connecting this computer to it.`); return; } catch {}
  const [os, uid, host, linger] = run('ssh', [...sshArgs(t), t.hub, 'uname -s; id -u; hostname; loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true'], { timeout: 60_000 }).split('\n').map(s => s.trim());
  if (!['Linux', 'Darwin'].includes(os)) throw new Error(`${t.hub} runs ${os || 'an unknown system'}; the hub needs Linux or macOS.`);
  let name = sanitizeName(host) || 'hub';
  if (name === o.name) name = name.slice(0, 27) + '-hub';
  await bootstrapRemote(t, name, [], { os, uid, linger });
  remote(t, 'describe');
  remoteHubInstalled = true;
  log(`The hub runs on ${t.hub}. Connecting this computer to it...`);
}
// The bootstrap on a server over ssh -t (sudo prompts and the installer's questions reach this terminal).
// Lingering is turned on first for a non-root Linux account, so the hub keeps running after logout.
// local (hub move): { getSh, bundle, sha256 } already copied to the server; get.sh installs that
// bundle instead of downloading the published release. Without a terminal the output goes to log().
async function bootstrapRemote(t, name, extra = [], facts, local) {
  const [os, uid, linger] = facts ? [facts.os, facts.uid, facts.linger] : run('ssh', [...sshArgs(t), t.hub, 'uname -s; id -u; loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true'], { timeout: 60_000 }).split('\n').map(s => s.trim());
  if (os === 'Linux' && uid !== '0' && linger === 'no') {
    if (!tty) throw new Error(`The hub on ${t.hub} needs systemd lingering for your user there. Run sudo loginctl enable-linger "$USER" on ${t.hub}, or run this command in a terminal.`);
    log(`\nThe hub on ${t.hub} must keep running after you log out, which needs systemd "lingering" for your user there.`);
    if (!await confirm(tty, `Turn it on now (runs: sudo loginctl enable-linger "$USER" on ${t.hub})?`)) throw new Error(`Run sudo loginctl enable-linger "$USER" on ${t.hub}, then run the installer again.`);
    if (spawnSync('ssh', ['-t', ...sshArgs(t), t.hub, 'sudo loginctl enable-linger "$USER"'], { stdio: onTty.stdio() }).status !== 0) throw new Error(`Enabling lingering on ${t.hub} failed.`);
  }
  const args = `hub --yes --access ssh --name ${quote(name)}${extra.map(a => ' ' + quote(a)).join('')}`;
  const base = process.env.LONGHALL_DOWNLOAD_BASE ? `LONGHALL_DOWNLOAD_BASE=${quote(downloadBase())} ` : '';
  const script = local
    ? `LONGHALL_BUNDLE=${quote(local.bundle)} LONGHALL_BUNDLE_SHA256=${quote(local.sha256)} bash ${quote(local.getSh)} ${args}`
    : `curl -fsSL ${quote(installScriptUrl())} | ${base}bash -s -- ${args}`;
  log(`\nInstalling the hub on ${t.hub} (name: ${name})...`);
  const status = tty ? spawnSync('ssh', ['-t', ...sshArgs(t), t.hub, script], { stdio: onTty.stdio() }).status : await forwarded('ssh', [...sshArgs(t), t.hub, script]);
  if (status !== 0) throw new Error(`Installing the hub on ${t.hub} failed (see above). Fix the problem and run the installer again; it continues where it stopped.`);
}
// Runs a command without a terminal; its output lines go through log() (and so into the move's log file).
function forwarded(cmd, args) {
  return new Promise(done => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const forward = stream => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { log(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); } });
      stream.on('end', () => { if (buf) log(buf); buf = ''; });
    };
    forward(child.stdout); forward(child.stderr);
    child.on('error', e => { log(e.message); done(1); });
    child.on('close', code => done(code ?? 1));
  });
}
function joinLoginLink(m) {
  const cmd = m.hubCommand ? quote(m.hubCommand) : '"$HOME/.local/share/longhall-managed/bin/longhall"';
  const link = run('ssh', [...sshArgs(m), m.hub, `${cmd} login`]);
  const u = new URL(link); u.hostname = 'localhost'; u.port = String(m.port); return u.toString();
}
// After an interactive installation: start onboarding, open the panel, print the link.
async function welcome(m) {
  try {
    if (m.mode === 'hub') await api(p, 'POST', '/api/onboarding/start', {});
    else if (m.startRemoteOnboarding) { delete m.startRemoteOnboarding; save(m); const r = remote(m, 'onboarding-start'); if (!r.ok) throw new Error(r.error); }
  } catch (e) { if (!/no route|404|not found/i.test(e.message)) log(`Note: could not start the setup guide (${e.message}).`); }
  let link;
  try { link = m.mode === 'hub' ? server(['login-link', '--hours', '1']) : joinLoginLink(m); } catch (e) { log(`Could not create a login link (${e.message}). Run: ${join(p.bin, 'longhall')} login`); }
  const opened = link && openBrowser(link);
  log(`\nDone. ${m.mode === 'hub' ? 'Longhall runs on this computer.' : `This computer is connected to the hub on ${m.hub}.`}`);
  log(`The panel is at http://localhost:${m.port}${opened ? ' and is opening in your browser now' : ''}.`);
  if (link) log(`Sign-in link (works once, for one hour): ${link}`);
  log(`Later: ${join(p.bin, 'longhall')} login  (new sign-in link), doctor, update, uninstall`);
  if (!selected(m).length) log('Install and sign in to Claude Code, Codex or Antigravity CLI to run coding sessions.');
}
async function lingerPreflight(service) {
  try { servicePreflight(service); }
  catch (e) {
    if (!tty || !/lingering/.test(e.message)) throw e;
    log('\nLonghall services must keep running after you log out, which needs systemd "lingering" for your user.');
    if (!await confirm(tty, 'Turn it on now (runs: sudo loginctl enable-linger "$USER")?')) throw e;
    const user = process.env.USER || run('id', ['-un']);
    if (spawnSync('sudo', ['loginctl', 'enable-linger', user], { stdio: onTty.stdio() }).status !== 0) throw e;
    servicePreflight(service);
  }
}
function validate(m) {
  nameCheck(m.name); portCheck(m.port);
  if (!['hub','join'].includes(m.mode)) throw new Error('Choose hub or join');
  if (!['local','ssh'].includes(m.access)) throw new Error('Access must be local or ssh. Public HTTPS awaits device authentication; see docs/installation.md.');
  if (!['auto','none'].includes(m.service)) throw new Error('--service: auto or none');
  if (!['none','detected'].includes(m.mcp) || !['none','detected'].includes(m.enroll)) throw new Error('--mcp and --enroll: detected or none');
  if (!Array.isArray(m.directories) || m.directories.some(d => typeof d !== 'string' || !d || /[\n\r\0]/.test(d))) throw new Error('--dirs must be a JSON array of directory paths');
  if (Buffer.byteLength(join(p.state, 'agent.sock')) > 100) throw new Error('Prefix is too long for a Unix socket; choose a shorter --prefix');
  if (m.mode === 'join') { sshArgs(m); if (!Number.isInteger(m.sshPort) || m.sshPort < 1 || m.sshPort > 65535) throw new Error('Invalid SSH port'); }
}
async function build(source) {
  if (isPrebuilt(source)) return; // a downloaded release: nothing to build, no npm needed
  for (const pkg of ['collector','agent','server','web','mcp']) {
    log(`Building ${pkg}...`);
    run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: join(source, pkg), env, stdio: 'inherit', timeout: 600_000 });
    run('npm', ['run', 'build'], { cwd: join(source, pkg), env, stdio: 'inherit', timeout: 600_000 });
  }
}
function copyRuntime(source, m) {
  const stage = join(p.root, 'share.next');
  rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true, mode: 0o700 });
  cpSync(join(source, 'agent/dist'), stage, { recursive: true });
  cpSync(join(source, 'roles'), join(stage, 'roles'), { recursive: true, filter: f => !f.split('/').some(s => s.startsWith('._') || s === '.DS_Store') });
  cpSync(join(source, 'mcp/dist/mcp.mjs'), join(stage, 'mcp.mjs'));
  cpSync(join(source, 'install'), join(stage, 'installer'), { recursive: true, filter: f => !f.endsWith('/test') });
  cpSync(join(source, 'agent/build/armory/toml.mjs'), join(stage, 'installer/toml.mjs'));
  if (m.mode === 'hub') {
    cpSync(join(source, 'server/dist'), join(stage, 'server'), { recursive: true });
    cpSync(join(source, 'web/dist'), join(stage, 'server/web'), { recursive: true });
    const bundle = join(stage, 'server/agent-bundle');
    cpSync(join(source, 'agent/dist'), bundle, { recursive: true });
    cpSync(join(source, 'mcp/dist/mcp.mjs'), join(bundle, 'mcp.mjs'));
    run('tar', ['-cf', join(bundle, 'roles.tar'), '--exclude=._*', '-C', join(source, 'roles'), '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    // 0.25.0: the hub serves the release's Android app at /downloads/longhall.apk (server/downloads)
    if (existsSync(join(source, 'mobile/dist/longhall.apk'))) {
      mkdirSync(join(stage, 'server/downloads'), { recursive: true });
      for (const f of ['longhall.apk', 'longhall-apk.json']) if (existsSync(join(source, 'mobile/dist', f))) cpSync(join(source, 'mobile/dist', f), join(stage, 'server/downloads', f));
    }
  }
  for (const f of ['hooks.json','hooks-test.json','hooks-test-short.json']) {
    // Replace in the parsed strings instead, so spaces and quotes in prefixes remain valid JSON.
    const convert = x => typeof x === 'string' ? x.replaceAll('__LONGHALL_HOME__', quote(p.share)).replaceAll('__LONGHALL_ENV__', `LONGHALL_PREFIX=${quote(p.root)} `).replaceAll('__NODE__', quote(process.execPath)) : Array.isArray(x) ? x.map(convert) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k,v]) => [k,convert(v)])) : x;
    json(join(stage, f), convert(JSON.parse(readFileSync(join(stage, f), 'utf8'))));
  }
  if (installed) for (const role of roles(m).reverse()) stop(p, role, m.service);
  const previous = join(p.root, 'share.previous');
  rmSync(previous, { recursive: true, force: true });
  if (existsSync(p.share)) renameSync(p.share, previous);
  renameSync(stage, p.share);
  write(join(p.bin, 'longhall'), `#!/bin/sh\nexport LONGHALL_INSTALL_ROOT=${quote(p.root)}\nexec ${quote(process.execPath)} ${quote(join(p.share, 'installer/wizard.mjs'))} "$@"\n`, 0o755);
}
async function finish(m, { quiet = false } = {}) {
  if (m.mode === 'join') {
    const pairing = readJson(join(p.config, 'pairing.json'));
    write(join(p.config, 'mcp-token'), pairing.token + '\n');
    remote(m, 'finish', { name: m.name, installId: m.installId, enroll: m.enroll === 'detected' ? selected(m).map(t => t.id) : [] });
  } else {
    await retry(() => api(p, 'GET', '/api/machines'), 'Waiting for hub');
    await retry(async () => { const machine = (await api(p, 'GET', '/api/machines')).machines.find(x => x.name === m.name); if (machine?.status !== 'online') throw new Error(machine?.lastError || 'agent offline'); }, 'Waiting for local agent');
    if (!existsSync(join(p.config, 'mcp-token'))) write(join(p.config, 'mcp-token'), server(['service-token', 'wizard-' + m.installId.slice(0, 12), '--scopes', m.mcp === 'detected' ? 'dispatcher' : 'readonly']) + '\n');
    if (m.enroll === 'detected') for (const t of selected(m)) await api(p, 'POST', `/api/armory/nodes/${m.name}/enroll`, { tool: t.id, confirm: true });
  }
  if (m.mcp === 'detected') await configureMcp(p, selected(m), `http://127.0.0.1:${m.port}`);
  m.complete = true; m.uninstalled = false; save(m);
  if (quiet) return;
  if (tty) return welcome(m);
  log(`Ready: ${join(p.bin, 'longhall')} doctor\nPanel: http://localhost:${m.port}\nLogin: ${join(p.bin, 'longhall')} login`);
  if (m.mode === 'hub' && m.access === 'ssh') log(`On your other computer: ssh -N -L ${m.port}:127.0.0.1:${m.port} user@hub.example\nThen open http://localhost:${m.port}`);
  if (!selected(m).length) log('No coding tool detected. Install and sign in to Claude Code, Codex or Antigravity CLI to run sessions.');
}
async function install() {
  const known = new Set([...stringOptions,'yes','help','purge','install-deps']);
  for (const k of Object.keys(o)) if (!known.has(k)) throw new Error(`Unknown option: --${k}`);
  if (!o.yes && !installed) await interactive();
  if (command === 'update' && !o.source) {
    const base = downloadBase(), latest = await fetchLatest(base);
    const current = installed.version || sourceVersion(installed.source);
    if (current && installed.complete && compareVersions(latest.version, current) <= 0) { log(`Longhall ${current} is already up to date (latest release: ${latest.version}).`); return; }
    o.source = await downloadRelease(base, latest, join(p.root, 'releases'), log);
  }
  const m = installed || {
    format: 1, installId: randomUUID(), mode: command, name: o.name || sanitizeName(hostname()) || hostname().split('.')[0].toLowerCase().replace(/[^a-z0-9_-]/g, '-'),
    port: Number(o.port || 8740), access: o.access || 'local', directories: JSON.parse(o.dirs || '[]'), service: o.service || 'auto',
    mcp: o.mcp || 'none', enroll: o.enroll || 'none', hub: o.hub, key: o.key ? resolve(o.key.replace(/^~\//, homedir() + '/')) : undefined,
    sshPort: Number(o['ssh-port'] || 22), hubCommand: o['hub-command'], source: resolve(o.source || join(dirname(fileURLToPath(import.meta.url)), '..')), complete: false,
  };
  if (installed && command !== 'update') {
    const checks = { name:'name', port:'port', hub:'hub', service:'service', mcp:'mcp', enroll:'enroll', access:'access', 'hub-command':'hubCommand', 'ssh-port':'sshPort', key:'key' };
    if (command !== m.mode || Object.entries(checks).some(([flag,key]) => o[flag] !== undefined && String(o[flag]) !== String(m[key]))) throw new Error('This prefix already has an installation with different options. Reuse its saved options or choose a new prefix.');
  }
  if (o.source) m.source = resolve(o.source);
  if (remoteHubInstalled) m.startRemoteOnboarding = true; // done by the first interactive finish
  validate(m); await lingerPreflight(m.service);
  run('tmux', ['-V']);
  log(`Install ${m.mode}: ${m.name}\nDirectory: ${p.root}\nServices: ${m.service}; MCP: ${m.mcp}; armory enrollment: ${m.enroll}`);
  if (m.mode === 'join') remote(m, 'describe'); // Fail before build/mutation on an unknown SSH host key.
  // A key created by sshSetup() (config/ssh) may already be there; anything else is foreign.
  const foreign = existsSync(p.root) ? readdirSync(p.root).filter(e => !(e === 'config' && readdirSync(p.config).every(x => x === 'ssh'))) : [];
  if (!installed && foreign.length) throw new Error('Installation prefix is nonempty and has no install.json; choose an empty directory');
  mkdirSync(p.root, { recursive: true, mode: 0o700 });
  const lock = join(p.root, '.install-lock');
  try { mkdirSync(lock); } catch { throw new Error('Another installation is running. If it was interrupted, remove .install-lock only after checking the process has stopped.'); }
  try {
  await build(m.source);
  mkdirSync(p.root, { recursive: true, mode: 0o700 }); mkdirSync(p.state, { recursive: true, mode: 0o700 }); mkdirSync(p.config, { recursive: true, mode: 0o700 });
  m.complete = false; save(m); copyRuntime(m.source, m);
  m.version = sourceVersion(m.source); save(m);
  const releases = join(p.root, 'releases');
  if (existsSync(releases)) for (const d of readdirSync(releases)) if (join(releases, d) !== m.source) rmSync(join(releases, d), { recursive: true, force: true });
  if (!existsSync(join(p.config, 'agent.json'))) json(join(p.config, 'agent.json'), { name: m.name, directories: m.directories, permissionWaitSec: 86400, preToolUseQueue: [] });
  // hub move: the old hub's data is placed before the first start of this hub (server.json comes from it).
  if (m.mode === 'hub' && o.import) await importHub({ p, m, archive: resolve(o.import), log, save, serverCli: server });
  if (m.mode === 'hub' && !existsSync(join(p.config, 'server.json'))) json(join(p.config, 'server.json'), {
    token: randomBytes(32).toString('hex'), host:'127.0.0.1', port:m.port, publicUrl:`http://localhost:${m.port}`, machines:[{name:m.name,type:'local',socket:join(p.state,'agent.sock')}], dbPath:join(p.state,'server.db'), webDir:join(p.share,'server/web'), dataDir:join(p.share,'server'), knownHostsFile:join(p.state,'known_hosts'), limits:{probes:false},
  });
  if (m.mode === 'join') {
    const pairing = remote(m, 'provision', { name:m.name, installId:m.installId, localPort:m.port, mcp:m.mcp === 'detected' });
    json(join(p.config, 'pairing.json'), pairing);
  }
  for (const role of roles(m)) start(p, role, serviceArgs(role), m.service);
  if (m.service !== 'none') await finish(m);
  else log(`Files installed. Start the foreground services above, then run ${join(p.bin, 'longhall')} finish.`);
  } finally { rmSync(lock, { recursive: true, force: true }); }
}
async function doctor(m) {
  let failures = 0;
  const check = async (name, f) => { try { const detail = await f(); log(`OK   ${name}${detail ? ': ' + detail : ''}`); } catch (e) { failures++; log(`FAIL ${name}: ${e.message}`); } };
  await check('Node.js', () => { if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('24+ required'); return process.version; });
  await check('tmux', () => run('tmux',['-V']));
  await check('agent', () => agent(['ping']));
  await check('roles', () => { if (!['builder','jarl'].every(r => existsSync(join(p.share,'roles',r,'ROLE.md')))) throw new Error('Missing bundled roles; run update'); return 'builder, jarl'; });
  if (m.service !== 'none') for (const role of roles(m)) await check(`${role} service`, () => { if (!status(p,role)) throw new Error('Not running; inspect launchctl or journalctl'); });
  await check('hub and registered agent', async () => {
    const token = readFileSync(join(p.config,'mcp-token'),'utf8').trim();
    const r = await fetch(`http://127.0.0.1:${m.port}/api/machines`, {headers:{authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(8000)});
    if (!r.ok) throw new Error(`HTTP ${r.status}; check token and tunnel`);
    const x = (await r.json()).machines.find(x => x.name === m.name);
    if (x?.status !== 'online') throw new Error(x?.lastError || 'Machine not online/registered');
  });
  await check('credential permissions', () => { for (const file of ['mcp-token', m.mode === 'hub' ? 'server.json' : 'pairing.json']) if (statSync(join(p.config,file)).mode & 0o077) throw new Error(`${file} must be mode 600`); });
  if (m.mcp === 'detected') await check('MCP registrations', () => verifyMcp(p));
  for (const t of detect()) log(`${t.installed ? 'FOUND' : 'INFO '} ${t.id}: ${t.binary || (t.data ? 'configuration/app detected; CLI may be absent' : 'not installed (optional)')}`);
  log(`Logs: ${process.platform === 'linux' && m.service !== 'none' ? `journalctl ${process.getuid() === 0 ? '' : '--user '}-u '${p.id}-*'` : p.state}`);
  const moved = moveDoctor(p);
  if (moved) { if (!moved.ok) failures++; log(`${moved.ok ? 'INFO ' : 'FAIL'} ${moved.text}`); }
  if (!m.complete) { failures++; log('FAIL installation incomplete: run longhall finish after resolving service errors'); }
  if (failures) process.exitCode = 1;
}
async function uninstall(m) {
  if (o['discard-import'] !== undefined) discardCheck(m, o['discard-import']); // the move is being undone: the old hub owns these pairings again
  else if (m.mode === 'hub' && existsSync(join(p.config,'paired-hosts')) && readdirSync(join(p.config,'paired-hosts')).length) throw new Error('Uninstall paired hosts first so their tokens and hub registrations can be revoked.');
  if (!m.uninstalled) await verifyMcp(p);
  // Keep services alive until unenrollment is acknowledged by the hub.
  if (m.mode === 'join' && !m.uninstalled) remote(m,'remove',{name:m.name,installId:m.installId});
  if (!m.uninstalled) await removeMcp(p);
  for (const role of roles(m).reverse()) stop(p,role,m.service,true);
  rmSync(p.share,{recursive:true,force:true}); rmSync(join(p.root,'share.previous'),{recursive:true,force:true}); rmSync(p.bin,{recursive:true,force:true});
  if (m.source?.startsWith(join(p.root,'releases') + '/')) rmSync(join(p.root,'releases'),{recursive:true,force:true});
  if (o.purge) rmSync(p.root,{recursive:true,force:true});
  else { m.uninstalled = true; m.complete = false; save(m); }
  log(o.purge ? 'Uninstalled; dedicated installation directory removed.' : 'Uninstalled. Configuration, database and backups retained; rerun the repository installer to restore.');
}
async function moveCommand(fn, target) {
  if (fn === hubMove && o.check) return moveCheck(target);
  if (!o.yes) tty = openTerminal();
  const ctx = { p, o, log, tty, m: installed, target, sshSetup, keyPath, bootstrapRemote, finish, serviceArgs, save };
  if (fn !== hubMove) return fn(ctx);
  logFile = moveLogFile(p);
  log(`longhall hub move ${o.undo ? '--undo' : target || ''} (Longhall ${installed.version || 'unknown'}, ${tty ? 'terminal' : 'no terminal'})`);
  try { await (o.undo ? undoMove : hubMove)(ctx); appendLog(logFile, 'Finished.'); }
  catch (e) { appendLog(logFile, `Failed: ${e.message}`); throw e; }
  finally { logFile = null; }
}
// hub move --check [--json]: never prompts and never opens a terminal; the JSON object is the only stdout output.
async function moveCheck(target) {
  const r = installed ? await checkMove({ p, o, log, m: installed, target, keyPath }) : { ok: false, error: `No installation in ${p.root}.` };
  if (o.json) console.log(JSON.stringify(r));
  else if (r.ok) {
    const x = r.plan;
    log(`OK: the hub can move to ${x.target} (${x.targetOs}), Longhall ${x.version}${x.versionSource === 'local' ? ', sent from this hub' : ' (published release)'}, name there "${x.targetName}".`);
    for (const w of x.warnings) log(`Note: ${w}`);
    for (const b of x.blockers) log(`Needs work by hand (or move with --accept-manual-work): ${b.text}`);
  } else {
    log(`Not ready: ${r.error}`);
    if (r.need === 'host-key') log(`Host key fingerprints: ${r.fingerprints.join(', ')}\nIf one matches the server, run the check again with --trust-host <fingerprint>.`);
    if (r.need === 'key-login') log(`Add this line to ~/.ssh/authorized_keys on the server:\n${r.publicKey}`);
  }
  process.exitCode = r.ok ? 0 : 1;
}
async function main() {
  if (o.help || command === 'help') { console.log(HELP); return; }
  if (command === 'hub' && positionals[1] === 'move') { if (!installed && !o.check) throw new Error(`No installation in ${p.root}.`); await moveCommand(hubMove, positionals[2]); return; }
  if (command === 'rehome') { if (!installed) throw new Error(`No installation in ${p.root}.`); await moveCommand(rehome, positionals[1]); return; }
  if (!command || ['hub','join','update'].includes(command)) { if (command === 'update' && !installed) throw new Error('No installation to update'); await install(); return; }
  if (!installed) throw new Error(`No installation in ${p.root}. Run ./install.sh first.`);
  if (command === 'hub-op') {
    let input = ''; for await (const chunk of process.stdin) { input += chunk; if (input.length > 16384) throw new Error('Input too large'); }
    const lock = join(p.config,'pairing.lock');
    const exclusive = ['provision','remove'].includes(positionals[1]);
    if (exclusive) try { mkdirSync(lock); } catch { throw new Error('Pairing operation already running (if interrupted, remove config/pairing.lock after checking no installer runs)'); }
    try { const body = JSON.parse(input || '{}'); console.log(JSON.stringify(positionals[1] === 'verify-import' ? await verifyImport(p,installed,body) : await hubOperation(p,installed,positionals[1],body))); } finally { if (exclusive) rmSync(lock,{recursive:true}); }
  } else if (command === 'run') {
    const role = positionals[1];
    if (!roles(installed).includes(role)) throw new Error('Unknown service');
    if (role === 'tunnel') tunnel(p,installed);
    else {
      const child = spawn(process.execPath,[join(p.share,role === 'hub' ? 'server/server.mjs' : 'agent.mjs'),'serve'],{env,stdio:'inherit'});
      for (const sig of ['SIGINT','SIGTERM']) process.on(sig,() => child.kill(sig));
      child.on('error',e => { log(e.message); process.exitCode=1; });
      child.on('exit',code => { process.exitCode=code || 0; });
    }
  } else if (command === 'finish') {
    // In a terminal (after --service none), finish ends like an interactive installation: guide, link, browser.
    if (!o.yes && process.stdin.isTTY) tty = openTerminal();
    await finish(installed);
  }
  else if (command === 'doctor') await doctor(installed);
  else if (command === 'uninstall') await uninstall(installed);
  else if (command === 'login') console.log(installed.mode === 'hub' ? server(['login-link','--hours','1']) : joinLoginLink(installed)); else {
    // Forward original agent arguments without reparsing/removing its flags.
    const args = process.argv.slice(2); if (args[0] === '--prefix') args.splice(0,2);
    const child = spawn(process.execPath,[join(p.share,'agent.mjs'),...args],{env,stdio:'inherit'});
    child.on('exit',code => { process.exitCode=code || 0; });
  }
}
main().finally(() => tty?.close()).catch(e => { if (e instanceof Cancelled) { log('Cancelled; nothing was installed.'); process.exitCode = 130; return; } log(`Longhall: ${e.message}\nUse --help, or run the installed longhall doctor. An interrupted setup can be rerun with the same prefix.`); process.exitCode=1; });
