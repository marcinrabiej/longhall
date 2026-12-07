// Detail of a built-in role (0.23.4, C2 sections 1 and 3): the roles bundled with Longhall, replaced by every update.
// The explanation and one primary action ("Customize" creates the layer: a role of the same name in Private that extends
// the built-in one; with a layer, "Open your layer"), the settings, the machines that hold the role and whether they hold
// the same version, the prompt and every file in the large viewer (read from a machine through builtin-file), the skills
// (View; "Customize this skill" copies it into the layer and opens it in the editor), and the local additions of each
// machine (<role>.local.md, appended last on that machine only) viewed and edited in the large modal.
import { useState } from 'react';
import { AlertTriangle, Boxes, Eye, FilePen, Plus, Settings2, SquarePen } from 'lucide-react';
import { api, ApiError } from '../../../api';
import { isStale } from '../../../libedit';
import {
  BUILTIN_INTRO, builtinCustomizeBody, builtinFileUrl, builtinModel, builtinSkillCopyBody, OVERLAY_HELP, overlayBody, overlayUrl, viewerFiles, type BuiltinRole,
} from '../../../libc2';
import { Block } from './parts';
import { FileViewer } from './FileViewer';
import { TextEditor, type SaveAnswer } from './TextEditor';
import { RoleFilesEditor } from './RoleFiles';
import { MsgLine, useReturnFocus, type Editor } from './editing';

interface OverlayRead { role: string; machine: string; exists: boolean; text: string | null; hash: string | null; bytes: number }
type Open =
  | { kind: 'view'; title: string; paths: string[]; initial: string }
  | { kind: 'layer-edit'; initial: string }
  | { kind: 'overlay'; machine: string; read: OverlayRead; edit: boolean };

