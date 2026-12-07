// Library (0.19.0 read-only view, 0.23.0 the library design): the armories as one library. Sections hold skills and
// roles; the private section is set apart. The source marker says whether skills and roles follow bindings.json or the
// node mappings ("Use bindings.json" writes the file). Each item shows and edits WHERE IT GOES (targets x machines,
// project rows with their mode and place states), TOOLS, roles, its files (Edit SKILL.md); Import brings a skill in from
// a project folder, a machine or a git repository; a skill only in a repository can be connected to the library. The
// deploy bar lists what waits for deploy and deploys it to every linked place; "Visibility" saves and compares what
// sessions see. Writes go through ./library/editing.tsx, data shaping lives in ../../library.ts and ../../libedit.ts.
// 0.23.3 (C1): the screen shows the library view as soon as it arrives (a skeleton of the three columns before that);
// the pending list loads next to it and adds its marks when it comes; Refresh asks the hub for fresh data (fresh=1).
// 0.23.4 (C2): the Built-in group lists the roles bundled with Longhall (./library/BuiltinDetail.tsx).
import { useEffect, useState } from 'react';
import { AlertTriangle, Check } from 'lucide-react';
import { groupedRoles, matches, readableNote, rolePlaceSummary, skillPlaceSummary, type LibraryData } from '../../library';
import { libKey, pendingKeys } from '../../libedit';
import { ErrBox, Loading, RefreshBtn, useApi } from './common';
import { LibraryNav, type Where } from './library/LibraryNav';
import { LibraryList, type ListItem } from './library/LibraryList';
import { SkillDetail } from './library/SkillDetail';
import { RoleDetail } from './library/RoleDetail';
import { BuiltinDetail } from './library/BuiltinDetail';
import type { LibraryC2 } from '../../libc2';
import { ProjectSkillDetail } from './library/ProjectSkillDetail';
import { DeployBar } from './library/DeployBar';
import { SourceBar } from './library/SourceBar';
import { VisibilityBlock } from './library/VisibilityBlock';
import { ImportPopover } from './library/ImportPopover';
import { forgetProjects, useEditor, useReturnFocus } from './library/editing';
import { rememberLibrarySource } from './library/shared';

export type { LibraryData };

