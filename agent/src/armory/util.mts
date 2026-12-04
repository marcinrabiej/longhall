// Small pure helpers shared by the agent (node side of the armory) and the server (armory service).
// No node:fs here - everything is testable in memory.
import { createHash } from 'node:crypto';

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** Deep equality of JSON values (key order ignored for objects, significant for arrays). */
export function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/** JSON with sorted object keys (stable identity of a value, e.g. for hashing hook entries). */
export function stableStringify(v: any): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

export const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

/** Expands a leading ~ against the given home directory. */
export function expandHomeWith(home: string, p: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return home.replace(/\/+$/, '') + '/' + p.slice(2);
  return p;
}

/** Replaces the home prefix with ~ (for display). */
export function homeShort(home: string, p: string): string {
  const h = home.replace(/\/+$/, '');
  return p === h ? '~' : p.startsWith(h + '/') ? '~' + p.slice(h.length) : p;
}

/** Simple YAML frontmatter: `key: value` pairs (one line each), quotes stripped. Multi-line values are folded. */
export function frontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const data: Record<string, string> = {};
  let last: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      let v = kv[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      data[kv[1]] = v === '|' || v === '>' ? '' : v;
      last = kv[1];
    } else if (last && /^\s+\S/.test(line)) data[last] = (data[last] ? data[last] + ' ' : '') + line.trim();
  }
  return data;
}

/** Names for armories, skills, fragments, teams: letters, digits, . _ - (starting with a letter or digit). */
export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export function validName(s: unknown): s is string { return typeof s === 'string' && NAME_RE.test(s) && !s.includes('..'); }

/** Detects the indentation of a JSON text (2 spaces by default). */
export function detectIndent(text: string): string | number {
  const m = /^([ \t]+)"/m.exec(text);
  if (!m) return 2;
  return m[1].includes('\t') ? '\t' : m[1].length;
}

/** Serializes JSON the way the file had it: same indentation, trailing newline kept (added for new files). */
export function serializeJson(v: any, original: string | null): string {
  const indent = original ? detectIndent(original) : 2;
  const nl = original === null || original.endsWith('\n') ? '\n' : '';
  return JSON.stringify(v, null, indent) + nl;
}

export const nowIso = () => new Date().toISOString();
