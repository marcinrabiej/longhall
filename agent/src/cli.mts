// The `longhall` CLI: agent socket client. Subcommands map to JSON-RPC methods.
import { connect, Socket } from 'node:net';
import { resolve as resolvePath } from 'node:path';
import { LineSplitter } from './rpc.mjs';
import { sockPath, configDir } from './paths.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TranscriptEntry, Block } from './transcript.mjs';
import { loginCli } from './login.mjs';

export class RpcClient {
  private sock!: Socket;
  private seq = 0;
  private waiting = new Map<number, { res: (v: any) => void; rej: (e: any) => void }>();
  onNotification: (method: string, params: any) => void = () => {};

  async open(path = sockPath()): Promise<this> {
    await new Promise<void>((res, rej) => {
      this.sock = connect(path);
      this.sock.once('connect', () => res());
      this.sock.once('error', (e: any) => rej(new Error(`no agent at ${path} (${e.code || e.message}) - start it: longhall-agent serve`)));
    });
    const sp = new LineSplitter();
    this.sock.on('data', d => {
      for (const l of sp.push(d)) {
        let m: any; try { m = JSON.parse(l); } catch { continue; }
        if (m.id !== undefined && m.id !== null && this.waiting.has(m.id)) {
          const w = this.waiting.get(m.id)!; this.waiting.delete(m.id);
          if (m.error) { const e: any = new Error(m.error.message); e.code = m.error.code; e.data = m.error.data; w.rej(e); } else w.res(m.result);
        } else if (m.method) this.onNotification(m.method, m.params);
      }
    });
    this.sock.on('close', () => { for (const w of this.waiting.values()) w.rej(new Error('agent closed the connection')); this.waiting.clear(); });
    return this;
  }

