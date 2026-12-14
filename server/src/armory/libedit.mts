// Library editing (0.25.x plan, slice B5), the hub's pure part: the operations on bindings.json that the Library
// screen's controls map to one-to-one (no whole-file replacement), the licence check of an imported skill folder, the
// provenance record of an imported skill (skills/<name>/longhall.json "source": never delivered, not in the hash), and
// the keys and hash of the "waiting for deploy" list. ArmoryService applies them through the existing write paths.
import { LoadedArmory, Binding, TreeFile, PROJECT_MODES } from '../../../agent/src/armory/model.mjs';
import { TOOL_META, TOOL_IDS, appliesTo, itemTool } from '../../../agent/src/armory/toolmeta.mjs';
import { sha256, stableStringify } from '../../../agent/src/armory/util.mjs';
import { parseAgentItem, AGENT_DIRS } from '../../../agent/src/armory/agentfmt.mjs';
import { newBindingId } from './library.mjs';

// ---------- bindings operations ----------

/** 0.27.0: kind agent (agents/<name>/AGENT.md) behaves like skill: per-tool switches, project modes link and repo. */
export type OpItem = { section: string; kind: 'skill' | 'role' | 'agent'; name: string };
export type OpTarget = { type: 'all' } | { type: 'project'; project: string; mode?: 'link' | 'repo' };
export type BindingOp =
  | { op: 'set'; item: OpItem; target: OpTarget; machine: string; on: boolean; tools?: string[] }
  | { op: 'tool'; item: OpItem; tool: string; on: boolean }
  | { op: 'mode'; item: OpItem; project: string; mode: 'link' | 'repo' }
  | { op: 'remove'; id: string }
  | { op: 'add'; binding: { item: OpItem; target: OpTarget; machines: string[]; tools: string[] } };
export const BINDING_OPS = ['set', 'tool', 'mode', 'remove', 'add'] as const;
export const MAX_OPS = 100;

/** What one operation did: created / extended / shrunk / removed records, changed fields, or nothing. */
export interface OpResult { index: number; op: string; result: 'created' | 'extended' | 'shrunk' | 'removed' | 'changed' | 'unchanged'; ids: string[]; summary: string }

export interface OpEnv {
  armories: LoadedArmory[];
  /** hub machines */
  machines: string[];
  /** project ids of the registry; null = not readable (not checked) */
  projects: Set<string> | null;
}

const itemLabel = (it: OpItem) => `${it.kind} ${it.section}/${it.name}`;
const targetLabel = (t: any) => (t?.type === 'all' ? 'All projects' : t?.type === 'project' ? `project ${t.project}${t.mode ? ` (${t.mode})` : ''}` : String(t?.type));
const sameItem = (b: Binding, it: OpItem) => b?.item?.section === it.section && b?.item?.kind === it.kind && b?.item?.name === it.name;
const toolOrder = (ts: Iterable<string>) => TOOL_IDS.filter(t => [...ts].includes(t)) as string[];
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));

/** Tools a new binding of the item gets by default: every tool for a role; for a skill or an agent every tool its metadata allows. */
export function defaultTools(it: OpItem, armories: LoadedArmory[]): string[] {
  if (it.kind === 'role') return [...TOOL_IDS];
  if (it.kind === 'agent') { const ag = armories.find(a => a.name === it.section)?.agents?.[it.name]; return TOOL_META.filter(t => appliesTo(ag?.meta, t.id)).map(t => t.id as string); }
  const s = armories.find(a => a.name === it.section)?.skills[it.name];
  return TOOL_META.filter(t => appliesTo(s?.meta, t.id) && !t.builtinSkills.includes(it.name)).map(t => t.id as string);
}

function parseItem(x: any): OpItem | string {
  if (!x || typeof x !== 'object') return 'item: {section, kind, name}';
  if (typeof x.section !== 'string' || !x.section) return 'item.section: an armory name';
  if (x.kind !== 'skill' && x.kind !== 'role' && x.kind !== 'agent') return 'item.kind: "skill", "role" or "agent"';
  if (typeof x.name !== 'string' || !x.name) return 'item.name: a skill, role or agent name';
  return { section: x.section, kind: x.kind, name: x.name };
}
function parseTarget(x: any, withMode: 'optional' | 'required'): OpTarget | string {
  if (!x || typeof x !== 'object') return 'target: {type: "all"} or {type: "project", project, mode}';
  if (x.type === 'all') return { type: 'all' };
  if (x.type !== 'project') return 'target.type: "all" or "project" (directories targets come from the team mappings)';
  if (typeof x.project !== 'string' || !x.project) return 'target.project: a project id (Projects)';
  if (x.mode === undefined || x.mode === null) return withMode === 'required' ? `target.mode: one of ${PROJECT_MODES.join(', ')}` : { type: 'project', project: x.project };
  if (!PROJECT_MODES.includes(x.mode)) return `target.mode: one of ${PROJECT_MODES.join(', ')}`;
  return { type: 'project', project: x.project, mode: x.mode };
}
function parseTools(x: any): string[] | string {
  if (!Array.isArray(x) || !x.length || x.some((t: any) => !(TOOL_IDS as string[]).includes(t))) return `tools: a non-empty list of ${TOOL_IDS.join(', ')}`;
  return toolOrder(new Set<string>(x));
}

