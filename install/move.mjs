// Moving a hub to another computer (`longhall hub move user@server`), bringing it back
// (`longhall hub move --undo`) and pointing a joined computer at a moved hub (`longhall rehome`).
// Managed installations only. The pure parts (path rewriting, preflight classification, the
// state machine, the version gate) are exported for tests; the orchestration gets the wizard's
// helpers through a context object.
//
// ORDER AND SAFETY. The hub's data must never be served by two hubs at once, so the steps run
// in this order and every step is recorded in <prefix>/hub-move/state.json before it starts:
//
//   preflight     nothing changed; refusals happen here (one confirmation at the end)
//   stopped       this hub's service is stopped (its agent keeps running)
//   exported      a private archive of the hub's data exists in <prefix>/hub-move
//   ----- boundary 1: up to here a failure restarts this hub and removes the archive -----
//   importing     the target's installer was started with --import; from now on the target
//                 may serve the data, so this hub is NEVER restarted automatically again.
//                 Rerun continues; --undo first stops the target's hub (uninstall
//                 --discard-import over SSH) and only then restarts this one.
//   imported      the target's hub runs with the imported data and was verified
//   converting    this computer turns into a joined computer with the same name: hub data
//                 moved into <prefix>/hub-move/rollback, hub service removed, tunnel started
//   done          finished; the rollback copy stays until the user deletes <prefix>/hub-move
//
// The archive (database, server.json, pairings) is removed on both sides after every attempt,
// also on failure; a rerun exports again (this hub is stopped, so the data has not changed).
//
// THE RELEASE THE TARGET GETS. A hub installed from a prebuilt release (the normal case) sends
// that release itself: a private longhall-<version>.tar.gz built from the release directory and
// this installation's get.sh go next to the archive, and the target runs get.sh with
// LONGHALL_BUNDLE, so the target gets exactly this hub's version and longhall.ai is not needed.
// Otherwise (a hub built from a source checkout) the target installs the published release,
// which must not be older than this hub (versionGate).
//
// `hub move user@server --check --json` runs the checks without changing anything (except
// creating config/ssh/hub_ed25519 when key login is missing) and prints one JSON object; the
// panel uses it before it starts the move non-interactively. The human log of a move is also
// appended to <prefix>/state/hub-move.log (kept after success and failure).
import { existsSync, readFileSync, mkdirSync, readdirSync, rmSync, renameSync, cpSync, statSync, symlinkSync, chmodSync, appendFileSync } from 'node:fs';
import { join, dirname, relative, isAbsolute, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readJson, json, write, quote, run, hash, nameCheck, retry, api } from './core.mjs';
import { start, stop } from './services.mjs';
import { remote, sshArgs } from './pairing.mjs';
import { compareVersions, downloadBase, fetchLatest, isPrebuilt, sourceVersion } from './release.mjs';
import { confirm, sanitizeName } from './prompt.mjs';

export const MOVE_FORMAT = 1;
export const PHASES = ['stopped', 'exported', 'importing', 'imported', 'converting', 'done'];
export const DEFAULT_COMMAND = '"$HOME/.local/share/longhall-managed/bin/longhall"';
export const OVERRIDE_FLAG = '--accept-manual-work';
const sha = s => createHash('sha256').update(String(s)).digest('hex');
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]{43}$/;

// ---------- pure helpers ----------

/** `path` moved from prefix `from` to prefix `to`, or null when it is not inside `from`. */
export function rebase(path, from, to) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  if (path === from) return to;
  return path.startsWith(from + '/') ? to + path.slice(from.length) : null;
}
/** The socket a paired host's reverse tunnel uses on the hub (same rule as pairing.mjs). */
export const pairedSocket = (root, installId) => join(root, 'state', 'paired', hash(installId) + '.sock');
export function isLocalUrl(url) {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}
export const phaseAtLeast = (st, phase) => !!st && PHASES.indexOf(st.phase) >= PHASES.indexOf(phase);
/** The target already may serve the data (or does): the source hub must not restart on its own. */
export const targetTouched = st => phaseAtLeast(st, 'importing');

/** server.json keys holding files that belong to the hub (copied when they are inside the prefix). */
const FILE_KEYS = ['weightsOverride', 'routinesFile', 'mobileApkPath'];

/**
 * What a move of this hub would do and what it cannot do on its own.
 * config: server.json; rows: DB machines rows; armories: DB armories rows; root: prefix; sourceName: this hub's machine.
 */
export function classify({ config, rows = [], armories = [], root, sourceName, pairedNames = [] }) {
  const blockers = [], warnings = [];
  const hubArmories = [...(config.armories || []).map(a => ({ ...a, from: 'server.json' })), ...armories.map(a => ({ ...a, from: 'panel' }))].filter(a => !a.node);
  for (const a of hubArmories) blockers.push({ kind: 'armory', name: a.name, path: a.path,
    text: `Armory "${a.name}" keeps its repository on this hub's own disk (${a.path}). Move it to one of your computers first (Armory page in the panel), or copy that folder to the same path on the new server yourself.` });
  const ssh = new Map();
  for (const x of config.machines || []) if (x.type === 'ssh') ssh.set(x.name, x);
  for (const r of rows) if (r.source === 'panel' && r.type === 'ssh' && r.enabled !== 0) ssh.set(r.name, parse(r.config));
  for (const [name, def] of ssh) {
    const where = def?.bootstrap ? `${def.bootstrap.user ? def.bootstrap.user + '@' : ''}${def.bootstrap.host}` : (def?.ssh || []).filter(s => !s.startsWith('-')).pop() || 'ssh';
    blockers.push({ kind: 'ssh', name, text: `"${name}" was added over SSH from this hub (${where}). The new hub connects to it itself, so it needs its own SSH access there; add it again on the new hub after the move.` });
  }
  if (config.publicUrl && !isLocalUrl(config.publicUrl)) warnings.push(`The panel address is ${config.publicUrl}. Point its DNS name or reverse proxy at the new server after the move; phones paired to that address keep working once it points there, phones paired to another address must be paired again.`);
  const local = (config.machines || []).filter(x => x.type === 'local' && x.name !== sourceName);
  for (const r of rows) if (r.source === 'panel' && r.type === 'local' && !pairedNames.includes(r.name)) local.push({ name: r.name, ...parse(r.config) });
  for (const x of local) if (x.socket && !rebase(x.socket, root, root)) warnings.push(`"${x.name}" is attached through the socket ${x.socket}, outside this installation; attach it again on the new hub.`);
  for (const k of FILE_KEYS) if (config[k] && isAbsolute(config[k]) && !rebase(config[k], root, root)) warnings.push(`server.json "${k}" points to ${config[k]}, outside this installation; copy that file to the new server yourself.`);
  return { blockers, warnings };
}
function parse(s) { try { return typeof s === 'string' ? JSON.parse(s) : s || {}; } catch { return {}; } }

