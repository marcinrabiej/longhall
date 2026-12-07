// Node-local secret store (0.12.0) for ${secret:NAME} placeholders in the armory canon (MCP servers).
//
// File: $LONGHALL_SECRETS_FILE, else <Longhall config dir>/secrets.env (~/.config/longhall/secrets.env), mode 0600.
// One `NAME=value` per line; `#` comments and blank lines are kept; a value with spaces, quotes, `#` or newlines is
// written as a JSON string ("..."). Values are read only on the node, at plan / apply time, and never leave it: RPC
// results carry names and states only. A file readable by group or others is refused (like ssh keys).
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWrite, readText } from './fsops.mjs';
import { SECRET_NAME_RE } from './mcpcanon.mjs';

export interface SecretStore { path: string; exists: boolean; ok: boolean; error?: string; values: Record<string, string> }

export function parseSecrets(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (v.startsWith('"')) { try { v = JSON.parse(v); } catch { v = v.slice(1, v.endsWith('"') ? -1 : undefined); } }
    else if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

export function readSecrets(path: string): SecretStore {
  if (!existsSync(path)) return { path, exists: false, ok: true, values: {} };
  try {
    const mode = statSync(path).mode & 0o777;
    if (mode & 0o077) return { path, exists: true, ok: false, error: `${path} is readable by other users (mode ${mode.toString(8)}) - run chmod 600 ${path}`, values: {} };
  } catch (e: any) { return { path, exists: true, ok: false, error: e.message, values: {} }; }
  const t = readText(path);
  if (t === null) return { path, exists: true, ok: false, error: `cannot read ${path}`, values: {} };
  return { path, exists: true, ok: true, values: parseSecrets(t) };
}

const encode = (v: string) => (/^[A-Za-z0-9_./:@%+,=~-]*$/.test(v) ? v : JSON.stringify(v));

/** Adds or replaces secrets, keeping every other line (comments included). Writes with mode 0600. */
export function writeSecrets(path: string, set: Record<string, string>) {
  for (const n of Object.keys(set)) if (!SECRET_NAME_RE.test(n)) throw new Error(`secret name ${n}: upper-case letters, digits and _`);
  const cur = readText(path);
  const lines = cur === null ? ['# Longhall node-local secrets for ${secret:NAME} in the armory. Never commit this file. chmod 600.'] : cur.replace(/\n$/, '').split('\n');
  const left = new Map(Object.entries(set));
  const out = lines.map(l => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m && left.has(m[1])) { const v = left.get(m[1])!; left.delete(m[1]); return `${m[1]}=${encode(v)}`; }
    return l;
  });
  for (const [n, v] of left) out.push(`${n}=${encode(v)}`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  atomicWrite(path, out.join('\n') + '\n', 0o600);
}

/**
 * Name for a value moved into the store: reuse a name that already holds exactly this value; otherwise the proposed
 * name, or the first free <name>_2, <name>_3 ... when the proposed one holds a different value.
 */
export function nameForValue(store: Record<string, string>, pending: Record<string, string>, proposed: string, value: string): { name: string; status: 'existing' | 'new' | 'renamed' } {
  for (const [n, v] of Object.entries({ ...store, ...pending })) if (v === value) return { name: n, status: store[n] === value ? 'existing' : 'new' };
  if (store[proposed] === undefined && pending[proposed] === undefined) return { name: proposed, status: 'new' };
  for (let i = 2; i < 100; i++) { const n = `${proposed}_${i}`.slice(0, 100); if (store[n] === undefined && pending[n] === undefined) return { name: n, status: 'renamed' }; }
  throw new Error(`no free secret name for ${proposed}`);
}