  call(method: string, params: any = {}): Promise<any> {
    const id = ++this.seq;
    return new Promise((res, rej) => {
      this.waiting.set(id, { res, rej });
      this.sock.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  close() { this.sock?.end(); }
}

// ---------- argument parsing ----------

interface Parsed { pos: string[]; flags: Record<string, string | boolean>; rest: string[] }
const BOOL = new Set(['to-tmux', 'json', 'all', 'force', 'confirm', 'no-follow', 'no-enter', 'rc', 'trust', 'restore-draft', 'always', 'noise', 'raw', 'no-rc', 'help', 'worktree', 'no-worktree', 'keep-worktree', 'take-over', 'refresh', 'diff']);
/** 0.27.6: printed after `longhall create` when the session got no team tool (only the hub gives one) */
const NO_TEAM_NOTE = 'longhall: note: this session has no team tool (longhall-team MCP): it can receive messages from other sessions but cannot send any, not even to the coordinator. Sessions that should talk to others are started through the hub (Longhall MCP sessions create, resumeFrom to continue a conversation) or the panel; a restart through the hub (sessions restart) gives an existing session the team tool.\n';

// ---------- longhall-server REST client (armory commands work across nodes, so they go through the hub) ----------

/** URL: LONGHALL_URL (default http://127.0.0.1:8740). Token: LONGHALL_TOKEN, LONGHALL_TOKEN_FILE, <configDir>/cli-token or <configDir>/mcp-token. */
export function serverConfig(env: NodeJS.ProcessEnv = process.env): { url: string; token: string | null; tokenSource: string } {
  const url = (env.LONGHALL_URL || 'http://127.0.0.1:8740').replace(/\/+$/, '');
  if (env.LONGHALL_TOKEN?.trim()) return { url, token: env.LONGHALL_TOKEN.trim(), tokenSource: 'LONGHALL_TOKEN' };
  for (const f of [env.LONGHALL_TOKEN_FILE, join(configDir(), 'cli-token'), join(configDir(), 'mcp-token')]) {
    if (!f) continue;
    try { const t = readFileSync(f, 'utf8').trim(); if (t) return { url, token: t, tokenSource: f }; } catch {}
  }
  return { url, token: null, tokenSource: 'none' };
}

export async function serverApi(path: string, body?: any): Promise<any> {
  const c = serverConfig();
  if (!c.token) throw new Error('no Longhall server token: set LONGHALL_TOKEN or put a token in ~/.config/longhall/cli-token (server.mjs service-token <name> --scopes read,armory)');
  let r: Response;
  try {
    r = await fetch(c.url + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${c.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(300e3) });
  } catch (e: any) { throw new Error(`cannot reach longhall-server at ${c.url} (${e?.cause?.code || e.message}); on a laptop the hub tunnel must be up`); }
  const t = await r.text();
  let j: any = null;
  try { j = t ? JSON.parse(t) : null; } catch {}
  if (!r.ok) throw new Error(`${r.status} ${j?.error?.code || ''}: ${j?.error?.message || t.slice(0, 300)}`);
  return j;
}

/** Text summary of an inventory (one node). */
export function fmtInventory(inv: any): string {
  const out: string[] = [];
  out.push(`node ${inv.node} (${inv.home})${inv.cached ? ' [cached]' : ''}`);
  const cm = inv.claudeMd;
  out.push(`\nCLAUDE.md: ${cm.exists ? `${cm.path} (${(cm.content || '').split('\n').length} lines${cm.imports.length ? `, imports: ${cm.imports.map((i: any) => `${i.ref}${i.exists ? '' : ' (missing)'}${i.symlink ? ` -> ${i.symlink}` : ''}`).join(', ')}` : ''})` : 'none'}${cm.managed ? `, managed by Longhall${cm.managed.drift ? ` (DRIFT: ${cm.managed.drift})` : ''}` : ''}`);
  if (inv.codexAgentsMd?.exists) out.push(`AGENTS.md (Codex): ${inv.codexAgentsMd.path}`);
  const byScope = new Map<string, any[]>();
  for (const s of inv.skills) byScope.set(s.scope, [...(byScope.get(s.scope) || []), s]);
  out.push('\nSkills:');
  for (const [scope, list] of byScope) {
    if (scope === 'plugin') {
      // plugins installed per project repeat their skills: one line per plugin
      const per = new Map<string, { names: Set<string>; installs: Set<string> }>();
      for (const s of list) { const e = per.get(s.plugin) || { names: new Set(), installs: new Set() }; e.names.add(s.name); e.installs.add(s.project || 'user'); per.set(s.plugin, e); }
      out.push(`  plugin (${list.length}): ${[...per].map(([p, e]) => `${p} (${e.names.size} skill${e.names.size === 1 ? '' : 's'}${e.installs.size > 1 ? `, ${e.installs.size} installs` : ''})`).join(', ')}`);
      continue;
    }
    out.push(`  ${scope} (${list.length}): ${list.map((s: any) => `${s.name}${s.project ? ` [${s.project.replace(inv.home, '~')}]` : ''}${s.plugin ? ` [${s.plugin}]` : ''}${s.managed ? ' (managed)' : ''}`).join(', ')}`);
  }
  if (inv.claudeAi) out.push(`  claude.ai: ${inv.claudeAi.note}`);
  out.push(`\nMCP servers (${inv.mcp.length}): ${inv.mcp.map((m: any) => `${m.name} (${m.scope}${m.project ? ` ${m.project.replace(inv.home, '~')}` : ''})`).join(', ') || 'none'}`);
  out.push(`\nSettings files: ${inv.settings.filter((x: any) => x.exists).map((x: any) => `${x.path.replace(inv.home, '~')}${x.error ? ' (invalid JSON)' : ''}`).join(', ')}`);
  const allow = inv.permissions.filter((p: any) => p.kind === 'allow');
  out.push(`\nAllow rules: ${allow.length} (user ${allow.filter((p: any) => p.scope === 'user').length}, project ${allow.filter((p: any) => p.scope === 'project').length}, local ${allow.filter((p: any) => p.scope === 'local').length}); deny rules: ${inv.permissions.filter((p: any) => p.kind === 'deny').length}`);
  out.push(`\nArmory: ${inv.managed?.enrolled ? `enrolled since ${inv.managed.enrolledAt}` : 'not enrolled (inventory only)'}`);
  return out.join('\n');
}

function fmtChanges(p: any, withDiff: boolean): string {
  const out: string[] = [`node ${p.node}: ${p.enrolled ? 'enrolled' : 'NOT enrolled (preview only)'}; armories: ${(p.armories || []).join(', ') || 'none'}`];
  for (const e of p.errors || []) out.push(`  error: ${e}`);
  for (const n of p.notes || []) out.push(`  note: ${n}`);
  for (const c of p.changes || []) {
    out.push(`  ${c.action.padEnd(8)} ${c.item}  ${c.path}${c.stats ? `  (+${c.stats.added} -${c.stats.removed})` : ''}`);
    for (const x of c.conflicts || []) out.push(`           conflict: ${typeof x === 'string' ? x : `${x.path}: ${x.reason}`}`);
    for (const x of c.drift || []) out.push(`           drift: ${typeof x === 'string' ? x : `${x.path} ${x.kind}`}`);
    for (const x of c.files || []) if (x.action !== 'none') out.push(`           ${x.action} ${x.path}`);
    if (withDiff && c.diff) out.push(c.diff.split('\n').map((l: string) => `           ${l}`).join('\n'));
  }
  return out.join('\n');
}

export function parseArgs(argv: string[]): Parsed {
  const pos: string[] = [], rest: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const k = a.slice(2);
      if (BOOL.has(k) || i + 1 >= argv.length) flags[k] = true;
      else flags[k] = argv[++i];
    } else if (a === '-n' && i + 1 < argv.length) flags['n'] = argv[++i];
    else pos.push(a);
  }
  return { pos, flags, rest };
}

// ---------- formatting ----------

const short = (s: string | null | undefined, n: number) => !s ? '' : (s.length > n ? s.slice(0, n - 1) + '…' : s);
const ago = (iso: string | null) => {
  if (!iso) return '-';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
};

function table(rows: string[][]): string {
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => (r[i] || '').length)));
  return rows.map(r => r.map((c, i) => (c || '').padEnd(w[i])).join('  ').trimEnd()).join('\n');
}

