// Codex (0.11.0) in the panel: tool of a session, the tree tool filter (remembered in the browser), whether a machine
// can start Codex threads, new-thread options and their forbidden combination, the read-only rule for threads other
// clients own, the Codex limit meter view and armory item labels.
// Pure functions without React and without value imports (tests: web/test/codex.test.ts, node --test).
import type { SessionNode, SessionTool, CodexModel, CodexMeter, CodexTokens } from './types';

export const TOOL_LABEL: Record<SessionTool, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
/**
 * Tool badge on every session row and session header (0.15.2): short lower-case names, Claude Code sessions included;
 * Antigravity sessions run Gemini models, hence "gemini".
 */
export const TOOL_BADGE: Record<SessionTool, string> = { claude: 'claude', codex: 'codex', antigravity: 'gemini' };
export const TOOL_TITLE: Record<SessionTool, string> = { claude: 'Claude Code session', codex: 'Codex thread', antigravity: 'Antigravity CLI (agy) session' };

/** Tool of a tree session (servers older than 0.11.0 send no `tool` = Claude Code). */
export const sessionTool = (s: Pick<SessionNode, 'tool'> | null | undefined): SessionTool => (s?.tool === 'codex' ? 'codex' : s?.tool === 'antigravity' ? 'antigravity' : 'claude');
export const isCodex = (s: Pick<SessionNode, 'tool'> | null | undefined) => sessionTool(s) === 'codex';
export const isAgy = (s: Pick<SessionNode, 'tool'> | null | undefined) => sessionTool(s) === 'antigravity';

// ---------- tree tool filter ----------

export type ToolFilter = 'all' | SessionTool;
export const TOOL_FILTERS: ToolFilter[] = ['all', 'claude', 'codex', 'antigravity'];
export const TOOL_FILTER_KEY = 'longhall-tool-filter';

interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }

export function readToolFilter(store: KV | null | undefined): ToolFilter {
  if (!store) return 'all';
  try { const v = store.getItem(TOOL_FILTER_KEY); return v === 'claude' || v === 'codex' || v === 'antigravity' ? v : 'all'; } catch { return 'all'; }
}

export function writeToolFilter(store: KV | null | undefined, v: ToolFilter): boolean {
  if (!store) return false;
  try { store.setItem(TOOL_FILTER_KEY, v); return true; } catch { return false; }
}

/** Sessions of one tool; subagent threads stay right after their parent (both are Codex threads). */
export function filterByTool<T extends Pick<SessionNode, 'tool'>>(list: T[], f: ToolFilter): T[] {
  return f === 'all' ? list : list.filter(s => sessionTool(s) === f);
}

// ---------- read-only threads ----------

/** Owner shown for a Codex thread: "longhall" for threads Longhall started, otherwise the client (e.g. "Codex Desktop"). */
export const codexOwner = (s: Pick<SessionNode, 'codex'>) => s.codex?.owner || s.codex?.originator || 'another client';

/** A Codex thread another client owns (Longhall shows it read-only); null when not such a thread. */
export function codexReadOnly(s: Pick<SessionNode, 'tool' | 'writable' | 'codex' | 'stale'>): string | null {
  if (!isCodex(s) || s.writable || s.stale || s.codex?.owner === 'longhall') return null;
  return `This Codex thread was started by ${codexOwner(s)}. Longhall shows it read-only: it may be open in that client, and one thread must not be driven by two processes. Continue it there, or close it there and use Take over in the session panel.`;
}

// ---------- starting Codex threads ----------

/** Codex needs agent protocol 3 (0.11.0) and an installed codex CLI on the machine (machine `info` from the tree). */
export function codexAvailability(info: any): { ok: boolean; reason: string | null } {
  if (!info) return { ok: false, reason: 'machine is offline' };
  if (!(Number(info.protocol) >= 3)) return { ok: false, reason: 'agent older than 0.11.0' };
  const c = info.tools?.codex;
  if (c?.enabled === false) return { ok: false, reason: 'codex disabled in the agent config' };
  if (!c?.installed) return { ok: false, reason: 'codex not installed' };
  return { ok: true, reason: null };
}

// ---------- starting Antigravity sessions (0.14.0) ----------

/**
 * agy sessions need agent protocol 6 (0.14.0) and the Antigravity CLI on the machine; a machine with only the desktop
 * app (the armory sees ~/.gemini) cannot start them.
 */
export function agyAvailability(info: any): { ok: boolean; reason: string | null } {
  if (!info) return { ok: false, reason: 'machine is offline' };
  if (!(Number(info.protocol) >= 6)) return { ok: false, reason: 'agent older than 0.14.0' };
  const a = info.tools?.antigravity;
  if (a?.cli?.enabled === false) return { ok: false, reason: 'Antigravity sessions disabled in the agent config' };
  if (!a?.cli?.installed) return { ok: false, reason: a?.installed ? 'agy CLI not installed (only the Antigravity app)' : 'agy CLI not installed' };
  return { ok: true, reason: null };
}

