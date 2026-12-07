// Learned approvals: permission rules that accumulated through "allow always" answers in user, project and local
// settings across nodes. Grouped by rule; promotion writes the rule into an armory settings fragment (distributed like
// any fragment) and records where it came from in policies/learned-approvals.json.
import { serializeJson } from './util.mjs';

export interface RuleOccurrence { node: string; scope: 'user' | 'project' | 'local'; project: string | null; path: string; kind: 'allow' | 'deny' | 'ask' }
export interface LearnedApproval { rule: string; kind: 'allow' | 'deny' | 'ask'; tool: string; occurrences: RuleOccurrence[]; nodes: string[]; managedBy: string[]; promoted: { armory: string; fragment: string }[]; redacted?: boolean }

export const ruleTool = (rule: string) => (/^([A-Za-z0-9_]+?)(\(|$)/.exec(rule)?.[1] || rule).replace(/^mcp__([^_]+(?:_[^_]+)*?)__.*/, 'mcp__$1');

/**
 * Groups permission rules from node inventories. Rules Longhall itself distributes (owned settings items) are marked
 * `managedBy`, rules already in an armory fragment are marked `promoted`.
 */
export function collectApprovals(
  inventories: { node: string; permissions: { rule: string; kind: 'allow' | 'deny' | 'ask'; scope: 'user' | 'project' | 'local'; project: string | null; path: string; redacted?: boolean }[] }[],
  fragments: { armory: string; fragment: string; allow: string[]; deny: string[] }[] = [],
  owned: { node: string; rules: string[] }[] = [],
): LearnedApproval[] {
  const map = new Map<string, LearnedApproval>();
  for (const inv of inventories) {
    for (const p of inv.permissions || []) {
      const key = `${p.kind}\0${p.rule}`;
      let a = map.get(key);
      if (!a) { a = { rule: p.rule, kind: p.kind, tool: ruleTool(p.rule), occurrences: [], nodes: [], managedBy: [], promoted: [], ...(p.redacted ? { redacted: true } : {}) }; map.set(key, a); }
      a.occurrences.push({ node: inv.node, scope: p.scope, project: p.project, path: p.path, kind: p.kind });
      if (!a.nodes.includes(inv.node)) a.nodes.push(inv.node);
    }
  }
  for (const a of map.values()) {
    for (const f of fragments) if ((a.kind === 'allow' ? f.allow : a.kind === 'deny' ? f.deny : []).includes(a.rule)) a.promoted.push({ armory: f.armory, fragment: f.fragment });
    for (const o of owned) if (o.rules.includes(`${a.kind}:${a.rule}`)) a.managedBy.push(o.node);
  }
  return [...map.values()].sort((x, y) => x.kind.localeCompare(y.kind) || x.tool.localeCompare(y.tool) || y.occurrences.length - x.occurrences.length || x.rule.localeCompare(y.rule));
}

/** Adds a rule to a fragment text (permissions.allow / deny), keeping the rest; returns null when already there. */
export function addRuleToFragment(text: string | null, kind: 'allow' | 'deny', rule: string): string | null {
  let data: any = {};
  if (text && text.trim()) data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('fragment is not a JSON object');
  data.permissions = data.permissions && typeof data.permissions === 'object' ? data.permissions : {};
  const arr: string[] = Array.isArray(data.permissions[kind]) ? data.permissions[kind] : [];
  if (arr.includes(rule)) return null;
  data.permissions[kind] = [...arr, rule];
  return serializeJson(data, text);
}

/** Removes a rule from a fragment text; returns null when it was not there. */
export function removeRuleFromFragment(text: string, kind: 'allow' | 'deny', rule: string): string | null {
  const data = JSON.parse(text);
  const arr: string[] = data?.permissions?.[kind] || [];
  if (!arr.includes(rule)) return null;
  data.permissions[kind] = arr.filter(r => r !== rule);
  if (!data.permissions[kind].length) delete data.permissions[kind];
  if (!Object.keys(data.permissions).length) delete data.permissions;
  return serializeJson(data, text);
}

/** Appends a provenance record to policies/learned-approvals.json. */
export function addProvenance(text: string | null, rec: { rule: string; kind: string; fragment: string; from: RuleOccurrence[]; at: string; by: string }): string {
  let data: any = { approvals: [] };
  if (text && text.trim()) { try { data = JSON.parse(text); } catch { data = { approvals: [] }; } }
  if (!Array.isArray(data.approvals)) data.approvals = [];
  data.approvals.push({ rule: rec.rule, kind: rec.kind, fragment: rec.fragment, at: rec.at, by: rec.by, from: rec.from.map(o => ({ node: o.node, scope: o.scope, project: o.project })) });
  return serializeJson(data, text);
}
