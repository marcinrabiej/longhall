/** Codex app metadata is not prose. Keep it available separately from the answer,
 * without changing transcripts or treating arbitrary HTML/code as metadata. */
export function messageMetadata(text: string): { text: string; references: string[] } {
  const match = /(?:^|\n)\s*<oai-mem-citation>\s*<citation_entries>([\s\S]*?)<\/citation_entries>\s*<rollout_ids>[\s\S]*?<\/rollout_ids>\s*<\/oai-mem-citation>\s*$/.exec(text);
  if (!match) return { text, references: [] };
  const prefix = text.slice(0, match.index);
  // A quoted example in a fenced code block is user-visible content, not metadata.
  let fence = '';
  for (const line of prefix.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!m) continue;
    if (!fence) fence = m[1];
    else if (m[1][0] === fence[0] && m[1].length >= fence.length) fence = '';
  }
  if (fence) return { text, references: [] };
  const references = match[1].split('\n').map(s => s.trim()).filter(Boolean).map(s => s.replace(/\|note=\[([^\]]*)\]\s*$/, ' — $1'));
  if (!references.length) return { text, references: [] };
  return { text: prefix.trimEnd(), references };
}
