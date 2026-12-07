// 0.17.1: Claude Code login of every machine. The hub asks each agent (`claude.auth` = `claude auth status --json`
// without CLAUDE_CODE_OAUTH_TOKEN, as Longhall sessions run Claude) when it comes online and every hour, shows it in
// the machine tree (panel warning) and notifies once when the login ends within WARN_DAYS or has ended. A routine asks
// right before it would start its session (gate): a logged-out machine gives the run "auth_expired" instead of a
// session that waits for /login until the routine's timeout.
import type { Hub, MachineState } from './hub.mjs';
import type { Notifier } from './notify.mjs';

export const WARN_DAYS = 7;
const POLL_MS = 60 * 60e3;

export interface ClaudeAuthStatus { loggedIn: boolean | null; expiresAt: string | null; email: string | null; method: string | null; subscription: string | null; checkedAt: string; error: string | null }

/** What the panel shows for a machine: ok, ending soon, logged out (or past the end), or unknown. */
export interface ClaudeAuthView {
  state: 'ok' | 'expiring' | 'expired' | 'unknown';
  loggedIn: boolean | null; expiresAt: string | null; daysLeft: number | null; email: string | null; checkedAt: string; error: string | null;
}

export function authView(st: ClaudeAuthStatus, nowMs = Date.now()): ClaudeAuthView {
  const end = st.expiresAt ? Date.parse(st.expiresAt) : NaN;
  const daysLeft = Number.isFinite(end) ? (end - nowMs) / 86400e3 : null;
  const state: ClaudeAuthView['state'] = st.loggedIn === false || (daysLeft !== null && daysLeft <= 0) ? 'expired'
    : st.loggedIn === null ? 'unknown'
    : daysLeft !== null && daysLeft < WARN_DAYS ? 'expiring' : 'ok';
  return { state, loggedIn: st.loggedIn, expiresAt: st.expiresAt, daysLeft: daysLeft === null ? null : Math.round(daysLeft * 10) / 10, email: st.email, checkedAt: st.checkedAt, error: st.error };
}

const fmt = (iso: string) => iso.replace('T', ' ').slice(0, 16) + ' UTC';

/** Why a routine must not start a session on this machine (null = it may). */
export function gateReason(machine: string, v: ClaudeAuthView): string | null {
  if (v.state !== 'expired') return null;
  const what = v.loggedIn === false ? `Claude Code on ${machine} is not logged in${v.error ? ` (${v.error})` : ''}` : `the Claude Code login on ${machine} ended ${fmt(v.expiresAt!)}`;
  return `${what} - log in again on ${machine} (claude, then /login); the session was not started`;
}

export class ClaudeAuthService {
  private timer: NodeJS.Timeout | null = null;
  log: (m: string) => void = () => {};

  constructor(private hub: Hub, private notifier: Notifier | null, private pollMs = POLL_MS) {}

  start() {
    this.hub.on('online', (name: string) => { this.check(name).catch(() => {}); });
    this.timer = setInterval(() => this.checkAll().catch(() => {}), this.pollMs);
    this.timer.unref?.();
    // machines already online when the service starts
    setTimeout(() => this.checkAll().catch(() => {}), 2000).unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  supported(m: MachineState | undefined): boolean {
    return !!m && m.conn.status === 'online' && (m.conn.info?.features || []).includes('claude-auth');
  }

  async checkAll() {
    for (const m of this.hub.machines.values()) if (this.supported(m)) await this.check(m.def.name).catch(e => this.log(`claude auth ${m.def.name}: ${e.message}`));
  }

  /** Asks the machine's agent (fresh = no answer older than 15 s), stores the view on the machine, notifies. */
  async check(name: string, fresh = false): Promise<ClaudeAuthView | null> {
    const m = this.hub.machines.get(name);
    if (!this.supported(m)) return null;
    const st: ClaudeAuthStatus = await this.hub.call({ actor: 'longhall' }, name, 'claude.auth', { fresh });
    const v = authView(st);
    this.hub.setClaudeAuth(name, v);
    this.notifyFor(name, v);
    return v;
  }

  private notifyFor(name: string, v: ClaudeAuthView) {
    if (!this.notifier) return;
    if (v.state === 'expired') {
      // once per login that ended (its end date), or per day when Claude Code gives no date
      const key = `claude-auth:${name}:expired:${v.expiresAt || v.checkedAt.slice(0, 10)}`;
      this.notifier.notify({ kind: 'failure', key, title: `Claude Code on ${name} is logged out`, body: `Routines on ${name} do not start until you log in again there: claude, then /login.${v.error ? ` (${v.error})` : ''}`, url: '#/' });
    } else if (v.state === 'expiring' && v.expiresAt) {
      const days = Math.max(0, Math.floor(v.daysLeft || 0));
      this.notifier.notify({ kind: 'failure', key: `claude-auth:${name}:expiring:${v.expiresAt}`, title: `Claude Code login on ${name} ends in ${days === 0 ? 'less than a day' : days === 1 ? '1 day' : `${days} days`}`,
        body: `The login ends ${fmt(v.expiresAt)}. Log in again on ${name} before then (claude, then /login), or routines there stop starting.`, url: '#/' });
    }
  }

  /**
   * Before a routine starts its session: null = start it; a reason = the machine is logged out. An agent without the
   * check, an unknown answer or a failed call never blocks a run (the routine's timeout still guards it).
   */
  async gate(name: string): Promise<string | null> {
    try {
      const v = await this.check(name, true);
      return v ? gateReason(name, v) : null;
    } catch (e: any) { this.log(`claude auth ${name}: ${e.message}`); return null; }
  }
}
