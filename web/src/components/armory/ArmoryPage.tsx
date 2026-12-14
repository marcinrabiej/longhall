// Armory (0.17.0 layout): what Longhall writes into the agent tools on every machine. The sections are grouped by
// what you do there: Canon (what is distributed: rules, skills, MCP servers, settings), Changes (what waits: deploy,
// proposals, drift), Machines (read-only views of what is on them) and Setup (armories, teams, history). Overview is
// the landing page: machines and tools, what waits for you, what the canon holds and what is not managed here.
import { Menu, Shield, UploadCloud, BookMarked, ArrowRight, BookText, Puzzle, PlugZap, SlidersHorizontal, Ban, LayoutDashboard, Inbox, FileWarning, Boxes, Columns2, ShieldCheck, Library, Users, History, Clock } from 'lucide-react';
import { useApi, Loading, Overview, ErrBox, NodeState, toolsOf } from './common';
import { InventoryTab, DifferencesTab } from './Inventory';
import { RulesTab, useDetails, McpIntro, SettingsIntro } from './Rules';
import { DriftTab } from './Drift';
import { SkillsTab } from './Skills';
import { LibraryTab } from './Library';
import { McpTab } from './Mcp';
import { SettingsTab } from './Settings';
import { ApprovalsTab } from './Approvals';
import { TeamsTab } from './Teams';
import { ArmoriesTab, HistoryTab } from './Registry';
import { ProposalsTab, autoWindow, needsClick, useOpenProposals, usePendingDeploy, type PendingDeploy } from './Proposals';
import { NodePreview } from './Preview';
import { ArmoryActionBar } from './ActionBar';
import { useEffect, useState, type ReactNode } from 'react';
import { cls, fmtTime } from '../../util';
import { api } from '../../api';
import { onEvent, toast } from '../../store';

interface Sec { id: string; label: string; hint: string; icon?: any }
export const GROUPS: { group: string | null; hint?: string; items: Sec[] }[] = [
  { group: null, items: [{ id: 'overview', label: 'Overview', hint: 'machines and tools, what waits for you, what the canon holds', icon: LayoutDashboard },
    { id: 'library', label: 'Library', hint: 'sections with skills and roles, and where each one goes', icon: BookMarked }] },
  { group: 'Canon', hint: 'what Longhall distributes', items: [
    { id: 'rules', label: 'Rules', hint: 'layers that build CLAUDE.md, AGENTS.md and GEMINI.md on every machine', icon: BookText },
    { id: 'skills', label: 'Skills', hint: 'armory skills per machine, delivered to every enrolled tool', icon: Puzzle },
    { id: 'mcp', label: 'MCP servers', hint: 'MCP servers in the canon, per machine and tool', icon: PlugZap },
    { id: 'settings', label: 'Settings', hint: 'settings.json fragments owned by Longhall', icon: SlidersHorizontal },
  ] },
  { group: 'Changes', hint: 'what waits for you', items: [
    { id: 'deploy', label: 'Deploy', hint: 'changes in the armory that are not on the machines yet', icon: UploadCloud },
    { id: 'proposals', label: 'Proposals', hint: 'changes proposed by sessions, waiting for your decision', icon: Inbox },
    { id: 'drift', label: 'Drift', hint: 'managed files someone changed on a machine', icon: FileWarning },
  ] },
  { group: 'Machines', hint: 'read-only', items: [
    { id: 'inventory', label: 'Inventory', hint: 'everything each tool has on each machine, managed or not', icon: Boxes },
    { id: 'differences', label: 'Differences', hint: 'what differs between machines', icon: Columns2 },
    { id: 'approvals', label: 'Learned approvals', hint: '"allow always" rules across machines, promote to a policy', icon: ShieldCheck },
  ] },
  { group: 'Setup', items: [
    { id: 'armories', label: 'Armories', hint: 'registered armories, where they live, auto-commit', icon: Library },
    { id: 'teams', label: 'Teams', hint: 'team armories, members, invitations, directory mappings', icon: Users },
    { id: 'history', label: 'History', hint: 'who changed or deployed what, when', icon: History },
  ] },
];
/** Every section id (old links: #/armory/layers is Rules). */
export const TABS: Sec[] = GROUPS.flatMap(g => g.items);
const ALIAS: Record<string, string> = { layers: 'rules' };

