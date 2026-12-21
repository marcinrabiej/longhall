// File preview (0.23.43): the panel shows a file a session names in its conversation (an image, Markdown, PDF, text).
// Read-only, only from working folders (the session's folder, ~/dev, ~/Downloads, the coordinator home, Codex worktrees,
// the agent scratchpads, panel uploads), never keys, credentials, dot-folders with secrets or a link out of these folders.
// 0.29.2: also the configuration of the agents (~/.claude, ~/.claude.json, ~/.codex, ~/.gemini, Longhall's account
// profiles) - settings, instructions, skills, backups, transcripts - without their login files, and with the values of
// keys, tokens and passwords in JSON and TOML replaced by "••••".
import { realpathSync, statSync, openSync, readSync, closeSync, readFileSync } from 'node:fs';
import { join, resolve, isAbsolute, sep, basename, dirname, extname, relative } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { RpcError, ERR } from './rpc.mjs';
import { OFFICE_EXT, findSoffice, officePdf, pptxNotes, MAX_OFFICE_PDF } from './officeview.mjs';

export type FileKind = 'image' | 'markdown' | 'pdf' | 'office' | 'text' | 'video' | 'audio' | 'other';
export interface FileRoots { home: string; cwd: string | null; uploads: string; extra?: string[] }

const IMAGE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon' };
const MARKDOWN = new Set(['md', 'markdown', 'mdx']);
/** 0.27.7: films and sound play in the panel, read in parts (readSessionRange) - any size, the player can seek */
const VIDEO: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska', avi: 'video/x-msvideo' };
const AUDIO: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };
/** the largest part of a film or sound file one request reads */
export const MAX_RANGE = 2 << 20;
const TEXT = new Set(['txt', 'log', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'yml', 'yaml', 'xml', 'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'ts', 'mts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'zsh', 'java', 'kt', 'kts', 'sql', 'toml', 'ini', 'conf', 'cfg', 'properties', 'swift', 'go', 'rs', 'rb', 'php', 'c', 'h', 'cpp', 'hpp', 'cs', 'gradle', 'diff', 'patch', 'srt', 'vtt', 'tex', 'rst', 'org', 'adoc', 'gitignore', 'dockerfile']);
/** Text is sent up to this size (the rest is cut, the panel says so); images and PDFs up to MAX_BINARY. */
export const MAX_TEXT = 2 << 20;
export const MAX_BINARY = 25 << 20;

/** Folders and names never shown, wherever they are: keys, credentials, environment files, git internals. */
const DENY_DIR = new Set(['.ssh', '.aws', '.gnupg', '.git', '.config', '.docker', '.kube', '.password-store', '.azure', '.gcloud', 'keychains', 'secrets', '.secrets']);
const DENY_NAME = [/^\.?credentials\.json$/i, /^auth\.json$/i, /oauth[-_]?creds/i, /^\.env(\..*)?$/i, /\.env$/i, /(^|[-_.])tokens?$/i, /\.token$/i, /client_secret|service[-_]account/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn|ppk|asc|gpg)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /^(credentials|secrets?)(\.|$)/i, /secrets?\.env$/i, /^\.?netrc$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.?tokens?(\.|$)/i, /tokens?\.(json|txt)$/i];

export function fileKind(path: string): { kind: FileKind; mediaType: string } {
  // a backup copy (settings.json.bak-2026-01-01, config.toml.bak) is shown as the file it copies
  const name = basename(path).toLowerCase().replace(/(\.[a-z0-9]+)\.(bak|orig|old)([-_.][\w.-]*)?$/, '$1');
  const ext = name.includes('.') ? extname(name).slice(1) : name;
  if (IMAGE[ext]) return { kind: 'image', mediaType: IMAGE[ext] };
  if (MARKDOWN.has(ext)) return { kind: 'markdown', mediaType: 'text/markdown' };
  if (ext === 'pdf') return { kind: 'pdf', mediaType: 'application/pdf' };
  if (VIDEO[ext]) return { kind: 'video', mediaType: VIDEO[ext] };
  if (AUDIO[ext]) return { kind: 'audio', mediaType: AUDIO[ext] };
  // 0.24.2: shown as a PDF converted by LibreOffice (officeview.mts)
  if (OFFICE_EXT.has(ext)) return { kind: 'office', mediaType: 'application/pdf' };
  if (TEXT.has(ext) || name === 'makefile' || name === 'dockerfile' || name === 'readme') return { kind: 'text', mediaType: 'text/plain' };
  return { kind: 'other', mediaType: 'application/octet-stream' };
}