/** Does a record's target match the op target (a project target without mode matches every mode)? */
function targetMatch(b: Binding, t: OpTarget): boolean {
  const bt = b?.target as any;
  if (t.type === 'all') return bt?.type === 'all';
  return bt?.type === 'project' && bt.project === t.project && (!t.mode || bt.mode === t.mode);
}

/**
 * Applies the operations, in order, to a copy of the parsed bindings.json (unknown keys kept). Returns the new data,
 * what each operation did, whether anything changed, and the problems (any problem = nothing is applied).
 */
export function applyBindingOps(data: any, ops: unknown, env: OpEnv): { data: any; results: OpResult[]; changed: boolean; errors: string[] } {
  const errors: string[] = [];
  const results: OpResult[] = [];
  const next = JSON.parse(JSON.stringify(data ?? {}));
  if (!Array.isArray(next.bindings)) next.bindings = [];
  const recs: Binding[] = next.bindings;
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) return { data: next, results, changed: false, errors: [`ops: 1 to ${MAX_OPS} operations (${BINDING_OPS.join(', ')})`] };
  const by = new Map(env.armories.map(a => [a.name, a]));
  const taken = () => recs.map(b => b?.id).filter(Boolean);
  const exists = (it: OpItem) => { const a = by.get(it.section); return !!a && !!(it.kind === 'skill' ? a.skills : it.kind === 'role' ? a.roles : (a.agents || {}))[it.name]; };
  const metaFile = (it: OpItem) => `${it.kind === 'agent' ? 'agents' : 'skills'}/${it.name}/longhall.json`;
  const missing = (it: OpItem) => by.has(it.section) ? `section ${it.section} has no ${it.kind} ${JSON.stringify(it.name)}` : `unknown section ${JSON.stringify(it.section)} (armories: ${[...by.keys()].join(', ') || 'none'})`;
  const unknownProject = (p: string) => (env.projects && !env.projects.has(p) ? `unknown project ${p} (not in the projects registry)` : null);
  const drop = (b: Binding) => { const i = recs.indexOf(b); if (i >= 0) recs.splice(i, 1); };
  const addMachine = (b: Binding, m: string) => { b.machines = [...b.machines, m].sort(); };
  /** puts the machine into a record of the item and target with exactly these tools (an existing one, else a new one) */
  const place = (it: OpItem, t: OpTarget, machine: string, tools: string[], modeOf: string | undefined): { id: string; created: boolean } => {
    const into = recs.find(b => sameItem(b, it) && targetMatch(b, t.type === 'project' ? { ...t, mode: (modeOf as any) } : t) && Array.isArray(b.tools) && sameSet(b.tools, tools) && Array.isArray(b.machines));
    if (into) { addMachine(into, machine); return { id: into.id, created: false }; }
    const target: any = t.type === 'all' ? { type: 'all' } : { type: 'project', project: t.project, mode: modeOf || 'link' };
    const b: Binding = { id: newBindingId(taken()), item: { section: it.section, kind: it.kind, name: it.name }, target, machines: [machine], tools };
    recs.push(b);
    return { id: b.id, created: true };
  };
  (ops as any[]).forEach((o, index) => {
    const at = `ops[${index}]`;
    const res = (result: OpResult['result'], ids: string[], summary: string) => results.push({ index, op: o.op, result, ids, summary });
    if (!o || typeof o !== 'object' || !(BINDING_OPS as readonly string[]).includes(o.op)) { errors.push(`${at}: op must be one of ${BINDING_OPS.join(', ')}`); return; }
    if (o.op === 'remove') {
      const b = recs.find(x => x?.id === o.id);
      if (typeof o.id !== 'string' || !b) { errors.push(`${at}: no binding ${JSON.stringify(o.id ?? null)}`); return; }
      drop(b);
      res('removed', [b.id], `removed ${b.id} (${b.item ? itemLabel(b.item as OpItem) : '?'} -> ${targetLabel(b.target)})`);
      return;
    }
    if (o.op === 'add') {
      const x = o.binding || {};
      const it = parseItem(x.item); if (typeof it === 'string') { errors.push(`${at}: binding.${it}`); return; }
      const t = parseTarget(x.target, 'required'); if (typeof t === 'string') { errors.push(`${at}: binding.${t}`); return; }
      const tools = parseTools(x.tools); if (typeof tools === 'string') { errors.push(`${at}: binding.${tools}`); return; }
      if (!Array.isArray(x.machines) || !x.machines.length || x.machines.some((m: any) => typeof m !== 'string' || !env.machines.includes(m))) { errors.push(`${at}: binding.machines: a non-empty list of machines (${env.machines.join(', ')})`); return; }
      if (!exists(it)) { errors.push(`${at}: ${missing(it)}`); return; }
      if (t.type === 'project') { const u = unknownProject(t.project); if (u) { errors.push(`${at}: ${u}`); return; } }
      const b: Binding = { id: newBindingId(taken()), item: it, target: t as any, machines: [...new Set<string>(x.machines)].sort(), tools };
      recs.push(b);
      res('created', [b.id], `added ${b.id} (${itemLabel(it)} -> ${targetLabel(t)} on ${b.machines.join(', ')}; ${tools.join(', ')})`);
      return;
    }
    const it = parseItem(o.item);
    if (typeof it === 'string') { errors.push(`${at}: ${it}`); return; }
    if (o.op === 'set') {
      const t = parseTarget(o.target, 'optional'); if (typeof t === 'string') { errors.push(`${at}: ${t}`); return; }
      if (typeof o.machine !== 'string' || !env.machines.includes(o.machine)) { errors.push(`${at}: machine: one of ${env.machines.join(', ')}`); return; }
      if (typeof o.on !== 'boolean') { errors.push(`${at}: on: true (tick) or false (untick)`); return; }
      let tools: string[] | undefined;
      if (o.tools !== undefined) { const ts = parseTools(o.tools); if (typeof ts === 'string') { errors.push(`${at}: ${ts}`); return; } tools = ts; }
      const matches = recs.filter(b => sameItem(b, it) && targetMatch(b, t) && Array.isArray(b.machines));
      const where = `${itemLabel(it)} -> ${targetLabel(t)} on ${o.machine}`;
      if (!o.on) {
        const hit = matches.filter(b => b.machines.includes(o.machine));
        if (!hit.length) { res('unchanged', [], `${where}: already off`); return; }
        const ids: string[] = [];
        let removed = false;
        for (const b of hit) { b.machines = b.machines.filter(m => m !== o.machine); ids.push(b.id); if (!b.machines.length) { drop(b); removed = true; } }
        res(removed ? 'removed' : 'shrunk', ids, `${where}: off${removed ? ' (no machine left, binding removed)' : ''}`);
        return;
      }
      if (!exists(it)) { errors.push(`${at}: ${missing(it)}`); return; }
      if (t.type === 'project') { const u = unknownProject(t.project); if (u) { errors.push(`${at}: ${u}`); return; } }
      const modeOf = t.type === 'project' ? (t.mode || (matches[0]?.target as any)?.mode || 'link') : undefined;
      const cover = matches.find(b => b.machines.includes(o.machine));
      if (cover) {
        if (!tools || tools.every(x => cover.tools.includes(x))) { res('unchanged', [cover.id], `${where}: already on`); return; }
        // the machine needs more tools than its record has: it moves to a record with the union (other machines keep theirs)
        const want = toolOrder(new Set([...cover.tools, ...tools]));
        cover.machines = cover.machines.filter(m => m !== o.machine);
        if (!cover.machines.length) drop(cover);
        const p = place(it, t, o.machine, want, (cover.target as any)?.mode ?? modeOf);
        res(p.created ? 'created' : 'extended', [cover.id, p.id].filter((x, i, a) => a.indexOf(x) === i), `${where}: tools ${want.join(', ')}`);
        return;
      }
      // a new place takes the tools of the item's other bindings (the TOOLS switches are per item), else the defaults
      const sibling = matches[0] || recs.find(b => sameItem(b, it) && ['all', 'project'].includes((b.target as any)?.type) && Array.isArray(b.tools) && b.tools.length);
      const want = tools ?? (sibling?.tools ? toolOrder(sibling.tools) : defaultTools(it, env.armories));
      if (!want.length) { errors.push(`${at}: no tool can take ${itemLabel(it)} (${metaFile(it)} excludes every tool)`); return; }
      const p = place(it, t, o.machine, want, modeOf);
      res(p.created ? 'created' : 'extended', [p.id], `${where}: on (${want.join(', ')})`);
      return;
    }
    if (o.op === 'tool') {
      if (it.kind === 'role') { errors.push(`${at}: a role is picked per session in every tool - its bindings have no tool switch`); return; }
      if (!(TOOL_IDS as string[]).includes(o.tool)) { errors.push(`${at}: tool: one of ${TOOL_IDS.join(', ')}`); return; }
      if (typeof o.on !== 'boolean') { errors.push(`${at}: on: true or false`); return; }
      const s = it.kind === 'agent' ? by.get(it.section)?.agents?.[it.name] : by.get(it.section)?.skills[it.name];
      if (o.on && s && !appliesTo(s.meta, o.tool)) { errors.push(`${at}: ${metaFile(it)} excludes ${o.tool} - change the ${it.kind}'s tools there first`); return; }
      const mine = recs.filter(b => sameItem(b, it) && ((b.target as any)?.type === 'all' || (b.target as any)?.type === 'project') && Array.isArray(b.tools));
      if (!mine.length) { errors.push(`${at}: ${itemLabel(it)} has no bindings - tick a machine first`); return; }
      const ids: string[] = [];
      for (const b of mine) {
        const has = b.tools.includes(o.tool);
        if (o.on === has) continue;
        if (!o.on && b.tools.length === 1) { errors.push(`${at}: ${o.tool} is the only tool of binding ${b.id} - untick its machines instead`); return; }
        b.tools = o.on ? toolOrder(new Set([...b.tools, o.tool])) : b.tools.filter(x => x !== o.tool);
        ids.push(b.id);
      }
      res(ids.length ? 'changed' : 'unchanged', ids, `${itemLabel(it)}: ${o.tool} ${o.on ? 'on' : 'off'}${ids.length ? '' : ' (already)'}`);
      return;
    }
    if (o.op === 'mode') {
      if (typeof o.project !== 'string' || !o.project) { errors.push(`${at}: project: a project id`); return; }
      if (!PROJECT_MODES.includes(o.mode)) { errors.push(`${at}: mode: one of ${PROJECT_MODES.join(', ')}`); return; }
      const mine = recs.filter(b => sameItem(b, it) && (b.target as any)?.type === 'project' && (b.target as any).project === o.project);
      if (!mine.length) { errors.push(`${at}: ${itemLabel(it)} has no binding to project ${o.project}`); return; }
      const ids: string[] = [];
      for (const b of mine) if ((b.target as any).mode !== o.mode) { b.target = { type: 'project', project: o.project, mode: o.mode } as any; ids.push(b.id); }
      res(ids.length ? 'changed' : 'unchanged', ids, `${itemLabel(it)} -> project ${o.project}: mode ${o.mode}${ids.length ? '' : ' (already)'}`);
      return;
    }
  });
  const changed = results.some(r => r.result !== 'unchanged');
  return { data: next, results, changed: !errors.length && changed, errors };
}