function fmtBlock(b: Block): string {
  switch (b.kind) {
    case 'async_question': return b.questions.map(q => `[Codex question] ${q.title}\n${q.options.map(o => `  - ${o}`).join('\n')}`).join('\n');
    case 'text': return b.text;
    case 'thinking': return `  (thinking) ${short(b.text.replace(/\s+/g, ' '), 200)}`;
    case 'tool_use': return `  [${b.name}] ${short(JSON.stringify(b.input), 300)}`;
    case 'tool_result': return `  => ${b.isError ? 'ERROR ' : ''}${short(b.content.trimEnd(), 600)}`;
    case 'image': return '  [image]';
  }
}

export function fmtEntry(e: TranscriptEntry): string | null {
  const ts = e.timestamp ? e.timestamp.slice(11, 19) : '        ';
  if (e.type === 'user' || e.type === 'assistant') {
    if (!e.blocks.length) return null;
    const who = e.type === 'user' ? (e.blocks.every(b => b.kind === 'tool_result') ? 'result' : 'You') : 'Claude';
    const side = e.isSidechain ? ' (subagent)' : '';
    const meta = e.isMeta ? ' (meta)' : '';
    return `${ts} ${who}${side}${meta}${e.model ? ` <${e.model}>` : ''}:\n${e.blocks.map(fmtBlock).join('\n')}`;
  }
  if (e.rawType === 'api-request' && e.request?.querySource === 'repl_main_thread') return `${ts} · API request: ${e.request.model} effort=${e.request.effort}`;
  if (e.type === 'system' && e.text) return `${ts} · system/${e.subtype}: ${short(e.text, 300)}`;
  if (e.type === 'system' && e.subtype) return `${ts} · system/${e.subtype}`;
  if (e.rawType === 'custom-title') return `${ts} · title: ${e.text}`;
  return null;
}

