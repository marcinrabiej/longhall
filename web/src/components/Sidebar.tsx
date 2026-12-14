import { backgroundCount } from '../meta';
import { useCoordinator, coordinatorView } from '../coordinator';
import { CoordinatorPicker } from './CoordinatorChoice';
import React, { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, ChevronDown, Plus, Plug, BarChart3, Settings, LogOut, Folder, FolderOpen, FolderGit2, Bell, Server, Laptop, RefreshCw, KanbanSquare, CalendarClock, Trash2, Shield, Pencil, ExternalLink, Copy, History, Eye, EyeOff, Pin, PinOff, Smartphone, KeyRound, ListChecks } from 'lucide-react';
import type { MachineNode, DirNode, SessionNode, MachineEntry } from '../types';
import { useStore, toast, getState } from '../store';
import { sameProps, stableMap, useClock } from '../memo';
import { href, Route } from '../router';
import { StateDot, SeenDot, LockIcon, ToolBadge, ProfileBadge } from './Badges';
import { ago, cls, plural, sessionTitle, STATE_LABEL } from '../util';
import { authNote } from '../overview';
import { toolSummary, mcpName } from './ToolCall';
import { api, ApiError } from '../api';
import { confirmDialog } from './Dialog';
import { AddMachineDialog } from './AddMachineDialog';
import { getTreeState, subscribeTree, isCollapsed, toggleNode } from '../treeState';
import { sessionTool, filterByTool, readToolFilter, writeToolFilter, TOOL_FILTERS, TOOL_LABEL, codexOwner, type ToolFilter } from '../codex';
import { shownName, secondaryLabel, duplicates, dirTree } from '../names';
import { canEnd, endSession, renameSession } from './NamePrompt';
import { HoverCard } from './Tip';
import { TabLimits } from './PlanLimits';
import { sessionNaming, sessionWaiting, waitingItems } from '../sessionPresentation';
import { useRoutinesAwaiting } from '../routinesAwaiting';
import { recentSessions, orderRecent, isQuiet, QUIET_HOURS, pinnedSessions } from '../recent';
import { useRecentCount } from '../display';
import { needsClick, useOpenProposals, usePendingDeploy } from './armory/Proposals';
import { usePins, setPinned } from '../pins';
import { HallMark } from './HallMark';
import { ProfileSwitch as ProfileSwitchRaw } from './ProfileSwitch';
import { getOnboarding, subscribeOnboarding } from '../onboarding';

const ProfileSwitch = memo(ProfileSwitchRaw); // 0.26.23: no props - nothing to redo on a tree event

/** Right-click menu of a session row (rename, close, open, copy id). */
interface SessMenu { x: number; y: number; m: MachineNode; s: SessionNode; name: string }
let openSessMenu: (v: SessMenu | null) => void = () => {};

