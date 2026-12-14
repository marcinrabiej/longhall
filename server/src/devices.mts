// Device credentials are independent of panel sessions and service tokens.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from './db.mjs';
import { HttpError } from './hub.mjs';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const PAIR_TTL = 5 * 60_000;
export const DEVICE_TTL = 30 * 86400_000;
export const DEVICE_COOKIE = 'longhall_device';
/** 0.26.23: last_used_at resolution */
export const LAST_USED_EVERY_MS = 60_000;
export type DeviceScope = 'read' | 'message' | 'respond';
export interface Device { id: string; name: string; scopes: DeviceScope[]; createdAt: number; expiresAt: number; lastUsedAt: number | null; revokedAt: number | null }

/** Shared, purpose-bound single-use codes. Host enrollment can use purpose=host without consuming device codes. */
export class PairingCodes {
  constructor(private db: Db) {
    db.db.exec(`create table if not exists pairing_codes (
      code_hash text primary key, purpose text not null, payload text not null, expires_at integer not null
    )`);
  }
  issue(purpose: 'device' | 'host', payload: unknown, now = Date.now()) {
    this.db.db.prepare('delete from pairing_codes where expires_at <= ?').run(now);
    const code = randomBytes(32).toString('base64url');
    const expiresAt = now + PAIR_TTL;
    this.db.db.prepare('insert into pairing_codes values (?,?,?,?)').run(hash(code), purpose, JSON.stringify(payload), expiresAt);
    return { code, expiresAt };
  }
  consume(purpose: 'device' | 'host', code: string, now = Date.now()): any | null {
    const r = this.db.db.prepare('delete from pairing_codes where code_hash = ? and purpose = ? and expires_at > ? returning payload').get(hash(code), purpose, now) as any;
    return r ? JSON.parse(r.payload) : null;
  }
}

export class Devices {
  codes: PairingCodes;
  private attempts = new Map<string, { count: number; until: number }>();
  /** 0.26.23: when this process last wrote a device's last_used_at */
  private usedWrites = new Map<string, number>();
  constructor(private db: Db) {
    this.codes = new PairingCodes(db);
    db.db.exec(`create table if not exists devices (
      id text primary key, name text not null, token_hash text not null unique, scopes text not null,
      created_at integer not null, expires_at integer not null, last_used_at integer, revoked_at integer
    )`);
  }
  issue(readonly: boolean, actor: string) {
    const scopes: DeviceScope[] = readonly ? ['read'] : ['read', 'message', 'respond'];
    const result = this.codes.issue('device', { scopes });
    this.db.audit({ actor, method: 'devices.pairing.create', params: { scopes }, ok: true });
    return { ...result, scopes };
  }
  /** Direct peer plus a global ceiling; never trust client-supplied X-Forwarded-For. */
  limit(peer: string, now = Date.now()) {
    for (const [k, v] of this.attempts) if (v.until <= now) this.attempts.delete(k);
    for (const [key, ceiling] of [['global', 100], [`peer:${peer}`, 20]] as const) {
      const v = this.attempts.get(key) || { count: 0, until: now + 60_000 };
      v.count++; this.attempts.set(key, v);
      if (v.count > ceiling) throw new HttpError(429, 'RATE_LIMIT', 'Too many pairing attempts. Try again in one minute.');
    }
  }
  exchange(body: any, now = Date.now()) {
    if (typeof body?.code !== 'string' || !/^[\w-]{43}$/.test(body.code)) throw new HttpError(400, 'PAIR_INVALID', 'Pairing code is invalid, expired or already used.');
    if (typeof body?.name !== 'string' || !body.name.trim() || body.name.length > 80 || /[\x00-\x1f\x7f]/.test(body.name)) throw new HttpError(400, 'PARAMS', 'Device name must contain 1–80 printable characters.');
    this.db.db.exec('begin immediate');
    try {
      const grant = this.codes.consume('device', body.code, now);
      if (!grant) throw new HttpError(400, 'PAIR_INVALID', 'Pairing code is invalid, expired or already used.');
      const token = 'lhd_' + randomBytes(32).toString('base64url');
      const device: Device = { id: randomUUID(), name: body.name.trim(), scopes: grant.scopes, createdAt: now, expiresAt: now + DEVICE_TTL, lastUsedAt: null, revokedAt: null };
      this.db.db.prepare('insert into devices values (?,?,?,?,?,?,null,null)').run(device.id, device.name, hash(token), JSON.stringify(device.scopes), now, device.expiresAt);
      this.db.audit({ actor: `device:${device.id}`, method: 'devices.pair', params: { name: device.name, scopes: device.scopes }, ok: true });
      this.db.db.exec('commit');
      return { token, device };
    } catch (e) { this.db.db.exec('rollback'); throw e; }
  }
  private view(r: any): Device { return { id: r.id, name: r.name, scopes: JSON.parse(r.scopes), createdAt: r.created_at, expiresAt: r.expires_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at }; }
  authenticate(token: string, now = Date.now()): Device | null {
    if (!token.startsWith('lhd_')) return null;
    const r = this.db.db.prepare('select * from devices where token_hash = ? and revoked_at is null and expires_at > ?').get(hash(token), now);
    if (!r) return null;
    const device = this.view(r);
    // 0.26.23: the phone polls every few seconds - last_used_at (the panel's "Last used", nothing else) is written at
    // most once a minute per device, the first request after a start always writes; expiry is expires_at, not this
    const wrote = this.usedWrites.get(device.id);
    if (wrote === undefined || now - wrote >= LAST_USED_EVERY_MS || now < wrote) {
      this.db.db.prepare('update devices set last_used_at = ? where id = ?').run(now, device.id);
      this.usedWrites.set(device.id, now);
    }
    return device;
  }
  /** 0.26.23: a device authenticated earlier in this request is still connected (revoked or expired meanwhile = false). Read only. */
  stillValid(id: string, now = Date.now()): boolean {
    return !!this.db.db.prepare('select 1 from devices where id = ? and revoked_at is null and expires_at > ?').get(id, now);
  }
  list(): Device[] { return this.db.db.prepare('select * from devices order by created_at desc').all().map(r => this.view(r)); }
  revoke(id: string, actor: string) {
    const changed = this.db.db.prepare('update devices set revoked_at = ? where id = ? and revoked_at is null').run(Date.now(), id).changes;
    if (changed) this.db.audit({ actor, method: 'devices.disconnect', params: { id }, ok: true });
    return { ok: true };
  }
}

