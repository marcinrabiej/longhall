// A role's prompt, files and settings (0.23.4, C2 section 2): "View prompt" and "Edit prompt" open ROLE.md in the large
// viewer / editor (GET and POST /api/armory/library/role), a role that extends another gets the switch "Replace the base
// prompt", the title, description, model and effort are saved through POST /api/armory/library/role-settings, and the
// skills the role carries itself (skills/<x>/...) are listed with view and edit. A hub without these routes leaves the
// prompt readable through the armory file route and the rest disabled.
import { useEffect, useState } from 'react';
import { Eye, FilePen, Save } from 'lucide-react';
import { api, ApiError } from '../../../api';
import { isStale } from '../../../libedit';
import {
  REPLACE_HELP, ROLE_EDITABLE, roleOwnSkills, roleSaveBody, roleSettingsBody, roleSettingsForm, roleUrl, viewerFiles, type RoleRead, type RoleSettingsForm,
} from '../../../libc2';
import { MODELS, EFFORTS } from '../../SessionPanel';
import type { LibRole } from '../../../library';
import { useApi } from '../common';
import { FileViewer } from './FileViewer';
import { TextEditor, type EditFile, type SaveAnswer } from './TextEditor';
import { MsgLine, useReturnFocus, type Editor } from './editing';

type Open = { kind: 'view' | 'edit'; path: string } | null;

/** The newest settingsHash of a role: the library view a write answered with, else what the role read gave. */
const settingsHashOf = (ed: Editor, section: string, role: string, read: RoleRead | null) =>
  ed.current().sections.find(s => s.id === section)?.roles.find(r => r.name === role)?.settingsHash || read?.settingsHash || null;

/** Reads a role's files once per opening; `null` while reading. */
export function useRoleRead(section: string, role: string) {
  return useApi<RoleRead>(roleUrl(section, role), [section, role]);
}

/** The editor of a role's files (ROLE.md first), saving the changed files with the role's hash. */
export function RoleFilesEditor({ ed, section, role, initial, title, onClose, onSaved }: { ed: Editor; section: string; role: string; initial?: string | null; title?: React.ReactNode; onClose: () => void; onSaved?: (text: string) => void }) {
  const [read, setRead] = useState<RoleRead | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<RoleRead>(roleUrl(section, role)).then(r => { if (live) setRead(r); }, e => { if (live) { setErr(e.message); ed.say('role-file', { text: `The role's files were not read: ${e.message}`, tone: 'bad' }); onClose(); } });
    return () => { live = false; };
  }, [section, role]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!read) return err ? null : <div className="faint" role="status" data-testid="lib-role-reading"><span className="spinner" /> Reading the role…</div>;
  const files: EditFile[] = read.files.map(f => ({ path: f.path, size: f.size, text: f.text }));
  const save = async (changed: { path: string; content: string }[]): Promise<SaveAnswer> => {
    const box: { stale: RoleRead | null } = { stale: null };
    const drafts = Object.fromEntries(changed.map(c => [c.path, c.content]));
    const cur = read;
    const r = await ed.write<any>('role-file', async () => {
      try { return await api('/api/armory/library/role', { body: roleSaveBody(cur, drafts) }); }
      catch (e) {
        if (isStale(e)) box.stale = (e as ApiError).data?.current?.files ? (e as ApiError).data.current : await api<RoleRead>(roleUrl(section, role)).catch(() => null);
        throw e;
      }
    });
    if (box.stale) { setRead(box.stale); return { stale: box.stale.files.map(f => ({ path: f.path, size: f.size, text: f.text })) }; }
    if (!r) return null;
    const text = `Saved ${section}/${role}${r.commit?.committed ? `, committed ${r.commit.head}` : ''}. The machines get it on deploy.`;
    if (onSaved) onSaved(text); else { ed.say('role-file', { text, tone: 'ok' }); onClose(); }
    return true;
  };
  return <TextEditor ed={ed} msgKey="role-file" title={title || <>Edit the role <span className="mono">{role}</span></>} files={files} initial={initial || 'ROLE.md'}
    editable={ROLE_EDITABLE} save={save} onClose={onClose} />;
}

