// Armory > Rules (0.17.0): what the panel needs to show how the rules files are built, without asking the nodes.
// Mirrors the agent's composition (agent/src/armory/layers.mts renderLayer + model.mts computeDesired):
//   layers of one armory, most general first: rules/common.md, rules/nodes/<node>.md, rules/tools/<tool>.md,
//   rules/nodes/<node>/<tool>.md; team armories mapped globally first, then personal armories;
//   inline blocks <!-- longhall:only <tools> --> / <!-- longhall:except <tools> --> ... <!-- longhall:end -->.
// Pure functions (no React), covered by web/test/armoryRules.test.ts.

export type LayerKind = 'common' | 'node' | 'tool' | 'nodeTool' | 'other';
export interface LayerScope { kind: LayerKind; node?: string; tool?: string }

/** Which machines and tools a layer path is meant for. */
export function layerScope(path: string): LayerScope {
  if (path === 'rules/common.md') return { kind: 'common' };
  let m = /^rules\/nodes\/([^/]+)\.md$/.exec(path);
  if (m) return { kind: 'node', node: m[1] };
  m = /^rules\/tools\/([^/]+)\.md$/.exec(path);
  if (m) return { kind: 'tool', tool: m[1] };
  m = /^rules\/nodes\/([^/]+)\/([^/]+)\.md$/.exec(path);
  if (m) return { kind: 'nodeTool', node: m[1], tool: m[2] };
  return { kind: 'other' };
}

/** Plain-language scope: on which machines, for which tools. */
export function scopeText(path: string, toolLabel: (id: string) => string = id => id): { machines: string; tools: string } {
  const s = layerScope(path);
  switch (s.kind) {
    case 'common': return { machines: 'Every machine', tools: 'every tool' };
    case 'node': return { machines: `${s.node} only`, tools: 'every tool' };
    case 'tool': return { machines: 'Every machine', tools: `${toolLabel(s.tool!)} only` };
    case 'nodeTool': return { machines: `${s.node} only`, tools: `${toolLabel(s.tool!)} only` };
    default: return { machines: 'not used', tools: 'not a rules layer' };
  }
}

/** Is the layer path one of the four layers of this node and tool (layerPaths in the agent). */
export function pathAppliesTo(path: string, node: string, tool: string): boolean {
  return [`rules/common.md`, `rules/nodes/${node}.md`, `rules/tools/${tool}.md`, `rules/nodes/${node}/${tool}.md`].includes(path);
}

/** Sort key: the order in which layers are stacked inside one armory. */
export function layerOrder(path: string): number {
  return { common: 0, node: 1, tool: 2, nodeTool: 3, other: 4 }[layerScope(path).kind];
}

export interface ArmoryLite {
  name: string;
  kind: 'personal' | 'team' | null;
  manifest?: { nodes?: string[] } | null;
  nodes?: Record<string, any> | null;
  layers?: { path: string; content: string }[];
}

/**
 * How an armory's rules reach one tool on one node:
 *  - 'global': its layers go into the tool's user-level rules file (personal armory covering the node, team armory mapped globally)
 *  - 'dirs':   team armory mapped to directories - its rules go to the team plugin in those projects (Claude Code only)
 *  - 'off':    mapped, but layers are switched off for this tool (layers: false, tools.<tool>.layers: false)
 *  - 'none':   the armory does not cover this node
 */
export type Reach = 'global' | 'dirs' | 'off' | 'none';
export function armoryReach(a: ArmoryLite, node: string, tool: string): Reach {
  const m = a.nodes?.[node] ?? (a.kind !== 'team' && Array.isArray(a.manifest?.nodes) && a.manifest!.nodes!.includes(node) ? {} : null);
  if (!m) return 'none';
  if (a.kind === 'team' && !m.global) return tool === 'claude' && (m.directories || []).length ? 'dirs' : 'none';
  if (m.layers === false || (tool === 'codex' && m.codex?.layers === false) || m.tools?.[tool]?.layers === false) return 'off';
  return 'global';
}

/** Armories in composition order: team armories first, then personal ones (registration order kept inside a kind). */
export function compositionOrder<T extends ArmoryLite>(list: T[]): T[] {
  return [...list.filter(a => a.kind === 'team'), ...list.filter(a => a.kind !== 'team')];
}