function SessionMenuHost() {
  const [menu, setMenu] = useState<SessMenu | null>(null);
  useEffect(() => { openSessMenu = setMenu; return () => { openSessMenu = () => {}; }; }, []);
  const pins = usePins();
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close); window.addEventListener('blur', close); window.addEventListener('keydown', key); window.addEventListener('resize', close);
    return () => { window.removeEventListener('click', close); window.removeEventListener('blur', close); window.removeEventListener('keydown', key); window.removeEventListener('resize', close); };
  }, [menu]);
  if (!menu) return null;
  const { m, s, name } = menu;
  const online = m.status === 'online';
  const canName = sessionNaming(m, s);
  const closable = online && canEnd(s) && s.state !== 'ended';
  const x = Math.min(menu.x, window.innerWidth - 220), y = Math.min(menu.y, window.innerHeight - 170);
  const run = (f: () => unknown) => (e: React.MouseEvent) => { e.stopPropagation(); setMenu(null); void f(); };
  return createPortal(
    <div className="ctx-menu" style={{ left: x, top: y }} role="menu" data-testid="sess-menu" onClick={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()}>
      <div className="ctx-title" title={name}>{name}</div>
      <button role="menuitem" onClick={run(() => { location.hash = href.session(m.name, s.sessionId).replace(/^#/, ''); })}><ExternalLink size={14} /> Open</button>
      {(() => { const key = `${m.name}/${s.sessionId}`; const on = pins.includes(key); return <button role="menuitem" onClick={run(() => setPinned(key, !on))} data-testid="menu-pin">{on ? <PinOff size={14} /> : <Pin size={14} />} {on ? 'Unpin' : 'Pin to top'}</button>; })()}
      <button role="menuitem" disabled={!canName} onClick={run(() => renameSession(m.name, s, shownName(s).name || s.name || ''))} data-testid="menu-rename" title={canName ? '' : 'This session cannot be renamed from Longhall'}><Pencil size={14} /> Rename…</button>
      <button role="menuitem" onClick={run(() => navigator.clipboard?.writeText(s.sessionId).then(() => toast('Session id copied', 'ok', 2000)))}><Copy size={14} /> Copy session id</button>
      <div className="ctx-sep" />
      <button role="menuitem" className="danger" disabled={!closable} onClick={run(() => endSession(m.name, s))} data-testid="menu-close" title={closable ? '' : 'Only sessions started by Longhall (tmux longhall-*) can be closed here'}><Trash2 size={14} /> Close session</button>
    </div>, document.body);
}

const lsSafe = () => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };

/**
 * Tool filter above the tree (All / Claude / Codex / Antigravity), remembered in the browser (localStorage
 * longhall-tool-filter). The Antigravity tab shows when a machine has the agy CLI or there are agy sessions.
 */
const ToolFilterBar = memo(function ToolFilterBar({ value, onChange, counts, agy }: { value: ToolFilter; onChange: (v: ToolFilter) => void; counts: Record<ToolFilter, number>; agy: boolean }) {
  return (
    <div className="tool-filter" data-testid="tool-filter" role="group" aria-label="Show sessions of">
      {TOOL_FILTERS.filter(f => f !== 'antigravity' || agy || counts[f] > 0 || value === f).map(f => <HoverCard key={f} content={() => <TabLimits tab={f} />} testId={`tab-limits-card-${f}`}><button type="button" className={cls('tf-btn', value === f && 'cur')} aria-pressed={value === f} data-tool-filter={f} onClick={() => onChange(f)} aria-label={f === 'all' ? 'All sessions' : `${TOOL_LABEL[f]} sessions only`}>{f === 'all' ? 'All' : TOOL_LABEL[f]}<span className="tf-n">{counts[f]}</span></button></HoverCard>)}
      <OldToggle />
    </div>
  );
});

/**
 * Old sessions hidden (default): no "Ended" and "Older" groups, and directories outside the configured ones that have
 * nothing fresh (test folders, ended agy runs) disappear. The eye shows everything again. Remembered like the tree.
 */
function useHideOld(): [boolean, () => void] { return useCollapsed('hide-old', true); }
function OldToggle() {
  const [hide, toggle] = useHideOld();
  return <button type="button" className={cls('tf-btn tf-old', !hide && 'cur')} aria-pressed={!hide} onClick={toggle} data-testid="toggle-old" title={hide ? 'Show ended sessions, idle sessions older than a day and folders without active sessions' : 'Hide ended and old idle sessions and folders without active sessions'}>{hide ? <EyeOff size={13} /> : <Eye size={13} />}</button>;
}

/** Tree node collapse state remembered in the browser (treeState: one localStorage key shared by the whole panel). */
function useCollapsed(key: string, def = false): [boolean, () => void] {
  const st = useSyncExternalStore(subscribeTree, getTreeState);
  return [isCollapsed(st, key, def), () => toggleNode(key, def)];
}

// where the folder name starts (DIR_PAD + 14 icon + 7 gap), so every level sits one step right of its parent.
const DIR_PAD = 38, TREE_STEP = 21, SESS_PAD = 38;
const FINE = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: fine)').matches;
type SessTipState = { name: string; x: number; y: number; h: number };
let sessTipTimer: ReturnType<typeof setTimeout> | null = null;
const sessTipSubs = new Set<(t: SessTipState | null) => void>();
const setSessTip = (t: SessTipState | null) => sessTipSubs.forEach(f => f(t));
/** How long the mouse rests on a row before the name unfolds (0.18.4: 600 ms - 150 ms fired on every pass over the tree). */
const SESS_TIP_DELAY = 600;

/**
 * 0.18.3 / 0.18.4: the session's full name on hover (17.11). The tree cuts long names with an ellipsis; with a
 * mouse resting on such a row for a moment the name unfolds in place: a tip laid over the row from where the name
 * starts, running to the right past the sidebar edge, with the full name and nothing else. A row whose name fits
 * shows no tip (the state is already on the row). Without a fine pointer the native title (name and state) stays.
 */
function rowTip(name: string, detail: string, cut: boolean) {
  const text = `${name} - ${detail}`;
  if (!FINE) return { title: text };
  return {
    'aria-label': text,
    'data-tip-cut': cut ? '1' : undefined,
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      const el = e.currentTarget;
      if (sessTipTimer) clearTimeout(sessTipTimer);
      sessTipTimer = setTimeout(() => {
        sessTipTimer = null;
        const nm = el.querySelector<HTMLElement>('.name');
        // only a name cut on screen (ellipsis) or shortened by shownName has anything to unfold
        if (!nm || !(cut || nm.scrollWidth > nm.clientWidth + 1)) return;
        const r = el.getBoundingClientRect(), n = nm.getBoundingClientRect();
        setSessTip({ name, x: n.left, y: r.top, h: r.height });
      }, SESS_TIP_DELAY);
    },
    onMouseLeave: () => { if (sessTipTimer) clearTimeout(sessTipTimer); sessTipTimer = null; setSessTip(null); },
  };
}

/** One tip for the whole tree (mounted once by the Sidebar), fed by rowTip. */
export function SessTip() {
  const [t, set] = useState<SessTipState | null>(null);
  useEffect(() => { sessTipSubs.add(set); return () => { sessTipSubs.delete(set); }; }, []);
  useEffect(() => { if (!t) return; const off = () => set(null); window.addEventListener('scroll', off, true); return () => window.removeEventListener('scroll', off, true); }, [t]);
  if (!t) return null;
  // laid over the row: the text starts exactly where the cut name starts (the padding is taken off the left), so the
  // name reads as unfolded rather than as a bubble; it may run to the window's right edge, never past it
  return createPortal(<div className="hover-tip sess-tip" role="tooltip" data-testid="sess-tip" style={{ left: t.x - 8, top: t.y, height: t.h, lineHeight: `${t.h - 2}px`, maxWidth: `calc(100vw - ${Math.max(0, t.x - 8)}px - 12px)` }}>{t.name}</div>, document.body);
}

/** 0.26.23: the relative time of a row, refreshed by the shared clock (the row itself re-renders only with its session). */
function Ago({ iso }: { iso: string | null | undefined }) { useClock(); return <>{ago(iso)}</>; }

/** The machine node as it is now (the context menu reads it when it opens; rows get only the machine's name and state). */
const machineNow = (name: string) => getState().tree.find(x => x.name === name);

/**
 * 0.26.23: memoized on the session object (shareEqual keeps an unchanged session identical across hub snapshots) and
 * the machine's name and state - a machine event re-renders the rows of the sessions it changed, not all of them.
 */
