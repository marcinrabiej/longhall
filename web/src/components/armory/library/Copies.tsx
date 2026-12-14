// COPIES IN PROJECT FOLDERS of a library skill (0.23.3, C1): every folder in a project checkout with the skill's name
// that Longhall did not write, with what can be done about it. "Show differences" reads GET
// /api/armory/library/copy-diff and shows each file's state and a line diff of changed text files. "Take this version
// into the library" is the import route with replace (preview, then confirm). "Replace with the library version" is
// POST /api/armory/library/copy-replace: a dry run (where the copy is moved, the binding that is added, or the hub's
// refusal), then confirm; the library version arrives at the next deploy. Only the actions that apply are shown.
// 0.23.4 (C2): the differences open in the large modal, side by side (library left, copy right) or unified; every row
// shows its state next to its place and its buttons wrap inside the column; "Remove from this project" is
// POST /api/armory/project-skills/remove: a dry run builds the confirm dialog (path, backup, branch, tracked in git with
// the optional local commit, other uncommitted changes), then the copy leaves the list and the hub's notes are shown.
import { useState } from 'react';
import { AlertTriangle, ArrowDownToLine, Check, FileDiff, Replace, Trash2 } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import type { Copy, LibSkill, Section } from '../../../library';
import {
  COPY_HELP, COPY_STATE_TEXT, copyActions, copyDiffModel, copyDiffUrl, copyKey, copyReplaceBody, copyReplaceModel, copyTakeBody, copyTakeModel,
  type CopyDiff, type CopyReplacePreview, type ImportPreview,
} from '../../../libedit';
import { COMMIT_LABEL, defaultDiffMode, removeBody, removedText, removeModel, sideBySide, type RemoveDone, type RemoveDryRun } from '../../../libc2';
import { Modal } from '../../Dialog';
import { MsgLine, type Editor } from './editing';

const DIR_LABEL = { claude: 'Claude Code folder', agents: 'Codex and Antigravity folder' } as const;
const AGENT_DIR_LABEL: Record<string, string> = { claude: '.claude/agents', codex: '.codex/agents', agents: '.agents/agents' };
const dirLabel = (kind: 'skill' | 'agent', dir: string) => kind === 'agent' ? AGENT_DIR_LABEL[dir] || dir : DIR_LABEL[dir as keyof typeof DIR_LABEL] || dir;
type Open = { kind: 'diff'; data: CopyDiff } | { kind: 'take'; data: ImportPreview } | { kind: 'replace'; data: CopyReplacePreview } | { kind: 'remove'; data: RemoveDryRun };

/**
 * 0.27.0: an agent's copies (an agent file in a project that Longhall did not write) offer only "Take this version into
 * the library" (the import route with kind "agent"); the diff, replace and remove routes are skill routes.
 */
export function Copies({ ed, s, sec, kind = 'skill' }: { ed: Editor; s: LibSkill; sec: Section; kind?: 'skill' | 'agent' }) {
  const [open, setOpen] = useState<{ key: string; view: Open } | null>(null);
  // removed here: hidden at once, before the library is read again
  const [gone, setGone] = useState<string[]>([]);
  const done = ed.msg('copy-done');
  const copies = s.copies.filter(c => !gone.includes(copyKey(c)));
  return <>
    {done && <div className="lib-done" role="status" data-testid="lib-copy-done"><Check size={14} /> {done.text}</div>}
    {!copies.length ? <p className="faint lib-empty">None.</p> : <>
      <p className="faint lib-empty" data-testid="lib-copies-help">{COPY_HELP}</p>
      <ul className="lib-copies lib-copies-act" data-testid="lib-copies">{copies.map(c => {
        const k = copyKey(c);
        return <CopyRow key={k} ed={ed} s={s} sec={sec} kind={kind} c={c} k={k} open={open?.key === k ? open.view : null} setOpen={v => setOpen(v ? { key: k, view: v } : null)} onGone={() => setGone(g => [...g, k])} />;
      })}</ul>
    </>}
  </>;
}

