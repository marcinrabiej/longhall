// 0.16.19: Deny on a question card never drops what was picked. A Deny of a form with picked answers or a typed
// "Other answer" (seen 9.11.2026: an answer with a note came back to the coordinator as a bare "clicked Deny") sends
// them to Claude in the denial message, and the panel tells the audit how the decision was made (button or Enter, how
// many answers were picked), so a disputed Deny can be traced.

export type AskQ = { question: string };

/**
 * 0.27.7 (owner, 9.12.2026: "a simple way to close the form - the double Deny is painful; I want to just answer with
 * everything I have; you went to the choices too fast while I still had questions"): a question card closes in one click,
 * or with a reply in the user's own words. Claude gets this text when the form is closed without a reply.
 */
/** 0.27.9: a question left open when the form is sent with the others answered */
export const NOT_ANSWERED = '(not answered)';
export const CLOSE_FORM_MSG = 'The user closed this form in the Longhall panel without answering. Do not ask it again now: wait for their next message.';

/** Picked answers of a question card as a note for the denial message; null when nothing was picked or typed. */
export function pickedNote(questions: AskQ[], choices: string[]): string | null {
  const lines = questions.map((q, i) => (choices[i] || '').trim() ? `- "${q.question}": ${choices[i].trim()}` : null).filter(Boolean);
  if (!lines.length) return null;
  return `Answers picked in the Longhall form before Deny (the user did not send them as the answer; ask again if unsure):\n${lines.join('\n')}`;
}

/** Denial message: the typed reason, plus the picked answers of a question card. undefined = the agent's default text. */
export function denyMessage(reason: string, note: string | null): string | undefined {
  const r = reason.trim();
  if (!note) return r || undefined;
  return `${r || 'The user clicked Deny in the Longhall panel.'}\n\n${note}`;
}

/** What the audit gets about the click: which control sent the decision, picked answers, typed "Other" characters. */
export type RespondUi = { via: 'button' | 'enter'; picked: number; otherChars: number };
export function respondUi(via: 'button' | 'enter', picked: number, other: string[]): RespondUi {
  return { via, picked, otherChars: other.reduce((n, o) => n + (o?.trim().length || 0), 0) };
}
