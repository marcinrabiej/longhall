// Idempotent merge of armory settings fragments into a Claude Code settings file (user ~/.claude/settings.json or a
// project's .claude/settings.local.json). Longhall owns only the keys and array entries it added, recorded in an
// ownership state; everything else is left untouched, key order included (new keys go to the end of their object).
//
// Fragment file (settings/<name>.json in an armory) - any subset of:
//   { "statusLine": {...}, "env": {"KEY": "value"}, "hooks": {"<Event>": [<matcher group>, ...]},
//     "permissions": {"allow": ["rule", ...], "deny": ["rule", ...]} }
// Internal items (team delivery into project-local settings): enabledPlugins.<id>, extraKnownMarketplaces.<name>.
import { deepEqual, stableStringify, clone, serializeJson } from './util.mjs';

export type ItemKind = 'key' | 'elem';
/** key = one object key at `path` (value replaced as a whole); elem = one entry (deep-equal) of the array at `path`. */
export interface DesiredItem { kind: ItemKind; path: string[]; value: any; from: string }
export interface OwnedItem extends DesiredItem {
  /** true = Longhall added (or took over) the value; false = the same value was already there (never removed by Longhall) */
  added: boolean;
  /** key taken over from the user (takeOver): the value it replaced, restored when the fragment goes away */
  previous?: any;
}
export interface OwnedState { items: OwnedItem[]; created: string[][]; createdFile?: boolean }
export interface Conflict { id: string; path: string; kind: ItemKind; reason: string; from: string }
export interface Drift { id: string; path: string; kind: 'modified' | 'removed'; expected: any; actual: any; from: string }

export const FRAGMENT_TYPES = ['statusLine', 'hooks', 'env', 'permissions.allow', 'permissions.deny'] as const;

export const emptyOwned = (): OwnedState => ({ items: [], created: [] });
export const itemId = (it: { kind: ItemKind; path: string[]; value?: any }) => it.kind === 'key' ? `key:${it.path.join('.')}` : `elem:${it.path.join('.')}:${stableStringify(it.value)}`;
export const itemLabel = (it: { kind: ItemKind; path: string[]; value?: any }) => it.kind === 'key' ? it.path.join('.') : `${it.path.join('.')}[] ${typeof it.value === 'string' ? it.value : stableStringify(it.value).slice(0, 120)}`;

/** Items of one fragment; unsupported keys are reported, never applied. */
export function fragmentItems(data: any, from: string, opts: { internal?: boolean } = {}): { items: DesiredItem[]; errors: string[] } {
  const items: DesiredItem[] = [];
  const errors: string[] = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { items, errors: [`${from}: a fragment must be a JSON object`] };
  for (const [k, v] of Object.entries<any>(data)) {
    if (k === '$schema' || k === '_comment' || k === 'description') continue;
    if (k === 'statusLine') {
      if (!v || typeof v !== 'object') errors.push(`${from}: statusLine must be an object`);
      else items.push({ kind: 'key', path: ['statusLine'], value: v, from });
    } else if (k === 'env') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { errors.push(`${from}: env must be an object`); continue; }
      for (const [ek, ev] of Object.entries(v)) {
        if (typeof ev !== 'string') errors.push(`${from}: env.${ek} must be a string`);
        else items.push({ kind: 'key', path: ['env', ek], value: ev, from });
      }
    } else if (k === 'hooks') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { errors.push(`${from}: hooks must be an object of events`); continue; }
      for (const [ev, groups] of Object.entries<any>(v)) {
        if (!Array.isArray(groups)) { errors.push(`${from}: hooks.${ev} must be an array`); continue; }
        for (const g of groups) {
          if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) errors.push(`${from}: hooks.${ev} entries need a "hooks" array`);
          else items.push({ kind: 'elem', path: ['hooks', ev], value: g, from });
        }
      }
    } else if (k === 'permissions') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { errors.push(`${from}: permissions must be an object`); continue; }
      for (const [pk, pv] of Object.entries<any>(v)) {
        if (pk !== 'allow' && pk !== 'deny') { errors.push(`${from}: permissions.${pk} is not a supported fragment type (allow, deny)`); continue; }
        if (!Array.isArray(pv) || pv.some(x => typeof x !== 'string')) { errors.push(`${from}: permissions.${pk} must be an array of rules`); continue; }
        for (const r of pv) items.push({ kind: 'elem', path: ['permissions', pk], value: r, from });
      }
    } else if (opts.internal && k === 'enabledPlugins' && v && typeof v === 'object') {
      for (const [id, on] of Object.entries(v)) items.push({ kind: 'key', path: ['enabledPlugins', id], value: on, from });
    } else if (opts.internal && k === 'extraKnownMarketplaces' && v && typeof v === 'object') {
      for (const [name, m] of Object.entries(v)) items.push({ kind: 'key', path: ['extraKnownMarketplaces', name], value: m, from });
    } else {
      errors.push(`${from}: "${k}" is not a supported fragment type (${FRAGMENT_TYPES.join(', ')})`);
    }
  }
  return { items, errors };
}

