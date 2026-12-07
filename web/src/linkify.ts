// Links in the text of decision forms (0.18.27): questions, option descriptions and previews are plain text from an
// agent, so only http(s) addresses and Markdown links to them become links; every other scheme stays text.

export type LinkPart = { text: string; href?: string };

/** Longhall.app loads a local new-window link in its only window (PanelWindow.swift), which replaces the panel. */
export const IN_MAC_APP = typeof navigator !== 'undefined' && /LonghallMac\//.test(navigator.userAgent);
const LOCAL = new Set(['localhost', '127.0.0.1']);

/** The normalised address when it may be a link: http(s), a host, no user:password@ (it can pose as another host). */
export function safeHref(raw: string, opts: { noLocal?: boolean } = {}): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) return null;
  if (opts.noLocal && LOCAL.has(u.hostname)) return null;
  return u.href;
}

// [label](destination "title") with any destination (others stay text as a whole), or a bare address
const TOKEN = /\[([^[\]\n]+)\]\(\s*(<[^<>\n]*>|(?:[^\s()]|\([^\s()]*\))*)(?:\s+"[^"\n]*")?\s*\)|https?:\/\/[^\s<>"`„”“«»]+/gi;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
const count = (s: string, c: string) => s.split(c).length - 1;

/** A bare address without the sentence around it: final punctuation, and a closing bracket opened before the address. */
function trimBare(s: string): string {
  for (;;) {
    const c = s[s.length - 1];
    if ('.,;:!?\'*'.includes(c) || (CLOSERS[c] && count(s, c) > count(s, CLOSERS[c]))) s = s.slice(0, -1);
    else return s;
  }
}

const hostOf = (s: string) => { try { return new URL(s).hostname.replace(/^www\./, '').toLowerCase(); } catch { return null; } };
/** A label written as an address of another host shows the real address instead (a form is where decisions are made). */
function shownLabel(label: string, href: string): string {
  const t = label.trim();
  if (!/^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#:]\S*)?$/i.test(t)) return label;
  return hostOf(/^https?:\/\//i.test(t) ? t : `https://${t}`) === hostOf(href) ? label : href;
}

/** The text cut into plain parts and links; joined `text` of a text without links is the text itself. */
export function linkParts(text: string, opts: { noLocal?: boolean } = {}): LinkPart[] {
  const out: LinkPart[] = [];
  let plain = '';
  let at = 0;
  const flush = () => { if (plain) out.push({ text: plain }); plain = ''; };
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    plain += text.slice(at, m.index);
    at = m.index + m[0].length;
    if (m[1] !== undefined) {
      const dest = m[2].replace(/^<|>$/g, '');
      const href = /^https?:\/\//i.test(dest) ? safeHref(dest, opts) : null;
      if (href) { flush(); out.push({ text: shownLabel(m[1], href), href }); } else plain += m[0];
      continue;
    }
    // part of another scheme or word (view-source:https://..., xhttp://...): text
    if (m.index > 0 && /[\w:/.+-]/.test(text[m.index - 1])) { plain += m[0]; continue; }
    const url = trimBare(m[0]);
    const href = safeHref(url, opts);
    if (!href) { plain += m[0]; continue; }
    flush();
    out.push({ text: url, href });
    at = m.index + url.length;
    TOKEN.lastIndex = at;
  }
  plain += text.slice(at);
  flush();
  return out;
}