function CopyRow({ ed, s, sec, kind: itemKind, c, k, open, setOpen, onGone }: { ed: Editor; s: LibSkill; sec: Section; kind: 'skill' | 'agent'; c: Copy; k: string; open: Open | null; setOpen: (v: Open | null) => void; onGone: () => void }) {
  const agent = itemKind === 'agent';
  const acts = agent ? { diff: false, take: copyActions(c).take, replace: false } : copyActions(c);
  const mk = `copy:${agent ? 'agent:' : ''}${k}`;
  const busy = !!ed.busy;
  const where = `${c.project} on ${c.node}`;
  const show = async (kind: Open['kind']) => {
    if (open?.kind === kind) { setOpen(null); return; }
    ed.say('copy-done', null);
    setOpen(null);
    if (kind === 'diff') { const d = await ed.read<CopyDiff>(mk, () => api(copyDiffUrl(sec.id, s.name, c))); if (d) setOpen({ kind, data: d }); }
    if (kind === 'take') { const d = await ed.read<ImportPreview>(mk, () => api('/api/armory/library/import', { body: copyTakeBody(sec.id, s.name, c, false, itemKind) })); if (d) setOpen({ kind, data: d }); }
    if (kind === 'replace') { const d = await ed.read<CopyReplacePreview>(mk, () => api('/api/armory/library/copy-replace', { body: copyReplaceBody(ed.lib, sec.id, s.name, c) })); if (d) setOpen({ kind, data: d }); }
    if (kind === 'remove') { const d = await ed.read<RemoveDryRun>(mk, () => api('/api/armory/project-skills/remove', { body: removeBody(c, s.name) })); if (d) setOpen({ kind, data: d }); }
  };
  const remove = async (commit: boolean) => {
    const r = await ed.read<RemoveDone>(mk, () => api('/api/armory/project-skills/remove', { body: removeBody(c, s.name, { confirm: true, commit }) }));
    if (!r) { setOpen(null); return; }
    setOpen(null);
    onGone();
    ed.say('copy-done', { text: removedText(r, c, s.name), tone: 'ok' });
    ed.reloadLib(true);
  };
  const take = async () => {
    const r = await ed.write(mk, () => api('/api/armory/library/import', { body: copyTakeBody(sec.id, s.name, c, true, itemKind) }));
    if (r) { setOpen(null); ed.say('copy-done', { text: `The copy from ${where} is now ${s.name} in ${sec.title}. Deploy to send it everywhere the ${itemKind} goes.`, tone: 'ok' }); }
  };
  const replace = async () => {
    const r = await ed.write<CopyReplacePreview>(mk, () => api('/api/armory/library/copy-replace', { body: copyReplaceBody(ed.current(), sec.id, s.name, c, true) }));
    if (!r) return;
    if (r.refused) { setOpen({ kind: 'replace', data: r }); return; }
    setOpen(null);
    ed.say('copy-done', { text: `The copy in ${where} was moved to ${r.backup || 'the backup folder'}. The library version arrives there at the next deploy.`, tone: 'ok' });
  };
  const btn = (kind: Open['kind'], label: string, icon: React.ReactNode, testid: string) => (
    <button className={cls('btn sm', open?.kind === kind && 'cur')} aria-expanded={open?.kind === kind} disabled={busy && ed.busy !== mk} onClick={() => show(kind)} data-testid={testid}>
      {ed.busy === mk && !open ? <span className="spinner" /> : icon} {label}
    </button>
  );
  return <li className="lib-copy" data-testid={`lib-copy-${k}`}>
    <div className="lib-copy-head">
      <span className={cls('lib-state', c.state)} data-testid="lib-copy-state">{COPY_STATE_TEXT[c.state] || c.state}</span>
      <span className="lib-copy-where">{c.project} <span className="faint">on {c.node}, {dirLabel(itemKind, c.dir)}{c.tracked ? ', tracked in git' : ''}{c.link ? ', a link' : ''}</span></span>
    </div>
    <div className="lib-actions">
      {acts.diff && btn('diff', 'Show differences', <FileDiff size={13} />, 'lib-copy-diff')}
      {acts.take && btn('take', 'Take this version into the library', <ArrowDownToLine size={13} />, 'lib-copy-take')}
      {acts.replace && btn('replace', 'Replace with the library version', <Replace size={13} />, 'lib-copy-replace')}
      {!agent && btn('remove', 'Remove from this project', <Trash2 size={13} />, 'lib-copy-remove')}
    </div>
    <MsgLine ed={ed} k={mk} testid="lib-copy-msg" />
    {open?.kind === 'diff' && <DiffView d={open.data} where={`${where}, ${dirLabel(itemKind, c.dir)}`} onClose={() => setOpen(null)} />}
    {open?.kind === 'remove' && <RemoveDialog ed={ed} mk={mk} d={open.data} c={c} skill={s.name} onCancel={() => setOpen(null)} onConfirm={remove} />}
    {open?.kind === 'take' && (() => {
      const m = copyTakeModel(open.data);
      return <div className="lib-pop" role="group" aria-label="Take this version into the library" data-testid="lib-copy-take-preview">
        <b>Take the copy from {where} into {sec.title}</b>
        <span className="faint">{m.summary}</span>
        <span data-testid="lib-copy-take-change">{m.change}</span>
        <div className="lib-msg info" data-testid="lib-copy-take-warn">{m.warning}</div>
        {m.licence && <span className="faint">{m.licence}</span>}
        {m.refused && <div className="warn" data-testid="lib-copy-refused"><AlertTriangle size={16} /><div>{m.refused}</div></div>}
        <div className="row">
          <button className="btn primary sm" disabled={!m.canConfirm || busy} onClick={take} data-testid="lib-copy-take-confirm">{ed.busy === mk && <span className="spinner" />} Replace {s.name} in {sec.title}</button>
          <button className="btn sm" onClick={() => setOpen(null)} data-testid="lib-copy-cancel">Cancel</button>
        </div>
      </div>;
    })()}
    {open?.kind === 'replace' && (() => {
      const m = copyReplaceModel(open.data);
      return <div className="lib-pop" role="group" aria-label="Replace with the library version" data-testid="lib-copy-replace-preview">
        <b>Replace the copy in {where} with the library version</b>
        {m.refused ? <div className="warn" data-testid="lib-copy-refused"><AlertTriangle size={16} /><div>{m.refused}</div></div> : <>
          {m.move && <span data-testid="lib-copy-replace-move">{m.move}</span>}
          {m.binding && <span data-testid="lib-copy-replace-binding">Adds: {m.binding}</span>}
        </>}
        {m.next && <span className="faint" data-testid="lib-copy-replace-next">{m.next}</span>}
        <div className="row">
          {m.canConfirm && <button className="btn primary sm" disabled={busy || !ed.canBind.ok} title={ed.canBind.ok ? undefined : ed.canBind.note || undefined} onClick={replace} data-testid="lib-copy-replace-confirm">{ed.busy === mk && <span className="spinner" />} Replace the copy</button>}
          <button className="btn sm" onClick={() => setOpen(null)} data-testid="lib-copy-cancel">{m.canConfirm ? 'Cancel' : 'Close'}</button>
        </div>
      </div>;
    })()}
  </li>;
}

