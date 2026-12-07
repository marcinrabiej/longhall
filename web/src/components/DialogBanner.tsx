import { SessionForm, FormHeading, FormBody, FormActions, FormDecision } from './SessionForm';
// TUI dialog open in a session's terminal without a live Longhall card (request expired, session without Longhall
// hooks, plan, question, menu). The panel shows the text and options read from the screen; choosing sends the option
// key right away (unmanaged sessions get the usual one-time confirmation). The composer is locked meanwhile.
// 0.16.10: when the dialog is a question or a plan whose Longhall request expired, the full form from the request
// (questions, option descriptions, previews, the whole plan) stands above the screen's options - see ExpiredForm.
// 0.16.23: a settings screen (kind "settings", Claude Code's /permissions) is not a decision: its tabs switch with ←/→,
// its rows are moved to with ↑/↓ and picked with Enter (never with a digit), and a text field (a new rule, a directory,
// the search box) gets text typed from the panel. On "Recently blocked" Enter marks a blocked command as approved and
// Esc then approves the marked ones: both are confirmed first, and that tab takes no typed text (r = retry).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Clock3, ChevronLeft, ChevronRight, ChevronUp, ChevronDown, CornerDownLeft } from 'lucide-react';
import type { SessionNode, TuiDialog, TuiNavKey } from '../types';
import { api, ApiError, sessPath } from '../api';
import { toast } from '../store';
import { confirmUnmanaged } from './Composer';
import { toolSummary, mcpName, Collapsible } from './ToolCall';
import { fmtTime } from '../util';
import { markAnswered, dialogAnswered } from '../dialogAnswered';
import { confirmDialog } from './Dialog';
import { ExpiredForm, hasExpiredForm } from './ExpiredForm';
import { UnappliedNote } from './Unapplied';
import * as S from './toolSchemas';

export const DIALOG_KIND: Record<string, string> = {
  permission: 'permission dialog', plan: 'plan approval', question: 'question from Claude', trust: 'directory trust prompt', menu: 'selection menu',
  settings: 'settings screen (/permissions)',
};
/** 0.16.28: the settings screen's menu */
const FAMILY_LABEL: Record<string, string> = {
  permissions: 'settings screen (/permissions)', config: 'settings screen (/config)', model: 'model picker (/model)', resume: 'conversation picker (/resume)', 'mcp-approve': 'project MCP servers',
};
export const dialogKindLabel = (d: { kind: string; family?: string }) => (d.kind === 'settings' && d.family && FAMILY_LABEL[d.family]) || DIALOG_KIND[d.kind] || d.kind;

/**
 * The on-screen dialog is shown after 2.5 s of stability (same fingerprint) unless the Longhall request already expired:
 * after answering the card, the TUI dialog disappears with the polling delay (3 s) and the banner should not flash.
 */
export function useStableDialog(session: SessionNode): boolean {
  // baseId: moving around a settings dialog (↑/↓, ←/→) changes its id, but must not hide the banner again
  const id = session.dialog?.baseId || session.dialog?.id || null;
  // a dialog already open when the session view opens is shown at once (only one that appears later waits)
  const [stableId, setStableId] = useState<string | null>(id);
  // the same view switched to another session: its open dialog counts as already there
  const sidSeen = useRef(session.sessionId);
  if (sidSeen.current !== session.sessionId) { sidSeen.current = session.sessionId; if (stableId !== id) setStableId(id); }
  useEffect(() => {
    if (!id) { setStableId(null); return; }
    if (stableId === id) return;
    const t = setTimeout(() => setStableId(id), 2500);
    return () => clearTimeout(t);
  }, [id]);
  return !!id && (stableId === id || !!session.expiredRequest);
}

const KEY_ICON: Partial<Record<TuiNavKey, ReactNode>> = {
  Up: <ChevronUp size={14} />, Down: <ChevronDown size={14} />, Left: <ChevronLeft size={14} />, Right: <ChevronRight size={14} />, Enter: <CornerDownLeft size={14} />,
};
const KEY_NAME: Record<string, string> = { Up: '↑', Down: '↓', Left: '←', Right: '→', Enter: 'Enter', Escape: 'Esc', Tab: 'Tab', Space: 'Space' };

