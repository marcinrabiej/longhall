// longhall-server REST client. Errors: ApiError with the server's code (NEEDS_CONFIRM, STATE, OFFLINE, ...).
import { keep, keptTag, keptValue } from './keptAnswers';
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: any) { super(message); }
}

/**
 * `revalidate` (GET only): the last answer of this path is kept with the hub's ETag and sent back as If-None-Match; an
 * unchanged answer comes as 304 without a body and the kept value is returned (the same object: do not mutate it).
 */
export async function api<T = any>(path: string, opts: { method?: string; body?: any; signal?: AbortSignal; device?: boolean; revalidate?: boolean } = {}): Promise<T> {
  const reval = !!opts.revalidate && opts.body === undefined && !opts.method;
  const tag = reval ? keptTag(path) : undefined;
  const r = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.device ? { 'x-longhall-client': 'device' } : {}), ...(tag ? { 'if-none-match': tag } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
    signal: opts.signal,
  });
  const same = reval ? keptValue(path, r.status, tag) : undefined;
  if (same) return same.value as T;
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new CustomEvent('longhall:unauthorized'));
    throw new ApiError(r.status, j?.error?.code || String(r.status), j?.error?.message || text || r.statusText, j?.error?.data);
  }
  if (reval) keep(path, r.headers.get('etag'), j);
  return j as T;
}

const enc = encodeURIComponent;
export const sessPath = (machine: string, sid: string, rest = '') => `/api/machines/${enc(machine)}/sessions/${enc(sid)}${rest}`;