export function ArmoryPage({ tab, sub, onMenu }: { tab: string; sub?: string; onMenu: () => void }) {
  const ov = useApi<Overview>('/api/armory');
  const want = ALIAS[tab] || tab;
  const cur = TABS.some(t => t.id === want) ? want : 'overview';
  const o = ov.data;
  const reload = () => ov.reload();
  const openProposals = useOpenProposals();
  const [pend, reloadPend] = usePendingDeploy();
  const changed = () => { reload(); reloadPend(true); };
  const count: Record<string, number> = { deploy: needsClick(pend), proposals: openProposals };
  const title = TABS.find(t => t.id === cur)!;
  return (
    <div className="page" data-testid="armory-page"><div className="page-inner armory-inner">
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1 className="grow"><Shield size={18} style={{ verticalAlign: -3 }} /> Armory</h1></div>
      <p className="lead">What Longhall writes into the agent tools ({toolsOf(o).map(t => t.label).join(', ')}) on every machine. Files inside project repositories are not managed here.</p>
      {/* 0.27.1: what waits for you, with Deploy all and Approve all, above every section */}
      <ArmoryActionBar pend={pend} onChanged={changed} />
      <div className="armory-layout">
        <nav className="armory-nav" role="tablist" data-testid="armory-tabs" aria-label="Armory sections">
          {GROUPS.map((g, gi) => (
            <div key={gi} className={cls('an-group', !g.group && 'top')}>
              {g.group && <div className="an-label" title={g.hint} aria-hidden="true">{g.group}</div>}
              {g.items.map(t => { const I = t.icon; return <a key={t.id} role="tab" aria-selected={cur === t.id} href={`#/armory/${t.id}`} title={t.hint} className={cls('armory-tab', cur === t.id && 'cur')} data-tab={t.id}>
                {I && <I size={15} className="an-ico" />}
                <span className="grow">{t.label}</span>
                {count[t.id] > 0 && <span className={cls('pill-n', t.id === 'deploy' && 'undeployed')} data-testid={t.id === 'proposals' ? 'proposals-open' : `tab-count-${t.id}`}>{count[t.id]}</span>}
              </a>; })}
            </div>
          ))}
        </nav>
        <main className="armory-main">
          {cur !== 'overview' && <div className="armory-sec-head"><h2>{title.label}</h2><span className="faint">{title.hint}</span></div>}
          <ErrBox err={ov.err} />
          {!o && !ov.err && !['library', 'proposals', 'differences', 'history'].includes(cur) ? <Loading text="Reading the armories and the machines…" /> : <>
          {cur === 'overview' && <ArmoryOverview ov={o} pend={pend} openProposals={openProposals} onChanged={changed} />}
          {cur === 'library' && <LibraryTab />}
          {cur === 'rules' && <RulesTab ov={o} onChanged={changed} pend={pend} openProposals={openProposals} />}
          {cur === 'skills' && <SkillsTab ov={o} pend={pend} onChanged={changed} />}
          {cur === 'mcp' && <><McpIntro tools={toolsOf(o)} /><McpTab ov={o} /></>}
          {cur === 'settings' && <><SettingsIntro /><SettingsTab ov={o} /></>}
          {cur === 'deploy' && <DeployTab ov={o} pend={pend} onChanged={changed} />}
          {cur === 'proposals' && <ProposalsTab id={sub && /^\d+$/.test(sub) ? Number(sub) : undefined} />}
          {cur === 'drift' && <DriftTab ov={o} />}
          {cur === 'inventory' && <InventoryTab ov={o} />}
          {cur === 'differences' && <DifferencesTab />}
          {cur === 'approvals' && <ApprovalsTab ov={o} />}
          {cur === 'armories' && <ArmoriesTab ov={o} onChanged={reload} />}
          {cur === 'teams' && <TeamsTab ov={o} onChanged={reload} />}
          {cur === 'history' && <HistoryTab />}
          </>}
        </main>
      </div>
    </div></div>
  );
}

