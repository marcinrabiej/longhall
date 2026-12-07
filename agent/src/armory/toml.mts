// Minimal TOML reader and a surgical editor for `[mcp_servers.<name>]` tables (Codex config.toml, 0.12.0).
//
// The reader understands what Codex writes: tables and arrays of tables, bare / quoted / dotted keys, basic, literal
// and multi-line strings, integers, floats, booleans, dates (kept as strings), arrays over several lines with comments
// and inline tables. The editor never re-serializes the file: it replaces only the line ranges of one server's tables
// and leaves every other byte (comments, ordering, other servers such as node_repl or computer-use, Codex's own
// `[mcp_servers.<name>.tools.<tool>]` approval tables) as it was.

export interface TomlTable { path: string[]; array: boolean; line: number }
export interface TomlKeyval { table: string[]; key: string[]; line: number }
export interface TomlDoc { value: any; tables: TomlTable[]; keyvals: TomlKeyval[] }

export class TomlError extends Error { constructor(msg: string, public line: number) { super(`config.toml line ${line + 1}: ${msg}`); } }

const BARE = /[A-Za-z0-9_-]/;

export function parseToml(text: string): TomlDoc {
  const s = text.replace(/\r\n/g, '\n');
  let i = 0;
  const lineStarts = [0];
  for (let k = 0; k < s.length; k++) if (s[k] === '\n') lineStarts.push(k + 1);
  const lineOf = (pos: number) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo; };
  const err = (m: string): never => { throw new TomlError(m, lineOf(i)); };
  const root: any = {};
  const tables: TomlTable[] = [];
  const keyvals: TomlKeyval[] = [];
  let cur = root;
  let curPath: string[] = [];

  const ws = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++; };
  const comment = () => { if (s[i] === '#') while (i < s.length && s[i] !== '\n') i++; };
  const wsAll = () => { for (;;) { ws(); comment(); if (s[i] === '\n') { i++; continue; } break; } };

  function key(): string[] {
    const parts: string[] = [];
    for (;;) {
      ws();
      if (s[i] === '"') parts.push(basicString());
      else if (s[i] === "'") parts.push(literalString());
      else { const st = i; while (i < s.length && BARE.test(s[i])) i++; if (i === st) err('expected a key'); parts.push(s.slice(st, i)); }
      ws();
      if (s[i] === '.') { i++; continue; }
      return parts;
    }
  }

  function basicString(): string {
    if (s.startsWith('"""', i)) {
      i += 3;
      if (s[i] === '\n') i++;
      let out = '';
      for (;;) {
        if (i >= s.length) err('unterminated multi-line string');
        if (s.startsWith('"""', i)) { i += 3; while (s[i] === '"') { out += '"'; i++; } return out; }
        if (s[i] === '\\') {
          if (/^\\[ \t]*\n/.test(s.slice(i, i + 64))) { i++; while (i < s.length && /[ \t\n]/.test(s[i])) i++; continue; }
          out += escape(); continue;
        }
        out += s[i++];
      }
    }
    i++;
    let out = '';
    for (;;) {
      if (i >= s.length || s[i] === '\n') err('unterminated string');
      if (s[i] === '"') { i++; return out; }
      if (s[i] === '\\') { out += escape(); continue; }
      out += s[i++];
    }
  }

  function escape(): string {
    const c = s[i + 1];
    i += 2;
    const map: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\', e: '\x1b' };
    if (c in map) return map[c];
    if (c === 'u' || c === 'U') { const n = c === 'u' ? 4 : 8; const h = s.slice(i, i + n); i += n; return String.fromCodePoint(parseInt(h, 16)); }
    if (c === 'x') { const h = s.slice(i, i + 2); i += 2; return String.fromCharCode(parseInt(h, 16)); }
    return err(`bad escape \\${c}`);
  }

  function literalString(): string {
    if (s.startsWith("'''", i)) {
      i += 3;
      if (s[i] === '\n') i++;
      const end = s.indexOf("'''", i);
      if (end < 0) err('unterminated multi-line literal string');
      let e = end; while (s[e + 3] === "'") e++;
      const out = s.slice(i, e);
      i = e + 3;
      return out;
    }
    i++;
    const end = s.indexOf("'", i);
    const nl = s.indexOf('\n', i);
    if (end < 0 || (nl >= 0 && nl < end)) err('unterminated literal string');
    const out = s.slice(i, end);
    i = end + 1;
    return out;
  }

  function value(): any {
    ws();
    const c = s[i];
    if (c === '"') return basicString();
    if (c === "'") return literalString();
    if (c === '[') {
      i++;
      const arr: any[] = [];
      for (;;) {
        wsAll();
        if (s[i] === ']') { i++; return arr; }
        arr.push(value());
        wsAll();
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; return arr; }
        err('expected , or ] in an array');
      }
    }
    if (c === '{') {
      i++;
      const obj: any = {};
      wsAll();
      if (s[i] === '}') { i++; return obj; }
      for (;;) {
        wsAll();
        const k = key();
        if (s[i] !== '=') err('expected = in an inline table');
        i++;
        setPath(obj, k, value());
        wsAll();
        if (s[i] === ',') { i++; wsAll(); if (s[i] === '}') { i++; return obj; } continue; }
        if (s[i] === '}') { i++; return obj; }
        err('expected , or } in an inline table');
      }
    }
    const st = i;
    while (i < s.length && /[0-9A-Za-z_+\-.:]/.test(s[i])) i++;
    // a date-time with a space between date and time
    if (/^\d{4}-\d{2}-\d{2}$/.test(s.slice(st, i)) && s[i] === ' ' && /\d/.test(s[i + 1] || '')) { i++; while (i < s.length && /[0-9A-Za-z_+\-.:]/.test(s[i])) i++; }
    const tok = s.slice(st, i);
    if (!tok) err('expected a value');
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (/^[+-]?(inf|nan)$/.test(tok)) return Number(tok.replace('inf', 'Infinity').replace('nan', 'NaN'));
    if (/^[+-]?\d[\d_]*$/.test(tok)) return Number(tok.replace(/_/g, ''));
    if (/^0x[0-9A-Fa-f_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 16);
    if (/^0o[0-7_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 8);
    if (/^0b[01_]+$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 2);
    if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?$/.test(tok)) return Number(tok.replace(/_/g, ''));
    return tok; // dates and times stay strings
  }

  function setPath(obj: any, path: string[], v: any) {
    let o = obj;
    for (const p of path.slice(0, -1)) { if (o[p] === undefined) o[p] = {}; o = o[p]; if (typeof o !== 'object' || o === null || Array.isArray(o)) err(`key ${path.join('.')} conflicts with a value`); }
    const last = path[path.length - 1];
    if (o[last] !== undefined && !(typeof o[last] === 'object' && !Array.isArray(o[last]) && typeof v === 'object')) err(`duplicate key ${path.join('.')}`);
    o[last] = v;
  }

  function tableAt(path: string[], array: boolean): any {
    let o = root;
    for (let k = 0; k < path.length; k++) {
      const p = path[k];
      const last = k === path.length - 1;
      if (last && array) { if (o[p] === undefined) o[p] = []; if (!Array.isArray(o[p])) err(`${path.join('.')} is not an array of tables`); const t = {}; o[p].push(t); return t; }
      if (o[p] === undefined) o[p] = {};
      o = Array.isArray(o[p]) ? o[p][o[p].length - 1] : o[p];
      if (typeof o !== 'object' || o === null) err(`${path.join('.')} conflicts with a value`);
    }
    return o;
  }

  for (;;) {
    wsAll();
    if (i >= s.length) break;
    const line = lineOf(i);
    if (s[i] === '[') {
      const array = s[i + 1] === '[';
      i += array ? 2 : 1;
      const path = key();
      if (array ? !s.startsWith(']]', i) : s[i] !== ']') err('expected ] after a table name');
      i += array ? 2 : 1;
      ws(); comment();
      if (i < s.length && s[i] !== '\n') err('text after a table header');
      tables.push({ path, array, line });
      cur = tableAt(path, array);
      curPath = path;
      continue;
    }
    const k = key();
    if (s[i] !== '=') err('expected = after a key');
    i++;
    const v = value();
    setPath(cur, k, v);
    keyvals.push({ table: curPath, key: k, line });
    ws(); comment();
    if (i < s.length && s[i] !== '\n') err('text after a value');
  }
  return { value: root, tables, keyvals };
}