/** The target's server.json: same token, port, hosts, URL and settings; paths in the target prefix; its own agent only. */
export function rewriteServerConfig(cfg, { from, to, sourceName, targetName }) {
  const out = { ...cfg };
  out.dbPath = join(to, 'state', 'server.db');
  out.webDir = join(to, 'share', 'server', 'web');
  out.dataDir = join(to, 'share', 'server');
  out.knownHostsFile = join(to, 'state', 'known_hosts');
  if (cfg.agentBundleDir) out.agentBundleDir = rebase(cfg.agentBundleDir, from, to) || cfg.agentBundleDir;
  for (const k of FILE_KEYS) if (typeof cfg[k] === 'string') out[k] = rebase(cfg[k], from, to) || cfg[k];
  const others = (cfg.machines || []).filter(x => x.name !== sourceName && x.name !== targetName)
    .map(x => x.socket ? { ...x, socket: rebase(x.socket, from, to) || x.socket } : x);
  out.machines = [{ name: targetName, type: 'local', socket: join(to, 'state', 'agent.sock') }, ...others];
  return out;
}
/** A paired host's record on the target: only the socket path changes (the token and identity stay). */
export const rewritePair = (pair, to) => ({ ...pair, socket: pairedSocket(to, pair.installId) });

/** Files to carry (relative to the prefix), besides the database, server.json and paired-hosts. */
export function exportFiles(root, cfg, exists = existsSync) {
  const rels = new Set();
  for (const rel of ['state/known_hosts', 'config/weights.json', 'config/routines.json']) if (exists(join(root, rel))) rels.add(rel);
  for (const k of FILE_KEYS) {
    const r = typeof cfg[k] === 'string' && rebase(cfg[k], root, root);
    if (r && exists(r) && !relative(root, r).startsWith('share/')) rels.add(relative(root, r));
  }
  return [...rels].sort();
}

/** The target must not get an older Longhall than this hub (its database could be newer than the target's code). */
export function versionGate(latest, source) {
  if (!latest || !source) throw new Error('Cannot compare versions: unknown Longhall version');
  if (compareVersions(latest, source) < 0) throw new Error(`The newest published Longhall release is ${latest}, older than this hub (${source}). The new server would get an older version than the database needs. Publish ${source} or newer (or point LONGHALL_DOWNLOAD_BASE at it), then run the move again.`);
  return true;
}

/**
 * The release this hub can send to the target itself: the prebuilt release directory it was
 * installed from, when its VERSION is the installed version and this installation's get.sh
 * understands LONGHALL_BUNDLE. Null means: the target downloads the published release.
 */
export function localRelease(m, getSh) {
  if (!m?.source || !m.version || !isPrebuilt(m.source) || sourceVersion(m.source) !== m.version || !VERSION_RE.test(m.version)) return null;
  if (!getSh || !existsSync(getSh) || !readFileSync(getSh, 'utf8').includes('LONGHALL_BUNDLE_SHA256')) return null;
  return { version: m.version, dir: m.source, getSh };
}

/**
 * longhall-<version>.tar.gz of a prebuilt release directory, written to `dir` (mode 600), with a
 * single top directory longhall-<version>/ like the published archives. Returns { path, name, version, sha256 }.
 */
export function buildLocalBundle(source, version, dir) {
  if (!VERSION_RE.test(version || '')) throw new Error(`Invalid version ${version}`);
  if (!isPrebuilt(source) || sourceVersion(source) !== version) throw new Error(`${source} is not the prebuilt Longhall ${version}`);
  const top = `longhall-${version}`, name = `${top}.tar.gz`, path = join(dir, name), stage = join(dir, 'bundle.stage');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { mode: 0o700 });
  const umask = process.umask(0o077);
  try {
    symlinkSync(source, join(stage, top)); // -h follows it, so the archive holds the files under longhall-<version>/
    rmSync(path, { force: true });
    run('tar', ['-czhf', path, ...(process.platform === 'darwin' ? ['--no-mac-metadata'] : []), '--exclude', '._*', '--exclude', '.DS_Store', '-C', stage, top],
      { env: { ...process.env, COPYFILE_DISABLE: '1' }, timeout: 600_000 });
    chmodSync(path, 0o600);
  } finally { process.umask(umask); rmSync(stage, { recursive: true, force: true }); }
  return { path, name, version, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
}

/** What an SSH probe's result means: ok, changed (host key), host-key (unknown host), auth, other. */
export function sshFailure(r) {
  if (r?.status === 0) return 'ok';
  const err = r?.stderr || r?.error?.message || '';
  if (/HAS CHANGED|has changed/.test(err)) return 'changed';
  if (/Host key verification failed|No .*host key is known/i.test(err)) return 'host-key';
  if (/Permission denied|Too many authentication failures/i.test(err)) return 'auth';
  return 'other';
}
const lastLine = r => (r?.stderr || r?.error?.message || '').trim().split('\n').pop() || `exit ${r?.status}`;

/** SHA256 fingerprints in `ssh-keygen -l` output. */
export const parseFingerprints = out => [...new Set(String(out || '').split('\n').map(l => l.match(/\b(SHA256:[A-Za-z0-9+/=]+)/)?.[1]).filter(Boolean))];

