// 0.26.11: the phone's session menu - its actions and rows (pure; the sheet is SessionMenu.tsx). 0.26.12 (owner, 6.12):
// everything the panel's session panel shows - its usage tiles, the account's plan limits, the whole Info section - and Close.
import type { SessionNode } from '../types';
import { relTime } from './present.ts';
import { fmtTok, fmtUsd, fmtWindowShare, homeShort } from '../format.ts';
import { codexOwner, tokTotal } from '../codex.ts';

const MODE: Record<string, string> = { default: 'Ask', manual: 'Ask', acceptEdits: 'Accept edits', plan: 'Plan', bypassPermissions: 'Bypass permissions', auto: 'Auto', dontAsk: "Don't ask" };
const TOOL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

export interface MenuActions { restart: boolean; clear: boolean; clearWhy: string | null; close: boolean; resume?: boolean }

/** Which actions the session offers on the phone, as in the panel: Claude in tmux, Antigravity started by Longhall. */
export function menuActions(s: SessionNode, features: string[], canRespond: boolean, online: boolean): MenuActions {
  if (!canRespond || !online) return { restart: false, clear: false, clearWhy: null, close: false };
  const tool = s.tool || 'claude';
  const busy = s.state === 'working' || s.state === 'permission' || s.state === 'waiting';
  const restart = tool === 'claude' ? !!s.tmux : tool === 'antigravity' ? !!s.managed : false;
  const clear = tool === 'claude' ? !!(s.tmux && s.writable) : tool === 'antigravity' ? !!(s.managed && s.writable && s.pid && features.includes('agy-clear')) : false;
  // the panel's Close (NamePrompt canEnd): sessions Longhall started in its own tmux, Longhall Codex threads
  const close = s.state !== 'restarting' && s.state !== 'ended' && !!s.managed && !s.adopted
    && ((s.tmux?.session || '').startsWith('longhall-') || (tool === 'codex' && features.includes('codex-control')));
  // 0.26.17: an ended Claude Code session Longhall started resumes its conversation in a new tmux session
  const resume = tool === 'claude' && !s.tmux && !s.pid && !!s.managed && !s.adopted && features.includes('resume-ended');
  return { restart, clear, clearWhy: clear && busy ? 'Clear works when the session is idle.' : null, close, ...(resume ? { resume } : {}) };
}

export function contextText(c: SessionNode['context']): string {
  if (!c || c.pct == null) return '-';
  const k = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
  return `${Math.round(c.pct)}%${c.used != null && c.size ? ` (${k(c.used)} of ${k(c.size)})` : ''}`;
}

const SANDBOX: Record<string, string> = { 'read-only': 'read-only', 'workspace-write': 'workspace write', 'danger-full-access': 'full access (no sandbox)' };
const AGY_MODE: Record<string, string> = { default: 'Ask', 'accept-edits': 'Accept edits', plan: 'Plan', auto: 'Auto' };
const STATE_FROM: Record<string, string> = { hook: 'Longhall hooks', registry: 'Claude Code registry', screen: 'terminal screen', summary: 'agy conversation index' };