// ---------- writing ----------

export const tomlKey = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

export function tomlValue(v: any): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') return Number.isFinite(v) ? (Number.isInteger(v) ? String(v) : String(v)) : v > 0 ? 'inf' : v < 0 ? '-inf' : 'nan';
  if (typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${tomlKey(k)} = ${tomlValue(x)}`).join(', ')} }`;
  return '""';
}

const isTable = (v: any) => v && typeof v === 'object' && !Array.isArray(v);

/** TOML lines of one server: [mcp_servers.<name>], then its sub-tables (env, headers, ...), then tools.<tool> tables. */
export function renderServer(name: string, native: any): string[] {
  const head = `mcp_servers.${tomlKey(name)}`;
  const out: string[] = [`[${head}]`];
  const subs: [string, any][] = [];
  for (const [k, v] of Object.entries<any>(native)) {
    if (isTable(v)) subs.push([k, v]);
    else out.push(`${tomlKey(k)} = ${tomlValue(v)}`);
  }
  for (const [k, v] of subs) {
    if (k === 'tools') continue;
    out.push('', `[${head}.${tomlKey(k)}]`);
    for (const [kk, vv] of Object.entries<any>(v)) out.push(`${tomlKey(kk)} = ${tomlValue(vv)}`);
  }
  const tools = subs.find(([k]) => k === 'tools')?.[1];
  if (tools) for (const [t, cfg] of Object.entries<any>(tools)) {
    out.push('', `[${head}.tools.${tomlKey(t)}]`);
    for (const [kk, vv] of Object.entries<any>(isTable(cfg) ? cfg : {})) out.push(`${tomlKey(kk)} = ${tomlValue(vv)}`);
  }
  return out;
}

