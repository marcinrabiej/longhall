import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { write, run, environment } from './core.mjs';

const xml = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const unit = (s, dollars = false) => '"' + String(s).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', () => dollars ? '$$' : '$') + '"';
export function serviceFile(p, role, platform = process.platform, uid = process.getuid()) {
  return platform === 'darwin' ? join(homedir(), 'Library/LaunchAgents', `${p.id}.${role}.plist`) : join(uid === 0 ? '/etc/systemd/system' : join(homedir(), '.config/systemd/user'), `${p.id}-${role}.service`);
}
export function renderService(p, role, args, platform = process.platform) {
  const env = environment(p);
  const vars = { HOME: homedir(), PATH: env.PATH, LONGHALL_PREFIX: p.root, LONGHALL_CONFIG_DIR: p.config, LONGHALL_STATE_DIR: p.state };
  if (platform === 'darwin') return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${p.id}.${role}</string><key>ProgramArguments</key><array>${args.map(a => `<string>${xml(a)}</string>`).join('')}</array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer><key>WorkingDirectory</key><string>${xml(homedir())}</string><key>EnvironmentVariables</key><dict>${Object.entries(vars).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict><key>StandardOutPath</key><string>${xml(join(p.state, role + '.log'))}</string><key>StandardErrorPath</key><string>${xml(join(p.state, role + '.log'))}</string></dict></plist>\n`;
  return `[Unit]\nDescription=Longhall ${role}\nAfter=network.target\nStartLimitIntervalSec=0\n\n[Service]\nType=simple\nExecStart=${args.map(a => unit(a, true)).join(' ')}\nWorkingDirectory=${homedir().replaceAll('%', '%%')}\n${Object.entries(vars).map(([k, v]) => `Environment=${unit(k + '=' + v)}`).join('\n')}\nRestart=on-failure\nRestartSec=5\nUMask=0077\n\n[Install]\nWantedBy=${process.getuid() === 0 ? 'multi-user.target' : 'default.target'}\n`;
}
const ctl = args => run('systemctl', [...(process.getuid() === 0 ? [] : ['--user']), ...args]);
export function servicePreflight(mode) {
  if (mode === 'none') return;
  if (process.platform === 'darwin') { run('launchctl', ['print', `gui/${process.getuid()}`]); return; }
  if (process.platform !== 'linux') throw new Error('Supported platforms: macOS and Linux');
  try { ctl(['show-environment']); } catch { throw new Error('No systemd user manager. Log in over SSH normally, or enable it with: sudo loginctl enable-linger "$USER". Containers may use --service none and supervise the printed commands themselves.'); }
  if (process.getuid() !== 0 && run('loginctl', ['show-user', String(process.getuid()), '-p', 'Linger', '--value']) !== 'yes') {
    throw new Error('Persistent services require lingering. Run: sudo loginctl enable-linger "$USER", then rerun the installer.');
  }
}
export function start(p, role, args, mode) {
  if (mode === 'none') { console.error(`Manual service (${role}): ${join(p.bin, 'longhall')} run ${role}`); return; }
  const f = serviceFile(p, role);
  write(f, renderService(p, role, args), 0o644);
  if (process.platform === 'darwin') {
    try { run('launchctl', ['bootout', `gui/${process.getuid()}/${p.id}.${role}`]); } catch {}
    run('launchctl', ['bootstrap', `gui/${process.getuid()}`, f]);
  } else { ctl(['daemon-reload']); ctl(['enable', `${p.id}-${role}.service`]); ctl(['restart', `${p.id}-${role}.service`]); }
}
export function stop(p, role, mode, remove = false) {
  if (mode === 'none') return;
  const f = serviceFile(p, role);
  if (!existsSync(f)) return;
  if (process.platform === 'darwin') {
    try { run('launchctl', ['bootout', `gui/${process.getuid()}/${p.id}.${role}`]); } catch (e) { if (run('launchctl', ['list']).includes(`${p.id}.${role}`)) throw e; }
  } else {
    const name = `${p.id}-${role}.service`;
    if (remove) ctl(['disable', '--now', name]);
    else if (ctl(['show', name, '-p', 'ActiveState', '--value']) !== 'inactive') ctl(['stop', name]);
  }
  if (remove) { rmSync(f); if (process.platform === 'linux') ctl(['daemon-reload']); }
}
export function status(p, role) {
  return process.platform === 'darwin' ? run('launchctl', ['print', `gui/${process.getuid()}/${p.id}.${role}`]).includes('state = running') : ctl(['is-active', `${p.id}-${role}.service`]) === 'active';
}
