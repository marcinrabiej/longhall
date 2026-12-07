// Skills (0.17.0, same shape as Rules): a map skill x (machine, tool) with one mark per cell - delivered and current,
// waiting for deploy, edited on the machine, excluded for the tool, an unmanaged copy, not delivered. A skill or a cell
// opens a dialog (0.18.0): the skill itself (description, SKILL.md editable) and where it goes (machines on / off,
// deploy). Below: project skills (.claude/skills of the repositories in Projects), compared and copied across machines.
// One skill list per node (nodes/<node>.json `skills`) goes to every enrolled tool; per-tool exclusions live in
// skills/<name>/longhall.json. Unmanaged skills of the nodes can be adopted; the 0.11 codex.skills key can be migrated.
// 0.23.0: with bindings.json as the source (Armory > Library) the node lists are only a rollback copy and the hub refuses
// to change them (409 USE_BINDINGS): the machine switches give way to "Assigned in Library".
import React, { useRef, useState } from 'react';
import { CircleHelp, Info, UploadCloud } from 'lucide-react';
import { api } from '../../api';
import { toast } from '../../store';
import { cls } from '../../util';
import { confirmDialog, Modal } from '../Dialog';
import { ProjectSkills, PSOverview } from './ProjectSkills';
import { useApi, Loading, Overview, ErrBox, Seg, toolsOf, ToolInfo, ArmoryNode } from './common';
import { adoptSkill } from './Inventory';
import { deployNodes } from './Preview';
import type { PendingDeploy } from './Proposals';
import { ASSIGNED_IN_LIBRARY, OLD_SCREEN_REFUSALS } from '../../libedit';
import { knownLibrarySource } from './library/shared';
import { Glyph, usePref, useDetails, SkillsIntro } from './Rules';

type CellK = 'ok' | 'pending' | 'drift' | 'excluded' | 'loose' | 'na' | 'unknown' | 'dirs';
interface Cell { k: CellK; st: string; title: string }

const toolSkills = (i: any, tool: string) => tool === 'claude' ? (i?.skills || []).filter((x: any) => x.scope === 'global') : (i?.tools?.[tool]?.skills || (tool === 'codex' ? i?.codex?.skills : null));

function invState(i: any, tool: string, skill: any): string | null {
  const list = toolSkills(i, tool);
  if (!list) return null;
  const there = list.find((x: any) => x.name === skill.name);
  return !there ? 'missing' : there.hash === skill.hash ? (there.managed ? 'managed' : 'same, unmanaged') : (there.managed ? 'changed on node' : 'different, unmanaged');
}

const enrolledFor = (n: ArmoryNode, t: string) => t === 'claude' ? !!n.enrolled : !!n.tools?.[t]?.enrolled;

