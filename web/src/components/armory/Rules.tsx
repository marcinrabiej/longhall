// Armory > Rules (0.17.0). One page answers three questions in order:
//   1. Map: which layer goes into which rules file, on which machine, for which tool (and is it deployed there)
//   2. Layer: edit one layer and see live which tools get each of its sections
//   3. Built file: the file Longhall writes for one machine and tool, each line coloured by the layer it came from,
//      compared with the file on the machine now, with Enroll / Deploy
// The map is computed in the browser from the armories (armoryRules.ts mirrors the agent); the built file comes from
// the node's preview.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, CircleArrowUp, CircleHelp, FolderGit2, Info, Minus, Pencil, Plus, Save, UploadCloud, X } from 'lucide-react';
import { structuredPatch } from 'diff';
import { api } from '../../api';
import { toast } from '../../store';
import { cls } from '../../util';
import { useApi, Loading, Overview, ErrBox, Seg, toolsOf, ArmoryNode, ToolInfo, Loaded } from './common';
import { NodePreview, deployNodes } from './Preview';
import type { PendingDeploy } from './Proposals';
import {
  analyzeLayer, armoryReach, compositionOrder, coverage, isBlank, layerOrder, pathAppliesTo, provenance, scopeText, sectionLimit, wrapLines, changedLayers, newLineMarks,
  type ArmoryLite, type Coverage,
} from '../../armoryRules';

const SWATCHES = 6;
const fileName = (t: ToolInfo) => t.rulesFile.split('/').pop() || t.rulesFile;
const shortTool: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const toolShort = (t: ToolInfo) => shortTool[t.id] || t.label;

interface Detail extends ArmoryLite { error?: string; autoCommit?: boolean }
interface Row { key: string; armory: string; kind: 'personal' | 'team' | null; path: string; saved: string | null; text: string; color: number }
interface Target { node: string; tool: string }

