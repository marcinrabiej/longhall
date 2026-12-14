// File preview (0.23.43): a path a session names in the conversation opens in the right panel (FilePreview.tsx).
// Which text counts as a path, the open file (one per window) and the panel's stage (normal / wide).
import { useSyncExternalStore } from 'react';

const IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'];
const DOCS = ['md', 'markdown', 'mdx', 'pdf', 'pptx', 'ppt', 'ppsx', 'pps', 'odp', 'key', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods'];
const TEXT = ['txt', 'log', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'yml', 'yaml', 'xml', 'html', 'htm', 'css', 'scss', 'js', 'mjs', 'cjs', 'ts', 'mts', 'tsx', 'jsx', 'py', 'sh', 'java', 'kt', 'sql', 'toml', 'ini', 'conf', 'properties', 'swift', 'go', 'rs', 'rb', 'php', 'diff', 'patch', 'srt', 'vtt'];
// 0.27.7: films and sound play in the preview
const MEDIA = ['mp4', 'm4v', 'mov', 'webm', 'ogv', 'mkv', 'avi', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac'];
/** Extensions that make a bare name (no folder) a file reference: `report.md`, `hero.png`, `promo.mp4`. */
const KNOWN = new Set([...IMAGE, ...DOCS, ...TEXT, ...MEDIA]);
export const isImagePath = (p: string) => IMAGE.includes(ext(p));
const ext = (p: string) => (/\.([A-Za-z0-9]{1,8})$/.exec(p)?.[1] || '').toLowerCase();

/**
 * The path in a piece of inline code or a link target, or null. Absolute, ~/ and ./ paths with any extension; a
 * relative path with a folder or a bare name only with a known extension; a ":12" or ":12:3" line suffix is dropped.
 * Not: URLs, globs, options, code (`a.b(c)`, `s.cwd`), anything with quotes or brackets.
 */
export function filePathOf(raw: string): string | null {
  let s = raw.trim();
  if (!s || s.length > 1024 || /\n/.test(s)) return null;
  if (s.startsWith('file://')) { try { s = decodeURIComponent(s.slice(7)); } catch { return null; } }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(mailto|tel|data|javascript):/i.test(s)) return null;
  s = s.replace(/:\d+(?::\d+)?$/, '').replace(/#L?\d+(-L?\d+)?$/, '');
  if (/[*?"'`<>|{}[\]()$;]/.test(s) || s.startsWith('-') || s.endsWith('/')) return null;
  const e = ext(s);
  if (!e) return null;
  const rooted = s.startsWith('/') || s.startsWith('~/') || s.startsWith('./') || s.startsWith('../');
  if (/\s/.test(s) && !rooted) return null;
  if (!rooted && !KNOWN.has(e)) return null;
  if (!rooted && !s.includes('/') && !/^[\w@+-][\w@.+-]*$/.test(s)) return null;
  return s;
}

export function fileUrl(machine: string, sessionId: string, path: string, opts: { info?: boolean; download?: boolean; v?: number } = {}) {
  const q = new URLSearchParams({ path });
  if (opts.info) q.set('info', '1');
  if (opts.download) q.set('download', '1');
  if (opts.v) q.set('v', String(opts.v));
  // as sessPath in api.ts (not imported: this module is tested under node without the bundler)
  return `/api/machines/${encodeURIComponent(machine)}/sessions/${encodeURIComponent(sessionId)}/file?${q}`;
}

/** A path relative to a Markdown file's folder (its links and images) as an absolute path; URLs stay null. */
export function relativeTo(dir: string, href: string): string | null {
  const p = filePathOf(href.split('?')[0]);
  if (!p) return null;
  if (p.startsWith('/') || p.startsWith('~/')) return p;
  const out = dir.split('/');
  for (const part of p.split('/')) { if (part === '..') out.pop(); else if (part && part !== '.') out.push(part); }
  return out.join('/') || '/';
}

export interface OpenFile { machine: string; sessionId: string; path: string; list: string[] }
export type Stage = 'normal' | 'wide';
interface State { file: OpenFile | null; stage: Stage; tab: 'file' | 'session'; v: number }

const ls = typeof localStorage !== 'undefined' ? localStorage : null;
let state: State = { file: null, stage: ls?.getItem('longhall.filePreview.stage') === 'wide' ? 'wide' : 'normal', tab: 'file', v: 0 };
const listeners = new Set<() => void>();
const set = (s: Partial<State>) => { state = { ...state, ...s }; listeners.forEach(l => l()); };
export const useFilePreview = () => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => state);
export const filePreviewState = () => state;

export function openFile(f: OpenFile) {
  const list = f.list.includes(f.path) ? f.list : [f.path, ...f.list];
  set({ file: { ...f, list }, tab: 'file' });
}
export function closeFile() { set({ file: null, tab: 'session' }); }
export function showTab(tab: 'file' | 'session') { set({ tab }); }
export function setStage(stage: Stage) { ls?.setItem('longhall.filePreview.stage', stage); set({ stage }); }
export function stepFile(d: 1 | -1) {
  const f = state.file;
  if (!f || f.list.length < 2) return;
  const i = f.list.indexOf(f.path);
  set({ file: { ...f, path: f.list[(i + d + f.list.length) % f.list.length] } });
}
/** Reload the shown file (it may have changed on disk). */
export function reloadFile() { set({ v: Date.now() }); }

/** Opens the clicked path with the other files of the same message (in their order) to flip through. */
export function openFromElement(el: HTMLElement, machine: string, sessionId: string, path: string) {
  const scope = el.closest('.msg, .tool, .fp-body') || el.parentElement;
  const list: string[] = [];
  scope?.querySelectorAll<HTMLElement>('[data-file-path]').forEach(n => { const p = n.dataset.filePath!; if (!list.includes(p)) list.push(p); });
  openFile({ machine, sessionId, path, list });
}

/** CSV / TSV rows (quoted fields, doubled quotes); null when it does not look like a table. */
export function parseTable(text: string, tab: boolean): string[][] | null {
  const d = tab ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"' && f === '') q = true;
    else if (c === d) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; rows.push(row); row = []; if (rows.length > 5000) break; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.length > 1 && rows[0].length > 1 ? rows : null;
}