/**
 * Dialog text in sections (the agent marks ╌ frames with a "╌" line, 0.14.1): the head ("Bash command" + Claude's
 * one-line description), framed blocks ("│ " lines: the command, a hook's message) and the rest. null = plain text.
 */
export function dialogSections(text: string): { label: string | null; summary: string | null; command: string | null; notes: string[] } | null {
  if (!/^╌$/m.test(text) && !/^│ /m.test(text)) return null;
  const parts = text.split(/^╌$/m).map(p => p.replace(/^\n+|\n+$/g, '')).filter(Boolean);
  const framed = (p: string) => p.split('\n').every(l => /^│( |$)/.test(l));
  const unframe = (p: string) => p.split('\n').map(l => l.replace(/^│ ?/, '')).join('\n');
  let label: string | null = null, summary: string | null = null, command: string | null = null;
  const notes: string[] = [];
  parts.forEach((p, i) => {
    if (i === 0 && !framed(p)) { const ls = p.split('\n'); label = ls[0] || null; summary = ls.slice(1).join(' ').trim() || null; return; }
    if (framed(p) && command === null) { command = unframe(p); return; }
    // a framed hook message may be followed by plain lines in the same part
    const ls = p.split('\n');
    const k = ls.findIndex(l => !/^│( |$)/.test(l));
    if (k > 0) { notes.push(unframe(ls.slice(0, k).join('\n')), ls.slice(k).join('\n')); } else notes.push(framed(p) ? unframe(p) : p);
  });
  return { label, summary, command, notes: notes.filter(n => n.trim()) };
}

