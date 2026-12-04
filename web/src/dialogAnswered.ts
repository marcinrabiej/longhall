// A dialog the user just answered in the panel (0.14.3). After answering a permission / question card the card goes
// away at once, but the session's `dialog` (read from the terminal screen) stays in the tree until the next machine
// snapshot (1.5 s and more through the laptop tunnel). The panel then showed a second chooser for the same, already
// answered question (the screen banner) and locked the composer. The answered dialog is hidden until it is gone.
import type { SessionNode } from './types';
import { getState } from './store';
import { findSession } from './util';

const answered = new Map<string, { id: string | null; at: number }>();
const key = (machine: string, sid: string) => `${machine}/${sid}`;
const dialogId = (s: Pick<SessionNode, 'dialog'> | null | undefined) => s?.dialog?.baseId || s?.dialog?.id || null;

/** Call after a successful answer (card or screen banner): remembers the dialog that was on the screen. */
export function markAnswered(machine: string, sessionId: string | null | undefined) {
  if (!sessionId) return;
  const s = findSession(getState().tree, machine, sessionId)?.session;
  answered.set(key(machine, sessionId), { id: dialogId(s), at: Date.now() });
}

/** The session's current dialog was just answered here: hide the banner and do not lock the composer for it. */
export function dialogAnswered(machine: string, s: Pick<SessionNode, 'sessionId' | 'dialog'> & { expiredRequest?: SessionNode['expiredRequest'] }): boolean {
  // 0.18.12: the answer did not take (the agent saw the dialog stay): show the dialog with its warning at once
  if (s.expiredRequest?.unapplied) { answered.delete(key(machine, s.sessionId)); return false; }
  const a = answered.get(key(machine, s.sessionId));
  if (!a) return false;
  const age = Date.now() - a.at;
  const id = dialogId(s);
  // the same dialog: hidden for up to 15 s (it normally disappears with the next snapshot); a dialog not seen yet at
  // answer time: only the first 3 s (a NEW question right after must show)
  if (id && a.id ? id === a.id && age < 15e3 : age < 3e3) return true;
  if (age > 15e3 || (id && a.id && id !== a.id)) answered.delete(key(machine, s.sessionId));
  return false;
}
