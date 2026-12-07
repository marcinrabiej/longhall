import { sessionWaiting } from '../sessionPresentation.ts';
import type { MachineNode } from '../types';
export interface Device { id: string; name: string; scopes: string[]; createdAt: number; expiresAt: number; lastUsedAt: number | null; revokedAt: number | null }
// Older Android WebViews treat custom schemes as opaque URLs. Parse the authority
// through HTTPS so the native link behaves consistently across WebView versions.
function nativeLink(input: string): URL {
  if (!input.startsWith('longhall://pair?')) throw new Error('Use a Longhall pairing link from your hub.');
  const url = new URL(input.replace(/^longhall:/, 'https:'));
  if (url.hostname !== 'pair' || url.pathname !== '/' || url.username || url.password || url.port || url.hash) throw new Error('Use a Longhall pairing link from your hub.');
  return url;
}
export function pairingCode(input: string, origin: string): string {
  let code = input.trim();
  if (code.startsWith('longhall:') || /^https?:/.test(code)) {
    const native = code.startsWith('longhall:');
    const url = native ? nativeLink(code) : new URL(code);
    if (native) {
      if (url.searchParams.get('url') !== origin) throw new Error('Open the pairing page on the hub shown in this link.');
      code = url.searchParams.get('code') || '';
    } else {
      if (url.origin !== origin || url.pathname !== '/pair') throw new Error('Open the pairing page on the hub shown in this link.');
      code = new URLSearchParams(url.hash.slice(1)).get('code') || '';
    }
  }
  if (!/^[\w-]{43}$/.test(code)) throw new Error('Paste a valid pairing link or code from Phone in the panel.');
  return code;
}
export function sessionsOf(tree: MachineNode[]) {
  return tree.flatMap(m => m.dirs.flatMap(d => d.sessions.map(session => ({ machine: m.name, online: m.status === 'online' && !m.stale, session }))));
}
export function waitingOf(tree: MachineNode[]) {
  const requests = tree.flatMap(m => m.permissions.map(req => ({ machine: m.name, online: m.status === 'online' && !m.stale, req })));
  const dialogs = sessionsOf(tree).filter(x => x.session.dialog && !requests.some(r => r.machine === x.machine && r.req.sessionId === x.session.sessionId));
  const forms = sessionsOf(tree).filter(x => x.online && sessionWaiting(x.session).forms > 0);
  return { requests, dialogs, forms, count: requests.length + dialogs.length + forms.length };
}

/** Native pairing accepts any explicitly shown private HTTPS hub, never remote WebView navigation. */
export function nativePairing(input: string, hub: string): { hubUrl: string; code: string } {
  let code = input.trim(), origin = hub.trim();
  if (code.startsWith('longhall:') || /^https?:/.test(code)) {
    const native = code.startsWith('longhall:');
    const link = native ? nativeLink(code) : new URL(code);
    if (native) { origin = link.searchParams.get('url') || ''; code = link.searchParams.get('code') || ''; }
    else if (link.protocol === 'https:' && link.pathname === '/pair' && !link.username && !link.password) { origin = link.origin; code = new URLSearchParams(link.hash.slice(1)).get('code') || ''; }
    else throw new Error('Use a Longhall pairing link from your hub.');
  }
  const u = new URL(origin);
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash || u.port === '0') throw new Error('Use the private HTTPS hub origin, without a path or credentials.');
  if (!/^[\w-]{43}$/.test(code)) throw new Error('Paste a valid pairing link or code.');
  return { hubUrl: u.origin, code };
}
