// Disposable local hub: synthetic agent only, no SSH, real coding tools or user configuration.
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Db } from '../src/db.mjs';
import { Hub } from '../src/hub.mjs';
import { LonghallServer } from '../src/http.mjs';
import { FakeAgent } from './fakeagent.mjs';
import type { ServerConfig } from '../src/config.mjs';

export const MOBILE_TEST_TOKEN = 'synthetic-local-mobile-admin-token';
/** `extra`: names of further synthetic machines (each its own FakeAgent with no sessions until the caller adds some). */
export async function mobileFixture(port = 0, opts: { extra?: string[] } = {}) {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'longhall-mobile-'));
  const previousState = process.env.LONGHALL_STATE_DIR;
  process.env.LONGHALL_STATE_DIR = dir;
  const db = new Db(join(dir, 'hub.db'));
  const now = new Date().toISOString();
  db.db.prepare('insert into web_sessions values (?,?,?,?)').run(createHash('sha256').update('synthetic-mobile-panel-session').digest('hex'), now, now, 'test browser');
  const fa = new FakeAgent();
  const sid = fa.sessions[0].sessionId;
  fa.perms = [
    { id: 'approval-test', sessionId: sid, event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'echo hello' }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString() },
    { id: 'question-test', sessionId: sid, event: 'PermissionRequest', toolName: 'AskUserQuestion', toolInput: { questions: [{ question: 'Which color?', options: [{ label: 'Blue' }, { label: 'Green' }] }] }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString() },
  ];
  fa.history = [{ line: 1, type: 'assistant', blocks: [{ kind: 'text', text: 'Ready for your message.' }] }];
  fa.handlers['permissions.respond'] = p => { fa.perms = fa.perms.filter(r => r.id !== p.id); fa.notify('permissions.changed', {}); return { ok: true }; };
  fa.handlers['sessions.send'] = p => { fa.history!.push({ line: fa.history!.length + 1, type: 'user', blocks: [{ kind: 'text', text: p.text }] }); return { ok: true }; };
  fa.handlers['sessions.dialog'] = () => ({ dialog: { id: 'dialog-test', kind: 'question', question: 'Proceed?', text: 'Proceed?', options: [{ key: '1', label: 'Yes' }] } });
  fa.handlers['sessions.answerDialog'] = p => ({ ok: true, ...p });
  await fa.start();
  const extra = new Map<string, FakeAgent>();
  for (const name of opts.extra ?? []) { const agent = new FakeAgent(name); agent.sessions = []; await agent.start(); extra.set(name, agent); }
  const cfg: ServerConfig = { host: '127.0.0.1', port, token: MOBILE_TEST_TOKEN, publicUrl: 'http://127.0.0.1', allowedHosts: [], machines: [{ name: 'test-node', type: 'local', socket: fa.sock }, ...[...extra].map(([name, a]) => ({ name, type: 'local' as const, socket: a.sock }))], dbPath: join(dir, 'hub.db'), webDir: join(root, 'web/dist'), dataDir: join(root, 'collector'), pollMs: 100, limits: { probes: false }, routinesFile: null, weightsOverride: null };
  const hub = new Hub(cfg, db, { reconnectMinMs: 50 });
  const srv = new LonghallServer(cfg, db, hub);
  await srv.listen();
  cfg.port = (srv.http.address() as any).port;
  cfg.publicUrl = `http://127.0.0.1:${cfg.port}`;
  hub.start();
  const start = Date.now();
  while (!hub.tree()[0]?.dirs.length || hub.tree().some(m => m.status !== 'online')) { if (Date.now() - start > 5000) throw new Error('Fixture agent did not connect'); await new Promise(r => setTimeout(r, 25)); }
  return { db, fa, extra, hub, srv, cfg, sid, base: cfg.publicUrl, async close() { hub.stop(); srv.close(); await fa.stop(); fa.cleanup(); for (const a of extra.values()) { await a.stop(); a.cleanup(); } db.close(); if (previousState === undefined) delete process.env.LONGHALL_STATE_DIR; else process.env.LONGHALL_STATE_DIR = previousState; rmSync(dir, { recursive: true, force: true }); } };
}
