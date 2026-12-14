// Armory RPC methods of the agent (protocol 2, tool targets 3, one canon for all tools 4). Read-only: inventory.get,
// armory.status, armory.preview, armory.nodeFiles, armory.fs.tree, armory.fs.read, armory.git (status, remote),
// armory.mcp.extract. Writing: armory.apply (enrolled tool targets only), armory.enroll / armory.unenroll,
// armory.fs.write / armory.fs.remove (armory checkout only, writable armory paths), armory.git commit,
// armory.mcp.adopt (stores the extracted secret values in the node-local secret store, nothing else).
import { RpcError, ERR } from '../rpc.mjs';
import { buildInventory, NodeCtx } from './inventory.mjs';
import { plan, apply, status, enroll, unenroll, readManifest, nodeFiles, removeSkill, enrolledFor, enrolledAny, Tool, secretsPath } from './node.mjs';
import { TOOL_IDS, isToolId } from './toolmeta.mjs';
import { adapter } from './tools/index.mjs';
import { realFile } from './tools/adapter.mjs';
import { readText } from './fsops.mjs';
import { toCanon, translate, resolve as resolvePh, sameServer, extractSecrets, secretName, secretEnvValue, literalSecrets, hasCredential, canonKey } from './mcpcanon.mjs';
import { readSecrets, writeSecrets, nameForValue } from './secrets.mjs';
import { looksSecretKey, looksSecretValue, redactString } from './redact.mjs';
import { readTreeStamped, writeArmoryFile, removeArmoryPath, armoryGit, ArmoryFsError, safeArmoryPath, toTreeFile } from './fsops.mjs';
import { readFileSync, existsSync, statSync } from 'node:fs';
import type { DesiredNode } from './model.mjs';
import { listProjectSkills, readProjectSkill, writeProjectSkill, removeProjectSkill, commitProjectSkill, linkProjectSkill } from './projskills.mjs';
import { repoStatus, repoRead, repoPrepare } from './librepo.mjs';
import { importFetch } from './libimport.mjs';
import { listProjectAgents, readProjectAgent } from './projagents.mjs';
import { replaceLibraryCopy } from './libproj.mjs';
import { join } from 'node:path';

export type { NodeCtx };

function desiredOf(p: any): DesiredNode {
  const d = p?.desired;
  if (!d || typeof d !== 'object' || typeof d.node !== 'string' || !Array.isArray(d.skills) || !Array.isArray(d.settings) || !Array.isArray(d.projects) || !Array.isArray(d.dirs)) {
    throw new RpcError(ERR.PARAMS, 'desired: a desired node state computed by the server');
  }
  return d;
}

const planOpts = (p: any) => ({
  only: Array.isArray(p.only) ? p.only.map(String) : undefined,
  takeOver: p.takeOver === true,
  overwriteDrift: p.overwriteDrift === true,
});

const toolOf = (p: any): Tool => {
  if (p?.tool === undefined || p?.tool === null || p?.tool === '') return 'claude';
  if (isToolId(p.tool)) return p.tool;
  throw new RpcError(ERR.PARAMS, `tool: ${TOOL_IDS.join(' | ')}`);
};

/** machine.info: is the tool present on this node (adapter detection, read-only). */
export function detectTool(ctx: NodeCtx, tool: string) {
  try { const d = adapter(tool).detect(ctx); return { installed: d.installed, detail: d.detail }; } catch { return { installed: false, detail: null }; }
}

/** A path under the node's home becomes ~/... in the canon (the same canon then works on every node). */
function homeRel(v: any, home: string): any {
  const h = home.replace(/\/+$/, '');
  if (typeof v === 'string') return v === h ? '~' : v.startsWith(h + '/') ? '~' + v.slice(h.length) : v;
  if (Array.isArray(v)) return v.map(x => homeRel(x, home));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, homeRel(x, home)]));
  return v;
}

/**
 * Turns one server from a tool's own config into canon: the Claude .mcp.json object with every credential replaced by
 * ${secret:NAME} (values go to the node's secret store on adopt, never into the result), paths under the home as ~/,
 * and the tool-specific keys as that tool's overrides. With `hint` (the current canon), an unchanged server returns
 * the hint as it is. Returns names and states of the secrets only.
 */
