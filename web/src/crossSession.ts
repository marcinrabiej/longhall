// Messages from other Claude sessions (0.16.7): Claude Code delivers them as a user entry with a
// <cross-session-message from="uds:..." from-name="..." from-mode="..."> tag, wrapped in its own lead line ("Another
// Claude session sent a message:") and a guidance paragraph for the model ("This came from another Claude session...").
// A queued one (sent while the session works) is the bare tag. The panel showed all of it as raw XML in a user bubble;
// it is parsed here and shown as a folded card (sender + the start of the text). Pure functions (web/test).

export interface CrossSessionMsg { fromName: string | null; from: string | null; mode: string | null; body: string }
export interface CrossSessionParsed { messages: CrossSessionMsg[]; rest: string }

const TAG = /<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g;
const ATTR = /([\w-]+)="([^"]*)"/g;
const LEAD = /^\s*Another Claude session sent a message:\s*$/gm;
// the harness's guidance after the message, up to the end of its paragraph(s)
const GUIDANCE = /This came from another Claude session\b[\s\S]*?(?:permission laundering\.|\n\s*\n|$)/g;

export const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** null when the text has no cross-session tag; otherwise the messages and any other text left (trimmed). */
export function parseCrossSession(text: string): CrossSessionParsed | null {
  if (!text || !text.includes('<cross-session-message')) return null;
  const messages: CrossSessionMsg[] = [];
  const rest = text.replace(TAG, (_m, attrs: string, body: string) => {
    const a: Record<string, string> = {};
    for (const m of attrs.matchAll(ATTR)) a[m[1]] = unescape(m[2]);
    messages.push({ fromName: a['from-name'] || null, from: a.from || null, mode: a['from-mode'] || null, body: body.replace(/^\n+|\n+$/g, '') });
    return '\n';
  });
  if (!messages.length) return null;
  return { messages, rest: rest.replace(LEAD, '').replace(GUIDANCE, '').trim() };
}

/** Who sent it: the session name, else a short form of the address (never the whole socket path). */
export function senderLabel(m: CrossSessionMsg): string {
  if (m.fromName) return m.fromName;
  if (!m.from) return 'another session';
  const sock = /([^/]+)\.sock$/.exec(m.from);
  return sock ? `session ${sock[1]}` : m.from.replace(/^\w+:/, '').slice(0, 40);
}

/** The first line of the text, at most n characters. */
export function bodyPreview(body: string, n = 140): string {
  const line = body.split('\n').map(l => l.trim()).find(Boolean) || '';
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
}

// 0.16.11: messages another sender put into the session as plain text - the dispatcher's MCP `sessions send` (also
// delivered later by the hub's inbox) - not with Claude Code's cross-session tag. The hub lists them (the audit of
// sends by non-panel actors); a user entry with the same text is folded the same way. Without the list (older hub,
// history from before it) a leading "Od X:" / "From X:" / "Do X od Y:" line marks one.

export interface Relayed { at: string; actor: string; text: string }

const norm = (t: string) => t.replace(/\s+/g, ' ').trim();

/** Who sent it, from the hub's actor: "service:dispatcher (inbox #3)" -> "dispatcher". */
export const actorLabel = (actor: string) => actor.replace(/^service:/, '').replace(/^session:/, '').replace(/ \(inbox #\d+\)$/, '');

// the name after Od/From/Do starts with a capital letter ("From the logs: …" typed by the user is not a sender)
const NAME = '[A-ZĄĆĘŁŃÓŚŹŻ][^:\\n]{0,39}';
const PREFIX = new RegExp(`^\\s*((?:Od|From) ${NAME}|Do ${NAME} od ${NAME}):\\s*`);

/** The sender's phrase at the start ("Od Jarla", "Do Jarla od Longhall"), or null. */
export function prefixSender(text: string): string | null {
  const m = PREFIX.exec(text || '');
  return m ? m[1].trim() : null;
}

/** Index of the hub's list by normalized text. */
export function relayIndex(list: Relayed[]): Map<string, Relayed> {
  const m = new Map<string, Relayed>();
  for (const r of list) { const k = norm(r.text); if (k && !m.has(k)) m.set(k, r); }
  return m;
}

/** The folded form of a user entry sent by someone else, or null for the user's own message. */
export function relayedOf(text: string, idx: Map<string, Relayed> | null): CrossSessionMsg & { via: string | null } | null {
  if (!text) return null;
  const r = idx?.get(norm(text)) || null;
  const phrase = prefixSender(text);
  if (!r && !phrase) return null;
  const via = r ? actorLabel(r.actor) : null;
  // the sender's phrase is the card's head - not repeated in the text
  return { fromName: phrase || via, from: r?.actor || null, mode: null, body: (phrase ? text.replace(PREFIX, '') : text).trim(), via };
}
