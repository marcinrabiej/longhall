// Fake agent for tests: unix socket, JSON-RPC like longhall-agent, in-memory sessions, call log.
import { createServer, Server, Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Call { method: string; params: any }

export class FakeAgent {
  srv: Server | null = null;
  clients = new Set<Socket>();
  calls: Call[] = [];
  dir = mkdtempSync(join(tmpdir(), 'longhall-fake-'));
  sock = join(this.dir, 'agent.sock');
  perms: any[] = [];
  sessions: any[] = [
    { sessionId: 'aaaaaaaa-0000-0000-0000-000000000001', name: 'test-m', cwd: '/home/dev/longhall-test', kind: 'interactive', managed: true, recipe: { name: 'test-m', cwd: '/home/dev/longhall-test' }, tmux: { session: 'longhall-test-m', window: 0, pane: '%1' }, pid: 101, state: 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', effort: 'low', permissionMode: 'default', lastActivity: '2026-11-02T10:00:00Z', transcriptPath: '/t/a.jsonl' },
    { sessionId: 'bbbbbbbb-0000-0000-0000-000000000002', name: 'acme-app - review', cwd: '/home/dev/acme-app', kind: 'interactive', managed: false, recipe: null, tmux: { session: 'acme-app', window: 0, pane: '%2' }, pid: 102, state: 'idle', stateSource: 'registry', model: 'claude-opus-5', effort: 'high', permissionMode: null, lastActivity: '2026-11-02T09:00:00Z', transcriptPath: '/t/b.jsonl' },
  ];
  usage: any = { main: { 'claude-haiku-5-5': { msgs: 2, in: 1000, cw5: 0, cw1h: 2000, cr: 10000, out: 500, think: 0 } }, subagents: {}, messages: 2, subagentFiles: 0, first: null, last: null, bytes: 10 };
  delayMs = 0;
  /** history entries returned by sessions.history (default: one "hello") */
  history: any[] | null = null;
  roles: any[] = [{ name: 'builder', description: 'Builder role', model: 'opus', effort: 'high', worktree: true, reportMarker: '## Report', hasRolePrompt: true, skills: ['task-start'] }];
  created: any[] = [];
  /** limit readings (limits.latest) */
  readings: any[] = [];
  /** machine.info override (e.g. protocol 3 with tools) and per-method handlers (checked before the built-in ones) */
  info: any = null;
  handlers: Record<string, (p: any) => any> = {};
  /** 0.16.12: results of calls with a `cid` (rpc.results), like the agent's CallLog */
  callResults = new Map<string, any>();
  constructor(public name = 'fake') {}

  start(): Promise<void> {
    this.srv = createServer(s => {
      this.clients.add(s);
      let buf = '';
      s.on('data', d => {
        buf += d.toString('utf8');
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); this.onLine(s, l); }
      });
      s.on('close', () => this.clients.delete(s));
      s.on('error', () => {});
    });
    return new Promise(r => this.srv!.listen(this.sock, () => r()));
  }

  stop(): Promise<void> {
    for (const c of this.clients) c.destroy();
    return new Promise(r => { if (!this.srv) return r(); this.srv.close(() => r()); this.srv = null; });
  }

  cleanup() { try { rmSync(this.dir, { recursive: true, force: true }); } catch {} }

  notify(method: string, params: any) { for (const c of this.clients) c.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); }

  private async onLine(s: Socket, line: string) {
    let m: any; try { m = JSON.parse(line); } catch { return; }
    this.calls.push({ method: m.method, params: m.params });
    if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    const cid = typeof m.cid === 'string' ? m.cid : null;
    if (cid) this.callResults.set(cid, { state: 'running', method: m.method });
    const ok = (result: any) => { if (cid) this.callResults.set(cid, { state: 'done', method: m.method, result }); if (!s.destroyed) s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n'); };
    const err = (code: number, message: string) => { if (cid) this.callResults.set(cid, { state: 'done', method: m.method, error: { code, message } }); if (!s.destroyed) s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code, message } }) + '\n'); };
    const find = (id: string) => this.sessions.find(x => x.sessionId === id || x.sessionId.startsWith(id) || x.name === id);
    const p = m.params || {};
    if (this.handlers[m.method]) { try { return ok(await this.handlers[m.method](p)); } catch (e: any) { return err(e.code || -32001, e.message); } }
    switch (m.method) {
      case 'machine.info': if (this.info) return ok(this.info); return ok({ name: this.name, host: 'fakehost', platform: 'linux', claudeVersion: '2.1.316', agentVersion: '0.3.0' });
      case 'ping': return ok({ pong: true });
      case 'rpc.results': return ok({ results: Object.fromEntries((p.cids || []).filter((c: string) => this.callResults.has(c)).map((c: string) => [c, this.callResults.get(c)])) });
      case 'dirs.list': return ok([{ path: '/home/dev/acme-app', name: 'acme-app', exists: true, hasClaudeMd: true, mcpServers: [] }]);
      case 'sessions.list': return ok(this.sessions);
      case 'permissions.list': return ok(this.perms);
      case 'sessions.get': { const x = find(p.sessionId); return x ? ok(x) : err(-32004, `unknown session ${p.sessionId}`); }
      case 'sessions.history': return ok({ sessionId: p.sessionId, entries: this.history || [{ line: 1, type: 'user', blocks: [{ kind: 'text', text: 'hello' }] }], nextLine: 1, totalLines: 1 });
      case 'roles.list': return ok({ rolesDir: '/fake/roles', roleMode: 'append', roles: this.roles });
      case 'sessions.create': {
        const r = p.recipe || {};
        const sid = `cccccccc-0000-0000-0000-${String(this.created.length + 1).padStart(12, '0')}`;
        const wt = r.role === 'builder' && r.permissionMode !== 'plan' && r.worktree !== false ? { root: `${r.cwd}/.longhall-worktrees/order-${r.orderId}`, cwd: `${r.cwd}/.longhall-worktrees/order-${r.orderId}` } : null;
        const rec = { ...r, sessionId: sid, cwd: wt ? wt.cwd : r.cwd, worktreeInfo: wt, roleMode: r.role ? 'append' : null, model: r.model || (r.role ? 'opus' : null), effort: r.effort || (r.role ? 'high' : null) };
        this.created.push({ recipe: rec, prompt: p.prompt, trust: p.trust });
        this.sessions.push({ sessionId: sid, name: r.name, cwd: rec.cwd, kind: 'interactive', managed: true, recipe: rec, tmux: { session: 'longhall-x', window: 0, pane: '%9' }, pid: 900 + this.created.length, state: 'idle', stateSource: 'hook', model: rec.model, effort: rec.effort, permissionMode: r.permissionMode, lastActivity: '2026-11-02T12:00:00Z', transcriptPath: '/t/c.jsonl' });
        return ok({ sessionId: sid, tmux: { session: 'longhall-x', window: 0, pane: '%9' }, cwd: rec.cwd, worktree: wt, roleMode: rec.roleMode, model: rec.model, effort: rec.effort, notes: [], started: true, promptSent: p.prompt !== undefined ? true : undefined });
      }
      case 'sessions.kill': {
        const x = find(p.sessionId);
        if (!x || !x.managed) return err(-32001, 'kill only for sessions created by Longhall');
        x.state = 'ended'; x.pid = null;
        return ok({ ok: true, sessionId: x.sessionId, worktree: x.recipe?.worktreeInfo ? { removed: true } : null });
      }
      case 'sessions.restart': { const x = find(p.sessionId); return x ? ok({ sessionId: x.sessionId, started: true }) : err(-32004, 'not found'); }
      case 'sessions.subscribe': case 'sessions.unsubscribe': return ok({ ok: true, sessionId: p.sessionId });
      case 'sessions.send': { const x = find(p.sessionId); if (!x) return err(-32004, 'not found'); if (x.state === 'working' && !p.force) return err(-32001, 'session is working'); return ok({ ok: true, sessionId: x.sessionId }); }
      case 'sessions.set': case 'sessions.interrupt': return ok({ ok: true, sessionId: p.sessionId });
      case 'sessions.usage': return ok({ sessionId: find(p.sessionId)?.sessionId || p.sessionId, ...this.usage });
      case 'permissions.respond': return ok({ ok: true, id: p.id });
      case 'limits.latest': return ok({ machine: this.name, readings: this.readings });
      default: return err(-32601, `unknown method ${m.method}`);
    }
  }
}