const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };

/** 0.29.2: the configuration of the agents (their login files stay refused by name; secret values are masked). */
const configCandidates = (home: string) => [join(home, '.claude'), join(home, '.claude.json'), join(home, '.codex'), join(home, '.gemini'), join(home, '.local', 'share', 'longhall', 'profiles')];
export function configRoots(r: FileRoots): string[] {
  const out = new Set<string>();
  for (const c of configCandidates(r.home)) { const x = real(c); if (x && x !== '/' && x !== real(r.home)) out.add(x); }
  return [...out];
}

/** The folders files may come from on this machine (real paths, so a link out of them is caught). */
export function allowedRoots(r: FileRoots): string[] {
  let uid = 0;
  try { uid = userInfo().uid; } catch { /* no user */ }
  const cand = [r.cwd, join(r.home, 'dev'), join(r.home, 'Downloads'), join(r.home, 'longhall'), join(r.home, '.codex', 'worktrees'), r.uploads,
    join(tmpdir(), `claude-${uid}`), `/tmp/claude-${uid}`, `/private/tmp/claude-${uid}`, ...configCandidates(r.home), ...(r.extra || [])];
  const out = new Set<string>();
  for (const c of cand) { if (!c) continue; const x = real(c); if (x && x !== '/' && x !== real(r.home)) out.add(x); }
  return [...out];
}

/** The asked path with the real path of its folder chain up to the home (so /var -> /private/var matches the roots). */
function lexical(abs: string, home: string): string {
  const h = real(home) || home;
  if (abs === home || abs.startsWith(home.endsWith(sep) ? home : home + sep)) return join(h, relative(home, abs));
  const d = real(dirname(abs));
  return d ? join(d, basename(abs)) : abs;
}

/** Why a path may not be shown (null: it may). */
export function refusal(abs: string, roots: string[]): string | null {
  const root = roots.find(x => abs === x || abs.startsWith(x.endsWith(sep) ? x : x + sep));
  if (!root) return 'outside the working folders (the session folder, ~/dev, ~/Downloads, scratchpads, agent configuration)';
  const parts = relative(root, abs).split(sep).filter(Boolean);
  if (parts.some(p => DENY_DIR.has(p.toLowerCase()))) return 'in a folder with keys or configuration';
  const name = parts[parts.length - 1] || basename(abs);
  if (DENY_NAME.some(re => re.test(name))) return 'a key, credential or environment file';
  return null;
}

/** A path as a session writes it: absolute, ~/..., or relative to the session folder. */
export function resolveSessionPath(raw: unknown, r: FileRoots): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4096 || raw.includes('\0')) throw new RpcError(ERR.PARAMS, 'path: a file path');
  let p = raw.trim().replace(/^file:\/\//, '');
  try { if (/%[0-9a-f]{2}/i.test(p) && raw.startsWith('file://')) p = decodeURIComponent(p); } catch { /* keep */ }
  if (p === '~' || p.startsWith('~/')) p = join(r.home, p.slice(1));
  else if (!isAbsolute(p)) {
    if (!r.cwd) throw new RpcError(ERR.PARAMS, 'a relative path needs the session folder');
    p = resolve(r.cwd, p);
  }
  return resolve(p);
}

const within = (abs: string, roots: string[]) => roots.some(x => abs === x || abs.startsWith(x.endsWith(sep) ? x : x + sep));

/** A key whose value is a secret: tokens, passwords, API and private keys, cookies, authorization headers (not the
 * path to such a file or a date). */
