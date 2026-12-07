// 0.16.27: Settings - the dispatcher's switches (they were above the board) and the audit log (it was in the sidebar's
// footer); 0.16.30: Display (role names). Opened with the gear in the bottom-left corner of the sidebar; #/settings/<tab>, #/audit = the Audit tab.
// 0.18.2: a section rail on the left (a scrollable row on phones) like the armory, sections with serif headings and
// setting rows; Display gained the colour theme (Appearance). 0.26.0: Hub (where it runs, moving it).
import { Bot, ListChecks, Menu, Palette, ScrollText, Server, Users } from 'lucide-react';
import { DispatcherSettings } from './BoardPage';
import { AuditLog } from './AuditPage';
import { DisplaySettings } from './DisplaySettings';
import { ProfilesSettings } from './ProfilesSettings';
import { HubSettings } from './HubSettings';
import { cls } from '../util';

const TABS = [
  { id: 'dispatcher', label: 'Dispatcher', icon: Bot, hint: 'What the dispatcher (the Longhall MCP, e.g. Jarl) may do' },
  { id: 'accounts', label: 'Accounts', icon: Users, hint: 'Profiles: whose Claude, Codex and Antigravity accounts new sessions use' },
  { id: 'hub', label: 'Hub', icon: Server, hint: 'Where the hub runs; move it to an always-on server' },
  { id: 'display', label: 'Display', icon: Palette, hint: 'Theme of this browser; role names and Recent everywhere' },
  { id: 'audit', label: 'Audit log', icon: ScrollText, hint: 'Every write action performed by Longhall' },
];

export function SettingsPage({ tab, onMenu }: { tab: string; onMenu: () => void }) {
  const cur = TABS.some(t => t.id === tab) ? tab : 'dispatcher';
  return (
    <div className="page" data-testid="settings-page"><div className="page-inner settings-inner">
      <div className="row"><button className="btn ghost icon only-mobile" onClick={onMenu}><Menu size={18} /></button><h1 className="grow">Settings</h1></div>
      <div className="settings-layout">
        <nav className="settings-nav" role="tablist" aria-label="Settings" data-testid="settings-tabs">
          {TABS.map(t => (
            <a key={t.id} role="tab" aria-selected={cur === t.id} href={`#/settings/${t.id}`} title={t.hint} className={cls('settings-tab', cur === t.id && 'cur')} data-tab={t.id}>
              <t.icon size={15} className="st-ico" aria-hidden />
              <span className="st-txt"><span className="st-label">{t.label}</span><span className="st-hint">{t.hint}</span></span>
            </a>
          ))}
          {/* 0.20.0: the first-run setup, reopened any time */}
          <a href="#/welcome" className="settings-tab" data-testid="settings-setup" title="The first-run steps: coding tools, folders, phone, other computers">
            <ListChecks size={15} className="st-ico" aria-hidden />
            <span className="st-txt"><span className="st-label">Setup guide</span><span className="st-hint">The first-run steps, any time</span></span>
          </a>
        </nav>
        <div className="settings-main" key={cur}>
          {cur === 'dispatcher' && <DispatcherSettings />}
          {cur === 'accounts' && <ProfilesSettings />}
          {cur === 'hub' && <HubSettings />}
          {cur === 'display' && <DisplaySettings />}
          {cur === 'audit' && <AuditLog />}
        </div>
      </div>
    </div></div>
  );
}
