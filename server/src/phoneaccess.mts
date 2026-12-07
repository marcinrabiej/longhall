// 0.25.0: phone access through Tailscale. The hub keeps listening on loopback only; `tailscale serve` publishes it
// inside the user's tailnet as https://<machine>.<tailnet>.ts.net with a certificate every phone trusts. This module
// reads Tailscale's state, turns serve on or off and remembers the phone origin (kv "phone.origin"), which pairing,
// the APK link and the Host check use. Nothing here is reachable from the internet (serve, never funnel).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface TailscaleState {
  installed: boolean; path: string | null; version: string | null;
  /** NeedsLogin, NeedsMachineAuth, Running, Stopped, Starting, NoState, or null when the daemon does not answer */
  backendState: string | null; running: boolean; authUrl: string | null;
  dnsName: string | null; tailnet: string | null; user: string | null;
  /** HTTPS certificates are enabled for the tailnet (CertDomains present) */
  https: boolean;
  /** what `tailscale serve` publishes now: https origin -> target */
  serve: { origin: string; target: string } | null;
  /** 0.25.2: phones (Android, iOS) in the tailnet, so the Phone page can tell when the phone has joined */
  phones: { name: string; os: string; online: boolean }[];
  error: string | null;
}
export interface PhoneAccess { tailscale: TailscaleState; origin: string | null; port: number; platform: string }
export interface Exec { (file: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> }

export const realExec: Exec = (file, args, timeoutMs) => new Promise(resolve => {
  execFile(file, args, { timeout: timeoutMs, maxBuffer: 4 << 20, env: { ...process.env, TS_NO_PROMPT: '1' } }, (err: any, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) + (err && err.killed ? '\n(timed out)' : '') });
  });
});

const CANDIDATES = ['/usr/bin/tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/snap/bin/tailscale'];
const URL_RE = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/;

/** First line of a command's output that says something (Tailscale's errors are short). */
const firstLine = (s: string) => s.split('\n').map(x => x.trim()).find(Boolean) || '';

export class PhoneAccessService {
  constructor(
    private port: number,
    private kv: { get: (k: string) => any; set: (k: string, v: any) => void },
    private exec: Exec = realExec,
    private find: () => string | null = () => CANDIDATES.find(p => existsSync(p)) || null,
    private platform = process.platform,
  ) {}

  private cached: { origin: string | null } | null = null;
  /** Phone origin (https://host.tailnet.ts.net) or null; read once, then kept in memory (only this service writes it). */
  origin(): string | null { if (!this.cached) this.cached = { origin: this.kv.get('phone.origin') || null }; return this.cached.origin; }
  private setOrigin(origin: string | null) { this.kv.set('phone.origin', origin); this.cached = { origin }; }
  host(): string | null { const o = this.origin(); try { return o ? new URL(o).host.toLowerCase() : null; } catch { return null; } }

  async state(): Promise<PhoneAccess> {
    return { tailscale: await this.tailscale(), origin: this.origin(), port: this.port, platform: this.platform };
  }

