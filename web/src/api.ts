// longhall-server REST client. Errors: ApiError with the server's code (NEEDS_CONFIRM, STATE, OFFLINE, ...).
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: any) { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: any; signal?: AbortSignal; device?: boolean } = {}): Promise<T> {
  const r = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.device ? { 'x-longhall-client': 'device' } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
    signal: opts.signal,
  });
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new CustomEvent('longhall:unauthorized'));
    throw new ApiError(r.status, j?.error?.code || String(r.status), j?.error?.message || text || r.statusText, j?.error?.data);
  }
  return j as T;
}

const enc = encodeURIComponent;
export const sessPath = (machine: string, sid: string, rest = '') => `/api/machines/${enc(machine)}/sessions/${enc(sid)}${rest}`;