/** The panel's Info section, row for row (SessionPanel.tsx), in the phone's words. */
export function sessionRows(s: SessionNode, machine: string, role: string): [string, string][] {
  const tool = s.tool || 'claude';
  const tmux = s.tmux ? `${s.tmux.session}:${s.tmux.window} ${s.tmux.pane}` : '-';
  const rows: [string, string][] = [['Machine', machine], ['Folder', homeShort(s.groupCwd || s.cwd) || '-']];
  if (s.groupCwd && s.cwd && s.groupCwd !== s.cwd) rows.push(['Shell now in', homeShort(s.cwd)]);
  if (tool === 'codex') {
    const c = s.codex;
    rows.push(['Tool', `Codex${c?.version ? ` ${c.version}` : ''}`], ['Owner', `${c?.owner === 'longhall' ? 'Longhall' : codexOwner(s)}${s.writable ? '' : ' (read-only here)'}`]);
    if (c?.originator) rows.push(['Originator', c.originator]);
    rows.push(['Sandbox', c?.sandbox ? SANDBOX[c.sandbox] || c.sandbox : '-'], ['Approval', c?.approvalPolicy || '-']);
    if (c?.agentPath || c?.agentNickname) rows.push(['Subagent', [c.agentNickname, c.agentPath].filter(Boolean).join(' ')]);
    if (s.parentId) rows.push(['Parent thread', s.parentId.slice(0, 13)]);
    rows.push(['Loaded', c?.loaded ? 'yes (in the app-server)' : 'no']);
  } else if (tool === 'antigravity') {
    rows.push(['Tool', 'Antigravity (agy)'], ['Started by', s.managed ? 'Longhall' : 'your terminal (unmanaged)'], ['Conversation', s.agy?.conversationId || 'none yet']);
    if (s.agy?.title) rows.push(['Title (agy)', s.agy.title]);
    rows.push(['tmux', tmux], ['Process', s.pid != null ? String(s.pid) : '-']);
  } else {
    rows.push(['Tool', 'Claude Code'], ['tmux', tmux], ['Process', s.pid != null ? String(s.pid) : '-'],
      ['Managed', s.managed ? (s.adopted ? 'yes (adopted by restart)' : 'yes (Longhall)') : 'no (your session)'],
      ['Remote Control', s.remoteControl ? 'yes' : 'no'], ['Claude Code', s.claudeVersion || '-']);
  }
  rows.push(['State from', STATE_FROM[s.stateSource] || s.stateSource || '-'],
    ['Model', s.configuredModel || s.model || '-'], ['Effort', s.effort || '-']);
  if (tool !== 'codex') rows.push(['Mode', s.permissionMode ? (tool === 'antigravity' ? AGY_MODE[s.permissionMode] : MODE[s.permissionMode]) || s.permissionMode : '-']);
  rows.push(['Context', contextText(s.context)], ['Account', s.profile && s.profile !== 'default' ? s.profile : 'machine login'],
    ['Activity', s.lastActivity ? relTime(s.lastActivity) : '-'], ['Role', role && s.role && role !== s.role ? `${role} (${s.role})` : role || s.role || '-']);
  if (s.orderId) rows.push(['Order', `#${s.orderId}`]);
  rows.push(['Session id', s.sessionId]);
  return rows;
}

/** The provider whose plan limits belong to this session (the panel's ProviderLimits). */
export const providerOf = (s: SessionNode) => (s.tool === 'codex' ? 'openai' : s.tool === 'antigravity' ? 'google' : 'anthropic');

/** The panel's usage tiles (SessionPanel.tsx usageTiles) as label/value pairs; null while nothing is counted. */
export function usageTiles(s: SessionNode, u: any): [string, string][] | null {
  if (!u) return null;
  const usd = (c: any) => c?.usd == null ? '-' : `${fmtUsd(c.usd)}${c.unknown || c.estimatedModel || c.cacheWriteEstimated ? '*' : ''}`;
  if (s.tool === 'codex') {
    const c = u.codex; if (!c) return null;
    const t = c.total;
    return [['Tokens total', fmtTok(tokTotal(t))], ['Output', fmtTok(t?.output)], ['Cache read', fmtTok(t?.cachedInput)], ['USD', usd(c.cost)],
      ['This session · week', c.week ? fmtTok(tokTotal(c.week.tokens)) : '-']];
  }
  if (s.tool === 'antigravity') {
    const a = u.agy; if (!a) return null;
    return [['Tokens total', fmtTok(a.tokens?.total)], ['Output', fmtTok(a.tokens?.output)], ['Cache read', fmtTok(a.tokens?.cacheRead)], ['USD', usd(a.cost)]];
  }
  const t = u.tokens; if (!t) return null;
  // 0.28.5: % of the session's own account's week (an account profile's by its own calibration), LU while it has none
  return [['Tokens total', fmtTok((t.in || 0) + (t.out || 0) + (t.cr || 0) + (t.cw5 || 0) + (t.cw1h || 0))], ['Output', fmtTok(t.out)], ['Cache read', fmtTok(t.cr)],
    ['USD', `${fmtUsd(u.usd)}${u.usdUnknown ? '*' : ''}`],
    ['This session · week', fmtWindowShare(u.week)], ['This session · 5 h', u.fiveHourPending && !u.fiveHour ? '…' : fmtWindowShare(u.fiveHour)],
    ['LU total', fmtTok(u.lu)]];
}