export function SkillsTab({ ov, pend, onChanged }: { ov: Overview | null; pend: PendingDeploy | null; onChanged: () => void }) {
  const tools = toolsOf(ov);
  const label = (id: string) => tools.find(t => t.id === id)?.label || id;
  const nodes = (ov?.nodes || []).filter(n => n.available);
  // personal armories first, then team armories (their skills go to a plugin in the mapped project folders)
  const armList = (ov?.armories || []).filter(a => !a.error && (a.kind === 'personal' || a.kind === 'team')).sort((x, y) => (x.kind === 'team' ? 1 : 0) - (y.kind === 'team' ? 1 : 0));
  const names = armList.map(a => a.name);
  const isTeam = (a: string) => armList.find(x => x.name === a)?.kind === 'team';
  const det = useDetails(names);
  const inv = useApi<any>('/api/inventory');
  const drift = useApi<any>('/api/armory/drift');
  const ps = useApi<PSOverview>('/api/armory/project-skills');
  // 0.23.0: which source decides where skills go (bindings.json: assigned in Armory > Library, not here). 0.23.3: the
  // source of the library view this page already read is reused; the view is read only when there is none yet.
  const [srcPath, setSrcPath] = useState<string | null>(() => knownLibrarySource() === undefined ? '/api/armory/library' : null);
  const src = useApi<{ source?: string }>(srcPath);
  const inLibrary = (srcPath ? src.data?.source : knownLibrarySource()) === 'bindings';
  const invOf = (n: string) => inv.data?.nodes?.[n];
  const [help, setHelp] = usePref('longhall-skills-help');
  const [legend, setLegend] = usePref('longhall-skills-legend');
  const [sel, setSel] = useState<{ armory: string; skill: string } | null>(null);
  const [target, setTarget] = useState<{ node: string; tool: string }>({ node: '', tool: 'claude' });
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  const tipOn = (text: string) => ({ onMouseEnter: (e: React.MouseEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); setTip({ text, x: b.left + b.width / 2, y: b.bottom + 6 }); }, onMouseLeave: () => setTip(null) });
  const reload = () => { det.reload(); inv.reload(true); drift.reload(); ps.reload(true); onChanged(); };

  const detOf = (a: string): any => det.data[a];
  const all = names.flatMap(a => (detOf(a)?.skills || []).map((s: any) => ({ armory: a, s })));
  const node0 = target.node || nodes.find(n => n.enrolled)?.name || nodes[0]?.name || '';
  const cur = sel && all.find(x => x.armory === sel.armory && x.s.name === sel.skill) || all[0] || null;

  const mapped = (armory: string, node: string, skill: string) => {
    const d = detOf(armory); const m = d?.nodes?.[node];
    if (!m && !(d?.manifest?.nodes || []).includes(node)) return false;
    const s = m?.skills;
    return s === undefined || s === '*' || (Array.isArray(s) && s.includes(skill));
  };
  const pendingItem = (node: string, item: string) => (pend?.nodes || []).find(x => x.node === node)?.items.some(i => i.item === item);
  const driftItem = (node: string, item: string) => ((drift.data?.nodes || []).find((x: any) => x.node === node)?.drift || []).some((x: any) => x.item === item);

  const cell = (armory: string, s: any, n: ArmoryNode, t: ToolInfo): Cell => {
    const where = `${t.label} on ${n.name}`;
    const item = `${t.skillPrefix}${s.name}`;
    const st = invState(invOf(n.name), t.id, s);
    if (isTeam(armory)) {
      const m = detOf(armory)?.nodes?.[n.name];
      if (!m) return { k: 'na', st: 'team not here', title: `Team ${armory} does not reach ${n.name} (Setup > Teams).` };
      if (t.id !== 'claude') return { k: 'na', st: 'Claude Code only', title: `Team skills reach only Claude Code, as the plugin ${armory}@longhall-${armory}.` };
      const dirs: string[] = m.global ? ['every folder'] : (m.directories || []);
      return { k: 'dirs', st: `in ${dirs.join(', ')}`, title: `In the team plugin ${armory}@longhall-${armory}: sessions under ${dirs.join(', ')} on ${n.name} see it.` };
    }
    if (!enrolledFor(n, t.id)) return { k: 'na', st: 'not managed', title: `Longhall does not manage ${t.label} on ${n.name} (not enrolled).` };
    if (!mapped(armory, n.name, s.name)) {
      if (st && st.includes('unmanaged')) return { k: 'loose', st, title: `${where} has its own copy of this skill (${st === 'same, unmanaged' ? 'the same as in the armory' : 'different from the armory'}), put there by hand: Longhall does not manage it. Turn the machine on below to let Longhall deliver it, or remove the copy.` };
      return { k: 'na', st: 'not delivered', title: inLibrary ? `Not delivered to ${n.name}. Tick it in Armory > Library.` : `Not delivered to ${n.name}. Click to turn it on below.` };
    }
    if (s.tools && !s.tools.includes(t.id)) return { k: 'excluded', st: 'excluded', title: `Left out for ${t.label}: skills/${s.name}/longhall.json limits it to other tools. Change it in "Tools it goes to" below the map.` };
    if (driftItem(n.name, item)) return { k: 'drift', st: st || 'changed on node', title: `Edited on ${n.name} since the last deploy (Armory > Drift).` };
    if (pendingItem(n.name, item) || st === 'missing' || st === 'different, unmanaged' || st === 'changed on node') return { k: 'pending', st: st || 'waiting', title: `Waiting for deploy: ${where} does not have this version yet.` };
    if (st === 'managed') return { k: 'ok', st, title: `${where} has it, delivered by Longhall.` };
    return { k: 'unknown', st: st || 'unknown', title: `State on ${n.name} unknown (refresh).` };
  };

  const toggle = async (armory: string, node: string, skill: string, on: boolean) => {
    const d = detOf(armory);
    const names = (d?.skills || []).map((s: any) => s.name);
    const m = d?.nodes?.[node] || {};
    const curList: string[] = m.skills === undefined || m.skills === '*' ? names : m.skills;
    const next = on ? [...new Set([...curList, skill])] : curList.filter((x: string) => x !== skill);
    try {
      await api(`/api/armory/armories/${encodeURIComponent(armory)}/file`, { body: { path: `nodes/${node}.json`, content: JSON.stringify({ ...m, skills: next }, null, 2) + '\n' } });
      toast(`${skill} ${on ? 'goes to' : 'no longer goes to'} ${node} - deploy to apply`, 'ok');
      det.reload(); onChanged();
    } catch (e: any) { toast(e.message, 'error', 9000); if (OLD_SCREEN_REFUSALS.has(e.code)) { if (srcPath) src.reload(); else setSrcPath('/api/armory/library'); } }
  };

  // per-tool selection of one skill: skills/<name>/longhall.json {"tools": {"only": [...]}}; every tool = no tools key
  const setSkillTools = async (armory: string, sk: any, tool: string, on: boolean) => {
    const curTools: string[] = sk.tools || tools.map(t => t.id);
    const next = tools.map(t => t.id).filter(id => id === tool ? on : curTools.includes(id));
    if (!next.length) { toast('A skill has to go to at least one tool - turn the machines off instead', 'error', 7000); return; }
    const { tools: _old, ...rest } = (sk.meta || {}) as any;
    const meta = next.length === tools.length ? rest : { ...rest, tools: { only: next } };
    const path = `skills/${sk.name}/longhall.json`;
    try {
      if (Object.keys(meta).length) await api(`/api/armory/armories/${encodeURIComponent(armory)}/file`, { body: { path, content: JSON.stringify(meta, null, 2) + '\n' } });
      else await api(`/api/armory/armories/${encodeURIComponent(armory)}/file/remove`, { body: { path } });
      toast(`${sk.name}: ${next.length === tools.length ? 'every tool' : next.map(label).join(', ') + ' only'} - deploy to apply`, 'ok');
      det.reload(); onChanged();
    } catch (e: any) { toast(e.message, 'error', 9000); }
  };

  // unmanaged skills of every tool (the Codex list is the 0.11 inventory section when the agent is older)
  const unmanaged = nodes.flatMap(n => tools.flatMap(t => (toolSkills(invOf(n.name), t.id) || []).filter((s: any) => !s.managed && !s.builtin).map((s: any) => ({ node: n.name, tool: t, s }))));
  // 0.23.13: the button counts only the copies that need a click (not those the automatic deploy takes)
  const skillPend = (pend?.nodes || []).map(x => ({ node: x.node, n: x.items.filter(i => !i.auto && tools.some(t => i.item.startsWith(t.skillPrefix))).length })).filter(x => x.n > 0 && nodes.find(n => n.name === x.node)?.enrolled);
  const pendCount = skillPend.reduce((a, x) => a + x.n, 0);

  // 0.18.0: a skill opens in a dialog on top (its SKILL.md, the tools and the machines it goes to) instead of the
  // workbench under the map; a cell opens it with that machine and tool picked
  const [open, setOpen] = useState(false);
  const dirty = useRef(false);
  const closing = useRef(false);
  const pick = (armory: string, skill: string, node?: string, tool?: string) => {
    setSel({ armory, skill }); if (node && tool) setTarget({ node, tool });
    dirty.current = false; setOpen(true);
  };
  const close = async () => {
    if (closing.current) return;
    if (dirty.current) {
      closing.current = true;
      const c = await confirmDialog({ title: 'Discard the changes to SKILL.md?', body: 'The edit is not saved.', confirmLabel: 'Discard', danger: true });
      closing.current = false;
      if (!c.ok) return;
    }
    dirty.current = false; setOpen(false);
  };
  const tgtTool = tools.find(t => t.id === target.tool) || tools[0];
  const tgtNode = nodes.find(n => n.name === node0);

  if (!ov || det.loading || (inv.loading && !inv.data)) return <div data-testid="armory-skills"><Loading text="Reading the armory and the skills on the machines…" /></div>;
  return (
    <div data-testid="armory-skills">
      <ErrBox err={det.err || inv.err} />
      <div className="row rules-bar">
        <span className="faint">{all.length} skill{all.length === 1 ? '' : 's'} in {armList.map(a => `${a.name}${a.kind === 'team' ? ' (team)' : ''}`).join(', ') || '-'}</span>
        <button type="button" className={cls('btn ghost sm', help && 'on')} onClick={() => setHelp(!help)} aria-expanded={help} title="How skills work" aria-label="How skills work"><CircleHelp size={15} /></button>
        <button type="button" className={cls('btn ghost sm', legend && 'on')} onClick={() => setLegend(!legend)} aria-expanded={legend} title="Legend: what the marks mean" aria-label="Legend"><Info size={15} /></button>
        {unmanaged.length > 0 && <a className="rules-prop" href="#skills-unmanaged" onClick={e => { e.preventDefault(); document.getElementById('skills-unmanaged')?.scrollIntoView({ behavior: 'smooth' }); }}>{unmanaged.length} unmanaged on the machines</a>}
        <span className="grow" />
        <button className="btn ghost sm" onClick={reload} disabled={inv.loading} title="Read the machines again">{inv.loading ? <span className="spinner" /> : 'Refresh'}</button>
        {pendCount > 0 && <button type="button" className="btn sm primary" data-testid="skills-deploy" onClick={() => deployNodes(skillPend.map(x => x.node), reload)}><UploadCloud size={14} /> Deploy {pendCount} skill cop{pendCount === 1 ? 'y' : 'ies'}…</button>}
      </div>

      {help && <div className="rules-help"><SkillsIntro tools={tools} />
        <div className="rmap-legend"><div className="rl-g"><div className="rl-h">How to use the map</div>
          <div className="rl-p">One skill list per machine goes to every enrolled tool on it (<code>nodes/&lt;machine&gt;.json</code>, key <code>skills</code>); a tool can be left out per skill in <code>skills/&lt;name&gt;/longhall.json</code>. Click a skill or a cell to open it: edit SKILL.md, pick the tools and switch machines on or off; changes reach the machines on deploy. Longhall touches only the skills it delivered.</div></div></div>
      </div>}

      {names.map(a => {
        const d = detOf(a);
        const legacy = Object.entries<any>(d?.nodes || {}).filter(([, m]) => m?.codex?.skills !== undefined).map(([n]) => n);
        return <div key={a} className="rmap-wrap" data-testid="skills-armory" data-armory={a} style={{ marginBottom: 10 }}>
          {legacy.length > 0 && <div className="info-box" data-testid="skills-legacy" style={{ margin: 8 }}>nodes/{legacy.join('.json, nodes/')}.json still list <span className="mono">codex.skills</span> (0.11), ignored since 0.12.0. <button className="btn sm" data-testid="skills-migrate" onClick={() => migrate(a, reload)}>Migrate codex.skills…</button></div>}
          <table className="rmap">
            <thead>
              <tr><th rowSpan={2} className="rmap-layer">{isTeam(a) ? <>Team armory <b>{a}</b> <span className="faint">· plugin in project folders</span></> : <>Skill{names.length > 1 ? <> · armory <b>{a}</b></> : ''}</>}</th>
                {nodes.map(n => <th key={n.name} colSpan={tools.length} className={cls('rmap-node', node0 === n.name && 'cur')}>{n.name}</th>)}</tr>
              <tr>{nodes.flatMap(n => tools.map((t, i) => <th key={`${n.name}/${t.id}`} data-node={n.name} data-tool={t.id} className={cls('rmap-tool', i === 0 && 'first', node0 === n.name && target.tool === t.id && 'cur')}>
                <button type="button" onClick={() => setTarget({ node: n.name, tool: t.id })} {...tipOn(`${t.label} on ${n.name}: ${t.skillsDir}${enrolledFor(n, t.id) ? '' : ' (not enrolled: Longhall writes nothing here)'}`)}>
                  <span className="rt-tool">{t.label === "Claude Code" ? "Claude" : t.label}</span>
                  {!enrolledFor(n, t.id) && <span className="rt-state off">not managed</span>}
                </button></th>))}</tr>
            </thead>
            <tbody>
              {(d?.skills || []).map((s: any) => {
                const isSel = cur?.armory === a && cur.s.name === s.name;
                return <tr key={s.name} className={cls('rmap-row', isSel && 'cur')} data-testid="skill-row" data-skill={s.name} onClick={() => pick(a, s.name)}>
                  <td className="rmap-layer"><span className="mono">{s.name}</span>
                    <span data-testid="skill-tools" className="sk-tools" title={s.meta ? `skills/${s.name}/longhall.json: ${JSON.stringify(s.meta)}` : 'every tool'}>{!s.tools || s.tools.length === tools.length ? '' : s.tools.map((t: string) => <span key={t} className="chip">{t} only</span>)}</span>
                    <span className="rmap-sub sk-desc">{s.description}</span></td>
                  {nodes.flatMap(n => tools.map((t, i) => {
                    const c = cell(a, s, n, t);
                    const on = isSel && node0 === n.name && target.tool === t.id;
                    // the first cell of a machine carries data-node / data-mapped and the state of every tool there (tests, a11y)
                    const head = i === 0 ? { 'data-node': n.name, 'data-mapped': mapped(a, n.name, s.name) ? '1' : '0' } : { 'data-cnode': n.name };
                    return <td key={`${n.name}/${t.id}`} className={cls('rmap-cell', i === 0 && 'first', node0 === n.name && target.tool === t.id && 'cur', on && 'picked')} {...head} data-tool={t.id} data-state={c.k} {...tipOn(c.title)}
                      onClick={e => { e.stopPropagation(); pick(a, s.name, n.name, t.id); }}>
                      {c.k === 'ok' ? <Glyph k="full" /> : c.k === 'pending' ? <Glyph k="full" chg="pending" /> : c.k === 'drift' ? <Glyph k="full" chg="drift" /> : c.k === 'excluded' ? <Glyph k="empty" /> : c.k === 'loose' ? <span className="loose-tag">own copy</span> : c.k === 'dirs' ? <Glyph k="dirs" /> : c.k === 'unknown' ? <span className="faint">?</span> : null}
                      {i === 0 && tools.map(tt => <span key={tt.id} className="sr-only" data-testid="skill-tool-state" data-tool={tt.id}>{tt.label}: {cell(a, s, n, tt).st}</span>)}
                    </td>;
                  }))}
                </tr>;
              })}
              {d && !(d.skills || []).length && <tr><td colSpan={1 + nodes.length * tools.length} className="muted">No skills in this armory.</td></tr>}
            </tbody>
          </table>
          {legend && a === names[0] && <div className="rmap-legend">
            <div className="rl-g k-glyph"><div className="rl-h">One mark per cell: this skill for this tool</div>
              <div className="rl"><Glyph k="full" /><span>delivered: the machine has the armory's version</span></div>
              <div className="rl"><Glyph k="full" chg="pending" /><span>waiting for deploy: missing or older on the machine</span></div>
              <div className="rl"><Glyph k="full" chg="drift" /><span>edited by hand on the machine</span></div></div>
            <div className="rl-g k-glyph"><div className="rl-h">&nbsp;</div>
              <div className="rl"><Glyph k="empty" /><span>excluded for this tool (skills/&lt;name&gt;/longhall.json)</span></div>
              <div className="rl"><span className="loose-tag">own copy</span><span>the machine has its own copy (put there by hand), Longhall does not manage it</span></div>
              <div className="rl"><Glyph k="dirs" /><span>team skill: in the team plugin, for sessions in the mapped project folders</span></div>
              <div className="rl"><span className="cov c-na" /><span>blank: not delivered to this machine, or the tool is not managed there</span></div></div>
          </div>}
          {tip && a === names[0] && <div className="hover-tip" style={{ left: tip.x, top: tip.y }} role="tooltip">{tip.text}</div>}
        </div>;
      })}

      {open && cur && tgtNode && <Modal wide cls="sk-modal" onClose={close} title={<span className="sk-mtitle"><span className="mono">{cur.s.name}</span>{(names.length > 1 || isTeam(cur.armory)) && <span className="chip">{isTeam(cur.armory) ? `team ${cur.armory}` : cur.armory}</span>}</span>}>
      <div className="wb sk-dlg" data-testid="skills-workbench">
        <div className="wb-head">
          <div className="wb-what">
            <span className="mono wb-file">{tgtTool.skillsDir}/{cur.s.name}</span><span className="faint">on</span><b>{node0}</b>
            {(() => { const c = cell(cur.armory, cur.s, tgtNode, tgtTool); return <span className="wb-cell">{c.title}</span>; })()}
          </div>
          <div className="wb-pick">
            <div className="seg" style={{ display: 'inline-flex' }}>{tools.map(t => <button key={t.id} className={cls('segbtn', target.tool === t.id && 'cur')} onClick={() => setTarget({ node: node0, tool: t.id })}>{t.label}</button>)}</div>
            <Seg value={node0} options={nodes.map(x => ({ v: x.name, label: x.name }))} onChange={v => setTarget(x => ({ ...x, node: v }))} />
          </div>
        </div>
        <div className="wb-grid">
          <div className="wb-col">
            <div className="wb-k">Skill · skills/{cur.s.name}/ in {cur.armory}</div>
            {isTeam(cur.armory) ? <div className="sk-toolbox"><div className="sk-toolbox-h">Team skill</div><div className="faint" style={{ fontSize: 12.5, marginBottom: 6 }}>Goes to Claude Code only, as the plugin <span className="mono">{cur.armory}@longhall-{cur.armory}</span>, in the project folders mapped in Setup &gt; Teams. Editing it here changes it for the whole team.</div></div> : <div className="sk-toolbox"><div className="sk-toolbox-h">Tools it goes to <span className="faint mono">skills/{cur.s.name}/longhall.json</span></div>
            <div className="sk-for" data-testid="skill-for">
              
              {tools.map(t => { const on = !cur.s.tools || cur.s.tools.includes(t.id); return <label key={t.id} className={cls('sk-tool-tg', on && 'on')} title={on ? `Delivered to ${t.label} on every machine it goes to` : `Left out for ${t.label}`}>
                <input type="checkbox" checked={on} onChange={e => setSkillTools(cur.armory, cur.s, t.id, e.target.checked)} /> {t.label}</label>; })}
            </div>
            <div className="faint" style={{ fontSize: 11.5, margin: '2px 0 8px' }}>{!cur.s.tools || cur.s.tools.length === tools.length ? 'Every tool: no skills/' + cur.s.name + '/longhall.json.' : <>Set in <span className="mono">skills/{cur.s.name}/longhall.json</span>: <span className="mono">{JSON.stringify(cur.s.meta?.tools ?? cur.s.meta)}</span></>}</div>
            </div>}
            <p className="sk-full">{cur.s.description || <span className="faint">No description in SKILL.md.</span>}</p>
            <SkillFile key={cur.armory + cur.s.name} armory={cur.armory} skill={cur.s.name} onSaved={reload} onDirty={d => { dirty.current = d; }} />
          </div>
          <div className="wb-col">
            <div className="wb-k">Where it goes</div>
            {isTeam(cur.armory) && <div className="sk-nodes">{nodes.map(n => { const m = detOf(cur.armory)?.nodes?.[n.name]; return <div key={n.name} className="sk-node" data-node={n.name}>
              <div><b>{n.name}</b> <span className="faint">{!m ? 'team not mapped here' : m.global ? 'every folder' : (m.directories || []).join(', ')}</span></div></div>; })}
              <a className="linkish" href="#/armory/teams" style={{ fontSize: 12.5 }}>Change the folders in Setup &gt; Teams</a></div>}
            {!isTeam(cur.armory) && inLibrary && <div className="info-box sk-library" data-testid="skills-assigned-in-library">{ASSIGNED_IN_LIBRARY} <a className="linkish" href="#/armory/library">Open Library</a></div>}
            {!isTeam(cur.armory) && <div className="sk-nodes">
              {nodes.map(n => {
                const on = mapped(cur.armory, n.name, cur.s.name);
                const np = tools.some(t => pendingItem(n.name, `${t.skillPrefix}${cur.s.name}`));
                return <div key={n.name} className={cls('sk-node', n.name === node0 && 'cur')} data-node={n.name} data-mapped={on ? '1' : '0'}>
                  {inLibrary ? <span className="sk-switch" data-testid="skill-map-state"><b>{n.name}</b> <span className="faint">{on ? 'delivered' : 'not delivered'}</span></span>
                    : <label className="sk-switch"><input type="checkbox" checked={on} onChange={e => toggle(cur.armory, n.name, cur.s.name, e.target.checked)} data-testid="skill-map" /> <b>{n.name}</b> <span className="faint">{on ? 'delivered' : 'not delivered'}</span></label>}
                  <div className="sk-tools-st">{tools.map(t => { const c = cell(cur.armory, cur.s, n, t); return <button type="button" key={t.id} className={cls('sk-st', n.name === node0 && t.id === target.tool && 'cur')} onClick={() => setTarget({ node: n.name, tool: t.id })} title={c.title}>
                    {c.k === 'ok' ? <Glyph k="full" /> : c.k === 'pending' ? <Glyph k="full" chg="pending" /> : c.k === 'drift' ? <Glyph k="full" chg="drift" /> : c.k === 'excluded' ? <Glyph k="empty" /> : c.k === 'loose' ? <span className="loose-tag">own copy</span> : c.k === 'dirs' ? <Glyph k="dirs" /> : <span className="cov c-na" />} {t.label}<span className="faint"> · {c.st}</span></button>; })}</div>
                  {np && <button className="btn sm primary" onClick={() => deployNodes([n.name], reload)}><UploadCloud size={13} /> Deploy {n.name}…</button>}
                  {!on && tools.filter(t => cell(cur.armory, cur.s, n, t).k === 'loose').map(t => <button key={t.id} className="btn sm danger" onClick={() => removeFromMachine(n.name, t, cur.s.name, reload)}>Remove own copy from {t.label}…</button>)}
                </div>;
              })}
            </div>}
            {!isTeam(cur.armory) && !inLibrary && <div className="faint" style={{ fontSize: 12, marginTop: 8 }}>Switching a machine changes <span className="mono">nodes/&lt;machine&gt;.json</span> in the armory; the machine changes on deploy.</div>}
          </div>
        </div>
      </div>
      </Modal>}

      <ProjectSkills ps={ps} onChanged={() => { det.reload(); onChanged(); }} libraries={armList.map(a => ({ name: a.name, kind: a.kind as 'personal' | 'team', skills: (detOf(a.name)?.skills || []).map((x: any) => x.name) }))} />

      <OtherSkills nodes={nodes} node={node0} invOf={invOf} inProjects={n => new Set((ps.data?.projects || []).map(p => p.cells[n]?.state === 'ok' ? p.cells[n].path : null).filter((x): x is string => !!x))} />

      <h2 id="skills-unmanaged" style={{ marginTop: 18 }}>Unmanaged skills on the machines</h2>
      <div className="box" data-testid="skills-unmanaged">
        <table className="t sk-unm"><thead><tr><th>skill</th><th>where</th><th>description</th><th></th></tr></thead>
          <tbody>{unmanaged.map(({ node, tool, s }) => (
            <tr key={`${node}/${tool.id}/${s.name}`} data-testid="unmanaged-skill" data-node={node} data-tool={tool.id} data-skill={s.name}><td className="mono">{s.name}</td><td className="nowrap">{tool.label} on {node}</td><td className="sk-desc-full">{(() => { const twin = all.find(x => x.s.name === s.name); return twin ? <><b className="sk-twin">{twin.s.hash === s.hash ? 'Same as the armory skill' : 'Differs from the armory skill'} {s.name}.</b> {twin.s.hash === s.hash ? inLibrary ? `Tick ${node} for it in Armory > Library and Longhall takes it over, or remove this copy.` : `Turn ${node} on for it in the map and Longhall takes it over, or remove this copy.` : `Compare before adopting: adopting would overwrite the armory version.`} </> : s.description; })()}</td>
              <td className="nowrap sk-acts">{all.some(x => x.s.name === s.name && x.s.hash === s.hash) ? null : <button className="btn sm" onClick={() => adoptSkill(node, s.name, ov?.armories || [], reload, tool.id)} data-testid="adopt-skill">Adopt into armory</button>}
                <button className="btn sm danger" onClick={() => removeFromMachine(node, tool, s.name, reload)} data-testid="remove-skill">Remove from {node}</button></td></tr>
          ))}
            {inv.data && !unmanaged.length && <tr><td colSpan={4} className="muted">No unmanaged skills.</td></tr>}</tbody></table>
      </div>
    </div>
  );
}