const SessionRow = memo(function SessionRow({ mName, mStatus, mStale, s, active, dup, aliases, indent = 0, context, quiet }: { mName: string; mStatus: MachineNode['status']; mStale: boolean; s: SessionNode; active: boolean; dup?: number; aliases?: string[]; indent?: number; context?: string; quiet?: boolean }) {
  const state = mStatus !== 'online' ? 'unknown' : s.state;
  const tool = sessionTool(s);
  const requestCount = mStatus === 'online' && !mStale ? sessionWaiting(s).count : 0;
  const depth = s.depth || 0;
  const foreign = tool === 'codex' && !s.managed;
  const unmanagedNote = s.managed ? '' : foreign ? ` (read-only Codex thread, owner: ${codexOwner(s)})` : ' (unmanaged)';
  // 0.14.0: the directory (or an alias such as "EA") is not repeated at the start of the name; nothing left = untitled
  const shown = shownName(s, aliases);
  // Recent rows: "directory · machine" instead of the secondary label
  const sub = context ?? secondaryLabel(s);
  const tipName = shown.untitled ? `untitled session ${shown.shortId}${s.name ? ` ("${s.name}")` : ''} - name it in the session view` : shown.full;
  const tipDetail = `${s.relCwd ? `in ${s.relCwd} - ` : ''}${STATE_LABEL[state]}${s.dialog ? ', TUI dialog open' : ''}${unmanagedNote}${depth > 0 && s.codex?.agentPath ? `, subagent ${s.codex.agentPath}` : ''}`;
  // the title always wins the row: the secondary label shrinks first, the lock is a quiet glyph, the tool badge is a
  // fixed-width tag in the last column (0.15.2: claude / codex / gemini), after the right-aligned age - both line up
  return (
    <a className={cls('sess', active && 'active', s.state === 'ended' && 'ended', depth > 0 && 'sub-thread', quiet && 'quiet')} href={href.session(mName, s.sessionId)} onContextMenu={e => { e.preventDefault(); const m = machineNow(mName); if (m) openSessMenu({ x: e.clientX, y: e.clientY, m, s, name: shown.full || shown.text }); }} {...rowTip(tipName, tipDetail, shown.text !== shown.full)} data-session={s.sessionId} data-state={state} data-tool={tool} data-depth={depth || undefined} data-untitled={shown.untitled ? '1' : undefined} style={depth > 0 || indent ? { paddingLeft: SESS_PAD + indent + 14 * depth } : undefined}>
      <SeenDot state={state} bg={!!s.background?.length} unseen={s.unseen && !(active && document.hasFocus())} />
      <span className={cls('sess-label', !s.managed && 'has-lock')}>
        <span className={cls('name', shown.untitled && 'untitled')} data-testid="sess-name">{shown.text}</span>
        {dup ? <span className="dup-n" data-testid="sess-dup">({dup})</span> : null}
        {!s.managed && <LockIcon size={11} title={foreign ? `Codex thread owned by ${codexOwner(s)} - read-only in Longhall` : undefined} />}
        {sub && <span className="sub2" data-testid="sess-sub">{sub}</span>}
      </span>
      <span className="sess-end">
        {/* 0.16.18: waiting for you (a permission or question card, or a dialog open in the terminal) - a small amber
            "!" where the working spinner goes; it counted only hook requests before, so a terminal dialog showed nothing */}
        {state !== 'ended' && (requestCount > 0) && <span className="wait-mark" data-testid="sess-waiting" title={requestCount > 1 ? `${requestCount} requests waiting for you` : 'waiting for you'}>!</span>}
        {/* 0.18.34: stopped on a plan limit or credits */}
        {state !== 'ended' && !!s.limitStop && !(requestCount > 0) && <span className="wait-mark limit-mark" data-testid="sess-limit" title={`${s.limitStop.kind === 'credits' ? 'Out of credits' : 'Usage limit reached'}: ${s.limitStop.message}`}>!</span>}
        {/* 0.15.4: the same spinning mark while the session itself works; 0.15.3: background agents still running after the main turn ended */}
        {state === 'working' ? <span className="bg-mark" data-testid="sess-working" title={s.background?.length ? `working · background: ${backgroundCount(s.background)}` : 'working'} />
          : !!s.background?.length && state !== 'ended' && <span className="bg-mark" data-testid="sess-bg" title={`in the background: ${backgroundCount(s.background)}`} />}
        <span className="time">{state === 'restarting' ? STATE_LABEL[state] : <Ago iso={s.lastActivity} />}</span>
        <ProfileBadge machine={mName} profile={s.profile} />
        <ToolBadge tool={tool} />
      </span>
    </a>
  );
}, sameProps);

/**
 * 0.15.8: the open session stays in the tree after it ends only when it was opened already ended (from the Ended group,
 * a link). One that ends while it is open - closed from the panel or with /exit in the terminal - leaves the tree at
 * once like any other ended session; the view itself stays on it. Tracked per open session (machine/sessionId).
 */
let openTrack: { key: string | null; wasLive: boolean } = { key: null, wasLive: false };
function keepEndedOpen(machine: string, activeSid: string | null, s: SessionNode): boolean {
  if (!activeSid || activeSid !== s.sessionId) return false;
  const key = `${machine}/${activeSid}`;
  if (openTrack.key !== key) openTrack = { key, wasLive: false };
  if (s.state !== 'ended') openTrack.wasLive = true;
  return !openTrack.wasLive;
}