/** Fail closed: new panel routes never become available to devices implicitly. */
export function deviceScope(method: string, route: string): DeviceScope | null {
  if (method === 'GET' && ['/api/devices/attention', '/api/me', '/api/tree', '/api/permissions', '/api/notifications', '/api/devices/me', '/api/settings/display', '/api/settings/coordinator', '/api/pins',
    '/api/machines/:m/sessions/:sid', '/api/machines/:m/sessions/:sid/history', '/api/machines/:m/sessions/:sid/dialog', '/api/machines/:m/sessions/:sid/inbox',
    // 0.26.10: thumbnails of images uploaded to the session (the route allows a device only those)
    '/api/machines/:m/sessions/:sid/image',
    // 0.26.12: the session menu shows the panel's usage tiles; Settings shows every provider's plan limits
    '/api/machines/:m/sessions/:sid/usage', '/api/limits/all'].includes(route)) return 'read';
  // 0.25.8: a message waiting in the session inbox can be withdrawn from the phone (only one this device sent)
  if (method === 'POST' && route === '/api/inbox/:id/cancel') return 'message';
  // 0.25.4: images pasted on the phone are uploaded to the session's machine first, like the panel's
  if (method === 'POST' && (route === '/api/machines/:m/sessions/:sid/send' || route === '/api/machines/:m/sessions/:sid/upload')) return 'message';
  // 0.25.2: Antigravity permission dialogs too (confirmed on the device like every response)
  if (method === 'POST' && ['/api/machines/:m/permissions/:id/respond', '/api/machines/:m/sessions/:sid/dialog', '/api/machines/:m/sessions/:sid/agy-decision'].includes(route)) return 'respond';
  // 0.26.11 (owner decision 5.12): restart and /clear from the session menu; 0.26.12 (owner, 6.12): close too
  if (method === 'POST' && ['/api/machines/:m/sessions/:sid/restart', '/api/machines/:m/sessions/:sid/clear', '/api/machines/:m/sessions/:sid/kill'].includes(route)) return 'respond';
  if (method === 'POST' && (route === '/api/devices/disconnect' || route === '/api/seen')) return 'read';
  return null;
}

export function pairingLinks(publicUrl: string, code: string) {
  const u = new URL(publicUrl);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || u.pathname !== '/') throw new HttpError(400, 'PUBLIC_URL', 'Configure publicUrl as the reachable hub origin (HTTPS recommended).');
  return { hubUrl: u.origin, webUrl: `${u.origin}/pair#code=${encodeURIComponent(code)}`,
    appUrl: `longhall://pair?${new URLSearchParams({ url: u.origin, code })}` };
}
