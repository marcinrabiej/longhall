// MCP servers in the armory canon (0.12.0) and their translation into each tool's own config format. Pure (no fs):
// used by the server (desired state) and the agent (adoption, drift, display).
//
// Canon: mcp/<name>.json = ONE Claude Code `.mcp.json` server object
//   stdio: {"type": "stdio", "command": "npx", "args": [...], "env": {...}}
//   http:  {"type": "http", "url": "https://...", "headers": {...}}       (sse: "type": "sse")
// Values may reference `${secret:NAME}` (resolved on the node from its local secret store, never in the armory),
// `${env:NAME}` (the node's environment) and a leading `~/` (the node's home).
// Optional metadata: mcp/<name>.longhall.json = {"tools": {"only"|"except": [...]}, "overrides": {"<tool>": {...}}}
// - overrides are merged into the translated object of that tool (e.g. Codex `startup_timeout_sec`, per-tool approval
// settings under `tools.<tool>`; Antigravity `disabledTools`).
import { stableStringify, clone, deepEqual } from './util.mjs';
import { looksSecretKey, looksSecretValue, redactString, REDACTED } from './redact.mjs';

/** Does the redaction find a credential inside the text (URL normalization alone does not count)? */
export const hasCredential = (v: string) => redactString(v).includes(REDACTED);

export const PLACEHOLDER_RE = /\$\{(secret|env):([A-Za-z_][A-Za-z0-9_]*)\}/g;
export const SECRET_NAME_RE = /^[A-Z_][A-Z0-9_]{0,99}$/;

export interface McpCanon { name: string; server: any; meta: any; errors: string[] }

/** Validates a canon server object; literal credentials are refused (they belong in the node's secret store). */
export function validateCanon(name: string, server: any): string[] {
  const errs: string[] = [];
  if (!server || typeof server !== 'object' || Array.isArray(server)) return [`mcp/${name}.json: a server must be a JSON object (one .mcp.json server entry)`];
  if (server.mcpServers) errs.push(`mcp/${name}.json: put ONE server object in the file (without the "mcpServers" wrapper)`);
  const type = server.type || (server.url ? 'http' : 'stdio');
  if (!['stdio', 'http', 'sse'].includes(type)) errs.push(`mcp/${name}.json: type must be stdio, http or sse`);
  if (type === 'stdio' && typeof server.command !== 'string') errs.push(`mcp/${name}.json: a stdio server needs "command"`);
  if (type !== 'stdio' && typeof server.url !== 'string') errs.push(`mcp/${name}.json: an ${type} server needs "url"`);
  if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((a: any) => typeof a !== 'string'))) errs.push(`mcp/${name}.json: args must be an array of strings`);
  for (const k of ['env', 'headers']) if (server[k] !== undefined && (!server[k] || typeof server[k] !== 'object' || Array.isArray(server[k]) || Object.values(server[k]).some(v => typeof v !== 'string'))) errs.push(`mcp/${name}.json: ${k} must be an object of strings`);
  for (const l of literalSecrets(server)) errs.push(`mcp/${name}.json: ${l} looks like a credential - store it on the node and reference it as \${secret:NAME}`);
  return errs;
}