/** Joins items of several fragments; for the same key the later fragment wins (reported), duplicate entries collapse. */
export function combineItems(lists: DesiredItem[][]): { items: DesiredItem[]; overlaps: string[] } {
  const map = new Map<string, DesiredItem>();
  const overlaps: string[] = [];
  for (const list of lists) for (const it of list) {
    const id = itemId(it);
    const prev = map.get(id);
    if (prev && it.kind === 'key' && !deepEqual(prev.value, it.value)) overlaps.push(`${it.path.join('.')}: ${it.from} overrides ${prev.from}`);
    if (prev) map.delete(id);
    map.set(id, it);
  }
  return { items: [...map.values()], overlaps };
}

// ---------- object helpers ----------

const isObj = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);

function getAt(o: any, path: string[]): any {
  let cur = o;
  for (const k of path) { if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined; cur = cur[k]; }
  return cur;
}

/** Makes sure the containers along `path` exist; records the ones it creates. Returns false when a non-object is in the way. */
function ensure(o: any, path: string[], created: string[][], leafArray: boolean): any {
  let cur = o;
  for (let i = 0; i < path.length; i++) {
    const k = path[i];
    const last = i === path.length - 1;
    if (!Object.prototype.hasOwnProperty.call(cur, k)) {
      cur[k] = last && leafArray ? [] : {};
      created.push(path.slice(0, i + 1));
    }
    cur = cur[k];
    if (last ? (leafArray ? !Array.isArray(cur) : !isObj(cur)) : !isObj(cur)) return null;
  }
  return cur;
}

function setKey(o: any, path: string[], value: any, created: string[][]): boolean {
  const parent = path.length > 1 ? ensure(o, path.slice(0, -1), created, false) : o;
  if (!parent) return false;
  parent[path[path.length - 1]] = clone(value);
  return true;
}

function deleteKey(o: any, path: string[]) {
  const parent = path.length > 1 ? getAt(o, path.slice(0, -1)) : o;
  if (isObj(parent)) delete parent[path[path.length - 1]];
}

/** Removes empty containers that Longhall created (deepest first); returns the containers that still exist. */
function prune(o: any, created: string[][]): string[][] {
  const keep: string[][] = [];
  for (const p of [...created].sort((a, b) => b.length - a.length)) {
    const v = getAt(o, p);
    if (v === undefined) continue;
    const empty = Array.isArray(v) ? v.length === 0 : isObj(v) && Object.keys(v).length === 0;
    if (empty) deleteKey(o, p); else keep.push(p);
  }
  return keep.reverse();
}

// ---------- merge ----------

