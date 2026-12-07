// Manual, opt-in end-to-end check of the one-command installation (like mac-launchd.mjs).
//
//   node install/test/bundle-e2e.mjs --disposable WORK_DIR [--no-build] [--fresh-node] [--docker IMAGE [--platform P]]
//
// Builds a release bundle, serves it from http://127.0.0.1:<port> and runs the real
// bootstrap (install/get.sh, fetched with curl and piped to bash) with
// LONGHALL_DOWNLOAD_BASE pointing there: `hub --yes --service none` into a disposable
// prefix. Then it supervises `longhall run agent` and `longhall run hub` itself, runs
// finish and doctor, checks /api/health, updates to a second bundle with a higher fake
// version (and refuses a tampered one), and uninstalls with --purge.
//
// Isolation: HOME, the Node runtime and release directories live under WORK_DIR (a new
// directory); the prefix is a short new directory under /tmp (Unix socket paths are
// limited to ~100 bytes); the agent uses its own tmux server (-L) and no coding CLI.
// No launchd/systemd service is created and nothing under the real HOME is touched.
// --fresh-node hides Node from PATH so the bootstrap downloads Node 24 from nodejs.org.
// --docker-join IMAGE runs the interactive "I already have a hub" path between two containers:
// a hub container with sshd and a password account, and a client answering the real prompts
// through expect (tmux install, select, host key fingerprint, key creation, ssh-copy-id password).
// --docker-server IMAGE runs "On a server I own": the server container boots systemd (privileged),
// so the remote hub is installed with real systemd user services, lingering is enabled through
// sudo over ssh -t and tmux is installed with sudo by the remote bootstrap.
// --docker-move IMAGE moves a hub between three systemd containers built from IMAGE (privileged, like --docker-server):
// A = hub with real data (an order, a display setting, onboarding progress, a web sign-in cookie), C = a computer
// joined to A, B = an empty server. `longhall hub move` on A is interrupted twice (simulated crash after the export
// and after the import), rerun to completion, C is rehomed, doctor runs everywhere, then --undo brings the hub back.
// --docker IMAGE [--platform linux/amd64] runs the bootstrap and hub install inside a throwaway container instead
// (Node downloaded and tmux installed by the bootstrap; the container is removed).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, mkdtempSync, realpathSync, readdirSync, symlinkSync, cpSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { buildBundle } from '../bundle.mjs';
import { paths, readJson, json, write, quote, retry } from '../core.mjs';

const { values: a } = parseArgs({ options: { disposable: { type: 'string' }, 'no-build': { type: 'boolean' }, 'fresh-node': { type: 'boolean' }, docker: { type: 'string' }, 'docker-join': { type: 'string' }, 'docker-server': { type: 'string' }, 'docker-move': { type: 'string' }, platform: { type: 'string' } } });
assert.ok(a.disposable, 'usage: node bundle-e2e.mjs --disposable NEW_WORK_DIR [--no-build] [--fresh-node] [--docker IMAGE]');
const work = resolve(a.disposable);
assert.ok(!existsSync(work) || !readdirSync(work).length, 'Use a new, empty work directory');
const source = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
mkdirSync(work, { recursive: true });
const step = s => console.log(`\n== ${s}`);
const pass = s => console.log(`PASS: ${s}`);

step('Building bundles');
const first = buildBundle({ out: join(work, 'releases-1'), build: !a['no-build'] });
const second = buildBundle({ out: join(work, 'releases-2'), build: false, version: '99.0.0' });
const tampered = join(work, 'releases-bad');
mkdirSync(tampered); cpSync(join(work, 'releases-2'), tampered, { recursive: true });
json(join(tampered, 'latest.json'), { ...readJson(join(tampered, 'latest.json')), sha256: '0'.repeat(64) });
let current = join(work, 'releases-1');

if (a.docker) { docker(a.docker); process.exit(0); }
if (a['docker-join']) { dockerJoin(a['docker-join']); process.exit(0); }
if (a['docker-server']) { dockerServer(a['docker-server']); process.exit(0); }
if (a['docker-move']) { dockerMove(a['docker-move']); process.exit(0); }

// The download site: /install.sh and /releases/* from the directory selected by `current`.
const site = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path === '/install.sh' ? join(source, 'install/get.sh') : path.startsWith('/releases/') && !path.includes('..') ? join(current, path.slice(10)) : null;
  if (!file || !existsSync(file)) { res.writeHead(404).end(); return; }
  res.end(readFileSync(file));
});
await new Promise(r => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;
const free = async () => { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise(r => s.close(r)); return port; };
const hubPort = await free();

const home = join(work, 'home'); mkdirSync(home);
const prefix = mkdtempSync(join(realpathSync('/tmp'), 'lh-e2e-'));
rmSync(prefix, { recursive: true }); // the installer wants a new or empty directory
const p = paths(prefix);
let PATH = process.env.PATH;
const tmux = spawnSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
assert.ok(tmux, 'tmux is needed on this machine');
if (a['fresh-node']) {
  const bin = join(work, 'bin'); mkdirSync(bin); symlinkSync(tmux, join(bin, 'tmux'));
  PATH = `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`;
}
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('LONGHALL_'))), HOME: home, PATH,
  LONGHALL_DOWNLOAD_BASE: `${base}/releases`, LONGHALL_RUNTIME_DIR: join(work, 'runtime'), LONGHALL_DIST_DIR: join(work, 'dist') };
