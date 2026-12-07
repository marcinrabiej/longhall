// 0.26.1: an answered (or denied) form in the conversation folds to one line - what was asked and what was answered -
// in the panel and on the phone; a tap opens the whole form. Pure helpers, unit-tested.

const clip = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
/** Image references a form answer can carry (0.26.1, attachImageRef) shown as "image" in the folded line. */
const IMAGE_REF = /^Attached image: "[^"]*"( \(open it to see it\))?$/gm;

/** One question's part of the folded line: "Header: answer" (the question itself when it has no header). */
export function foldPart(q: { question: string; header?: string }, answer: string): string {
  const images = (answer.match(IMAGE_REF) || []).length;
  const text = answer.replace(IMAGE_REF, '').trim();
  const shown = [text, images ? (images === 1 ? '[image]' : `[${images} images]`) : ''].filter(Boolean).join(' ');
  return `${clip(q.header || q.question, 48)}: ${clip(shown || '(no answer)', 120)}`;
}

/** The folded line of a whole form: its questions' parts joined, or "Denied" with the first question. */
export function foldSummary(questions: { question: string; header?: string }[], answers: string[], denied = false): string {
  if (!questions.length) return denied ? 'Denied' : 'Answered';
  if (denied) return clip(questions[0].header || questions[0].question, 80) + (questions.length > 1 ? ` (+${questions.length - 1})` : '');
  return questions.map((q, i) => foldPart(q, answers[i] ?? '')).join(' · ');
}

/** 0.26.1: an image pasted into a form's free-text answer is uploaded to the session's machine and named in the answer
 * by this line (the agent opens the file); the field shows a thumbnail for it. */
export const imageRef = (path: string) => `Attached image: ${JSON.stringify(path)} (open it to see it)`;
export function withImageRef(text: string, path: string): string {
  const t = text.replace(/\s+$/, '');
  return `${t}${t ? '\n' : ''}${imageRef(path)}`;
}
export function withoutImageRef(text: string, path: string): string {
  return text.split('\n').filter(l => l !== imageRef(path)).join('\n').replace(/\s+$/, '');
}
/** Image files of a paste or a file picker (others ignored). */
export const imageFiles = (files: FileList | File[] | null | undefined): File[] => [...(files || [])].filter(f => f.type.startsWith('image/'));
/** The typed text and the image references of an answer apart (the field shows only the text, thumbnails the images). */
export function splitImageRefs(text: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const rest = text.split('\n').filter(l => { const m = /^Attached image: ("(?:[^"\\]|\\.)*") \(open it to see it\)$/.exec(l); if (!m) return true; try { paths.push(JSON.parse(m[1])); return false; } catch { return true; } });
  return { text: rest.join('\n').replace(/\s+$/, ''), paths };
}
export const joinImageRefs = (text: string, paths: string[]) => paths.reduce((t, p) => withImageRef(t, p), text);
