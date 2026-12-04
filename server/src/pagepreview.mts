// 0.26.5: a web page (.html) from a session's files rendered in the panel's file preview, with its scripts, styles and
// the files next to it (relative paths). The panel asks for a page URL; the hub answers with a capability address
//   /preview/<token>/<absolute path of the page>
// so relative links resolve to /preview/<token>/<path of the file next to it>. The token is bound to one machine,
// session and folder (the page's own folder and below), lives for PAGE_TTL_MS and is the only credential: the page runs
// in a CSP sandbox without allow-same-origin, so its scripts get an opaque origin, never the panel's cookie or API.
// The agent still decides which files may be read at all (agent/src/files.mts).
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';

export const PAGE_TTL_MS = 2 * 3600e3;
const MAX_TOKENS = 200;
/** web: 0.26.7 - the page may load from the internet (CDNs); off by default (security review M1) */
export interface PageGrant { machine: string; sessionId: string; dir: string; exp: number; web: boolean }

export class PagePreviews {
  private grants = new Map<string, PageGrant>();
  constructor(private now = () => Date.now()) {}

  /** A capability URL for the page `path` (absolute, already checked by the agent). */
  issue(machine: string, sessionId: string, path: string, web = false): { url: string; token: string; expiresAt: string; web: boolean } {
    if (!isAbsolutePage(path)) throw new Error('an absolute path to an .html file');
    this.prune();
    const token = randomBytes(18).toString('base64url');
    const exp = this.now() + PAGE_TTL_MS;
    this.grants.set(token, { machine, sessionId, dir: posix.dirname(posix.normalize(path)), exp, web });
    return { url: `/preview/${token}${encodePath(path)}`, token, expiresAt: new Date(exp).toISOString(), web };
  }

  /** The file a /preview/... request asks for, or why it is refused (status + message). */
  resolve(urlPath: string): { grant: PageGrant; path: string } | { status: number; message: string } {
    const m = /^\/preview\/([A-Za-z0-9_-]{16,64})(\/.*)$/.exec(urlPath);
    if (!m) return { status: 404, message: 'Not a preview address.' };
    const grant = this.grants.get(m[1]);
    if (!grant || grant.exp < this.now()) { if (grant) this.grants.delete(m[1]); return { status: 410, message: 'This preview has expired. Reopen the file in the Longhall panel.' }; }
    let path: string;
    try { path = posix.normalize(m[2].split('/').map(decodeURIComponent).join('/')); } catch { return { status: 400, message: 'Bad path.' }; }
    if (path.includes('\0')) return { status: 400, message: 'Bad path.' };
    if (path !== grant.dir && !path.startsWith(grant.dir === '/' ? '/' : grant.dir + '/')) return { status: 403, message: `Only files in ${grant.dir} and its subfolders belong to this preview.` };
    return { grant, path };
  }

  size() { return this.grants.size; }
  private prune() {
    const t = this.now();
    for (const [k, g] of this.grants) if (g.exp < t) this.grants.delete(k);
    while (this.grants.size >= MAX_TOKENS) this.grants.delete(this.grants.keys().next().value!);
  }
}

export function isAbsolutePage(path: string): boolean {
  return typeof path === 'string' && path.startsWith('/') && /\.x?html?$/i.test(path) && !path.includes('\0');
}

export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', xhtml: 'application/xhtml+xml',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', cjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', map: 'application/json', geojson: 'application/json',
  txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', tsv: 'text/tab-separated-values; charset=utf-8', md: 'text/plain; charset=utf-8', xml: 'application/xml',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  wasm: 'application/wasm', pdf: 'application/pdf',
};

export function pageType(path: string): string {
  const ext = (/\.([a-z0-9]+)$/i.exec(path)?.[1] || '').toLowerCase();
  return TYPES[ext] || 'application/octet-stream';
}

/**
 * Headers of a preview response. The sandbox (no allow-same-origin) gives the page an opaque origin: its requests to
 * the hub carry no panel cookie (SameSite=Strict, cross-site from an opaque origin) and it cannot read the panel. The
 * page may load from the hub (this preview) and from https (CDNs); no referrer leaves with the token.
 */
export function pageHeaders(path: string, host?: string, web = false): Record<string, string> {
  // WebKit reads 'self' in a sandboxed document as its opaque origin: the hub is named explicitly (the Host header,
  // already checked by the hub; both schemes, as the hub may sit behind an HTTPS proxy such as Tailscale serve)
  const hub = host && /^[A-Za-z0-9.:\[\]-]{1,255}$/.test(host) ? ` http://${host} https://${host}` : '';
  return {
    'content-type': pageType(path),
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    // the sandboxed page has an opaque origin: its fetch() and module scripts are cross-origin requests to the hub
    'access-control-allow-origin': '*',
    // 0.26.7 (security review M1): the page reads the files next to it (fetch, with ACAO above), so by default it may
    // not reach anything else - no https: and no popups - or a hostile page could send those files out. "Allow web
    // resources" in the panel issues a grant with web=true for a page the user trusts (CDN fonts, libraries).
    'content-security-policy': web
      ? "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-forms allow-downloads; "
        + `default-src 'self'${hub} https: data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'${hub}; form-action 'none'; base-uri 'self'${hub}`
      // without 'self' when the hub is named: WebKit lets a sandboxed document's 'self' match other https origins
      : "sandbox allow-scripts allow-modals allow-downloads; "
        + `default-src ${hub ? hub.trim() : "'self'"} data: blob: 'unsafe-inline' 'unsafe-eval'; frame-ancestors 'self'${hub}; form-action 'none'; base-uri 'self'${hub}`,
  };
}

/**
 * In the sandbox (opaque origin) localStorage and sessionStorage throw on access, and pages that keep a setting there
 * stop running. A page gets an in-memory stand-in first (only where the real one throws); nothing persists.
 */
export const STORAGE_SHIM = '<script>(function(){function m(){var d={};return{get length(){return Object.keys(d).length},key:function(i){var k=Object.keys(d);return i<k.length?k[i]:null},getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}}}}["localStorage","sessionStorage"].forEach(function(n){try{void window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})();</script>';

/** The page with the storage stand-in as its first script: after <head>, else after <html>, else after the doctype. */
export function withShim(html: Buffer): Buffer {
  const s = html.toString('utf8');
  const at = (re: RegExp) => { const m = re.exec(s); return m ? m.index + m[0].length : -1; };
  let i = at(/<head\b[^>]*>/i);
  if (i < 0) i = at(/<html\b[^>]*>/i);
  if (i < 0) i = at(/^\s*<!doctype[^>]*>/i);
  if (i < 0) i = 0;
  return Buffer.from(s.slice(0, i) + STORAGE_SHIM + s.slice(i), 'utf8');
}