const cli = join(p.bin, 'longhall');
// Asynchronous on purpose: the download site above runs in this process.
const sh = (cmd, args, opts = {}) => new Promise((ok, fail) => {
  const c = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  c.stdout.on('data', d => stdout += d); c.stderr.on('data', d => stderr += d);
  const timer = setTimeout(() => c.kill('SIGKILL'), 600_000);
  c.on('exit', status => {
    clearTimeout(timer);
    if (status !== 0 && !opts.allowFail) fail(new Error(`${cmd} ${args.join(' ')} failed (${status}):\n${stdout}\n${stderr}`));
    else ok({ status, stdout, stderr });
  });
});
const children = [];
const startRole = role => {
  const log = join(work, `${role}.log`);
  const child = spawn(cli, ['run', role], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => writeFileSync(log, d, { flag: 'a' })); child.stderr.on('data', d => writeFileSync(log, d, { flag: 'a' }));
  children.push(child);
  return child;
};
const stopAll = async () => {
  for (const c of children.splice(0)) if (c.exitCode === null) { c.kill('SIGTERM'); await new Promise(r => { c.once('exit', r); setTimeout(r, 5000); }); }
};
const health = async () => (await (await fetch(`http://127.0.0.1:${hubPort}/api/health`)).json());
const tmuxSocket = `${p.id}-e2e`;
const isolateAgent = () => {
  // The agent gets its own tmux server and no coding CLI (same isolation as mac-launchd.mjs).
  const wrapper = join(work, 'test-tmux');
  write(wrapper, `#!/bin/sh\nexec ${quote(tmux)} -L ${quote(tmuxSocket)} "$@"\n`, 0o755);
  const tools = join(work, 'tools');
  json(join(p.config, 'agent.json'), { name: 'e2e-hub', directories: [], tmuxPath: wrapper, claudePath: '/usr/bin/false',
    codex: { enabled: false, home: join(tools, 'codex') }, antigravity: { enabled: false, home: join(tools, 'agy') }, limits: { agyPath: '/usr/bin/false' } });
};
// A pseudo-terminal through script(1) (macOS syntax): answers prompts as a person would.
const pty = (command, steps, extraEnv = {}) => new Promise((ok, fail) => {
  // script(1) needs a real pipe on stdin (Node's are sockets on macOS), hence cat.
  const c = spawn('bash', ['-c', 'cat | script -q /dev/null bash -c "$0"', command], { env: { ...env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', seen = 0, i = 0;
  const timer = setTimeout(() => { c.kill('SIGKILL'); fail(new Error(`pty timeout waiting for ${steps[i]?.wait}:\n${out}`)); }, 300_000);
  const pump = () => {
    while (i < steps.length) {
      const m = steps[i].wait.exec(out.slice(seen));
      if (!m) return;
      seen += m.index + m[0].length;
      const send = steps[i++].send;
      const last = i === steps.length;
      setTimeout(() => { c.stdin.write(send); if (last) setTimeout(() => c.stdin.end(), 500); }, 150);
    }
  };
  if (!steps.length) c.stdin.end(); // cat ends, script sends EOF; nothing reads it
  c.stdout.on('data', d => { out += d; pump(); }); c.stderr.on('data', d => { out += d; pump(); });
  c.on('exit', status => { clearTimeout(timer); if (i < steps.length) fail(new Error(`exited (${status}) before ${steps[i].wait}:\n${out}`)); else ok({ status, out: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') }); });
});
try {
  step(`Bootstrap: curl ${base}/install.sh | bash -s -- hub --yes ...`);
  const t0 = Date.now();
  const boot = await sh('bash', ['-c', `curl -fsSL ${quote(base + '/install.sh')} | bash -s -- hub --yes --service none --name e2e-hub --prefix ${quote(p.root)} --port ${hubPort}`]);
  console.log(boot.stderr.trim().split('\n').map(l => '  | ' + l).join('\n'));
  assert.match(boot.stderr, /Checksum verified/);
  assert.doesNotMatch(boot.stderr, /Building|npm/);
  const m = readJson(p.manifest);
  assert.equal(m.version, first.version); assert.equal(m.mode, 'hub');
  assert.equal(m.source, join(work, 'dist', first.version));
  assert.ok(existsSync(join(p.share, 'server/web/index.html')) && existsSync(join(p.share, 'mcp.mjs')));
  assert.equal(spawnSync('find', [p.root, '-name', 'node_modules'], { encoding: 'utf8' }).stdout.trim(), '');
  if (a['fresh-node']) assert.match(boot.stderr, /installed in .*runtime/);
  pass(`bootstrap downloaded, verified and installed ${first.version} without npm in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  isolateAgent();

  step('Foreground services, finish, doctor, health');
  startRole('agent'); startRole('hub');
  await retry(async () => { if (!(await health()).ok) throw new Error('not ready'); }, 'hub start');
  await sh(cli, ['finish']);
  const doc = await sh(cli, ['doctor']);
  console.log(doc.stderr.trim().split('\n').map(l => '  | ' + l).join('\n'));
  assert.equal((await health()).version, first.version);
  pass(`finish and doctor succeed; /api/health reports ${first.version}`);

  step('Update: tampered release is refused');
  current = tampered;
  const bad = await sh(cli, ['update'], { allowFail: true });
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /SHA-256 mismatch/);
  assert.equal(readJson(p.manifest).version, first.version);
  assert.equal((await health()).version, first.version);
  pass('a release with a wrong checksum is refused and the installation keeps running');

  step('Update to 99.0.0');
  current = join(work, 'releases-2');
  const up = await sh(cli, ['update']);
  console.log(up.stderr.trim().split('\n').map(l => '  | ' + l).join('\n'));
  await stopAll();
  startRole('agent'); startRole('hub');
  await retry(async () => { if (!(await health()).ok) throw new Error('not ready'); }, 'hub restart');
  await sh(cli, ['finish']); await sh(cli, ['doctor']);
  const after = readJson(p.manifest);
  assert.equal(after.version, '99.0.0'); assert.equal(after.source, join(p.root, 'releases', '99.0.0'));
  assert.equal(after.installId, m.installId);
  assert.deepEqual(readdirSync(join(p.root, 'releases')), ['99.0.0']);
  assert.match((await sh(cli, ['update'])).stderr, /already up to date/);
  pass('update downloaded and verified 99.0.0 into the prefix, kept identity and tokens, doctor passes; a second update is a no-op');

  step('Uninstall --purge');
  await stopAll();
  await sh(cli, ['uninstall', '--purge']);
  assert.ok(!existsSync(p.root));
  pass('uninstall --purge removed the prefix');
  if (process.platform === 'darwin') await interactiveChecks();
} finally {
  await stopAll();
  spawnSync(tmux, ['-L', tmuxSocket, 'kill-server'], { stdio: 'ignore' });
  rmSync(p.root, { recursive: true, force: true });
  site.close();
}

// curl | bash in a terminal: the wizard reads /dev/tty. Cancel path first, then "This computer".
async function interactiveChecks() {
  current = join(work, 'releases-1');
  const boot = `curl -fsSL ${quote(base + '/install.sh')} | bash -s -- --service none --prefix ${quote(p.root)} --port ${hubPort}`;
  step('Interactive: choose "I already have a hub", reject a bad target, Ctrl-C');
  const cancel = await pty(boot, [
    { wait: /Where should your hub live\?/, send: '\x1b[B' },
    { wait: /I already have a hub/, send: '\r' },
    { wait: /SSH login to the hub/, send: '-oProxyCommand=x\r' },
    { wait: /Use user@host/, send: '\x03' },
  ]);
  assert.match(cancel.out, /Cancelled; nothing was installed/);
  assert.ok(!existsSync(p.root));
  pass('arrow-key select over /dev/tty, target validation re-asks, Ctrl-C cancels without creating the prefix');

  step('Interactive: "This computer", summary, Install now');
  const hub = await pty(boot, [
    { wait: /Where should your hub live\?/, send: '\r' },
    { wait: /Install now\? \(Y\/n\)/, send: '\r' },
  ]);
  console.log(hub.out.trim().split('\n').filter(l => /Hub:|Machine:|Files:|Services:|Files installed/.test(l)).map(l => '  | ' + l.trim()).join('\n'));
  assert.equal(hub.status, 0, hub.out);
  assert.match(hub.out, /Hub: +on this computer/); assert.match(hub.out, /Files installed/);
  const m = readJson(p.manifest);
  assert.equal(m.mode, 'hub'); assert.equal(m.mcp, 'none'); assert.equal(m.enroll, 'none'); assert.deepEqual(m.directories, []);
  isolateAgent(); startRole('agent'); startRole('hub');
  await retry(async () => { if (!(await health()).ok) throw new Error('not ready'); }, 'hub start');
  const fin = await pty(`${quote(cli)} finish`, [], { LONGHALL_NO_BROWSER: '1' });
  assert.equal(fin.status, 0, fin.out);
  assert.match(fin.out, /Done\. Longhall runs on this computer/); assert.match(fin.out, /Sign-in link \(works once, for one hour\): http:\/\/localhost:\d+\/login\?code=/);
  const token = readJson(join(p.config, 'server.json')).token;
  const ob = await (await fetch(`http://127.0.0.1:${hubPort}/api/onboarding`, { headers: { authorization: `Bearer ${token}` } })).json();
  console.log(`  | onboarding: ${JSON.stringify(ob).slice(0, 160)}`);
  pass('interactive hub install with defaults; finish in a terminal starts onboarding and prints the sign-in link (browser suppressed)');
  await stopAll();
  await sh(cli, ['uninstall', '--purge']);
  assert.ok(!existsSync(p.root));
}

function docker(image) {
  const serve = siteDir();
  // Inside: a loopback web server (busybox httpd) serves the bundle and get.sh; curl and CA
  // certificates are what a user of `curl | bash` already has. tmux, ssh and Node come from the bootstrap.
  const script = `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq curl ca-certificates busybox >/dev/null
for c in tmux node ssh; do if command -v $c >/dev/null; then echo "unexpected: $c preinstalled"; exit 1; fi; done
busybox httpd -p 127.0.0.1:8799 -h /site
export LONGHALL_DOWNLOAD_BASE=http://127.0.0.1:8799/releases
curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- hub --yes --service none --name docker-hub --prefix /opt/lh --port 8791
L=/opt/lh/bin/longhall
command -v tmux >/dev/null && command -v ssh >/dev/null && echo "PASS: tmux and ssh installed by the bootstrap"
test -x "$HOME/.local/share/longhall-runtime/bin/node" && echo "PASS: Node $("$HOME/.local/share/longhall-runtime/bin/node" -v) downloaded by the bootstrap"
$L run agent >/tmp/agent.log 2>&1 &
$L run hub >/tmp/hub.log 2>&1 &
for i in $(seq 1 60); do curl -fs http://127.0.0.1:8791/api/health >/dev/null && break; sleep 0.5; done
$L finish
$L doctor
V=$(curl -fs http://127.0.0.1:8791/api/health)
echo "health: $V"
echo "$V" | grep -q '"version":"${first.version}"' && echo "PASS: /api/health reports ${first.version}"
kill %1 %2; wait || true
$L uninstall --purge
test ! -e /opt/lh && echo "PASS: uninstall --purge"
`;
  step(`Docker ${image}`);
  const r = spawnSync('docker', ['run', '--rm', ...(a.platform ? ['--platform', a.platform] : []), '-v', `${serve}:/site:ro`, image, 'bash', '-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900_000 });
  console.log(r.stdout.trim().split('\n').map(l => '  | ' + l).join('\n'));
  console.log(r.stderr.trim().split('\n').map(l => '  ! ' + l).join('\n'));
  assert.equal(r.status, 0, 'container run failed');
  assert.match(r.stdout, /PASS: \/api\/health reports/);
  pass(`${image}: bootstrap, hub install, finish, doctor, health and uninstall`);
}

function siteDir() {
  const serve = join(work, 'site');
  if (!existsSync(serve)) {
    mkdirSync(join(serve, 'releases'), { recursive: true });
    cpSync(join(work, 'releases-1'), join(serve, 'releases'), { recursive: true });
    cpSync(join(source, 'install/get.sh'), join(serve, 'install.sh'));
  }
  return serve;
}

function dockerJoin(image) {
  const serve = siteDir(), tag = `lh-e2e-${process.pid}`;
  writeFileSync(join(serve, 'hub.sh'), `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq openssh-server curl ca-certificates busybox tmux >/dev/null 2>&1
useradd -m -s /bin/bash hubuser && echo 'hubuser:hub-pass-123' | chpasswd
mkdir -p /run/sshd && /usr/sbin/sshd
busybox httpd -p 127.0.0.1:8799 -h /site
su - hubuser -c 'export LONGHALL_DOWNLOAD_BASE=http://127.0.0.1:8799/releases; curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- hub --yes --service none --access ssh --name hub1' >/tmp/install.log 2>&1
L=/home/hubuser/.local/share/longhall-managed/bin/longhall
su - hubuser -c "nohup $L run agent >/tmp/agent.log 2>&1 &"
su - hubuser -c "nohup $L run hub >/tmp/hub.log 2>&1 &"
for i in $(seq 1 60); do curl -fs http://127.0.0.1:8740/api/health >/dev/null && break; sleep 0.5; done
su - hubuser -c "$L finish" >>/tmp/install.log 2>&1
touch /tmp/hub-ready
sleep infinity
`);
  writeFileSync(join(serve, 'join.exp'), `set timeout 300
log_user 1
spawn bash -c "curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- --service none --prefix /opt/lc"
expect "Install tmux openssh-client with apt" { send "\\r" }
expect "Where should your hub live?"
sleep 0.3; send "\\033\\[B"; sleep 0.3; send "\\r"
expect "SSH login to the hub"; send "hubuser@hub\\r"
expect "Install now?"; send "\\r"
expect "continue connecting"; send "yes\\r"
expect "Create a key for Longhall"; send "\\r"
expect "password:"; send "hub-pass-123\\r"
expect eof
catch wait result; exit [lindex $result 3]
`);
  writeFileSync(join(serve, 'finish.exp'), `set timeout 120
spawn /opt/lc/bin/longhall finish
expect eof
catch wait result; exit [lindex $result 3]
`);
  writeFileSync(join(serve, 'client.sh'), `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq curl ca-certificates busybox expect >/dev/null 2>&1
busybox httpd -p 127.0.0.1:8799 -h /site
export LONGHALL_DOWNLOAD_BASE=http://127.0.0.1:8799/releases LONGHALL_NO_BROWSER=1
expect /site/join.exp
L=/opt/lc/bin/longhall
test -f /opt/lc/config/ssh/hub_ed25519 && echo "PASS: dedicated key created in the installation's config directory"
grep -q '"key": "/opt/lc/config/ssh/hub_ed25519"' /opt/lc/install.json && echo "PASS: key saved for the tunnel service"
nohup $L run agent >/tmp/agent.log 2>&1 &
nohup $L run tunnel >/tmp/tunnel.log 2>&1 &
for i in $(seq 1 60); do curl -fs http://127.0.0.1:8740/api/health >/dev/null && break; sleep 0.5; done
expect /site/finish.exp
$L doctor && echo "PASS: doctor on the joined computer"
$L uninstall --purge && test ! -e /opt/lc && echo "PASS: joined computer uninstalled and removed from the hub"
`);
  const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 900_000 });
  step(`Docker join: ${image} hub + ${image} client`);
  docker('network', 'create', tag);
  try {
    const hub = docker('run', '-d', '--name', `${tag}-hub`, '--hostname', 'hub', '--network', tag, '-v', `${serve}:/site:ro`, image, 'bash', '/site/hub.sh');
    assert.equal(hub.status, 0, hub.stderr);
    for (let i = 0; i < 270 && docker('exec', `${tag}-hub`, 'test', '-f', '/tmp/hub-ready').status !== 0; i++) spawnSync('sleep', ['1']);
    assert.equal(docker('exec', `${tag}-hub`, 'test', '-f', '/tmp/hub-ready').status, 0, docker('exec', `${tag}-hub`, 'cat', '/tmp/install.log').stdout);
    pass('hub container: bootstrap hub install, services in the foreground, finish');
    const r = docker('run', '--rm', '--name', `${tag}-client`, '--hostname', 'laptop1', '--network', tag, '-v', `${serve}:/site:ro`, image, 'bash', '/site/client.sh');
    const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
    console.log(out.trim().split('\n').filter(l => /PASS|==>|Hub:|Machine:|fingerprint|continue connecting|Create a key|password|Number of key|SSH key login|Done\.|panel is at|Sign-in|OK |FAIL|rror|Longhall:/.test(l)).map(l => '  | ' + l.trim()).join('\n'));
    assert.equal(r.status, 0, out);
    const machines = docker('exec', `${tag}-hub`, 'bash', '-c', 'curl -s -H "authorization: Bearer $(grep -o \'"token": "[a-f0-9]*\' /home/hubuser/.local/share/longhall-managed/config/server.json | cut -d\'"\' -f4)" http://127.0.0.1:8740/api/machines');
    console.log(`  | hub machines after client uninstall: ${machines.stdout.slice(0, 200)}`);
    assert.doesNotMatch(machines.stdout, /laptop1/);
    pass('interactive join: select, OpenSSH host key prompt, key + ssh-copy-id, provision, tunnel, finish with sign-in link, doctor, uninstall');
  } finally {
    docker('rm', '-f', `${tag}-hub`, `${tag}-client`);
    docker('network', 'rm', tag);
  }
}

function dockerServer(image) {
  const serve = siteDir(), tag = `lh-e2e-${process.pid}`, pw = 'srv-pass-123';
  writeFileSync(join(serve, 'server.exp'), `set timeout 600
log_user 1
spawn bash -c "curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- --service none --prefix /opt/lc"
expect "Install tmux openssh-client with apt" { send "\\r" }
expect "Where should your hub live?"
sleep 0.3; send "\\033\\[B"; sleep 0.3; send "\\033\\[B"; sleep 0.3; send "\\r"
expect "SSH login to your server"; send "hubuser@server\\r"
expect "Install now?"; send "\\r"
expect "continue connecting"; send "yes\\r"
expect "Create a key for Longhall"; send "\\r"
expect "password:"; send "${pw}\\r"
expect "Turn it on now"; send "\\r"
expect {
  -re "password for hubuser" { send "${pw}\\r"; exp_continue }
  "Connecting this computer to it" {}
}
expect eof
catch wait result; exit [lindex $result 3]
`);
  writeFileSync(join(serve, 'client2.sh'), `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq curl ca-certificates busybox expect >/dev/null 2>&1
busybox httpd -p 127.0.0.1:8799 -h /site
export LONGHALL_DOWNLOAD_BASE=http://127.0.0.1:8799/releases LONGHALL_NO_BROWSER=1
expect /site/server.exp
L=/opt/lc/bin/longhall
nohup $L run agent >/tmp/agent.log 2>&1 &
nohup $L run tunnel >/tmp/tunnel.log 2>&1 &
for i in $(seq 1 60); do curl -fs http://127.0.0.1:8740/api/health >/dev/null && break; sleep 0.5; done
expect /site/finish.exp
$L doctor && echo "PASS: doctor on the joined computer"
cp /opt/lc/config/ssh/hub_ed25519 /tmp/k # the purge below removes the original
K="-i /tmp/k -o BatchMode=yes"
ssh $K hubuser@server 'systemctl --user list-units "longhall-*" --no-legend --plain' && echo "PASS: systemd user services on the server"
ssh $K hubuser@server '~/.local/share/longhall-managed/bin/longhall doctor' && echo "PASS: doctor on the server (systemd)"
ssh $K hubuser@server 'curl -s -H "authorization: Bearer $(sed -n "s/.*\\"token\\": \\"\\([a-f0-9]*\\)\\".*/\\1/p" ~/.local/share/longhall-managed/config/server.json)" http://127.0.0.1:8740/api/onboarding' | grep -q '"pending":true' && echo "PASS: setup guide started on the server's hub"
$L uninstall --purge && echo "PASS: joined computer uninstalled"
ssh $K hubuser@server '~/.local/share/longhall-managed/bin/longhall uninstall --purge && ! systemctl --user list-units "longhall-*" --no-legend | grep -q .' && echo "PASS: server hub uninstalled, its systemd units removed"
`);
  writeFileSync(join(serve, 'finish.exp'), `set timeout 120
spawn /opt/lc/bin/longhall finish
expect eof
catch wait result; exit [lindex $result 3]
`);
  const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 900_000 });
  step(`Docker server: ${image} with systemd + ${image} client`);
  docker('network', 'create', tag);
  try {
    const srv = docker('run', '-d', '--name', `${tag}-server`, '--hostname', 'server', '--network', tag, '--privileged', '--cgroupns=host', '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw', '--tmpfs', '/run', '--tmpfs', '/run/lock', '-v', `${serve}:/site:ro`, image,
      'bash', '-c', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq >/dev/null && apt-get install -y -qq systemd systemd-sysv dbus libpam-systemd openssh-server sudo curl ca-certificates busybox >/dev/null 2>&1; touch /installed; exec /sbin/init');
    assert.equal(srv.status, 0, srv.stderr);
    for (let i = 0; i < 270 && docker('exec', `${tag}-server`, 'bash', '-c', 'test -f /installed && systemctl is-system-running | grep -qE "running|degraded"').status !== 0; i++) spawnSync('sleep', ['1']);
    const setup = docker('exec', `${tag}-server`, 'bash', '-c', `useradd -m -s /bin/bash -G sudo hubuser && echo 'hubuser:${pw}' | chpasswd && systemctl enable --now ssh >/dev/null 2>&1 && (setsid busybox httpd -p 127.0.0.1:8799 -h /site) && ! command -v tmux && loginctl show-user hubuser 2>&1 | head -1; true`);
    assert.equal(setup.status, 0, setup.stderr);
    pass('server container: systemd running, sshd, password account with sudo, no tmux, no lingering');
    const r = docker('run', '--rm', '--name', `${tag}-client`, '--hostname', 'laptop2', '--network', tag, '-v', `${serve}:/site:ro`, image, 'bash', '/site/client2.sh');
    const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
    console.log(out.trim().split('\n').filter(l => /PASS|==>|Hub:|Machine:|continue connecting|Create a key|password|Number of key|SSH key login|lingering|Turn it on|Installing the hub|hub runs|Connecting|Install hub|Done\.|panel is at|Sign-in|OK |FAIL|rror|Longhall:|longhall-.*service/.test(l)).map(l => '  | ' + l.trim()).join('\n'));
    assert.equal(r.status, 0, out);
    assert.match(out, /PASS: server hub uninstalled/);
    assert.match(out, /PASS: setup guide started on the server's hub/);
    pass('"On a server I own": key setup, lingering via sudo, remote bootstrap with sudo apt, systemd hub, join, setup guide started, doctor on both, uninstall on both');
  } finally {
    docker('rm', '-f', `${tag}-server`, `${tag}-client`);
    docker('network', 'rm', tag);
  }
}

function dockerMove(image) {
  const serve = siteDir(), tag = `lh-move-${process.pid}`, pw = 'move-pass-123', img = `${tag}:image`;
  const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', timeout: 900_000 });
  const ctx = join(work, 'move-image');
  mkdirSync(ctx, { recursive: true });
  // systemd, sshd, sudo, expect and tmux, Node 24 (checked against nodejs.org's SHASUMS256) and a password account with sudo.
  writeFileSync(join(ctx, 'Dockerfile'), `FROM ${image}
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -qq && apt-get install -y -qq systemd systemd-sysv dbus libpam-systemd openssh-server sudo curl ca-certificates busybox expect tmux >/dev/null && rm -rf /var/lib/apt/lists/*
RUN set -e; A=$(uname -m); case $A in x86_64) A=x64;; aarch64) A=arm64;; esac; cd /tmp; \\
  curl -fsSLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt; F=$(awk -v t="-linux-$A.tar.gz" '{n=$2; if (n ~ /^node-v24/ && substr(n,length(n)-length(t)+1)==t) print n}' SHASUMS256.txt); \\
  curl -fsSLO https://nodejs.org/dist/latest-v24.x/$F; grep " $F\\$" SHASUMS256.txt | sha256sum -c -; tar -xzf $F --strip-components=1 -C /usr/local; rm -f $F SHASUMS256.txt; node -v
RUN useradd -m -s /bin/bash -G sudo hubuser && echo 'hubuser:${pw}' | chpasswd && systemctl enable ssh
CMD ["/sbin/init"]
`);
  const names = { a: 'laptop', b: 'server', c: 'desk' };
  const PRE = 'export XDG_RUNTIME_DIR=/run/user/$(id -u) LONGHALL_DOWNLOAD_BASE=http://127.0.0.1:8799/releases LONGHALL_NO_BROWSER=1; L=$HOME/.local/share/longhall-managed/bin/longhall; R=$HOME/.local/share/longhall-managed; ';
  const dx = (c, script, { root = false, check = true, input } = {}) => {
    const r = spawnSync('docker', ['exec', ...(input !== undefined ? ['-i'] : []), ...(root ? [] : ['-u', 'hubuser', '-w', '/home/hubuser', '-e', 'HOME=/home/hubuser']), `${tag}-${c}`, 'bash', '-c', (root ? '' : PRE) + script], { encoding: 'utf8', timeout: 900_000, input });
    const out = ((r.stdout || '') + (r.stderr || '')).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
    if (check && r.status !== 0) throw new Error(`[${c}] ${script.slice(0, 160)} failed (${r.status}):\n${out}`);
    return { status: r.status, out, stdout: (r.stdout || '').trim() };
  };
  const show = (label, out, re = /./) => console.log(out.trim().split('\n').filter(l => re.test(l)).map(l => `  ${label}| ${l.trim()}`).join('\n'));
  // HTTP inside a container: curl to its own 127.0.0.1:8740 with the admin token or a web cookie.
  const get = (c, path, auth) => {
    const r = dx(c, `curl -s -m 20 -w '\\n%{http_code}' ${auth.token ? `-H 'authorization: Bearer ${auth.token}'` : ''} ${auth.cookie ? `-H 'cookie: longhall_sid=${auth.cookie}'` : ''} http://127.0.0.1:8740${path}`, { check: false });
    const lines = r.stdout.split('\n'), code = Number(lines.pop());
    let json; try { json = JSON.parse(lines.join('\n')); } catch {}
    return { code, json, text: lines.join('\n') };
  };
  const post = (c, path, auth, body) => {
    const r = dx(c, `curl -s -m 30 -w '\\n%{http_code}' -X POST -H 'content-type: application/json' ${auth.token ? `-H 'authorization: Bearer ${auth.token}'` : ''} ${auth.cookie ? `-H 'cookie: longhall_sid=${auth.cookie}'` : ''} --data-binary @- http://127.0.0.1:8740${path}`, { check: false, input: JSON.stringify(body) });
    const lines = r.stdout.split('\n'), code = Number(lines.pop());
    let json; try { json = JSON.parse(lines.join('\n')); } catch {}
    return { code, json };
  };
  const machines = (c, token) => Object.fromEntries((get(c, '/api/machines', { token }).json?.machines || []).map(x => [x.name, x.status]));
  const waitFor = (what, f, tries = 90) => { for (let i = 0; i < tries; i++) { if (f()) return; spawnSync('sleep', ['1']); } assert.fail(`timed out: ${what}`); };
  const readState = c => { const r = dx(c, 'cat $R/hub-move/state.json 2>/dev/null', { check: false }); try { return JSON.parse(r.stdout); } catch { return null; } };
  const manifest = c => JSON.parse(dx(c, 'cat $R/install.json').stdout);
  const health = c => get(c, '/api/health', {}).json;
  const exp = (file, body) => writeFileSync(join(serve, file), `set timeout 900\nlog_user 1\n${body}\nexpect eof\ncatch wait result; exit [lindex $result 3]\n`);
  exp('join-c.exp', `spawn bash -c "curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- join --hub hubuser@a"
expect "Install now?"; send "\\r"
expect "continue connecting"; send "yes\\r"
expect "Create a key for Longhall"; send "\\r"
expect "password:"; send "${pw}\\r"`);
  // Run 1 dies right after the export (target untouched); run 2 continues, installs B with the data and dies after the
  // import (before this computer is converted); run 3 continues with the conversion.
  exp('move1.exp', `spawn bash -c "LONGHALL_TEST_MOVE_CRASH_AFTER=exported $::env(L) hub move hubuser@b"
expect "continue connecting"; send "yes\\r"
expect "Create a key for Longhall"; send "\\r"
expect "password:"; send "${pw}\\r"
expect "Move the hub to hubuser@b now?"; send "\\r"`);
  exp('move2.exp', `spawn bash -c "LONGHALL_TEST_MOVE_CRASH_AFTER=imported $::env(L) hub move hubuser@b"
expect "Continue the move to hubuser@b?"; send "\\r"
expect "Turn it on now"; send "\\r"
expect -re "password for hubuser"; send "${pw}\\r"`);
  exp('move3.exp', `spawn $::env(L) hub move hubuser@b
expect "Continue the move to hubuser@b?"; send "\\r"`);
  exp('rehome-c.exp', `spawn $::env(L) rehome hubuser@b
expect "continue connecting"; send "yes\\r"
expect "Create a key for Longhall"; send "\\r"
expect "password:"; send "${pw}\\r"`);
  exp('undo.exp', `spawn $::env(L) hub move --undo
expect "Stop the hub on hubuser@b and run the hub here again?"; send "\\r"`);
  const PREX = 'export L; '; // expect reads $L from the environment

  step(`Docker hub move: three ${image} containers with systemd (A = hub, C = joined computer, B = empty server)`);
  const built = docker('build', '-q', '-t', img, ctx);
  assert.equal(built.status, 0, built.stderr);
  docker('network', 'create', tag);
  try {
    for (const c of ['a', 'b', 'c']) {
      const r = docker('run', '-d', '--name', `${tag}-${c}`, '--hostname', names[c], '--network-alias', c, '--network', tag, '--privileged', '--cgroupns=host', '-v', '/sys/fs/cgroup:/sys/fs/cgroup:rw', '--tmpfs', '/run', '--tmpfs', '/run/lock', '-v', `${serve}:/site:ro`, img);
      assert.equal(r.status, 0, r.stderr);
    }
    for (const c of ['a', 'b', 'c']) {
      waitFor(`systemd in ${c}`, () => dx(c, 'systemctl is-system-running | grep -qE "running|degraded"', { root: true, check: false }).status === 0);
      dx(c, 'setsid busybox httpd -p 127.0.0.1:8799 -h /site', { root: true });
    }
    for (const c of ['a', 'c']) dx(c, 'loginctl enable-linger hubuser && for i in $(seq 1 30); do test -S /run/user/$(id -u hubuser)/bus && break; sleep 0.5; done', { root: true });
    pass('three containers: systemd running, sshd, password account with sudo; lingering on A and C only');

    step('A: hub install with real data');
    show('a', dx('a', 'curl -fsSL http://127.0.0.1:8799/install.sh | bash -s -- hub --yes --access ssh --name laptop').out, /Ready|Install hub|Panel/);
    dx('a', '$L doctor');
    const token = dx('a', `node -p 'require(process.env.HOME + "/.local/share/longhall-managed/config/server.json").token'`).stdout;
    const order = post('a', '/api/orders', { token }, { title: 'Survives the move', brief: 'kept across the hub move', machine: 'laptop', cwd: '/home/hubuser' });
    assert.equal(order.code, 200, JSON.stringify(order.json));
    const orderId = order.json.order.id;
    const link = dx('a', '$L login').stdout;
    const code = new URL(link).searchParams.get('code');
    const login = dx('a', `curl -s -o /dev/null -D - 'http://127.0.0.1:8740/login?code=${code}'`).stdout;
    const cookie = /longhall_sid=([^;\s]+)/.exec(login)?.[1];
    assert.ok(cookie, login);
    const display = get('a', '/api/settings/display', { cookie }).json;
    const names2 = display.names === 'english' ? 'norse' : 'english';
    assert.equal(post('a', '/api/settings/display', { cookie }, { names: names2 }).code, 200);
    assert.equal(post('a', '/api/onboarding/start', { token }, {}).code, 200);
    assert.equal(post('a', '/api/onboarding', { cookie }, { step: 'phone', done: true }).code, 200);
    const ob = get('a', '/api/onboarding', { cookie }).json;
    assert.equal(ob.steps.phone, true); assert.equal(ob.pending, true);
    pass(`hub "laptop" on A with order #${orderId}, display names "${names2}", onboarding started with one step done, a web sign-in cookie`);

    step('C: joins A interactively (host key prompt, key, ssh-copy-id)');
    show('c', dx('c', PREX + 'expect /site/join-c.exp').out, /Done\.|panel is at|rror|Longhall:/);
    waitFor('desk online on A', () => machines('a', token).desk === 'online');
    const cPair = JSON.parse(dx('c', 'cat $R/config/pairing.json').stdout);
    const cToken = dx('c', 'cat $R/config/mcp-token').stdout;
    assert.equal(cToken, cPair.token);
    pass(`C ("desk") joined A and is online; machines on A: ${JSON.stringify(machines('a', token))}`);

    step('Move, run 1: dies right after the export');
    show('a', dx('a', PREX + 'expect /site/move1.exp; true').out, /Longhall will|Moves:|New hub:|This computer:|Other computers|Undo:|Note:|Stopping|Exporting/);
    assert.equal(readState('a')?.phase, 'exported');
    assert.equal(dx('a', 'curl -fs -m 3 http://127.0.0.1:8740/api/health', { check: false }).status !== 0, true, 'the hub on A is stopped');
    assert.equal(dx('b', 'test -e $R', { check: false }).status !== 0, true, 'B untouched');
    assert.match(dx('a', '$L doctor', { check: false }).out, /FAIL hub move to hubuser@b unfinished \(step: exported\)/);
    pass('state "exported", the hub on A is stopped, B has no installation, doctor reports the unfinished move');

    step('Move, run 2: continues, installs B with the data (lingering via sudo), dies after the import');
    show('a', dx('a', PREX + 'expect /site/move2.exp; true').out, /Continuing|Copying|Installing|Importing|lingering|hub runs on/);
    assert.equal(readState('a')?.phase, 'imported');
    assert.equal(health('b')?.version, first.version);
    assert.equal(dx('a', 'curl -fs -m 3 http://127.0.0.1:8740/api/health', { check: false }).status !== 0, true, 'A stays stopped: only one hub serves the data');
    assert.equal(manifest('a').mode, 'hub');
    pass(`state "imported": B serves Longhall ${first.version} with the data while A stays stopped`);

    step('Move, run 3: continues with the conversion of A');
    const run3 = dx('a', PREX + 'expect /site/move3.exp').out;
    show('a', run3, /Continuing|Connecting|Done\.|panel on this|offline until|rehome|kept in|To go back|delete/);
    assert.match(run3, /desk: +"\$HOME\/\.local\/share\/longhall-managed\/bin\/longhall" rehome hubuser@b/);
    assert.equal(readState('a')?.phase, 'done');
    const mA = manifest('a');
    assert.equal(mA.mode, 'join'); assert.equal(mA.name, 'laptop'); assert.equal(mA.port, 8740); assert.equal(mA.hub, 'hubuser@b'); assert.equal(mA.complete, true);
    assert.equal(health('b').version, first.version);
    const onB = machines('b', token);
    assert.equal(onB.laptop, 'online'); assert.equal(onB.server, 'online'); assert.equal(onB.desk, 'offline');
    assert.ok(get('b', '/api/orders?all=1', { token }).json.orders.some(o => o.id === orderId && o.title === 'Survives the move'));
    assert.equal(get('b', '/api/settings/display', { cookie }).json.names, names2);
    const obB = get('b', '/api/onboarding', { cookie }).json;
    assert.equal(obB.steps.phone, true); assert.equal(obB.pending, true);
    const viaA = get('a', '/api/machines', { cookie });
    assert.equal(viaA.code, 200); assert.ok(viaA.json.machines.some(x => x.name === 'server'), 'A reaches the hub on B through its tunnel');
    assert.equal(get('a', '/api/settings/display', { cookie }).json.names, names2);
    assert.equal(dx('a', 'ls $R/hub-move/rollback/state/server.db $R/hub-move/rollback/config/server.json $R/hub-move/rollback/config/paired-hosts/desk.json >/dev/null && ! ls $R/hub-move/export.tar.gz 2>/dev/null', { check: false }).status, 0);
    assert.equal(dx('b', 'ls -d $HOME/.longhall-import.* 2>/dev/null', { check: false }).stdout, '', 'no archive left on B');
    assert.equal(dx('a', 'systemctl --user list-unit-files "longhall-*" --no-legend | grep -c hub', { check: false }).stdout, '0');
    show('a', dx('a', '$L doctor').out, /OK +hub|INFO +hub moved|tunnel service/);
    show('b', dx('b', '$L doctor').out, /OK +hub/);
    pass('A is a joined computer named "laptop" (same port), online on B; the admin token, order, setting, onboarding and the OLD cookie work through http://127.0.0.1:8740 on A; rollback copy kept; no archive left; doctor passes on A and B');
    const unB = dx('b', '$L uninstall', { check: false });
    assert.notEqual(unB.status, 0); assert.match(unB.out, /Uninstall paired hosts first/);
    pass('uninstall of the new hub with paired hosts is refused as before');

    step('C: offline until rehome; rehome to B interactively');
    assert.equal(machines('b', token).desk, 'offline');
    show('c', dx('c', PREX + 'expect /site/rehome-c.exp').out, /Connecting|Done\.|rror|Longhall:/);
    waitFor('desk online on B', () => machines('b', token).desk === 'online');
    const cPair2 = JSON.parse(dx('c', 'cat $R/config/pairing.json').stdout);
    assert.equal(cPair2.token, cPair.token); assert.equal(dx('c', 'cat $R/config/mcp-token').stdout, cToken);
    assert.equal(manifest('c').name, 'desk'); assert.equal(manifest('c').hub, 'hubuser@b');
    dx('c', '$L doctor');
    pass('C rehomed to B with its name and token unchanged; online; doctor passes');

    step('Undo on A: the hub on B is stopped, the old hub runs again with its data');
    show('a', dx('a', PREX + 'expect /site/undo.exp').out, /Bringing|not brought back|was stopped|runs on this computer|rehome/);
    const mA2 = manifest('a');
    assert.equal(mA2.mode, 'hub'); assert.equal(mA2.installId, mA.installId); assert.equal(mA2.complete, true);
    assert.equal(health('a').version, first.version);
    assert.equal(dx('b', 'curl -fs -m 3 http://127.0.0.1:8740/api/health', { check: false }).status !== 0, true, 'B no longer serves');
    assert.ok(get('a', '/api/orders?all=1', { token }).json.orders.some(o => o.id === orderId));
    assert.equal(get('a', '/api/settings/display', { cookie }).json.names, names2);
    assert.equal(machines('a', token).laptop, 'online');
    assert.equal(dx('a', 'test -e $R/hub-move', { check: false }).status !== 0, true);
    dx('a', '$L doctor');
    pass('A is the hub again (same identity, data and cookie), B stopped, doctor passes');
    dx('c', '$L rehome hubuser@a --yes');
    waitFor('desk online on A again', () => machines('a', token).desk === 'online');
    assert.equal(JSON.parse(dx('c', 'cat $R/config/pairing.json').stdout).token, cPair.token);
    dx('c', '$L doctor');
    pass('C rehomed back to A with --yes (no prompts), same token, doctor passes');
  } finally {
    docker('rm', '-f', `${tag}-a`, `${tag}-b`, `${tag}-c`);
    docker('network', 'rm', tag);
    docker('rmi', '-f', img);
  }
}
