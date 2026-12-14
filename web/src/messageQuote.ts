// 0.28.0 (owner, 9.12.2026: at #10240 the mail to approve was in the form's option preview, but the phone showed no
// previews and the desktop showed it as raw monospace text): a preview that is a message - header lines (To / Subject,
// Polish Do / Temat, CC, BCC, Attachments...) then the text - is shown as a formatted quote above the options.

const HEADER = /^(od|do|dw|udw|cc|bcc|temat|załączniki|zalaczniki|odpowiedź do|from|to|subject|attachments|reply-to)\s*:\s*(.*)$/i;
const ADDRESSING = new Set(['do', 'to', 'temat', 'subject']);

export interface MessageParts { headers: [string, string][]; body: string }

/** The header lines and the text of a message-shaped preview, or null when it is not one. */
export function parseMessage(text?: string | null): MessageParts | null {
  if (!text || !text.trim()) return null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const headers: [string, string][] = [];
  for (; i < lines.length; i++) {
    const m = HEADER.exec(lines[i].trim());
    if (!m) break;
    headers.push([m[1], m[2].trim()]);
  }
  if (!headers.some(([k]) => ADDRESSING.has(k.toLowerCase()))) return null;
  const body = lines.slice(i).join('\n').replace(/^\s*\n/, '').trimEnd();
  if (!body.trim()) return null;
  return { headers, body };
}

/** The first message-shaped preview among a question's options (the one quoted above them). */
export function quotedPreview(options: { preview?: string }[] | undefined): { text: string; msg: MessageParts } | null {
  for (const o of options || []) { const msg = parseMessage(o.preview); if (msg) return { text: (o.preview || '').trim(), msg }; }
  return null;
}
