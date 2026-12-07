// The text in the composer is kept per session in this browser (localStorage) and follows the box a moment later, from
// an effect. 0.23.40: a view closed in that moment (the user goes to another session right after Enter) left the sent
// text stored, and it came back into the box; a send refused after the view was closed lost the text.

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export const composerKey = (machine: string, sessionId: string) => `longhall-draft:${machine}/${sessionId}`;

export function storeDraft(key: string, text: string, store: Store = localStorage) {
  try { if (text) store.setItem(key, text); else store.removeItem(key); } catch {}
}

/** The text a refused send gives back goes before whatever was typed meanwhile. */
export const withGivenBack = (current: string, msg: string) => (current.trim() ? `${msg}\n\n${current}` : msg);

/**
 * Gives the text of a refused send back to its session: to the open composer of that session (it marks the event as
 * taken), else to the stored draft, where the session's composer finds it.
 */
export function giveBack(machine: string, sessionId: string, msg: string, store: Store = localStorage, target: EventTarget = window) {
  if (!msg) return;
  const detail = { machine, sessionId, text: msg, front: true, taken: false };
  target.dispatchEvent(new CustomEvent('longhall:compose', { detail }));
  if (detail.taken) return;
  const key = composerKey(machine, sessionId);
  let current = '';
  try { current = store.getItem(key) || ''; } catch {}
  storeDraft(key, withGivenBack(current, msg), store);
}
