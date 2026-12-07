// Messages sent from the panel and not yet in the transcript (0.14.1): the composer clears right after Enter and the
// conversation shows the message at once ("sending…", then "sent"); it disappears when the transcript has the same
// user message (or a minute after the session stopped working). On a failed send the composer gets the text back.
import { useSyncExternalStore } from 'react';

/**
 * `text`/`match`: the typed text; attached images are `previews` (object URLs of the pasted blobs, shown as thumbnails
 * in every pending state), never a "[n images]" note in the text: a Claude Code message queued during a turn showed
 * that note instead of its images until Claude Code took it (30.11.2026).
 */
export interface PendingMsg { id: number; key: string; text: string; match: string; images: number; previews?: string[]; at: number; status: 'sending' | 'sent' | 'steered' | 'accepted' | 'failed';
  /** 0.26.14: why a send failed for good (the message stays in the conversation with Retry and Edit), or what it waits for while retrying */ error?: string; waiting?: string }

let list: PendingMsg[] = [];
let seq = 0;
const subs = new Set<() => void>();
const emit = () => { for (const f of subs) f(); };
const EXPIRE_MS = 60e3;
const RECHECK_MS = 5e3;

export function addPending(key: string, text: string, images: Blob[] = []): number {
  const id = ++seq;
  list = [...list, { id, key, text, match: text, images: images.length, previews: images.map(blob => URL.createObjectURL(blob)), at: Date.now(), status: 'sending' }];
  emit();
  return id;
}
/** 0.26.14: a send the hub refused for good stays in the conversation (never expires) until Retry, Edit or a match. */
export function markFailed(id: number, error: string) {
  list = list.map(p => (p.id === id ? { ...p, status: 'failed' as const, error, waiting: undefined } : p));
  emit();
}
/** 0.26.14: back to "sending" (Retry), optionally with what it waits for ("Waiting for the machine…"). */
export function markSending(id: number, waiting?: string) {
  list = list.map(p => (p.id === id ? { ...p, status: 'sending' as const, error: undefined, waiting } : p));
  emit();
}
export function markSent(id: number, status: Exclude<PendingMsg['status'], 'sending'> = 'sent', ttlMs = EXPIRE_MS) {
  list = list.map(p => (p.id === id ? { ...p, status } : p));
  emit();
  expireLater(id, ttlMs);
}
// 0.19.2: Claude Code holds a message typed during a turn in its own queue and writes it to the transcript only when it
// takes it, which can be many minutes later: a fixed timeout hid messages that were still waiting
const settledAt = new Map<string, number | null>(); // null = the session is busy now
export function setSessionBusy(key: string, busy: boolean, now = Date.now()) {
  if (busy) settledAt.set(key, null);
  else if (settledAt.get(key) === null) settledAt.set(key, now);
}
/** A pending message may go only when its session is not busy and has had a moment to take what it queued. */
export function mayExpire(key: string, now = Date.now(), graceMs = EXPIRE_MS) {
  const at = settledAt.get(key);
  return at === undefined || (at !== null && now - at >= graceMs);
}
function expireLater(id: number, ms: number) {
  const t = setTimeout(() => {
    const p = list.find(x => x.id === id);
    if (!p) return;
    if (mayExpire(p.key)) removePending(id); else expireLater(id, RECHECK_MS);
  }, ms);
  (t as any).unref?.();
}
export const pendingOf = (key: string) => list.filter(p => p.key === key);
export function removePending(id: number) {
  const message = list.find(p => p.id === id);
  if (!message) return;
  message.previews?.forEach(url => URL.revokeObjectURL(url));
  list = list.filter(p => p.id !== id);
  emit();
}

// a "!" command is in the transcript without the space the user may or may not have typed after the "!"
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/^! /, '!');
/** Pending messages of a session not yet matched by a user message in the transcript. */
export function unmatched(pending: PendingMsg[], userTexts: { text: string; time: string | null; uploads?: unknown[]; images?: unknown[] }[]): PendingMsg[] {
  return pending.filter(p => !userTexts.some(u => {
    // 0.18.33: a message that joined a running turn is in the transcript after the current step, which can take minutes
    if (u.time && Date.parse(u.time) < p.at - 120e3) return false;
    if (p.previews?.length && p.images !== (u.images?.length ?? 0) + (u.uploads?.length ?? 0)) return false;
    if (norm(u.text) === norm(p.match)) return true;
    // images only: any newer user message with images or uploads
    return !p.match.trim() && p.images > 0 && ((u.uploads?.length ?? 0) + (u.images?.length ?? 0)) > 0;
  }));
}

const empty: PendingMsg[] = [];
let cacheKey = ''; let cacheList = list; let cacheVal: PendingMsg[] = empty;
export function usePending(key: string): PendingMsg[] {
  return useSyncExternalStore(cb => { subs.add(cb); return () => { subs.delete(cb); }; }, () => {
    if (cacheKey !== key || cacheList !== list) { cacheKey = key; cacheList = list; const v = list.filter(p => p.key === key); cacheVal = v.length ? v : empty; }
    return cacheVal;
  });
}

/**
 * 0.26.10: a sent message the phone cannot find in what it read is taken when the session is idle and the transcript
 * already has an entry newer than the message: Claude Code empties its queue before it goes idle. Before, such a bubble
 * stayed until a timer saw the session go idle while its view was open, so after a long turn it often stayed for good.
 * `marginMs` absorbs a small clock difference between the phone and the session's machine.
 */
export function takenWhileAway(p: PendingMsg, idle: boolean, lastEntryAt: number | null, marginMs = 5000): boolean {
  return idle && p.status !== 'sending' && p.status !== 'failed' && lastEntryAt != null && lastEntryAt > p.at + marginMs;
}