/** 0.26.23: memoized; gets the machine's name and state instead of the machine node (a new object on every event). */
type DirProps = { mName: string; mStatus: MachineNode['status']; mStale: boolean; d: DirNode; activeSid: string | null; onNew: (machine?: string, dir?: string) => void; dups: Map<string, number>; filter: ToolFilter; children?: DirNode[]; nested?: boolean; now: number };
const DirView = memo(function DirView({ mName, mStatus, mStale, d, activeSid, onNew, dups, filter, children = [], nested = false, now }: DirProps) {
  const m = { name: mName, status: mStatus };
  const [collapsed, toggle] = useCollapsed(`${m.name}:${d.path}`, d.sessions.length === 0 && !children.some(c => c.sessions.length));
  const [endedCollapsed, toggleEnded] = useCollapsed(`${m.name}:${d.path}:ended`, true);
  // "show all" is remembered too (node <machine>:<dir>:all, collapsed by default = 8 sessions)
  const [fewOnly, toggleAll] = useCollapsed(`${m.name}:${d.path}:all`, true);
  const all = !fewOnly;
  const sessions = filterByTool(d.sessions, filter);
  const [olderCollapsed, toggleOlder] = useCollapsed(`${m.name}:${d.path}:older`, true);
  const [hideOld] = useHideOld();
  const allLive = sessions.filter(s => s.state !== 'ended');
  // quiet sessions (idle, no activity for a day) fold under "Older"; the active one stays visible
  const older = allLive.filter(s => isQuiet(s, now));
  const live = allLive.filter(s => !isQuiet(s, now));
  const ended = sessions.filter(s => s.state === 'ended');
  const shown = all ? live : live.slice(0, 8);
  // the open session seen live is remembered before it ends (keepEndedOpen)
  for (const s of allLive) keepEndedOpen(m.name, activeSid, s);
  const kidSessions = children.flatMap(c => filterByTool(c.sessions, filter));
  // filtered to one tool: directories with sessions of the other tool only are hidden
  if (filter !== 'all' && (d.sessions.length > 0 || children.some(c => c.sessions.length)) && !sessions.length && !kidSessions.length) return null;
  const liveCount = live.length + kidSessions.filter(s => s.state !== 'ended' && !isQuiet(s, now)).length;
  // hidden old: any folder with no fresh session (and not holding the open session) goes away, configured ones too -
  // a new session in it starts from the machine's "+"
  const holdsActive = !!activeSid && [...d.sessions, ...children.flatMap(c => c.sessions)].some(s => s.sessionId === activeSid && (s.state !== 'ended' || keepEndedOpen(m.name, activeSid, s)));
  if (hideOld && liveCount === 0 && !holdsActive) return null;
  // sessions start under the folder name; a sub-project is one more step in (its icon under the parent's name)
  const indent = (nested ? 2 : 1) * TREE_STEP;
  return (
    <div className={cls('dir', nested && 'subdir')} data-dir={d.path} data-subproject={nested ? '1' : undefined}>
      <div className="dir-row" onClick={toggle} title={nested ? `${d.path} - sub-project (${(d.markers || []).join(', ') || 'own project files'})` : d.path} data-collapsed={collapsed ? '1' : '0'}>
        {nested ? <FolderGit2 size={14} /> : collapsed ? <Folder size={14} /> : <FolderOpen size={14} />}
        <span className="dname">{d.name}</span>
        {collapsed && liveCount > 0 && <span className="dcount">{liveCount}</span>}
        <span className="actions" onClick={e => e.stopPropagation()}>
          {d.configured && m.status === 'online' && <a className="btn ghost icon sm" href={href.mcp(m.name, d.path)} title="MCP servers"><Plug size={13} /></a>}
          {m.status === 'online' && <button className="btn ghost icon sm" title={`New session in ${d.name}`} onClick={() => onNew(mName, d.path)} data-testid="new-session-dir"><Plus size={14} /></button>}
        </span>
      </div>
      {!collapsed && <>
        {/* sub-projects (own CLAUDE.md / .claude / .mcp.json) nested under their directory, before its sessions */}
        {children.map(c => <DirView key={c.path} mName={mName} mStatus={mStatus} mStale={mStale} d={c} activeSid={activeSid} onNew={onNew} dups={dups} filter={filter} nested now={now} />)}
        {shown.map(s => <SessionRow key={s.sessionId} mName={mName} mStatus={mStatus} mStale={mStale} s={s} active={activeSid === s.sessionId} dup={dups.get(`${m.name}/${s.sessionId}`)} aliases={d.aliases} indent={indent} />)}
        {live.length > shown.length && <button className="more-link" onClick={toggleAll}>show all ({live.length})</button>}
        {all && live.length > 8 && <button className="more-link" onClick={toggleAll}>show less</button>}
        {/* 0.16.11: the groups of a directory come after its sub-projects and live sessions - Ended, then Older - and are
            indented like the directory's sessions (a sub-project's groups looked like its parent's) */}
        {/* ended sessions (24 h; Antigravity index conversations 7 days) collapsed under "Ended"; the active ended one stays visible */}
        {ended.length > 0 && !hideOld && <button className="ended-group" style={{ paddingLeft: indent + 1 }} onClick={toggleEnded} data-testid="ended-group" data-collapsed={endedCollapsed ? '1' : '0'} title="Claude Code and Longhall sessions ended in the last 24 h, Antigravity conversations of the last 7 days">{endedCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />} Ended ({ended.length})</button>}
        {ended.filter(s => (!endedCollapsed && !hideOld) || keepEndedOpen(m.name, activeSid, s)).map(s => <SessionRow key={s.sessionId} mName={mName} mStatus={mStatus} mStale={mStale} s={s} active={activeSid === s.sessionId} dup={dups.get(`${m.name}/${s.sessionId}`)} aliases={d.aliases} indent={indent} />)}
        {older.length > 0 && !hideOld && <button className="ended-group older-group" style={{ paddingLeft: indent + 1 }} onClick={toggleOlder} data-testid="older-group" data-collapsed={olderCollapsed ? '1' : '0'} title={`Idle sessions without activity for more than ${QUIET_HOURS} h`}>{olderCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />} Older ({older.length}, idle &gt; {QUIET_HOURS} h)</button>}
        {older.filter(s => (!olderCollapsed && !hideOld) || activeSid === s.sessionId).map(s => <SessionRow key={s.sessionId} mName={mName} mStatus={mStatus} mStale={mStale} s={s} active={activeSid === s.sessionId} dup={dups.get(`${m.name}/${s.sessionId}`)} aliases={d.aliases} indent={indent} quiet />)}
      </>}
    </div>
  );
}, sameProps);