/** bindings.json text as written by the library editor (2-space JSON, unknown keys kept). */
export const bindingsJson = (data: any) => JSON.stringify(data, null, 2) + '\n';

// ---------- provenance ----------

export const SOURCE_TYPES = ['project', 'node', 'git', 'url'] as const;
/** Problems of a skill's "source" record in skills/<name>/longhall.json ([] = fine). */
export function sourceErrors(s: any): string[] {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return ['source: {type, hash, at, by, ...} - where the skill was imported from'];
  const out: string[] = [];
  if (!(SOURCE_TYPES as readonly string[]).includes(s.type)) out.push(`source.type: one of ${SOURCE_TYPES.join(', ')}`);
  for (const k of ['hash', 'at', 'by']) if (typeof s[k] !== 'string' || !s[k] || s[k].length > 300) out.push(`source.${k}: a string`);
  for (const k of ['project', 'node', 'url', 'ref', 'path', 'tool', 'commit']) if (s[k] !== undefined && s[k] !== null && (typeof s[k] !== 'string' || s[k].length > 2000)) out.push(`source.${k}: a string`);
  return out;
}

// ---------- licence ----------

export const LICENCE_WARNINGS = {
  none: 'no licence file in the folder: make sure you may copy and share this skill before importing it',
  other: (files: string[]) => `${files.join(', ')} ${files.length === 1 ? 'is' : 'are'} not clearly MIT, Apache-2.0 or BSD: read the terms before importing and sharing this skill`,
} as const;
const LICENCE_FILE = /^(licen[cs]e|copying|unlicense)([.-][A-Za-z0-9.-]*)?$/i;
export type LicenceKind = 'MIT' | 'Apache-2.0' | 'BSD' | 'other';
/** One licence text: MIT, Apache-2.0, BSD (2 or 3 clause) only when clearly so; anything else is "other". */
export function licenceKind(text: string): LicenceKind {
  const t = text.replace(/\s+/g, ' ');
  if (/GNU (Affero |Lesser |Library )?General Public License|Mozilla Public License|Creative Commons|Server Side Public License|Business Source License|Commons Clause/i.test(t)) return 'other';
  const spdx = /SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)/i.exec(t)?.[1];
  if (spdx) return /^MIT$/i.test(spdx) ? 'MIT' : /^Apache-2\.0$/i.test(spdx) ? 'Apache-2.0' : /^BSD-[23]-Clause$/i.test(spdx) ? 'BSD' : 'other';
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(t) && /THE SOFTWARE IS PROVIDED "?AS IS"?/i.test(t)) return 'MIT';
  if (/Apache License,? Version 2\.0/i.test(t)) return 'Apache-2.0';
  if (/Redistribution and use in source and binary forms, with or without modification, are permitted/i.test(t)) return 'BSD';
  return 'other';
}
/** The licence of a skill folder from its top-level licence files (LICENSE, LICENCE, COPYING, UNLICENSE, any extension). */
export function licenceOf(files: TreeFile[]): { files: string[]; kinds: LicenceKind[]; kind: LicenceKind | 'none'; warning: string | null } {
  const lic = files.filter(f => !f.path.includes('/') && LICENCE_FILE.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  if (!lic.length) return { files: [], kinds: [], kind: 'none', warning: LICENCE_WARNINGS.none };
  const kinds = lic.map(f => licenceKind(f.encoding === 'utf8' ? f.content : ''));
  const other = lic.filter((_, i) => kinds[i] === 'other').map(f => f.path);
  return { files: lic.map(f => f.path), kinds, kind: other.length ? 'other' : kinds[0], warning: other.length ? LICENCE_WARNINGS.other(other) : null };
}

// ---------- pending list ----------

/** 0.27.0: the project folders of library agents (.claude/agents, .codex/agents, .agents/agents). */
export const AGENT_PROJECT_DIRS: string[] = Object.values(AGENT_DIRS).map(d => d.project);
/** 0.27.0: is a library-project change (or a project place) one of a library agent rather than a skill? */
export const isAgentPlace = (place: { dir?: string; kind?: string } | null | undefined) => !!place && (place.kind === 'agent' || AGENT_PROJECT_DIRS.includes(String(place.dir)));

/**
 * The library row a pending change belongs to: `skill:<section>/<name>`, `role:<section>/<name>` or (0.27.0)
 * `agent:<section>/<name>`, null for changes that are not library items (rules, MCP servers, settings, guards, team
 * plugins). `skillSection` / `roleSection` / `agentSection` name the section the deploy takes the item from (or, for a
 * removal, a section that has it). Agent item ids: agent:<n>, codex-agent:<n>, antigravity-agent:<n>.
 */
export function libraryKeyOf(c: { item: string; kind?: string; place?: { section: string; name: string; dir?: string; kind?: string } }, skillSection: (tool: string, name: string) => string | null, roleSection: (name: string) => string | null, agentSection: (tool: string, name: string) => string | null = () => null): string | null {
  if (c.kind === 'library-project' && c.place) return `${isAgentPlace(c.place) ? 'agent' : 'skill'}:${c.place.section}/${c.place.name}`;
  const ag = parseAgentItem(c.item);
  if (ag) { const s = agentSection(ag.tool, ag.name); return s ? `agent:${s}/${ag.name}` : null; }
  if (c.item.startsWith('dir:roles/')) { const n = c.item.slice('dir:roles/'.length); const s = roleSection(n); return s ? `role:${s}/${n}` : null; }
  const it = itemTool(c.item);
  if (it.kind === 'skill' && it.name) { const s = skillSection(it.tool, it.name); return s ? `skill:${s}/${it.name}` : null; }
  return null;
}

/** A stable hash of what a deploy of every node would do now: the changes, the node states and each node's desired state. */
export function pendingHash(items: { key: string; action: string; tool: string | null }[], nodes: { node: string; state: string }[], digests: Record<string, string>): string {
  return sha256(stableStringify({ items: items.map(i => `${i.key}\0${i.action}\0${i.tool ?? ''}`).sort(), nodes: nodes.map(n => `${n.node}\0${n.state}`).sort(), digests }));
}
/** The digest of one node's desired state (notes left out: they are explanations, not content). */
export const desiredDigest = (d: any) => sha256(stableStringify({ ...d, notes: [] }));
