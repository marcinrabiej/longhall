// Library skills kept as files in a project repository (mode "Copy in repository", B4): one line per project and
// machine with its state. "Prepare branch" asks the hub for a dry run (POST /api/armory/library/repo/prepare), shows the
// branch, worktree, base and what changes, and on confirm shows the commit and the instruction to copy (Longhall never
// pushes). "Accept into library" shows what differs (POST /api/armory/library/repo/accept without confirm) and on
// confirm writes the repository copy into the library skill. Neither is part of the deploy.
import { useState } from 'react';
import { Check, Copy, GitBranch, GitPullRequestArrow } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import { commitText } from '../../../library';
import { acceptBody, acceptModel, prepareBody, prepareModel, repoPlaces, type AcceptPreview, type PreparePreview } from '../../../libedit';
import { MsgLine, type Editor } from './editing';

type Flow = { kind: 'prepare'; data: PreparePreview; done: boolean } | { kind: 'accept'; data: AcceptPreview; done: boolean };

export function RepoPlaces({ ed, section, name, kind = 'skill' }: { ed: Editor; section: string; name: string; kind?: 'skill' | 'agent' }) {
  const places = repoPlaces(ed.lib, section, name, kind);
  const [flow, setFlow] = useState<Record<string, Flow | undefined>>({});
  const [copied, setCopied] = useState<string | null>(null);
  if (!places.length) return null;
  const set = (k: string, f: Flow | undefined) => setFlow(x => ({ ...x, [k]: f }));
  const busy = !!ed.busy;
  const canCopy = typeof navigator !== 'undefined' && !!navigator.clipboard?.writeText;
  return (
    <div className="lib-block" data-testid="lib-repo">
      <div className="lib-label">IN THE REPOSITORY</div>
      {places.map(p => {
        const f = flow[p.key];
        const k = `repo:${kind === 'agent' ? 'agent:' : ''}${p.key}`;
        const where = `${p.row.projectName || p.row.project.split('/').pop()} on ${p.row.node}`;
        const prepare = async (confirm: boolean) => {
          // the confirm names the branch the preview showed, so that exact branch is created (or the hub refuses)
          const seen = f?.kind === 'prepare' && !f.done ? f.data.branch : null;
          const call = () => api<PreparePreview>('/api/armory/library/repo/prepare', { body: prepareBody(p.row.project, p.row.node, [name], confirm, seen, kind) });
          const r = confirm ? await ed.write(k, call) : await ed.read(k, call);
          if (r) set(p.key, { kind: 'prepare', data: r, done: confirm });
        };
        const accept = async (confirm: boolean) => {
          const call = () => api<AcceptPreview>('/api/armory/library/repo/accept', { body: acceptBody(p.row.project, p.row.node, section, name, p.acceptFrom, confirm, kind) });
          const r = confirm ? await ed.write(k, call) : await ed.read(k, call);
          if (r) set(p.key, { kind: 'accept', data: r, done: confirm });
        };
        const pm = f?.kind === 'prepare' ? prepareModel(f.data) : null;
        const am = f?.kind === 'accept' ? acceptModel(f.data, kind) : null;
        return <div className="lib-repo" key={p.key} data-testid={`lib-repo-${p.row.node}`}>
          <div className="row lib-repo-head">
            <b>{where}</b>
            <span className={cls('lib-chip', p.chip.tone)} data-testid="lib-repo-state">{p.chip.label}</span>
            <span className="grow" />
            {p.canPrepare && !f && <button className="btn sm" disabled={busy} onClick={() => prepare(false)} data-testid="lib-prepare"><GitBranch size={13} /> Prepare branch</button>}
            {p.canAccept && !f && <button className="btn sm" disabled={busy} onClick={() => accept(false)} data-testid="lib-accept"><GitPullRequestArrow size={13} /> Accept into library</button>}
          </div>
          {p.chip.reason && <div className="faint lib-repo-reason">{p.chip.reason}</div>}
          {ed.busy === k && <span className="faint"><span className="spinner" /> Asking {p.row.node}…</span>}
          <MsgLine ed={ed} k={k} />
          {pm && f && !f.done && <div className="lib-pop" data-testid="lib-prepare-preview">
            <b>Prepare a branch in {pm.where}</b>
            <dl className="lib-kv">
              {pm.branch && <div><dt>Branch</dt><dd className="mono">{pm.branch}</dd></div>}
              {pm.worktree && <div><dt>Worktree</dt><dd className="mono">{pm.worktree}</dd></div>}
              {pm.base && <div><dt>From</dt><dd className="mono">{pm.base}</dd></div>}
            </dl>
            <ul className="lib-diffs">{pm.skills.map(s => <li key={s.name}>{s.text}{s.files && s.files !== 'no file differs' ? `: ${s.files}` : ''}</li>)}</ul>
            {pm.refused && <div className="warn" data-testid="lib-prepare-refused"><div>{pm.refused}</div></div>}
            <span className="faint">Longhall commits in a new worktree and never pushes; the checkout itself is not touched.</span>
            {ed.msg(k)?.tone === 'bad' && <span className="faint" data-testid="lib-prepare-again-note">Preview again to get a new branch name, then prepare it.</span>}
            <div className="row">
              <button className="btn primary sm" disabled={!pm.canConfirm || busy} onClick={() => prepare(true)} data-testid="lib-prepare-confirm">Prepare branch</button>
              {ed.msg(k)?.tone === 'bad' && <button className="btn sm" disabled={busy} onClick={() => prepare(false)} data-testid="lib-prepare-again">Preview again</button>}
              <button className="btn sm" onClick={() => set(p.key, undefined)} data-testid="lib-prepare-cancel">Cancel</button>
            </div>
          </div>}
          {pm && f?.done && <div className="lib-pop" data-testid="lib-prepare-result">
            <span className="lib-done"><Check size={14} /> Branch prepared</span>
            <dl className="lib-kv">
              <div><dt>Branch</dt><dd className="mono">{pm.branch}</dd></div>
              <div><dt>Worktree</dt><dd className="mono">{pm.worktree}</dd></div>
              <div><dt>Commit</dt><dd className="mono">{pm.commit}</dd></div>
            </dl>
            {pm.instruction && <>
              <pre className="pre lib-instr" data-testid="lib-prepare-instruction">{pm.instruction}</pre>
              <div className="row">
                {canCopy && <button className="btn sm" onClick={() => navigator.clipboard.writeText(pm.instruction!).then(() => setCopied(p.key), () => setCopied(null))} data-testid="lib-prepare-copy">
                  {copied === p.key ? <Check size={13} /> : <Copy size={13} />} {copied === p.key ? 'Copied' : 'Copy'}</button>}
                <button className="btn sm" onClick={() => { set(p.key, undefined); setCopied(null); }} data-testid="lib-prepare-done">Done</button>
              </div>
            </>}
          </div>}
          {am && f && <div className="lib-pop" data-testid="lib-accept-preview">
            <b>{am.title}</b>
            <span className="faint">From {am.from}</span>
            <span data-testid="lib-accept-diff">{am.diff}</span>
            {f.done ? <span className="lib-done" data-testid="lib-accept-done"><Check size={14} /> Accepted into {section}. {commitText(f.data.commit)}</span>
              : <div className="row">
                <button className="btn primary sm" disabled={!am.canConfirm || busy} onClick={() => accept(true)} data-testid="lib-accept-confirm">Accept into library</button>
                <button className="btn sm" onClick={() => set(p.key, undefined)}>Cancel</button>
              </div>}
            {f.done && <div><button className="btn sm" onClick={() => set(p.key, undefined)}>Done</button></div>}
          </div>}
        </div>;
      })}
    </div>
  );
}