export const secretKey = (k: string) => !/(file|path|dir|date)$/i.test(k) && (/token|secret|passw|credential|cookie|authorization|bearer|api[-_]?key|private[-_]?key|access[-_]?key/i.test(k) || /[-_]key$/i.test(k));
const MASK = '••••';
/**
 * Masks the string values of secret keys in JSON / JSONL (also JSON quoted inside a string, as in transcripts) and in
 * TOML / YAML / env-style assignments; a value cut at the end of a truncated text is masked too.
 */
export function maskSecrets(text: string): string {
  return text
    .replace(/("((?:[^"\\\n]|\\.)*)"\s*:\s*)"(?:[^"\\\n]|\\.)*("|$)/gm, (m, pre, key) => secretKey(key) ? `${pre}"${MASK}"` : m)
    .replace(/(\\"([^"\\\n]*)\\"\s*:\s*)\\"(?:[^"\\\n]|\\[^"])*(\\"|$)/gm, (m, pre, key) => secretKey(key) ? `${pre}\\"${MASK}\\"` : m)
    .replace(/(^|[\s{,])(["']?)([A-Za-z0-9_.-]+)\2(\s*[=:]\s*)("(?:[^"\\\n]|\\.)*"?|'[^'\n]*'?)/gm, (m, lead, q, key, eq, val) => secretKey(key) ? `${lead}${q}${key}${q}${eq}${val[0]}${MASK}${val[0]}` : m);
}

export interface FileInfo { path: string; name: string; dir: string; size: number; mtime: string; kind: FileKind; mediaType: string; tooLarge: boolean; truncated?: boolean }

/** Checks and describes a file; with `content`, also reads it (base64 data; text cut at MAX_TEXT). */
/**
 * 0.26.5: `asset` - a file a previewed web page loads (scripts, styles, data, fonts, images): any type, every kind up to
 * MAX_BINARY, never truncated (a cut script or JSON breaks the page). The same roots and refusals as the preview.
 */
export function readSessionFile(raw: unknown, r: FileRoots, content: boolean, asset = false): FileInfo & { data?: string } {
  const abs = resolveSessionPath(raw, r);
  const rp = real(abs);
  if (!rp) throw new RpcError(ERR.NOT_FOUND, `no such file: ${abs}`);
  // 0.23.44: both the path as asked and where it really is: a link in ~/.config pointing into ~/dev is still in ~/.config
  const roots = allowedRoots(r);
  const why = refusal(lexical(abs, r.home), roots) || refusal(rp, roots);
  if (why) throw new RpcError(ERR.STATE, `not shown: ${abs} is ${why}`, { reason: 'refused' });
  const st = statSync(rp);
  if (st.isDirectory()) throw new RpcError(ERR.PARAMS, `a folder, not a file: ${abs}`);
  if (!st.isFile()) throw new RpcError(ERR.PARAMS, `not a regular file: ${abs}`);
  const { kind, mediaType } = fileKind(rp);
  const limit = !asset && (kind === 'text' || kind === 'markdown') ? MAX_TEXT : MAX_BINARY;
  const text = !asset && (kind === 'text' || kind === 'markdown');
  // a film or sound file is never too large to play: the panel reads it in parts (only a whole download has the limit)
  const tooLarge = !text && kind !== 'video' && kind !== 'audio' && st.size > MAX_BINARY;
  const info: FileInfo = { path: abs, name: basename(abs), dir: dirname(abs), size: st.size, mtime: st.mtime.toISOString(), kind, mediaType, tooLarge };
  if (!content) return { ...info, ...(text && st.size > limit ? { truncated: true } : {}) };
  if (tooLarge || st.size > MAX_BINARY && !text) throw new RpcError(ERR.PARAMS, `too large to preview (${Math.round(st.size / 1048576)} MB, limit ${MAX_BINARY >> 20} MB)`);
  if (!asset && (kind === 'other' || kind === 'office')) throw new RpcError(ERR.PARAMS, 'no preview for this file type');
  const n = Math.min(st.size, limit);
  const buf = Buffer.alloc(n);
  const fd = openSync(rp, 'r');
  try { let off = 0; while (off < n) { const k = readSync(fd, buf, off, n - off, off); if (!k) break; off += k; } } finally { closeSync(fd); }
  // 0.29.2: text from the agents' configuration goes out with its secret values masked
  const cfg = configRoots(r);
  const masked = (kind === 'text' || kind === 'markdown') && (within(rp, cfg) || within(lexical(abs, r.home), cfg));
  return { ...info, ...(st.size > n ? { truncated: true } : {}), data: masked ? Buffer.from(maskSecrets(buf.toString('utf8'))).toString('base64') : buf.toString('base64') };
}

/**
 * 0.24.2: the preview of a file with office files: info (with whether this machine can convert it and has notes),
 * the content (an office file as its converted PDF) or the speaker notes of a .pptx.
 */
/**
 * 0.27.7: a part of a film or sound file for the panel's player (HTTP Range through the hub): bytes `start` to `end`
 * (inclusive, at most MAX_RANGE), checked like every preview. Only video and audio files.
 */
export function readSessionRange(raw: unknown, r: FileRoots, start: unknown, end: unknown): FileInfo & { data: string; start: number; end: number } {
  const info = readSessionFile(raw, r, false);
  if (info.kind !== 'video' && info.kind !== 'audio') throw new RpcError(ERR.PARAMS, 'only a film or a sound file is read in parts');
  const a = Number(start);
  if (!Number.isInteger(a) || a < 0 || a >= Math.max(info.size, 1)) throw new RpcError(ERR.PARAMS, `range start ${String(start)} outside the file (${info.size} bytes)`);
  const asked = end === undefined || end === null || end === '' ? info.size - 1 : Number(end);
  if (!Number.isInteger(asked) || asked < a) throw new RpcError(ERR.PARAMS, 'range end before its start');
  const b = Math.min(asked, info.size - 1, a + MAX_RANGE - 1);
  const n = Math.max(0, b - a + 1);
  const buf = Buffer.alloc(n);
  const fd = openSync(realpathSync(info.path), 'r');
  try { let off = 0; while (off < n) { const k = readSync(fd, buf, off, n - off, a + off); if (!k) break; off += k; } } finally { closeSync(fd); }
  return { ...info, data: buf.toString('base64'), start: a, end: a + n - 1 };
}

export async function previewFile(raw: unknown, r: FileRoots, o: { content?: boolean; notes?: boolean; prepare?: boolean; asset?: boolean; range?: { start?: unknown; end?: unknown } }): Promise<FileInfo & { data?: string; notes?: { slide: number; text: string }[] | null; converter?: boolean; hasNotes?: boolean; pdfSize?: number; start?: number; end?: number }> {
  if (o.asset) return readSessionFile(raw, r, true, true);
  if (o.range) return readSessionRange(raw, r, o.range.start, o.range.end);
  const info = readSessionFile(raw, r, false);
  if (info.kind !== 'office') return o.content ? readSessionFile(raw, r, true) : o.notes ? { ...info, notes: null } : info;
  const real = realpathSync(info.path);
  if (o.notes) {
    try { return { ...info, notes: await pptxNotes(real) }; } catch (e: any) { throw new RpcError(ERR.STATE, `could not read the notes: ${e.message}`); }
  }
  if (!o.content && !o.prepare) return { ...info, converter: !!findSoffice(), hasNotes: /\.(pptx|ppsx)$/i.test(real) };
  if (info.tooLarge) throw new RpcError(ERR.PARAMS, `too large to preview (${Math.round(info.size / 1048576)} MB, limit ${MAX_BINARY >> 20} MB)`);
  let pdf: string;
  try { pdf = await officePdf(real); } catch (e: any) { throw new RpcError(ERR.STATE, e.message); }
  const st = statSync(pdf);
  if (st.size > MAX_OFFICE_PDF) throw new RpcError(ERR.PARAMS, `the converted PDF is too large to preview (${Math.round(st.size / 1048576)} MB)`);
  // prepare: convert now (the panel waits on this small answer), the PDF itself comes with the next request from the cache
  if (o.prepare && !o.content) return { ...info, converter: true, hasNotes: /\.(pptx|ppsx)$/i.test(real), pdfSize: st.size };
  return { ...info, mediaType: 'application/pdf', data: readFileSync(pdf).toString('base64') };
}
