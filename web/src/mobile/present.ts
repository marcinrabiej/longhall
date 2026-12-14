// Phone UI (0.25.0): one standardized presentation for Claude, Codex and Antigravity sessions - list rows, sections,
// state chips, waiting items grouped by session, compact tool-call rows and history paging.
// Pure functions without React (tests: web/test/mobilePresent.test.ts, node --test).
import { sessionWaiting } from '../sessionPresentation.ts';
import { patchChanges, sessionTool } from '../codex.ts';
import { sessionRoleName, type NameStyle } from '../naming.ts';
import type { Entry, MachineNode, PermissionRequest, SessionNode, SessionTool } from '../types';

export interface MobileSession { machine: string; online: boolean; session: SessionNode }
export type Chip = 'needs' | 'working' | 'idle' | 'ended' | 'offline';
export const CHIP_LABEL: Record<Chip, string> = { needs: 'Needs you', working: 'Working', idle: 'Idle', ended: 'Ended', offline: 'Offline' };
export const TOOL_MARK: Record<SessionTool, { letter: string; label: string }> = {
  claude: { letter: 'C', label: 'Claude' }, codex: { letter: 'Cx', label: 'Codex' }, antigravity: { letter: 'A', label: 'Antigravity' },
};

export const baseName = (p: string | null | undefined) => (p || '').replace(/\/+$/, '').split('/').pop() || '';
export const homeShort = (p: string | null | undefined) => (p || '').replace(/^\/(Users|home)\/[^/]+/, '~');