export function mcpExtract(ctx: NodeCtx, p: any, write: boolean) {
  const tool = toolOf(p);
  const name = String(p?.name || '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw new RpcError(ERR.PARAMS, 'name: an MCP server name');
  const ad = adapter(tool);
  const parsed = ad.mcp.read(readText(realFile(ad.mcp.path(ctx))));
  if (!parsed.ok) throw new RpcError(ERR.STATE, `${ad.meta.mcpConfig} cannot be read: ${parsed.error}`);
  const cur = parsed.servers[name];
  if (cur === undefined) throw new RpcError(ERR.NOT_FOUND, `no MCP server ${name} in ${ad.meta.mcpConfig}`);
  const storePath = secretsPath(ctx);
  const store = readSecrets(storePath);
  const env = ctx.env || process.env;
  if (p?.hint?.server) {
    const tr = translate(tool, p.hint.server, p.hint.meta || null);
    if (tr.native && store.ok) {
      const r = resolvePh(tr.native, { home: ctx.home, secrets: store.values, env });
      if (!r.missing.length && sameServer(tool, cur, r.value)) return { tool, name, canon: p.hint.server, overrides: p.hint.meta?.overrides?.[tool] || {}, unchanged: true, secrets: [], notes: [], storePath };
    }
  }
  if (!store.ok) throw new RpcError(ERR.STATE, store.error || 'secret store unusable');
  const c = toCanon(tool, cur);
  const pending: Record<string, string> = {};
  const states: { name: string; from: string; status: string }[] = [];
  const ex = extractSecrets(name, homeRel(c.server, ctx.home), {
    secretEnv: Array.isArray(p?.secretEnv) ? p.secretEnv.map(String) : undefined,
    allEnv: p?.allEnv === true,
    nameFor: (part, value) => { const n = nameForValue(store.values, pending, secretName(name, part), value); if (n.status !== 'existing') pending[n.name] = value; if (!states.some(s => s.name === n.name)) states.push({ name: n.name, from: part, status: n.status }); return n.name; },
  });
  for (const s of ex.secrets) { const st = states.find(x => x.name === s.name); if (st) st.from = s.from; }
  // tool-only keys go to that tool's overrides - except anything that looks like a credential
  const notes: string[] = [];
  const overrides: any = {};
  const secretish = (k: string, v: any): boolean => (typeof v === 'string' ? looksSecretKey(k) || looksSecretValue(v) || hasCredential(v) : Array.isArray(v) ? v.some((x, i) => secretish(String(i), x)) : v && typeof v === 'object' ? Object.entries(v).some(([kk, vv]) => secretish(kk, vv)) : false);
  for (const [k, v] of Object.entries<any>(homeRel(c.overrides, ctx.home))) {
    if (secretish(k, v)) { notes.push(`${k} is left out of the canon: it looks like a credential (set it per node by hand, or reference a secret in the canon)`); continue; }
    overrides[k] = v;
  }
  // the same server in the other tools: when its canon part is the same, its tool-only keys become that tool's
  // overrides too (e.g. Codex startup_timeout_sec or approvals), so adopting from one tool does not flatten the others
  const others: Record<string, { same: boolean; overrides: any }> = {};
  for (const t of TOOL_IDS) {
    if (t === tool) continue;
    const oad = adapter(t);
    const op = oad.mcp.read(readText(realFile(oad.mcp.path(ctx))));
    const o = op.ok ? op.servers[name] : undefined;
    if (o === undefined) continue;
    const oc = toCanon(t, o);
    const same = canonKey(oc.server) === canonKey(c.server);
    const ov: any = {};
    if (same) for (const [k, v] of Object.entries<any>(homeRel(oc.overrides, ctx.home))) if (!secretish(k, v)) ov[k] = v;
    others[t] = { same, overrides: ov };
  }
  const left = literalSecrets(ex.server);
  if (left.length) notes.push(`still literal after extraction: ${left.join(', ')} - check the result`);
  void secretEnvValue;
  if (write && Object.keys(pending).length) writeSecrets(storePath, pending);
  return { tool, name, canon: ex.server, overrides, others, unchanged: false, secrets: states, notes, storePath, written: write && Object.keys(pending).length > 0 };
}

export async function call(ctx: NodeCtx, method: string, p: any): Promise<any> {
  try {
    switch (method) {
      case 'inventory.get': return buildInventory(ctx, { manifest: readManifest(ctx) });
      case 'armory.status': return status(ctx);
      case 'armory.preview': {
        const d = desiredOf(p);
        if (d.node !== ctx.name) throw new RpcError(ERR.PARAMS, `desired state is for node ${d.node}, this is ${ctx.name}`);
        const r = plan(ctx, d, planOpts(p));
        return { node: ctx.name, dryRun: true, enrolled: enrolledFor(r.manifest, 'claude'), enrolledTools: Object.fromEntries(TOOL_IDS.map(t => [t, enrolledFor(r.manifest, t)])), changes: r.changes, notes: r.notes };
      }
      case 'armory.apply': {
        const d = desiredOf(p);
        if (d.node !== ctx.name) throw new RpcError(ERR.PARAMS, `desired state is for node ${d.node}, this is ${ctx.name}`);
        if (p.confirm !== true) throw new RpcError(ERR.NEEDS_CONFIRM, 'armory.apply writes managed files on the node - confirm: true is required');
        const m = readManifest(ctx);
        if (!enrolledAny(m)) throw new RpcError(ERR.STATE, `node ${ctx.name} is not enrolled in the armory`);
        return { node: ctx.name, dryRun: false, ...apply(ctx, d, { ...planOpts(p), actor: String(p.actor || 'longhall') }) };
      }
      case 'armory.enroll': if (p.confirm !== true) throw new RpcError(ERR.NEEDS_CONFIRM, 'confirm: true is required'); return enroll(ctx, String(p.actor || 'longhall'), toolOf(p));
      case 'armory.unenroll': return unenroll(ctx, String(p.actor || 'longhall'), toolOf(p));
      case 'armory.nodeFiles': return nodeFiles(ctx, p);
      case 'armory.skill.remove': return removeSkill(ctx, p);
      case 'armory.projectSkills.list': return listProjectSkills(ctx, p);
      case 'armory.projectSkills.read': return readProjectSkill(ctx, p);
      case 'armory.projectSkills.write': return writeProjectSkill(ctx, p);
      case 'armory.projectSkills.remove': return removeProjectSkill(ctx, p);
      case 'armory.projectSkills.commit': return commitProjectSkill(ctx, p);
      case 'armory.projectSkills.link': return linkProjectSkill(ctx, p);
      // 0.24.1: library skills kept in project repositories (mode repo); prepare without confirm is a dry run
      case 'armory.libraryRepo.status': return await repoStatus(ctx, p);
      case 'armory.libraryRepo.read': return await repoRead(ctx, p);
      case 'armory.libraryRepo.prepare': return await repoPrepare(ctx, p);
      // 0.23.3: a hand-made copy of a library skill in a checkout moved into the backups (without confirm: the checks only)
      case 'armory.libraryCopy.replace': return replaceLibraryCopy(ctx, p);
      // 0.27.0: the Claude Code agents of project checkouts (.claude/agents/<name>.md), read-only
      case 'armory.projectAgents.list': return listProjectAgents(ctx, p || {});
      case 'armory.projectAgents.read': return readProjectAgent(ctx, p || {});
      // 0.25.x: one skill folder of a git repository for a library import (a temporary clone, always removed). file://
      // URLs only when the agent was started with LONGHALL_IMPORT_ALLOW_FILE=1 (tests) - never from a parameter.
      case 'armory.import.fetch': return await importFetch({ url: p?.url, ref: p?.ref, path: p?.path, kind: p?.kind }, { tmpRoot: join(ctx.stateDir, 'armory', 'import-tmp'), allowFile: process.env.LONGHALL_IMPORT_ALLOW_FILE === '1' });
      // 0.23.3: with a stamp (and since: unchanged / delta answers, see readTreeStamped)
      case 'armory.fs.tree': return readTreeStamped(p.root, { all: p.all === true, since: typeof p.since === 'string' ? p.since : null });
      case 'armory.fs.read': {
        const { abs } = safeArmoryPath(p.root, String(p.path || ''));
        if (!existsSync(abs) || !statSync(abs).isFile()) throw new RpcError(ERR.NOT_FOUND, `no file ${p.path}`);
        return toTreeFile(String(p.path), readFileSync(abs));
      }
      case 'armory.fs.write': {
        if (typeof p.content !== 'string') throw new RpcError(ERR.PARAMS, 'content: string');
        return writeArmoryFile(p.root, String(p.path || ''), p.content, p.encoding === 'base64' ? 'base64' : 'utf8', p.mode === 0o755 ? 0o755 : undefined);
      }
      case 'armory.fs.remove': return removeArmoryPath(p.root, String(p.path || ''));
      case 'armory.git': return armoryGit(p.root, String(p.action || 'status'), { message: p.message, paths: p.paths, author: p.author });
      case 'armory.mcp.extract': return mcpExtract(ctx, p, false);
      case 'armory.mcp.adopt': if (p.confirm !== true) throw new RpcError(ERR.NEEDS_CONFIRM, 'armory.mcp.adopt stores secret values in the node-local secret store - confirm: true is required'); return mcpExtract(ctx, p, true);
    }
    throw new RpcError(ERR.NO_METHOD, `unknown method ${method}`);
  } catch (e: any) {
    if (e instanceof RpcError) throw e;
    if (e instanceof ArmoryFsError) throw new RpcError(e.code === 'NOT_FOUND' ? ERR.NOT_FOUND : ERR.PARAMS, e.message);
    throw new RpcError(ERR.INTERNAL, String(e?.message || e));
  }
}
