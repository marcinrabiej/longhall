import type { Block, Entry } from './types';

export type AsyncQuestion = Extract<Block, { kind: 'async_question' }>;
const PREFIX = 'Answer to Codex question ';

/** A normal human message, with a stable reference for history/reload display only.
 * This marker is not a permission response or an authorization token. */
export function asyncAnswerText(q: AsyncQuestion, answers: string[]): string {
  if (answers.length !== q.questions.length || answers.some(a => !a.trim())) throw new Error('Answer each question before sending.');
  return `${PREFIX}${JSON.stringify(q.id)}\n\n${q.questions.map((question, i) => `${question.title}\nAnswer: ${answers[i].trim()}`).join('\n\n')}`;
}

/** Denial is explicit and never submits selected options as approval. */
export function asyncDenialText(q: AsyncQuestion, reason: string): string {
  return `${PREFIX}${JSON.stringify(q.id)}\n\nThe user declined this form. Do not treat any selected options as approval.\n${q.questions.map(question => question.title).join('\n')}${reason.trim() ? `\nReason: ${reason.trim()}` : ''}`;
}

export function answeredAsyncQuestions(entries: Entry[]): Set<string> {
  const ids = new Set<string>();
  for (const e of entries) {
    if (e.type !== 'user' || e.isMeta) continue;
    for (const b of e.blocks) {
      if (b.kind !== 'text' || !b.text.startsWith(PREFIX)) continue;
      try {
        const id = JSON.parse(b.text.split('\n')[0].slice(PREFIX.length));
        if (typeof id === 'string') ids.add(id);
      } catch { /* ordinary user text */ }
    }
  }
  return ids;
}