/** 0.17.0: removes an unmanaged skill from a machine (the agent moves it into its armory backups). */
async function removeFromMachine(node: string, tool: ToolInfo, skill: string, after: () => void) {
  const c = await confirmDialog({ title: `Remove ${skill} from ${tool.label} on ${node}?`, confirmLabel: 'Remove', danger: true, body: <><code>{tool.skillsDir}/{skill}</code> on {node} is not managed by Longhall. It is moved into the backups on {node} (<code>~/.local/state/longhall/armory/backups/</code>), not deleted, and the removal is recorded in History. The armory does not change.</> });
  if (!c.ok) return;
  try {
    const r = await api('/api/armory/skills/remove', { body: { node, tool: tool.id, skill, confirm: true } });
    toast(`Removed ${skill} from ${node} (backup ${r.backup})`, 'ok');
    after();
  } catch (e: any) { toast(e.message, 'error', 9000); }
}

/**
 * Every other skill the sessions of one machine see (0.17.0): skills of folders that are not in Projects
 * (.claude/skills of a repository, travel with git) and plugin skills. Read-only; the projects in Projects have their
 * own editable maps above (0.18.0).
 */
function OtherSkills({ nodes, node: node0, invOf, inProjects }: { nodes: ArmoryNode[]; node: string; invOf: (n: string) => any; inProjects: (node: string) => Set<string> }) {
  const [pickedNode, setNode] = useState<string | null>(null);
  const node = pickedNode || node0 || nodes[0]?.name || '';
  const skills: any[] = invOf(node)?.skills || [];
  const home = (p: string) => p.replace(/^\/(Users|home)\/[^/]+/, '~');
  const projects = new Map<string, string[]>();
  const plugins = new Map<string, { names: Set<string>; where: Set<string> }>();
  const pathOf = new Map<string, string>();
  const reg = inProjects(node);
  const [view, setView] = useState<{ key: string; path: string } | null>(null);
  const chip = (key: string, name: string, path?: string) => <button type="button" key={key} className={cls('chip mono sk-chip', view?.key === key && 'cur')} disabled={!path} onClick={() => path && setView(view?.key === key ? null : { key, path })}>{name}</button>;
  for (const s of skills) {
    if (s.scope === 'project' && s.project && !reg.has(home(s.project))) { const l = projects.get(s.project) || []; l.push(s.name); projects.set(s.project, l); pathOf.set(`p:${s.project}:${s.name}`, s.path); }
    if (s.scope === 'plugin' && s.plugin) {
      const i = s.plugin.lastIndexOf(':'); const id = i > 0 && s.plugin.startsWith('/') ? s.plugin.slice(i + 1) : s.plugin; const where = i > 0 && s.plugin.startsWith('/') ? home(s.plugin.slice(0, i)) : 'user';
      const e = plugins.get(id) || { names: new Set(), where: new Set() }; e.names.add(s.name); e.where.add(where); plugins.set(id, e); if (!pathOf.has(`g:${id}:${s.name}`)) pathOf.set(`g:${id}:${s.name}`, s.path);
    }
  }
  return (
    <div className="sk-other" data-testid="skills-other">
      <div className="row" style={{ gap: 10, margin: '18px 0 8px' }}><h2 style={{ margin: 0 }}>Other skills the sessions see</h2>
        <Seg value={node} options={nodes.map(x => ({ v: x.name, label: x.name }))} onChange={setNode} /></div>
      <p className="faint" style={{ margin: '0 0 8px', fontSize: 12.5 }}>Skills of folders that are not in Projects (worktrees, other checkouts) and of installed plugins on {node}: read-only here. Click a name to read it.</p>
      <div className="sk-groups">
        {[...projects].map(([dir, names]) => <div key={dir} className="sk-group"><div className="sk-g-h">Project <span className="mono">{home(dir)}</span> <span className="faint">· .claude/skills in the repository, travels with git ({names.length})</span></div>
          <div className="sk-chips">{names.sort().map(n => chip(`p:${dir}:${n}`, n, pathOf.get(`p:${dir}:${n}`)))}</div>
          {view && view.key.startsWith(`p:${dir}:`) && <NodeSkillView node={node} path={view.path} />}</div>)}
        {[...plugins].map(([id, e]) => <div key={id} className="sk-group"><div className="sk-g-h">Plugin <span className="mono">{id}</span> <span className="faint">· installed {[...e.where].join(', ')} ({e.names.size})</span></div>
          <div className="sk-chips">{[...e.names].sort().map(n => chip(`g:${id}:${n}`, n, pathOf.get(`g:${id}:${n}`)))}</div>
          {view && view.key.startsWith(`g:${id}:`) && <NodeSkillView node={node} path={view.path} />}</div>)}
        {!skills.length && <div className="faint">No inventory of {node} yet (Refresh).</div>}
      </div>
    </div>
  );
}