/** Places in a canon object that hold a literal credential (not a placeholder). */
export function literalSecrets(server: any): string[] {
  const out: string[] = [];
  const isPh = (v: string) => v.replace(PLACEHOLDER_RE, '').trim() === '' || /^(Bearer|Basic|Token)\s+\$\{secret:[A-Za-z0-9_]+\}$/.test(v);
  for (const [k, v] of Object.entries<any>(server?.env || {})) if (typeof v === 'string' && !isPh(v) && secretEnvValue(k, v)) out.push(`env.${k}`);
  for (const [k, v] of Object.entries<any>(server?.headers || {})) if (typeof v === 'string' && !isPh(v) && v.trim() && !/^(application|text)\//.test(v)) out.push(`headers.${k}`);
  (server?.args || []).forEach((a: any, i: number) => { if (typeof a === 'string' && !isPh(a) && secretArg(server.args, i)) out.push(`args[${i}]`); });
  if (typeof server?.url === 'string' && hasCredential(server.url.replace(PLACEHOLDER_RE, 'x'))) out.push('url');
  return out;
}

/** An env value counts as a secret when its name or its value looks like a credential. */
export function secretEnvValue(key: string, value: string): boolean {
  if (!value) return false;
  const v = value.replace(PLACEHOLDER_RE, '');
  if (!v.trim()) return false;
  // a file path (e.g. GMAIL_OAUTH_PATH=/Users/me/.gmail/oauth.json) is not a credential itself
  if (/^(~\/|\/)[^\s]*$/.test(v) && !looksSecretValue(v) && !hasCredential(v)) return false;
  return looksSecretKey(key) || /(^|[_-])(KEY|PAT|PASS|PWD|DSN|CREDENTIALS?)$/i.test(key) || looksSecretValue(v) || hasCredential(v);
}

/** An argument counts as a secret when it looks like a token, follows a secret-named flag, or is KEY=value with a secret name. */
export function secretArg(args: string[], i: number): boolean {
  const a = String(args[i]).replace(PLACEHOLDER_RE, 'x');
  if (looksSecretValue(a)) return true;
  const prev = i > 0 ? String(args[i - 1]) : '';
  if (/^--?[A-Za-z0-9_-]+$/.test(prev) && looksSecretKey(prev) && !a.startsWith('-')) return true;
  const eq = /^(--?[A-Za-z0-9_-]+|[A-Z][A-Z0-9_]*)=(.+)$/.exec(a);
  if (eq && looksSecretKey(eq[1])) return true;
  return hasCredential(a) && !a.startsWith('/') && !a.startsWith('~');
}

export const serverType = (s: any): 'stdio' | 'http' | 'sse' => (s?.type === 'sse' ? 'sse' : s?.type === 'http' || (!s?.command && s?.url) ? 'http' : 'stdio');

function deepMerge(base: any, over: any): any {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return clone(over);
  const out: any = base && typeof base === 'object' && !Array.isArray(base) ? clone(base) : {};
  for (const [k, v] of Object.entries(over)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge(out[k], v) : clone(v);
  return out;
}

const pruneEmpty = (o: any) => { for (const k of Object.keys(o)) if (o[k] === undefined || (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) && !Object.keys(o[k]).length)) delete o[k]; return o; };

/**
 * Canon -> the tool's own server object (placeholders kept; the node resolves them). null = the tool cannot run this
 * server (with a note). `overrides` = meta.overrides[tool], merged last.
 */
export function translate(tool: string, server: any, meta: any = null): { native: any | null; notes: string[] } {
  const t = serverType(server);
  const over = meta?.overrides?.[tool];
  let native: any;
  if (tool === 'claude') native = clone(server);
  else if (tool === 'codex') {
    if (t === 'sse') return { native: null, notes: ['Codex runs stdio and streamable HTTP MCP servers only - this SSE server is not written to config.toml'] };
    native = t === 'stdio'
      ? pruneEmpty({ command: server.command, args: server.args?.length ? clone(server.args) : undefined, env: server.env && Object.keys(server.env).length ? clone(server.env) : undefined })
      : pruneEmpty({ url: server.url, http_headers: server.headers && Object.keys(server.headers).length ? clone(server.headers) : undefined });
  } else if (tool === 'antigravity') {
    if (t === 'sse') return { native: null, notes: ['Antigravity supports stdio and streamable HTTP MCP servers only (no SSE) - not written to mcp_config.json'] };
    native = t === 'stdio'
      ? pruneEmpty({ command: server.command, args: server.args?.length ? clone(server.args) : undefined, env: server.env && Object.keys(server.env).length ? clone(server.env) : undefined })
      : pruneEmpty({ serverUrl: server.url, headers: server.headers && Object.keys(server.headers).length ? clone(server.headers) : undefined });
  } else return { native: null, notes: [`unknown tool ${tool}`] };
  if (over && typeof over === 'object') native = deepMerge(native, over);
  return { native, notes: [] };
}

/** Keys of a tool's server object that only that tool knows (they go to meta.overrides[tool] on adoption). */
const CANON_KEYS: Record<string, string[]> = {
  claude: ['type', 'command', 'args', 'env', 'url', 'headers'],
  codex: ['command', 'args', 'env', 'url', 'http_headers'],
  antigravity: ['type', 'command', 'args', 'env', 'serverUrl', 'url', 'headers'],
};

/** A tool's server object -> canon + that tool's overrides (inverse of translate). */
export function toCanon(tool: string, native: any): { server: any; overrides: any } {
  const n = native && typeof native === 'object' ? native : {};
  const overrides: any = {};
  for (const [k, v] of Object.entries(n)) if (!(CANON_KEYS[tool] || []).includes(k)) overrides[k] = clone(v);
  let server: any;
  if (tool === 'claude') { server = {}; for (const k of CANON_KEYS.claude) if (n[k] !== undefined) server[k] = clone(n[k]); }
  else {
    const url = tool === 'codex' ? n.url : (n.serverUrl ?? n.url);
    const headers = tool === 'codex' ? n.http_headers : n.headers;
    server = n.command !== undefined
      ? pruneEmpty({ type: 'stdio', command: n.command, args: Array.isArray(n.args) && n.args.length ? clone(n.args) : undefined, env: n.env && typeof n.env === 'object' && Object.keys(n.env).length ? clone(n.env) : undefined })
      : pruneEmpty({ type: 'http', url, headers: headers && typeof headers === 'object' && Object.keys(headers).length ? clone(headers) : undefined });
  }
  return { server, overrides };
}

/** Comparable form of a canon server: stdio without an explicit type, empty args / env dropped. */
export function canonKey(server: any): string {
  const s = clone(server || {});
  if (!s.type && s.command) s.type = 'stdio';
  if (!s.type && s.url) s.type = 'http';
  for (const k of ['args', 'env', 'headers']) if (s[k] && (Array.isArray(s[k]) ? !s[k].length : !Object.keys(s[k]).length)) delete s[k];
  return stableStringify(s);
}

/**
 * Keys a tool writes into a server object on its own when the user acts in that tool (Codex "always allow" approvals
 * under tools.<tool>, Antigravity's tool toggles). They belong to the user unless the canon sets them: kept on write,
 * left out of drift.
 */
export const USER_KEYS: Record<string, string[]> = { claude: [], codex: ['tools', 'enabled_tools', 'disabled_tools'], antigravity: ['disabled', 'disabledTools', 'enabledTools'] };

/** The part of a tool's current server object Longhall compares with what it wrote: user-owned keys the canon does not set are left out (for Codex `tools`, per tool entry). */
/** Empty args / env / headers are the same as none. */
function dropEmpty(c: any) {
  for (const k of ['args', 'env', 'headers', 'http_headers']) if (c[k] && typeof c[k] === 'object' && (Array.isArray(c[k]) ? !c[k].length : !Object.keys(c[k]).length)) delete c[k];
  return c;
}

export function comparable(tool: string, current: any, desired: any): any {
  if (!current || typeof current !== 'object') return current;
  const c = dropEmpty(clone(current));
  for (const k of USER_KEYS[tool] || []) {
    if (desired?.[k] === undefined) { delete c[k]; continue; }
    if (k === 'tools' && c.tools && typeof c.tools === 'object') for (const t of Object.keys(c.tools)) if (desired.tools?.[t] === undefined) delete c.tools[t];
  }
  if (tool === 'claude' && !c.type && c.command) c.type = 'stdio';
  // Codex and Antigravity do not use `type` (a copied Claude entry may carry it): it is not a difference there
  if (tool !== 'claude' && desired?.type === undefined && ((c.type === 'stdio' && c.command) || (c.type === 'http' && (c.url || c.serverUrl)))) delete c.type;
  return c;
}

export function sameServer(tool: string, current: any, desired: any): boolean {
  const d = desired && typeof desired === 'object' ? dropEmpty(clone(desired)) : desired;
  if (tool === 'claude' && d && !d.type && d.command) d.type = 'stdio';
  return deepEqual(comparable(tool, current, desired), d);
}

/** Desired object to write: the translated one plus the user-owned keys the node already has (and the canon does not set). */
export function withUserKeys(tool: string, current: any, desired: any): any {
  if (!current || typeof current !== 'object') return desired;
  const out = clone(desired);
  for (const k of USER_KEYS[tool] || []) {
    if (current[k] === undefined) continue;
    if (out[k] === undefined) out[k] = clone(current[k]);
    else if (k === 'tools' && typeof out.tools === 'object') for (const [t, v] of Object.entries<any>(current.tools)) if (out.tools[t] === undefined) out.tools[t] = clone(v);
  }
  return out;
}

/** Names of the secrets and env variables a server references. */
export function placeholders(v: any): { secrets: string[]; env: string[] } {
  const secrets = new Set<string>(), env = new Set<string>();
  const walk = (x: any) => {
    if (typeof x === 'string') { for (const m of x.matchAll(PLACEHOLDER_RE)) (m[1] === 'secret' ? secrets : env).add(m[2]); }
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(v);
  return { secrets: [...secrets].sort(), env: [...env].sort() };
}

/**
 * Resolves placeholders and a leading ~/ in every string (node side). Returns the missing secret / env names instead
 * of guessing; the caller skips the server then.
 */
export function resolve(v: any, ctx: { home: string; secrets: Record<string, string>; env: Record<string, string | undefined> }): { value: any; missing: string[] } {
  const missing = new Set<string>();
  const walk = (x: any): any => {
    if (typeof x === 'string') {
      let s = x.replace(PLACEHOLDER_RE, (_m, kind, name) => {
        const val = kind === 'secret' ? ctx.secrets[name] : ctx.env[name];
        if (val === undefined) { missing.add(`${kind}:${name}`); return ''; }
        return val;
      });
      if (s === '~') s = ctx.home;
      else if (s.startsWith('~/')) s = ctx.home.replace(/\/+$/, '') + s.slice(1);
      return s;
    }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return { value: walk(v), missing: [...missing].sort() };
}

/**
 * Display copy of a resolved server object: every resolved secret value is shown as its placeholder again, and any
 * other value that looks like a credential is [redacted]. Safe for previews, logs and the panel.
 */
export function displayServer(v: any, secrets: Record<string, string>, literal: any = null): any {
  const pairs = Object.entries(secrets).filter(([, val]) => typeof val === 'string' && val.length >= 4).sort((a, b) => b[1].length - a[1].length);
  const unresolve = (s: string) => { let out = s; for (const [n, val] of pairs) out = out.split(val).join(`\${secret:${n}}`); return out; };
  const lit = (path: string[]): any => { let cur = literal; for (const p of path) { if (cur === null || cur === undefined || typeof cur !== 'object') return undefined; cur = cur[p]; } return cur; };
  const walk = (x: any, path: string[]): any => {
    if (typeof x === 'string') {
      const u = unresolve(x);
      if (u !== x) return u;
      if (lit(path) === x) return x;
      const key = path[path.length - 1] || '';
      const parent = path[path.length - 2] || '';
      if (['env', 'headers', 'http_headers', 'env_http_headers'].includes(parent)) return secretEnvValue(key, x) || parent !== 'env' ? REDACTED : x;
      if (looksSecretKey(key) || looksSecretValue(x)) return REDACTED;
      return redactString(x);
    }
    if (Array.isArray(x)) {
      return x.map((y, i) => (typeof y === 'string' && unresolve(y) === y && lit([...path, String(i)]) !== y && secretArg(x.map(String), i) ? REDACTED : walk(y, [...path, String(i)])));
    }
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, [...path, k])]));
    return x;
  };
  const out = walk(v, []);
  // belt and braces: no resolved secret value survives anywhere in the display copy
  let txt = JSON.stringify(out);
  for (const [, val] of pairs) if (txt.includes(JSON.stringify(val).slice(1, -1))) txt = txt.split(JSON.stringify(val).slice(1, -1)).join(REDACTED);
  return JSON.parse(txt);
}