/** Undeployed changes per machine with "Review and deploy" (0.16.9 box, kept on Overview and Deploy). */
function Undeployed({ ov, pend, onChanged, openAll = false }: { ov: Overview | null; pend: PendingDeploy | null; onChanged: () => void; openAll?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const list = (pend?.nodes || []).filter(x => x.count > 0);
  const names = (items: PendingDeploy['nodes'][number]['items']) => `${items.slice(0, 6).map(i => `${i.action} ${i.item}`).join(', ')}${items.length > 6 ? `, +${items.length - 6}` : ''}`;
  return <>
    {list.map(x => {
      const auto = x.items.filter(i => i.auto), manual = x.items.filter(i => !i.auto);
      // 0.23.13: nothing here waits for a click - the automatic deploy takes all of it; a calm line, the preview on demand
      if (!manual.length) return (
        <div key={x.node} className="undeployed-box auto" data-testid="undeployed-auto" data-node={x.node}>
          <div className="row">
            <Clock size={16} />
            <span className="grow"><b>{x.node}: {auto.length} change{auto.length === 1 ? '' : 's'} on the way, no click needed</b> <span className="faint">({names(auto)})</span>
              <span className="disp-d">Deployed automatically {autoWindow(pend)} after the last edit.</span></span>
            <button className="btn sm" onClick={() => setOpen(open === x.node ? null : x.node)} data-testid="undeployed-auto-show">{open === x.node ? 'Hide' : 'Show'}</button>
          </div>
          {open === x.node && <div style={{ marginTop: 8 }}><NodePreview node={x.node} n={ov?.nodes.find(nn => nn.name === x.node)} onChanged={onChanged} /></div>}
        </div>
      );
      return (
        <div key={x.node} className="undeployed-box" data-testid="undeployed" data-node={x.node}>
          <div className="row">
            <UploadCloud size={16} />
            <span className="grow"><b>{x.node}: {manual.length} change{manual.length === 1 ? '' : 's'} not deployed</b> <span className="faint">({names(manual)})</span>
              {auto.length > 0 && <span className="disp-d" data-testid="undeployed-auto-part">{auto.length} more {auto.length === 1 ? 'is' : 'are'} deployed automatically {autoWindow(pend)} after the last edit ({names(auto)}).</span>}</span>
            {!openAll && <button className="btn sm primary" onClick={() => setOpen(open === x.node ? null : x.node)} data-testid="undeployed-review">{open === x.node ? 'Hide' : 'Review and deploy'}</button>}
          </div>
          {(openAll || open === x.node) && <div style={{ marginTop: 8 }}><NodePreview node={x.node} n={ov?.nodes.find(nn => nn.name === x.node)} onChanged={onChanged} /></div>}
        </div>
      );
    })}
  </>;
}

interface AutoDeployState { enabled: boolean; changedAt: string | null; changedBy: string | null; intervalSec: number; last: { at: string; node: string; items: string[]; ok: boolean; error?: string }[] }

/** 0.23.11: the switch of the automatic deploy of skill and role changes, with the last automatic deploy. */
function AutoDeploySwitch() {
  const [st, setSt] = useState<AutoDeployState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = () => api<AutoDeployState>('/api/armory/auto-deploy').then(r => { if (alive) setSt(r); }, () => {});
    load();
    const off = onEvent(ev => { if ((ev.type === 'armory' && ev.reason === 'auto-deploy') || (ev.type === 'settings' && ev.key === 'armory.autoDeploy')) load(); });
    return () => { alive = false; off(); };
  }, []);
  const change = async (on: boolean) => {
    setBusy(true);
    try { setSt(await api<AutoDeployState>('/api/armory/auto-deploy', { body: { enabled: on } })); toast(on ? 'Skill and role changes are deployed automatically' : 'Automatic deploy is off', 'ok', 3500); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  const last = st?.last?.[0];
  return (
    <div className="set-card" style={{ marginBottom: 12 }}>
      <label className="set-row">
        <span className="disp-t">
          <b>Deploy skill and role changes automatically</b>
          <span className="disp-d">A changed skill or role reaches its machines {Math.max(1, Math.round((st?.intervalSec || 120) / 60))} to {2 * Math.max(1, Math.round((st?.intervalSec || 120) / 60))} minutes after the last edit; until then it is listed below as on the way. Rules, MCP servers and settings always wait for Deploy. A change made on a machine is never overwritten.</span>
          {last && <span className="disp-d" style={last.ok ? undefined : { color: 'var(--red)' }} data-testid="auto-deploy-last" data-ok={last.ok ? '1' : '0'}>
            Last automatic deploy: {fmtTime(last.at)}, {last.node}, {last.items.length} item{last.items.length === 1 ? '' : 's'}{last.ok ? '' : ` - failed: ${last.error || 'unknown error'}`}
          </span>}
        </span>
        <span className="rt-switch-wrap"><input type="checkbox" role="switch" checked={!!st?.enabled} disabled={!st || busy} onChange={e => change(e.target.checked)} data-testid="auto-deploy-toggle" /><span className="rt-switch" aria-hidden /></span>
      </label>
    </div>
  );
}

function DeployTab({ ov, pend, onChanged }: { ov: Overview | null; pend: PendingDeploy | null; onChanged: () => void }) {
  const list = (pend?.nodes || []).filter(x => x.count > 0);
  // the previews below are read again after an armory event (an automatic deploy changed a machine)
  const [gen, setGen] = useState(0);
  useEffect(() => onEvent(ev => { if (ev.type === 'armory') setGen(g => g + 1); }), []);
  return (
    <div data-testid="armory-deploy">
      <AutoDeploySwitch />
      {pend && !list.length && <div className="info-box" data-testid="deploy-nothing">Every enrolled machine has what the armory builds. Nothing to deploy.</div>}
      {pend && list.length > 0 && needsClick(pend) === 0 && <div className="info-box" data-testid="deploy-nothing-for-you">Nothing waits for you here.</div>}
      {!pend && <div className="row muted"><span className="spinner" /> checking the machines…</div>}
      <Undeployed key={gen} ov={ov} pend={pend} onChanged={onChanged} openAll />
      {(pend?.nodes || []).filter(x => x.error).map(x => <div key={x.node} className="warn"><div>{x.node}: {x.error}</div></div>)}
    </div>
  );
}

function ArmoryOverview({ ov, pend, openProposals, onChanged }: { ov: Overview | null; pend: PendingDeploy | null; openProposals: number; onChanged: () => void }) {
  const tools = toolsOf(ov);
  const nodes = ov?.nodes || [];
  const names = (ov?.armories || []).filter(a => !a.error).map(a => a.name);
  const det = useDetails(names);
  const ds = Object.values(det.data).filter(d => !d.error) as any[];
  const sum = (f: (d: any) => number) => ds.reduce((n, d) => n + f(d), 0);
  const layers = sum(d => (d.layers || []).filter((l: any) => l.path.startsWith('rules/') && l.content.replace(/<!--[\s\S]*?-->/g, '').trim()).length);
  const skills = sum(d => (d.skills || []).length);
  const mcp = sum(d => (d.mcp || []).length);
  const frags = sum(d => (d.fragments || []).length);
  const pendOf = (node: string) => needsClick(pend, node);
  const waiting = needsClick(pend) + openProposals;
  const enrolledTargets = nodes.reduce((n, x) => n + tools.filter(t => (t.id === 'claude' ? x.enrolled : x.tools?.[t.id]?.enrolled)).length, 0);
  return (
    <div data-testid="armory-overview">
      <h2 className="ov-h">Machines and tools</h2>
      <div className="ov-machines">
        {nodes.map(n => (
          <div key={n.name} className="ov-machine" data-testid="armory-node-chip" data-node={n.name} data-enrolled={n.enrolled ? '1' : '0'} data-available={n.available ? '1' : '0'}>
            <div className="row" style={{ gap: 6 }}>
              <span className={cls('conn-dot', n.available ? 'online' : 'offline')} /><b className="grow">{n.name}</b>
              {pendOf(n.name) > 0 && <a className="badge undeployed" href="#/armory/deploy" data-testid="armory-node-undeployed" title={`${pendOf(n.name)} change${pendOf(n.name) === 1 ? '' : 's'} not deployed on ${n.name}`}>{pendOf(n.name)} to deploy</a>}
              <NodeState n={n} />
            </div>
            <div className="faint" style={{ fontSize: 12 }}>{n.platform || ''}{n.agentVersion ? ` · agent ${n.agentVersion}` : ''}</div>
            <table className="ov-tools"><tbody>
              {tools.map(t => { const te = t.id === 'claude' ? { enrolled: n.enrolled, ...(n.tools?.claude || {}) } : n.tools?.[t.id]; return (
                <tr key={t.id} data-tool={t.id}>
                  <td>{t.label}</td>
                  <td>{!n.available ? <span className="faint">-</span> : te?.enrolled ? <span className="tstate ok">managed</span> : te?.available === false ? <span className="faint" title={te.reason || ''}>not available</span> : <span className="tstate off">not managed</span>}</td>
                  <td className="faint mono" style={{ fontSize: 11.5 }}>{(te as any)?.version || ''}</td>
                </tr>); })}
            </tbody></table>
          </div>
        ))}
        {!nodes.length && <div className="faint">No machine connected.</div>}
      </div>

      <h2 className="ov-h">Waiting for you</h2>
      {waiting === 0 && pend && <div className="faint" data-testid="ov-nothing">Nothing: every enrolled machine has what the armory builds and no session proposed a change.</div>}
      {openProposals > 0 && <a className="info-box ov-link" href="#/armory/proposals">{openProposals} proposed change{openProposals === 1 ? '' : 's'} from sessions: accept or reject <ArrowRight size={13} style={{ verticalAlign: -2 }} /></a>}
      <Undeployed ov={ov} pend={pend} onChanged={onChanged} />

      <h2 className="ov-h">What the canon holds</h2>
      <div className="ov-canon">
        <CanonCard href="#/armory/rules" icon={<BookText size={16} />} title="Rules" n={layers} unit="layer" text={<>build one rules file per tool on each machine ({tools.map(t => t.rulesFile.split('/').pop()).join(', ')}); {enrolledTargets} file{enrolledTargets === 1 ? '' : 's'} managed now</>} />
        <CanonCard href="#/armory/skills" icon={<Puzzle size={16} />} title="Skills" n={skills} unit="skill" text={<>copied into each tool's skills folder ({tools.map(t => t.skillsDir).join(', ')})</>} />
        <CanonCard href="#/armory/mcp" icon={<PlugZap size={16} />} title="MCP servers" n={mcp} unit="server" text={<>written into each tool's user config, secrets stay on the machine</>} />
        <CanonCard href="#/armory/settings" icon={<SlidersHorizontal size={16} />} title="Settings" n={frags} unit="fragment" text={<>keys Longhall owns in Claude Code's settings.json</>} />
      </div>
      <div className="ov-not" data-testid="ov-not-managed">
        <Ban size={15} />
        <div><b>Not managed here.</b> Each tool also reads files Longhall never touches: the project's own CLAUDE.md, AGENTS.md or GEMINI.md and its skills and .mcp.json (they travel with git), plugins installed in the tool, the rest of settings.json and config.toml (permissions, hooks, model), and tools built into the app. The Inventory shows them read-only.</div>
      </div>
      <ErrBox err={det.err} />
    </div>
  );
}

function CanonCard({ href, icon, title, n, unit, text }: { href: string; icon: ReactNode; title: string; n: number; unit: string; text: ReactNode }) {
  return (
    <a className="ov-card" href={href} data-testid="ov-card">
      <div className="row" style={{ gap: 6 }}>{icon}<b className="grow">{title}</b><ArrowRight size={14} className="faint" /></div>
      <div className="ov-n">{n} <span>{unit}{n === 1 ? '' : 's'}</span></div>
      <div className="faint" style={{ fontSize: 12.5 }}>{text}</div>
    </a>
  );
}