/** A skill on the node that Longhall does not deliver (project, plugin): its SKILL.md and files, read-only. */
function NodeSkillView({ node, path }: { node: string; path: string }) {
  const f = useApi<any>(`/api/armory/nodes/${encodeURIComponent(node)}/skill?path=${encodeURIComponent(path)}`, [node, path]);
  return <div className="sk-view" data-testid="node-skill-view">
    <div className="faint mono" style={{ fontSize: 11.5, margin: '8px 0 4px' }}>{f.data?.path || path}{f.data?.files?.length > 1 ? ` · ${f.data.files.length} files: ${f.data.files.join(', ')}` : ''}</div>
    <div className="built sk-md">{f.loading && !f.data ? <Loading text="Reading SKILL.md…" /> : f.err ? <div className="faint" style={{ padding: '4px 12px' }}>{/unknown|not supported|skillAt|skill directory|no route/i.test(f.err) ? `Reading it needs the newer agent on ${node} (next release).` : f.err}</div> : <pre className="sk-pre">{f.data?.skillMd}</pre>}</div>
  </div>;
}

/** SKILL.md of the picked skill: read from the armory, editable (saving writes the armory; machines change on deploy). */
function SkillFile({ armory, skill, onSaved, onDirty }: { armory: string; skill: string; onSaved: () => void; onDirty?: (dirty: boolean) => void }) {
  const path = `skills/${skill}/SKILL.md`;
  const f = useApi<any>(`/api/armory/armories/${encodeURIComponent(armory)}/file?path=${encodeURIComponent(path)}`, [armory, skill]);
  const text: string = f.data?.content ?? (typeof f.data === 'string' ? f.data : '');
  // 0.18.0: the dialog edits SKILL.md in place - the text is the editor, Save is on once it changed
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = draft !== null && draft !== text;
  const edit = (v: string) => { setDraft(v); onDirty?.(v !== text); };
  const save = async () => {
    if (!changed) return;
    setSaving(true);
    try { await api(`/api/armory/armories/${encodeURIComponent(armory)}/file`, { body: { path, content: draft } }); toast(`Saved ${armory}:${path} - the machines change on deploy`, 'ok'); setDraft(null); onDirty?.(false); f.reload(); onSaved(); }
    catch (e: any) { toast(e.message, 'error', 9000); }
    finally { setSaving(false); }
  };
  return <div data-testid="skill-md">
    <div className="row" style={{ gap: 8, margin: '0 0 6px' }}><span className="mono" style={{ fontSize: 12 }}>{path}</span><span className="grow" />
      {changed && <button className="btn sm ghost" onClick={() => { setDraft(null); onDirty?.(false); }}>Revert</button>}
      <button className="btn sm primary" onClick={save} disabled={saving || !changed} data-testid="skill-save">{saving ? <span className="spinner" /> : null} Save</button></div>
    {f.loading && !f.data ? <Loading text="Reading SKILL.md…" /> : f.err ? <div className="faint" style={{ padding: '4px 12px' }}>{f.err}</div>
      : <textarea className="input mono layer-text sk-edit" data-testid="skill-edit" value={draft ?? text} onChange={e => edit(e.target.value)} spellCheck={false} />}
  </div>;
}

async function migrate(armory: string, after: () => void) {
  try {
    const r = await api(`/api/armory/armories/${encodeURIComponent(armory)}/migrate`, { body: {} });
    if (!r.edits.length) { toast('Nothing to migrate', 'ok'); return; }
    const c = await confirmDialog({ title: `Migrate ${armory} to one skill list (0.12.0)?`, confirmLabel: 'Migrate', body: <><div>Since 0.12.0 the <code>skills</code> list goes to every enrolled tool; per-tool exclusions live in <code>skills/&lt;name&gt;/longhall.json</code>. This removes the old <code>codex.skills</code> keys:</div>{r.edits.map((e: any) => <div key={e.path} style={{ marginTop: 6 }}><b className="mono">{e.path}</b>{e.notes.map((x: string, i: number) => <div key={i} className="faint" style={{ fontSize: 12 }}>{x}</div>)}<pre className="pre">{e.diff}</pre></div>)}</> });
    if (!c.ok) return;
    const m = await api(`/api/armory/armories/${encodeURIComponent(armory)}/migrate`, { body: { confirm: true } });
    toast(`Migrated ${m.paths.join(', ')} (deploy to apply)`, 'ok');
    after();
  } catch (e: any) { toast(e.message, 'error', 9000); }
}
