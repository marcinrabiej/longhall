// Notifications: the one place that turns Longhall events into notifications - stored in the database (deduplicated by
// key), a WebSocket `notify` event for the panel (browser Notification API, counter in the tab title) and external
// sinks. The only sink: ntfy (JSON webhook), DISABLED without a configured topic.
// Events: permission request waiting > 30 s, order -> review, order or routine failure, weekly limit > 80%.
import { sessionWaiting } from '../../shared/session.mjs';
import type { Db } from './db.mjs';

// 0.25.0: done = a session finished its turn and waits for the next message (Claude, Codex, Antigravity)
export type NoticeKind = 'permission' | 'review' | 'failure' | 'limit' | 'proposal' | 'done';
export interface Notice { kind: NoticeKind; key: string; title: string; body?: string; url?: string; data?: any }
export interface StoredNotice { id: number; at: string; kind: string; key: string; title: string; body: string | null; url: string | null }

export interface NotifySink { name: string; send(n: StoredNotice): Promise<void> }

export interface NtfyConfig {
  /** ntfy topic; null/missing = sink disabled (default) */
  topic?: string | null;
  /** ntfy server (default https://ntfy.sh) */
  server?: string;
  /** access token (Bearer) for protected topics */
  token?: string | null;
  /** which kinds to send (default all) */
  kinds?: NoticeKind[];
  /** base of the "Click" link (panel URL, e.g. http://localhost:8740) */
  clickBase?: string | null;
}

export interface NotifyConfig { ntfy?: NtfyConfig | null }

const TAGS: Record<string, string> = { permission: 'lock', review: 'white_check_mark', failure: 'warning', limit: 'chart_with_upwards_trend', proposal: 'memo', done: 'speech_balloon' };

/** ntfy via JSON publishing (POST to the server URL; UTF-8 titles without header encoding). */
export class NtfySink implements NotifySink {
  name = 'ntfy';
  constructor(private c: NtfyConfig, private fetchImpl: typeof fetch = fetch) {}
  enabled() { return !!this.c.topic; }
  async send(n: StoredNotice) {
    if (!this.c.topic) return;
    // 0.25.0: "finished" notices are frequent; ntfy gets them only when listed in kinds explicitly
    if (this.c.kinds ? !this.c.kinds.includes(n.kind as NoticeKind) : n.kind === 'done') return;
    const body: any = { topic: this.c.topic, title: n.title, message: n.body || n.title, tags: [TAGS[n.kind] || 'bell'], priority: n.kind === 'permission' || n.kind === 'failure' ? 4 : 3 };
    if (this.c.clickBase && n.url) body.click = this.c.clickBase.replace(/\/+$/, '') + '/' + n.url.replace(/^\/?/, '');
    const r = await this.fetchImpl((this.c.server || 'https://ntfy.sh').replace(/\/+$/, '') + '/', {
      method: 'POST', headers: { 'content-type': 'application/json', ...(this.c.token ? { authorization: `Bearer ${this.c.token}` } : {}) }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`ntfy HTTP ${r.status}`);
  }
}

export class Notifier {
  sinks: NotifySink[] = [];
  constructor(private db: Db, private emit: (ev: any) => void, cfg: NotifyConfig = {}, private log: (m: string) => void = () => {}) {
    const n = new NtfySink(cfg.ntfy || {});
    if (n.enabled()) this.sinks.push(n);
  }

  /** Stores and dispatches; the same key a second time does nothing (returns null). */
  notify(n: Notice): StoredNotice | null {
    const s = this.db.addNotification(n);
    if (!s) return null;
    this.emit({ type: 'notify', notice: s });
    for (const sink of this.sinks) {
      sink.send(s).then(() => this.db.markNotificationSent(s.id, `${sink.name}: ok`), e => { this.db.markNotificationSent(s.id, `${sink.name}: ${e.message}`); this.log(`notification ${sink.name}: ${e.message}`); });
    }
    return s;
  }

  list(limit = 50) { return this.db.notifications(limit); }
  /** 0.25.0: notices newer than id (oldest first) for the phone's live connection; the newest id is the cursor. */
  since(after: number, limit = 20): { notices: StoredNotice[]; cursor: number } {
    const all = this.db.notifications(200);
    const cursor = all.reduce((m, n) => Math.max(m, n.id), 0);
    return { notices: all.filter(n => n.id > after).sort((a, b) => a.id - b.id).slice(-limit), cursor };
  }
}

/** Permission requests waiting longer than ageSec (called periodically with the requests of all machines). */
export function stalePermissions<T extends { createdAt: string }>(perms: T[], nowMs: number, ageSec = 30): T[] {
  return perms.filter(p => nowMs - Date.parse(p.createdAt) >= ageSec * 1000);
}

/** A form or terminal dialog can wait for input without a pending permission RPC. */
export function waitingFormNotices(machines: { name: string; sessions: any[]; permissions: { sessionId?: string | null }[] }[], observed: Map<string, { since: number; notified: boolean }>, now: number): Notice[] {
  const active = new Set<string>();
  const notices: Notice[] = [];
  for (const m of machines) {
    const permissions = new Set(m.permissions.map(p => p.sessionId));
    for (const s of m.sessions) {
      const wait = sessionWaiting({ ...s, pending: Number(permissions.has(s.sessionId)) });
      const ids: string[] = wait.forms ? (s.openFormIds || []).map((id: string) => 'form:' + id) : [];
      if (wait.dialog && s.dialog.id && ['question', 'permission', 'plan', 'trust'].includes(s.dialog.kind)) ids.push('dialog:' + (s.dialog.baseId || s.dialog.id));
      for (const id of ids) {
        const key = JSON.stringify([m.name, s.sessionId, id]);
        active.add(key);
        let seen = observed.get(key);
        if (!seen) { seen = { since: now, notified: false }; observed.set(key, seen); }
        if (seen.notified || now - seen.since < 30000) continue;
        seen.notified = true;
        notices.push({ kind: 'permission', key: 'waiting:' + key, title: 'Session waiting for your answer', body: `${s.name || s.sessionId.slice(0, 8)} (${m.name})`, url: `#/s/${encodeURIComponent(m.name)}/${encodeURIComponent(s.sessionId)}` });
      }
    }
  }
  for (const key of observed.keys()) if (!active.has(key)) observed.delete(key);
  return notices;
}
