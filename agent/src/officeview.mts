// Office files in the file preview (0.24.2): presentations, documents and spreadsheets are shown as PDF, converted on
// the session's machine by LibreOffice in headless mode (no window, no macOS permission prompt), one conversion at a time,
// cached until the file changes. Speaker notes of a .pptx are read from the file itself (ppt/notesSlides), slide by slide.
import { existsSync, mkdirSync, statSync, readdirSync, renameSync, rmSync, readFileSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { stateDir } from './paths.mjs';

export const OFFICE_EXT = new Set(['pptx', 'ppt', 'pps', 'ppsx', 'odp', 'key', 'docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'ods']);
export const isOffice = (path: string) => OFFICE_EXT.has(extname(path).slice(1).toLowerCase());
/** A converted PDF up to this size is sent to the panel. */
export const MAX_OFFICE_PDF = 60 << 20;

const CANDIDATES = ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice', '/usr/bin/soffice', '/usr/bin/libreoffice', '/snap/bin/libreoffice'];
export function findSoffice(): string | null { return CANDIDATES.find(p => existsSync(p)) || null; }

const cacheDir = () => join(stateDir(), 'preview-cache');
/** The cached PDF of a file version (path + size + mtime). */
export function cachedPdfPath(real: string): string {
  const st = statSync(real);
  return join(cacheDir(), `${createHash('sha1').update(`${real}\0${st.size}\0${st.mtimeMs}`).digest('hex')}.pdf`);
}

let queue: Promise<unknown> = Promise.resolve();
const run = (cmd: string, args: string[], timeoutMs: number) => new Promise<{ code: number; out: string }>(res => {
  execFile(cmd, args, { timeout: timeoutMs, encoding: 'utf8', env: { ...process.env, SAL_USE_VCLPLUGIN: 'svp' } }, (e: any, so, se) => res({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: `${so || ''}${se || ''}`.slice(-2000) }));
});

/** The PDF of an office file (converted when not cached); one LibreOffice run at a time, 3 minutes at most. */
export function officePdf(real: string): Promise<string> {
  const target = cachedPdfPath(real);
  if (existsSync(target)) return Promise.resolve(target);
  const job = queue.then(async () => {
    if (existsSync(target)) return target;
    const soffice = findSoffice();
    if (!soffice) throw new Error('LibreOffice is not installed on this machine (needed to preview office files)');
    mkdirSync(cacheDir(), { recursive: true, mode: 0o700 });
    pruneCache();
    const work = join(cacheDir(), `work-${process.pid}-${Date.now()}`);
    mkdirSync(work, { recursive: true });
    try {
      // its own LibreOffice profile: never touches the user's, and a running LibreOffice does not swallow the job
      const r = await run(soffice, ['--headless', '--norestore', '--nolockcheck', '--nodefault', `-env:UserInstallation=file://${join(stateDir(), 'libreoffice-profile')}`, '--convert-to', 'pdf', '--outdir', work, real], 180e3);
      const pdf = readdirSync(work).find(f => f.toLowerCase().endsWith('.pdf'));
      if (!pdf) throw new Error(`LibreOffice could not convert ${basename(real)}${r.out.trim() ? `: ${r.out.trim().split('\n').pop()}` : ''}`);
      renameSync(join(work, pdf), target);
      return target;
    } finally { rmSync(work, { recursive: true, force: true }); }
  });
  queue = job.catch(() => {});
  return job;
}

/** Converted PDFs older than 14 days go (the cache never holds more than a few hundred files of recent work). */
function pruneCache() {
  try {
    const now = Date.now();
    for (const f of readdirSync(cacheDir())) {
      const p = join(cacheDir(), f);
      try { if (now - statSync(p).mtimeMs > 14 * 86400e3) rmSync(p, { recursive: true, force: true }); } catch { /* gone */ }
    }
  } catch { /* none */ }
}

const unzip = (zip: string, entry: string) => new Promise<string | null>(res => {
  execFile('unzip', ['-p', zip, entry], { timeout: 20e3, encoding: 'utf8', maxBuffer: 8 << 20 }, (e, so) => res(e ? null : so));
});
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

/** Paragraph texts of the notes body placeholder of a notes slide (the slide image and the slide number are left out). */
export function notesText(xml: string): string {
  const shapes = xml.split(/<p:sp>/).slice(1);
  const body = shapes.filter(s => /<p:ph[^>]*type="body"/.test(s));
  const use = body.length ? body : shapes.filter(s => !/<p:ph[^>]*type="(sldImg|sldNum|hdr|ftr|dt)"/.test(s));
  const paras: string[] = [];
  for (const s of use) for (const p of s.split(/<a:p>|<a:p\s/).slice(1)) {
    const t = [...p.matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:br\s*\/>/g)].map(m => (m[1] !== undefined ? decode(m[1]) : '\n')).join('');
    paras.push(t);
  }
  return paras.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const relTarget = (rels: string, id: string) => new RegExp(`<Relationship[^>]*Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] || new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${id}"`).exec(rels)?.[1] || null;

/** Speaker notes of a .pptx in slide order: [{slide, text}] (slides without notes have text ''); null = not a pptx. */
export async function pptxNotes(real: string): Promise<{ slide: number; text: string }[] | null> {
  if (!/\.(pptx|ppsx)$/i.test(real)) return null;
  const pres = await unzip(real, 'ppt/presentation.xml');
  const presRels = await unzip(real, 'ppt/_rels/presentation.xml.rels');
  if (!pres || !presRels) return null;
  const ids = [...pres.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)].map(m => m[1]);
  const out: { slide: number; text: string }[] = [];
  for (let i = 0; i < ids.length && i < 500; i++) {
    const slidePath = relTarget(presRels, ids[i]);
    let text = '';
    if (slidePath) {
      const file = slidePath.replace(/^\/?(ppt\/)?/, '');
      const rels = await unzip(real, `ppt/${file.replace(/([^/]+)$/, '_rels/$1.rels')}`);
      const notes = rels ? /Type="[^"]*\/notesSlide"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Type="[^"]*\/notesSlide"/.exec(rels) : null;
      const target = notes ? (notes[1] || notes[2]) : null;
      if (target) {
        const np = target.startsWith('../') ? `ppt/${target.slice(3)}` : `ppt/${file.replace(/[^/]+$/, '')}${target}`;
        const xml = await unzip(real, np);
        if (xml) text = notesText(xml);
      }
    }
    out.push({ slide: i + 1, text });
  }
  return out;
}

/** For tests: the PDF bytes of a converted file. */
export const readPdf = (p: string) => readFileSync(p);
