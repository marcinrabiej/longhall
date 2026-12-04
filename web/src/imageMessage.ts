/** Antigravity recognizes bare pasted image paths as terminal attachments, changing
 * the draft before the guarded send can compare it. An explicit file reference keeps
 * the text stable; its multimodal file viewer opens the image when processing it. */
export function imageMessage(text: string, paths: string[], antigravity: boolean): string {
  if (!paths.length) return text;
  const refs = antigravity ? paths.map(path => `Attached image: ${JSON.stringify(path)} (open with the image viewer).`) : paths;
  return `${text}${text.trim() ? '\n\n' : ''}${refs.join('\n')}`;
}
