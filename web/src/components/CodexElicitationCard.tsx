import { SessionForm, FormHeading, FormBody, FormActions, FormDecision } from './SessionForm';
import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { toast } from '../store';
import type { PermissionRequest } from '../types';

/** MCP owns the schema; always show its complete request and require an explicit answer. */
export function CodexElicitationCard({ machine, req, headExtra, sessionName, onOpen }: { machine: string; req: PermissionRequest; headExtra?: ReactNode; sessionName?: string; onOpen?: () => void }) {
  const [content, setContent] = useState('{}');
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, any>>({});
  const input = req.toolInput || {};
  const schema = input.requested_schema || {};
  const fields = Object.entries(schema.properties || {}) as [string, any][];
  const simple = input.mode === 'form' && schema.type === 'object' && fields.every(([, f]) => ['string', 'boolean', 'number', 'integer'].includes(f.type));
  const put = (key: string, value: any) => setValues(v => ({ ...v, [key]: value }));
  const url = typeof input.url === 'string' && /^https?:\/\//i.test(input.url) ? input.url : null;
  const respond = async (decision: 'allow' | 'deny') => {
    setBusy(true);
    try {
      const updatedInput = decision === 'allow' && input.mode !== 'url' ? (simple ? values : JSON.parse(content)) : undefined;
      if (updatedInput !== undefined && (!updatedInput || typeof updatedInput !== 'object' || Array.isArray(updatedInput))) throw new Error('Enter a JSON object');
      if (decision === 'allow' && simple) {
        for (const key of schema.required || []) if (!(key in values) || values[key] === '') throw new Error(`Answer ${schema.properties[key]?.title || key}`);
      }
      await api(`/api/machines/${encodeURIComponent(machine)}/permissions/${encodeURIComponent(req.id)}/respond`, { body: { decision, updatedInput } });
    } catch (e: any) { toast(`Not answered: ${e.message}`, 'error'); }
    finally { setBusy(false); }
  };
  return <SessionForm data-testid="codex-elicitation">
    <FormHeading kind="question" title={req.toolName} detail={[sessionName, machine].filter(Boolean).join(' · ')} controls={headExtra} />
    <FormBody>
      <p style={{ whiteSpace: 'pre-wrap' }}>{String(input.message || 'MCP requests your input')}</p>
      {input.mode === 'url' ? <>{url ? <a href={url} target="_blank" rel="noreferrer noopener">Open the requested page</a> : <p>Invalid request URL</p>}<p>Complete the action on that page, then confirm below.</p></> : <>
        {simple ? fields.map(([key, field]) => <label key={key} className="q" style={{ display: 'block' }}>
          <span>{field.title || key}{schema.required?.includes(key) ? ' *' : ''}</span>
          {field.description && <p>{field.description}</p>}
          {field.enum ? <select className="input" value={values[key] ?? ''} onChange={e => put(key, field.enum.find((v: any) => String(v) === e.target.value))}><option value="" disabled>Select an answer</option>{field.enum.map((v: any) => <option key={String(v)} value={String(v)}>{String(v)}</option>)}</select>
            : field.type === 'boolean' ? <select className="input" value={values[key] === undefined ? '' : String(values[key])} onChange={e => put(key, e.target.value === 'true')}><option value="" disabled>Select an answer</option><option value="true">Yes</option><option value="false">No</option></select>
            : <input className="input" type={field.type === 'string' ? 'text' : 'number'} value={values[key] ?? ''} onChange={e => put(key, field.type === 'string' || !e.target.value ? e.target.value : Number(e.target.value))} />}
        </label>) : <><pre className="pre">{JSON.stringify(input.requested_schema, null, 2)}</pre><label>Response (JSON)<textarea rows={6} value={content} onChange={e => setContent(e.target.value)} /></label></>}

      </>}
    </FormBody>
    <FormActions>
      <FormDecision action="answer" disabled={busy || (input.mode === 'url' && !url)} onClick={() => respond('allow')}>{input.mode === 'url' ? 'I completed the action' : 'Send answer'}</FormDecision>
      <FormDecision action="deny" disabled={busy} onClick={() => respond('deny')} />
      {onOpen && <button className="btn ghost sm" onClick={onOpen}>session</button>}
    </FormActions>
  </SessionForm>;
}