export interface MergeOpts { takeOver?: boolean; overwriteDrift?: boolean }
export interface MergeResult {
  /** new file text; null = the file does not exist (and should not, or should be removed when `remove`) */
  text: string | null;
  remove: boolean;
  changed: boolean;
  owned: OwnedState;
  conflicts: Conflict[];
  drift: Drift[];
  notes: string[];
  error?: string;
}

/** Drift of owned items against the current settings object: modified or removed outside Longhall. */
export function driftOf(cur: any, owned: OwnedState | null): Drift[] {
  const out: Drift[] = [];
  for (const it of owned?.items || []) {
    if (!it.added) continue;
    if (it.kind === 'key') {
      const v = getAt(cur, it.path);
      if (v === undefined) out.push({ id: itemId(it), path: it.path.join('.'), kind: 'removed', expected: it.value, actual: undefined, from: it.from });
      else if (!deepEqual(v, it.value)) out.push({ id: itemId(it), path: it.path.join('.'), kind: 'modified', expected: it.value, actual: v, from: it.from });
    } else {
      const arr = getAt(cur, it.path);
      if (!Array.isArray(arr) || !arr.some(x => deepEqual(x, it.value))) out.push({ id: itemId(it), path: itemLabel(it), kind: 'removed', expected: it.value, actual: undefined, from: it.from });
    }
  }
  return out;
}

export function parseSettings(text: string | null): { ok: true; value: any } | { ok: false; error: string } {
  if (text === null || text.trim() === '') return { ok: true, value: {} };
  try {
    const v = JSON.parse(text);
    if (!isObj(v)) return { ok: false, error: 'settings file is not a JSON object' };
    return { ok: true, value: v };
  } catch (e: any) { return { ok: false, error: `settings file is not valid JSON: ${e.message}` }; }
}

/**
 * Merge. Removals first: owned items no longer desired are removed only while they still hold the value Longhall
 * wrote (a key taken over gets its previous value back); then desired items: missing ones are added, owned ones are
 * updated, values changed on the node are drift (kept unless `overwriteDrift`), user values in the way are conflicts
 * (kept unless `takeOver`). Applying the same fragments twice changes nothing.
 */
