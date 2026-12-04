// Project skills (0.18.0): the skills each repository in Projects carries, shown like the armory skills - one map per
// project - and opened in the same kind of dialog. The checkout on each machine is the source; Longhall compares the
// copies, edits SKILL.md on one machine and copies the skill's directory to the others without git (the change then
// shows in git status there), or commits only that skill on one machine.
// 0.18.2: per tool - every machine has three columns: Claude Code (.claude/skills), Codex and Antigravity (both read
// .agents/skills; Antigravity also the folders in .agents/skills.json). Fill the gaps (copy + link), a separate Codex /
// Antigravity version, copy to another project, move into a library (a personal or team armory).
import React, { useMemo, useRef, useState } from 'react';
import { Plus, Copy, GitCommitHorizontal, Trash2, Link2, Wand2, FolderInput, Library, ArrowRightLeft, Check, CircleDashed, Unlink, PencilLine, ArrowUpRight } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { cls } from '../../util';
import { confirmDialog, Modal } from '../Dialog';
import { useApi, Loading, ErrBox, Seg } from './common';
import { Glyph } from './Rules';
import {
  TOOLS, DIR_PATH, DIR_LABEL, NA, cellState, copyOf, fillPlan, folderLinked, gapCount, readyOn, referenceHash, stepText,
  type Dir, type PProject, type PSOverview, type Step, type CellState,
} from '../../projskills';

export type { PSOverview } from '../../projskills';
export interface LibraryRef { name: string; kind: 'personal' | 'team'; skills: string[] }

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GIT: Record<string, { label: string; title: string; mark: boolean }> = {
  clean: { label: 'committed', title: 'The same as the last commit', mark: false },
  modified: { label: 'not committed', title: 'Changed since the last commit (git status)', mark: true },
  untracked: { label: 'new, not committed', title: 'Not in git yet (untracked)', mark: true },
  ignored: { label: 'ignored by git', title: '.gitignore excludes it: only Longhall copies carry it', mark: false },
  'no-git': { label: 'no git', title: 'git could not read the checkout', mark: false },
};
const enc = encodeURIComponent;

/** Runs a fill plan step by step (copies and links); returns what went wrong. */
async function runSteps(p: PProject, steps: Step[]): Promise<string[]> {
  const bad: string[] = [];
  for (const s of steps) {
    try {
      if (s.kind === 'link') {
        const r = await api<any>('/api/armory/project-skills/link', { body: { project: p.id, skill: s.skill, nodes: [s.node] } });
        for (const x of r.results) if (!x.ok) bad.push(`${x.node}: ${x.error}`);
      } else {
        const r = await api<any>('/api/armory/project-skills/copy', { body: { project: p.id, skill: s.skill, from: s.from, fromDir: s.fromDir, targets: [{ node: s.node, dir: s.dir }] } });
        for (const x of r.results) if (!x.ok) bad.push(`${x.node}: ${x.error}`);
      }
    } catch (e: any) { bad.push(`${stepText(s)}: ${e.message}`); }
  }
  return bad;
}

/** Asks with the plan written out, then runs it. */
async function fill(p: PProject, steps: Step[], what: string, done: () => void) {
  if (!steps.length) { toast('Nothing to fill: every machine with a checkout has it for every tool', 'ok'); return; }
  const c = await confirmDialog({
    title: `Fill the gaps of ${what}?`, confirmLabel: `Fill (${steps.length} step${steps.length > 1 ? 's' : ''})`,
    body: <><div style={{ marginBottom: 6 }}>Longhall writes straight into the checkouts (git status shows it there, nothing is committed):</div>
      <ul className="ps-plan">{steps.map((s, i) => <li key={i}>{s.kind === 'link' ? <Link2 size={12} /> : <Copy size={12} />}<span className="mono">{s.skill}</span><span>{stepText(s)}</span></li>)}</ul>
      <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>A link makes Codex and Antigravity read the Claude Code copy: one version to edit. Copies that differ stay as they are: open the skill to choose a version.</div></>,
  });
  if (!c.ok) return;
  const bad = await runSteps(p, steps);
  toast(bad.length ? `Filled with errors: ${bad.join('; ')}` : `Filled the gaps in ${p.name} (${steps.length} step${steps.length > 1 ? 's' : ''})`, bad.length ? 'error' : 'ok', bad.length ? 12000 : undefined);
  done();
}

function CellMark({ c }: { c: CellState }) {
  switch (c.k) {
    case 'same': return <Glyph k="full" />;
    case 'linked': return <span className="ps-g ps-linked" aria-label="linked to Claude"><Link2 size={14} strokeWidth={2.4} /></span>;
    case 'via': return <span className="ps-g ps-via" aria-label="through skills.json"><ArrowUpRight size={14} strokeWidth={2.2} /></span>;
    case 'own': return <span className="ps-g ps-own" aria-label="own version"><Check size={15} strokeWidth={3} /></span>;
    case 'differs': return <span className="loose-tag">differs</span>;
    case 'missing': return <span className="ps-g ps-gap" aria-label="gap"><CircleDashed size={14} /></span>;
    default: return <span className="cov c-na" />;
  }
}

type DlgTab = 'where' | 'project' | 'library';
interface DlgState { project: string; skill: string | null; node: string; dir: Dir; tab?: DlgTab }