export function LibraryTab() {
  const q = useApi<LibraryData>('/api/armory/library', [], 'fresh=1');
  const ed = useEditor(q);
  const lib = q.data as LibraryC2 | null;
  useEffect(() => { if (lib) rememberLibrarySource(lib.source); }, [lib]);
  const [where, setWhere] = useState<Where | null>(null);
  const [tab, setTab] = useState<'skills' | 'roles'>('skills');
  const [pick, setPick] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [importing, setImporting] = useState(false);
  const mark = useReturnFocus(importing);
  const cur: Where | null = where || (lib?.sections[0] ? { kind: 'section', id: lib.sections[0].id } : null);
  const sec = cur?.kind === 'section' ? lib?.sections.find(s => s.id === cur.id) || null : null;
  const proj = cur?.kind === 'project' ? lib?.inProjects.find(p => p.id === cur.id) || null : null;
  const builtin = cur?.kind === 'builtin' ? lib?.builtin?.roles || [] : null;
  const go = (w: Where) => { setWhere(w); setPick(w.kind === 'builtin' ? w.id : null); setFind(''); setImporting(false); if (w.kind === 'project') setTab('skills'); };
  const selKey = `${where?.kind}:${where?.id}:${tab}:${pick}`;
  useEffect(() => { ed?.clear(); }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (section: string, kind: 'skills' | 'roles', name: string) => { setWhere({ kind: 'section', id: section }); setTab(kind); setFind(''); setPick(name); };

  if (!lib || !ed) return q.err ? <><ErrBox err={q.err} /><div className="row"><RefreshBtn loading={q.loading} label="Try again" onClick={() => q.reload(true)} /></div></> : <LibrarySkeleton />;
  const refresh = () => { forgetProjects(); q.reload(true); ed.reloadPending(true); };
  const dots = pendingKeys(ed.pending);
  const waiting = (kind: 'skill' | 'role', name: string) => !!sec && !!dots?.has(libKey(sec.id, kind, name));
  const items: ListItem[] = builtin
    ? builtin.filter(r => matches(r, find)).map(r => ({ name: r.name, sub: `built-in · ${r.machines.filter(m => m.present).map(m => m.node).join(', ') || 'no machine answered'}${r.layer ? ' · your layer' : ''}` }))
    : proj
    ? proj.skills.filter(s => matches(s, find)).map(s => ({ name: s.name, sub: `in repo · ${[...new Set(s.copies.map(c => c.node))].join(', ')}` }))
    : !sec ? [] : tab === 'skills'
      ? sec.skills.filter(s => matches(s, find)).map(s => ({ name: s.name, sub: skillPlaceSummary(lib, sec.id, s), waiting: waiting('skill', s.name) }))
      : groupedRoles(lib, sec.roles.filter(r => matches(r, find))).map(({ role: r, group }) => ({ name: r.name, sub: rolePlaceSummary(lib, r), waiting: waiting('role', r.name), group }));
  const shown = pick && items.some(i => i.name === pick) ? pick : items[0]?.name || null;
  const skill = sec && tab === 'skills' ? sec.skills.find(s => s.name === shown) : undefined;
  const role = sec && tab === 'roles' ? sec.roles.find(r => r.name === shown) : undefined;
  const pskill = proj ? proj.skills.find(s => s.name === shown) : undefined;
  const brole = builtin ? builtin.find(r => r.name === shown) : undefined;
  const empty = find.trim() ? 'Nothing matches.' : proj ? 'No skills in this project.' : tab === 'roles' ? 'No roles in this section yet.' : 'No skills in this section yet.';
  const done = ed.msg('import-done');

  return (
    <div className="lib" data-testid="armory-library">
      <div className="row lib-intro">
        <span className="faint grow">Changes are saved in the library at once; the machines get them when you deploy.</span>
        {ed.pendingLoading && !ed.pending && !ed.pendingErr && <span className="faint lib-checking" role="status" data-testid="lib-pending-checking"><span className="spinner" /> Checking for changes to deploy</span>}
        <RefreshBtn loading={q.loading} onClick={refresh} />
      </div>
      <SourceBar lib={lib} onWritten={refresh} />
      <ErrBox err={q.err} />
      {lib.loadErrors.map(e => <div className="warn" key={e.name}><AlertTriangle size={16} /><div>{e.name}: {e.error}</div></div>)}
      {lib.projectsError && <div className="warn"><AlertTriangle size={16} /><div>Project folders were not read: {lib.projectsError}</div></div>}
      {lib.sections.filter(s => s.errors.length).map(s => <div className="warn" key={`e-${s.id}`}><AlertTriangle size={16} /><div>{s.title}: {s.errors.map(e => readableNote(lib, e)).join('; ')}</div></div>)}
      {done && <div className="lib-done" role="status" data-testid="lib-import-done"><Check size={14} /> {done.text}</div>}
      <div className="lib-frame">
        <DeployBar ed={ed} />
        <div className="lib-grid">
          <LibraryNav lib={lib} cur={cur} onGo={go} />
          <LibraryList
            tabs={sec ? { skills: sec.skills.length, roles: sec.roles.length } : null} tab={tab} onTab={v => { setTab(v); setPick(null); setFind(''); }}
            find={find} onFind={setFind} items={items} grouped={tab === 'roles' && !proj && !!sec?.roles.some(r => r.project)} shown={shown} onPick={n => { setPick(n); if (builtin) setWhere({ kind: 'builtin', id: n }); }} emptyText={empty}
            canImport={!!sec} importOpen={importing} onImport={el => { mark(el); setImporting(x => !x); ed.say('import', null); }}
            popover={importing && sec ? <ImportPopover key={sec.id} ed={ed} sec={sec} onClose={() => setImporting(false)} onDone={name => { setImporting(false); show(sec.id, 'skills', name); }} /> : null} />
          <div className="lib-detail" data-testid="lib-detail">
            {skill && sec && <SkillDetail key={`${sec.id}/${skill.name}`} ed={ed} s={skill} sec={sec} />}
            {role && sec && <RoleDetail key={`${sec.id}/${role.name}`} ed={ed} r={role} sec={sec} onBuiltin={name => go({ kind: 'builtin', id: name })} />}
            {brole && <BuiltinDetail key={`builtin/${brole.name}`} ed={ed} r={brole} onOpenLayer={(section, name) => show(section, 'roles', name)} />}
            {pskill && proj && <ProjectSkillDetail key={`${proj.id}/${pskill.name}`} ed={ed} s={pskill} p={proj} onConnected={(section, name) => show(section, 'skills', name)} />}
            {!skill && !role && !pskill && !brole && <p className="faint lib-empty">Pick an item from the list.</p>}
          </div>
        </div>
      </div>
      <VisibilityBlock lib={lib} />
    </div>
  );
}

/** First load: the three columns as quiet placeholders and one status line, never an empty page. */
function LibrarySkeleton() {
  const bars = (n: number, cls: string) => Array.from({ length: n }, (_, i) => <span key={i} className={`lib-skel-bar ${cls}`} />);
  return (
    <div className="lib" data-testid="lib-skeleton" aria-busy="true">
      <div className="row lib-intro"><Loading text="Reading the library…" /></div>
      <div className="lib-frame lib-skel" aria-hidden="true">
        <div className="lib-grid">
          <div className="lib-rail">{bars(4, 'sm')}</div>
          <div className="lib-list">{bars(7, '')}</div>
          <div className="lib-detail">{bars(1, 'lg')}{bars(5, '')}</div>
        </div>
      </div>
    </div>
  );
}