export const AGY_MODES = ['default', 'accept-edits', 'plan', 'auto'];
export const AGY_MODE_LABEL: Record<string, string> = { default: 'default (asks first)', 'accept-edits': 'accept edits', plan: 'plan only', auto: 'auto (a reviewer agent asks only about risky commands)' };
/** Models offered before `agy models` answers (the cheapest first). */
export const AGY_FALLBACK_MODELS = ['gemini-3.8-flash-low', 'gemini-3.8-flash-medium', 'gemini-4-argon-medium'];

/**
 * 0.23.29: the effort an agy model id carries ("gemini-3.8-flash-low" -> "low"). agy refuses `--effort` next to such an
 * id, and a different one makes it run its last-used model instead, so the dialog sends no separate effort for it.
 */
export function agyModelEffort(model: string | null | undefined): string | null {
  const m = /-(low|medium|high|xhigh|max)$/i.exec(String(model || ''));
  return m ? m[1].toLowerCase() : null;
}

/**
 * 0.23.28: the model a refreshed list leaves selected in the new-session dialog. A model the user picked always stays,
 * even when the new list lacks it (an agent restart refetches the list mid-form); only an untouched default follows the
 * list. `fallback` picks the default when the current one is gone.
 */
export function keepModel(current: string, ids: string[], picked: boolean, fallback: () => string): string {
  if (picked || !ids.length || (current && ids.includes(current))) return current;
  return fallback();
}
/** 0.23.28: the selected model is always an option, so a select never silently shows a different one than it sends. */
export function withSelected<T extends { id: string; displayName: string }>(list: T[], current: string): { id: string; displayName: string }[] {
  return !current || list.some(m => m.id === current) ? list : [{ id: current, displayName: current }, ...list];
}

export const CODEX_SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access'];
export const CODEX_APPROVALS = ['untrusted', 'on-request', 'never'];
export const DEFAULT_SANDBOX = 'danger-full-access';
export const DEFAULT_APPROVAL = 'never';
export const SANDBOX_LABEL: Record<string, string> = { 'read-only': 'read-only', 'workspace-write': 'workspace write', 'danger-full-access': 'full access (no sandbox)' };
export const APPROVAL_LABEL: Record<string, string> = { untrusted: 'untrusted (ask for almost everything)', 'on-request': 'on request (Codex asks when needed)', never: 'never ask' };

export const visibleModels = (models: CodexModel[]) => models.filter(m => !m.hidden);

// ---------- header chips of a running session (0.15.2) ----------

/** Codex efforts offered before the model list answers (the agent accepts any of its EFFORT_RE values). */
export const CODEX_FALLBACK_EFFORTS = ['low', 'medium', 'high', 'xhigh'];

/** Header chips of a Codex thread are dropdowns: a thread Longhall started, on an agent with `codex-set` (0.15.2). */
export function codexSettable(s: Pick<SessionNode, 'tool' | 'writable' | 'managed' | 'stale'>, info: any): boolean {
  return isCodex(s) && !!s.writable && !!s.managed && !s.stale && Array.isArray(info?.features) && info.features.includes('codex-set');
}

/** Header chips of an Antigravity session are dropdowns (a restart with changes): Longhall's own session, running in tmux. */
export function agySettable(s: Pick<SessionNode, 'tool' | 'writable' | 'managed' | 'stale'>): boolean {
  return isAgy(s) && !!s.writable && !!s.managed && !s.stale;
}

export interface CodexChips { model: string; effort: string; sandbox: string; approvalPolicy: string; pending: Set<string> }

/** Values shown on a Codex thread's chips: a setting changed in Longhall (pending) before what the last turn used. */
export function codexChips(s: Pick<SessionNode, 'model' | 'configuredModel' | 'effort' | 'codex'>): CodexChips {
  const p = s.codex?.pending || {};
  return {
    model: p.model || s.model || s.configuredModel || '',
    effort: p.effort || s.effort || '',
    sandbox: p.sandbox || s.codex?.sandbox || '',
    approvalPolicy: p.approvalPolicy || s.codex?.approvalPolicy || '',
    pending: new Set(Object.keys(p).filter(k => (p as any)[k])),
  };
}

/** Efforts a Codex model supports (the fallback list while models load or for an unknown model). */
export function codexEfforts(models: CodexModel[] | null, model: string): string[] {
  const m = models?.find(x => x.id === model);
  return m?.efforts.length ? m.efforts : CODEX_FALLBACK_EFFORTS;
}

/**
 * The sessions.set body for one chip pick on a Codex thread, or the reason it is refused. A model change also moves
 * the effort to the new model's default when the new model does not support the current one.
 * Explicit user permission choices match the combinations accepted by the agent.
 */
export function codexSetBody(cur: CodexChips, key: 'model' | 'effort' | 'sandbox' | 'approvalPolicy', value: string, models: CodexModel[] | null): { body: Record<string, string> | null; error: string | null } {
  const body: Record<string, string> = { [key]: value };
  if (key === 'model') {
    const m = models?.find(x => x.id === value);
    if (m && m.efforts.length && cur.effort && !m.efforts.includes(cur.effort)) { const e = defaultEffort(m); if (e) body.effort = e; }
  }
  return { body, error: null };
}
export function defaultModel(models: CodexModel[]): string {
  const v = visibleModels(models);
  return (v.find(m => m.id === 'gpt-6.2-astra') || v.find(m => m.isDefault) || v[0])?.id || '';
}
export function defaultEffort(m: CodexModel | null | undefined): string {
  if (!m) return '';
  if (m.id === 'gpt-6.2-astra' && m.efforts.includes('high')) return 'high';
  return m.defaultEffort && (!m.efforts.length || m.efforts.includes(m.defaultEffort)) ? m.defaultEffort : m.efforts[0] || '';
}