const HELP = `longhall - Longhall agent CLI (socket ${sockPath()})

  longhall info | dirs | ping
  longhall sessions [--all]                  list sessions (managed = created by Longhall)
  longhall show <id>                         session details (JSON)
  longhall history <id> [--limit N] [--after L] [--before L] [--noise]
  longhall tail <id> [-n N] [--no-follow]    latest entries and live follow
  longhall capture <id> [--lines N]          tmux pane capture (read-only)
  longhall send <id> "text" [--force] [--no-enter] [--confirm] [--no-queue]   (an open dialog: queued on the hub, delivered after it closes)
  longhall interrupt <id> [--confirm]        Escape to the pane
  longhall create --cwd DIR --name NAME [--tool claude|codex|antigravity] [--model M] [--effort E] [--mode MODE] [--role R] [--role-mode append|agent]
               (--tool codex: also [--sandbox S] [--approval P]; --role jarl without --cwd starts in the coordinator's home directory)
               [--worktree|--no-worktree] [--prompt "first message"] [--rc] [--trust] [--hooks FILE] [-- extra claude flags]
               (a session started here has no team tool: it cannot message other sessions or the coordinator - start those
               through the hub: Longhall MCP sessions create / restart, or the panel)
  longhall roles                             roles from rolesDir (model, effort, mode, worktree)
  longhall worktree <id> | worktree-remove <id> [--force]   session worktree (without --force only a clean one is removed)
  longhall set <id> [--effort E] [--mode MODE] [--model M] [--force] [--confirm]
  longhall restart <id> [--model M] [--effort E] [--mode MODE] [--name N] [--rc|--no-rc] [--confirm] [--timeout S] [--restore-draft] [--to-tmux]  (--to-tmux --confirm: move a session outside tmux into its own longhall-* tmux session)
  longhall kill <id> [--keep-worktree]       kills a session created by Longhall (tmux longhall-*), removes a clean worktree
  longhall perms                             pending permission requests / questions
  longhall allow <permId> [--always] [--rule 'Bash(npm test:*)'] [--destination session|localSettings|projectSettings|userSettings] [--input JSON]
               [--mode default|acceptEdits|auto]   (ExitPlanMode: mode after plan approval, default = manual)
  longhall dialog <id>                       TUI dialog open in the session (question, options, fingerprint) and the input draft
  longhall keys <id> <key> [<key> ...]       navigation keys for an open dialog: Up Down Left Right Enter Escape Tab Space
  longhall pick <id> <n> [--dialog FINGERPRINT] [--confirm]   pick a TUI dialog option (send refuses while a dialog is open)
  longhall deny <permId> ["reason"]
  longhall answer <permId> <answer1> [<answer2> ...]   answers to AskUserQuestion (option number or label)
  longhall events                            notification stream (session.state, permission.*)
  longhall mcp list <dir> | mcp add <dir> <name> '<json>' [--scope local|user|project] | mcp remove <dir> <name> [--scope ...]
  longhall usage [--days N]
  longhall codex status | limits [--refresh] | threads [--all] | models | usage [--days N]   Codex on this machine (0.11.0)
  longhall inventory [--json]                 read-only inventory of this machine (CLAUDE.md, skills, MCP, settings, rules)
  longhall inventory --all | --node NODE [--refresh]   inventory of the hub's nodes (through longhall-server)
  longhall login [--no-open]                  one-time panel login link (from the hub, over ssh when it is elsewhere), opened in the browser
  longhall armory status                      armories, nodes (available, enrolled) and drift (through longhall-server)
  longhall armory preview NODE [--diff]       what a deploy would change on NODE (read-only)
  longhall armory deploy NODE... --confirm [--take-over]   write managed files on enrolled nodes
  longhall armory drift [NODE]                managed files changed on the nodes since Longhall wrote them
  Global: --json (raw result)
<id> = sessionId, its prefix (>= 6 chars), tmux session name or session name.`;

