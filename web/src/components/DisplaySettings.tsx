// 0.16.30: Settings > Display - how role names show on the panel, the PWA and Android (one setting on the hub).
// 0.18.2: Appearance - the colour theme of this browser (system / light / dark, see theme.ts), with a miniature of the
// panel in each theme.
// 0.18.5: Session tree - how many sessions "Recent" shows (3-30, one setting on the hub).
import { useState } from 'react';
import { Check } from 'lucide-react';
import { useNameStyle, setNameStyle, useRecentCount, setRecentCount } from '../display';
import { RECENT_DEFAULT, RECENT_MIN, RECENT_LIMIT } from '../recent';
import { NAME_STYLES, nameOf, type NameStyle } from '../naming';
import { THEMES, setTheme, useTheme, type Theme } from '../theme';
import { toast } from '../store';
import { cls } from '../util';
import { SetSection } from './SetSection';

// the roles shipped with Longhall, as examples
const EXAMPLES = [{ id: 'jarl', persona: 'Jarl', title: 'Chief of Staff' }, { id: 'builder', persona: 'Sindri', title: 'Builder' }];

/** The panel in miniature: sidebar, a user bubble, an answer, the composer. Fixed colours of one theme. */
function Mini({ tone }: { tone: 'light' | 'dark' }) {
  return (
    <span className={cls('tm', `tm-${tone}`)} aria-hidden>
      <span className="tm-side"><i className="tm-logo" /><i /><i /><i className="cur" /><i /></span>
      <span className="tm-main">
        <i className="tm-bubble" />
        <span className="tm-lines"><i /><i /><i className="short" /></span>
        <span className="tm-input"><b /></span>
      </span>
    </span>
  );
}

function ThemePreview({ id }: { id: Theme }) {
  if (id !== 'system') return <span className="tm-frame"><Mini tone={id} /></span>;
  return <span className="tm-frame tm-split"><Mini tone="light" /><span className="tm-half"><Mini tone="dark" /></span></span>;
}

function Appearance() {
  const theme = useTheme();
  return (
    <SetSection title="Appearance" note="This browser only" testId="theme-settings"
      intro="The phone and the desk can differ: the choice is kept in this browser, not on the hub.">
      <div className="theme-opts" role="radiogroup" aria-label="Theme">
        {THEMES.map(t => (
          <label key={t.id} className={cls('theme-opt', theme === t.id && 'cur')} data-testid={`theme-${t.id}`} title={t.hint}>
            <input type="radio" name="theme" value={t.id} checked={theme === t.id} onChange={() => setTheme(t.id)} />
            <ThemePreview id={t.id} />
            <span className="theme-cap"><b>{t.label}</b>{theme === t.id && <span className="theme-check"><Check size={11} strokeWidth={3} /></span>}</span>
            <span className="theme-hint">{t.hint}</span>
          </label>
        ))}
      </div>
    </SetSection>
  );
}

function RoleNames() {
  const style = useNameStyle();
  const [busy, setBusy] = useState(false);
  const pick = async (s: NameStyle) => {
    if (s === style || busy) return;
    setBusy(true);
    try { await setNameStyle(s); toast(s === 'english' ? 'Roles now show their function only' : 'Roles now show their character with the function', 'ok', 3000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <SetSection title="Role names" note="Every device" testId="display-settings"
      intro="How roles show on the board, in sessions and dialogs, in the phone app (PWA and Android). Role ids (builder, jarl) never change.">
      <div className="names-opts" role="radiogroup" aria-label="Role names">
        {NAME_STYLES.map(o => (
          <label key={o.id} className={cls('names-opt', style === o.id && 'cur')} data-testid={`names-${o.id}`}>
            <input type="radio" name="names" value={o.id} checked={style === o.id} disabled={busy} onChange={() => pick(o.id)} />
            <span className="disp-t"><b>{o.label}{o.id === 'norse' ? <span className="set-default">default</span> : null}</b>
              <span className="disp-d">{o.hint}</span>
              <span className="names-ex">{EXAMPLES.map(e => <span key={e.id} className="chip role">{nameOf(e, o.id).text}</span>)}</span></span>
          </label>
        ))}
      </div>
    </SetSection>
  );
}

const RECENT_COUNTS = Array.from({ length: RECENT_LIMIT - RECENT_MIN + 1 }, (_, i) => RECENT_MIN + i);

function RecentCount() {
  const n = useRecentCount();
  const [busy, setBusy] = useState(false);
  const pick = async (v: number) => {
    if (v === n || busy) return;
    setBusy(true);
    try { await setRecentCount(v); toast(`Recent now shows ${v} sessions`, 'ok', 3000); }
    catch (e: any) { toast(`Not changed: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <SetSection title="Session tree" note="Every device" testId="recent-settings">
      <div className="set-card">
        <label className="set-row set-row-ctl">
          <span className="disp-t"><b>Sessions in Recent</b>
            <span className="disp-d">How many sessions the Recent section above the tree shows, newest first. Sessions needing you come first. {RECENT_MIN} to {RECENT_LIMIT}, {RECENT_DEFAULT} by default.</span></span>
          <select className="input" value={n} disabled={busy} onChange={e => pick(Number(e.target.value))} data-testid="recent-count" aria-label="Sessions in Recent">
            {RECENT_COUNTS.map(v => <option key={v} value={v}>{v}{v === RECENT_DEFAULT ? ' (default)' : ''}</option>)}
          </select>
        </label>
      </div>
    </SetSection>
  );
}

export function DisplaySettings() {
  return <><Appearance /><RoleNames /><RecentCount /></>;
}