export function merge(currentText: string | null, ownedPrev: OwnedState | null, desired: DesiredItem[], opts: MergeOpts = {}): MergeResult {
  const parsed = parseSettings(currentText);
  const owned0 = ownedPrev || emptyOwned();
  const base: MergeResult = { text: currentText, remove: false, changed: false, owned: owned0, conflicts: [], drift: [], notes: [] };
  if (!parsed.ok) return { ...base, error: parsed.error };
  const orig = parsed.value;
  const cur = clone(orig);
  const created = owned0.created.map(p => [...p]);
  const conflicts: Conflict[] = [], drift: Drift[] = [], notes: string[] = [];
  const newOwned: OwnedItem[] = [];
  const desiredIds = new Set(desired.map(itemId));

  // 1. removals
  for (const it of owned0.items) {
    if (desiredIds.has(itemId(it))) continue;
    if (!it.added) { notes.push(`released ${itemLabel(it)} (it was there before Longhall, left as is)`); continue; }
    if (it.kind === 'key') {
      const v = getAt(cur, it.path);
      if (v === undefined) { notes.push(`${it.path.join('.')} was already removed on the node`); continue; }
      if (!deepEqual(v, it.value)) { notes.push(`${it.path.join('.')} was changed on the node - released without removing`); continue; }
      if (it.previous !== undefined) { setKey(cur, it.path, it.previous, created); notes.push(`${it.path.join('.')}: restored the value it had before Longhall took it over`); }
      else deleteKey(cur, it.path);
    } else {
      const arr = getAt(cur, it.path);
      const i = Array.isArray(arr) ? arr.findIndex((x: any) => deepEqual(x, it.value)) : -1;
      if (i >= 0) arr.splice(i, 1); else notes.push(`${itemLabel(it)} was already removed on the node`);
    }
  }

  // 2. desired items
  const prevById = new Map(owned0.items.map(it => [itemId(it), it]));
  for (const d of desired) {
    const id = itemId(d);
    const prev = prevById.get(id);
    if (d.kind === 'key') {
      const v = getAt(cur, d.path);
      if (prev && prev.added) {
        if (v !== undefined && !deepEqual(v, prev.value) && !deepEqual(v, d.value)) {
          drift.push({ id, path: d.path.join('.'), kind: 'modified', expected: prev.value, actual: v, from: prev.from });
          if (!opts.overwriteDrift) { newOwned.push(prev); continue; }
        } else if (v === undefined && !opts.overwriteDrift) {
          drift.push({ id, path: d.path.join('.'), kind: 'removed', expected: prev.value, actual: undefined, from: prev.from });
          newOwned.push(prev);
          continue;
        }
        if (!setKey(cur, d.path, d.value, created)) { conflicts.push({ id, path: d.path.join('.'), kind: 'key', reason: 'a non-object value is in the way', from: d.from }); continue; }
        newOwned.push({ ...d, added: true, previous: prev.previous });
      } else if (prev && !prev.added) {
        // the value was the user's before Longhall: keep it unowned-in-effect while it still matches
        if (deepEqual(v, d.value)) newOwned.push(opts.takeOver ? { ...d, added: true, previous: clone(v) } : { ...d, added: false });
        else if (v === undefined) { setKey(cur, d.path, d.value, created); newOwned.push({ ...d, added: true }); }
        else {
          conflicts.push({ id, path: d.path.join('.'), kind: 'key', reason: 'the node has its own value', from: d.from });
          if (opts.takeOver) { setKey(cur, d.path, d.value, created); newOwned.push({ ...d, added: true, previous: v }); }
        }
      } else if (v === undefined) {
        if (!setKey(cur, d.path, d.value, created)) { conflicts.push({ id, path: d.path.join('.'), kind: 'key', reason: 'a non-object value is in the way', from: d.from }); continue; }
        newOwned.push({ ...d, added: true });
      } else if (deepEqual(v, d.value)) {
        // the same value is already there: owned only when taken over (then removing the fragment restores it as it was)
        newOwned.push(opts.takeOver ? { ...d, added: true, previous: clone(v) } : { ...d, added: false });
      } else {
        conflicts.push({ id, path: d.path.join('.'), kind: 'key', reason: 'the node already has a different value (not managed by Longhall)', from: d.from });
        if (opts.takeOver) { setKey(cur, d.path, d.value, created); newOwned.push({ ...d, added: true, previous: v }); }
      }
    } else {
      const arr = ensure(cur, d.path, created, true);
      if (!arr) { conflicts.push({ id, path: d.path.join('.'), kind: 'elem', reason: 'not an array on the node', from: d.from }); continue; }
      const present = arr.some((x: any) => deepEqual(x, d.value));
      if (present) { newOwned.push(prev && prev.added ? prev : { ...d, added: prev ? prev.added : false }); continue; }
      if (prev && prev.added && !opts.overwriteDrift) {
        drift.push({ id, path: itemLabel(d), kind: 'removed', expected: d.value, actual: undefined, from: prev.from });
        newOwned.push(prev);
        continue;
      }
      arr.push(clone(d.value));
      newOwned.push({ ...d, added: true });
    }
  }

  const keptCreated = prune(cur, created);
  const owned: OwnedState = { items: newOwned, created: keptCreated, createdFile: owned0.createdFile ?? (currentText === null) };
  if (deepEqual(cur, orig) && JSON.stringify(cur) === JSON.stringify(orig)) {
    return { text: currentText, remove: false, changed: false, owned, conflicts, drift, notes };
  }
  if (owned.createdFile && Object.keys(cur).length === 0 && !owned.items.length) {
    return { text: null, remove: true, changed: currentText !== null, owned: emptyOwned(), conflicts, drift, notes };
  }
  return { text: serializeJson(cur, currentText), remove: false, changed: true, owned, conflicts, drift, notes };
}
