// longhall-server HTTP API client with a service token (Authorization: Bearer lhs_...). Stateless apart from config:
// the token is read on every request, so the token file can be created without restarting the MCP.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_URL = 'http://127.0.0.1:8740';
export const DEFAULT_TOKEN_FILE = join(homedir(), '.config', 'longhall', 'mcp-token');
const TOKEN_HELP =
  'Create the token on the hub (the machine running longhall-server): `node ~/.local/share/longhall/server/server.mjs service-token dispatcher > ~/.config/longhall/mcp-token && chmod 600 ~/.config/longhall/mcp-token` ' +
  '(on other machines copy that file to ~/.config/longhall/mcp-token). The path can be changed with LONGHALL_TOKEN_FILE, or pass the token directly in LONGHALL_TOKEN.';

export class LonghallApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: any) { super(message); }
}

export interface ClientConfig { url?: string; token?: string; tokenFile?: string; timeoutMs?: number }

export interface Client { request(method: string, path: string, body?: any): Promise<any> }

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ClientConfig {
  return {
    url: env.LONGHALL_URL || DEFAULT_URL,
    token: env.LONGHALL_TOKEN || undefined,
    tokenFile: env.LONGHALL_TOKEN_FILE || DEFAULT_TOKEN_FILE,
    timeoutMs: env.LONGHALL_TIMEOUT_MS ? Number(env.LONGHALL_TIMEOUT_MS) : undefined,
  };
}

export class LonghallClient implements Client {
  readonly url: string;
  constructor(private cfg: ClientConfig = {}) {
    this.url = (cfg.url || DEFAULT_URL).replace(/\/+$/, '');
  }

  /** Token: LONGHALL_TOKEN or the file contents (trimmed). Missing -> LonghallApiError NO_TOKEN with instructions. */
  token(): string {
    if (this.cfg.token?.trim()) return this.cfg.token.trim();
    const file = this.cfg.tokenFile || DEFAULT_TOKEN_FILE;
    let t = '';
    try { t = readFileSync(file, 'utf8').trim(); } catch (e: any) {
      throw new LonghallApiError(0, 'NO_TOKEN', `No Longhall service token: cannot read the file ${file} (${e.code || e.message}). ${TOKEN_HELP}`);
    }
    if (!t) throw new LonghallApiError(0, 'NO_TOKEN', `No Longhall service token: the file ${file} is empty. ${TOKEN_HELP}`);
    return t;
  }

  async request(method: string, path: string, body?: any): Promise<any> {
    const token = this.token();
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
    let payload: string | undefined;
    if (body !== undefined && method !== 'GET') { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    let res: Response;
    try {
      res = await fetch(this.url + path, { method, headers, body: payload, signal: AbortSignal.timeout(this.cfg.timeoutMs || 600e3) });
    } catch (e: any) {
      const cause = e?.cause?.code || e?.cause?.message || e?.name || e?.message;
      if (e?.name === 'TimeoutError') throw new LonghallApiError(0, 'TIMEOUT', `longhall-server did not respond in time (${method} ${path})`);
      throw new LonghallApiError(0, 'NO_CONNECTION', `Cannot connect to longhall-server at ${this.url} (${cause}). On the hub, check that the server is running; on other machines you need the SSH tunnel to the hub (server/tunnel) and LONGHALL_URL=http://localhost:8740.`);
    }
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const err = json?.error;
      if (err && typeof err === 'object') throw new LonghallApiError(res.status, String(err.code || `HTTP_${res.status}`), String(err.message || text), err.data);
      throw new LonghallApiError(res.status, `HTTP_${res.status}`, text.trim().slice(0, 500) || res.statusText);
    }
    return json ?? {};
  }
}
