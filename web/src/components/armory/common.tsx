// Shared pieces of the armory views: data loading hook, node picker, small badges, error box.
import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import { cls } from '../../util';

export interface Loaded<T> { data: T | null; err: string | null; loading: boolean; reload: (refresh?: boolean) => void; /** replace the data (a write that answers with the new state) */ set?: (d: T) => void }

/** GET with loading / error state; `reload(true)` adds `refreshQuery` (default refresh=1: re-read the nodes). */
export function useApi<T = any>(path: string | null, deps: any[] = [], refreshQuery = 'refresh=1'): Loaded<T> {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // true from the first render when there is something to load: a page never shows "0" or an empty table before its data
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);
  const load = useCallback((refresh = false) => {
    if (!path) return;
    const n = ++seq.current;
    setLoading(true);
    const url = refresh ? `${path}${path.includes('?') ? '&' : '?'}${refreshQuery}` : path;
    api<T>(url).then(d => { if (n === seq.current) { setData(d); setErr(null); } }, e => { if (n === seq.current) setErr(e.message); }).finally(() => { if (n === seq.current) setLoading(false); });
  }, [path, refreshQuery]);
  useEffect(() => { load(false); }, [load, ...deps]);
  const set = useCallback((d: T) => { ++seq.current; setData(d); setErr(null); setLoading(false); }, []);
  return { data, err, loading, reload: load, set };
}

export function ErrBox({ err }: { err: string | null }) {
  if (!err) return null;
  return <div className="warn" data-testid="armory-error"><AlertTriangle size={16} /><div>{err}</div></div>;
}

export function RefreshBtn({ loading, onClick, label = 'Refresh' }: { loading: boolean; onClick: () => void; label?: string }) {
  return <button className="btn sm" onClick={onClick} disabled={loading} data-testid="armory-refresh">{loading ? <span className="spinner" /> : <RefreshCw size={13} />} {label}</button>;
}

export function Seg<T extends string>({ value, options, onChange, testid }: { value: T; options: { v: T; label: ReactNode; title?: string; disabled?: boolean }[]; onChange: (v: T) => void; testid?: string }) {
  return (
    <div className="seg" data-testid={testid} style={{ display: 'inline-flex' }}>
      {options.map(o => <button key={o.v} className={cls('segbtn', o.v === value && 'cur')} title={o.title} disabled={o.disabled} onClick={() => onChange(o.v)} data-v={o.v}>{o.label}</button>)}
    </div>
  );
}

export interface ToolEnrollment { enrolled: boolean; enrolledAt: string | null; enrolledBy: string | null; available: boolean; reason: string | null; installed?: boolean | null; version?: string | null; detail?: string | null }
export interface ArmoryNode {
  name: string; status: string; agentVersion: string | null; protocol: number; platform: string | null; available: boolean; reason: string | null; enrolled: boolean; enrolledAt: string | null; enrolledBy: string | null;
  /** agent 0.12.0+: Antigravity target and MCP servers from the canon */
  canon?: boolean;
  /** per tool (0.11.0 claude / codex, 0.12.0 every tool); `enrolled` above = Claude Code */
  tools?: Record<string, ToolEnrollment>;
}
/** A tool target (0.12.0, from the server's TOOL_META). */
export interface ToolInfo { id: string; label: string; rulesFile: string; rulesItem: string; skillsDir: string; skillPrefix: string; mcpConfig: string; protocol: number; enrollNote: string }
export const DEFAULT_TOOLS: ToolInfo[] = [
  { id: 'claude', label: 'Claude Code', rulesFile: '~/.claude/CLAUDE.md', rulesItem: 'claudeMd', skillsDir: '~/.claude/skills', skillPrefix: 'skill:', mcpConfig: '~/.claude.json', protocol: 2, enrollNote: '~/.claude/CLAUDE.md, skills and settings' },
  { id: 'codex', label: 'Codex', rulesFile: '~/.codex/AGENTS.md', rulesItem: 'codexMd', skillsDir: '~/.codex/skills', skillPrefix: 'codex-skill:', mcpConfig: '~/.codex/config.toml', protocol: 3, enrollNote: '~/.codex/AGENTS.md and skills' },
];
export const toolsOf = (ov: Overview | null): ToolInfo[] => (ov?.tools?.length ? ov.tools : DEFAULT_TOOLS);
export interface ArmorySummary { name: string; node: string | null; path: string; autoCommit: boolean; source: 'config' | 'panel'; kind: 'personal' | 'team' | null; title: string | null; error: string | null; counts: any; errors: string[] }
export interface Overview { armories: ArmorySummary[]; nodes: ArmoryNode[]; tools?: ToolInfo[] }

export function NodeState({ n }: { n: ArmoryNode }) {
  if (!n.available) return <span className="badge unknown" title={n.reason || ''}>unavailable</span>;
  return n.enrolled ? <span className="badge idle" title={`enrolled ${n.enrolledAt || ''} by ${n.enrolledBy || ''}`}>enrolled</span> : <span className="badge" title="inventory only - nothing is written until the node is enrolled">not enrolled</span>;
}

export const ACTION_CLS: Record<string, string> = { create: 'idle', update: 'working', delete: 'permission', skip: 'permission', unmanage: 'unknown', none: 'unknown' };
export function ActionBadge({ a }: { a: string }) { return <span className={cls('badge', ACTION_CLS[a] || '')} data-action={a}>{a === 'none' ? 'no change' : a}</span>; }

export const where = (a: { node: string | null; path: string }) => `${a.node || 'server'}:${a.path}`;

/** 0.16.32: one loading row for every armory screen (a spinner and what is being read), never an empty table. */
export function Loading({ text = 'Loading…' }: { text?: string }) {
  return <div className="arm-loading" data-testid="armory-loading" role="status"><span className="spinner" /> {text}</div>;
}
