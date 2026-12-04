// Secret redaction for everything the inventory and previews show: env values, MCP env/headers, token-like keys and
// arguments. Redacted values never leave the node.
export const REDACTED = '[redacted]';

const SECRET_KEY = /(token|secret|password|passwd|api[-_]?key|apikey|auth|credential|private[-_]?key|access[-_]?key|cookie|session[-_]?key|bearer)/i;
const SECRET_VALUE = /^(sk-|lhs_|ghp_|gho_|github_pat_|xox[abpr]-|AKIA|ASIA|eyJ[A-Za-z0-9_-]{10,}\.|AIza)[A-Za-z0-9_\-./+=]{6,}/;

export const looksSecretKey = (k: string) => SECRET_KEY.test(k);
export const looksSecretValue = (v: string) => SECRET_VALUE.test(v) || /^[A-Za-z0-9+/_-]{40,}={0,2}$/.test(v);

/** Known credential shapes anywhere inside a string. */
const TOKEN_ANYWHERE = /\b(sk-(?:ant-)?[A-Za-z0-9_-]{12,}|cfut_[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[abprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[A-Z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}|lhs_[A-Za-z0-9_-]{8,}|glpat-[A-Za-z0-9_-]{12,}|npm_[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?)/g;

/**
 * Redacts secrets inside free text (command lines, header strings, rules, hook commands): bearer / basic credentials,
 * Authorization-like headers, secret-named KEY=value pairs and --flags, known token prefixes and long random-looking
 * blobs. Returns the text unchanged when nothing matched.
 */
export function redactString(s: string): string {
  if (typeof s !== 'string' || !s) return s;
  let out = s;
  out = out.replace(/\b(Bearer|Basic|Token|Digest)\s+[^\s'"`,;)]+/gi, `$1 ${REDACTED}`);
  out = out.replace(/\b(authorization|proxy-authorization|x-api-key|api-key|apikey|x-auth-token|x-access-token|cookie|set-cookie)(\s*[:=]\s*)(?!\[redacted\])(?:(Bearer|Basic|Token)\s+)?[^\s'"`,;)]+/gi, (_m, h, sep, scheme) => `${h}${sep}${scheme ? scheme + ' ' : ''}${REDACTED}`);
  out = out.replace(/\b([A-Za-z_][A-Za-z0-9_]*(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|AUTH)[A-Za-z0-9_]*)=(?!\[redacted\])[^\s'"`,;)]+/gi, `$1=${REDACTED}`);
  out = out.replace(/(--?[A-Za-z0-9-]*(?:token|secret|password|passwd|api-?key|apikey|auth|credential)[A-Za-z0-9-]*)(=|\s+)(?!\[redacted\]|-)[^\s'"`,;)]+/gi, `$1$2${REDACTED}`);
  out = out.replace(TOKEN_ANYWHERE, REDACTED);
  out = out.replace(/(?<![A-Za-z0-9_\/.-])(?=[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_\/.-]))(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, REDACTED);
  out = out.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, u => redactUrl(u));
  return out;
}

/**
 * Redacts a command-line argument list: values after secret-named flags and after --header / -H (header name kept),
 * `--token=x`, `KEY=value`, token-looking values, and secrets inside any argument (see redactString).
 */
export function redactArgs(args: any): any {
  if (!Array.isArray(args)) return args;
  const out: string[] = [];
  let next: 'secret' | 'header' | null = null;
  for (const a0 of args) {
    const a = String(a0);
    if (next === 'secret') { out.push(REDACTED); next = null; continue; }
    if (next === 'header') { const i = a.indexOf(':'); out.push(i > 0 ? `${a.slice(0, i)}: ${REDACTED}` : REDACTED); next = null; continue; }
    const eq = /^(--?[A-Za-z0-9_-]+)=(.*)$/.exec(a);
    if (eq && looksSecretKey(eq[1])) { out.push(`${eq[1]}=${REDACTED}`); continue; }
    if (eq && /^--?(header|H)$/i.test(eq[1])) { const i = eq[2].indexOf(':'); out.push(`${eq[1]}=${i > 0 ? `${eq[2].slice(0, i)}: ${REDACTED}` : REDACTED}`); continue; }
    const env = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(a);
    if (env) { out.push(`${env[1]}=${REDACTED}`); continue; }
    if (/^(--header|-H|--headers)$/i.test(a)) { out.push(a); next = 'header'; continue; }
    if (/^--?[A-Za-z0-9_-]+$/.test(a) && looksSecretKey(a)) { out.push(a); next = 'secret'; continue; }
    if (looksSecretValue(a)) { out.push(REDACTED); continue; }
    out.push(redactString(redactUrl(a)));
  }
  return out;
}

/** Removes credentials and query values from a URL-looking string. */
export function redactUrl(s: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.username || u.password) { u.username = u.username ? REDACTED : ''; u.password = ''; }
    for (const k of [...u.searchParams.keys()]) u.searchParams.set(k, REDACTED);
    return u.toString().replace(/%5Bredacted%5D/g, REDACTED);
  } catch { return s; }
}

/** MCP server config -> safe summary: no env/header values, redacted args and URL. */
export function redactMcp(name: string, cfg: any) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  return {
    name,
    type: c.type || (c.url ? (c.type || 'http') : 'stdio'),
    command: typeof c.command === 'string' ? (looksSecretValue(c.command) ? REDACTED : redactString(c.command)) : undefined,
    args: c.args ? redactArgs(c.args) : undefined,
    url: typeof c.url === 'string' ? redactString(redactUrl(c.url)) : undefined,
    envKeys: c.env && typeof c.env === 'object' ? Object.keys(c.env) : [],
    headerKeys: c.headers && typeof c.headers === 'object' ? Object.keys(c.headers) : [],
  };
}

/**
 * Settings object -> copy safe to show: every env value redacted (except keys in `showEnv`), string values under
 * secret-looking keys redacted, apiKeyHelper / awsAuthRefresh commands kept (commands, not secrets) unless token-like.
 */
export function redactSettings(v: any, showEnv: Set<string> = new Set(), path: string[] = []): any {
  if (Array.isArray(v)) return v.map((x, i) => redactSettings(x, showEnv, [...path, String(i)]));
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = [...path, k];
      if (path.length === 1 && path[0] === 'env') out[k] = showEnv.has(k) ? x : REDACTED;
      else if ((k === 'env' || k === 'headers') && path.length > 0 && x && typeof x === 'object') out[k] = Object.fromEntries(Object.keys(x).map(ek => [ek, REDACTED]));
      else if (typeof x === 'string' && looksSecretKey(k) && !/^(apiKeyHelper|awsAuthRefresh|awsCredentialExport|otelHeadersHelper)$/.test(k)) out[k] = REDACTED;
      else out[k] = redactSettings(x, showEnv, p);
    }
    return out;
  }
  if (typeof v === 'string') return looksSecretValue(v) ? REDACTED : redactString(v);
  return v;
}

/** Same as redactSettings but on JSON text (returns the text unchanged when it is not valid JSON - then nothing is shown). */
export function redactSettingsText(text: string | null, showEnv: Set<string> = new Set()): string | null {
  if (text === null) return null;
  try { return JSON.stringify(redactSettings(JSON.parse(text), showEnv), null, 2) + '\n'; } catch { return '[unparseable settings file - not shown]\n'; }
}

/**
 * Redacted view of a TOML file (Codex config.toml) for the read-only inventory: section headers and key names stay;
 * values stay only when they are booleans, numbers or short plain strings of non-secret keys; tables named like
 * env / headers, secret-named keys, multi-line strings and anything token-looking are replaced by [redacted].
 */
export function redactToml(text: string): { text: string; sections: string[]; keys: number } {
  const out: string[] = [];
  const sections: string[] = [];
  let section = '';
  let keys = 0;
  let inMulti: string | null = null;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (inMulti) { if (raw.includes(inMulti)) inMulti = null; continue; }
    const line = raw.trimEnd();
    const h = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (h) { section = h[1]; sections.push(section); out.push(line.replace(/\s*#.*$/, '')); continue; }
    if (!line.trim() || line.trim().startsWith('#')) { out.push(line.trim().startsWith('#') ? '' : line); continue; }
    const kv = /^(\s*)((?:"[^"]*"|'[^']*'|[A-Za-z0-9_.-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/.exec(line);
    if (!kv) { out.push(REDACTED); continue; }
    keys++;
    const [, ind, key, val0] = kv;
    const val = val0.replace(/\s+#.*$/, '').trim();
    const ml = /^("""|''')/.exec(val);
    if (ml && !val.slice(3).includes(ml[1])) inMulti = ml[1];
    const secretSection = /(^|\.)(env|env_vars|headers|http_headers|auth|credentials?)(\.|$)/i.test(section);
    let shown: string;
    if (secretSection || looksSecretKey(key) || ml) shown = REDACTED;
    else if (/^(true|false|-?\d+(\.\d+)?)$/.test(val)) shown = val;
    else if (/^"[^"\\]{0,80}"$/.test(val) || /^'[^']{0,80}'$/.test(val)) { const r = redactString(val); shown = r === val && !looksSecretValue(val.slice(1, -1)) ? val : REDACTED; }
    else if (val.startsWith('[')) {
      let arr: any = null;
      try { arr = JSON.parse(val.replace(/'([^']*)'/g, (_m, x) => JSON.stringify(x))); } catch {}
      const r = Array.isArray(arr) && arr.every(x => typeof x === 'string') ? JSON.stringify(redactArgs(arr)) : redactString(val);
      shown = r.length > 300 ? REDACTED : r;
    } else if (val.startsWith('{')) shown = REDACTED;
    else shown = REDACTED;
    out.push(`${ind}${key} = ${shown}`);
  }
  return { text: out.join('\n'), sections, keys };
}
