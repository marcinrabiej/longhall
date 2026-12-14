// Middle column of the Library: Skills / Roles tabs, search, Import (a popover with three sources, rendered by the
// parent below the tools) and the rows with their place summary. A row whose item waits for a deploy gets the amber dot.
// Roles (0.23.3) are grouped under "Global" and their project's name when some role belongs to a project.
// 0.27.0: a third tab, Agents, in a section (Skills / Roles / Agents) and in a project folder (Skills / Agents).
import { Fragment, type ReactNode } from 'react';
import { Download, Search } from 'lucide-react';
import { cls } from '../../../util';
import { Seg } from '../common';

export interface ListItem { name: string; sub: string; waiting?: boolean; group?: string }
export type ListTab = 'skills' | 'roles' | 'agents';
const TAB_LABEL: Record<ListTab, string> = { skills: 'Skills', roles: 'Roles', agents: 'Agents' };

export function LibraryList({ tabs, tab, onTab, find, onFind, items, shown, onPick, emptyText, canImport, importOpen, onImport, popover, grouped }: {
  /** the tabs shown, in this order, with their counts (a tab left out is not shown) */
  tabs: Partial<Record<ListTab, number>> | null; tab: ListTab; onTab: (t: ListTab) => void;
  find: string; onFind: (s: string) => void; items: ListItem[]; shown: string | null; onPick: (name: string) => void; emptyText: string;
  canImport: boolean; importOpen?: boolean; onImport?: (opener: HTMLElement) => void; popover?: ReactNode; grouped?: boolean;
}) {
  return (
    <div className="lib-list" data-testid="lib-list">
      {tabs && <Seg value={tab} onChange={onTab} testid="lib-kind" options={(['skills', 'roles', 'agents'] as ListTab[]).filter(t => tabs[t] !== undefined).map(t => ({ v: t, label: `${TAB_LABEL[t]} ${tabs[t]}` }))} />}
      <div className="lib-ltools">
        <label className="lib-search"><Search size={13} /><input aria-label="Search this section" placeholder="Search this section" value={find} onChange={e => onFind(e.target.value)} data-testid="lib-search" /></label>
        {canImport && <button className="btn sm" aria-expanded={!!importOpen} onClick={e => onImport?.(e.currentTarget)} data-testid="lib-import"><Download size={13} /> Import</button>}
      </div>
      {popover}
      <div className="lib-rows">
        {items.map((i, n) => <Fragment key={i.name}>
          {grouped && i.group && i.group !== items[n - 1]?.group && <div className="lib-group" data-testid={`lib-role-group-${i.group}`}>{i.group}</div>}
          <button className={cls('lib-row', shown === i.name && 'cur')} aria-current={shown === i.name ? 'true' : undefined} onClick={() => onPick(i.name)} data-testid={`lib-item-${i.name}`}>
            <span className="n">{i.waiting && <i className="lib-dot" title="Waiting for deploy" aria-label="Waiting for deploy" role="img" data-testid={`lib-dot-${i.name}`} />}{i.name}</span>
            <span className="s">{i.sub}</span>
          </button>
        </Fragment>)}
        {!items.length && <p className="faint lib-empty">{emptyText}</p>}
      </div>
    </div>
  );
}
