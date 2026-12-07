// JSON-RPC 2.0, one JSON message per line. Split only on '\n' (not readline: content can contain
// literal U+2028/U+2029, which readline treats as line ends).
import { StringDecoder } from 'node:string_decoder';

export class LineSplitter {
  private decoder = new StringDecoder('utf8');
  private rest = '';
  /** Returns full lines (without '\n'); an incomplete tail waits for the next chunk. */
  push(chunk: Buffer | string): string[] {
    const text = this.rest + (typeof chunk === 'string' ? chunk : this.decoder.write(chunk));
    const out: string[] = [];
    let start = 0, i: number;
    while ((i = text.indexOf('\n', start)) !== -1) {
      let line = text.slice(start, i);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      out.push(line);
      start = i + 1;
    }
    this.rest = text.slice(start);
    return out;
  }
  /** Remainder after the stream closes (a line without a trailing '\n'). */
  end(): string | null {
    const r = this.rest + this.decoder.end();
    this.rest = '';
    return r.length ? r : null;
  }
}

export interface RpcRequest { jsonrpc: '2.0'; id?: number | string | null; method: string; params?: any; }
export interface RpcResponse { jsonrpc: '2.0'; id: number | string | null; result?: any; error?: { code: number; message: string; data?: any }; }

export class RpcError extends Error {
  constructor(public code: number, message: string, public data?: any) { super(message); }
}

export const ERR = {
  PARSE: -32700, INVALID: -32600, NO_METHOD: -32601, PARAMS: -32602, INTERNAL: -32603,
  STATE: -32001,      // operation not allowed in the current session state (e.g. send while working)
  NOT_FOUND: -32004,
  NEEDS_CONFIRM: -32010,
  DIALOG_OPEN: -32011, // a TUI dialog is open (permission, plan, question, menu) - paste + Enter would answer it
  INPUT: -32012,       // no input box visible or the draft could not be cleared
  TIMEOUT: -32008,
  INTERRUPT_FAILED: -32013, // 0.23.4: answer on another model - the turn could not be interrupted (the form stays open)
  ANSWER_NOT_SENT: -32014,  // 0.23.4: answer on another model - the turn was interrupted, but the message with the answers was not sent
} as const;

export const encode = (msg: object): string => JSON.stringify(msg) + '\n';
export const notification = (method: string, params: any): string => encode({ jsonrpc: '2.0', method, params });
export const response = (id: any, result: any): string => encode({ jsonrpc: '2.0', id, result });
export const errorResponse = (id: any, code: number, message: string, data?: any): string =>
  encode({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } });

/** Parses a line; returns the object or an error to send back. */
export function parseMessage(line: string): { ok: true; msg: any } | { ok: false; error: string } {
  if (!line.trim()) return { ok: false, error: 'empty' };
  try {
    const msg = JSON.parse(line);
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return { ok: false, error: 'not an object' };
    return { ok: true, msg };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}