/** Host name and port SSH really connects to for a target (SSH config aliases resolved). */
export function sshHost(t) {
  const fallback = { host: t.hub.split('@').pop(), port: Number(t.sshPort || 22) };
  const r = spawnSync('ssh', ['-G', '-p', String(t.sshPort || 22), t.hub], { encoding: 'utf8', timeout: 15_000 });
  if (r.status !== 0) return fallback;
  const get = k => r.stdout.split('\n').find(l => l.startsWith(k + ' '))?.slice(k.length + 1).trim();
  const host = get('hostname'), port = Number(get('port'));
  return host && !host.startsWith('-') ? { host, port: Number.isInteger(port) && port > 0 ? port : fallback.port } : fallback;
}
/** The target's host keys in known_hosts format (ssh-keyscan, all key types; hashed names with `hashed`). */
export function scanHostKeys(t, hashed = false) {
  const { host, port } = sshHost(t);
  const r = spawnSync('ssh-keyscan', [...(hashed ? ['-H'] : []), '-T', '10', '-p', String(port), host], { encoding: 'utf8', timeout: 60_000 });
  return (r.stdout || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
}
export function fingerprintsOf(lines) {
  if (!lines.length) return [];
  return parseFingerprints(spawnSync('ssh-keygen', ['-lf', '-'], { input: lines.join('\n') + '\n', encoding: 'utf8', timeout: 15_000 }).stdout);
}

/**
 * --trust-host SHA256:...: adds the target's host keys to ~/.ssh/known_hosts, but only when one of
 * the keys it offers now has that fingerprint (a mismatch writes nothing). Never weakens host key checking.
 * opts (tests): scan() -> known_hosts lines, knownHosts file, log.
 */
export function trustHost(t, fingerprint, { scan = () => scanHostKeys(t, true), knownHosts = join(homedir(), '.ssh', 'known_hosts'), log = () => {} } = {}) {
  if (!FINGERPRINT_RE.test(fingerprint || '')) throw new Error(`--trust-host needs the server's key fingerprint as ssh-keygen -l shows it (SHA256: and 43 characters)`);
  const lines = scan();
  const offered = fingerprintsOf(lines);
  if (!offered.length) throw new Error(`Could not read the host keys of ${t.hub} (ssh-keyscan found none); nothing was added to known_hosts.`);
  if (!offered.includes(fingerprint)) throw new Error(`The host key of ${t.hub} does not match ${fingerprint} (the server offers ${offered.join(', ')}). Nothing was added to known_hosts.`);
  mkdirSync(dirname(knownHosts), { recursive: true, mode: 0o700 });
  const before = existsSync(knownHosts) ? readFileSync(knownHosts, 'utf8') : '';
  const add = lines.filter(l => !before.split('\n').includes(l));
  appendFileSync(knownHosts, (before && !before.endsWith('\n') ? '\n' : '') + add.map(l => l + '\n').join(''), { mode: 0o600 });
  if (!before) chmodSync(knownHosts, 0o600);
  log(`Host key ${fingerprint} of ${t.hub} added to ${knownHosts}.`);
  return add.length;
}

/** The --check answer when everything needed is in place. */
export function planJson({ t, os, targetName, version, versionSource, source, others = [], warnings = [], blockers = [] }) {
  return { ok: true, plan: { target: t.hub, sshPort: Number(t.sshPort || 22), targetOs: os, targetName, version, versionSource, source, others,
    warnings, blockers: blockers.map(b => ({ kind: b.kind, name: b.name, text: b.text })), key: t.key || null } };
}

/** Lines appended to <prefix>/state/hub-move.log: one timestamp per line. */
export const logLines = (s, now = new Date()) => String(s).split('\n').map(l => `${now.toISOString()} ${l}`).join('\n') + '\n';
export const moveLogFile = p => join(p.state, 'hub-move.log');
export function appendLog(file, s) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fresh = !existsSync(file);
    appendFileSync(file, logLines(s), { mode: 0o600 });
    if (fresh) chmodSync(file, 0o600);
  } catch {} // the log must never stop the move
}

/**
 * What a rerun does with an existing state. `target` is the user@host given now (or undefined for --undo).
 * Returns { action: 'fresh' | 'resume' | 'done' | 'other-target', phase }.
 */
export function resumePlan(st, target) {
  if (!st) return { action: 'fresh' };
  if (!PHASES.includes(st.phase)) throw new Error(`Unknown move state "${st.phase}"`);
  if (st.phase === 'done') return { action: 'done', phase: st.phase };
  if (target && target !== st.target.hub) return { action: 'other-target', phase: st.phase };
  return { action: 'resume', phase: st.phase };
}
/** Undo is safe without stopping the target only while the target was never started with the data. */
export function undoNeedsTargetStop(st) { return targetTouched(st); }

/** The rehome command shown for each other paired computer. */
export const rehomeCommand = (t, command = DEFAULT_COMMAND) => `${command} rehome ${t.hub}${t.sshPort && t.sshPort !== 22 ? ` --ssh-port ${t.sshPort}` : ''}`;

// ---------- SQLite (node:sqlite; the experimental warning of older Node versions is silenced) ----------

let Sqlite;
async function sqlite() {
  if (Sqlite) return Sqlite;
  const orig = process.emitWarning;
  process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes('SQLite') ? undefined : orig.call(process, w, ...rest));
  try { Sqlite = (await import('node:sqlite')).DatabaseSync; } finally { process.emitWarning = orig; }
  return Sqlite;
}
export async function readHubRows(dbPath) {
  if (!existsSync(dbPath)) return { rows: [], armories: [] };
  const D = await sqlite(), db = new D(dbPath, { readOnly: true });
  try {
    const rows = db.prepare('select * from machines').all().map(r => ({ ...r }));
    let armories = [];
    try { armories = db.prepare('select name, node, path from armories').all().map(r => ({ ...r })); } catch {}
    return { rows, armories };
  } finally { db.close(); }
}
/** Rewrites socket paths of panel machines (paired hosts, attached sockets) from one prefix to another. */
export async function rewriteMachineRows(dbPath, from, to) {
  const D = await sqlite(), db = new D(dbPath);
  let changed = 0;
  try {
    for (const r of db.prepare("select name, config from machines where source = 'panel'").all()) {
      const c = parse(r.config), socket = c.socket && rebase(c.socket, from, to);
      if (!socket || socket === c.socket) continue;
      db.prepare('update machines set config = ? where name = ?').run(JSON.stringify({ ...c, socket }), r.name);
      changed++;
    }
  } finally { db.close(); }
  return changed;
}
async function vacuumInto(dbPath, out) {
  const D = await sqlite(), db = new D(dbPath);
  try { db.exec(`vacuum into '${out.replaceAll("'", "''")}'`); } finally { db.close(); }
}

// ---------- state ----------

export const moveDir = p => join(p.root, 'hub-move');
const stateFile = p => join(moveDir(p), 'state.json');
export const readState = p => readJson(stateFile(p));
function saveState(p, st) {
  mkdirSync(moveDir(p), { recursive: true, mode: 0o700 });
  json(stateFile(p), { ...st, updatedAt: new Date().toISOString() });
  // Test hook: simulate a crash (power loss, kill -9) right after a phase was recorded.
  if (process.env.LONGHALL_TEST_MOVE_CRASH_AFTER === st.phase) process.kill(process.pid, 'SIGKILL');
}

// ---------- the move (run on the current hub) ----------

/**
 * ctx: { p, m, o, log, tty, target, sshSetup(), bootstrapRemote(t, name, args), finish(m, {quiet}), serviceArgs(role), save(m) }
 */