/** Removing a machine added in the panel: confirmation (optional uninstall), second confirmation for the default install. */
async function removeMachine(name: string, entry: MachineEntry | undefined) {
  const prefix = entry?.bootstrap?.prefix;
  const c = await confirmDialog({
    title: `Remove machine ${name}?`, danger: true, confirmLabel: 'Remove machine',
    body: <>The machine disappears from the tree and the server closes the ssh link. Sessions on the machine keep running. {prefix ? <>The agent is installed in prefix <code>{prefix}</code>.</> : 'The agent uses the default install (~/.local/share/longhall).'}</>,
    optionCheck: 'Uninstall the agent on the machine',
  });
  if (!c.ok) return;
  const url = `/api/machines/${encodeURIComponent(name)}/remove`;
  let r: any;
  try {
    r = await api(url, { body: { uninstall: c.option } });
  } catch (e: any) {
    if (!(e instanceof ApiError && e.status === 409 && e.code === 'NEEDS_CONFIRM')) { toast(e.message, 'error', 9000); return; }
    const c2 = await confirmDialog({ title: 'Uninstall the default agent install?', body: e.message, danger: true, warn: true, confirmLabel: 'Uninstall', cancelLabel: 'Back' });
    if (!c2.ok) return;
    try { r = await api(url, { body: { uninstall: true, confirm: true } }); } catch (e2: any) { toast(e2.message, 'error', 9000); return; }
  }
  if (!r?.uninstall) toast(`Machine ${name} removed from the panel`, 'ok');
  else if (r.uninstall.ok) toast(`Machine ${name} removed, agent uninstalled`, 'ok');
  else toast(`Machine ${name} removed, but uninstall failed: ${r.uninstall.output || 'no details'}`, 'error', 12000);
}

const SIDE_W_KEY = 'longhall-side-w', SIDE_W_DEF = 296, SIDE_W_MIN = 220, SIDE_W_MAX = 560;
const clampW = (w: number) => Math.round(Math.min(SIDE_W_MAX, Math.max(SIDE_W_MIN, w)));
const applyW = (w: number) => document.documentElement.style.setProperty('--side-w', `${w}px`);

/** Drag handle on the sidebar's right edge: width between 220 and 560 px, double-click = default, remembered. */
function SideResize() {
  const [drag, setDrag] = useState(false);
  useEffect(() => {
    let w = SIDE_W_DEF;
    try { const v = Number(localStorage.getItem(SIDE_W_KEY)); if (v) w = clampW(v); } catch {}
    applyW(w);
  }, []);
  const save = (w: number) => { try { if (w === SIDE_W_DEF) localStorage.removeItem(SIDE_W_KEY); else localStorage.setItem(SIDE_W_KEY, String(w)); } catch {} };
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const left = (el.parentElement as HTMLElement).getBoundingClientRect().left;
    let w = clampW(e.clientX - left);
    setDrag(true); document.body.classList.add('side-resizing');
    const move = (ev: PointerEvent) => { w = clampW(ev.clientX - left); applyW(w); };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); setDrag(false); document.body.classList.remove('side-resizing'); save(w); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  return <div className={cls('side-resize', drag && 'dragging')} onPointerDown={down} onDoubleClick={() => { applyW(SIDE_W_DEF); save(SIDE_W_DEF); }} onClick={e => e.stopPropagation()} role="separator" aria-orientation="vertical" aria-label="Sidebar width" title="Drag to change the width · double-click: default" data-testid="side-resize" />;
}

/** Recent: the sessions being worked on lately, across machines, above the tree. */
function CoordinatorSection({ tree, route, dups }: { tree: MachineNode[]; route: Route; dups: Map<string, number> }) {
  const c = useCoordinator();
  const { active, candidates, unavailable, followed } = coordinatorView(tree, c.selection);
  return <section className="recent active-coordinator" data-testid="active-coordinator" aria-label="Active Jarl">
    <div className="coordinator-heading"><strong>Active Jarl</strong><CoordinatorPicker /></div>
    {!c.loaded || c.error ? <p className="hint">{c.error ? 'The active Jarl could not be checked. Reconnect before changing the coordinator.' : 'Loading coordinator…'}</p> : active ? <SessionRow mName={active.m.name} mStatus={active.m.status} mStale={active.m.stale} s={active.s} active={route.name === 'session' && route.machine === active.m.name && route.sessionId === active.s.sessionId} dup={dups.get(`${active.m.name}/${active.s.sessionId}`)} aliases={active.dir.aliases} context={active.m.name} /> :
      <p className="hint">{!c.loaded ? 'Loading coordinator…' : unavailable ? `${c.selection!.name} is unavailable. Choose another Jarl; collected reports wait for it.` : candidates.length > 1 ? 'Several sessions have the Jarl role. Choose the main coordinator.' : 'No active Jarl. Assign the role in session settings, then choose it here.'}</p>}
    {c.loaded && !c.error && active && followed && <p className="hint" data-testid="coordinator-followed">Followed the restarted session.</p>}
  </section>;
}

