// Small shared pieces of the Library screen: section chip, file preview on demand, a labelled block.
import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { api } from '../../../api';
import { cls } from '../../../util';
import type { Section } from '../../../library';
import { ErrBox } from '../common';

export const SectionChip = ({ sec }: { sec: Pick<Section, 'kind' | 'title'> }) => (
  <span className={cls('lib-sec-chip', sec.kind === 'private' && 'vault')}>{sec.kind === 'private' && <Lock size={11} />} {sec.title}</span>
);

export function FileText({ section, path, label }: { section: string; path: string; label: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setOpen(false); setText(null); setErr(null); }, [section, path]);
  useEffect(() => {
    if (!open || text !== null) return;
    let live = true;
    api<any>(`/api/armory/armories/${encodeURIComponent(section)}/file?path=${encodeURIComponent(path)}`).then(f => {
      if (!live) return;
      setText(f.encoding === 'base64' ? new TextDecoder().decode(Uint8Array.from(atob(f.content), c => c.charCodeAt(0))) : f.content);
    }, e => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [open, text, section, path]);
  return (
    <details className="lib-file" open={open} onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{label}</summary>
      <ErrBox err={err} />
      {open && text === null && !err && <div className="faint">Reading…</div>}
      {text !== null && <pre className="pre" data-testid="lib-file-text">{text}</pre>}
    </details>
  );
}

export const Block = ({ title, testid, children }: { title: string; testid?: string; children: React.ReactNode }) => (
  <div className="lib-block" data-testid={testid}><div className="lib-label">{title}</div>{children}</div>
);