export function DialogBanner({ machine, session, sessionName, onOpen, headExtra }: { machine: string; session: SessionNode; sessionName?: string; onOpen?: () => void; headExtra?: ReactNode }) {
  // the answer to navigation keys carries the new screen - shown until the next poll brings the same or a newer one
  const [live, setLive] = useState<TuiDialog | null>(null);
  useEffect(() => { setLive(null); }, [session.dialog?.id]);
  const d = (live && live.baseId && live.baseId === session.dialog?.baseId ? live : session.dialog) as TuiDialog;
  const [busy, setBusy] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [, setRefused] = useState(0); // 0.23.29: re-render after a refused Antigravity decision hid this card
  const [typed, setTyped] = useState('');
  // 0.23.12: a menu or settings screen of the terminal takes the keyboard (arrows, Enter, Esc) like the terminal does.
  // The banner takes the focus when nothing else has it (after the command that opened the menu, after each key: the
  // pressed button is disabled meanwhile and loses it), so a key press is not lost - or answered by the system beep
  // in the desktop app. Never for a dialog with numbered options (a permission request, a question): no key may
  // answer those by accident.
  const boxRef = useRef<HTMLDivElement>(null);
  const keyNav = !!d && session.tool !== 'antigravity' && ((d.rows || []).length > 0 || !d.options.length);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !keyNav) return;
    const a = document.activeElement as HTMLElement | null;
    if (!a || a === document.body || el.contains(a)) el.focus({ preventScroll: true });
  }, [keyNav, d?.id, busy]);
  if (!d) return null;
  const rows = d.rows || [];
  const named = d.keys || [];
  const label = sessionName || session.name || session.sessionId.slice(0, 8);
  const keyLabel = (k: TuiNavKey) => named.find(n => n.key === k)?.label;
  const settings = d.kind === 'settings';
  const tabs = d.tabs || [];
  const tab = tabs.find(t => t.selected)?.label || null;
  const blockedTab = settings && tab === 'Recently blocked';
  /** Navigation keys and options go straight to the terminal - clicking is the decision (no second confirmation). */
  const send = async (body: Record<string, unknown>, tag: string, what: string) => {
    if (!(await confirmUnmanaged(machine, session, 'Keys for the terminal dialog'))) return false;
    setBusy(tag);
    try {
      const r: any = await api(sessPath(machine, session.sessionId, '/dialog'), { body: { dialogId: d.id, ...body, confirm: !session.managed } });
      if (r.dialog && !r.closed) setLive(r.dialog); else setLive(null);
      if (r.closed) markAnswered(machine, session.sessionId);
      if (r.closed) toast(`${what} - the ${settings ? 'screen' : 'dialog'} closed`, 'ok', 3000);
      return true;
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'STATE' ? `The terminal dialog changed or disappeared - refresh the view. (${e.message})` : `Not sent: ${e.message}`, 'error', 7000);
      return false;
    } finally { setBusy(null); }
  };
  const press = async (keys: TuiNavKey[], tag: string) => {
    // Recently blocked: Enter marks the highlighted command as approved, Esc then approves the marked ones (Claude runs them)
    const sel = rows.find(r => r.selected);
    if (blockedTab && keys.includes('Enter') && sel) {
      const ok = await confirmDialog({ title: 'Mark this blocked command as approved?', warn: true, confirmLabel: 'Mark as approved',
        body: <><pre style={{ whiteSpace: 'pre-wrap' }}>{[sel.label, sel.value].filter(Boolean).join('  ')}</pre><p>Auto mode blocked this command. Claude Code approves the marked commands when the screen is closed with Esc, and Claude can then run them. No rule is added.</p></> });
      if (!ok.ok) return;
    }
    // /model: Enter makes the highlighted model the default for every new session (all machines' sessions started later)
    if (settings && d.family === 'model' && keys.includes('Enter') && sel) {
      const ok = await confirmDialog({ title: `Make ${sel.label.replace(/\s*✔$/, '')} the default model?`, confirmLabel: 'Set as default',
        body: <p>Enter in /model sets <b>{sel.label.replace(/\s*✔$/, '')}</b> as the default for new sessions (Claude Code saves it in your settings). To switch only this session, use <b>s</b> (this session only) instead.</p> });
      if (!ok.ok) return;
    }
    // /resume: Enter loads another conversation into this terminal
    if (settings && d.family === 'resume' && keys.includes('Enter') && sel) {
      const ok = await confirmDialog({ title: 'Resume this conversation here?', confirmLabel: 'Resume',
        body: <><p><b>{sel.label}</b> <span className="faint">{sel.value}</span></p><p>The session's terminal switches to that conversation; the current one stays in the history.</p></> });
      if (!ok.ok) return;
    }
    const escLabel = keyLabel('Escape') || '';
    if (settings && keys.includes('Escape') && /approve|retry/i.test(escLabel)) {
      const ok = await confirmDialog({ title: `Esc: ${escLabel}?`, warn: true, confirmLabel: `Esc: ${escLabel}`,
        body: <p>Closing this screen now {/approve/i.test(escLabel) ? 'approves the commands marked on Recently blocked - Claude can run them' : 'tells Claude to retry the marked blocked commands'}. To leave without that, unmark them in the terminal first.</p> });
      if (!ok.ok) return;
    }
    await send({ keys }, tag, `Pressed ${keys.map(k => KEY_NAME[k] || k).join(' ')}`);
  };
  const typeText = async (submit: boolean) => {
    const text = typed.trim();
    if (!text) return;
    if (await send({ text, submit }, submit ? 'type-enter' : 'type', submit ? 'Typed and pressed Enter' : 'Typed')) setTyped('');
  };
  const cursor = rows.findIndex(r => r.selected);
  const goTo = (i: number) => {
    if (i === cursor) return;
    // a settings list without the cursor (the tabs or the search box have the focus): ↓ enters the list at row 1
    if (cursor < 0) { if (settings && rows[0]?.num === 1 && named.some(k => k.key === 'Down')) void press(Array(i + 1).fill('Down'), `row${i}`); return; }
    const n = Math.abs(i - cursor);
    void press(Array(n).fill(i > cursor ? 'Down' : 'Up'), `row${i}`);
  };
  /**
   * A tab is reached with ←/→ on the tab bar (as many presses as tabs between). 0.16.24: always - with the cursor in a
   * list whose footer names no ←/→ (Recently blocked: "↑/↓ to navigate · Esc to close") ↑ first goes up to the tab bar
   * (one press per row above, the TUI stays on the bar after that), from the search box ↑ ("↑ to tabs"). Never Enter.
   */
  const tabAt = tabs.findIndex(t => t.selected);
  const lrNamed = named.some(k => k.key === 'Left' && /switch|tab/i.test(k.label));
  const toBar: TuiNavKey[] = lrNamed ? [] : cursor >= 0 ? Array(cursor + 1).fill('Up') : d.input?.kind === 'search' && d.input.focused ? ['Up'] : [];
  const canTab = settings && tabAt >= 0;
  const goTab = (i: number) => { if (!canTab || i === tabAt) return; void press([...toBar, ...Array(Math.abs(i - tabAt)).fill(i > tabAt ? 'Right' : 'Left')].slice(0, 20), `tab${i}`); };
  // 0.16.27: a row's value alone (/mcp: "19 tools") is no ←/→ when the footer names its keys without them
  const canLR = !settings && (named.some(k => k.key === 'Left') || (!named.length && rows.some(r => r.value !== undefined)));
  const field = settings && d.input && !blockedTab ? d.input : null;
  // the key bar: what the footer names, plus ↑/↓ and Enter / Esc for dialogs the panel cannot read
  const bar: TuiNavKey[] = rows.length || !d.options.length
    ? (['Up', 'Down', 'Left', 'Right', 'Tab', 'Space', 'Enter', 'Escape'] as TuiNavKey[]).filter(k =>
        named.some(n => n.key === k) || (k === 'Enter' && !settings) || k === 'Escape' || ((k === 'Up' || k === 'Down') && (rows.length > 1 || (!rows.length && d.kind !== 'settings'))))
    : named.some(n => n.key === 'Escape') ? ['Escape'] : [];
  // 0.16.28: letter keys the footer names ("s" in /model) after the others
  if (rows.length || !d.options.length) for (const n of named) if (/^[a-z]$/.test(n.key) && !bar.includes(n.key)) bar.splice(Math.max(0, bar.indexOf('Escape')), 0, n.key);
  const exp = session.expiredRequest;
  const rich = hasExpiredForm(exp);
  const previewOpt = d.options.find(o => o.preview);
  const text = d.text || '';
  const long = text.split('\n').length > 8 || text.length > 700;
  const sec = dialogSections(text);
  const KEYS: Record<string, TuiNavKey> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Enter: 'Enter', Escape: 'Escape' };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!keyNav || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing) return;
    if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
    const k = KEYS[e.key];
    if (!k || !bar.includes(k)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy) void press([k], k);
  };
  const choose = async (key: string, label: string) => {
    if (!(await confirmUnmanaged(machine, session, 'Choosing an option in the terminal dialog'))) return;
    setBusy(key);
    try {
      const r: any = await api(sessPath(machine, session.sessionId, '/dialog'), { body: { dialogId: d.id, key, confirm: !session.managed } });
      if (r.closed) markAnswered(machine, session.sessionId);
      toast(r.closed ? `Chosen: ${r.label}` : `Sent key ${key} - the dialog is still visible`, r.closed ? 'ok' : 'info', 3000);
    } catch (e: any) {
      toast(e instanceof ApiError && e.code === 'STATE' ? `The terminal dialog changed or disappeared - refresh the view. (${e.message})` : `Not sent: ${e.message}`, 'error', 7000);
    } finally { setBusy(null); }
  };
  const agyChoices = session.tool === 'antigravity' ? session.agy?.permissionChoices || [] : [];
  const decideAgy = async (decision: 'yes' | 'no' | 'session') => {
    const chosen = agyChoices.find(o => o.decision === decision);
    if (!chosen || busy) return;
    // 0.23.29: the button on the card is the decision (the card shows the full request); no second confirmation
    setBusy(decision);
    try {
      const r: any = await api(sessPath(machine, session.sessionId, '/agy-decision'), { body: { dialogId: d.id, decision, confirm: true } });
      if (r.closed) markAnswered(machine, session.sessionId);
      if (r.closed === false) toast(`${decision === 'yes' ? 'Allowed once' : decision === 'session' ? 'Allowed in this conversation' : 'Denied'} - but agy still shows the dialog; answer it in the terminal`, 'error', 7000);
      else toast(decision === 'yes' ? 'Allowed once' : decision === 'session' ? 'Allowed in this conversation' : 'Denied', 'ok');
    } catch (e: any) {
      // 0.23.29: the dialog this card shows is gone or was answered: the card goes away at once (the hub reads the
      // session again; a dialog that is still there comes back as a new card), instead of staying with dead buttons
      if (e instanceof ApiError && e.code === 'STATE' && /changed, closed or was already answered/.test(e.message)) { markAnswered(machine, session.sessionId); setRefused(n => n + 1); toast('This Antigravity dialog is no longer on the screen - the card was refreshed. Nothing was sent.', 'info', 6000); }
      else toast(`Decision not sent: ${e.message}`, 'error', 7000);
    }
    finally { setBusy(null); }
  };
  // 0.23.29: a card whose dialog the agent reported gone stays hidden until the session shows a different one
  if (session.tool === 'antigravity' && dialogAnswered(machine, session)) return null;
  return (
    <SessionForm className="tui-dialog" data-testid="tui-dialog" data-dialog-kind={d.kind} ref={boxRef} tabIndex={-1} onKeyDown={onKey} data-keys={keyNav ? '1' : '0'}>
      <FormHeading kind="terminal" title={session.tool === 'antigravity' ? 'Antigravity decision' : settings ? 'Settings screen open in the terminal' : 'Session is waiting for a decision in the terminal'} detail={<>{sessionName ? `${sessionName} · ` : ''}{machine} · {dialogKindLabel(d)}</>} controls={headExtra} />
      <FormBody>
        {exp?.unapplied && <UnappliedNote machine={machine} session={session} dialog={d} u={exp.unapplied} questions={exp.toolName === 'AskUserQuestion' ? S.parse(S.AskUserQuestionInput, exp.toolInput)?.questions : undefined} />}
        {exp && !exp.unapplied && <div className="tui-expired" data-testid="expired-request"><Clock3 size={13} /> Longhall request <b>expired - answer in the terminal or here</b>{exp.toolName ? <>: {mcpName(exp.toolName) || exp.toolName} <code>{toolSummary(exp.toolName, exp.toolInput)}</code></> : null} <span className="faint">(expired {fmtTime(exp.expiredAt)})</span></div>}
        {session.tool === 'antigravity' ? <div className="faint" style={{ fontSize: 12, marginBottom: 6 }} data-testid="agy-dialog-note">{session.agy?.answerNotTaken ? 'The answer was sent, but agy still shows this dialog - answer it in the agy terminal.' : agyChoices.length ? 'Decide below: once, or for the rest of this conversation. Permissions saved to settings stay in the agy terminal.' : 'This Antigravity dialog requires the agy terminal.'}{session.agy?.restartPending ? ' A restart waits for the end of this turn - answering here lets the turn finish, then the session restarts.' : ''}</div>
          : !exp && !session.managed && <div className="faint" style={{ fontSize: 12, marginBottom: 6 }}>Session without Longhall hooks - text and options read from the terminal screen.</div>}
        {rich && exp && <ExpiredForm exp={exp} dialog={d} busy={busy} onChoose={(k, l) => void choose(k, l)} />}
        {settings ? <>
            {d.question && <div className="q-title" data-testid="tui-settings-title">{d.question}</div>}
            {text && <div className="tui-settings-text" data-testid="tui-settings-text">{text}</div>}
          </>
          : rich ? null : sec ? <div className="tui-sections" data-testid="tui-sections">
            {sec.label && <div className="faint" style={{ fontSize: 12 }}>{sec.label}</div>}
            {sec.summary && <div className="bash-desc" data-testid="tui-summary">{sec.summary}</div>}
            {sec.command && <Collapsible text={sec.command} lines={8} maxChars={600} cls="cmd" />}
            {sec.notes.map((n, i) => <div key={i} className="tui-note">{n}</div>)}
          </div>
          : <>
            {text && text.trim() !== d.question?.trim() && <pre className={`tui-text${long && !more ? ' clip' : ''}`}>{text}</pre>}
            {long && <button className="btn ghost sm" onClick={() => setMore(!more)}>{more ? 'collapse' : 'show all'}</button>}
          </>}
        {d.question && !rich && !settings && <div className="q-title" style={{ marginTop: 6 }}>{d.question}</div>}
        {rich && <div className="faint tui-screen-head" data-testid="tui-screen-head">Options on the terminal screen{d.question ? <>: <b>{d.question}</b></> : null}</div>}
        {!rich && previewOpt && <div className="tui-preview" data-testid="tui-preview">
          <div className="faint" style={{ fontSize: 12 }}>Preview of option {previewOpt.key} <b>{previewOpt.label}</b> (as the terminal shows it for the highlighted option, cut to its width)</div>
          <pre className="opt-preview">{previewOpt.preview}</pre>
        </div>}
        {tabs.length > 0 && <div className="tui-tabs" data-testid="tui-tabs" role="tablist">
          {tabs.map((t, i) => (
            <button key={t.label} role="tab" aria-selected={t.selected} className={`tui-tab${t.selected ? ' sel' : ''}`} data-tab={t.label} disabled={!!busy || t.selected || !canTab} onClick={() => goTab(i)}
              title={t.selected ? 'the tab open in the terminal' : `switch to ${t.label} (${toBar.length ? '↑ to the tab bar, then ' : ''}←/→ in the terminal)`}>
              {busy === `tab${i}` ? <span className="spinner" /> : null}{t.label}
            </button>
          ))}
        </div>}
        {blockedTab && rows.length > 0 && <div className="tui-note" data-testid="tui-blocked-note">Enter marks the highlighted command as approved; Esc then closes the screen and approves the marked commands. Both ask first here.</div>}
        {field && session.tool !== 'antigravity' && <form className="tui-field" data-testid="tui-field" data-field={field.kind} onSubmit={e => { e.preventDefault(); void typeText(field.kind !== 'search'); }}>
          <input className="input" value={typed} onChange={e => setTyped(e.target.value)} maxLength={1000} disabled={!!busy} data-testid="tui-field-input"
            placeholder={field.kind === 'search' ? 'Filter the list…' : field.placeholder || 'Text for the terminal field…'} aria-label={field.kind === 'search' ? 'filter text for the terminal list' : 'text for the terminal field'} />
          {field.kind === 'search'
            ? <button className="btn sm" type="submit" disabled={!!busy || !typed.trim()} data-testid="tui-type">{busy === 'type' ? <span className="spinner" /> : null} Filter</button>
            : <>
              <button className="btn ghost sm" type="button" disabled={!!busy || !typed.trim()} data-testid="tui-type" onClick={() => void typeText(false)} title="type the text into the terminal field without Enter">{busy === 'type' ? <span className="spinner" /> : null} Type</button>
              <button className="btn primary sm" type="submit" disabled={!!busy || !typed.trim()} data-testid="tui-type-enter" title="type the text and press Enter">{busy === 'type-enter' ? <span className="spinner" /> : <CornerDownLeft size={14} />} Type + {keyLabel('Enter') || 'Enter'}</button>
            </>}
          {field.value && <div className="faint tui-field-now" data-testid="tui-field-now">In the terminal field now: <code>{field.value}</code>{field.kind === 'text' ? ' - typed text is added after it' : ''}</div>}
        </form>}
        {rows.length > 0 && <div className={`tui-rows${settings ? ' settings' : ''}`} data-testid="tui-rows">
          {rows.map((r, i) => (
            <div key={i} className={`tui-row${r.selected ? ' sel' : ''}`} data-row={i}>
              <button className="tui-row-main" disabled={!!busy || r.selected || session.tool === 'antigravity' || (cursor < 0 && !(settings && rows[0]?.num === 1))} onClick={() => goTo(i)} title={r.selected ? 'highlighted in the terminal' : 'move the terminal cursor here'}>
                <span className="tui-cur">{r.selected ? '❯' : ''}</span>
                <span className="tui-row-label">{r.label}</span>
                {r.value !== undefined && <span className="tui-row-value">{r.value}</span>}
              </button>
              {r.selected && canLR && r.value !== undefined && session.tool !== 'antigravity' && <span className="tui-row-lr">
                <button className="btn ghost sm" disabled={!!busy} onClick={() => press(['Left'], 'Left')} aria-label="previous value">{busy === 'Left' ? <span className="spinner" /> : <ChevronLeft size={14} />}</button>
                <button className="btn ghost sm" disabled={!!busy} onClick={() => press(['Right'], 'Right')} aria-label="next value">{busy === 'Right' ? <span className="spinner" /> : <ChevronRight size={14} />}</button>
              </span>}
            </div>
          ))}
        </div>}
        {!d.options.length && !rows.length && !settings && <div className="muted" style={{ fontSize: 12.5 }}>Options of this dialog not recognized - use the keys below{d.footer ? <> (terminal hint: <code>{d.footer}</code>)</> : null} or answer in the terminal.</div>}
      </FormBody>
      {session.tool !== 'antigravity' && bar.length > 0 && (rows.length > 0 || !d.options.length) && <FormActions className="tui-keys" data-testid="tui-keys">
        {bar.map(k => (
          <button key={k} className={`btn${k === 'Enter' ? '' : ' ghost'} sm`} disabled={!!busy} data-key={k} onClick={() => press([k], k)} title={keyLabel(k) ? `${KEY_NAME[k] || k}: ${keyLabel(k)}` : `press ${KEY_NAME[k] || k} in the terminal`}>
            {busy === k ? <span className="spinner" /> : KEY_ICON[k] || <span className="optkey">{KEY_NAME[k] || k}</span>}
            {k === 'Enter' || k === 'Escape' || k === 'Tab' || k === 'Space' || /^[a-z]$/.test(k) ? <> {keyLabel(k) || KEY_NAME[k] || k}</> : null}
          </button>
        ))}
        {onOpen && <button className="btn ghost sm" onClick={onOpen} style={{ marginLeft: 'auto' }}>session</button>}
      </FormActions>}
      {agyChoices.length > 0 && <FormActions data-testid="agy-permission-actions">
        <FormDecision action="allow" disabled={!!busy} onClick={() => decideAgy('yes')} data-testid="agy-allow-once" />
        {agyChoices.some(o => o.decision === 'session') && <FormDecision action="allow" disabled={!!busy} onClick={() => decideAgy('session')} title={agyChoices.find(o => o.decision === 'session')!.label} data-testid="agy-allow-session">Allow in this conversation</FormDecision>}
        <FormDecision action="deny" disabled={!!busy} onClick={() => decideAgy('no')} data-testid="agy-deny" />
      </FormActions>}
      {d.options.length > 0 && !agyChoices.length && <FormActions className="tui-options">
        {d.options.map(o => (
          <button key={o.key} className={`btn${o.needsText ? ' ghost' : ''}`} disabled={!!busy || o.needsText} data-option={o.key}
            title={o.needsText ? 'This option needs typed text - answer in the terminal' : o.description || ''} onClick={() => choose(o.key, o.label)}>
            {busy === o.key ? <span className="spinner" /> : <span className="optkey">{o.key}</span>} {o.label}{o.needsText ? ' (in terminal)' : ''}
          </button>
        ))}
        {session.tool !== 'antigravity' && bar.includes('Escape') && <button className="btn ghost sm" disabled={!!busy} data-key="Escape" onClick={() => press(['Escape'], 'Escape')} title="press Esc in the terminal">{busy === 'Escape' ? <span className="spinner" /> : <span className="optkey">Esc</span>} {keyLabel('Escape') || 'cancel'}</button>}
        {onOpen && <button className="btn ghost sm" onClick={onOpen} style={{ marginLeft: 'auto' }}>session</button>}
      </FormActions>}
    </SessionForm>
  );
}