/** 0.16.1: sessions pinned from the context menu ("Pin to top"), above Recent, in pin order; the same list on every device. */
function PinnedSection({ tree, route, dups }: { tree: MachineNode[]; route: Route; dups: Map<string, number> }) {
  const pins = usePins();
  const coordinator = useCoordinator();
  const selected = coordinator.selection;
  const [collapsed, toggle] = useCollapsed('pinned', false);
  // 0.18.12: closed sessions are left out (the pin stays; a reopened session shows again)
  const items = pinnedSessions(tree, pins, selected ? `${selected.machine}/${selected.sessionId}` : null);
  if (!items.length) return null;
  const activeKey = route.name === 'session' ? `${route.machine}/${route.sessionId}` : null;
  return (
    <div className="recent pinned" data-testid="pinned">
      <div className="machine-row recent-row" onClick={toggle} data-collapsed={collapsed ? '1' : '0'} title="Sessions you pinned (right-click a session > Pin to top / Unpin)">
        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        <Pin size={15} />
        <span>Pinned</span>
        <span className="meta">{items.length}</span>
      </div>
      {!collapsed && items.map(({ m, s, dir }) => <SessionRow key={`${m.name}/${s.sessionId}`} mName={m.name} mStatus={m.status} mStale={m.stale} s={s} active={activeKey === `${m.name}/${s.sessionId}`} dup={dups.get(`${m.name}/${s.sessionId}`)} aliases={dir.aliases} context={`${dir.name} · ${m.name}`} />)}
    </div>
  );
}

function RecentSection({ tree, route, dups, filter }: { tree: MachineNode[]; route: Route; dups: Map<string, number>; filter: ToolFilter }) {
  const [collapsed, toggle] = useCollapsed('recent', false);
  // pinned sessions have their own section above (0.16.1)
  const pins = usePins();
  // 0.18.5: how many rows - the user's setting (Settings > Display)
  const max = useRecentCount();
  const { selection } = useCoordinator();
  // 0.16.27: pins are left out before the limit - after it they took Recent's places (10 → 5 rows with 5 pins)
  const fresh = recentSessions(tree, (s, m) => filterByTool([s], filter).length > 0 && !pins.includes(`${m.name}/${s.sessionId}`) && !(selection?.machine === m.name && selection.sessionId === s.sessionId), Date.now(), max);
  // sessions active right now on top in a sticky order, the rest by the last activity (orderRecent)
  const order = useRef<string[]>([]);
  const k = (x: { m: MachineNode; s: SessionNode }) => `${x.m.name}/${x.s.sessionId}`;
  const { items, hot } = orderRecent(fresh, k, order.current);
  order.current = hot;
  if (!items.length) return null;
  const activeKey = route.name === 'session' ? `${route.machine}/${route.sessionId}` : null;
  return (
    <div className="recent" data-testid="recent">
      <div className="machine-row recent-row" onClick={toggle} data-collapsed={collapsed ? '1' : '0'} title={`The ${max} sessions active most recently (and every one needing you), newest first`}>
        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        <History size={15} />
        <span>Recent</span>
        <span className="meta">{items.length}</span>
      </div>
      {!collapsed && items.map(({ m, s, dir }) => <SessionRow key={`${m.name}/${s.sessionId}`} mName={m.name} mStatus={m.status} mStale={m.stale} s={s} active={activeKey === `${m.name}/${s.sessionId}`} dup={dups.get(`${m.name}/${s.sessionId}`)} aliases={dir.aliases} context={`${dir.name} · ${m.name}`} />)}
    </div>
  );
}

const MachineView = memo(function MachineView({ m, activeSid, onNew, entry, dups, filter, now }: { m: MachineNode; activeSid: string | null; onNew: (machine?: string, dir?: string) => void; entry?: MachineEntry; dups: Map<string, number>; filter: ToolFilter; now: number }) {
  const [collapsed, toggle] = useCollapsed(`m:${m.name}`);
  const Icon = m.info?.platform === 'darwin' ? Laptop : Server;
  const n = useMemo(() => m.dirs.reduce((a, d) => a + filterByTool(d.sessions, filter).filter(s => s.state !== 'ended').length, 0), [m.dirs, filter]);
  const dirs = useMemo(() => dirTree(m.dirs), [m.dirs]);
  const auth = authNote(m.claudeAuth);
  return (
    <div className="machine" data-machine={m.name} data-status={m.status}>
      <div className={cls('machine-row', m.status !== 'online' && 'machine-off')} onClick={toggle} title={m.lastError || m.info?.host || ''} data-collapsed={collapsed ? '1' : '0'}>
        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        <Icon size={15} />
        <span>{m.name}</span>
        <span className={`conn-dot ${m.status}`} title={m.status === 'online' ? 'online' : m.status === 'connecting' ? 'connecting…' : `offline${m.lastError ? ': ' + m.lastError : ''}`} />
        <span className="meta">{m.status === 'online' ? plural(n, 'session') : m.status === 'connecting' ? 'connecting…' : 'offline'}</span>
        {auth && <span className={`auth-pip is-${auth.tone}`} title={`${auth.short}. ${auth.long}`} data-testid="machine-auth-pip" data-machine={m.name}><KeyRound size={12} /></span>}
        {m.status === 'online' && <button className="btn ghost icon sm" title="New session" onClick={e => { e.stopPropagation(); onNew(m.name); }}><Plus size={14} /></button>}
        {m.status === 'offline' && <button className="btn ghost icon sm" title="Reconnect" onClick={e => { e.stopPropagation(); api(`/api/machines/${encodeURIComponent(m.name)}/reconnect`, { body: {} }).catch(() => {}); }}><RefreshCw size={13} /></button>}
        {entry?.removable && <button className="btn ghost icon sm machine-remove" title="Remove machine (added in the panel)" data-testid="machine-remove" data-machine={m.name} onClick={e => { e.stopPropagation(); removeMachine(m.name, entry); }}><Trash2 size={13} /></button>}
      </div>
      {m.status !== 'online' && !collapsed && <div className="faint" style={{ fontSize: 11.5, padding: `0 8px 4px ${DIR_PAD}px` }}>{m.lastError ? `${m.lastError}. ` : ''}{m.stale && m.dirs.some(d => d.sessions.length) ? 'Last seen sessions:' : ''}</div>}
      {!collapsed && dirs.map(({ dir, children }) => <DirView key={dir.path} mName={m.name} mStatus={m.status} mStale={m.stale} d={dir} children={children} activeSid={activeSid} onNew={onNew} dups={dups} filter={filter} now={now} />)}
    </div>
  );
});

