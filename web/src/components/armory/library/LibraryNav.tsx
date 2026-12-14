// Left column of the Library: the private section set apart (lock), the shared sections, and project folders that hold
// skills which are not library items yet; 0.23.4 (C2): "Built-in", the roles bundled with Longhall.
// 0.27.0: project folders that hold agents (.claude/agents) are listed too; the count is skills plus agents.
import { BookMarked, Boxes, FolderGit2, Lock } from 'lucide-react';
import { cls } from '../../../util';
import { navProjects, sectionCount, splitSections, type AgentProject, type Section } from '../../../library';
import type { LibraryC2 } from '../../../libc2';

export type Where = { kind: 'section'; id: string } | { kind: 'project'; id: string } | { kind: 'builtin'; id: string };

export function LibraryNav({ lib, cur, onGo, agentProjects = null }: { lib: LibraryC2; cur: Where | null; onGo: (w: Where) => void; agentProjects?: AgentProject[] | null }) {
  const { private: mine, shared } = splitSections(lib.sections);
  const projects = navProjects(lib.inProjects, agentProjects);
  const isCur = (kind: Where['kind'], id: string) => cur?.kind === kind && cur.id === id;
  const secBtn = (s: Section) => (
    <button key={s.id} className={cls('lib-sec', s.kind === 'private' && 'vault', isCur('section', s.id) && 'cur')} aria-current={isCur('section', s.id) ? 'true' : undefined} onClick={() => onGo({ kind: 'section', id: s.id })} data-testid={`lib-section-${s.id}`}>
      {s.kind === 'private' ? <Lock size={13} /> : <BookMarked size={13} />}<span className="grow">{s.title}</span><span className="lib-n">{sectionCount(s)}</span>
    </button>
  );
  return (
    <nav className="lib-rail" aria-label="Library sections" data-testid="lib-nav">
      {mine.length > 0 && <><div className="lib-rail-label">Private</div>{mine.map(secBtn)}</>}
      {shared.length > 0 && <><div className="lib-rail-label">Shared sections</div>{shared.map(secBtn)}</>}
      {projects.length > 0 && <><div className="lib-rail-label">In project folders</div>{projects.map(p => (
        <button key={p.id} className={cls('lib-sec', isCur('project', p.id) && 'cur')} aria-current={isCur('project', p.id) ? 'true' : undefined} onClick={() => onGo({ kind: 'project', id: p.id })} data-testid={`lib-project-${p.name}`}>
          <FolderGit2 size={13} /><span className="grow">{p.name}</span><span className="lib-n">{p.count}</span>
        </button>
      ))}</>}
      {!!lib.builtin?.roles.length && <><div className="lib-rail-label">Built-in</div>{lib.builtin.roles.map(r => (
        <button key={r.name} className={cls('lib-sec', isCur('builtin', r.name) && 'cur')} aria-current={isCur('builtin', r.name) ? 'true' : undefined} onClick={() => onGo({ kind: 'builtin', id: r.name })} data-testid={`lib-builtin-${r.name}`}>
          <Boxes size={13} /><span className="grow">{r.name}</span>{r.layer && <span className="lib-n" title="You have a layer of this role">layer</span>}
        </button>
      ))}</>}
    </nav>
  );
}