/** "Remove from this project": the dry run as a confirm dialog; a tracked folder offers the local commit. */
function RemoveDialog({ ed, mk, d, c, skill, onCancel, onConfirm }: { ed: Editor; mk: string; d: RemoveDryRun; c: Copy; skill: string; onCancel: () => void; onConfirm: (commit: boolean) => void }) {
  const m = removeModel(d, c, skill);
  const [commit, setCommit] = useState(false);
  const busy = ed.busy === mk;
  return <Modal title={m.title} testid="lib-copy-remove-dialog" onClose={() => { if (!busy) onCancel(); }} footer={<>
    <button className="btn" onClick={onCancel} disabled={busy} data-testid="lib-copy-remove-cancel">Cancel</button>
    <button className="btn danger solid" disabled={busy} onClick={() => onConfirm(m.offerCommit && commit)} data-testid="lib-copy-remove-confirm">{busy ? <span className="spinner" /> : <Trash2 size={14} />} {m.confirm}</button>
  </>}>
    <div className="lib-remove">
      {m.lines.map(l => <p key={l} className="lib-remove-line" data-testid="lib-copy-remove-line">{l}</p>)}
      {m.tracked && <div className="warn" data-testid="lib-copy-remove-tracked"><AlertTriangle size={16} /><div>{m.tracked}</div></div>}
      {m.offerCommit && <label className="check"><input type="checkbox" checked={commit} onChange={e => setCommit(e.target.checked)} data-testid="lib-copy-remove-commit" /> <span>{COMMIT_LABEL}</span></label>}
      {m.dirty && <div className="lib-msg info" data-testid="lib-copy-remove-dirty"><AlertTriangle size={14} /><div>{m.dirty}</div></div>}
    </div>
  </Modal>;
}