export function ProjectSkills({ ps, libraries = [], onChanged }: { ps: { data: PSOverview | null; loading: boolean; err: string | null; reload: (refresh?: boolean) => void }; libraries?: LibraryRef[]; onChanged?: () => void }) {
  const [dlg, setDlg] = useState<DlgState | null>(null);
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const tipOn = (text: string) => ({ onMouseEnter: (e: React.MouseEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); setTip({ text, x: b.left + b.width / 2, y: b.bottom + 6 }); }, onMouseLeave: () => setTip(null) });
  const d = ps.data;
  const machines = (d?.machines || []).map(m => m.name);
  const withSkills = (d?.projects || []).filter(p => p.skills.length);
  const without = (d?.projects || []).filter(p => !p.skills.length && machines.some(m => p.cells[m]?.state === 'ok'));
  const cur = dlg && d?.projects.find(p => p.id === dlg.project);
  const reload = () => { ps.reload(true); onChanged?.(); };
  const open = (p: PProject, skill: string | null, node?: string, dir: Dir = 'claude', tab?: DlgTab) => {
    const n = node && p.cells[node]?.state === 'ok' ? node : skill ? machines.find(m => copyOf(p, m, 'claude', skill) || copyOf(p, m, 'agents', skill)) || machines[0] : readyOn(p, machines)[0] || machines[0];
    const dd: Dir = skill && !copyOf(p, n, dir, skill) ? (copyOf(p, n, 'claude', skill) ? 'claude' : 'agents') : dir;
    setDlg({ project: p.id, skill, node: n, dir: dd, tab });
  };

  return (
    <div className="ps" data-testid="project-skills">
      <div className="ps-head">
        <div className="ps-head-t">
          <h2>Project skills</h2>
          <p>Skills the repositories in <a className="linkish" href="#/projects">Projects</a> carry, per machine and per tool. Each checkout holds its own copy: fill the gaps, give Codex and Antigravity a link or their own version, copy a skill to another project, or move it up into a library.</p>
        </div>
        <button className="btn ghost sm" onClick={() => ps.reload(true)} disabled={ps.loading} title="Read the checkouts again">{ps.loading ? <span className="spinner" /> : 'Refresh'}</button>
      </div>
      <div className="ps-legend" data-testid="project-skills-legend">
        <span><Glyph k="full" /> in sync</span>
        <span><span className="ps-g ps-linked"><Link2 size={13} strokeWidth={2.4} /></span> linked to the Claude copy</span>
        <span><span className="ps-g ps-via"><ArrowUpRight size={13} /></span> through .agents/skills.json</span>
        <span><span className="ps-g ps-own"><Check size={13} strokeWidth={3} /></span> own version for Codex / Antigravity</span>
        <span><span className="loose-tag">differs</span> not the same as on the other machines</span>
        <span><span className="ps-g ps-gap"><CircleDashed size={13} /></span> gap</span>
        <span className="ps-paths"><b>Claude</b> .claude/skills · <b>Codex</b> and <b>Antigravity</b> .agents/skills</span>
      </div>
      <ErrBox err={ps.err} />
      {!d && ps.loading && <Loading text="Reading the skills of the project checkouts…" />}
      {withSkills.map(p => <ProjectMap key={p.id} p={p} machines={machines} tipOn={tipOn} open={open} onChanged={reload} libraries={libraries} />)}
      {tip && <div className="hover-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.text}</div>}
      {d && !withSkills.length && <div className="faint" style={{ fontSize: 12.5 }}>No project in Projects has skills yet.</div>}
      {without.length > 0 && <div className="ps-without faint" data-testid="project-skills-empty">Without skills: {without.map((p, i) => <React.Fragment key={p.id}>{i ? ', ' : ''}<button type="button" className="linkish" onClick={() => open(p, null)} title={`New skill in ${p.name}`}>{p.name}</button></React.Fragment>)}</div>}
      {dlg && cur && d && <ProjectSkillDialog key={`${dlg.project}/${dlg.skill}`} p={cur} all={d.projects} machines={machines} st={dlg} libraries={libraries}
        onClose={() => setDlg(null)} onCreated={(name, node) => setDlg({ project: dlg.project, skill: name, node, dir: 'claude' })} onChanged={reload} />}
    </div>
  );
}

