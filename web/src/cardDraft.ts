// 0.18.12: what was picked and typed in a permission / question card survives a reload and the card
// going away (seen 19.11.2026: a dictated "Other answer" was gone after Deny; the card's state lived only in the
// component). Kept in this browser per machine and request id until the hub confirmed the answer; 48 h at most.

export type CardDraft = { answers: string[][]; other: string[]; msg: string; denyOpen: boolean; at: number };

const PREFIX = 'longhall-card-draft:';
export const DRAFT_KEEP_MS = 48 * 3600_000;
const key = (machine: string, id: string) => `${PREFIX}${machine}/${id}`;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
const ls = (): Store | null => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

/** Anything worth keeping: a pick, a typed text or an opened reason field with text. */
export function draftEmpty(d: Pick<CardDraft, 'answers' | 'other' | 'msg'>): boolean {
  return !d.answers.some(a => a?.length) && !d.other.some(o => o?.trim()) && !d.msg.trim();
}

export function loadDraft(machine: string, id: string, store: Store | null = ls(), now = Date.now()): CardDraft | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key(machine, id));
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || typeof d.at !== 'number' || now - d.at > DRAFT_KEEP_MS) { store.removeItem(key(machine, id)); return null; }
    return {
      answers: Array.isArray(d.answers) ? d.answers.map((a: any) => (Array.isArray(a) ? a.filter((x: any) => typeof x === 'string') : [])) : [],
      other: Array.isArray(d.other) ? d.other.map((o: any) => (typeof o === 'string' ? o : '')) : [],
      msg: typeof d.msg === 'string' ? d.msg : '',
      denyOpen: d.denyOpen === true,
      at: d.at,
    };
  } catch { return null; }
}

export function saveDraft(machine: string, id: string, d: Omit<CardDraft, 'at'>, store: Store | null = ls(), now = Date.now()) {
  if (!store) return;
  try {
    if (draftEmpty(d)) store.removeItem(key(machine, id));
    else store.setItem(key(machine, id), JSON.stringify({ ...d, at: now }));
  } catch { /* storage full or blocked: the card still works */ }
}

export function clearDraft(machine: string, id: string, store: Store | null = ls()) {
  try { store?.removeItem(key(machine, id)); } catch {}
}

/** Drops drafts older than 48 h (called once when the panel starts). */
export function pruneDrafts(store: Store | null = ls(), now = Date.now()) {
  if (!store) return;
  try {
    const old: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      try { const d = JSON.parse(store.getItem(k) || 'null'); if (!d || typeof d.at !== 'number' || now - d.at > DRAFT_KEEP_MS) old.push(k); } catch { old.push(k); }
    }
    for (const k of old) store.removeItem(k);
  } catch {}
}