  async tailscale(): Promise<TailscaleState> {
    const path = this.find();
    const base: TailscaleState = { installed: !!path, path, version: null, backendState: null, running: false, authUrl: null, dnsName: null, tailnet: null, user: null, https: false, serve: null, phones: [], error: null };
    if (!path) return base;
    const st = await this.exec(path, ['status', '--json'], 8000);
    let j: any = null;
    try { j = JSON.parse(st.stdout); } catch { base.error = firstLine(st.stderr) || firstLine(st.stdout) || 'tailscale status did not answer'; return base; }
    base.version = j.Version ? String(j.Version).split('-')[0] : null;
    base.backendState = j.BackendState || null;
    base.running = j.BackendState === 'Running';
    base.authUrl = j.AuthURL || null;
    const dns = j.Self?.DNSName ? String(j.Self.DNSName).replace(/\.$/, '') : null;
    base.dnsName = dns;
    base.tailnet = j.CurrentTailnet?.Name || j.MagicDNSSuffix || null;
    const uid = j.Self?.UserID;
    base.user = (uid != null && j.User?.[uid]?.LoginName) || null;
    base.https = Array.isArray(j.CertDomains) && j.CertDomains.length > 0;
    base.phones = Object.values<any>(j.Peer || {})
      .filter(x => /^(android|ios)$/i.test(String(x?.OS || '')))
      .map(x => ({ name: String(x.HostName || String(x.DNSName || '').split('.')[0] || 'phone'), os: String(x.OS).toLowerCase(), online: x.Online === true }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    if (base.running) base.serve = await this.serveStatus(path, dns);
    return base;
  }

  /** Reads `tailscale serve status --json`: the HTTPS origin proxying to this hub, if any. */
  private async serveStatus(path: string, dns: string | null): Promise<{ origin: string; target: string } | null> {
    const r = await this.exec(path, ['serve', 'status', '--json'], 8000);
    let j: any;
    try { j = JSON.parse(r.stdout || '{}'); } catch { return null; }
    for (const [hostPort, web] of Object.entries<any>(j.Web || {})) {
      for (const h of Object.values<any>(web?.Handlers || {})) {
        const target = String(h?.Proxy || '');
        if (/^(https?:\/\/)?(127\.0\.0\.1|localhost):\d+\/?$/.test(target) && target.includes(`:${this.port}`)) {
          const [host, p] = hostPort.split(':');
          return { origin: `https://${host}${p && p !== '443' ? ':' + p : ''}`, target };
        }
      }
    }
    void dns;
    return null;
  }

  /** Starts a login when the daemon needs one; returns the URL to open (also when one is already pending). */
  async login(): Promise<{ authUrl: string | null; message: string | null }> {
    const ts = await this.tailscale();
    if (!ts.installed) return { authUrl: null, message: 'Tailscale is not installed on the hub machine.' };
    if (ts.running) return { authUrl: null, message: null };
    if (ts.authUrl) return { authUrl: ts.authUrl, message: null };
    // `tailscale login` prints the URL and waits for the browser; it is cut off after a few seconds, the URL is enough.
    const r = await this.exec(ts.path!, ['login', '--timeout=8s'], 12000);
    const url = (r.stdout + r.stderr).match(URL_RE)?.[0] || (await this.tailscale()).authUrl;
    if (url) return { authUrl: url, message: null };
    return { authUrl: null, message: permissionHint(r.stderr || r.stdout, this.platform) || firstLine(r.stderr) || 'Tailscale did not return a login link.' };
  }

  /** Publishes the hub in the tailnet over HTTPS and remembers the phone origin. */
  async enable(): Promise<{ ok: boolean; origin: string | null; consentUrl: string | null; message: string | null }> {
    const ts = await this.tailscale();
    if (!ts.installed) return { ok: false, origin: null, consentUrl: null, message: 'Tailscale is not installed on the hub machine.' };
    if (!ts.running || !ts.dnsName) return { ok: false, origin: null, consentUrl: null, message: 'Connect the hub to Tailscale first (log in).' };
    if (!ts.serve) {
      const r = await this.exec(ts.path!, ['serve', '--bg', '--yes', `http://127.0.0.1:${this.port}`], 20000);
      const out = r.stdout + '\n' + r.stderr;
      const consent = out.match(URL_RE)?.[0] || null;
      if (r.code !== 0 || consent) {
        if (consent) return { ok: false, origin: null, consentUrl: consent, message: 'Enable HTTPS for your tailnet (one click in the Tailscale admin console), then try again.' };
        return { ok: false, origin: null, consentUrl: null, message: permissionHint(out, this.platform) || firstLine(r.stderr) || 'tailscale serve failed.' };
      }
    }
    const after = await this.tailscale();
    const origin = after.serve?.origin || `https://${after.dnsName}`;
    this.setOrigin(origin);
    return { ok: true, origin, consentUrl: null, message: null };
  }

  /** Stops publishing the hub (only the handler that points at this hub) and forgets the phone origin. */
  async disable(): Promise<{ ok: boolean; message: string | null }> {
    const ts = await this.tailscale();
    this.setOrigin(null);
    if (!ts.installed || !ts.serve) return { ok: true, message: null };
    const port = new URL(ts.serve.origin).port || '443';
    const r = await this.exec(ts.path!, ['serve', `--https=${port}`, 'off'], 15000);
    if (r.code !== 0) return { ok: false, message: permissionHint(r.stderr, this.platform) || firstLine(r.stderr) || 'tailscale serve off failed.' };
    return { ok: true, message: null };
  }
}

/** Tailscale refuses serve/login to a non-root user until that user is the daemon's operator: say how, once. */
export function permissionHint(out: string, platform: string): string | null {
  if (!/access denied|permission denied|must be root|sudo|operator/i.test(out)) return null;
  return platform === 'darwin'
    ? 'Tailscale refused the change. Open the Tailscale app on the hub Mac and allow it, or run once: sudo tailscale set --operator=$USER'
    : 'Tailscale needs permission once. On the hub machine run: sudo tailscale set --operator=$USER  (then try again here)';
}