/** All armory details at once (layers, mappings); reload after a save. */
export function useDetails(names: string[]) {
  const [data, setData] = useState<Record<string, Detail>>({});
  const [err, setErr] = useState<string | null>(null);
  const [ver, setVer] = useState(0);
  const key = names.join(',');
  useEffect(() => {
    let alive = true;
    Promise.all(names.map(n => api<Detail>(`/api/armory/armories/${encodeURIComponent(n)}`).then(d => [n, d] as const, e => [n, { name: n, kind: null, error: e.message } as Detail] as const)))
      .then(list => { if (alive) { setData(Object.fromEntries(list)); setErr(null); } }, e => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [key, ver]);
  // loading until every named armory has an answer (data or its own error)
  return { data, err, loading: !err && names.some(n => !(n in data)), reload: () => setVer(v => v + 1) };
}

/** Deploy previews of several nodes at once (0.17.0): the map marks changed layers, the built file reuses them. */
function usePreviews(names: string[], dep: string): Record<string, Loaded<any>> {
  const [st, setSt] = useState<Record<string, { data: any; err: string | null; loading: boolean }>>({});
  const [ver, setVer] = useState(0);
  const key = names.join(',');
  useEffect(() => {
    let alive = true;
    for (const n of names) {
      setSt(s => ({ ...s, [n]: { data: s[n]?.data ?? null, err: null, loading: true } }));
      api<any>(`/api/armory/nodes/${encodeURIComponent(n)}/preview`).then(
        d => { if (alive) setSt(s => ({ ...s, [n]: { data: d, err: null, loading: false } })); },
        e => { if (alive) setSt(s => ({ ...s, [n]: { data: s[n]?.data ?? null, err: e.message, loading: false } })); });
    }
    return () => { alive = false; };
  }, [key, dep, ver]);
  const reload = () => setVer(v => v + 1);
  return Object.fromEntries(names.map(n => [n, { data: st[n]?.data ?? null, err: st[n]?.err ?? null, loading: st[n]?.loading ?? true, reload }]));
}

export type TargetState = 'ok' | 'pending' | 'drift' | 'off' | 'unavailable' | 'empty';
const STATE_TEXT: Record<TargetState, string> = { ok: 'deployed', pending: 'to deploy', drift: 'edited by hand', off: 'not managed', unavailable: 'offline', empty: 'no rules' };
const STATE_HINT: Record<TargetState, string> = {
  ok: 'The file on the machine is what the armory builds.',
  pending: 'The armory changed since the last deploy, so the file on the machine is still the old version. Deploy writes the new one.',
  drift: 'Someone edited the file on the machine: accept it into the armory or overwrite it (Armory > Drift).',
  off: 'This tool is not enrolled on this machine: Longhall only shows what it would write.',
  unavailable: 'The machine is offline or its agent is too old.',
  empty: 'No layer has text for this tool here: Longhall writes no rules file.',
};

export function targetState(n: ArmoryNode, t: ToolInfo, pend: PendingDeploy | null, drift: any, empty: boolean): TargetState {
  if (!n.available) return 'unavailable';
  const enrolled = t.id === 'claude' ? n.enrolled : !!n.tools?.[t.id]?.enrolled;
  if (!enrolled) return 'off';
  const dn = (drift?.nodes || []).find((x: any) => x.node === n.name);
  if ((dn?.drift || []).some((x: any) => x.item === t.rulesItem)) return 'drift';
  const pn = (pend?.nodes || []).find(x => x.node === n.name);
  if ((pn?.items || []).some(x => x.item === t.rulesItem)) return 'pending';
  return empty ? 'empty' : 'ok';
}

export function RulesTab({ ov, onChanged, pend, openProposals }: { ov: Overview | null; onChanged: () => void; pend: PendingDeploy | null; openProposals: number }) {
  const tools = toolsOf(ov);
  const toolIds = tools.map(t => t.id);
  const label = (id: string) => tools.find(t => t.id === id)?.label || id;
  const nodes = ov?.nodes || [];
  const names = (ov?.armories || []).filter(a => !a.error).map(a => a.name);
  const det = useDetails(names);
  const drift = useApi<any>('/api/armory/drift');
  const prev = usePreviews(nodes.filter(n => n.available).map(n => n.name), `${pend?.at || ''}|${pend?.total ?? ''}`);
  // per node/tool: which layers the pending change (or a hand edit) touches in the built file
  const changes = useMemo(() => {
    const out: Record<string, ReturnType<typeof changedLayers>> = {};
    for (const n of nodes) for (const t of tools) {
      const d = prev[n.name]?.data; if (!d) continue;
      const ch = (d.changes || []).find((c: any) => c.item === t.rulesItem);
      if (!ch || ch.action === 'none' || !ch.diff) continue;
      out[`${n.name}/${t.id}`] = changedLayers(ch.diff, d.toolFiles?.[t.id]?.layers || [], ch.before);
    }
    return out;
  }, [prev, nodes, tools]);
  const armories = compositionOrder(names.map(n => det.data[n]).filter((d): d is Detail => !!d && !d.error));

  // texts being edited (key armory:path), new layers added from "Add a layer"
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [extra, setExtra] = useState<{ armory: string; path: string }[]>([]);
  const [filter, setFilter] = useState<string>('all');

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const a of armories) {
      const have = new Map((a.layers || []).filter(l => l.path.startsWith('rules/')).map(l => [l.path, l.content]));
      const paths = new Set<string>([...have.keys(), 'rules/common.md']);
      if (a.kind !== 'team') for (const n of nodes) paths.add(`rules/nodes/${n.name}.md`);
      for (const x of extra) if (x.armory === a.name) paths.add(x.path);
      for (const p of [...paths].sort((x, y) => layerOrder(x) - layerOrder(y) || x.localeCompare(y))) {
        const key = `${a.name}:${p}`;
        const saved = have.has(p) ? have.get(p)! : null;
        out.push({ key, armory: a.name, kind: a.kind, path: p, saved, text: drafts[key] ?? saved ?? '', color: out.length % SWATCHES });
      }
    }
    return out;
  }, [det.data, drafts, extra, nodes.length]);

  const [selKey, setSelKey] = useState<string>('');
  useEffect(() => {
    if (rows.length && !rows.some(r => r.key === selKey)) setSelKey((rows.find(r => r.kind === 'personal' && r.path === 'rules/common.md') || rows[0]).key);
  }, [rows.length]);
  const sel = rows.find(r => r.key === selKey) || null;

  const [target, setTarget] = useState<Target>({ node: '', tool: 'claude' });
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const tipOn = (text: string) => ({ onMouseEnter: (e: React.MouseEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); setTip({ text, x: b.left + b.width / 2, y: b.bottom + 6 }); }, onMouseLeave: () => setTip(null) });
  useEffect(() => { if (!target.node && nodes.length) setTarget(t => ({ ...t, node: (nodes.find(n => n.available) || nodes[0]).name })); }, [nodes.length]);

  const shown = filter === 'all' ? rows : rows.filter(r => r.armory === filter);
  const armoryOf = (r: Row) => armories.find(a => a.name === r.armory)!;

  /** One cell of the map: what this layer gives this tool on this node. */
  const cell = (r: Row, node: string, tool: string): { k: Coverage | 'na' | 'off' | 'dirs'; title: string; seen?: number; total?: number } => {
    if (!pathAppliesTo(r.path, node, tool)) return { k: 'na', title: `${r.path} is not a layer of ${node} / ${label(tool)}` };
    const reach = armoryReach(armoryOf(r), node, tool);
    if (reach === 'none') return { k: 'na', title: `armory ${r.armory} does not cover ${node}` };
    if (isBlank(r.text)) return { k: 'empty', title: `${r.path} is empty: it adds nothing` };
    if (reach === 'off') return { k: 'off', title: `layers of ${r.armory} are switched off for ${label(tool)} on ${node} (nodes/${node}.json)` };
    if (reach === 'dirs') return { k: 'dirs', title: `team ${r.armory}: rules go to the team plugin in the mapped project folders on ${node}, not to the user file` };
    const c = coverage(r.text, tool, toolIds);
    const t = c.cov === 'full' ? `all ${c.total} lines` : c.cov === 'part' ? `${c.seen} of ${c.total} lines (paragraphs for other tools left out)` : c.cov === 'none' ? 'nothing: every paragraph is for other tools' : 'empty layer';
    return { k: c.cov, title: `${label(tool)} on ${node} gets ${t}`, seen: c.seen, total: c.total };
  };
  const emptyTarget = (node: string, tool: string) => !rows.some(r => { const c = cell(r, node, tool); return c.k === 'full' || c.k === 'part'; });

  const save = async (r: Row) => {
    try {
      const res = await api(`/api/armory/armories/${encodeURIComponent(r.armory)}/file`, { body: { path: r.path, content: r.text } });
      toast(`Saved ${r.armory}:${r.path}${res.commit?.committed ? ` (committed ${res.commit.head})` : ''} - the machines change on deploy`, 'ok');
      setDrafts(d => { const n = { ...d }; delete n[r.key]; return n; });
      det.reload(); onChanged();
    } catch (e: any) { toast(e.message, 'error', 9000); }
  };

  // layers that can still be added (exceptions are optional: only when they exist or are added here)
  const addable = armories.filter(a => a.kind !== 'team').flatMap(a => [
    ...nodes.map(n => `rules/nodes/${n.name}.md`),
    ...tools.map(t => `rules/tools/${t.id}.md`),
    ...nodes.flatMap(n => tools.map(t => `rules/nodes/${n.name}/${t.id}.md`)),
  ].filter(p => !rows.some(r => r.armory === a.name && r.path === p)).map(p => ({ armory: a.name, path: p })));

  const nodeOf = (name: string) => nodes.find(n => n.name === name);
  const tgtNode = nodeOf(target.node);
  const tgtTool = tools.find(t => t.id === target.tool) || tools[0];

  /** The "!" on a cell: this layer is part of what the next deploy changes in this file (or of a hand edit there). */
  const marker = (r: Row, n: ArmoryNode, t: ToolInfo): { st: 'pending' | 'drift'; text: string } | null => {
    const cl = changes[`${n.name}/${t.id}`]; if (!cl) return null;
    const st = targetState(n, t, pend, drift.data, false); if (st !== 'pending' && st !== 'drift') return null;
    const f = `${fileName(t)} on ${n.name}`;
    if (cl.removed.includes(r.key)) return { st, text: st === 'drift' ? `Not in the armory any more, but ${f} was edited by hand.` : `Removed from the armory: the next deploy takes its text out of ${f}.` };
    const k = cl.changed.get(r.key); if (!k) return null;
    return { st, text: st === 'drift' ? `${k} line${k === 1 ? '' : 's'} of this layer differ in ${f}: someone edited the file by hand.` : `Changed since the last deploy: ${k} line${k === 1 ? '' : 's'} of this layer are not in ${f} yet.` };
  };
  const pendingCount = nodes.reduce((a, n) => a + tools.filter(t => targetState(n, t, pend, drift.data, emptyTarget(n.name, t.id)) === 'pending').length, 0);

  // 0.17.0 layout: help and legend fold away, the cell you click opens the workbench right under the map
  const [help, setHelp] = usePref('longhall-rules-help');
  const [legend, setLegend] = usePref('longhall-rules-legend');
  const mapRef = useRef<HTMLDivElement>(null);
  const wbRef = useRef<HTMLDivElement>(null);
  const [caret, setCaret] = useState<number | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const th = mapRef.current?.querySelector(`th.rmap-tool[data-node="${target.node}"][data-tool="${target.tool}"]`);
      const wb = wbRef.current;
      if (!th || !wb) { setCaret(null); return; }
      const x = th.getBoundingClientRect(), w = wb.getBoundingClientRect();
      setCaret(Math.max(18, Math.min(w.width - 18, x.left + x.width / 2 - w.left)));
    };
    measure();
    const sc = mapRef.current;
    window.addEventListener('resize', measure); sc?.addEventListener('scroll', measure);
    return () => { window.removeEventListener('resize', measure); sc?.removeEventListener('scroll', measure); };
  }, [target.node, target.tool, selKey, shown.length, nodes.length, det.data]);
  const pick = (r: Row, node: string, tool: string) => {
    setSelKey(r.key); setTarget({ node, tool });
    // bring the workbench into view without hiding the map: only when its top is near the bottom edge
    requestAnimationFrame(() => {
      const wb = wbRef.current; if (!wb) return;
      const top = wb.getBoundingClientRect().top;
      if (top > window.innerHeight - 220) scrollParent(wb).scrollBy({ top: top - window.innerHeight * 0.42, behavior: 'smooth' });
    });
  };
  const pendNodes = (pend?.nodes || []).filter(x => x.count > 0 && nodeOf(x.node)?.enrolled).map(x => x.node);
  const tgtCell = sel ? cell(sel, target.node, target.tool) : null;
  const tgtMk = sel && tgtNode ? marker(sel, tgtNode, tgtTool) : null;
  const tgtState = tgtNode ? targetState(tgtNode, tgtTool, pend, drift.data, emptyTarget(tgtNode.name, tgtTool.id)) : null;

  if (!ov || det.loading) return <div data-testid="armory-rules"><Loading text="Reading the armory layers…" /></div>;
  return (
    <div data-testid="armory-rules">
      <ErrBox err={det.err} />

      <div className="row rules-bar">
        {armories.length > 1 && <Seg value={filter} options={[{ v: 'all', label: 'All armories' }, ...armories.map(a => ({ v: a.name, label: `${a.name} (${a.kind || '?'})` }))]} onChange={setFilter} testid="layers-armory" />}
        {armories.length === 1 && <span className="faint" data-testid="layers-armory"><span data-v={armories[0].name}>Armory {armories[0].name}</span></span>}
        <button type="button" className={cls('btn ghost sm', help && 'on')} onClick={() => setHelp(!help)} aria-expanded={help} data-testid="rules-help-toggle" title="How rules work" aria-label="How rules work"><CircleHelp size={15} /></button>
        <button type="button" className={cls('btn ghost sm', legend && 'on')} onClick={() => setLegend(!legend)} aria-expanded={legend} data-testid="rules-legend-toggle" title="Legend: what the marks mean" aria-label="Legend"><Info size={15} /></button>
        {openProposals > 0 && <a className="rules-prop" href="#/armory/proposals" data-testid="rules-proposals" title="Changes to the rules proposed by sessions, waiting for your decision">{openProposals} proposal{openProposals === 1 ? '' : 's'} to review <ArrowRight size={12} style={{ verticalAlign: -2 }} /></a>}
        <span className="grow" />
        {addable.length > 0 && <label className="rules-add"><Plus size={13} /><select className="input sm" value="" data-testid="layers-add" onChange={e => { const [armory, path] = e.target.value.split('|'); if (!path) return; setExtra(x => [...x, { armory, path }]); setSelKey(`${armory}:${path}`); }}>
          <option value="">Add a layer…</option>
          {addable.map(x => { const s = scopeText(x.path, label); return <option key={`${x.armory}|${x.path}`} value={`${x.armory}|${x.path}`}>{x.path} - {s.machines}, {s.tools}{armories.length > 1 ? ` (${x.armory})` : ''}</option>; })}
        </select></label>}
        {pendNodes.length > 0 && <button type="button" className="btn sm primary rules-deploy" data-testid="rules-deploy" title={`Write the waiting changes on ${pendNodes.join(', ')}`}
          onClick={() => deployNodes(pendNodes, () => { onChanged(); drift.reload(); })}><UploadCloud size={14} /> Deploy {pendingCount || pend?.total} file{(pendingCount || pend?.total) === 1 ? '' : 's'}…</button>}
      </div>

      {help && <div className="rules-help" data-testid="rules-help">
        <RulesIntro tools={tools} />
        <div className="rmap-legend k-path-only">
          <div className="rl-g k-path"><div className="rl-h">Where a layer goes follows from its path</div>
            <div className="rl"><code>common.md</code><span>every machine, every tool</span></div>
            <div className="rl"><code>nodes/&lt;machine&gt;.md</code><span>one machine, every tool</span></div>
            <div className="rl"><code>tools/&lt;tool&gt;.md</code><span>every machine, one tool</span></div>
            <div className="rl"><code>nodes/&lt;machine&gt;/&lt;tool&gt;.md</code><span>one tool on one machine</span></div></div>
          <div className="rl-g"><div className="rl-h">How to use the map</div>
            <div className="rl-p">Rows are layers in the order they are stacked, columns are the files Longhall writes: one per tool on each machine. Click a cell to edit that layer and see where it lands in that file, right under the map.</div></div>
        </div>
      </div>}

      {!armories.length && <div className="info-box">No armory registered yet. Register one under Setup &gt; Armories.</div>}
      {armories.length > 0 && <div className="rmap-wrap" ref={mapRef}>
        <table className="rmap" data-testid="layers-list">
          <thead>
            <tr><th rowSpan={2} className="rmap-layer">Layer, in the order they are stacked</th>
              {nodes.map(n => <th key={n.name} colSpan={tools.length} className={cls('rmap-node', target.node === n.name && 'cur')}>{n.name}{!n.available && <span className="faint"> (offline)</span>}</th>)}</tr>
            <tr>{nodes.flatMap(n => tools.map((t, i) => { const st = targetState(n, t, pend, drift.data, emptyTarget(n.name, t.id)); return <th key={`${n.name}/${t.id}`} data-node={n.name} data-tool={t.id} className={cls('rmap-tool', i === 0 && 'first', target.node === n.name && target.tool === t.id && 'cur')}>
              <button type="button" onClick={() => setTarget({ node: n.name, tool: t.id })} data-testid="rules-target" data-node={n.name} data-tool={t.id} {...tipOn(`${t.label} on ${n.name} reads ${t.rulesFile}. ${STATE_HINT[st]}`)}>
                <span className="rt-tool">{toolShort(t)}</span><span className="rt-file mono">{fileName(t)}</span>
                {(st === 'off' || st === 'unavailable' || st === 'empty' || st === 'drift') && <span className={`rt-state ${st}`} data-testid="rules-state" data-state={st}>{STATE_TEXT[st]}</span>}
              </button></th>; }))}</tr>
          </thead>
          <tbody>
            {shown.map(r => {
              const s = scopeText(r.path, label);
              const blank = isBlank(r.text);
              return <tr key={r.key} className={cls('rmap-row', r.key === selKey && 'cur', blank && 'blank')} onClick={() => setSelKey(r.key)} data-path={r.path} data-armory={r.armory} data-exists={r.saved !== null ? '1' : '0'}>
                <td className="rmap-layer"><span className={`sw sw${r.color}`} /><span className="mono">{r.path.replace(/^rules\//, '')}</span>
                  {armories.length > 1 && <span className={cls('chip', 'rmap-arm', r.kind === 'team' && 'team')}>{r.armory}</span>}
                  {r.saved === null && <span className="faint"> new</span>}{drafts[r.key] !== undefined && drafts[r.key] !== (r.saved ?? '') && <span className="badge working" style={{ marginLeft: 4 }}>unsaved</span>}
                  <span className="rmap-sub">{s.machines} · {s.tools}{blank ? ' · empty' : ''}</span></td>
                {nodes.flatMap(n => tools.map((t, i) => { const c = cell(r, n.name, t.id); const mk = marker(r, n, t); const on = r.key === selKey && target.node === n.name && target.tool === t.id; return <td key={`${n.name}/${t.id}`} className={cls('rmap-cell', i === 0 && 'first', target.node === n.name && target.tool === t.id && 'cur', on && 'picked')} {...tipOn(mk ? `${mk.text} ${c.title}.` : c.title)} data-node={n.name} data-tool={t.id} data-cov={c.k} data-changed={mk ? mk.st : undefined}
                  onClick={e => { e.stopPropagation(); pick(r, n.name, t.id); }}><Glyph k={c.k} chg={mk?.st} n={c.k === 'part' && c.total ? `${c.seen}/${c.total}` : undefined} /></td>; }))}
              </tr>;
            })}
          </tbody>
        </table>
        {legend && <div className="rmap-legend" data-testid="rules-legend">
          <div className="rl-g k-glyph"><div className="rl-h">One mark per cell: this layer in this file</div>
            <div className="rl"><Glyph k="full" /><span>the file gets the whole layer and the machine has it</span></div>
            <div className="rl"><Glyph k="part" n="34/41" /><span>the file gets part of it: lines it gets out of all the lines in the layer (paragraphs marked for other tools are left out)</span></div>
            <div className="rl"><Glyph k="full" chg="pending" /><span>waiting for deploy: the layer changed (or was removed) and the machine still has the old version; after the deploy it turns into a green tick</span></div>
            <div className="rl"><Glyph k="full" chg="drift" /><span>this part of the file was edited by hand on the machine</span></div></div>
          <div className="rl-g k-glyph"><div className="rl-h">&nbsp;</div>
            <div className="rl"><Glyph k="none" /><span>nothing: every paragraph is marked for other tools</span></div>
            <div className="rl"><Glyph k="empty" /><span>nothing: the layer is empty</span></div>
            {rows.some(r => armoryReach(armoryOf(r), nodes[0]?.name || '', 'claude') === 'dirs') && <div className="rl"><Glyph k="dirs" /><span>team rules go to project folders, not to this file</span></div>}
            <div className="rl"><span className="cov c-na" /><span>blank cell: the layer is not meant for this file</span></div></div>
        </div>}
        {tip && <div className="hover-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.text}</div>}
      </div>}

      {sel && <div className="wb" ref={wbRef} data-testid="rules-workbench" style={{ ['--caret-x' as any]: caret === null ? '-40px' : `${caret}px` }}>
        <div className="wb-head">
          <div className="wb-what">
            <span className={`sw sw${sel.color}`} /><span className="mono wb-layer">{sel.path.replace(/^rules\//, '')}</span>{armories.length > 1 && <span className={cls('chip', sel.kind === 'team' && 'team')}>{sel.armory}</span>}
            <ArrowRight size={15} className="faint" />
            <span className="mono wb-file">{fileName(tgtTool)}</span><span className="faint">on</span><b>{target.node}</b>
            {tgtCell && <span className="wb-cell" title={tgtMk?.text || tgtCell.title}><Glyph k={tgtCell.k} chg={tgtMk?.st} /> {tgtMk ? (tgtMk.st === 'pending' ? 'waiting for deploy' : 'edited on the machine') : tgtCell.k === 'full' ? 'gets the whole layer' : tgtCell.k === 'part' ? `gets ${tgtCell.seen} of ${tgtCell.total} lines` : tgtCell.k === 'na' ? 'not a layer of this file' : tgtCell.k === 'empty' ? 'empty layer' : tgtCell.k === 'none' ? 'gets nothing from it' : ''}</span>}
            {tgtState && tgtState !== 'ok' && tgtState !== 'pending' && <span className={`tstate ${tgtState}`} title={STATE_HINT[tgtState]}>{STATE_TEXT[tgtState]}</span>}
          </div>
          <div className="wb-pick">
            <div className="seg" data-testid="layers-tool" style={{ display: 'inline-flex' }}>
              {tools.map(t => <button key={t.id} className={cls('segbtn', target.tool === t.id && 'cur')} data-tool={t.id} aria-pressed={target.tool === t.id} onClick={() => setTarget(x => ({ ...x, tool: t.id }))} title={t.rulesFile}>{t.label}</button>)}
            </div>
            <Seg value={target.node} options={nodes.map(x => ({ v: x.name, label: x.name, disabled: !x.available, title: x.reason || '' }))} onChange={v => setTarget(x => ({ ...x, node: v }))} testid="layers-node" />
          </div>
        </div>
        <div className="wb-grid">
          <div className="wb-col">
            <div className="wb-k">Layer you edit · {scopeText(sel.path, label).machines}, {scopeText(sel.path, label).tools}</div>
            <LayerPanel key={sel.key} row={sel} tools={tools} nodes={nodes} cell={cell}
              setText={t => setDrafts(d => ({ ...d, [sel.key]: t }))} onSave={() => save(sel)} autoCommit={!!ov?.armories.find(a => a.name === sel.armory)?.autoCommit}
              pick={(node, tool) => setTarget({ node, tool })} />
          </div>
          <div className="wb-col">
            <div className="wb-k">File it builds: <span className="mono">{tgtTool.rulesFile}</span> on {target.node || '…'}</div>
            {tgtNode && !tgtNode.available && <div className="warn">{tgtNode.reason || `${tgtNode.name} is offline`}</div>}
            {tgtNode?.available && <BuiltFile key={`${target.node}/${target.tool}`} p={prev[tgtNode.name]} node={tgtNode} tool={tgtTool} tools={tools} rows={rows} focus={sel.key} onChanged={() => { onChanged(); drift.reload(); }} />}
          </div>
        </div>
      </div>}
    </div>
  );
}

/** A remembered on/off switch (per viewer, localStorage; works without it). */
export function usePref(key: string): [boolean, (v: boolean) => void] {
  const [v, setV] = useState<boolean>(() => { try { return localStorage.getItem(key) === '1'; } catch { return false; } });
  return [v, (x: boolean) => { setV(x); try { localStorage.setItem(key, x ? '1' : '0'); } catch { /* private mode */ } }];
}

/** The element that scrolls the page around el (the main pane or the window). */
export function scrollParent(el: HTMLElement): { scrollBy: (o: ScrollToOptions) => void } {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return window;
}

/** One mark per cell. chg: the next deploy changes this layer's part of the file (amber arrow) or it was edited by hand (red pencil). */
export function Glyph({ k, n, chg }: { k: string; n?: string; chg?: 'pending' | 'drift' }) {
  if (chg) {
    const g = <span className={`cov c-${chg}`} aria-label={chg}>{chg === 'pending' ? <CircleArrowUp size={17} strokeWidth={2.2} /> : <Pencil size={14} strokeWidth={2.4} />}</span>;
    return n ? <span className="cov-wrap">{g}<span className="cov-n">{n}</span></span> : g;
  }
  const icon = k === 'loose' ? <span className="loose-dot" /> : k === 'full' || k === 'part' ? <Check size={16} strokeWidth={3} /> : k === 'none' ? <X size={15} strokeWidth={2.5} /> : k === 'empty' ? <Minus size={14} /> : k === 'dirs' ? <FolderGit2 size={13} /> : k === 'off' ? 'off' : null;
  const g = <span className={`cov c-${k}`} aria-label={k}>{icon}</span>;
  return n ? <span className="cov-wrap">{g}<span className="cov-n">{n}</span></span> : g;
}

/** Three boxes: what lives in the armory, what Longhall writes on each machine, what it never touches. */
export function FlowIntro({ src, built, not, testid = 'flow-intro' }: { src: React.ReactNode; built: React.ReactNode; not: React.ReactNode; testid?: string }) {
  return (
    <div className="rules-intro" data-testid={testid}>
      <div className="ri-step"><div className="ri-k">In the armory</div><div className="ri-v">{src}</div></div>
      <ArrowRight size={16} className="ri-arrow" />
      <div className="ri-step strong"><div className="ri-k">Longhall writes, when you deploy</div><div className="ri-v">{built}</div></div>
      <ArrowRight size={16} className="ri-arrow" />
      <div className="ri-step muted"><div className="ri-k">Not managed here</div><div className="ri-v">{not}</div></div>
    </div>
  );
}
const codes = (xs: string[]) => xs.map((x, i) => <span key={x}>{i ? ', ' : ''}<code>{x}</code></span>);

function RulesIntro({ tools }: { tools: ToolInfo[] }) {
  return <FlowIntro testid="rules-intro"
    src={<>Layers: text for every machine, for one machine or for one tool</>}
    built={<>One rules file per tool on each machine: {codes(tools.map(t => t.rulesFile))}</>}
    not={<>Each tool then adds the project's own CLAUDE.md, AGENTS.md or GEMINI.md from the repository - those travel with git.</>} />;
}

export function SkillsIntro({ tools }: { tools: ToolInfo[] }) {
  return <FlowIntro testid="skills-intro"
    src={<>Skills in <code>skills/&lt;name&gt;/</code>; which machine gets which in <code>nodes/&lt;machine&gt;.json</code></>}
    built={<>A copy in each enrolled tool's skills folder: {codes(tools.map(t => t.skillsDir))}</>}
    not={<>Skills inside a project (<code>.claude/skills</code>), skills of installed plugins and of session roles, built-in skills of a tool.</>} />;
}

export function McpIntro({ tools }: { tools: ToolInfo[] }) {
  return <FlowIntro testid="mcp-intro"
    src={<>One server per file in <code>mcp/&lt;name&gt;.json</code>; which machine gets which in <code>nodes/&lt;machine&gt;.json</code></>}
    built={<>The server in each enrolled tool's user config: {codes(tools.map(t => t.mcpConfig.split(' ')[0]))}; secrets come from the machine</>}
    not={<>A project's <code>.mcp.json</code>, servers of installed plugins, servers built into the app (browser, computer use) and connectors of the account.</>} />;
}

export function SettingsIntro() {
  return <FlowIntro testid="settings-intro"
    src={<>Fragments in <code>settings/&lt;name&gt;.json</code>; which machine gets which in <code>nodes/&lt;machine&gt;.json</code></>}
    built={<>Only these keys in Claude Code's <code>~/.claude/settings.json</code>, merged with what is already there</>}
    not={<>Every other key of settings.json (permissions, hooks, model) and Codex's config.toml besides its MCP servers.</>} />;
}

function LayerPanel({ row, tools, nodes, cell, setText, onSave, autoCommit, pick }: {
  row: Row; tools: ToolInfo[]; nodes: ArmoryNode[]; cell: (r: Row, node: string, tool: string) => { k: string; title: string; seen?: number; total?: number };
  setText: (t: string) => void; onSave: () => Promise<void>; autoCommit: boolean; pick: (node: string, tool: string) => void;
}) {
  const ids = tools.map(t => t.id);
  const label = (id: string) => tools.find(t => t.id === id)?.label || id;
  const a = useMemo(() => analyzeLayer(row.text, ids), [row.text]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [saving, setSaving] = useState(false);
  const dirty = row.text !== (row.saved ?? '');
  const s = scopeText(row.path, label);
  const wrap = (v: string) => {
    const ta = ref.current; if (!ta || !v) return;
    const [mode, tool] = v.split(':') as ['only' | 'except', string];
    const r = wrapLines(row.text, ta.selectionStart, ta.selectionEnd, mode, [tool]);
    setText(r.text);
    requestAnimationFrame(() => { ta.focus(); ta.setSelectionRange(r.start, r.end); });
  };
  const jump = (line: number) => {
    const ta = ref.current; if (!ta || line < 0) return;
    const lines = row.text.split('\n');
    const pos = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
    ta.focus(); ta.setSelectionRange(pos, pos + (lines[line] || '').length);
    ta.scrollTop = Math.max(0, line * 18.1 - 40);
  };
  return (
    <div className="layer-panel" data-testid="layer-panel" data-path={row.path}>
      <div className="layer-grid">
        <div className="layer-edit-col">
          <div className="row layer-toolbar">
            <select className="input sm" value="" onChange={e => wrap(e.target.value)} data-testid="layer-wrap" title="Wrap the selected lines in a block for one tool">
              <option value="">Mark selected lines for…</option>
              {tools.map(t => <option key={`o${t.id}`} value={`only:${t.id}`}>only {t.label}</option>)}
              {tools.map(t => <option key={`e${t.id}`} value={`except:${t.id}`}>every tool except {t.label}</option>)}
            </select>
            <span className="grow" />
            {dirty && <span className="badge working">unsaved</span>}
            <button className="btn sm primary" onClick={async () => { setSaving(true); try { await onSave(); } finally { setSaving(false); } }} disabled={!dirty || saving} data-testid="layer-save">{saving ? <span className="spinner" /> : <Save size={13} />} Save layer</button>
          </div>
          <textarea ref={ref} className="input mono layer-text" value={row.text} onChange={e => setText(e.target.value)} spellCheck={false} data-testid="layer-editor" placeholder="Markdown. An empty layer adds nothing." />
          <div className="faint" style={{ fontSize: 12 }}>Saving changes the armory only{autoCommit ? ' (auto-commit is on)' : ' (auto-commit is off: nothing is committed)'}; the machines change when you deploy.</div>
        </div>
        {(a.blocks > 0 || a.errors.length > 0) && <div className="layer-outline" data-testid="layer-outline">
          <div className="lo-head"><span>Who gets each section</span>{tools.map(t => <span key={t.id} className="lo-tool" title={t.label}>{shortTool[t.id] || t.label}</span>)}</div>
          {a.sections.map((x, i) => {
            const lim = sectionLimit(x.seen, label);
            return <button type="button" key={i} className={cls('lo-row', lim && 'limited')} style={{ paddingLeft: 8 + (x.level - 1) * 12 }} onClick={() => jump(x.line)} title={lim ? `${x.title}: ${lim}` : `${x.title}: every tool`}>
              <span className="lo-title">{x.title}{lim && <span className="lo-lim">{lim}</span>}</span>
              {tools.map(t => <span key={t.id} className="lo-tool"><Glyph k={x.seen[t.id]} n={x.seen[t.id] === 'part' ? 'part' : undefined} /></span>)}
            </button>;
          })}
          {!a.sections.length && <div className="faint" style={{ padding: 8 }}>Empty layer.</div>}
          {a.blocks > 0 && <div className="faint lo-note">{a.blocks} tool-specific block{a.blocks === 1 ? '' : 's'} (<span className="mono">longhall:only</span> / <span className="mono">longhall:except</span>); the markers never reach the files.</div>}
          {a.errors.map((e, i) => <div key={i} className="warn" style={{ margin: '6px 8px 0' }}><div>{e}</div></div>)}
        </div>}
      </div>
    </div>
  );
}

function BuiltFile({ p, node, tool, tools, rows, focus, onChanged }: { p: Loaded<any>; node: ArmoryNode; tool: ToolInfo; tools: ToolInfo[]; rows: Row[]; focus?: string; onChanged: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const d = p.data;
  const file = d?.toolFiles?.[tool.id] ?? (tool.id === 'codex' ? d?.codexMd : null);
  const sem = tool.id === 'claude' ? d?.semantic : tool.id === 'codex' ? (d?.semanticCodex ?? d?.semanticTools?.codex) : d?.semanticTools?.[tool.id];
  const lines: string[] = file?.content ? file.content.replace(/\n$/, '').split('\n') : [];
  const ranges: { armory: string; path: string; start: number; end: number }[] = file?.layers || [];
  const prov = provenance(lines.length, ranges);
  const colorOf = (k: number | null) => { if (k === null) return null; const r = ranges[k]; return rows.find(x => x.armory === r.armory && x.path === r.path)?.color ?? null; };
  const fk = ranges.findIndex(r => `${r.armory}:${r.path}` === focus);
  // one place for the file: the whole built file, or what the deploy changes in it (+ enroll / deploy for this machine)
  const ch = (d?.changes || []).find((c: any) => c.item === tool.rulesItem || c.kind === tool.rulesItem);
  const toolEnrolled = tool.id === 'claude' ? !!node.enrolled : !!node.tools?.[tool.id]?.enrolled;
  const [tab, setTab] = useState<'file' | 'changes'>(() => (toolEnrolled ? 'file' : 'changes'));
  const marks = useMemo(() => newLineMarks(ch && ch.action !== 'none' ? ch.diff : null), [ch?.diff, ch?.action]);
  const n = ch && ch.action !== 'none' ? (ch.stats ? `+${ch.stats.added} −${ch.stats.removed}` : ch.action) : null;
  // scroll the file to the selected layer's part
  useEffect(() => {
    const b = box.current; if (!b) return;
    const el = b.querySelector('[data-focus-start]') as HTMLElement | null;
    b.scrollTop = el ? Math.max(0, el.offsetTop - 8) : 0;
  }, [focus, fk, lines.length, tab]);
  return (
    <div data-testid="built-file" data-node={node.name} data-tool={tool.id}>
      {p.loading && !d && <div className="row muted"><span className="spinner" /> building the file for {node.name}…</div>}
      <ErrBox err={p.err} />
      <div className="bf-bar"><div className="seg built-tabs" data-testid="built-tabs">
        <button type="button" className={cls('segbtn', tab === 'file' && 'cur')} onClick={() => setTab('file')} data-testid="built-tab-file">Whole file</button>
        <button type="button" className={cls('segbtn', tab === 'changes' && 'cur')} onClick={() => setTab('changes')} data-testid="built-tab-changes">What deploy changes{n ? <span className="bt-n">{n}</span> : <span className="bt-n none">nothing</span>}</button>
      </div></div>
      {d && tab === 'file' && <>
        {!file && <div className="info-box">No layer has text for {tool.label} on {node.name}, so Longhall writes no {tool.rulesFile}.</div>}
        {file && fk < 0 && focus && <div className="faint built-none">This layer adds nothing to {fileName(tool)} on {node.name}.</div>}
        {file && <div className={cls('built', fk >= 0 && 'has-focus')} data-testid="built-lines" ref={box}>
          {marks.size > 0 && <div className="built-key sticky"><span className="bm-k add">+</span> new in the next deploy <span className="bm-k moved">↓</span> only moved here</div>}
          {lines.map((l, i) => {
            const c = colorOf(prov[i]);
            const start = ranges.findIndex(r => r.start === i);
            const mk = marks.get(i);
            return <div key={i} className={cls(fk >= 0 && prov[i] === fk && 'in-focus', fk >= 0 && prov[i] === fk && c !== null && `sw${c}`)} {...(start >= 0 && start === fk ? { 'data-focus-start': '1' } : {})}>
              {start >= 0 && <div className="bl-src" data-testid="built-src"><span className={`sw sw${c ?? 0}`} />from {ranges[start].path}{rows.some(x => x.armory !== ranges[start].armory) ? ` (${ranges[start].armory})` : ''}</div>}
              <div className={cls('bl', i === 0 && 'hdr', mk && `m-${mk}`)} title={mk === 'add' ? 'new: the next deploy adds this line' : mk === 'moved' ? 'moved: the next deploy only moves this line here' : undefined}><span className={c === null ? 'bg' : `bg sw${c}`} /><span className="bm">{mk === 'add' ? '+' : mk === 'moved' ? '↓' : ''}</span><span className="bn">{i + 1}</span><span className="bt">{l || ' '}</span></div>
            </div>;
          })}
        </div>}
        {sem?.error && <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>Could not read the file on {node.name}: {sem.error}</div>}
      </>}
      {tab === 'changes' && <div>
        {ch && ch.action !== 'none' && ch.after != null && <LayerDiff before={ch.before || ''} after={ch.after} ranges={ranges} focus={focus} rows={rows} file={fileName(tool)} node={node.name} />}
        {ch && ch.action === 'none' && <div className="info-box">{fileName(tool)} on {node.name} already has this version: the deploy changes nothing here.</div>}
        <details className="lp-more" open={!toolEnrolled}>
          <summary>Deploy, enroll and the full preview for {node.name}</summary>
          <NodePreview node={node.name} n={node} onChanged={() => { onChanged(); p.reload(); }} tool={tool.id} tools={tools} loaded={p} filter={c => c.item === tool.rulesItem || c.kind === tool.rulesItem} />
        </details>
      </div>}
    </div>
  );
}

/**
 * What the deploy changes, seen from one layer (0.17.0): the whole file "machine -> armory", where the selected layer's
 * new lines are green and its old lines red; everything else in the file (other layers, the header) stays grey, also
 * when it changes - that is another layer's story.
 */
function LayerDiff({ before, after, ranges, focus, rows, file, node }: { before: string; after: string; ranges: { armory: string; path: string; start: number; end: number }[]; focus?: string; rows: Row[]; file: string; node: string }) {
  const keyAt = (i: number) => { const r = ranges.find(x => i >= x.start && i < x.end); return r ? `${r.armory}:${r.path}` : null; };
  const lines = useMemo(() => {
    const out: { k: 'ctx' | 'add' | 'del'; mine: boolean; t: string; n: number | null }[] = [];
    for (const h of structuredPatch('a', 'b', before, after, '', '', { context: 1e6 }).hunks) {
      let ni = h.newStart - 1;
      for (const l of h.lines) {
        if (l.startsWith('\\')) continue;
        const t = l.slice(1);
        if (l[0] === '+') { out.push({ k: 'add', mine: keyAt(ni) === focus, t, n: ni + 1 }); ni++; }
        else if (l[0] === '-') out.push({ k: 'del', mine: (keyAt(ni) ?? keyAt(ni - 1)) === focus, t, n: null });
        else { out.push({ k: 'ctx', mine: keyAt(ni) === focus, t, n: ni + 1 }); ni++; }
      }
    }
    return out;
  }, [before, after, ranges, focus]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const b = box.current; const el = b?.querySelector('.ld.mine') as HTMLElement | null; if (b) b.scrollTop = el ? Math.max(0, el.offsetTop - 40) : 0; }, [lines]);
  const add = lines.filter(x => x.mine && x.k === 'add' && x.t.trim()).length, del = lines.filter(x => x.mine && x.k === 'del' && x.t.trim()).length;
  const other = lines.filter(x => !x.mine && x.k !== 'ctx' && x.t.trim()).length;
  const row = rows.find(r => r.key === focus);
  return (
    <div data-testid="layer-diff">
      <div className="built ld-box" ref={box}>
        <div className="built-key sticky">{row ? <><span className={`sw sw${row.color}`} /><span className="mono">{row.path.replace(/^rules\//, '')}</span>:</> : null}
        <span className="ld-n add">+{add}</span> <span className="ld-n del">−{del}</span> lines in {file} on {node}{other ? <>; {other} changed lines of other layers stay grey</> : null}</div>
        {lines.map((x, i) => <div key={i} className={cls('ld', x.mine && 'mine', x.k)}>
          <span className="bm">{x.k === 'add' ? '+' : x.k === 'del' ? '−' : ''}</span><span className="bn">{x.n ?? ''}</span><span className="bt">{x.t || ' '}</span></div>)}
      </div>
    </div>
  );
}