export async function hubMove(ctx) {
  const { p, o, log } = ctx;
  let st = readState(p);
  const plan = resumePlan(st, ctx.target);
  if (plan.action === 'other-target') throw new Error(`A move to ${st.target.hub} is in progress (step: ${st.phase}). Run longhall hub move ${st.target.hub} to finish it, or longhall hub move --undo.`);
  if (plan.action === 'done') {
    if (ctx.target && ctx.target !== st.target.hub) throw new Error(`This hub already moved to ${st.target.hub}; this computer is no longer the hub. Run longhall hub move there to move it again.`);
    log(`This hub already moved to ${st.target.hub}.`); report(ctx, st); return;
  }
  if (plan.action === 'fresh') {
    if (!ctx.target) throw new Error('Usage: longhall hub move user@server [--key FILE] [--ssh-port N] [--trust-host SHA256:...] [--yes]');
    st = await preflight(ctx);
    if (!st) return;
  } else {
    log(`Continuing the move to ${st.target.hub} (stopped at: ${st.phase}).`);
    if (ctx.tty && !o.yes && !await confirm(ctx.tty, `Continue the move to ${st.target.hub}?`)) { log(`Nothing changed. To bring the old hub back instead: longhall hub move --undo`); return; }
    cleanLeftovers(p, st); // an interrupted run may have left the archive on either side
  }
  if (!phaseAtLeast(st, 'imported')) await transfer(ctx, st);
  if (!phaseAtLeast(st, 'done')) await convert(ctx, st);
  report(ctx, st);
}

function movable(m) {
  if (m.mode !== 'hub') throw new Error('This computer is not a hub. Run longhall hub move on the computer where the hub runs.');
  if (!m.complete || m.uninstalled) throw new Error('This installation is not complete. Run longhall doctor and longhall finish first.');
  if (m.service === 'none') throw new Error('hub move needs the installed services (launchd or systemd). This installation uses --service none: stop the hub yourself and move it by hand (docs/installation.md, "Moving the hub").');
}
const lingerError = t => `The hub on ${t.hub} needs systemd lingering for your user there, so it keeps running after you log out. Run sudo loginctl enable-linger "$USER" on ${t.hub} once, then start the move again (or run the move in a terminal without --yes, where it offers to do this).`;
const getShPath = p => join(p.share, 'installer', 'get.sh');

/** Everything the move needs to know about the target and this hub; changes nothing, throws on refusals. */
async function planMove(ctx, t) {
  const { p, m, o } = ctx;
  const cfg = readJson(join(p.config, 'server.json'));
  if (!cfg) throw new Error('config/server.json is missing');
  const [os, uid, host, linger, present] = run('ssh', [...sshArgs(t), t.hub, 'printf "%s\\n" "$(uname -s)" "$(id -u)" "$(hostname)" "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null)" "$(test -e "$HOME/.local/share/longhall-managed" && echo present || echo absent)"'], { timeout: 60_000 }).split('\n').map(s => s.trim());
  if (!['Linux', 'Darwin'].includes(os)) throw new Error(`${t.hub} runs ${os || 'an unknown system'}; the hub needs Linux or macOS.`);
  if (present !== 'absent') throw new Error(`${t.hub} already has a Longhall installation in ~/.local/share/longhall-managed. A hub can only move to a server without one. Remove it there first (longhall uninstall --purge), or choose another server.`);
  // Without a terminal nobody can answer sudo on the target: refuse now, before this hub stops.
  if (os === 'Linux' && uid !== '0' && linger === 'no' && !ctx.tty) throw new Error(lingerError(t));
  const local = localRelease(m, getShPath(p));
  let version, versionSource;
  if (local) { version = local.version; versionSource = 'local'; }
  else { version = (await fetchLatest(downloadBase())).version; versionSource = 'published'; versionGate(version, m.version); }
  const { rows, armories } = await readHubRows(cfg.dbPath);
  const pairedNames = pairedHosts(p).map(x => x.name);
  const { blockers, warnings } = classify({ config: cfg, rows, armories, root: p.root, sourceName: m.name, pairedNames });
  const taken = new Set([...rows.map(r => r.name), ...(cfg.machines || []).map(x => x.name), ...pairedNames]);
  let targetName = o.name;
  if (targetName) { nameCheck(targetName); if (taken.has(targetName)) throw new Error(`The name ${targetName} is already used on this hub; choose another with --name.`); }
  else {
    const base = sanitizeName(host) || 'hub';
    targetName = base;
    for (let i = 2; taken.has(targetName); i++) targetName = `${base.slice(0, 27)}-${i}`;
  }
  return { t, os, uid, linger, version, versionSource, targetName, blockers, warnings, source: m.name, others: pairedNames.filter(n => n !== m.name) };
}

async function preflight(ctx) {
  const { p, m, o, log } = ctx;
  movable(m);
  o.hub = ctx.target;
  sshArgs({ hub: o.hub });
  if (o['trust-host']) trustHost({ hub: o.hub, sshPort: Number(o['ssh-port'] || 22) }, o['trust-host'], { log });
  log(`Checking ${o.hub}...`);
  await ctx.sshSetup();
  const t = { hub: o.hub, key: ctx.keyPath(o.key), sshPort: Number(o['ssh-port'] || 22) };
  const plan = await planMove(ctx, t);
  const { os, targetName, others, blockers, warnings } = plan;
  log(`\nLonghall will move this hub to ${t.hub}:`);
  log(`  Moves:          everything the hub keeps (orders, routines, history, usage, settings, panel sign-ins, paired phones and computers)`);
  log(`  New hub:        ${t.hub} (${os}), Longhall ${plan.version}${plan.versionSource === 'local' ? ', sent from this hub' : ' (published release)'}; the server appears in the panel as "${targetName}"`);
  log(`  This computer:  stays "${m.name}" and connects to the new hub; the panel stays at http://localhost:${m.port}`);
  log(`  Other computers: ${others.length ? `${others.join(', ')}: offline until you run one command on each (shown at the end)` : 'none'}`);
  log(`  While it runs:  the panel is unavailable for a few minutes`);
  log(`  Undo:           longhall hub move --undo (a copy of this hub's data stays here)`);
  for (const w of warnings) log(`  Note: ${w}`);
  if (blockers.length) {
    log(`\nThese need work by hand:`);
    for (const b of blockers) log(`  - ${b.text}`);
    if (!o['accept-manual-work']) throw new Error(`Nothing was changed. Fix the points above, or run the move again with ${OVERRIDE_FLAG} to move anyway and handle them yourself afterwards.`);
    log(`  (${OVERRIDE_FLAG}: moving anyway)`);
  }
  if (!o.yes) {
    if (!ctx.tty) throw new Error('No terminal for the confirmation: run it in a terminal, or pass --yes.');
    if (!await confirm(ctx.tty, `Move the hub to ${t.hub} now?`)) { log('Nothing was changed.'); return null; }
  }
  return { format: MOVE_FORMAT, exportId: randomUUID(), startedAt: new Date().toISOString(), phase: 'preflight',
    target: t, targetName, targetOs: os, targetUid: plan.uid, targetLinger: plan.linger, release: { source: plan.versionSource, version: plan.version },
    source: { name: m.name, installId: m.installId, version: m.version, port: m.port, root: p.root } };
}

