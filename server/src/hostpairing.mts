// Host grants reuse the device code store, but produce separately scoped MCP
// service tokens. This CLI-only adapter is reached through authenticated SSH;
// device tokens never authorize provisioning and no public exchange route exists.
import { createHash } from 'node:crypto';
import type { Db } from './db.mjs';
import { PairingCodes } from './devices.mjs';

export interface HostGrant { name: string; installId: string; mcp: boolean }
export const hostTokenName = (id: string) => 'wizard-' + createHash('sha256').update(id).digest('hex').slice(0, 12);
function identity(body: any) {
  if (!/^[a-z0-9][a-z0-9_-]{1,30}$/.test(body?.name || '') || !/^[a-f0-9-]{36}$/.test(body?.installId || '')) throw new Error('Invalid host name or installation identity');
}

export class HostPairing {
  codes: PairingCodes;
  constructor(private db: Db) { this.codes = new PairingCodes(db); }

  issue(body: HostGrant, actor = 'cli', now = Date.now()) {
    identity(body);
    if (typeof body.mcp !== 'boolean') throw new Error('mcp must explicitly be true or false');
    const grant: HostGrant = { name: body.name, installId: body.installId, mcp: body.mcp };
    const result = this.codes.issue('host', grant, now);
    this.db.audit({ actor, machine: grant.name, method: 'host.pairing.issue', params: { installId: grant.installId, mcp: grant.mcp }, ok: true });
    return result;
  }

  exchange(body: { code: string; name: string; installId: string }, actor = 'cli', now = Date.now()) {
    identity(body);
    if (typeof body.code !== 'string' || !/^[\w-]{43}$/.test(body.code)) throw new Error('Host pairing code is invalid, expired or already used');
    this.db.db.exec('begin immediate');
    try {
      const grant: HostGrant | null = this.codes.consume('host', body.code, now);
      if (!grant) throw new Error('Host pairing code is invalid, expired or already used');
      if (grant.name !== body.name || grant.installId !== body.installId) throw new Error('Host pairing code belongs to another installation');
      identity(grant);
      if (typeof grant.mcp !== 'boolean') throw new Error('Invalid host grant');
      // Permissions come exclusively from the issuer's grant, never exchange input.
      const scopes = grant.mcp ? ['read', 'sessions', 'orders', 'propose'] : ['read'];
      const tokenName = hostTokenName(grant.installId);
      const token = this.db.createServiceToken(tokenName, scopes);
      this.db.audit({ actor, machine: grant.name, method: 'host.pairing.exchange', params: { installId: grant.installId, tokenName, scopes }, ok: true });
      this.db.db.exec('commit');
      return { token, tokenName, scopes };
    } catch (e) { this.db.db.exec('rollback'); throw e; }
  }
}

/** Codes travel on stdin/stdout, never argv, shell history, error text or audit. */
export async function hostPairingCommand(db: Db, action: string | undefined) {
  if (!['issue', 'exchange'].includes(action || '')) throw new Error('usage: server.mjs host-pairing issue|exchange < private-request.json');
  let text = '';
  for await (const chunk of process.stdin) {
    text += chunk;
    if (Buffer.byteLength(text) > 16384) throw new Error('Host pairing request is too large');
  }
  let body;
  try { body = JSON.parse(text); } catch { throw new Error('Host pairing request must be JSON'); }
  const service = new HostPairing(db);
  process.stdout.write(JSON.stringify(action === 'issue' ? service.issue(body) : service.exchange(body)) + '\n');
}