/**
 * 0.26.23: memoized (App passes stable callbacks); the lists derived from the tree are computed once per tree, the
 * machine views, folders and rows are memoized below - a machine event re-renders the rows of the sessions it changed.
 */
export const Sidebar = memo(function Sidebar({ route, onNew, onNavigate }: { route: Route; onNew: (machine?: string, dir?: string) => void; onNavigate: () => void }) {
  const tree = useStore(s => s.tree);
  const ws = useStore(s => s.ws);
  const orders = useStore(s => s.orders);
  // relative times and the "Older" folding follow the clock even when no event comes
  const now = useClock();
  const waiting = useMemo(() => waitingItems(tree), [tree]);
  const lastDups = useRef<Map<string, number> | null>(null);
  const dups = useMemo(() => (lastDups.current = stableMap(lastDups.current, duplicates(tree))), [tree]);
  const setupPending = !!useSyncExternalStore(subscribeOnboarding, getOnboarding)?.pending;
  const { ordersAttention, ordersActive } = useMemo(() => ({
    ordersAttention: orders.filter(o => o.status === 'waiting' || o.status === 'review').length,
    ordersActive: orders.filter(o => o.status === 'in_progress' || o.status === 'waiting' || o.status === 'review' || o.status === 'new').length,
  }), [orders]);
  const [addDlg, setAddDlg] = useState(false);
  const [filter, setFilterState] = useState<ToolFilter>(() => readToolFilter(lsSafe()));
  const setFilter = useCallback((v: ToolFilter) => { setFilterState(v); writeToolFilter(lsSafe(), v); }, []);
  const openProposals = useOpenProposals();
  // 0.16.27: routines with the dispatcher's changes awaiting your approval
  const routinesAwaiting = useRoutinesAwaiting();
  const [pendingDeploy] = usePendingDeploy();
  const undeployed = needsClick(pendingDeploy); // 0.23.13: without the changes the automatic deploy takes
  const armoryNotes = [openProposals ? `${openProposals} proposal${openProposals === 1 ? '' : 's'} waiting for your decision` : '', undeployed ? `${undeployed} change${undeployed === 1 ? '' : 's'} not deployed` : ''].filter(Boolean);
  const armoryTip = armoryNotes.length ? `Armory: ${armoryNotes.join(' · ')}` : 'Armory: inventory and managed setup of the nodes';
  const lastCounts = useRef<Record<ToolFilter, number> | null>(null);
  const toolCounts = useMemo(() => {
    const liveAll = tree.flatMap(m => m.dirs.flatMap(d => d.sessions)).filter(s => s.state !== 'ended');
    const c: Record<ToolFilter, number> = { all: liveAll.length, claude: liveAll.filter(s => sessionTool(s) === 'claude').length, codex: liveAll.filter(s => sessionTool(s) === 'codex').length, antigravity: liveAll.filter(s => sessionTool(s) === 'antigravity').length };
    const p = lastCounts.current;
    return (lastCounts.current = p && TOOL_FILTERS.every(f => p[f] === c[f]) ? p : c);
  }, [tree]);
  // which machines can be removed (added in the panel) - on start and whenever the machine list changes
  const [entries, setEntries] = useState<Record<string, MachineEntry>>({});
  const names = tree.map(m => m.name).sort().join('\0');
  useEffect(() => {
    if (!names) return;
    let alive = true;
    api<{ machines: MachineEntry[] }>('/api/machines').then(r => { if (alive) setEntries(Object.fromEntries(r.machines.map(x => [x.name, x]))); }, () => {});
    return () => { alive = false; };
  }, [names]);
  return (
    <nav className="sidebar" onClick={e => { if ((e.target as HTMLElement).closest('a')) onNavigate(); }}>
      <div className="side-head">
        <a className="logo" href="#/"><HallMark /> Longhall<span className="nofx-badge" title="Diagnostic mode: animations and transitions off (?nofx=0 turns it off)" data-testid="nofx-badge">nofx</span></a>
        <span className={`conn-dot ${ws === 'open' ? 'online' : ws === 'connecting' ? 'connecting' : 'offline'}`} title={`live connection: ${ws}`} />
        <span className="side-head-actions">
          <a className={cls('btn ghost icon sm head-icon', route.name === 'notifications' && 'active')} href="#/notifications" title="Notifications" aria-label="Notifications" data-testid="nav-notices"><Bell size={15} /></a>
          <button className="btn sm new-btn" onClick={() => onNew()} data-testid="new-session"><Plus size={14} /> New session</button>
        </span>
      </div>
      <ProfileSwitch />
      <div className="side-scroll">
        <a className={cls('navlink', 'board-link', (route.name === 'board' || route.name === 'order') && 'active')} href="#/board" data-testid="nav-board">
          <KanbanSquare size={15} /> Board
          <span className="nav-meta">{ordersActive ? `${ordersActive} active` : ''}</span>
          {ordersAttention > 0 && <span className="pill-n" title="waiting for you or to review">{ordersAttention}</span>}
        </a>
        {/* 0.17.0: projects = git repositories by remote, on every machine */}
        <a className={cls('navlink', 'board-link', route.name === 'projects' && 'active')} href="#/projects" data-testid="nav-projects">
          <FolderGit2 size={15} /> Projects
        </a>
        {/* 0.20.0: first-run setup not finished yet */}
        {setupPending && <a className={cls('navlink', 'board-link', 'setup-link', route.name === 'welcome' && 'active')} href="#/welcome" data-testid="nav-setup">
          <ListChecks size={15} /> Finish setup
        </a>}
        <div className="side-section" data-testid="waiting">
          {/* 0.15.6: the items open in a card over the tree (hover / focus) instead of pushing the whole sidebar down */}
          <HoverCard testId="waiting-card" interactive block width={380} delay={150} content={() => waiting.length ? <div className="wait-pop">{waiting.slice(0, 8).map((w, i) => (
            <a key={i} className="wait-item" href={href.session(w.machine, w.sessionId)} data-perm={w.perm?.id} data-wait={w.perm ? 'perm' : w.asyncForm ? 'form' : 'dialog'}>
              <div className="t"><StateDot state="permission" /><span>{w.session ? sessionTitle(w.session) : w.sessionId.slice(0, 8)}</span><span className="faint" style={{ fontWeight: 400, marginLeft: 'auto' }}>{w.machine}</span></div>
              <div className="d">{w.perm ? `${mcpName(w.perm.toolName || '') || w.perm.toolName}: ${toolSummary(w.perm.toolName || '', w.perm.toolInput)}` : w.dialog ? `TUI dialog: ${w.session?.dialog?.question || 'choice'}${w.session?.expiredRequest ? ' (request expired)' : ''}` : w.asyncForm ? 'Form awaiting your answer' : 'order to review'}</div>
            </a>
          ))}{waiting.length > 8 && <a className="more-link" href="#/waiting">all ({waiting.length})</a>}</div> : <div className="faint">Nothing waiting for you.</div>}>
          <a className={cls('navlink', 'waiting-link', route.name === 'waiting' && 'active', waiting.length > 0 && 'has-items')} href="#/waiting" data-testid="nav-waiting">
            <Bell size={15} /> Waiting for you
            {waiting.length > 0 ? <span className="pill-n count">{waiting.length}</span> : <span className="nav-meta">none</span>}
          </a>
          </HoverCard>
        </div>
        {tree.length > 0 && <ToolFilterBar value={filter} onChange={setFilter} counts={toolCounts} agy={tree.some(m => m.info?.tools?.antigravity?.cli?.installed)} />}
        {tree.length > 0 && <CoordinatorSection tree={tree} route={route} dups={dups} />}
        {tree.length > 0 && <PinnedSection tree={tree} route={route} dups={dups} />}
        {tree.length > 0 && <RecentSection tree={tree} route={route} dups={dups} filter={filter} />}
        {tree.map(m => <MachineView key={m.name} m={m} activeSid={route.name === 'session' && route.machine === m.name ? route.sessionId : null} onNew={onNew} entry={entries[m.name]} dups={dups} filter={filter} now={now} />)}
        {!tree.length && <div className="row muted" style={{ padding: 12 }} data-testid="tree-connecting"><span className="wait-dot" /> connecting to the server…</div>}
        {tree.length > 0 && <button className="btn ghost sm add-machine" onClick={() => setAddDlg(true)} data-testid="add-machine"><Plus size={14} /> Add machine</button>}
      </div>
      <div className="side-foot">
        {/* 0.16.27: Settings first (bottom-left corner): the dispatcher's switches and the audit log */}
        <a className={cls('navlink', route.name === 'settings' && 'active')} href="#/settings" data-testid="nav-settings" title="Settings: dispatcher, display, audit log"><Settings size={16} /><span>Settings</span></a>
        <a className={cls('navlink', route.name === 'phone' && 'active')} href="#/phone" data-testid="nav-phone" title="Phone"><Smartphone size={16} /><span>Phone</span></a>
        <a className={cls('navlink', route.name === 'usage' && 'active')} href="#/usage" title="Usage"><BarChart3 size={16} /><span>Usage</span></a>
        <a className={cls('navlink', (route.name === 'routines' || route.name === 'routine') && 'active')} href="#/routines" data-testid="nav-routines" title={routinesAwaiting ? `Routines: ${routinesAwaiting} awaiting your approval` : 'Routines'}><CalendarClock size={16} /><span>Routines</span>{routinesAwaiting > 0 && <span className="pill-n" data-testid="nav-routines-awaiting">{routinesAwaiting}</span>}</a>
        <a className={cls('navlink', route.name === 'armory' && 'active')} href={openProposals ? '#/armory/proposals' : '#/armory'} data-testid="nav-armory" title={armoryTip}><Shield size={16} /><span>Armory</span>{openProposals > 0 ? <span className="pill-n" data-testid="nav-proposals">{openProposals}</span> : undeployed > 0 ? <span className="pill-n undeployed" data-testid="nav-undeployed">{undeployed}</span> : null}</a>
        <button className="navlink logout" title="Log out" aria-label="Log out" onClick={() => api('/api/logout', { body: {} }).finally(() => location.reload())}><LogOut size={15} /></button>
      </div>
      {addDlg && createPortal(<AddMachineDialog onClose={() => setAddDlg(false)} />, document.body)}
      <SessionMenuHost />
      <SideResize />
      <SessTip />
    </nav>
  );
});
