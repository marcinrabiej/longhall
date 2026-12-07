/** Outstanding decisions on a session snapshot, independent of the tool that produced them. */
export function sessionWaiting(session: {
  state: string; stale?: boolean; pending?: number; dialog?: unknown;
  openFormIds?: string[]; codex?: { openQuestionCount?: number } | null;
}) {
  const live = !session.stale && session.state !== 'ended' && session.state !== 'restarting';
  const requests = live ? session.pending || 0 : 0;
  const forms = live ? session.openFormIds?.length ?? session.codex?.openQuestionCount ?? 0 : 0;
  const dialog = live && !requests && !!session.dialog;
  return { forms, dialog, count: requests + forms + Number(dialog) };
}