export function BuiltinDetail({ ed, r, onOpenLayer }: { ed: Editor; r: BuiltinRole; onOpenLayer: (section: string, role: string) => void }) {
  const m = builtinModel(r, ed.lib);
  const [open, setOpen] = useState<Open | null>(null);
  const mark = useReturnFocus(!!open);
  const busy = !!ed.busy;
  const machine = m.promptMachine;
  const load = (path: string) => (machine ? api<{ text: string | null }>(builtinFileUrl(r.name, path, machine)).then(x => x.text) : Promise.reject(new Error('No machine with this role answered.')));
  const customize = () => ed.write('builtin', () => api('/api/armory/library/builtin-customize', { body: builtinCustomizeBody(ed.current(), r.name) }));
  const copySkill = async (skill: string, el: HTMLElement) => {
    if (!machine) return;
    const now = ((ed.current() as any).builtin?.roles as BuiltinRole[] | undefined)?.find(x => x.name === r.name) || r;
    const res = await ed.write(`builtin-skill:${skill}`, () => api('/api/armory/library/builtin-skill-copy', { body: builtinSkillCopyBody(now, skill, machine) }));
    if (res) { mark(el); setOpen({ kind: 'layer-edit', initial: `skills/${skill}/SKILL.md` }); }
  };
  const readOverlay = async (node: string, edit: boolean, el: HTMLElement) => {
    const x = await ed.read<OverlayRead>(`overlay:${node}`, () => api(overlayUrl(r.name, node)));
    if (x) { mark(el); setOpen({ kind: 'overlay', machine: node, read: x, edit }); }
  };
  const view = (title: string, paths: string[], initial: string, el: HTMLElement) => { mark(el); setOpen({ kind: 'view', title, paths, initial }); };
  const allFiles = r.files.map(f => f.path);

  return <div className="lib-bdetail" data-testid="lib-builtin-detail">
    <div className="lib-head"><h3>{r.name}</h3><span className="lib-sec-chip builtin"><Boxes size={11} /> Built-in</span>{r.title && <span className="lib-chip">{r.title}</span>}</div>
    <div className="lib-builtin-intro" data-testid="lib-builtin-intro">
      <p>{BUILTIN_INTRO}</p>
      {m.layer
        ? <button className="btn primary sm" onClick={() => onOpenLayer(m.layer!.section, m.layer!.role)} data-testid="lib-builtin-layer"><SquarePen size={13} /> Open your layer</button>
        : <button className="btn primary sm" disabled={busy || !m.present.length} onClick={customize} data-testid="lib-builtin-customize">{ed.busy === 'builtin' ? <span className="spinner" /> : <Settings2 size={13} />} Customize</button>}
      {m.layer && <span className="faint" data-testid="lib-builtin-layer-line">Your layer: {m.layer.role} in {m.layer.sectionTitle}{m.layer.replacePrompt ? ', replacing the base prompt' : ', added after the base prompt'}.</span>}
      <MsgLine ed={ed} k="builtin" />
    </div>
    {m.description && <p className="lib-desc">{m.description}</p>}
    {m.facts.length > 0 && <dl className="lib-facts" data-testid="lib-builtin-settings">{m.facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
    <Block title="ON THE MACHINES" testid="lib-builtin-machines">
      <ul className="lib-bmachines">{m.machines.map(x => <li key={x.node} data-testid={`lib-builtin-machine-${x.node}`} data-present={x.present ? '1' : '0'}><b>{x.node}</b> <span className="faint">{x.text}</span></li>)}</ul>
      <span className={r.same ? 'faint' : 'lib-msg info'} data-testid="lib-builtin-versions">{m.versions}</span>
    </Block>
    <Block title="PROMPT">
      <div className="lib-actions">
        <button className="btn sm" disabled={!machine} onClick={e => view(`Prompt of ${r.name}`, allFiles.length ? allFiles : ['ROLE.md'], 'ROLE.md', e.currentTarget)} data-testid="lib-builtin-prompt"><Eye size={13} /> View prompt</button>
        {machine && <span className="faint">read from {machine}</span>}
      </div>
    </Block>
    <Block title="SKILLS" testid="lib-builtin-skills">
      {m.skills.length ? m.skills.map(k => <div className="lib-rs" key={k.name} data-testid={`lib-builtin-skill-${k.name}`}>
        <code>{k.name}</code><span className="lib-chip">{k.files}</span>
        {k.customized && <span className="lib-chip ok">customized in your layer</span>}
        {k.description && <span className="faint lib-rs-desc">{k.description}</span>}
        <span className="lib-rs-acts">
          <button className="btn ghost sm" disabled={!machine} onClick={e => view(`${r.name}: ${k.name}`, k.paths.length ? k.paths : [`skills/${k.name}/SKILL.md`], `skills/${k.name}/SKILL.md`, e.currentTarget)} data-testid={`lib-builtin-skill-view-${k.name}`}><Eye size={13} /> View</button>
          {k.canCustomize && <button className="btn ghost sm" disabled={busy || !machine} onClick={e => copySkill(k.name, e.currentTarget)} data-testid={`lib-builtin-skill-customize-${k.name}`}>{ed.busy === `builtin-skill:${k.name}` ? <span className="spinner" /> : <FilePen size={13} />} Customize this skill</button>}
          {k.customized && m.layer && <button className="btn ghost sm" disabled={busy} onClick={e => { mark(e.currentTarget); setOpen({ kind: 'layer-edit', initial: `skills/${k.name}/SKILL.md` }); }} data-testid={`lib-builtin-skill-edit-${k.name}`}><FilePen size={13} /> Edit in your layer</button>}
        </span>
        <MsgLine ed={ed} k={`builtin-skill:${k.name}`} />
      </div>) : <p className="faint lib-empty">No skills.</p>}
      {!m.layer && m.skills.length > 0 && <span className="faint lib-help">Customize the role first to change one of its skills.</span>}
    </Block>
    <Block title="LOCAL ADDITIONS" testid="lib-builtin-overlays">
      <span className="faint lib-help">A machine may add text of its own to this role: it is appended last, on that machine only.</span>
      {m.overlays.map(o => <div className="lib-rs" key={o.node} data-testid={`lib-builtin-overlay-${o.node}`} data-exists={o.exists ? '1' : '0'}>
        <b>{o.node}</b><span className="faint">{o.exists ? o.text : 'none'}</span>
        <span className="lib-rs-acts">
          {o.exists && <button className="btn ghost sm" disabled={busy} onClick={e => readOverlay(o.node, false, e.currentTarget)} data-testid={`lib-builtin-overlay-view-${o.node}`}><Eye size={13} /> View</button>}
          <button className="btn ghost sm" disabled={busy} onClick={e => readOverlay(o.node, true, e.currentTarget)} data-testid={`lib-builtin-overlay-edit-${o.node}`}>{ed.busy === `overlay:${o.node}` ? <span className="spinner" /> : o.exists ? <FilePen size={13} /> : <Plus size={13} />} {o.exists ? 'Edit' : 'Add'}</button>
        </span>
        <MsgLine ed={ed} k={`overlay:${o.node}`} />
      </div>)}
      <MsgLine ed={ed} k="overlay-saved" testid="lib-builtin-overlay-saved" />
    </Block>
    {(ed.lib as any).builtin?.notes?.length > 0 && <div className="warn" data-testid="lib-builtin-notes"><AlertTriangle size={16} /><div>{((ed.lib as any).builtin.notes as string[]).join(' ')}</div></div>}

    {open?.kind === 'view' && <FileViewer title={open.title} files={viewerFiles(r.files.filter(f => open.paths.includes(f.path)).length ? r.files.filter(f => open.paths.includes(f.path)) : open.paths.map(path => ({ path, size: 0 })), { lazy: true })}
      initial={open.initial} load={load} note={machine ? `Read from ${machine}. Built-in files are replaced by every update: change them in your layer.` : null} onClose={() => setOpen(null)} />}
    {open?.kind === 'layer-edit' && m.layer && <RoleFilesEditor ed={ed} section={m.layer.section} role={m.layer.role} initial={open.initial} title={<>Your layer of <span className="mono">{r.name}</span></>} onClose={() => setOpen(null)} />}
    {open?.kind === 'overlay' && (open.edit
      ? <OverlayEditor ed={ed} role={r.name} machine={open.machine} read={open.read} onClose={() => setOpen(null)} />
      : <FileViewer title={`Local addition on ${open.machine}`} note={OVERLAY_HELP(open.machine)} files={viewerFiles([{ path: `${r.name}.local.md`, size: open.read.bytes, text: open.read.text ?? '' }])}
          onEdit={() => setOpen({ ...open, edit: true })} onClose={() => setOpen(null)} />)}
  </div>;
}

/** The local addition of one machine in the large editor; an empty text removes the file (the agent keeps a backup). */
function OverlayEditor({ ed, role, machine, read, onClose }: { ed: Editor; role: string; machine: string; read: OverlayRead; onClose: () => void }) {
  const [cur, setCur] = useState<OverlayRead>(read);
  const path = `${role}.local.md`;
  const save = async (changed: { path: string; content: string }[]): Promise<SaveAnswer> => {
    const text = changed.find(c => c.path === path)?.content ?? cur.text ?? '';
    const box: { stale: OverlayRead | null } = { stale: null };
    const r = await ed.read<any>('overlay-edit', async () => {
      try { return await api('/api/armory/library/role-overlay', { body: overlayBody(role, machine, text, cur.hash) }); }
      catch (e) { if (isStale(e)) box.stale = (e as ApiError).data?.current && 'text' in (e as ApiError).data.current ? (e as ApiError).data.current : await api<OverlayRead>(overlayUrl(role, machine)).catch(() => null); throw e; }
    });
    if (box.stale) { setCur(box.stale); return { stale: [{ path, size: box.stale.bytes, text: box.stale.text ?? '' }] }; }
    if (!r) return null;
    ed.say('overlay-saved', { text: `${r.exists ? 'Saved' : 'Removed'} the local addition on ${machine}${r.backup ? `; the previous text is kept in ${r.backup}` : ''}.`, tone: 'info' });
    onClose();
    ed.reloadLib(true);
    return true;
  };
  return <TextEditor ed={ed} msgKey="overlay-edit" title={<>Local addition on {machine}: <span className="mono">{path}</span></>} note={<>{OVERLAY_HELP(machine)} Saving an empty text removes it.</>}
    files={[{ path, size: cur.bytes, text: cur.text ?? '' }]} initial={path} editable={() => true} save={save} onClose={onClose} />;
}