function ProjectMap({ p, machines, tipOn, open, onChanged, libraries }: { p: PProject; machines: string[]; tipOn: (t: string) => any; open: (p: PProject, s: string | null, node?: string, dir?: Dir, tab?: DlgTab) => void; onChanged: () => void; libraries: LibraryRef[] }) {
  const ok = readyOn(p, machines);
  const [busy, setBusy] = useState<string | null>(null);
  const stats = useMemo(() => {
    let gaps = 0, differ = 0;
    for (const s of p.skills) {
      gaps += gapCount(p, s, machines);
      if (machines.some(m => TOOLS.some(t => cellState(p, s, m, t.id, machines).k === 'differs'))) differ++;
    }
    return { gaps, differ, plan: p.skills.flatMap(s => fillPlan(p, s, machines)) };
  }, [p, machines]);
  const doFill = async (steps: Step[], what: string, key: string) => { setBusy(key); try { await fill(p, steps, what, onChanged); } finally { setBusy(null); } };

  return (
    <div className="ps-card" data-testid="project-skills-map" data-project={p.id}>
      <div className="ps-card-head">
        <div className="ps-title">
          <b>{p.name}</b>
          <span className="ps-stats">
            <span>{p.skills.length} skill{p.skills.length === 1 ? '' : 's'}</span>
            {stats.gaps > 0 && <span className="ps-stat-gap">{stats.gaps} gap{stats.gaps === 1 ? '' : 's'}</span>}
            {stats.differ > 0 && <span className="ps-stat-diff">{stats.differ} not the same everywhere</span>}
            {!stats.gaps && !stats.differ && <span className="ps-stat-ok"><Check size={12} strokeWidth={3} /> everywhere, every tool</span>}
          </span>
        </div>
        <div className="ps-card-act">
          {stats.plan.length > 0 && <button type="button" className="btn sm" onClick={() => doFill(stats.plan, `every skill in ${p.name}`, 'all')} disabled={!!busy} data-testid="project-skills-fill-all" title="Copy what is missing and link Codex / Antigravity to the Claude copies">{busy === 'all' ? <span className="spinner" /> : <Wand2 size={13} />} Fill all gaps</button>}
          <button type="button" className="btn sm primary" onClick={() => open(p, null)} disabled={!ok.length} data-testid="project-skill-new"><Plus size={13} /> New skill</button>
        </div>
      </div>
      <div className="rmap-wrap ps-map">
        <table className="rmap">
          <thead>
            <tr><th rowSpan={2} className="rmap-layer ps-h">Skill</th>
              {machines.map(m => { const c = p.cells[m]; return <th key={m} colSpan={TOOLS.length} className="rmap-node ps-node" data-node={m}>{m}<span className={cls('ps-node-path', c?.state !== 'ok' && 'off')}>{c?.state === 'ok' ? c.path : NA[c?.state || 'missing'] || c?.state}</span></th>; })}
              <th rowSpan={2} className="ps-act-h"><span className="sr-only">Actions</span></th></tr>
            <tr>{machines.flatMap(m => TOOLS.map((t, i) => <th key={`${m}/${t.id}`} className={cls('rmap-tool', i === 0 && 'first')} data-node={m} data-tool={t.id} {...tipOn(`${t.label} on ${m}: ${DIR_PATH[t.dir]}${t.id === 'antigravity' ? ' (and the folders in .agents/skills.json)' : ''}`)}><span className={`ps-tool ps-t-${t.id}`}>{t.short}</span></th>))}</tr>
          </thead>
          <tbody>
            {p.skills.map(s => {
              const desc = machines.map(m => copyOf(p, m, 'claude', s)?.description || copyOf(p, m, 'agents', s)?.description).find(Boolean);
              const plan = fillPlan(p, s, machines);
              return <tr key={s} className="rmap-row" data-testid="project-skill-row" data-skill={s} onClick={() => open(p, s)}>
                <td className="rmap-layer"><span className="mono">{s}</span><span className="rmap-sub sk-desc">{desc}</span></td>
                {machines.flatMap(m => TOOLS.map((t, i) => {
                  const c = cellState(p, s, m, t.id, machines);
                  return <td key={`${m}/${t.id}`} className={cls('rmap-cell', i === 0 && 'first', `ps-c-${c.k}`)} data-node={m} data-tool={t.id} data-state={c.k} {...tipOn(c.title)}
                    onClick={e => { e.stopPropagation(); open(p, s, m, t.dir, 'where'); }}>
                    <CellMark c={c} />
                    {c.git && GIT[c.git]?.mark && c.k !== 'linked' && <span className="ps-git" aria-label={GIT[c.git].label}>●</span>}
                  </td>;
                }))}
                <td className="ps-act" onClick={e => e.stopPropagation()}>
                  {plan.length > 0 && <button type="button" className="ps-fill" onClick={() => doFill(plan, s, s)} disabled={!!busy} data-testid="project-skill-fill" title={plan.map(stepText).join('\n')}>{busy === s ? <span className="spinner" /> : <Wand2 size={12} />} Fill {plan.length}</button>}
                  <button type="button" className="ps-ib" onClick={() => open(p, s, undefined, 'claude', 'project')} title="Copy to another project" data-testid="project-skill-to-project"><FolderInput size={14} /></button>
                  {libraries.length > 0 && <button type="button" className="ps-ib" onClick={() => open(p, s, undefined, 'claude', 'library')} title="Move into a library (personal or team)" data-testid="project-skill-to-library"><Library size={14} /></button>}
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const TEMPLATE = (name: string) => `---\nname: ${name}\ndescription: What the skill does and when to use it.\n---\n\n# ${name}\n\n`;

function ProjectSkillDialog({ p, all, machines, st, libraries, onClose, onCreated, onChanged }: { p: PProject; all: PProject[]; machines: string[]; st: DlgState; libraries: LibraryRef[]; onClose: () => void; onCreated: (name: string, node: string) => void; onChanged: () => void }) {
  const skill = st.skill;
  const creating = skill === null;
  const ok = readyOn(p, machines);
  const has = (m: string, d: Dir) => !!(skill && copyOf(p, m, d, skill));
  const [node, setNode] = useState(st.node);
  const [dir, setDir] = useState<Dir>(st.dir);
  const [tab, setTab] = useState<DlgTab>(st.tab || 'where');
  const [name, setName] = useState('');
  const [linkNew, setLinkNew] = useState(true);
  const cur = skill ? copyOf(p, node, dir, skill) : null;
  const linked = cur?.link === 'claude';
  const f = useApi<any>(creating || !cur || linked ? null : `/api/armory/project-skills/skill?project=${enc(p.id)}&node=${enc(node)}&skill=${enc(skill!)}${dir === 'agents' ? '&dir=agents' : ''}`, [p.id, node, dir, skill, cur?.hash]);
  const text: string = creating ? TEMPLATE(name || 'my-skill') : (f.data?.files || []).find((x: any) => x.path === 'SKILL.md')?.content ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const changed = draft !== null && draft !== text;
  // after a save, copy to the same folder on the machines that have a checkout (all by default, so the copies stay the same)
  const [to, setTo] = useState<string[]>(() => ok.filter(m => m !== st.node));
  const [busy, setBusy] = useState<string | null>(null);
  const closing = useRef(false);

  const close = async () => {
    if (closing.current) return;
    if (changed || (creating && name)) {
      closing.current = true;
      const c = await confirmDialog({ title: creating ? 'Discard the new skill?' : 'Discard the changes to SKILL.md?', body: 'Nothing is saved on the machines.', confirmLabel: 'Discard', danger: true });
      closing.current = false;
      if (!c.ok) return;
    }
    onClose();
  };
  const guard = () => { if (changed) { toast('Save or revert the edit first', 'error'); return false; } return true; };
  const show = (m: string, d: Dir) => { if (guard()) { setNode(m); setDir(d); setDraft(null); } };
  const run = async (key: string, fn: () => Promise<void>) => { setBusy(key); try { await fn(); } catch (e: any) { toast(e.message, 'error', 9000); } finally { setBusy(null); } };
  const readyDir = (d: Dir) => readyOn(p, machines, d);
  const others = (src: string) => to.filter(m => m !== src && readyDir(dir).includes(m));
  const copied = (r: any) => (r?.results || []).map((x: any) => x.ok ? `${x.node}${x.dir && x.dir !== 'claude' ? ` (${DIR_LABEL[x.dir as Dir]})` : ''} ✓` : `${x.node}: ${x.error}`).join(', ');
  const dirQ = (d: Dir) => d === 'agents' ? { dir: 'agents' } : {};

  const save = () => run('save', async () => {
    const targets = others(node);
    const r = await api('/api/armory/project-skills/save', { body: { project: p.id, node, skill, content: draft, expectHash: f.data?.hash, to: targets, ...dirQ(dir) } });
    const bad = (r.copies?.results || []).filter((x: any) => !x.ok);
    toast(`Saved ${skill} (${DIR_LABEL[dir]}) on ${node}${targets.length ? ` and copied to ${copied(r.copies)}` : ''}`, bad.length ? 'error' : 'ok', bad.length ? 9000 : undefined);
    setDraft(null); f.reload(); onChanged();
  });
  const create = () => run('save', async () => {
    if (!NAME.test(name)) throw new Error('Name: letters, digits, dot, dash and underscore (a folder name)');
    const targets = others(node);
    const r = await api('/api/armory/project-skills/save', { body: { project: p.id, node, skill: name, content: draft ?? text, expectHash: '', to: targets } });
    let note = '';
    if (linkNew) {
      const ln = [node, ...targets].filter(m => p.cells[m]?.agents && !folderLinked(p, m));
      if (ln.length) { const l = await api<any>('/api/armory/project-skills/link', { body: { project: p.id, skill: name, nodes: ln } }); note = `, linked for Codex & Antigravity on ${l.results.filter((x: any) => x.ok).map((x: any) => x.node).join(', ') || 'none'}`; }
    }
    toast(`Created ${name} in ${p.name} on ${node}${targets.length ? `, copied to ${copied(r.copies)}` : ''}${note}`, 'ok');
    onChanged(); onCreated(name, node);
  });
  const copyTo = (targets: { node: string; dir: Dir; project?: string; name?: string }[], label: string) => run(`copy:${label}`, async () => {
    const r = await api('/api/armory/project-skills/copy', { body: { project: p.id, skill, from: node, fromDir: dir, targets } });
    const bad = r.results.filter((x: any) => !x.ok);
    toast(`Copied ${skill} from ${node} (${DIR_LABEL[dir]}): ${copied(r)}`, bad.length ? 'error' : 'ok', bad.length ? 9000 : undefined);
    onChanged();
  });
  const link = (ms: string[]) => run(`link:${ms.join(',')}`, async () => {
    const r = await api<any>('/api/armory/project-skills/link', { body: { project: p.id, skill, nodes: ms } });
    const bad = r.results.filter((x: any) => !x.ok);
    toast(bad.length ? `Not linked: ${bad.map((x: any) => `${x.node}: ${x.error}`).join('; ')}` : `Codex & Antigravity now read the Claude copy of ${skill} on ${ms.join(', ')}`, bad.length ? 'error' : 'ok', bad.length ? 9000 : undefined);
    onChanged();
  });
  const remove = (m: string, d: Dir) => run(`rm:${m}:${d}`, async () => {
    const isLink = copyOf(p, m, d, skill!)?.link === 'claude';
    const c = await confirmDialog({ title: `Remove ${skill} for ${DIR_LABEL[d]} on ${m}?`, danger: true, confirmLabel: 'Remove',
      body: isLink ? <>Only the link <code>{p.cells[m]?.path}/{DIR_PATH[d]}/{skill}</code> goes; the Claude Code copy stays. Codex and Antigravity on {m} then no longer see the skill (unless .agents/skills.json lists .claude/skills).</>
        : <><code>{p.cells[m]?.path}/{DIR_PATH[d]}/{skill}</code> on {m} moves into the backups there (<code>~/.local/state/longhall/armory/backups/</code>). The other copies stay; if the skill is in git, the removal shows in git status on {m}.</> });
    if (!c.ok) return;
    const r = await api('/api/armory/project-skills/remove', { body: { project: p.id, skill, node: m, confirm: true, ...dirQ(d) } });
    toast(`Removed ${skill} (${DIR_LABEL[d]}) from ${m}${r.backup ? ` (backup ${r.backup})` : ''}`, 'ok');
    if (m === node && d === dir) {
      const next = machines.flatMap(x => (['claude', 'agents'] as Dir[]).map(dd => [x, dd] as const)).find(([x, dd]) => !(x === m && dd === d) && has(x, dd));
      if (next) { setNode(next[0]); setDir(next[1]); } else { onChanged(); onClose(); return; }
    }
    onChanged();
  });
  const commit = (m: string, d: Dir) => run(`git:${m}:${d}`, async () => {
    const c = await confirmDialog({ title: `Commit ${skill} on ${m}?`, confirmLabel: 'Commit', input: { initial: `Skill ${skill}${d === 'agents' ? ' (Codex, Antigravity)' : ''}`, placeholder: 'Commit message' }, body: <>Commits only <code>{DIR_PATH[d]}/{skill}</code> in <code>{p.cells[m]?.path}</code> on {m}; anything else staged there stays as it is. Nothing is pushed: push from {m}, then pull on the other machines (or copy the skill to them here).</> });
    if (!c.ok) return;
    const r = await api('/api/armory/project-skills/commit', { body: { project: p.id, skill, node: m, message: c.value, ...dirQ(d) } });
    toast(r.committed ? `Committed ${skill} on ${m} (${r.branch} ${r.head})` : `Nothing to commit on ${m}`, 'ok');
    onChanged();
  });

  const plan = skill ? fillPlan(p, skill, machines) : [];
  const behind = (d: Dir) => readyDir(d).filter(m => !(m === node && d === dir) && d === dir && skill && copyOf(p, m, d, skill) && copyOf(p, m, d, skill)!.link !== 'claude' && cur && copyOf(p, m, d, skill)!.hash !== cur.hash);
  const differing = behind(dir);

  return (
    <Modal wide cls="sk-modal ps-modal" onClose={close} title={<span className="sk-mtitle">{creating ? 'New project skill' : <span className="mono">{skill}</span>}<span className="chip">project {p.name}</span></span>}>
      <div className="wb sk-dlg" data-testid="project-skill-dialog">
        <div className="wb-grid" style={creating ? { gridTemplateColumns: '1fr' } : undefined}>
          <div className="wb-col">
            {creating ? <>
              <div className="wb-k">Name · the folder in .claude/skills</div>
              <input className="input mono" autoFocus value={name} onChange={e => setName(e.target.value.trim())} placeholder="my-skill" data-testid="project-skill-name" style={{ marginBottom: 10 }} />
              <div className="wb-k">Create on</div>
              <Seg value={node} options={ok.map(m => ({ v: m, label: m }))} onChange={setNode} />
            </> : <>
              <div className="wb-k">The copy you see and edit</div>
              <div className="ps-pick">
                <Seg value={node} options={machines.map(m => ({ v: m, label: m, disabled: !has(m, 'claude') && !has(m, 'agents'), title: p.cells[m]?.path || '' }))} onChange={v => { if (guard()) { setNode(v); if (!has(v, dir)) setDir(has(v, 'claude') ? 'claude' : 'agents'); setDraft(null); } }} />
                <Seg value={dir} testid="project-skill-dir" options={(['claude', 'agents'] as Dir[]).map(d => ({ v: d, label: DIR_LABEL[d], disabled: !has(node, d), title: `${DIR_PATH[d]}${has(node, d) ? '' : ` - ${skill} is not there on ${node}`}` }))} onChange={v => { if (guard()) { setDir(v); setDraft(null); } }} />
              </div>
            </>}
            <div className="faint mono" style={{ fontSize: 11.5, margin: '8px 0 4px' }}>{p.cells[node]?.path}/{DIR_PATH[creating ? 'claude' : dir]}/{creating ? name || '…' : skill}/SKILL.md{f.data?.files?.length > 1 ? ` · ${f.data.files.length} files: ${f.data.files.map((x: any) => x.path).join(', ')}` : ''}</div>
            {linked ? <div className="ps-linked-box" data-testid="project-skill-linked">
                <Link2 size={18} />
                <div><b>Codex and Antigravity read the Claude Code copy here</b>
                  <div className="faint">{folderLinked(p, node) ? <>The whole {DIR_PATH.agents} on {node} is a link to {DIR_PATH.claude}: Codex and Antigravity read every Claude Code skill of this project. Edit the Claude copy.</> : <>{DIR_PATH.agents}/{skill} on {node} is a link to {DIR_PATH.claude}/{skill}: one version for every tool. Edit the Claude copy, or give Codex and Antigravity their own version (a copy that replaces the link).</>}</div>
                  <div className="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    <button className="btn sm primary" onClick={() => show(node, 'claude')}><PencilLine size={13} /> Edit the Claude copy</button>
                    {!folderLinked(p, node) && <button className="btn sm" disabled={!!busy} onClick={() => run('own', async () => { const r = await api('/api/armory/project-skills/copy', { body: { project: p.id, skill, from: node, fromDir: 'claude', targets: [{ node, dir: 'agents' }] } }); toast(r.results[0]?.ok ? `Codex & Antigravity have their own copy of ${skill} on ${node}` : r.results[0]?.error, r.results[0]?.ok ? 'ok' : 'error'); onChanged(); })} data-testid="project-skill-own"><Unlink size={13} /> Own version for Codex & Antigravity</button>}
                  </div></div>
              </div>
              : !creating && f.loading && !f.data ? <Loading text="Reading SKILL.md…" /> : f.err ? <ErrBox err={f.err} />
              : <textarea className="input mono layer-text sk-edit" value={draft ?? text} onChange={e => setDraft(e.target.value)} spellCheck={false} data-testid="project-skill-text" />}
            {!linked && (creating ? ok : readyDir(dir)).length > 1 && <div className="ps-to">
              <span className="faint">{creating ? 'Also create on' : `After saving, copy to ${DIR_LABEL[dir]} on`}</span>
              {(creating ? ok : readyDir(dir)).filter(m => m !== node).map(m => <label key={m} className={cls('sk-tool-tg', to.includes(m) && 'on')}><input type="checkbox" checked={to.includes(m)} onChange={e => setTo(t => e.target.checked ? [...t, m] : t.filter(x => x !== m))} /> {m}</label>)}
            </div>}
            {creating && <label className={cls('sk-tool-tg ps-linknew', linkNew && 'on')} data-testid="project-skill-link-new"><input type="checkbox" checked={linkNew} onChange={e => setLinkNew(e.target.checked)} /> <Link2 size={12} /> Also for Codex & Antigravity (a link in .agents/skills)</label>}
            {!linked && <div className="row" style={{ gap: 8, marginTop: 10, justifyContent: 'flex-end' }}>
              {changed && !creating && <button className="btn sm ghost" onClick={() => setDraft(null)}>Revert</button>}
              {creating ? <button className="btn sm primary" onClick={create} disabled={!!busy || !name} data-testid="project-skill-create">{busy === 'save' && <span className="spinner" />} Create on {node}{others(node).length ? ` + ${others(node).length}` : ''}</button>
                : <button className="btn sm primary" onClick={save} disabled={!!busy || !changed} data-testid="project-skill-save">{busy === 'save' && <span className="spinner" />} Save on {node}{others(node).length ? ` + copy to ${others(node).length}` : ''}</button>}
            </div>}
          </div>
          {!creating && <div className="wb-col ps-side">
            <div className="ps-tabs" role="tablist">
              {([['where', 'Machines & tools', ArrowRightLeft], ['project', 'Copy to project', FolderInput], ['library', 'Library', Library]] as const).map(([id, label, Ic]) =>
                <button key={id} role="tab" aria-selected={tab === id} className={cls('ps-tab', tab === id && 'cur')} onClick={() => setTab(id)} data-tab={id} disabled={id === 'library' && !libraries.length}><Ic size={13} /> {label}</button>)}
            </div>
            {tab === 'where' && <div data-testid="project-skill-where">
              {(plan.length > 0 || differing.length > 0) && <div className="ps-quick">
                {plan.length > 0 && <button className="btn sm primary" onClick={() => run('fill', async () => { await fill(p, plan, skill!, onChanged); })} disabled={!!busy} data-testid="project-skill-fill-dlg"><Wand2 size={13} /> Fill {plan.length} gap{plan.length > 1 ? 's' : ''}</button>}
                {differing.length > 0 && <button className="btn sm" onClick={() => copyTo(differing.map(m => ({ node: m, dir })), 'sync')} disabled={!!busy || changed} data-testid="project-skill-copy-all" title={`${DIR_LABEL[dir]} copies on ${differing.join(', ')} get ${node}'s version`}><Copy size={13} /> Sync {node}'s version to {differing.join(', ')}</button>}
              </div>}
              <div className="sk-nodes">{machines.map(m => {
                const c = p.cells[m];
                const okm = c?.state === 'ok';
                return <div key={m} className={cls('sk-node ps-mnode', m === node && 'cur')} data-node={m} data-testid="project-skill-node">
                  <div className="ps-mnode-h"><b>{m}</b> <span className="faint mono">{okm ? c.path : NA[c?.state || 'missing'] || c?.state}</span></div>
                  {okm && (['claude', 'agents'] as Dir[]).map(d => {
                    const s = copyOf(p, m, d, skill!);
                    const tools = TOOLS.filter(t => t.dir === d);
                    const states = tools.map(t => ({ t, c: cellState(p, skill!, m, t.id, machines) }));
                    const g = s ? GIT[s.git] || GIT.clean : null;
                    const isLink = s?.link === 'claude';
                    const viewing = m === node && d === dir;
                    const na = d === 'agents' && !c.agents;
                    const whole = d === 'agents' && folderLinked(p, m);
                    return <div key={d} className={cls('ps-trow', viewing && 'cur')} data-dir={d} data-state={states[0].c.k}>
                      <div className="ps-trow-l">
                        <span className="ps-trow-tools">{tools.map(t => <span key={t.id} className={`ps-tool ps-t-${t.id}`}>{t.short}</span>)}</span>
                        <span className="ps-trow-st">{states.map(({ t, c: cs }) => <span key={t.id} title={cs.title}><CellMark c={cs} /></span>)}
                          <span className="faint">{na ? 'agent too old for .agents/skills' : whole ? 'the whole .agents/skills is a link to .claude/skills' : !s ? (states.some(x => x.c.k === 'via') ? 'Antigravity through skills.json · Codex: gap' : 'not here') : isLink ? 'link to the Claude copy' : viewing ? 'shown on the left' : states[0].c.k === 'differs' ? 'differs from the other machines' : states[0].c.k === 'own' ? 'own version' : 'in sync'}</span>
                          {g && !isLink && <span className={cls('chip', g.mark && 'ps-dirty')} title={g.title}>{g.label}</span>}</span>
                      </div>
                      {!na && !whole && <div className="ps-trow-a">
                        {s && !viewing && <button className="btn sm ghost" onClick={() => show(m, isLink ? 'claude' : d)}>Show</button>}
                        {d === 'agents' && !isLink && copyOf(p, m, 'claude', skill!) && <button className="btn sm" onClick={() => link([m])} disabled={!!busy} data-testid="project-skill-link" title={s ? 'Replace this copy with a link to the Claude copy (the copy goes into the backups)' : 'Codex and Antigravity read the Claude copy'}>{busy === `link:${m}` ? <span className="spinner" /> : <Link2 size={13} />} {s ? 'Link instead' : 'Link to Claude'}</button>}
                        {cur && !viewing && (!s || (!isLink && s.hash !== cur.hash)) && <button className="btn sm" onClick={() => copyTo([{ node: m, dir: d }], `${m}:${d}`)} disabled={!!busy || changed} data-testid="project-skill-copy" title={`Write ${node}'s ${DIR_LABEL[dir]} copy here`}>{busy === `copy:${m}:${d}` ? <span className="spinner" /> : <Copy size={13} />} Copy from {node}{d !== dir ? ` (${dir === 'claude' ? 'Claude' : 'Codex'})` : ''}</button>}
                        {g?.mark && !isLink && <button className="btn sm ghost" onClick={() => commit(m, d)} disabled={!!busy} data-testid="project-skill-commit"><GitCommitHorizontal size={13} /> Commit…</button>}
                        {s && <button className="btn sm ghost danger" onClick={() => remove(m, d)} disabled={!!busy} data-testid="project-skill-remove" title={isLink ? 'Remove the link' : 'Remove (a backup stays on the machine)'}><Trash2 size={13} /></button>}
                      </div>}
                    </div>;
                  })}
                </div>;
              })}</div>
              <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>Copying writes the folder straight into the checkouts (a backup of what was there stays on that machine). To carry it through git instead: Commit on one machine, push there, pull on the others.</div>
            </div>}
            {tab === 'project' && cur && <CopyToProject p={p} all={all} machines={machines} skill={skill!} node={node} dir={dir} busy={!!busy} run={run} onChanged={onChanged} />}
            {tab === 'library' && cur && <ToLibrary p={p} machines={machines} skill={skill!} node={node} dir={dir} libraries={libraries} busy={!!busy} run={run} onChanged={onChanged} onDone={onClose} />}
            {(tab === 'project' || tab === 'library') && !cur && <div className="faint">Pick a copy on the left first.</div>}
          </div>}
        </div>
      </div>
    </Modal>
  );
}

type Run = (key: string, fn: () => Promise<void>) => Promise<void>;

function CopyToProject({ p, all, machines, skill, node, dir, busy, run, onChanged }: { p: PProject; all: PProject[]; machines: string[]; skill: string; node: string; dir: Dir; busy: boolean; run: Run; onChanged: () => void }) {
  const targets = all.filter(x => x.id !== p.id && readyOn(x, machines).length);
  const [tid, setTid] = useState(targets[0]?.id || '');
  const t = targets.find(x => x.id === tid) || null;
  const [as, setAs] = useState(skill);
  const ready = t ? readyOn(t, machines) : [];
  const [ms, setMs] = useState<string[] | null>(null);
  const picked = (ms ?? ready).filter(m => ready.includes(m));
  const [agents, setAgents] = useState<'link' | 'copy' | 'none'>('link');
  const valid = NAME.test(as);
  const exists = t ? picked.filter(m => copyOf(t, m, 'claude', as) || copyOf(t, m, 'agents', as)) : [];
  const go = () => run('toproject', async () => {
    if (!t) return;
    const tg = picked.flatMap(m => [{ node: m, project: t.id, dir: 'claude' as Dir, name: as }, ...(agents === 'copy' && t.cells[m]?.agents && !folderLinked(t, m) ? [{ node: m, project: t.id, dir: 'agents' as Dir, name: as }] : [])]);
    const r = await api<any>('/api/armory/project-skills/copy', { body: { project: p.id, skill, from: node, fromDir: dir, targets: tg } });
    const bad = r.results.filter((x: any) => !x.ok).map((x: any) => `${x.node}: ${x.error}`);
    if (agents === 'link') {
      const ln = picked.filter(m => t.cells[m]?.agents && !folderLinked(t, m) && r.results.some((x: any) => x.ok && x.node === m && x.dir === 'claude'));
      if (ln.length) { const l = await api<any>('/api/armory/project-skills/link', { body: { project: t.id, skill: as, nodes: ln } }); bad.push(...l.results.filter((x: any) => !x.ok).map((x: any) => `${x.node}: ${x.error}`)); }
    }
    toast(bad.length ? `Copied with errors: ${bad.join('; ')}` : `Copied ${skill} to ${t.name} as ${as} on ${picked.join(', ')}`, bad.length ? 'error' : 'ok', bad.length ? 12000 : undefined);
    onChanged();
  });
  if (!targets.length) return <div className="faint">No other project in Projects has a checkout on a machine that is online.</div>;
  return (
    <div className="ps-form" data-testid="project-skill-copy-project">
      <p className="ps-form-lead">Copies the version shown on the left ({node}, {DIR_LABEL[dir]}) into another repository. It shows there in git status; nothing is committed.</p>
      <label className="ps-field"><span>Project</span>
        <select className="input" value={tid} onChange={e => { setTid(e.target.value); setMs(null); }} data-testid="project-skill-target">{targets.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
      <label className="ps-field"><span>Name there</span>
        <input className={cls('input mono', !valid && 'bad')} value={as} onChange={e => setAs(e.target.value.trim())} data-testid="project-skill-target-name" /></label>
      <div className="ps-field"><span>On</span>
        <div className="ps-chips">{ready.map(m => <label key={m} className={cls('sk-tool-tg', picked.includes(m) && 'on')}><input type="checkbox" checked={picked.includes(m)} onChange={e => setMs(e.target.checked ? [...picked, m] : picked.filter(x => x !== m))} /> {m} <span className="faint mono">{t?.cells[m]?.path}</span></label>)}</div></div>
      <div className="ps-field"><span>Codex & Antigravity</span>
        <Seg value={agents} options={[{ v: 'link', label: 'Link to the Claude copy' }, { v: 'copy', label: 'Own copy' }, { v: 'none', label: 'Claude only' }]} onChange={setAgents} testid="project-skill-target-agents" /></div>
      {exists.length > 0 && <div className="ps-warn">{t?.name} already has <span className="mono">{as}</span> on {exists.join(', ')}: that copy is replaced (a backup stays on the machine).</div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn sm primary" onClick={go} disabled={busy || !t || !picked.length || !valid} data-testid="project-skill-copy-project-go"><FolderInput size={13} /> Copy to {t?.name}{picked.length ? ` on ${picked.length} machine${picked.length > 1 ? 's' : ''}` : ''}</button>
      </div>
    </div>
  );
}

function ToLibrary({ p, machines, skill, node, dir, libraries, busy, run, onChanged, onDone }: { p: PProject; machines: string[]; skill: string; node: string; dir: Dir; libraries: LibraryRef[]; busy: boolean; run: Run; onChanged: () => void; onDone: () => void }) {
  const [lib, setLib] = useState(libraries[0]?.name || '');
  const L = libraries.find(x => x.name === lib) || null;
  const [as, setAs] = useState(skill);
  const [mode, setMode] = useState<'move' | 'copy'>('move');
  const copies = machines.flatMap(m => (['claude', 'agents'] as Dir[]).filter(d => copyOf(p, m, d, skill) && !(d === 'agents' && folderLinked(p, m))).map(d => ({ node: m, dir: d })));
  const exists = !!L?.skills.includes(as);
  const [replace, setReplace] = useState(false);
  const valid = NAME.test(as);
  const ref = referenceHash(p, skill, machines, 'claude');
  const odd = copies.filter(c => c.dir === 'claude' && copyOf(p, c.node, 'claude', skill)?.hash !== ref).map(c => c.node);
  const go = () => run('library', async () => {
    const r = await api<any>('/api/armory/project-skills/promote', { body: { project: p.id, node, dir, skill, armory: lib, name: as, replace: exists && replace, remove: mode === 'move' ? copies : [] } });
    const bad = (r.removed || []).filter((x: any) => !x.ok);
    toast(`${mode === 'move' ? 'Moved' : 'Copied'} ${skill} into the library ${lib}${bad.length ? ` (not removed from: ${bad.map((x: any) => `${x.node}: ${x.error}`).join('; ')})` : ''}. ${L?.kind === 'personal' ? 'Deploy (Armory > Deploy) delivers it to the machines.' : 'The team plugin carries it after a deploy.'}`, bad.length ? 'error' : 'ok', 12000);
    onChanged(); onDone();
  });
  return (
    <div className="ps-form" data-testid="project-skill-library">
      <p className="ps-form-lead">A library skill lives in an armory and Longhall delivers it to every tool on the machines: no longer tied to this repository. The version shown on the left ({node}, {DIR_LABEL[dir]}) goes in.</p>
      <div className="ps-libs" role="radiogroup" aria-label="Library">
        {libraries.map(l => <label key={l.name} className={cls('ps-lib', lib === l.name && 'cur')} data-testid={`library-${l.name}`}>
          <input type="radio" name="lib" checked={lib === l.name} onChange={() => setLib(l.name)} />
          <span className="ps-lib-ico"><Library size={16} /></span>
          <span className="ps-lib-t"><b>{l.name}</b><span className="faint">{l.kind === 'team' ? 'Team library: a plugin for the sessions in the team\'s project folders' : 'Your library: ~/.claude/skills, ~/.codex/skills and Antigravity on your machines, after Deploy'}</span></span>
          <span className={cls('chip', l.kind === 'team' && 'team')}>{l.kind}</span>
        </label>)}
      </div>
      <label className="ps-field"><span>Name in the library</span>
        <input className={cls('input mono', !valid && 'bad')} value={as} onChange={e => setAs(e.target.value.trim())} data-testid="project-skill-lib-name" /></label>
      {exists && <label className={cls('ps-warn ps-replace', replace && 'on')}><input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} data-testid="project-skill-lib-replace" /> {lib} already has <span className="mono">{as}</span>: replace it with this version</label>}
      <div className="ps-modes" role="radiogroup" aria-label="Move or copy">
        <label className={cls('ps-mode', mode === 'move' && 'cur')}><input type="radio" checked={mode === 'move'} onChange={() => setMode('move')} data-testid="project-skill-lib-move" />
          <span><b>Move</b><span className="faint">Then remove it from {p.name}: {copies.map(c => `${c.node} (${c.dir === 'claude' ? 'Claude' : 'Codex & Antigravity'})`).join(', ')}. Backups stay on the machines; git status there shows the removal.</span></span></label>
        <label className={cls('ps-mode', mode === 'copy' && 'cur')}><input type="radio" checked={mode === 'copy'} onChange={() => setMode('copy')} data-testid="project-skill-lib-copy" />
          <span><b>Copy</b><span className="faint">The project keeps its copies too (sessions in it then see the skill twice).</span></span></label>
      </div>
      {odd.length > 0 && <div className="ps-warn">The Claude copy on {odd.join(', ')} differs from the others: only the version on the left goes into the library{mode === 'move' ? ', the others are removed' : ''}.</div>}
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn sm primary" onClick={go} disabled={busy || !L || !valid || (exists && !replace)} data-testid="project-skill-lib-go"><Library size={13} /> {mode === 'move' ? 'Move' : 'Copy'} into {lib}</button>
      </div>
    </div>
  );
}