/** PROMPT of an armory role: description, View prompt, Edit prompt, and for a layer the "Replace the base prompt" switch. */
export function RolePromptBlock({ ed, r, section, read, onRead }: { ed: Editor; r: LibRole; section: string; read: RoleRead | null; onRead: (x: RoleRead) => void }) {
  const [open, setOpen] = useState<Open>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const mark = useReturnFocus(!!open);
  const busy = !!ed.busy;
  const replace = !!read?.settings?.replacePrompt;
  const setReplace = async (v: boolean) => {
    const before = roleSettingsForm(read?.settings);
    const res = await ed.write<any>('role-replace', () => api('/api/armory/library/role-settings', { body: roleSettingsBody(section, r.name, settingsHashOf(ed, section, r.name, read), before, { replacePrompt: v }) }));
    if (res && read) onRead({ ...read, settings: res.settings || { ...read.settings, replacePrompt: v }, settingsHash: res.settingsHash || read.settingsHash });
  };
  // without the role route (an older hub) the prompt is still readable through the armory's file route
  const fallback = !read;
  const viewFiles = read ? viewerFiles(read.files, { hide: ['longhall.json'] }) : viewerFiles([{ path: 'ROLE.md', size: 0 }], { lazy: true });
  const load = (path: string) => api<any>(`/api/armory/armories/${encodeURIComponent(section)}/file?path=${encodeURIComponent(`roles/${r.name}/${path}`)}`)
    .then(f => (f.encoding === 'base64' ? new TextDecoder().decode(Uint8Array.from(atob(f.content), c => c.charCodeAt(0))) : f.content));
  return <>
    {r.description && <div className="lib-note">{r.description}</div>}
    <div className="lib-actions">
      <button className="btn sm" onClick={e => { mark(e.currentTarget); setOpen({ kind: 'view', path: 'ROLE.md' }); }} data-testid="lib-role-view-prompt"><Eye size={13} /> View prompt</button>
      <button className="btn sm" disabled={fallback || busy} title={fallback ? 'This hub does not edit role files yet.' : undefined} onClick={e => { mark(e.currentTarget); setSaved(null); setOpen({ kind: 'edit', path: 'ROLE.md' }); }} data-testid="lib-role-edit-prompt"><FilePen size={13} /> Edit prompt</button>
      {saved && <span className="lib-done" data-testid="lib-role-saved">{saved}</span>}
    </div>
    {r.extends && <div className="lib-switchrow">
      <label className="check"><input type="checkbox" role="switch" checked={replace} disabled={!read || busy} onChange={e => setReplace(e.target.checked)} data-testid="lib-role-replace-prompt" aria-describedby={`replace-help-${r.name}`} /> <span>Replace the base prompt</span></label>
      {ed.busy === 'role-replace' && <span className="spinner" aria-label="Saving" />}
      <span className="faint lib-help" id={`replace-help-${r.name}`} data-testid="lib-role-replace-help">{REPLACE_HELP}</span>
      <MsgLine ed={ed} k="role-replace" />
    </div>}
    <MsgLine ed={ed} k="role-file" />
    {open?.kind === 'view' && <FileViewer title={<>Prompt of <span className="mono">{r.name}</span></>} files={viewFiles} initial={open.path} load={fallback ? load : undefined}
      onEdit={fallback ? null : path => setOpen({ kind: 'edit', path: ROLE_EDITABLE(path) ? path : 'ROLE.md' })} onClose={() => setOpen(null)} />}
    {open?.kind === 'edit' && <RoleFilesEditor ed={ed} section={section} role={r.name} initial={open.path} onClose={() => setOpen(null)} onSaved={t => { setOpen(null); setSaved(t); }} />}
  </>;
}