/**
 * The copy-diff answer in the large modal: each file with its state; changed text files with a line diff, side by side
 * (library left, copy right) or unified (- library, + copy). Long lines wrap; nothing is cut off.
 */
export function DiffView({ d, where, onClose }: { d: CopyDiff; where?: string; onClose: () => void }) {
  const m = copyDiffModel(d);
  const [mode, setMode] = useState<'split' | 'unified'>(() => defaultDiffMode(typeof window === 'undefined' ? 1440 : window.innerWidth));
  return <Modal size="xl" testid="lib-copy-diffview" onClose={onClose} title={<span className="lib-ed-title"><FileDiff size={15} /> Differences from the library</span>}
    footer={<button className="btn primary" onClick={onClose} data-testid="lib-copy-diff-close">Close</button>}>
    <div className="lib-diffview" role="region" aria-label="Differences from the library">
      <div className="lib-diff-top">
        <div className="grow lib-diff-sum">
          <span data-testid="lib-copy-diff-summary">{m.summary}</span>
          {where && <span className="faint"> Copy in {where}.</span>}
          {m.path && <div className="faint mono lib-dpath">{m.path}</div>}
        </div>
        <div className="seg" role="group" aria-label="Diff layout" data-testid="lib-diff-mode" style={{ display: 'inline-flex' }}>
          <button className={cls('segbtn', mode === 'split' && 'cur')} aria-pressed={mode === 'split'} onClick={() => setMode('split')} data-v="split">Side by side</button>
          <button className={cls('segbtn', mode === 'unified' && 'cur')} aria-pressed={mode === 'unified'} onClick={() => setMode('unified')} data-v="unified">Unified</button>
        </div>
      </div>
      {m.truncated && <div className="lib-msg info" data-testid="lib-copy-diff-truncated">{m.truncated}</div>}
      {mode === 'unified' && <span className="faint lib-diff-legend"><span className="d-del">- library</span> <span className="d-add">+ copy</span></span>}
      <ul className="lib-diff-files">{m.files.map(f => <li key={f.path} data-testid={`lib-copy-file-${f.path}`} data-state={f.state}>
        <div className="lib-diff-file"><code>{f.path}</code><span className={cls('lib-chip sm', f.state === 'same' ? 'ok' : f.state === 'changed' ? 'wait' : 'info')}>{f.stateText}</span>
          {f.parts && <span className="faint">{f.removed} removed, {f.added} added</span>}</div>
        {f.note && <span className="faint">{f.note}</span>}
        {f.parts && mode === 'unified' && <pre className="lib-udiff" data-testid="lib-copy-udiff">{f.parts.map((p, i) => p.kind === 'skip'
          ? <span key={i} className="d-skip">{`… ${p.count} unchanged line${p.count === 1 ? '' : 's'}\n`}</span>
          : p.lines.map((l, j) => <span key={`${i}-${j}`} className={l.t === '+' ? 'd-add' : l.t === '-' ? 'd-del' : 'd-ctx'}>{`${l.t} ${l.text}\n`}</span>))}</pre>}
        {f.parts && mode === 'split' && <div className="lib-sbs" role="table" aria-label={`${f.path}: library and copy`} data-testid="lib-copy-sbs">
          <div className="lib-sbs-row head" role="row"><div role="columnheader" className="lib-sbs-cell">Library version</div><div role="columnheader" className="lib-sbs-cell">Copy{where ? ` in ${where}` : ''}</div></div>
          {sideBySide(f.parts).map((r, i) => r.kind === 'skip'
            ? <div key={i} className="lib-sbs-row skip" role="row"><div role="cell" className="lib-sbs-cell d-skip">{`… ${r.count} unchanged line${r.count === 1 ? '' : 's'}`}</div></div>
            : <div key={i} className="lib-sbs-row" role="row">
              <div role="cell" className={cls('lib-sbs-cell', r.left.t === '-' ? 'd-del' : r.left.t === null ? 'd-none' : 'd-ctx')} data-side="library"><span className="ln">{r.left.n ?? ''}</span><span className="tx">{r.left.text}</span></div>
              <div role="cell" className={cls('lib-sbs-cell', r.right.t === '+' ? 'd-add' : r.right.t === null ? 'd-none' : 'd-ctx')} data-side="copy"><span className="ln">{r.right.n ?? ''}</span><span className="tx">{r.right.text}</span></div>
            </div>)}
        </div>}
      </li>)}</ul>
    </div>
  </Modal>;
}