// ---------- tokens and the limit meter ----------

/** Total of a Codex token record (object or a plain number). */
export function tokTotal(t: CodexTokens | number | null | undefined): number {
  if (t == null) return 0;
  if (typeof t === 'number') return t;
  if (typeof t.total === 'number') return t.total;
  return (t.input || 0) + (t.output || 0);
}

/** "weekly", "5-hour", "3 h" from the window length in minutes. */
export function windowLabel(min: number | null | undefined): string {
  if (!min) return 'window';
  if (min === 10080) return 'weekly';
  if (min % 1440 === 0) return `${min / 1440}-day`;
  if (min % 60 === 0) return `${min / 60}-hour`;
  return `${min} min`;
}

export interface MeterView { pct: number | null; stale: boolean; rollout: boolean; window: string; resetsAt: string | null; second: { pct: number; window: string; resetsAt: string | null } | null }

export function meterView(m: CodexMeter): MeterView {
  const p = m.primary;
  const s = m.secondary;
  return {
    pct: p && Number.isFinite(p.usedPercent) ? p.usedPercent : null,
    stale: !!m.stale, rollout: m.source === 'rollout',
    window: windowLabel(p?.windowMinutes), resetsAt: p?.resetsAt ?? null,
    second: s && Number.isFinite(s.usedPercent) ? { pct: s.usedPercent, window: windowLabel(s.windowMinutes), resetsAt: s.resetsAt ?? null } : null,
  };
}

// ---------- tool calls ----------

export interface PatchChange { path: string; type: string | null; content?: string; diff?: string }

/** apply_patch changes: an array [{path, type, content?, diff?}] (transcript, approvals) or a map {path: change} (legacy approvals). */
export function patchChanges(changes: any): PatchChange[] {
  if (Array.isArray(changes)) return changes.filter(c => c && typeof c.path === 'string').map(c => ({ path: c.path, type: c.type ?? c.kind ?? null, content: typeof c.content === 'string' ? c.content : undefined, diff: typeof c.diff === 'string' ? c.diff : typeof c.unified_diff === 'string' ? c.unified_diff : undefined }));
  if (changes && typeof changes === 'object') return Object.entries<any>(changes).map(([path, c]) => {
    const type = c?.type ?? (c && typeof c === 'object' ? Object.keys(c)[0] ?? null : null);
    const inner = c && typeof c === 'object' && type && c[type] && typeof c[type] === 'object' ? c[type] : c || {};
    return { path, type, content: typeof inner.content === 'string' ? inner.content : undefined, diff: typeof inner.unified_diff === 'string' ? inner.unified_diff : typeof inner.diff === 'string' ? inner.diff : undefined };
  });
  return [];
}

/** Header summary of Codex tool calls (null = not a Codex-specific tool). */
export function codexToolSummary(name: string, input: any): string | null {
  const i = input || {};
  switch (name) {
    case 'apply_patch': {
      const ch = patchChanges(i.changes);
      if (!ch.length) return i.reason ? String(i.reason) : 'patch';
      const names = ch.map(c => c.path.split('/').pop() || c.path);
      return `${ch.length} ${ch.length === 1 ? 'file' : 'files'}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''}`;
    }
    case 'exec': return String(i.code || '').split('\n').find((l: string) => l.trim())?.trim() || 'code';
    case 'view_image': return String(i.path || '');
  }
  return null;
}

// ---------- armory ----------

/** Display label of an armory item id (drift, preview): Codex items get readable names, ids stay as they are. */
export function armoryItemLabel(item: string): string {
  if (item === 'codexMd') return 'Codex AGENTS.md';
  if (item === 'antigravityMd') return 'Antigravity GEMINI.md';
  if (item.startsWith('codex-skill:')) return `Codex skill ${item.slice('codex-skill:'.length)}`;
  if (item.startsWith('antigravity-skill:')) return `Antigravity skill ${item.slice('antigravity-skill:'.length)}`;
  // 0.27.0: armory agents (custom subagents), one item per tool
  if (item.startsWith('codex-agent:')) return `Codex agent ${item.slice('codex-agent:'.length)}`;
  if (item.startsWith('antigravity-agent:')) return `Antigravity agent ${item.slice('antigravity-agent:'.length)}`;
  if (item.startsWith('agent:')) return `Claude Code agent ${item.slice('agent:'.length)}`;
  const m = /^mcp:([a-z]+):(.+)$/.exec(item);
  if (m) return `${ARMORY_TOOL_LABEL[m[1]] || m[1]} MCP server ${m[2]}`;
  return item;
}
const ARMORY_TOOL_LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