/** SETTINGS of an armory role: title, description, model and effort through role-settings (an empty field removes the key). */
export function RoleSettingsBlock({ ed, r, section, read, onRead }: { ed: Editor; r: LibRole; section: string; read: RoleRead | null; onRead: (x: RoleRead) => void }) {
  const base = roleSettingsForm(read?.settings || { title: r.title, description: r.description, model: r.model, effort: r.effort });
  const [form, setForm] = useState<RoleSettingsForm>(base);
  const key = JSON.stringify(base);
  useEffect(() => { setForm(base); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = (Object.keys(base) as (keyof RoleSettingsForm)[]).some(k => base[k].trim() !== form[k].trim());
  const can = !!read && !ed.busy;
  const save = async () => {
    const res = await ed.write<any>('role-settings', () => api('/api/armory/library/role-settings', { body: roleSettingsBody(section, r.name, settingsHashOf(ed, section, r.name, read), base, form) }));
    if (res && read) onRead({ ...read, settings: res.settings || read.settings, settingsHash: res.settingsHash || read.settingsHash });
  };
  const opts = (xs: string[], cur: string) => ['', ...xs, ...(cur && !xs.includes(cur) ? [cur] : [])];
  const field = (k: keyof RoleSettingsForm, label: string, el: React.ReactNode) => <label className="lib-field" key={k}><span className="faint">{label}</span>{el}</label>;
  return <div className="lib-settings" data-testid="lib-role-settings">
    <div className="lib-fields">
      {field('title', 'Title', <input className="input" value={form.title} disabled={!can} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} data-testid="lib-role-title" />)}
      {field('model', 'Model', <select className="input" value={form.model} disabled={!can} onChange={e => setForm(f => ({ ...f, model: e.target.value }))} data-testid="lib-role-model">
        {opts(MODELS, form.model).map(v => <option key={v} value={v}>{v || 'not set'}</option>)}</select>)}
      {field('effort', 'Effort', <select className="input" value={form.effort} disabled={!can} onChange={e => setForm(f => ({ ...f, effort: e.target.value }))} data-testid="lib-role-effort">
        {opts(EFFORTS, form.effort).map(v => <option key={v} value={v}>{v || 'not set'}</option>)}</select>)}
      {field('description', 'Description', <textarea className="input" rows={2} value={form.description} disabled={!can} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} data-testid="lib-role-description" />)}
    </div>
    <div className="row">
      <button className="btn sm" disabled={!dirty || !can} onClick={save} data-testid="lib-role-settings-save">{ed.busy === 'role-settings' ? <span className="spinner" /> : <Save size={13} />} Save settings</button>
      {dirty && <button className="btn ghost sm" onClick={() => setForm(base)}>Undo</button>}
      {!read && <span className="faint">This hub does not edit role settings yet.</span>}
    </div>
    <MsgLine ed={ed} k="role-settings" />
  </div>;
}

/** The skills a role carries itself (files under skills/<x>/), each with View and Edit in the large modal. */
export function RoleOwnSkillsBlock({ ed, r, section, read }: { ed: Editor; r: LibRole; section: string; read: RoleRead | null }) {
  const [open, setOpen] = useState<{ kind: 'view' | 'edit'; skill: string } | null>(null);
  const mark = useReturnFocus(!!open);
  if (!read) return null;
  const own = roleOwnSkills(read.files);
  if (!own.length) return null;
  const files = (skill: string) => viewerFiles(read.files.filter(f => f.path.startsWith(`skills/${skill}/`)));
  return <div className="lib-ownskills" data-testid="lib-role-own-skills">
    <div className="lib-label-sm">Skills this role carries itself</div>
    {own.map(k => <div className="lib-rs" key={k.name} data-testid={`lib-role-own-${k.name}`}>
      <code>{k.name}</code><span className="lib-chip">{k.paths.length} file{k.paths.length === 1 ? '' : 's'}</span>
      <button className="btn ghost sm" onClick={e => { mark(e.currentTarget); setOpen({ kind: 'view', skill: k.name }); }} data-testid={`lib-role-own-view-${k.name}`}><Eye size={13} /> View</button>
      <button className="btn ghost sm" disabled={!!ed.busy} onClick={e => { mark(e.currentTarget); setOpen({ kind: 'edit', skill: k.name }); }} data-testid={`lib-role-own-edit-${k.name}`}><FilePen size={13} /> Edit</button>
    </div>)}
    {open?.kind === 'view' && <FileViewer title={<>{r.name}: <span className="mono">{open.skill}</span></>} files={files(open.skill)} onEdit={() => setOpen({ kind: 'edit', skill: open.skill })} onClose={() => setOpen(null)} />}
    {open?.kind === 'edit' && <RoleFilesEditor ed={ed} section={section} role={r.name} initial={own.find(k => k.name === open.skill)?.paths[0]} onClose={() => setOpen(null)} />}
  </div>;
}
