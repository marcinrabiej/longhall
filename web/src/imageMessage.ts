/** Antigravity recognizes bare pasted image paths as terminal attachments, changing
 * the draft before the guarded send can compare it. An explicit file reference keeps
 * the text stable; its multimodal file viewer opens the image when processing it. */
export function imageMessage(text: string, paths: string[], antigravity: boolean): string {
  if (!paths.length) return text;
  const refs = antigravity ? paths.map(path => `Attached image: ${JSON.stringify(path)} (open with the image viewer).`) : paths;
  // 0.26.9: an image without text needs a word first: a message that is only "/path/to/image" starts with "/" and the
  // hub refuses it as a slash command ("Send a plain message")
  const lead = text.trim() ? `${text}\n\n` : antigravity ? '' : paths.length === 1 ? 'Attached image:\n' : 'Attached images:\n';
  return `${lead}${refs.join('\n')}`;
}
