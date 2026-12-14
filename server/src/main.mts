// longhall-server: `serve` (daemon), `login-link` (one-time login link), `token`, `audit`, `service-token`.
// node:sqlite on Node 22 prints an ExperimentalWarning - only that one warning is silenced.
const emitWarning = process.emitWarning.bind(process);
process.emitWarning = ((w: any, ...rest: any[]) => { if (String(typeof w === 'string' ? w : w?.message).includes('SQLite is an experimental')) return; return (emitWarning as any)(w, ...rest); }) as any;
import { join } from 'node:path';
import { loadConfig, stateDir } from './config.mjs';
import { Db } from './db.mjs';
import { Hub } from './hub.mjs';
import { LonghallServer, VERSION } from './http.mjs';

const arg = (k: string, d?: string) => { const i = process.argv.indexOf(k); return i >= 0 ? process.argv[i + 1] : d; };

async function serve() {
  const cfg = loadConfig();
  const db = new Db(cfg.dbPath, { backupDir: join(stateDir(), 'backups'), log: m => process.stdout.write(`${new Date().toISOString()} ${m}\n`) });
  const hub = new Hub(cfg, db, { knownHostsFile: cfg.knownHostsFile });
  const srv = new LonghallServer(cfg, db, hub);
  const log = (m: string) => process.stdout.write(`${new Date().toISOString()} ${m}\n`);
  srv.log = log;
  await srv.listen();
  hub.start();
  srv.orders.watch();
  srv.startServices();
  log(`external notifications: ${srv.notifier.sinks.length ? srv.notifier.sinks.map(s => s.name).join(', ') : 'disabled (no notify.ntfy.topic in server.json)'}`);
  log(`longhall-server ${VERSION} on http://${cfg.host}:${cfg.port} (panel: ${cfg.webDir}, db: ${cfg.dbPath}, timezone: ${cfg.timezone})`);
  log(`machines: ${cfg.machines.map(m => `${m.name} (${m.type}${m.socket ? ' ' + m.socket : ''})`).join(', ')}`);
  // the login code never goes to the log: only an explicit `server.mjs login-link` prints a link
  log('login: one-time link from `node ~/.local/share/longhall/server/server.mjs login-link` (the code is never logged)');
  // log only online <-> offline transitions (not every reconnect attempt to an offline machine)
  for (const m of hub.machines.values()) {
    let wasOnline = false;
    m.conn.on('status', (s: string, err: string | null) => {
      if (s === 'online') { wasOnline = true; log(`machine ${m.def.name}: online`); }
      else if (s === 'offline' && wasOnline) { wasOnline = false; log(`machine ${m.def.name}: offline${err ? ` (${err})` : ''}`); }
    });
  }
  // 0.26.25: what the agents sent through their connection (one line per machine every 10 min, when over 1 MB)
  const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
  setInterval(() => {
    for (const m of hub.machines.values()) {
      const t = m.conn.takeTraffic();
      if (t.total < 1048576) continue;
      log(`agent traffic ${m.def.name}: ${mb(t.total)} in ${Math.round(t.sinceMs / 60e3)} min (${Math.round(t.total / Math.max(1, t.sinceMs / 1000) / 1024)} KB/s); top: ${t.top.slice(0, 6).map(x => `${x.key} ${x.n}x ${mb(x.bytes)}`).join(', ')}`);
    }
  }, 10 * 60e3).unref?.();
  // usage report computed right after start and every 10 min in the background, so the usage page gets a ready result (also stored in the db)
  srv.usage.warm(log);
  const stop = () => { log('stopping'); hub.stop(); srv.close(); db.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

function loginLink() {
  const cfg = loadConfig();
  const db = new Db(cfg.dbPath);
  const hours = Number(arg('--hours', '168'));
  process.stdout.write(`${cfg.publicUrl}/login?code=${db.createLoginCode(hours)}\n`);
  db.close();
}

function audit() {
  const cfg = loadConfig();
  const db = new Db(cfg.dbPath);
  for (const r of db.auditList(Number(arg('--limit', '30'))).reverse()) {
    process.stdout.write(`${r.at}  ${r.ok ? 'OK  ' : 'FAIL'}  ${r.actor.padEnd(10)} ${(r.machine || '-').padEnd(14)} ${r.method.padEnd(20)} ${(r.session_id || '').slice(0, 8)}  ${r.error || ''}\n`);
  }
  db.close();
}

/** Service tokens (dispatcher MCP): service-token <name> [--scopes dispatcher|read,sessions,orders] | <name> --add-scopes propose | --list | --revoke <name> */
async function serviceToken() {
  const { SCOPE_PRESETS, SERVICE_SCOPES } = await import('./http.mjs');
  const cfg = loadConfig();
  const db = new Db(cfg.dbPath);
  try {
    if (process.argv.includes('--list')) {
      for (const t of db.serviceTokens()) process.stdout.write(`${t.name.padEnd(20)} ${t.scopes.join(',').padEnd(24)} created ${t.created_at}  used ${t.last_used_at || '-'}${t.relay_binding ? `  bound ${t.relay_binding}` : ''}${t.revoked_at ? `  REVOKED ${t.revoked_at}` : ''}\n`);
      return;
    }
    const rev = arg('--revoke');
    if (rev) { process.stdout.write(db.revokeServiceToken(rev) ? `revoked ${rev}\n` : `no active token ${rev}\n`); return; }
    const name = process.argv[3];
    if (!name || name.startsWith('--') || !/^[a-z0-9_-]{2,40}$/.test(name)) throw new Error('usage: server.mjs service-token <name> [--scopes dispatcher] | --list | --revoke <name>');
    // 0.16.0: --add-scopes extends an existing token in place (the token itself stays the same)
    const addSc = arg('--add-scopes');
    if (addSc) {
      const add = addSc.split(',').map(x => x.trim()).filter(Boolean);
      const badAdd = add.filter(x => !SERVICE_SCOPES.includes(x));
      if (!add.length || badAdd.length) throw new Error(`--add-scopes: unknown scopes ${badAdd.join(', ') || '(none given)'} (allowed: ${SERVICE_SCOPES.join(', ')})`);
      const now = db.addServiceTokenScopes(name, add);
      if (!now) throw new Error(`no active token ${name}`);
      db.audit({ actor: 'cli', method: 'service-token.add-scopes', params: { name, add }, ok: true });
      process.stdout.write(`${name}: scopes ${now.join(', ')}\n`);
      return;
    }
    const sc = arg('--scopes', 'dispatcher')!;
    const scopes = SCOPE_PRESETS[sc] || sc.split(',').map(x => x.trim()).filter(Boolean);
    const bad = scopes.filter(x => !SERVICE_SCOPES.includes(x) && x !== 'routine');
    if (bad.length) throw new Error(`unknown scopes: ${bad.join(', ')} (allowed: ${SERVICE_SCOPES.join(', ')}, routine; presets: ${Object.keys(SCOPE_PRESETS).join(', ')})`);
    const relayBinding = scopes.includes('relay') ? { machine: arg('--machine', '')!, sessionId: arg('--session', '')! } : undefined;
    const token = db.createServiceToken(name, scopes, relayBinding);
    db.audit({ actor: 'cli', method: 'service-token.create', params: { name, scopes, relayBinding }, ok: true });
    // only the token on stdout (for redirecting to a file), description on stderr
    process.stderr.write(`service token "${name}" (scopes: ${scopes.join(', ')}); any previous token with this name no longer works\n`);
    process.stdout.write(token + '\n');
  } finally { db.close(); }
}

const cmd = process.argv[2];
if (cmd === 'serve') serve().catch(e => { process.stderr.write(`longhall-server: ${e.stack || e}\n`); process.exit(1); });
else if (cmd === 'login-link') loginLink();
else if (cmd === 'token') process.stdout.write(loadConfig().token + '\n');
else if (cmd === 'audit') audit();
else if (cmd === 'service-token') serviceToken().catch(e => { process.stderr.write(`${e.message}\n`); process.exit(2); });
else if (cmd === 'host-pairing') {
  const db = new Db(loadConfig().dbPath);
  import('./hostpairing.mjs').then(m => m.hostPairingCommand(db, process.argv[3])).catch(e => { process.stderr.write(`${e.message}\n`); process.exitCode = 2; }).finally(() => db.close());
}
else { process.stderr.write('usage: server.mjs serve | login-link [--hours 168] | token | audit [--limit 30] | service-token <name> [--scopes dispatcher] | service-token --list | service-token --revoke <name> | host-pairing issue|exchange (JSON on stdin)\n'); process.exit(2); }