/** Short relative time for a list ("now", "5 min", "3 h", "2 d"); '' without a time. */
export function relTime(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

export function allSessions(tree: MachineNode[]): MobileSession[] {
  return tree.flatMap(m => m.dirs.flatMap(d => d.sessions.map(session => ({ machine: m.name, online: m.status === 'online' && !m.stale, session }))));
}

/** Open hook requests of one session (they live on the machine, not on the session node). */
export function requestsOf(tree: MachineNode[], machine: string, sessionId: string): PermissionRequest[] {
  return tree.find(m => m.name === machine)?.permissions.filter(p => p.sessionId === sessionId) ?? [];
}

export function chipOf(x: MobileSession, requests = 0): Chip {
  const s = x.session;
  if (s.state === 'ended') return 'ended';
  if (!x.online || s.stale) return 'offline';
  if (requests > 0 || s.state === 'permission' || sessionWaiting(s).count > 0) return 'needs';
  // 0.25.3: background tasks (tests, agents) still running after the turn: working, like the panel's spinner
  if (s.state === 'working' || s.state === 'restarting' || (s.background?.length ?? 0) > 0) return 'working';
  return 'idle';
}

export interface Row {
  key: string; machine: string; sessionId: string; tool: SessionTool; name: string; meta: string[];
  chip: Chip; time: string; at: number; waiting: number; managed: boolean;
  /** 0.25.3: the panel's green dot - finished, not opened yet */
  unseen: boolean;
}

export function rowOf(x: MobileSession, tree: MachineNode[], style: NameStyle, now = Date.now()): Row {
  const s = x.session;
  const requests = x.online ? requestsOf(tree, x.machine, s.sessionId).length : 0;
  const waiting = requests + (x.online ? sessionWaiting(s).forms + Number(sessionWaiting(s).dialog && !requests) : 0);
  const role = sessionRoleName(s, style).text;
  const profile = s.profile && s.profile !== 'default' ? s.profile : '';
  const meta = [baseName(s.groupCwd || s.cwd), x.machine, role, profile].filter(Boolean);
  return {
    key: `${x.machine}/${s.sessionId}`, machine: x.machine, sessionId: s.sessionId, tool: sessionTool(s),
    name: sessionName(s), meta, chip: chipOf(x, requests), time: relTime(s.eventAt || s.lastActivity, now),
    at: Date.parse(s.eventAt || s.lastActivity || '') || 0, waiting, managed: s.managed, unseen: !!s.unseen && s.state !== 'ended',
  };
}

export const sessionName = (s: Pick<SessionNode, 'name' | 'sessionId'> & { agy?: SessionNode['agy'] }) => s.name || s.agy?.title || s.sessionId.slice(0, 8);

/**
 * Sessions tab (0.25.3): the coordinator (Jarl) on top, then pinned sessions in pin order, then the rest by recent
 * activity (`recent`, every state but ended), ended last. `needs` and `working` are the filters above the list
 * (they include the coordinator and pinned sessions).
 */
export interface Sections { jarl: Row[]; pinned: Row[]; needs: Row[]; working: Row[]; unread: Row[]; recent: Row[]; ended: Row[] }
/** Needs you, Working, Recent (idle and offline), Ended; newest first in each. `machine` = quick filter (null = all). */
export function sectionsOf(tree: MachineNode[], style: NameStyle, machine: string | null = null, now = Date.now(), pins: string[] = [], jarl: string | null = null): Sections {
  const rows = allSessions(tree).filter(x => !machine || x.machine === machine).map(x => rowOf(x, tree, style, now)).sort((a, b) => b.at - a.at);
  const keyOf = (r: Row) => `${r.machine}/${r.sessionId}`;
  const open = rows.filter(r => r.chip !== 'ended');
  const top = open.filter(r => keyOf(r) === jarl);
  const pinned = pins.filter(k => k !== jarl).map(k => open.find(r => keyOf(r) === k)).filter((r): r is Row => !!r);
  const placed = new Set([...top, ...pinned].map(keyOf));
  return {
    jarl: top, pinned,
    needs: rows.filter(r => r.chip === 'needs'), working: rows.filter(r => r.chip === 'working'),
    // 0.25.6: the green dot: a turn finished and the session was not opened since
    unread: rows.filter(r => r.unseen),
    // working sessions first (as the panel's Recent), then by last activity
    recent: open.filter(r => !placed.has(keyOf(r))).sort((a, b) => Number(b.chip === 'working') - Number(a.chip === 'working')), ended: rows.filter(r => r.chip === 'ended'),
  };
}

export type WaitKind = 'permission' | 'question' | 'plan' | 'codex-approval' | 'codex-form' | 'dialog' | 'form';
export interface WaitItem { key: string; kind: WaitKind; machine: string; online: boolean; sessionId: string; req?: PermissionRequest; session: SessionNode | null }
export interface WaitGroup { key: string; machine: string; sessionId: string; session: SessionNode | null; items: WaitItem[] }

export function requestKind(req: PermissionRequest): WaitKind {
  if (req.event === 'CodexElicitation') return 'codex-form';
  if (req.event === 'CodexApproval') return 'codex-approval';
  if (req.toolName === 'AskUserQuestion') return 'question';
  if (req.toolName === 'ExitPlanMode') return 'plan';
  return 'permission';
}

/** Everything that waits for the user, grouped by session (sessions in tree order, the oldest request first). */
export function waitGroups(tree: MachineNode[]): WaitGroup[] {
  const groups = new Map<string, WaitGroup>();
  const add = (machine: string, sessionId: string, session: SessionNode | null, item: WaitItem) => {
    const key = `${machine}/${sessionId}`;
    let g = groups.get(key);
    if (!g) { g = { key, machine, sessionId, session, items: [] }; groups.set(key, g); }
    g.items.push(item);
  };
  for (const m of tree) {
    const online = m.status === 'online' && !m.stale;
    const all = m.dirs.flatMap(d => d.sessions);
    const reqs = [...m.permissions].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    for (const req of reqs) {
      const session = all.find(s => s.sessionId === req.sessionId) ?? null;
      if (session?.state === 'ended') continue;
      add(m.name, req.sessionId || '', session, { key: `${m.name}/req/${req.id}`, kind: requestKind(req), machine: m.name, online, sessionId: req.sessionId || '', req, session });
    }
    for (const session of all) {
      const w = sessionWaiting(session);
      if (w.forms && online) add(m.name, session.sessionId, session, { key: `${m.name}/form/${session.sessionId}`, kind: 'form', machine: m.name, online, sessionId: session.sessionId, session });
      if (session.dialog && !reqs.some(r => r.sessionId === session.sessionId) && (w.dialog || !online)) add(m.name, session.sessionId, session, { key: `${m.name}/dialog/${session.sessionId}/${session.dialog.id}`, kind: 'dialog', machine: m.name, online, sessionId: session.sessionId, session });
    }
  }
  return [...groups.values()];
}
export const waitCount = (groups: WaitGroup[]) => groups.reduce((n, g) => n + g.items.length, 0);

/**
 * 0.26.21: what was just answered on this phone, per session. The hub drops an answered request at once, but its
 * session node keeps the terminal dialog of the same question until the hub's next refresh (1.5-6 s), and the phone
 * reads the tree right after the answer: it then showed the question again as a new, fully expanded "Terminal question"
 * card until its next poll. The same happened with a Codex form (the tree lists it a few seconds longer than the
 * history). For ANSWER_GRACE_MS such a card stays the one collapsed line of the answer.
 */
export const ANSWER_GRACE_MS = 12_000;
interface AnswerMark { text: string; at: number; dialog: string | null; form: string | null }
const answerMarks = new Map<string, AnswerMark[]>();
const dialogKey = (d: any): string | null => (d && (d.baseId || d.id)) || null;
/** Remembers an answer: `session` is the node at the time of the answer (its terminal dialog), `form` an async form id. */
export function noteAnswered(machine: string, sessionId: string, text: string, session?: Pick<SessionNode, 'dialog'> | null, form: string | null = null, now = Date.now()): void {
  if (!sessionId) return;
  const key = `${machine}/${sessionId}`;
  const live = (answerMarks.get(key) ?? []).filter(a => now - a.at < ANSWER_GRACE_MS);
  answerMarks.set(key, [...live, { text, at: now, dialog: dialogKey(session?.dialog), form }]);
  if (answerMarks.size > 50) answerMarks.delete(answerMarks.keys().next().value as string);
}
/** The answer was refused (or not taken): its card comes back. */
export function forgetAnswered(machine: string, sessionId: string, text: string): void {
  const key = `${machine}/${sessionId}`;
  const rest = (answerMarks.get(key) ?? []).filter(a => a.text !== text);
  if (rest.length) answerMarks.set(key, rest); else answerMarks.delete(key);
}
export function clearAnswered(): void { answerMarks.clear(); }
/**
 * The answer line to show instead of a card that only echoes a question answered a moment ago; null = show the card.
 * Never for a request (a new question is always shown), never for a dialog the agent reports as not taken
 * (`expiredRequest`) and never for another dialog or form than the answered one.
 */
export function answeredEcho(item: WaitItem, now = Date.now()): string | null {
  if (item.req || (item.kind !== 'dialog' && item.kind !== 'form')) return null;
  const marks = (answerMarks.get(`${item.machine}/${item.sessionId}`) ?? []).filter(a => now - a.at < ANSWER_GRACE_MS);
  if (!marks.length) return null;
  if (item.kind === 'form') {
    const open = item.session?.openFormIds;
    return marks.find(a => a.form && (!open || open.includes(a.form)))?.text ?? null;
  }
  if (item.session?.expiredRequest) return null;
  const shown = dialogKey(item.session?.dialog);
  // an answer given while the tree had no dialog yet matches the first dialog seen after it
  return marks.find(a => !a.form && (a.dialog ? a.dialog === shown : true))?.text ?? null;
}

/** Codex and Antigravity name the same actions differently: one label for the phone row. */
const TOOL_LABELS: Record<string, string> = {
  apply_patch: 'Edit', exec: 'Code', view_image: 'Image', run_command: 'Bash', command: 'Bash', view_file: 'Read', read_file: 'Read',
  write_to_file: 'Write', write_file: 'Write', replace_file_content: 'Edit', multi_replace_file_content: 'Edit', edit_file: 'Edit', code_action: 'Edit',
  grep_search: 'Grep', find_by_name: 'Glob', list_dir: 'List', search_web: 'WebSearch', read_url_content: 'WebFetch', view_code_item: 'Read', browser_subagent: 'Browser',
};
const TARGET_KEYS = ['CommandLine', 'command', 'cmd', 'TargetFile', 'AbsolutePath', 'file_path', 'path', 'Path', 'DirectoryPath', 'SearchPath', 'Query', 'query', 'pattern', 'Pattern', 'Url', 'url', 'description', 'Description'];
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Calls that never hide inside a group of tool calls: questions, plans and checklists get their own row. */
export const STANDALONE_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode', 'TodoWrite', 'update_steps']);
export const isMcpTool = (name: string) => name.startsWith('mcp__') || name === 'call_mcp_tool' || name.includes('.');

/** The normalized label of a tool name ("run_command" -> "Bash", "mcp__github__create_issue" -> "create_issue"). */
export function toolLabel(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return mcp[2];
  if (name === 'TodoWrite') return 'Todos';
  if (name === 'update_steps') return 'Plan';
  if (name === 'AskUserQuestion') return 'Question';
  if (name === 'manage_task') return 'Task';
  return TOOL_LABELS[name] || (/^[a-z]+(_[a-z]+)+$/.test(name) ? name.split('_').map((w, i) => (i ? w : w[0].toUpperCase() + w.slice(1))).join(' ') : name);
}

/** Claude's TodoWrite and Antigravity's update_steps as one checklist; null when the input has no list. */
export interface Step { title: string; status: 'done' | 'active' | 'pending' }
export function stepsOf(name: string, input: any): Step[] | null {
  const i = input && typeof input === 'object' ? input : {};
  const list = name === 'TodoWrite' ? i.todos : name === 'update_steps' ? i.steps : null;
  if (!Array.isArray(list)) return null;
  return list.map((t: any) => ({
    title: str(t?.content) || str(t?.title) || str(t?.activeForm) || str(t?.description),
    status: ['completed', 'done', 'complete'].includes(t?.status) ? 'done' : ['in_progress', 'active', 'running'].includes(t?.status) ? 'active' : 'pending',
  }));
}
export function stepsLine(steps: Step[]): string {
  const current = steps.find(s => s.status === 'active');
  return `${steps.filter(s => s.status === 'done').length}/${steps.length} done${current?.title ? ` · ${current.title}` : ''}`;
}

/** The first question of an AskUserQuestion call (Claude or Antigravity): header, else the question text. */
export function questionTitle(input: any): string {
  const q = Array.isArray(input?.questions) ? input.questions[0] : null;
  return str(q?.header) || str(q?.question) || '';
}
/** The chosen answer of an AskUserQuestion from its tool result ('' when the result does not carry it). */
export function questionAnswer(result: { content: string; isError: boolean; answers?: Record<string, string> } | null | undefined): string {
  if (!result) return '';
  if (result.answers && Object.keys(result.answers).length) return Object.values(result.answers).join(' · ');
  const content = (result.content || '').trim();
  const pairs = [...content.matchAll(/"[^"]*"="([^"]*)"/g)].map(m => m[1]);
  if (pairs.length) return pairs.join(' · ');
  if (result.isError) return 'Declined';
  if (/^[[{]/.test(content)) {
    try {
      const j = JSON.parse(content);
      const a = j?.answers ?? j?.answer;
      if (typeof a === 'string') return a;
      if (Array.isArray(a)) return a.map(x => (typeof x === 'string' ? x : str(x?.answer) || str(x?.label))).filter(Boolean).join(' · ');
      if (a && typeof a === 'object') return Object.values(a).map(v => (Array.isArray(v) ? v.join(', ') : String(v))).join(' · ');
    } catch { /* not JSON */ }
    return '';
  }
  return content.length <= 120 && !content.includes('\n') ? content : '';
}

/** Tool and target for a one-line row, e.g. { tool: 'Bash', target: 'npm test' }. `summary` = the panel's toolSummary. */
export function toolLine(name: string, input: any, summary: (name: string, input: any) => string): { tool: string; target: string } {
  const tool = toolLabel(name);
  const i = input && typeof input === 'object' ? input : {};
  const cut = (t: string) => { const one = homeShort(t.split('\n').find(l => l.trim())?.trim() || ''); return one.length > 160 ? `${one.slice(0, 159)}…` : one; };
  const steps = stepsOf(name, i);
  if (steps) return { tool, target: cut(stepsLine(steps)) };
  if (name === 'AskUserQuestion') return { tool, target: cut(questionTitle(i)) };
  if (name === 'call_mcp_tool') return { tool: str(i.ServerName) || 'MCP', target: cut(str(i.ToolName)) };
  if (name === 'manage_task') return { tool, target: cut([str(i.Action), str(i.TaskId)].filter(Boolean).join(' · ')) };
  let target = '';
  if (TOOL_LABELS[name] && !['apply_patch', 'exec', 'view_image'].includes(name)) {
    const k = TARGET_KEYS.find(k => typeof i[k] === 'string' && i[k].trim());
    target = k ? String(i[k]) : '';
  }
  if (!target) target = summary(name, i);
  // never raw JSON in a collapsed row (the panel's fallback summary is "key: <JSON>")
  if (/^[\w-]+: [[{]/.test(target.trim()) || /^[[{]/.test(target.trim())) target = '';
  return { tool, target: cut(target) };
}

/** Group summary like the Claude Code app: "Ran 5 commands, read 3 files, edited 2 files" ("N steps" for other calls). */
const KINDS: [test: (label: string, name: string) => boolean, one: string, many: (n: number) => string][] = [
  [(_l, n) => isMcpTool(n), 'made an MCP call', n => `made ${n} MCP calls`],
  [l => l === 'Bash' || l === 'Code', 'ran a command', n => `ran ${n} commands`],
  [l => l === 'Read' || l === 'Image', 'read a file', n => `read ${n} files`],
  [l => l === 'Edit' || l === 'MultiEdit' || l === 'NotebookEdit', 'edited a file', n => `edited ${n} files`],
  [l => l === 'Write', 'wrote a file', n => `wrote ${n} files`],
  [l => l === 'Grep' || l === 'Glob' || l === 'List', 'ran a search', n => `ran ${n} searches`],
  [l => l === 'WebFetch' || l === 'WebSearch' || l === 'Browser', 'used the web', n => `used the web ${n} times`],
  [l => l === 'Task' || l === 'Agent', 'ran a subagent', n => `ran ${n} subagents`],
];
export function groupSummary(names: string[]): string {
  const counts = new Map<number, number>();
  let other = 0;
  for (const name of names) {
    const label = toolLabel(name);
    const k = KINDS.findIndex(([t]) => t(label, name));
    if (k < 0) other++; else counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (!counts.size) return names.length === 1 ? '1 step' : `${names.length} steps`;
  const parts = [...counts].map(([k, n]) => (n === 1 ? KINDS[k][1] : KINDS[k][2](n)));
  if (other) parts.push(other === 1 ? '1 other step' : `${other} other steps`);
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

/** One transcript node: an item that is not assistant output, one assistant part (text, image, form, a standalone tool
 * row) or a run of tool calls without text between them (across assistant entries; hidden thinking does not break it). */
type B = { kind: string; [k: string]: any };
export type TNode<I, U> =
  | { kind: 'item'; key: string; it: I }
  | { kind: 'part'; key: string; b: B }
  | { kind: 'tools'; key: string; uses: U[] };
export function transcriptNodes<I extends { kind: string; key: string; style?: string; parts?: { b: B }[] }, U extends { kind: 'tool_use'; id: string; name: string }>(items: I[]): TNode<I, U>[] {
  const out: TNode<I, U>[] = [];
  let run: U[] | null = null;
  const flush = () => { if (run?.length) out.push({ kind: 'tools', key: `g:${run[0].id}`, uses: run }); run = null; };
  for (const it of items) {
    if (it.kind !== 'assistant') {
      if (it.kind === 'note' && it.style === 'tech') continue; // hidden on the phone: no break
      flush(); out.push({ kind: 'item', key: it.key, it });
      continue;
    }
    (it.parts ?? []).forEach(({ b }, n) => {
      if (b.kind === 'thinking') return;
      if (b.kind === 'tool_use' && !STANDALONE_TOOLS.has(String(b.name))) { (run ??= []).push(b as unknown as U); return; }
      if (b.kind === 'text' && !String(b.text ?? '').trim()) return;
      flush(); out.push({ kind: 'part', key: `${it.key}:${n}`, b });
    });
  }
  flush();
  return out;
}

/** The expanded body of a tool call: input sections by tool kind; never the whole JSON when a short form exists. */
export interface DetailPart { label: string; text: string; diff?: boolean }
export function toolDetail(name: string, input: any): DetailPart[] {
  const i = input && typeof input === 'object' ? input : {};
  const lines = (prefix: string, t: string) => t.split('\n').map(l => prefix + l).join('\n');
  if ((name === 'Bash' || name === 'run_command') && (str(i.command) || str(i.CommandLine))) {
    const description = str(i.description) || str(i.toolSummary);
    return [...(description ? [{ label: 'Description', text: description }] : []), { label: str(i.workdir) || str(i.Cwd) ? `Command in ${homeShort(str(i.workdir) || str(i.Cwd))}` : 'Command', text: `$ ${str(i.command) || str(i.CommandLine)}` }];
  }
  if (name === 'Edit' && str(i.file_path)) return [{ label: homeShort(i.file_path), text: `${lines('- ', str(i.old_string))}\n${lines('+ ', str(i.new_string))}`, diff: true }];
  if (name === 'MultiEdit' && Array.isArray(i.edits)) return i.edits.map((e: any, n: number) => ({ label: `${homeShort(str(i.file_path))} (${n + 1}/${i.edits.length})`, text: `${lines('- ', str(e?.old_string))}\n${lines('+ ', str(e?.new_string))}`, diff: true }));
  if (name === 'Write' && str(i.file_path)) return [{ label: homeShort(i.file_path), text: str(i.content) }];
  // Antigravity file tools
  if ((name === 'read_file' || name === 'view_file') && (str(i.Path) || str(i.AbsolutePath))) {
    const from = Number(i.StartLine), to = Number(i.EndLine);
    const range = Number.isFinite(from) && Number.isFinite(to) && (i.StartLine != null || i.EndLine != null) ? ` (lines ${from}-${to})` : Number.isFinite(from) && i.StartLine != null ? ` (from line ${from})` : Number.isFinite(to) && i.EndLine != null ? ` (up to line ${to})` : '';
    return [{ label: 'File', text: `${homeShort(str(i.Path) || str(i.AbsolutePath))}${range}` }];
  }
  if ((name === 'write_file' || name === 'write_to_file') && (str(i.Path) || str(i.TargetFile))) return [{ label: homeShort(str(i.Path) || str(i.TargetFile)), text: str(i.Content) || str(i.CodeContent) }];
  if (name === 'edit_file' && str(i.Path)) return [{ label: homeShort(i.Path), text: `${lines('- ', str(i.Target))}\n${lines('+ ', str(i.Replacement))}`, diff: true }];
  if (name === 'call_mcp_tool' && (str(i.ServerName) || str(i.ToolName))) {
    let args: unknown = i.Arguments;
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* keep the text */ } }
    const text = args == null || args === '' ? '' : typeof args === 'string' ? args : JSON.stringify(args, null, 2);
    return text && text !== '{}' ? [{ label: `${str(i.ServerName) || 'MCP'} · ${str(i.ToolName)}`, text }] : [];
  }
  if (name === 'apply_patch' && i.changes) {
    const ch = patchChanges(i.changes);
    if (ch.length) return ch.map(c => ({ label: `${homeShort(c.path)}${c.type ? ` (${c.type})` : ''}`, text: c.diff || c.content || '(no diff)', diff: !!c.diff }));
  }
  if (name === 'exec' && str(i.code)) return [{ label: 'Code', text: i.code }];
  const steps = stepsOf(name, i);
  if (steps) return [{ label: name === 'TodoWrite' ? 'Todos' : 'Plan', text: steps.map(s => `${s.status === 'done' ? '[x]' : s.status === 'active' ? '[~]' : '[ ]'} ${s.title}`).join('\n') }];
  if ((name === 'Task' || name === 'Agent') && (str(i.prompt) || str(i.description))) return [{ label: str(i.subagent_type) || 'Subagent', text: [str(i.description), str(i.prompt)].filter(Boolean).join('\n\n') }];
  if (name === 'ExitPlanMode' && str(i.plan)) return [{ label: 'Plan', text: i.plan }];
  if (!Object.keys(i).length) return [];
  return [{ label: 'Input', text: JSON.stringify(i, null, 2) }];
}

/** Clip long text for a phone (the block scrolls inside itself; "Show all" lifts the clip). */
export function clip(text: string, max = 4000): { text: string; clipped: boolean } {
  return text.length > max ? { text: `${text.slice(0, max)}\n…`, clipped: true } : { text, clipped: false };
}

/** Keep earlier pages ("Load earlier") under the latest page; the latest page wins for lines it covers. */
export function mergeHistory(earlier: Entry[], latest: Entry[]): Entry[] {
  if (!latest.length) return earlier;
  const first = latest[0].line;
  return [...earlier.filter(e => e.line < first), ...latest];
}
/**
 * 0.26.9: the phone keeps what it already read and adds the newest page to it. Before, every poll replaced the view
 * with the last HISTORY_PAGE lines: in a busy turn (hundreds of lines a minute) the user's own message left that window
 * within seconds, vanished from the conversation and its "sending" bubble never found it, so it stayed for good.
 * `next` must reach back to `prev` (the caller fetches older pages until it does); when it does not, it replaces it.
 */
export const KEEP_ENTRIES = 1500;
export function extendLatest(prev: Entry[], next: Entry[], keep = KEEP_ENTRIES): Entry[] {
  if (!next.length) return prev;
  if (!prev.length || next[0].line > prev[prev.length - 1].line + 1) return next.slice(-keep);
  const first = next[0].line;
  const merged = [...prev.filter(e => e.line < first), ...next];
  return merged.length > keep ? merged.slice(-keep) : merged;
}
/**
 * 0.26.21: a poll that brought nothing new keeps the list the view already shows (the same array), so the conversation
 * is not built and rendered again every 5 s. `page` = how many of the newest entries the poll fetched; only those can
 * differ, older lines never change.
 */
export function keepIfSame(prev: Entry[], merged: Entry[], page: number): Entry[] {
  if (!prev.length || prev.length !== merged.length || prev[0].line !== merged[0].line) return merged;
  const n = Math.max(1, Math.min(page, merged.length));
  return JSON.stringify(prev.slice(-n)) === JSON.stringify(merged.slice(-n)) ? prev : merged;
}
/**
 * 0.26.23: the phone asks only for the entries after the newest one it has (history?afterLine=), instead of reading
 * the whole last page (about 100 kB) every 5 s. Lines never change once written, so what it has stays valid; a poll
 * that brings nothing returns the same array and nothing renders. `add` comes oldest first.
 */
export function appendAfter(prev: Entry[], add: Entry[], keep = KEEP_ENTRIES): Entry[] {
  const last = prev.length ? prev[prev.length - 1].line : 0;
  const fresh = add.filter(e => e.line > last);
  if (!fresh.length) return prev;
  const merged = [...prev, ...fresh];
  return merged.length > keep ? merged.slice(-keep) : merged;
}
/** How many entries one incremental read asks for; a full answer means the phone fell too far behind and reads the
 *  last page the usual way (which closes the gap or starts the view anew). */
export const AFTER_PAGE = 400;
/** True when an incremental answer can be trusted: not a full page, and the transcript did not shrink or restart. */
export function afterUsable(lastLine: number, r: { entries?: Entry[]; totalLines?: number }): boolean {
  return Array.isArray(r.entries) && r.entries.length < AFTER_PAGE && (typeof r.totalLines !== 'number' || r.totalLines >= lastLine);
}
/** 0.26.23: how many of the newest entries a conversation shows at first; the rest waits behind "Load earlier". */
export const SHOW_ENTRIES = 300;
/**
 * Index of the first entry to show. `fromLine` is the line the view showed first last time (null: no window yet).
 * At the bottom the window follows the end and is cut back to SHOW_ENTRIES once it has grown by a third; scrolled up
 * it only grows, so nothing moves under the reader.
 */
export function showFrom(entries: Entry[], fromLine: number | null, atBottom: boolean, show = SHOW_ENTRIES): number {
  if (entries.length <= show) return 0;
  const newest = entries.length - show;
  if (fromLine == null) return newest;
  let i = entries.findIndex(e => e.line >= fromLine);
  if (i < 0) i = newest;
  return atBottom && entries.length - i > show + Math.ceil(show / 3) ? newest : i;
}
/** True when the newest page starts after what the phone already has: older pages are needed to close the gap. */
export function historyGap(prev: Entry[], next: Entry[], fullPage: boolean): boolean {
  return fullPage && prev.length > 0 && next.length > 0 && next[0].line > prev[prev.length - 1].line + 1;
}
export const HISTORY_PAGE = 120;
export const EARLIER_PAGE = 200;
/** history?limit=N&beforeLine= (N capped at 400 by the device policy) */
export function historyQuery(limit: number, beforeLine?: number | null, afterLine?: number | null): string {
  const n = Math.max(1, Math.min(400, Math.floor(limit)));
  if (afterLine != null && afterLine > 0) return `?limit=${n}&afterLine=${Math.floor(afterLine)}`;
  return `?limit=${n}${beforeLine != null && beforeLine > 0 ? `&beforeLine=${Math.floor(beforeLine)}` : ''}`;
}

/** 0.26.23: the session list request the hub holds until something changes. */
export interface TreeAnswer { machines?: MachineNode[]; version?: string; at?: string; unchanged?: boolean }
export const TREE_WAIT_S = 15; // under the app's 20 s read timeout
/** The device, name style, pins and coordinator are read this often (and at start, on resume, after an action). */
export const SLOW_READS_MS = 60_000;
/** A read still in flight after this long is given up on and the loop starts a new one. */
export const STALLED_READ_MS = 40_000;
/** A version the hub gave is used only in the shape the app's request policy lets through. */
export function treeVersionOf(v: unknown): string | null { return typeof v === 'string' && /^[0-9a-f]{6,40}-[0-9a-f]{6,40}$/.test(v) ? v : null; }
export function treeWait(version: string | null): string { return version ? `?version=${version}&wait=${TREE_WAIT_S}` : ''; }
/** When to read the list next. A hub that holds the request is asked again at once, but not more often than every
 *  1.5 s (a burst of changes is one read); a hub that does not is polled every 5 s as before 0.26.23. */
export function nextReadIn(held: boolean, tookMs: number): number { return held ? Math.max(0, 1500 - Math.max(0, tookMs)) : 5000; }

/** Why the composer cannot send now ('' = it can). */
/** 0.25.8: the phone shows Offline only after the hub stayed unreachable this long (failed polls retry every 2 s). */
export const OFFLINE_AFTER_MS = 12_000;
/** 0.25.8: after a send, "… is starting" stays until the hub reports the turn, at most this long. */
export const SENT_GRACE_MS = 20_000;
/** The row under the transcript while a session works, as in the panel ("Claude is working…"). */
export function workingLabel(tool: SessionTool | undefined, starting: boolean): string {
  return `${TOOL_MARK[tool ?? 'claude']?.label ?? 'Claude'} is ${starting ? 'starting' : 'working'}…`;
}
export function offlineNow(failingSince: number, now: number): boolean { return failingSince > 0 && now - failingSince >= OFFLINE_AFTER_MS; }

export function sendBlock(x: MobileSession | null | undefined, connected: boolean): string {
  if (!connected) return 'Offline';
  if (!x) return 'Session not available';
  const s = x.session;
  if (!x.online) return 'Machine offline';
  if (s.state === 'ended') return 'Session ended';
  if (s.state === 'restarting') return 'Restarting…';
  return '';
}

/**
 * 0.25.8: messages go in at any time, as in the panel; the placeholder says when the session gets one. The hub picks
 * the mode (`InboxService.send`): Claude Code reads it during its turn, Antigravity after the current step (agents
 * with agy-steer) or after the turn, Codex adds it to the running turn; with a decision open it waits on the hub.
 */
export function sendHint(x: MobileSession | null | undefined, label: string, steer: boolean): string {
  const s = x?.session;
  if (!s) return `Message ${label}`;
  const tool = s.tool ?? 'claude';
  if (s.state === 'permission' || s.dialog) return 'Delivered after the decision';
  if (s.state !== 'working') return `Message ${label}`;
  if (tool === 'codex') return 'Added to the running turn';
  if (tool === 'antigravity') return steer && s.managed ? 'Delivered after the current step' : 'Delivered when the turn ends';
  return 'Read during this turn';
}

/** What the hub did with a phone message (reply of POST .../send). */
export function sentLabel(r: any, images: number): string {
  if (r?.queued) return 'Queued: delivered when the session is ready. Do not resend.';
  if (r?.steered) return 'Added to the running turn.';
  return images ? `Message sent with ${images === 1 ? 'an image' : `${images} images`}.` : 'Message sent.';
}

export interface InboxRow { id: number; text: string; images?: string[]; actor: string; status: string; createdAt: string; error: string | null }
/** Messages still waiting in the session inbox (queued or being delivered), oldest first. */
export function waitingInbox(rows: InboxRow[] | undefined): InboxRow[] {
  return (rows ?? []).filter(r => r.status === 'queued' || r.status === 'delivering').sort((a, b) => a.id - b.id);
}

/** An Antigravity decision the hub sent but agy did not take (agy-decision reply with closed === false). */
export const AGY_STILL_OPEN = 'Sent, but Antigravity still shows the dialog - answer it on the computer';

export const DELAYS = [0, 30, 120] as const;
/** 0.26.4: "Quiet while at the computer" choices, seconds (0 = off) */
export const DESK_QUIET = [0, 15, 30, 60, 300] as const;
export const delayLabel = (s: number) => (s === 0 ? 'At once' : s < 60 ? `${s} s` : `${s / 60} min`);
/** A pairing QR / link: shown host for the confirmation line ('' when not a link). */
export function linkHost(text: string): string {
  try {
    const t = text.trim();
    if (t.startsWith('longhall://')) return new URL(new URL(t.replace(/^longhall:/, 'https:')).searchParams.get('url') || '').host;
    if (/^https:\/\//.test(t)) return new URL(t).host;
  } catch { /* not a link */ }
  return '';
}

/** A hub notice (GET /api/notifications). */
export interface Notice { id: number; title: string; body: string; at: string; kind?: string; url?: string | null }
/** 0.26.1: hub notices for the "Needs you" tab (finished, review, failure, limit, proposal): permission notices are
 * the waiting cards themselves. Newest first, the last 48 hours, at most `max`. */
export function recentUpdates<T extends { id: number; at: string; kind?: string }>(notices: T[], now = Date.now(), max = 20): T[] {
  return notices.filter(n => n.kind !== 'permission' && now - Date.parse(n.at) < 48 * 3600_000).sort((a, b) => b.id - a.id).slice(0, max);
}
/** The session a notice links to ("#/s/<machine>/<session>"), or null. */
export function noticeTarget(url?: string | null): { machine: string; sessionId: string } | null {
  const m = /^#\/s\/([^/]+)\/([^/?#]+)$/.exec(url || '');
  if (!m) return null;
  try { return { machine: decodeURIComponent(m[1]), sessionId: decodeURIComponent(m[2]) }; } catch { return null; }
}
export const UPDATES_SEEN = 'longhall.updates.seen';
export function updatesSeen(): number { try { return Number(localStorage.getItem(UPDATES_SEEN)) || 0; } catch { return 0; } }
export function markUpdatesSeen(id: number) { try { if (id > updatesSeen()) localStorage.setItem(UPDATES_SEEN, String(id)); } catch { /* private mode */ } }