export async function cli(argv: string[]): Promise<number> {
  const { pos, flags, rest } = parseArgs(argv);
  const cmd = pos[0];
  if (!cmd || cmd === 'help' || flags.help) { console.log(HELP); return 0; }
  if (cmd === 'login') return loginCli(flags as any);
  if (cmd === 'armory' || (cmd === 'inventory' && (flags.all || flags.node))) {
    try { return await armoryCli(pos, flags); } catch (e: any) { console.error(`error: ${e.message}`); return 1; }
  }
  const c = await new RpcClient().open();
  const out = (v: any) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  const json = !!flags.json;
  const num = (k: string) => (flags[k] !== undefined && flags[k] !== true ? Number(flags[k]) : undefined);
  const str = (k: string) => (typeof flags[k] === 'string' ? (flags[k] as string) : undefined);
  const guardUnmanaged = async (id: string) => {
    const s = await c.call('sessions.get', { sessionId: id });
    if (!s.managed && !flags.confirm) throw new Error(`session ${s.name || s.sessionId} (tmux ${s.tmux?.session ?? '-'}) is not managed by Longhall - add --confirm if you are sure`);
    return s;
  };
  try {
    switch (cmd) {
      case 'ping': out(await c.call('ping')); break;
      case 'info': out(await c.call('machine.info')); break;
      case 'dirs': out(await c.call('dirs.list')); break;
      case 'codex': {
        const sub = pos[1] || 'status';
        if (sub === 'status') { out(await c.call('codex.status')); break; }
        if (sub === 'limits') {
          const r = await c.call('codex.limits', { refresh: !!flags.refresh });
          if (json) { out(r); break; }
          const show = (src: string, x: any) => x?.reading?.primary ? `${src}: ${x.reading.primary.usedPercent}% used, resets ${x.reading.primary.resetsAt ?? '?'}, plan ${x.reading.planType ?? '?'} (as of ${x.at})` : `${src}: none`;
          console.log([r.installed ? null : 'codex not installed', show('live', r.live), show('rollout (fallback, may be old)', r.rollout), r.error ? `error: ${r.error}` : null].filter(Boolean).join('\n'));
          break;
        }
        if (sub === 'models') { out(await c.call('codex.models')); break; }
        if (sub === 'usage') { out(await c.call('codex.usage', { days: num('days') ?? 7 })); break; }
        if (sub === 'threads') {
          const list = (await c.call('sessions.list', { all: !!flags.all, tools: ['codex'] })) as any[];
          if (json) { out(list); break; }
          const rows = [['THREAD', 'STATE', 'MODEL', 'EFFORT', 'OWNER', 'WRITABLE', 'ACTIVE', 'CWD', 'NAME']];
          for (const s of list) rows.push([s.sessionId.slice(0, 8), s.state, short(s.model || '-', 18), s.effort || '-', short(s.codex?.owner || '-', 16), s.writable ? 'yes' : 'no', ago(s.lastActivity), short(s.cwd, 34), short(`${s.parentId ? '  ' : ''}${s.name || ''}`, 30)]);
          out(table(rows));
          break;
        }
        throw new Error('usage: longhall codex status | limits [--refresh] | threads [--all] | models | usage [--days N]');
      }
      case 'sessions': case 'ls': {
        const list = await c.call('sessions.list', { all: !!flags.all });
        if (json) { out(list); break; }
        const rows = [['SESSION', 'TMUX', 'STATE', 'MODEL', 'EFFORT', 'MODE', 'MANAGED', 'ACTIVE', 'CWD', 'NAME']];
        for (const s of list) rows.push([s.sessionId.slice(0, 8), s.tmux ? `${s.tmux.session}:${s.tmux.window}` : '-', `${s.state}${s.stateSource === 'hook' ? '' : '?'}`, short((s.model || '-').replace(/^claude-/, ''), 18), s.effort || '-', s.permissionMode || '-', s.managed ? 'yes' : 'no', ago(s.lastActivity), short(s.cwd, 34), short(s.name, 30)]);
        out(table(rows));
        console.log('\n("?" after the state = state from the Claude Code registry / transcript, not from Longhall hooks)');
        break;
      }
      case 'show': out(await c.call('sessions.get', { sessionId: pos[1] })); break;
      case 'history': {
        const r = await c.call('sessions.history', { sessionId: pos[1], limit: num('limit') ?? 30, afterLine: num('after'), beforeLine: num('before'), includeNoise: !!flags.noise });
        if (json) { out(r); break; }
        for (const e of r.entries) { const f = fmtEntry(e); if (f) console.log(`#${e.line} ${f}`); }
        console.log(`-- nextLine=${r.nextLine} totalLines=${r.totalLines}`);
        break;
      }
      case 'tail': {
        const n = Number(flags.n ?? 20);
        // many entries have nothing to show (attachments, metadata) - fetch extra and show the last n
        const r = await c.call('sessions.history', { sessionId: pos[1], limit: n * 8 });
        const shown = r.entries.map((e: TranscriptEntry) => (json ? JSON.stringify(e) : fmtEntry(e))).filter(Boolean).slice(-n);
        for (const f of shown) console.log(f);
        if (flags['no-follow']) break;
        c.onNotification = (m, p) => {
          if (m === 'transcript.entry') { const f = json ? JSON.stringify(p.entry) : fmtEntry(p.entry); if (f) console.log(f); }
          else if (m === 'session.state' && p.sessionId === r.sessionId) console.log(`        · state: ${p.state}${p.permissionMode ? ` mode=${p.permissionMode}` : ''}${p.effort ? ` effort=${p.effort}` : ''}${p.model ? ` model=${p.model}` : ''} (${p.event})`);
          else if (m === 'permission.request' && p.sessionId === r.sessionId) console.log(`        · REQUEST ${p.id}: ${p.toolName} ${short(JSON.stringify(p.toolInput), 200)}  ->  longhall allow ${p.id} | longhall deny ${p.id} "reason"`);
          else if (m === 'permission.resolved' && p.sessionId === r.sessionId) console.log(`        · request ${p.id}: ${p.decision} (${p.by})`);
        };
        await c.call('sessions.subscribe', { sessionId: r.sessionId, fromLine: r.totalLines });
        await new Promise(() => {});
        break;
      }
      case 'capture': { const r = await c.call('sessions.capture', { sessionId: pos[1], lines: num('lines') ?? 40 }); out(json ? r : r.screen); break; }
      case 'send': {
        await guardUnmanaged(pos[1]);
        const text = pos.slice(2).join(' ');
        try { out(await c.call('sessions.send', { sessionId: pos[1], text, force: !!flags.force, submit: !flags['no-enter'] })); }
        catch (e: any) {
          // 0.16.3: an open dialog - the hub keeps the message and delivers it once the dialog is closed (never into it)
          if (e?.code !== -32011 || flags['no-queue']) throw e;
          const info = await c.call('machine.info', {});
          const sid = e.data?.sessionId || pos[1];
          let res: any;
          try { res = await serverApi(`/api/machines/${encodeURIComponent(info.name)}/sessions/${encodeURIComponent(sid)}/send`, { text, force: !!flags.force, submit: !flags['no-enter'], queue: true }); }
          catch (he: any) { throw new Error(`${e.message}\n(not queued either: ${he.message})`); }
          if (!res?.queued) { out(res); break; }
          if (json) out(res);
          else console.log(`queued on the hub as #${res.inboxId} (position ${res.position}): ${res.reason} - delivered automatically once it is closed, in order and once. Do not send it again.`);
        }
        break;
      }
      case 'interrupt': await guardUnmanaged(pos[1]); out(await c.call('sessions.interrupt', { sessionId: pos[1] })); break;
      case 'create': {
        // 0.23.14: a coordinator without --cwd starts in the coordinator's home (the agent names and makes it)
        const where = str('cwd') ? resolvePath(str('cwd')!) : str('role') === 'jarl' ? undefined : resolvePath(process.cwd());
        const tool = str('tool') ?? 'claude';
        if (!['claude', 'codex', 'antigravity'].includes(tool)) throw new Error('--tool: claude, codex or antigravity');
        if (tool === 'codex') {
          // a Codex thread: the same recipe the panel and the MCP send
          const cx: any = { tool: 'codex', cwd: where, name: str('name'), model: str('model') ?? undefined, effort: str('effort') ?? undefined, sandbox: str('sandbox') ?? undefined, approvalPolicy: str('approval') ?? undefined, role: str('role') ?? undefined };
          for (const k of Object.keys(cx)) if (cx[k] === undefined) delete cx[k];
          out(await c.call('sessions.create', { recipe: cx, prompt: str('prompt') }));
          break;
        }
        if (tool === 'antigravity') {
          const ag: any = { tool: 'antigravity', cwd: where, name: str('name') || 'Antigravity', mode: str('mode') ?? 'default', model: str('model') ?? undefined, effort: str('effort') ?? undefined, role: str('role') ?? undefined };
          for (const k of Object.keys(ag)) if (ag[k] === undefined) delete ag[k];
          const res = await c.call('sessions.create', { recipe: ag, trust: true, prompt: str('prompt') });
          out(res);
          // 0.27.6: only the hub gives a session its team tool
          if (!res?.workerMcp) process.stderr.write(NO_TEAM_NOTE);
          break;
        }
        const recipe: any = { cwd: where, name: str('name'), model: str('model') ?? null, effort: str('effort') ?? null, permissionMode: str('mode') ?? 'default', role: str('role') ?? null, roleMode: str('role-mode') ?? null, remoteControl: !!flags.rc, extraArgs: rest };
        if (flags.worktree) recipe.worktree = true;
        if (flags['no-worktree']) recipe.worktree = false;
        const res = await c.call('sessions.create', { recipe, trust: !!flags.trust, hooksSettings: str('hooks') ? resolvePath(str('hooks')!) : undefined, prompt: str('prompt') });
        out(res);
        // 0.27.6: a session started here has no team tool (9.12.2026: Jarl resumed an order session with this command,
        // linked it to the release session, and the session could not send it its handover)
        if (!res?.workerMcp) process.stderr.write(NO_TEAM_NOTE);
        break;
      }
      case 'set': {
        await guardUnmanaged(pos[1]);
        out(await c.call('sessions.set', { sessionId: pos[1], effort: str('effort'), permissionMode: str('mode'), model: str('model'), force: !!flags.force }));
        break;
      }
      case 'restart': {
        const changes: any = {};
        if (str('model')) changes.model = str('model');
        if (str('effort')) changes.effort = str('effort');
        if (str('mode')) changes.permissionMode = str('mode');
        if (str('name')) changes.name = str('name');
        if (flags.rc) changes.remoteControl = true;
        if (flags['no-rc']) changes.remoteControl = false;
        out(await c.call('sessions.restart', { sessionId: pos[1], changes, confirm: !!flags.confirm, timeoutSec: num('timeout'), restoreDraft: !!flags['restore-draft'], moveToTmux: !!flags['to-tmux'] }));
        break;
      }
      case 'kill': out(await c.call('sessions.kill', { sessionId: pos[1], removeWorktree: !flags['keep-worktree'] })); break;
      case 'roles': {
        const r = await c.call('roles.list');
        if (json) { out(r); break; }
        const rows = [['ROLE', 'NAME', 'MODEL', 'EFFORT', 'ROLE.md', 'WORKTREE', 'SKILLS', 'DESCRIPTION']];
        for (const x of r.roles) rows.push([x.name, x.label || '-', x.model || '-', x.effort || '-', x.hasRolePrompt ? 'yes' : 'no', x.worktree ? 'yes' : 'no', String(x.skills.length), short(x.description, 60)]);
        out(`rolesDir: ${r.rolesDir}, default mode: ${r.roleMode}\n` + table(rows));
        break;
      }
      case 'worktree': out(await c.call('worktree.status', { sessionId: pos[1] })); break;
      case 'worktree-remove': out(await c.call('worktree.remove', { sessionId: pos[1], force: !!flags.force })); break;
      case 'perms': {
        const list = await c.call('permissions.list');
        if (json || !list.length) { out(json ? list : 'no pending requests'); break; }
        for (const p of list) console.log(`${p.id}  ${p.event}  ${p.toolName}  session ${String(p.sessionId).slice(0, 8)}  until ${p.expiresAt.slice(11, 19)}\n    ${short(JSON.stringify(p.toolInput), 400)}${p.suggestions ? `\n    suggestions: ${short(JSON.stringify(p.suggestions), 400)}` : ''}`);
        break;
      }
      case 'allow': {
        const updatedInput = str('input') ? JSON.parse(str('input')!) : undefined;
        const rules = str('rule') ? [str('rule')!] : undefined;
        out(await c.call('permissions.respond', { id: pos[1], decision: flags.always || rules ? 'allow_always' : 'allow', updatedInput, destination: str('destination'), rules, mode: str('mode') }));
        break;
      }
      case 'dialog': out(await c.call('sessions.dialog', { sessionId: pos[1] })); break;
      case 'pick': {
        // answer a TUI dialog with an option key; the dialog fingerprint comes from `longhall dialog <id>`
        await guardUnmanaged(pos[1]);
        const d = await c.call('sessions.dialog', { sessionId: pos[1] });
        if (!d.dialog) throw new Error('the terminal has no open dialog');
        out(await c.call('sessions.answerDialog', { sessionId: pos[1], dialogId: str('dialog') || d.dialog.id, key: pos[2] }));
        break;
      }
      case 'keys': {
        // navigation keys for a dialog without numbered options: longhall keys <id> Down Right Enter
        await guardUnmanaged(pos[1]);
        const d = await c.call('sessions.dialog', { sessionId: pos[1] });
        if (!d.dialog) throw new Error('the terminal has no open dialog');
        out(await c.call('sessions.answerDialog', { sessionId: pos[1], dialogId: str('dialog') || d.dialog.id, keys: pos.slice(2) }));
        break;
      }
      case 'allow-always': out(await c.call('permissions.respond', { id: pos[1], decision: 'allow_always', destination: str('destination') })); break;
      case 'deny': out(await c.call('permissions.respond', { id: pos[1], decision: 'deny', message: pos.slice(2).join(' ') || undefined })); break;
      case 'answer': out(await c.call('permissions.respond', { id: pos[1], decision: 'allow', answers: pos.slice(2) })); break;
      case 'events': {
        c.onNotification = (m, p) => console.log(JSON.stringify({ at: new Date().toISOString(), method: m, params: p }));
        await c.call('ping');
        await new Promise(() => {});
        break;
      }
      case 'mcp': {
        const sub = pos[1];
        const dir = resolvePath(pos[2] || process.cwd());
        if (sub === 'list') { const r = await c.call('mcp.list', { dir }); out(json ? r : r.raw || r.stderr); }
        else if (sub === 'add') out(await c.call('mcp.add', { dir, scope: str('scope') || 'local', name: pos[3], config: JSON.parse(pos[4] || '{}') }));
        else if (sub === 'remove') out(await c.call('mcp.remove', { dir, scope: str('scope') || 'local', name: pos[3] }));
        else throw new Error('mcp list|add|remove');
        break;
      }
      case 'usage': {
        const r = await c.call('usage.report', { days: num('days') ?? 7, raw: !!flags.raw });
        if (json || flags.raw) { out(r); break; }
        const rows = [['SESSION', 'MSGS', 'INPUT', 'CACHE WRITE', 'CACHE READ', 'OUTPUT', 'CWD', 'TITLE']];
        for (const s of r.sessions.slice(0, 25)) rows.push([s.sid.slice(0, 8), String(s.msgs), String(s.in), String(s.cw5 + s.cw1h), String(s.cr), String(s.out), short(s.cwd, 30), short(s.title, 40)]);
        out(table(rows));
        break;
      }
      case 'inventory': { const r = await c.call('inventory.get'); out(json ? r : fmtInventory(r)); break; }
      default: console.error(`unknown command: ${cmd}\n\n${HELP}`); return 2;
    }
  } catch (e: any) {
    console.error(`error: ${e.message}${e.data ? ' ' + JSON.stringify(e.data) : ''}`);
    c.close();
    return 1;
  }
  c.close();
  return 0;
}