const OPEN_RE = /^\s*<!--\s*longhall:(only|except)\s+([A-Za-z0-9_,\s-]+?)\s*-->\s*$/;
const END_RE = /^\s*<!--\s*longhall:end\s*-->\s*$/;
const HEAD_RE = /^(#{1,3})\s+(.+?)\s*#*\s*$/;

/** A layer with nothing but whitespace and HTML comments contributes nothing (blankLayer in the agent). */
export const isBlank = (s: string | null | undefined) => !s || s.replace(/<!--[\s\S]*?-->/g, '').trim() === '';

export interface LineInfo { text: string; marker: boolean; blank: boolean; tools: string[] }
export interface Section {
  title: string;
  level: number;
  /** 0-based source line of the heading (-1 for text before the first heading) */
  line: number;
  /** per tool: does the tool get all of the section's text, part of it or none */
  seen: Record<string, 'full' | 'part' | 'none'>;
  lines: number;
}
export interface Analysis { lines: LineInfo[]; sections: Section[]; blocks: number; errors: string[] }

/** Splits a layer into lines with the tools each line reaches, and into sections (headings #, ##, ###). */
export function analyzeLayer(content: string, tools: string[]): Analysis {
  const src = (content || '').replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n');
  const stack: { tools: string[]; only: boolean; line: number }[] = [];
  const lines: LineInfo[] = [];
  const errors: string[] = [];
  let blocks = 0;
  const visibleFor = () => tools.filter(t => stack.every(b => (b.only ? b.tools.includes(t) : !b.tools.includes(t))));
  for (let i = 0; i < src.length; i++) {
    const text = src[i];
    const open = OPEN_RE.exec(text);
    if (open) {
      blocks++;
      const ts = open[2].split(/[\s,]+/).filter(Boolean);
      const unknown = ts.filter(t => !tools.includes(t));
      if (unknown.length) errors.push(`line ${i + 1}: unknown tool ${unknown.join(', ')} (known: ${tools.join(', ')})`);
      stack.push({ tools: ts, only: open[1] === 'only', line: i });
      lines.push({ text, marker: true, blank: false, tools: [] });
      continue;
    }
    if (END_RE.test(text)) {
      if (!stack.length) errors.push(`line ${i + 1}: longhall:end without an open block`);
      else stack.pop();
      lines.push({ text, marker: true, blank: false, tools: [] });
      continue;
    }
    if (/<!--\s*longhall:/.test(text)) errors.push(`line ${i + 1}: a longhall: marker must stand on a line of its own`);
    lines.push({ text, marker: false, blank: text.trim() === '', tools: visibleFor() });
  }
  for (const b of stack) errors.push(`line ${b.line + 1}: block is never closed`);
  const sections: Section[] = [];
  let cur: { title: string; level: number; line: number; from: number } | null = null;
  const close = (to: number) => {
    const body = lines.slice(cur ? cur.from : 0, to).filter(l => !l.marker && !l.blank);
    if (!cur && !body.length) return;
    const seen: Record<string, 'full' | 'part' | 'none'> = {};
    for (const t of tools) {
      const n = body.filter(l => l.tools.includes(t)).length;
      seen[t] = !body.length ? 'none' : n === body.length ? 'full' : n === 0 ? 'none' : 'part';
    }
    sections.push({ title: cur ? cur.title : '(text before the first heading)', level: cur ? cur.level : 1, line: cur ? cur.line : -1, seen, lines: body.length });
  };
  for (let i = 0; i < lines.length; i++) {
    const h = !lines[i].marker && HEAD_RE.exec(lines[i].text);
    if (!h) continue;
    close(i);
    cur = { title: h[2], level: h[1].length, line: i, from: i };
  }
  close(lines.length);
  return { lines, sections, blocks, errors };
}

export type Coverage = 'full' | 'part' | 'none' | 'empty';
/** How much of a layer one tool gets: all of it, part (paragraphs for other tools left out), none, or the layer is empty. */
export function coverage(content: string, tool: string, tools: string[]): { cov: Coverage; seen: number; total: number } {
  if (isBlank(content)) return { cov: 'empty', seen: 0, total: 0 };
  const body = analyzeLayer(content, tools).lines.filter(l => !l.marker && !l.blank);
  const seen = body.filter(l => l.tools.includes(tool)).length;
  return { cov: seen === 0 ? 'none' : seen === body.length ? 'full' : 'part', seen, total: body.length };
}

/** The tools a section is limited to, in words ("only Claude Code"), or null when every tool gets all of it. */
export function sectionLimit(seen: Record<string, 'full' | 'part' | 'none'>, label: (id: string) => string = id => id): string | null {
  const ids = Object.keys(seen);
  if (ids.every(t => seen[t] === 'full')) return null;
  const full = ids.filter(t => seen[t] === 'full');
  const none = ids.filter(t => seen[t] === 'none');
  if (full.length && full.length + none.length === ids.length) return `only ${full.map(label).join(', ')}`;
  if (none.length === ids.length) return 'no tool';
  return 'partly tool-specific';
}

/**
 * Wraps the lines touched by [start, end) of `text` in a block for some tools. Marker lines stand on their own;
 * returns the new text and the selection that covers the wrapped block.
 */
export function wrapLines(text: string, start: number, end: number, mode: 'only' | 'except', tools: string[]): { text: string; start: number; end: number } {
  const a = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  let b = end > start && text[end - 1] === '\n' ? end - 1 : text.indexOf('\n', end);
  if (b < 0) b = text.length;
  const inner = text.slice(a, b);
  const open = `<!-- longhall:${mode} ${tools.join(',')} -->`;
  const block = `${open}\n${inner}\n<!-- longhall:end -->`;
  return { text: text.slice(0, a) + block + text.slice(b), start: a, end: a + block.length };
}

/** Lines of a built file grouped into runs per layer (for the coloured gutter); ranges are [start, end) line indexes. */
export function provenance(lineCount: number, ranges: { armory: string; path: string; start: number; end: number }[]): (number | null)[] {
  const out: (number | null)[] = new Array(lineCount).fill(null);
  ranges.forEach((r, k) => { for (let i = r.start; i < Math.min(r.end, lineCount); i++) out[i] = k; });
  return out;
}

/**
 * Which layers a pending change touches in one built file (0.17.0): the unified diff "machine file -> built file" mapped
 * onto the layer ranges of the built file. Added lines count for the layer they land in, removed lines for the layer at
 * the place they were cut from. Layers named in the old file's "Generated by Longhall from armory layers (...)" header
 * but gone from the new one are returned as removed. The header line itself counts for no layer.
 */
export function changedLayers(diff: string | undefined | null, ranges: { armory: string; path: string; start: number; end: number }[], before?: string | null): { changed: Map<string, number>; removed: string[] } {
  const changed = new Map<string, number>();
  const keyAt = (i: number) => { const r = ranges.find(x => i >= x.start && i < x.end); return r ? `${r.armory}:${r.path}` : null; };
  const bump = (k: string | null) => { if (k) changed.set(k, (changed.get(k) || 0) + 1); };
  let ni = -1;
  for (const l of (diff || '').split('\n')) {
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { ni = Number(h[1]) - 1; continue; }
    if (ni < 0 || l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) { bump(keyAt(ni)); ni++; }
    else if (l.startsWith('-')) bump(keyAt(ni) ?? keyAt(ni - 1));
    else if (l.startsWith(' ') || l === '') ni++;
  }
  const listed = (txt?: string | null) => { const m = (txt || '').match(/from armory layers \(([^)]*)\)/); return m ? m[1].split(',').map(s => s.trim()).filter(Boolean) : []; };
  const now = new Set(ranges.map(r => `${r.armory}:${r.path}`));
  const removed = listed(before).filter(k => !now.has(k));
  return { changed, removed };
}

/**
 * Marks for the lines of the built file (0.17.0): which ones the next deploy adds ('add') and which ones only move
 * there from another place in the file ('moved', the same text is removed elsewhere). Keys are 0-based line indexes of
 * the new file; the diff is unified "machine file -> built file".
 */
export function newLineMarks(diff: string | undefined | null): Map<number, 'add' | 'moved'> {
  const out = new Map<number, 'add' | 'moved'>();
  const del = new Set<string>();
  const added: { i: number; t: string }[] = [];
  let ni = -1;
  for (const l of (diff || '').split('\n')) {
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { ni = Number(h[1]) - 1; continue; }
    if (ni < 0 || l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) { added.push({ i: ni, t: l.slice(1).trim() }); ni++; }
    else if (l.startsWith('-')) { const t = l.slice(1).trim(); if (t) del.add(t); }
    else if (l.startsWith(' ') || l === '') ni++;
  }
  for (const a of added) if (a.t) out.set(a.i, del.has(a.t) ? 'moved' : 'add'); // an empty line is never news
  return out;
}