/**
 * `hub move user@server --check`: the same checks as the move, without a terminal, as one object
 * for the panel (never throws). Only change it may make: creating config/ssh/hub_ed25519.
 * ctx: { p, m, o, target, keyPath, log }
 */
export async function checkMove(ctx) {
  const { p, m, o } = ctx;
  let st;
  try {
    st = readState(p);
    if (st) return st.phase === 'done'
      ? { ok: false, phase: st.phase, error: `This hub already moved to ${st.target.hub}; this computer is no longer the hub.` }
      : { ok: false, phase: st.phase, error: `A move to ${st.target.hub} is unfinished (step: ${st.phase}). Run longhall hub move ${st.target.hub} to finish it, or longhall hub move --undo.` };
    movable(m);
    if (!ctx.target) throw new Error('Usage: longhall hub move user@server --check [--json] [--ssh-port N] [--key FILE] [--trust-host SHA256:...]');
    const sshPort = Number(o['ssh-port'] || 22);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65535) throw new Error('Invalid SSH port');
    const t = { hub: ctx.target, key: ctx.keyPath(o.key), sshPort };
    sshArgs(t);
    if (o['trust-host']) trustHost(t, o['trust-host'], { log: ctx.log });
    const probe = x => spawnSync('ssh', [...sshArgs(x), x.hub, 'true'], { encoding: 'utf8', timeout: 60_000 });
    const r = probe(t), kind = sshFailure(r);
    if (kind === 'changed') throw new Error(`The SSH host key of ${t.hub} has changed since this computer last connected. Ask whoever runs the server whether that is expected and fix ~/.ssh/known_hosts.`);
    if (kind === 'host-key') {
      const fingerprints = fingerprintsOf(scanHostKeys(t));
      if (!fingerprints.length) throw new Error(`This computer has not connected to ${t.hub} before, and its host key could not be read (ssh-keyscan): ${lastLine(r)}`);
      return { ok: false, need: 'host-key', fingerprints, error: `This computer has not connected to ${t.hub} before. Compare the server's key fingerprint with the one its administrator or hosting console shows.` };
    }
    if (kind === 'auth') {
      if (t.key) throw new Error(`The key ${t.key} does not log in to ${t.hub}: ${lastLine(r)}`);
      const keyFile = join(p.config, 'ssh', 'hub_ed25519');
      if (existsSync(keyFile) && probe({ ...t, key: keyFile }).status === 0) t.key = keyFile;
      else {
        mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
        if (!existsSync(keyFile)) run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `longhall-${m.name}`, '-f', keyFile]);
        return { ok: false, need: 'key-login', keyFile, publicKey: readFileSync(keyFile + '.pub', 'utf8').trim(),
          error: `This computer cannot log in to ${t.hub} with an SSH key. Add the public key to ~/.ssh/authorized_keys there, then check again.` };
      }
    } else if (kind !== 'ok') throw new Error(`Cannot connect to ${t.hub} over SSH: ${lastLine(r)}`);
    return planJson(await planMove({ ...ctx, tty: null }, t));
  } catch (e) {
    return { ok: false, error: e.message, ...(st && st.phase !== 'done' ? { phase: st.phase } : {}) };
  }
}

function pairedHosts(p) {
  const dir = join(p.config, 'paired-hosts');
  return existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.json')).map(f => readJson(join(dir, f))).filter(Boolean) : [];
}

async function waitStopped(port) {
  for (let i = 0; i < 40; i++) {
    try { await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) }); } catch { return; }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`The hub still answers on port ${port} after it was stopped`);
}

/** Export -> copy -> remote install with --import -> verify. */
async function transfer(ctx, st) {
  const { p, m, log } = ctx;
  const t = st.target, archive = join(moveDir(p), 'export.tar.gz');
  const cleanRemote = () => cleanLeftovers(p, st);
  if (!phaseAtLeast(st, 'stopped')) {
    // The release to send is packed while the hub still runs (nothing to undo if that fails).
    try { prepareBundle(ctx, st); }
    catch (e) { rmSync(moveDir(p), { recursive: true, force: true }); throw new Error(`${e.message}\nNothing was changed; the hub keeps running here.`); }
  }
  try {
    if (!phaseAtLeast(st, 'stopped')) {
      st.phase = 'stopped'; saveState(p, st);
      log('Stopping the hub on this computer...');
      stop(p, 'hub', m.service);
      await waitStopped(m.port);
    }
    if (!targetTouched(st)) {
      await exportHub(ctx, st, archive);
      st.phase = 'exported'; saveState(p, st);
      await copyArchive(ctx, st, archive);
      st.phase = 'importing'; saveState(p, st); // boundary 1: from here on the target may serve the data
    }
  } catch (e) {
    // Before boundary 1 the target was never started with the data: restart this hub, nothing moved.
    rmSync(archive, { force: true });
    try { cleanRemote(); } catch {}
    log('Restarting the hub on this computer...');
    start(p, 'hub', ctx.serviceArgs('hub'), m.service);
    rmSync(moveDir(p), { recursive: true, force: true });
    throw new Error(`${e.message}\nThe move stopped before anything reached ${t.hub}; this hub runs again as before.`);
  }
  try {
    let d = describeTarget(t);
    if (!(d && d.importedFrom === st.exportId && d.complete)) {
      if (!existsSync(archive) || !st.remoteDir) { await exportHub(ctx, st, archive); await copyArchive(ctx, st, archive); }
      log(`\nInstalling Longhall on ${t.hub} with this hub's data (name there: ${st.targetName})...`);
      const local = st.bundle && { getSh: `${st.remoteDir}/get.sh`, bundle: `${st.remoteDir}/${st.bundle.name}`, sha256: st.bundle.sha256 };
      await ctx.bootstrapRemote(t, st.targetName, ['--import', `${st.remoteDir}/export.tar.gz`], undefined, local);
      d = describeTarget(t);
    }
    if (!d || d.importedFrom !== st.exportId) throw new Error(`${t.hub} does not report the imported data`);
    const v = remote(t, 'verify-import', { exportId: st.exportId });
    const cfg = readJson(join(p.config, 'server.json'));
    if (v.tokenHash !== sha(cfg.token)) throw new Error('The new hub does not use this hub\'s admin token');
    const missing = pairedHosts(p).map(x => x.name).filter(n => n !== m.name && !v.machines.some(x => x.name === n));
    if (missing.length) throw new Error(`The new hub does not list ${missing.join(', ')}`);
    if (compareVersions(v.version, st.source.version) < 0) throw new Error(`The new hub runs ${v.version}, older than ${st.source.version}`);
    st.phase = 'imported'; st.targetVersion = v.version; saveState(p, st);
    log(`The hub runs on ${t.hub} (Longhall ${v.version}) with this hub's data.`);
  } catch (e) {
    throw new Error(`${e.message}\nThe hub on this computer stays stopped, because ${t.hub} may already serve its data. Run the same command again to continue, or longhall hub move --undo to go back.`);
  } finally {
    rmSync(archive, { force: true });
    try { cleanRemote(); } catch {}
  }
}