/** Armory commands and multi-node inventory: through the longhall-server REST API. */
async function armoryCli(pos: string[], flags: Record<string, string | boolean>): Promise<number> {
  const json = !!flags.json;
  const out = (v: any) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  if (pos[0] === 'inventory') {
    const q = typeof flags.node === 'string' ? `?node=${encodeURIComponent(flags.node)}${flags.refresh ? '&refresh=1' : ''}` : flags.refresh ? '?refresh=1' : '';
    const r = await serverApi(`/api/inventory${q}`);
    if (json) { out(r); return 0; }
    for (const [n, inv] of Object.entries<any>(r.nodes)) out(inv.error ? `node ${n}: unavailable - ${inv.error}` : fmtInventory(inv) + '\n');
    return 0;
  }
  const sub = pos[1];
  if (sub === 'status') {
    const [o, d] = await Promise.all([serverApi('/api/armory'), serverApi('/api/armory/drift')]);
    if (json) { out({ ...o, drift: d.nodes }); return 0; }
    console.log('Armories:');
    for (const a of o.armories) console.log(`  ${a.name.padEnd(16)} ${String(a.kind || '?').padEnd(9)} ${a.node || 'server'}:${a.path}  auto-commit ${a.autoCommit ? 'on' : 'off'}${a.error ? `  ERROR ${a.error}` : ''}${a.errors?.length ? `  (${a.errors.length} problems)` : ''}`);
    console.log('Nodes:');
    for (const n of o.nodes) {
      const dn = d.nodes.find((x: any) => x.node === n.name);
      console.log(`  ${n.name.padEnd(16)} ${n.status.padEnd(10)} agent ${n.agentVersion || '?'}  ${n.available ? (n.enrolled ? 'enrolled' : 'not enrolled') : `unavailable: ${n.reason}`}${dn?.drift?.length ? `  DRIFT: ${dn.drift.map((x: any) => x.item).join(', ')}` : ''}`);
    }
    return 0;
  }
  if (sub === 'preview') {
    if (!pos[2]) throw new Error('usage: longhall armory preview NODE [--diff]');
    const p = await serverApi(`/api/armory/nodes/${encodeURIComponent(pos[2])}/preview`);
    out(json ? p : fmtChanges(p, !!flags.diff));
    return 0;
  }
  if (sub === 'deploy') {
    const nodes = pos.slice(2);
    if (!nodes.length) throw new Error('usage: longhall armory deploy NODE... --confirm');
    if (!flags.confirm) throw new Error('deploy writes managed files on the nodes: review `longhall armory preview NODE` first, then add --confirm');
    const r = await serverApi('/api/armory/deploy', { nodes, confirm: true, takeOver: !!flags['take-over'] });
    if (json) { out(r); return 0; }
    let failed = 0;
    for (const x of r.results) {
      if (!x.ok) { failed++; console.log(`${x.node}: FAILED - ${x.error}`); continue; }
      console.log(`${x.node}: ${x.applied} change(s)${x.backupDir ? `, backup ${x.backupDir}` : ''}`);
      for (const c of x.changes || []) if (c.action !== 'none') console.log(`  ${c.action.padEnd(8)} ${c.item}  ${c.path}`);
    }
    return failed ? 1 : 0;
  }
  if (sub === 'drift') {
    const d = await serverApi('/api/armory/drift');
    const list = pos[2] ? d.nodes.filter((x: any) => x.node === pos[2]) : d.nodes;
    if (json) { out(list); return 0; }
    for (const n of list) {
      if (!n.enrolled) { console.log(`${n.node}: not enrolled`); continue; }
      if (n.error) { console.log(`${n.node}: ${n.error}`); continue; }
      console.log(`${n.node}: ${n.drift.length ? n.drift.map((x: any) => `${x.item} (${x.state})`).join(', ') : 'no drift'}`);
      for (const x of n.drift) if (x.diff) console.log(x.diff.split('\n').map((l: string) => `    ${l}`).join('\n'));
    }
    return 0;
  }
  throw new Error('usage: longhall armory status | preview NODE | deploy NODE... --confirm | drift [NODE]');
}