/** Text of one server's tables in the current file (for display), or null. */
export function serverText(text: string, name: string): string | null {
  const doc = parseToml(text);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const ch = chunks(doc, lines.length).filter(c => c.path && c.path[0] === 'mcp_servers' && c.path[1] === name);
  if (!ch.length) return null;
  return ch.map(c => trimChunk(lines.slice(c.start, c.end)).join('\n')).join('\n\n');
}

interface Chunk { path: string[] | null; start: number; end: number }
function chunks(doc: TomlDoc, nLines: number): Chunk[] {
  const out: Chunk[] = [];
  const hs = doc.tables;
  out.push({ path: null, start: 0, end: hs.length ? hs[0].line : nLines });
  hs.forEach((h, k) => out.push({ path: h.path, start: h.line, end: k + 1 < hs.length ? hs[k + 1].line : nLines }));
  return out;
}
const trimChunk = (ls: string[]) => { const a = [...ls]; while (a.length && a[a.length - 1].trim() === '') a.pop(); return a; };

/**
 * Sets (native object) or removes (null) MCP servers in a config.toml text. For a replaced server, Codex's own
 * `tools.<tool>` tables that the new definition does not set stay where they are. A server defined inline (dotted keys
 * or an inline table instead of a [mcp_servers.<name>] table) is refused for that server.
 */
export function editMcpServers(text: string | null, edits: { name: string; native: any | null }[]): { text: string; errors: string[] } {
  let t = (text ?? '').replace(/\r\n/g, '\n');
  const errors: string[] = [];
  for (const e of edits) {
    const doc = parseToml(t);
    const inline = doc.keyvals.some(kv => { const full = [...kv.table, ...kv.key]; return full[0] === 'mcp_servers' && full[1] === e.name && kv.table.length < 2; });
    if (inline) { errors.push(`${e.name}: defined inline in config.toml (dotted keys or an inline table) - Longhall edits only [mcp_servers.${e.name}] tables; convert it or remove it by hand`); continue; }
    const lines = t.split('\n');
    const trailingNl = t.endsWith('\n');
    if (trailingNl) lines.pop();
    const all = chunks(doc, lines.length);
    const mine = all.filter(c => c.path && c.path[0] === 'mcp_servers' && c.path[1] === e.name);
    const wantTools = e.native && isTable(e.native.tools) ? Object.keys(e.native.tools) : [];
    const remove = mine.filter(c => !(e.native && c.path!.length >= 4 && c.path![2] === 'tools' && !wantTools.includes(c.path![3])));
    const block = e.native ? renderServer(e.name, e.native) : [];
    // drop removed ranges (keeping a comment block that introduces the next table), insert the block at the first one
    const keep = new Array<boolean>(lines.length).fill(true);
    for (const c of remove) {
      let end = c.end;
      let k = end - 1;
      while (k > c.start && lines[k].trim().startsWith('#')) k--;
      if (k < end - 1 && k > c.start && lines[k].trim() === '') end = k + 1;
      for (let x = c.start; x < end; x++) keep[x] = false;
    }
    let at: number;
    if (remove.length) at = remove[0].start;
    else {
      const last = [...all].reverse().find(c => c.path && c.path[0] === 'mcp_servers');
      at = last ? last.end : lines.length;
      // before a comment block that introduces the next table
      if (last) {
        let k = at - 1;
        while (k > last.start && lines[k].trim().startsWith('#')) k--;
        if (k < at - 1 && k > last.start && lines[k].trim() === '') at = k;
      }
    }
    const out: string[] = [];
    let afterRemoved = false;
    for (let x = 0; x <= lines.length; x++) {
      if (x === at && block.length) {
        if (out.length && out[out.length - 1].trim() !== '') out.push('');
        out.push(...block);
        const next = lines.slice(x).findIndex((l, j) => keep[x + j]);
        if (next >= 0 && lines[x + next].trim() !== '') out.push('');
        afterRemoved = false;
      }
      if (x >= lines.length) break;
      if (!keep[x]) { afterRemoved = true; continue; }
      // where a table was cut out, do not leave two blank lines in a row
      if (afterRemoved && lines[x].trim() === '' && (!out.length || out[out.length - 1].trim() === '')) continue;
      afterRemoved = false;
      out.push(lines[x]);
    }
    if (afterRemoved) while (out.length && out[out.length - 1].trim() === '') out.pop();
    t = out.join('\n') + (out.length && (trailingNl || !text) ? '\n' : '');
  }
  return { text: t, errors };
}