/** A move that sends this hub's own release: the bundle in the move directory, rebuilt when missing or changed. */
function prepareBundle(ctx, st) {
  if (st.release?.source !== 'local') return null;
  const { p, m, log } = ctx;
  const local = localRelease(m, getShPath(p));
  if (!local || local.version !== st.release.version) throw new Error(`This hub's release ${st.release.version} (${m.source}) is no longer available to send; run longhall update, then start the move again.`);
  const file = st.bundle && join(moveDir(p), st.bundle.name);
  if (file && existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === st.bundle.sha256) return st.bundle;
  log(`Packing Longhall ${local.version} for the new server...`);
  const b = buildLocalBundle(local.dir, local.version, moveDir(p));
  st.bundle = { name: b.name, sha256: b.sha256, version: b.version };
  if (PHASES.includes(st.phase)) saveState(p, st); // before the hub stops there is no state file yet (phase "preflight")
  return st.bundle;
}

/** Removes the private archive and release bundle here and their directory on the target (it holds the admin token and the database). */
function cleanLeftovers(p, st) {
  rmSync(join(moveDir(p), 'export.tar.gz'), { force: true });
  rmSync(join(moveDir(p), 'export.stage'), { recursive: true, force: true });
  rmSync(join(moveDir(p), 'bundle.stage'), { recursive: true, force: true });
  if (existsSync(moveDir(p))) for (const f of readdirSync(moveDir(p))) if (/^longhall-.+\.tar\.gz$/.test(f)) rmSync(join(moveDir(p), f), { force: true });
  if (st.remoteDir && spawnSync('ssh', [...sshArgs(st.target), st.target.hub, `rm -rf ${quote(st.remoteDir)}`], { timeout: 60_000 }).status === 0) { delete st.remoteDir; saveState(p, st); }
}
function describeTarget(t) {
  try { return remote(t, 'describe'); } catch { return null; }
}