/** Secret name for a value moved out of a server on adoption: <SERVER>_<KEY>. */
export function secretName(server: string, part: string): string {
  const s = `${server}_${part}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_+/g, '_');
  return (/^[A-Z_]/.test(s) ? s : `S_${s}`).slice(0, 100);
}

/**
 * Splits a canon object taken from a tool into canon-with-placeholders + the secret values to store on the node.
 * Moved: env values that look like credentials (or whose key is in `secretEnv`, or every env value with `allEnv`),
 * every header value (a "Bearer x" keeps its scheme), arguments that look like tokens, credentials in the URL.
 * The caller supplies `nameFor(part, value)` (store lookup: reuse a name that already holds the value, avoid clashes).
 */
export function extractSecrets(name: string, server: any, opts: { secretEnv?: string[]; allEnv?: boolean; nameFor?: (part: string, value: string) => string } = {}): { server: any; secrets: { name: string; value: string; from: string }[] } {
  const s = clone(server);
  const secrets: { name: string; value: string; from: string }[] = [];
  const take = (part: string, value: string, from: string) => {
    const n = opts.nameFor ? opts.nameFor(part, value) : secretName(name, part);
    const prev = secrets.find(x => x.name === n);
    if (!prev) secrets.push({ name: n, value, from });
    return `\${secret:${n}}`;
  };
  for (const [k, v] of Object.entries<any>(s.env || {})) {
    if (typeof v !== 'string' || /\$\{secret:/.test(v)) continue;
    if (opts.allEnv || opts.secretEnv?.includes(k) || secretEnvValue(k, v)) s.env[k] = take(k, v, `env.${k}`);
  }
  for (const [k, v] of Object.entries<any>(s.headers || {})) {
    if (typeof v !== 'string' || /\$\{secret:/.test(v) || !v.trim()) continue;
    const m = /^(Bearer|Basic|Token)\s+(.+)$/i.exec(v);
    s.headers[k] = m ? `${m[1]} ${take(`HEADER_${k}`, m[2], `headers.${k}`)}` : take(`HEADER_${k}`, v, `headers.${k}`);
  }
  if (Array.isArray(s.args)) s.args = s.args.map((a: any, i: number) => {
    if (typeof a !== 'string' || /\$\{secret:/.test(a) || !secretArg(s.args, i)) return a;
    const eq = /^(--?[A-Za-z0-9_-]+|[A-Z][A-Z0-9_]*)=(.+)$/.exec(a);
    return eq ? `${eq[1]}=${take(`ARG_${eq[1].replace(/^-+/, '')}`, eq[2], `args[${i}]`)}` : take(`ARG_${i}`, a, `args[${i}]`);
  });
  if (typeof s.url === 'string') {
    try {
      const u = new URL(s.url);
      let changed = false;
      if (u.password) { const v = decodeURIComponent(u.password); u.password = '__LH_PW__'; changed = true; s.url = u.toString().replace('__LH_PW__', take('URL_PASSWORD', v, 'url (password)')); }
      const u2 = new URL(s.url.replace(PLACEHOLDER_RE, 'x'));
      for (const [k, v] of u2.searchParams) if (looksSecretKey(k) || looksSecretValue(v)) { changed = true; s.url = s.url.replace(`${k}=${encodeURIComponent(v)}`, `${k}=${take(`URL_${k}`, v, `url (${k})`)}`).replace(`${k}=${v}`, `${k}=${take(`URL_${k}`, v, `url (${k})`)}`); }
      void changed;
    } catch {}
  }
  return { server: s, secrets };
}