/** The private archive: database (VACUUM INTO, consistent with the hub stopped), server.json, pairings, files, manifest. */
async function exportHub(ctx, st, archive) {
  const { p, m, log } = ctx;
  const cfg = readJson(join(p.config, 'server.json'));
  const stage = join(moveDir(p), 'export.stage');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, 'files'), { recursive: true, mode: 0o700 });
  try {
    log('Exporting the hub data...');
    await vacuumInto(cfg.dbPath, join(stage, 'server.db'));
    json(join(stage, 'server.json'), cfg);
    mkdirSync(join(stage, 'paired-hosts'), { mode: 0o700 });
    for (const pair of pairedHosts(p)) json(join(stage, 'paired-hosts', nameCheck(pair.name) + '.json'), pair);
    const files = exportFiles(p.root, cfg);
    for (const rel of files) { mkdirSync(dirname(join(stage, 'files', rel)), { recursive: true, mode: 0o700 }); cpSync(join(p.root, rel), join(stage, 'files', rel)); }
    json(join(stage, 'manifest.json'), { format: MOVE_FORMAT, kind: 'longhall-hub-export', exportId: st.exportId, version: m.version, exportedAt: new Date().toISOString(),
      root: p.root, port: m.port, source: { name: m.name, installId: m.installId, tokenName: 'wizard-' + m.installId.slice(0, 12) }, files });
    const umask = process.umask(0o077);
    try { rmSync(archive, { force: true }); run('tar', ['-czf', archive, ...(process.platform === 'darwin' ? ['--no-mac-metadata'] : []), '-C', stage, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' }, timeout: 300_000 }); }
    finally { process.umask(umask); }
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

function scpArgs(t) {
  return ['-q', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8', ...(t.key ? ['-i', t.key, '-o', 'IdentitiesOnly=yes'] : []), '-P', String(t.sshPort || 22)];
}
async function copyArchive(ctx, st, archive) {
  const { p, log } = ctx, t = st.target;
  if (st.remoteDir) spawnSync('ssh', [...sshArgs(t), t.hub, `rm -rf ${quote(st.remoteDir)}`], { timeout: 60_000 });
  const dir = run('ssh', [...sshArgs(t), t.hub, 'umask 077 && mktemp -d "$HOME/.longhall-import.XXXXXX"'], { timeout: 60_000 });
  if (!/^\/[A-Za-z0-9_./-]+$/.test(dir)) throw new Error(`Unexpected temporary directory on ${t.hub}: ${dir}`);
  st.remoteDir = dir; saveState(p, st);
  log(`Copying the data to ${t.hub} (private directory, removed afterwards)...`);
  run('scp', [...scpArgs(t), archive, `${t.hub}:${dir}/export.tar.gz`], { timeout: 600_000 });
  const bundle = prepareBundle(ctx, st);
  if (bundle) {
    log(`Copying Longhall ${bundle.version} to ${t.hub}...`);
    run('scp', [...scpArgs(t), join(moveDir(p), bundle.name), `${t.hub}:${dir}/${bundle.name}`], { timeout: 600_000 });
    run('scp', [...scpArgs(t), getShPath(p), `${t.hub}:${dir}/get.sh`], { timeout: 120_000 });
  }
}

/** The source becomes a joined computer with the same name, installation identity and local port. */
async function convert(ctx, st) {
  const { p, log } = ctx;
  let m = ctx.m;
  const t = st.target;
  if (st.phase !== 'converting') { st.phase = 'converting'; st.rollback = join(moveDir(p), 'rollback'); st.moved = []; saveState(p, st); }
  const rb = st.rollback;
  mkdirSync(rb, { recursive: true, mode: 0o700 });
  if (m.mode === 'hub') {
    if (!existsSync(join(rb, 'install.json'))) cpSync(p.manifest, join(rb, 'install.json'));
    if (existsSync(join(p.config, 'mcp-token')) && !existsSync(join(rb, 'mcp-token'))) cpSync(join(p.config, 'mcp-token'), join(rb, 'mcp-token'));
  }
  log(`Connecting this computer (${m.name}) to the new hub...`);
  const pair = remote(t, 'provision', { name: m.name, installId: m.installId, localPort: m.port, mcp: m.mcp === 'detected' });
  if (m.mode === 'hub') { stop(p, 'hub', m.service, true); await waitStopped(m.port); } // a rerun after the switch finds the tunnel on that port
  // The hub's data moves aside (same file system: a rename), never deleted.
  const cfg = readJson(join(p.config, 'server.json'));
  const db = cfg?.dbPath || join(p.state, 'server.db');
  const keep = ['config/server.json', 'config/paired-hosts', 'state/paired', 'state/known_hosts', 'config/weights.json', 'config/routines.json',
    ...[db, db + '-wal', db + '-shm'].map(f => rebase(f, p.root, p.root) && relative(p.root, f)).filter(Boolean)];
  for (const rel of keep) {
    const from = join(p.root, rel), to = join(rb, rel);
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    renameSync(from, to);
    if (!st.moved.includes(rel)) st.moved.push(rel);
    saveState(p, st);
  }
  json(join(p.config, 'pairing.json'), pair);
  write(join(p.config, 'mcp-token'), pair.token + '\n');
  if (m.mode === 'hub') {
    m = { ...m, mode: 'join', hub: t.hub, key: t.key, sshPort: t.sshPort, complete: false, movedHub: { to: t.hub, at: new Date().toISOString(), rollback: rb } };
    delete m.hubCommand;
    ctx.save(m); ctx.m = m;
  }
  start(p, 'tunnel', ctx.serviceArgs('tunnel'), m.service);
  await ctx.finish(m, { quiet: true });
  st.phase = 'done'; st.doneAt = new Date().toISOString(); saveState(p, st);
}

function report(ctx, st) {
  const { p, log } = ctx, t = st.target;
  const others = existsSync(join(st.rollback || '', 'config/paired-hosts'))
    ? readdirSync(join(st.rollback, 'config/paired-hosts')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(n => n !== st.source.name) : [];
  log(`\nDone. The hub now runs on ${t.hub} (its own computer is "${st.targetName}" in the panel).`);
  log(`The panel on this computer is still http://localhost:${st.source.port}; existing sign-ins keep working.`);
  if (others.length) {
    log(`\nThe other computers are offline until you run this once on each of them:`);
    for (const n of others) log(`  ${n}:  ${rehomeCommand(t)}`);
    log(`(Use the SSH login that computer can reach the server with, if it differs from ${t.hub}.)`);
  }
  log(`\nThe old hub's data is kept in ${st.rollback}.`);
  log(`To go back: ${join(p.bin, 'longhall')} hub move --undo  (changes made on the new hub after the move are not brought back).`);
  log(`When you no longer need it, delete ${moveDir(p)}.`);
}

// ---------- undo (on the old hub computer) ----------

export async function undoMove(ctx) {
  const { p, o, log } = ctx;
  const st = readState(p);
  if (!st) throw new Error(`No hub move to undo here (${stateFile(p)} is missing).`);
  const t = st.target;
  log(`Bringing the hub back to this computer (move to ${t.hub}, step: ${st.phase}).`);
  if (undoNeedsTargetStop(st)) {
    log(`Every change made on the hub at ${t.hub} since the move stays there and is not brought back.`);
    if (!o.yes) {
      if (!ctx.tty) throw new Error('No terminal for the confirmation: run it in a terminal, or pass --yes.');
      if (!await confirm(ctx.tty, `Stop the hub on ${t.hub} and run the hub here again?`)) { log('Nothing was changed.'); return; }
    }
    const discard = `${DEFAULT_COMMAND} uninstall --discard-import ${st.exportId}`;
    const r = spawnSync('ssh', [...sshArgs(t), t.hub, `if [ -x ${DEFAULT_COMMAND} ]; then ${discard}; else echo 'no installation'; fi`], { encoding: 'utf8', timeout: 180_000 });
    if (r.status === 0) log(`The hub on ${t.hub} was stopped (its files stay there; to remove them: ${DEFAULT_COMMAND.replaceAll('"', '')} uninstall --discard-import ${st.exportId} --purge).`);
    else {
      log(`Could not stop the hub on ${t.hub}: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
      log(`Run this on ${t.hub}: ${DEFAULT_COMMAND.replaceAll('"', '')} uninstall --discard-import ${st.exportId}`);
      if (!o.force) throw new Error(`Two hubs with the same data must not run at once, so nothing was changed here. Stop the hub on ${t.hub} with the command above, then run longhall hub move --undo --force.`);
    }
  }
  try { cleanLeftovers(p, st); } catch {}
  let m = ctx.m;
  if (phaseAtLeast(st, 'converting')) {
    stop(p, 'tunnel', m.service, true);
    for (const rel of [...(st.moved || [])].reverse()) {
      const from = join(st.rollback, rel), to = join(p.root, rel);
      if (!existsSync(from)) continue;
      if (existsSync(to)) rmSync(to, { recursive: true, force: true }); // e.g. a paired socket directory recreated by nobody: safe
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      renameSync(from, to);
    }
    const old = readJson(join(st.rollback, 'install.json')) || (m.mode === 'hub' ? m : null);
    if (!old) throw new Error(`${join(st.rollback, 'install.json')} is missing; cannot restore the hub settings`);
    if (existsSync(join(st.rollback, 'mcp-token'))) cpSync(join(st.rollback, 'mcp-token'), join(p.config, 'mcp-token'));
    rmSync(join(p.config, 'pairing.json'), { force: true });
    m = { ...old };
    if (!existsSync(join(p.share, 'server/server.mjs'))) m.complete = false;
    ctx.save(m); ctx.m = m;
  }
  if (!existsSync(join(p.share, 'server/server.mjs'))) {
    rmSync(moveDir(p), { recursive: true, force: true });
    log(`The hub settings and data are back, but this computer's Longhall runtime no longer contains the hub. Run: ${join(p.bin, 'longhall')} update`);
    return;
  }
  start(p, 'hub', ctx.serviceArgs('hub'), m.service);
  await retry(() => api(p, 'GET', '/api/machines'), 'Waiting for the hub');
  rmSync(moveDir(p), { recursive: true, force: true });
  await ctx.finish(m, { quiet: true });
  log(`\nThe hub runs on this computer again with the data it had when the move started; the panel is at http://localhost:${m.port}.`);
  if (phaseAtLeast(st, 'importing')) log(`Computers that ran rehome to ${t.hub} must run it again with this computer's SSH login: ${DEFAULT_COMMAND} rehome user@this-computer`);
}

// ---------- the target side: import during installation, verification, discarding ----------

/** Places an exported hub into this new installation before its first start (installer --import). */
export async function importHub({ p, m, archive, log, save, serverCli }) {
  if (m.mode !== 'hub') throw new Error('--import is only for a hub installation');
  if (!existsSync(archive) || !statSync(archive).isFile()) throw new Error(`No archive at ${archive}`);
  const stage = join(p.root, 'import.stage');
  rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true, mode: 0o700 });
  try {
    run('tar', ['-xzf', archive, '-C', stage], { timeout: 300_000 });
    const man = readJson(join(stage, 'manifest.json'));
    if (man?.kind !== 'longhall-hub-export' || man.format !== MOVE_FORMAT) throw new Error('The archive is not a Longhall hub export of a supported format');
    if (m.importedFrom) {
      if (m.importedFrom.exportId === man.exportId) { log('The hub data was already imported.'); return; }
      throw new Error('This installation already holds another imported hub');
    }
    if (existsSync(join(p.config, 'server.json')) && m.importing !== man.exportId) throw new Error('This hub already has its own data; an import needs a new installation');
    if (compareVersions(man.version, m.version) > 0) throw new Error(`The exported hub runs Longhall ${man.version}, newer than this installation (${m.version}); install ${man.version} or newer here`);
    if (man.source.name === m.name) throw new Error(`This computer's name (${m.name}) is the old hub's; choose another --name`);
    m.importing = man.exportId; save(m);
    log(`Importing the hub of ${man.source.name} (exported ${man.exportedAt})...`);
    const from = man.root, to = p.root;
    const db = join(p.state, 'server.db');
    for (const f of [db, db + '-wal', db + '-shm']) rmSync(f, { force: true });
    cpSync(join(stage, 'server.db'), db + '.import'); await rewriteMachineRows(db + '.import', from, to); renameSync(db + '.import', db);
    const ph = join(p.config, 'paired-hosts');
    mkdirSync(ph, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(join(stage, 'paired-hosts'))) json(join(ph, f), rewritePair(readJson(join(stage, 'paired-hosts', f)), to));
    for (const rel of man.files || []) {
      if (rel.split('/').includes('..') || isAbsolute(rel)) throw new Error(`Unsafe path in the archive: ${rel}`);
      mkdirSync(dirname(join(to, rel)), { recursive: true, mode: 0o700 });
      cpSync(join(stage, 'files', rel), join(to, rel));
    }
    json(join(p.config, 'server.json'), rewriteServerConfig(readJson(join(stage, 'server.json')), { from, to, sourceName: man.source.name, targetName: m.name }));
    // The old hub's own MCP token: the old hub computer gets a regular paired-host token when it joins.
    try { serverCli(['service-token', '--revoke', man.source.tokenName]); } catch {}
    m.importedFrom = { exportId: man.exportId, name: man.source.name, installId: man.source.installId, version: man.version, exportedAt: man.exportedAt, at: new Date().toISOString() };
    delete m.importing; save(m);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

/** hub-op verify-import: what the old hub checks after the import. */
export async function verifyImport(p, m, b) {
  if (!m.importedFrom || m.importedFrom.exportId !== b.exportId) throw new Error('This hub does not hold that import');
  const cfg = readJson(join(p.config, 'server.json'));
  const machines = (await api(p, 'GET', '/api/machines')).machines.map(x => ({ name: x.name, status: x.status }));
  const health = await (await fetch(`http://127.0.0.1:${cfg.port}/api/health`, { signal: AbortSignal.timeout(8000) })).json();
  return { tokenHash: sha(cfg.token), machines, version: health.version || m.version };
}

/** uninstall --discard-import ID: only for the hub created by that import (the move is being undone). */
export function discardCheck(m, exportId) {
  if (m.mode !== 'hub' || !exportId || (m.importedFrom?.exportId !== exportId && m.importing !== exportId)) throw new Error('--discard-import: this installation is not the hub created by that move');
}

// ---------- rehome (on a joined computer whose hub moved) ----------

export async function rehome(ctx) {
  const { p, o, log } = ctx;
  let m = ctx.m;
  if (m.mode !== 'join') throw new Error('rehome is for a computer joined to a hub. To move the hub itself: longhall hub move user@server');
  if (!ctx.target) throw new Error('Usage: longhall rehome user@server [--key FILE] [--ssh-port N]');
  o.hub = ctx.target;
  sshArgs({ hub: o.hub });
  if (!o.key && m.key && existsSync(m.key)) o.key = m.key;
  await ctx.sshSetup();
  const t = { hub: o.hub, key: ctx.keyPath(o.key), sshPort: Number(o['ssh-port'] || 22), hubCommand: o['hub-command'] };
  log(`Connecting ${m.name} to the hub on ${t.hub}...`);
  const pair = remote(t, 'provision', { name: m.name, installId: m.installId, localPort: m.port, mcp: m.mcp === 'detected', rehome: true });
  const old = readJson(join(p.config, 'pairing.json'));
  stop(p, 'tunnel', m.service);
  m = { ...m, hub: t.hub, key: t.key, sshPort: t.sshPort, hubCommand: t.hubCommand, complete: false };
  if (!m.hubCommand) delete m.hubCommand;
  ctx.save(m); ctx.m = m;
  json(join(p.config, 'pairing.json'), pair);
  write(join(p.config, 'mcp-token'), pair.token + '\n');
  if (m.service === 'none') { log(`Restart the tunnel (${join(p.bin, 'longhall')} run tunnel), then run ${join(p.bin, 'longhall')} finish.`); return; }
  start(p, 'tunnel', ctx.serviceArgs('tunnel'), m.service);
  await ctx.finish(m, { quiet: true });
  log(`\nDone. ${m.name} is connected to the hub on ${t.hub}; the panel is at http://localhost:${m.port}.${old && old.token !== pair.token ? ' (The hub issued a new token for this computer.)' : ''}`);
}

/** doctor: an unfinished move is a failure; a finished one is reported with its rollback copy. */
export function moveDoctor(p) {
  const st = readState(p);
  if (!st) return null;
  if (st.phase === 'done') return { ok: true, text: `hub moved to ${st.target.hub} on ${st.doneAt?.slice(0, 10)}; rollback copy in ${st.rollback} (longhall hub move --undo; delete ${moveDir(p)} when no longer needed)` };
  return { ok: false, text: `hub move to ${st.target.hub} unfinished (step: ${st.phase}). Run longhall hub move ${st.target.hub} to continue, or longhall hub move --undo` };
}
