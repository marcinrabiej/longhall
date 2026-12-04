import { existsSync, readFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readJson, json, write, run } from './core.mjs';

export function detect(home = homedir()) {
  const bin = name => { try { return run('/bin/sh', ['-c', 'command -v "$1"', 'sh', name]); } catch { return null; } };
  return [
    { id: 'claude', binary: bin('claude'), data: existsSync(join(home, '.claude')), file: join(home, '.claude.json') },
    { id: 'codex', binary: bin('codex'), data: existsSync(join(home, '.codex')), file: join(home, '.codex/config.toml') },
    { id: 'antigravity', binary: bin('agy'), data: existsSync(join(home, '.gemini/antigravity')) || existsSync(join(home, '.gemini/config')) || existsSync('/Applications/Antigravity.app'), file: join(home, '.gemini/config/mcp_config.json') },
  ].map(t => ({ ...t, installed: !!t.binary || t.data }));
}
export async function configureMcp(p, tools, url) {
  const { parseToml, editMcpServers } = await import(pathToFileURL(join(p.share, 'installer/toml.mjs')));
  const ownershipFile = join(p.config, 'mcp-ownership.json');
  const owned = readJson(ownershipFile, {});
  const native = { command: process.execPath, args: [join(p.share, 'mcp.mjs')], env: { LONGHALL_URL: url, LONGHALL_TOKEN_FILE: join(p.config, 'mcp-token') } };
  for (const t of tools.filter(t => t.installed)) {
    const old = existsSync(t.file) ? readFileSync(t.file, 'utf8') : '';
    const obj = t.id === 'codex' ? parseToml(old).value : old.trim() ? JSON.parse(old) : {};
    const current = (t.id === 'codex' ? obj.mcp_servers : obj.mcpServers)?.longhall;
    if (current && (!owned[t.id] || !isDeepStrictEqual(current, owned[t.id].native))) throw new Error(`${t.file}: existing longhall MCP entry is not owned by this installation (or was edited). Rename it or remove it explicitly before retrying.`);
    if (!owned[t.id]) {
      const backup = join(p.config, 'backups', `${t.id}-mcp-${Date.now()}`);
      if (existsSync(t.file)) { mkdirSync(dirname(backup), { recursive: true, mode: 0o700 }); copyFileSync(t.file, backup); }
      owned[t.id] = { file: t.file, native, backup: old ? backup : null };
    }
    const edited = t.id === 'codex' ? editMcpServers(old, [{ name: 'longhall', native }]) : null;
    if (edited?.errors.length) throw new Error(edited.errors.join('; '));
    const text = t.id === 'codex' ? edited.text : JSON.stringify({ ...obj, mcpServers: { ...obj.mcpServers, longhall: native } }, null, 2) + '\n';
    // Store intent first so an interrupted install is recoverable.
    owned[t.id].native = native; json(ownershipFile, owned); write(t.file, text);
    console.error(`MCP registered: ${t.id} (new tool sessions only)`);
  }
}
export async function removeMcp(p) {
  const { parseToml, editMcpServers } = await import(pathToFileURL(join(p.share, 'installer/toml.mjs')));
  const file = join(p.config, 'mcp-ownership.json');
  const owned = readJson(file, {});
  for (const [id, o] of Object.entries(owned)) {
    if (!existsSync(o.file)) { delete owned[id]; continue; }
    const text = readFileSync(o.file, 'utf8');
    const obj = id === 'codex' ? parseToml(text).value : JSON.parse(text);
    const current = (id === 'codex' ? obj.mcp_servers : obj.mcpServers)?.longhall;
    if (current && !isDeepStrictEqual(current, o.native)) throw new Error(`MCP entry was edited: ${o.file}. Remove or rename longhall explicitly before uninstalling.`);
    if (current) {
      if (id === 'codex') { const edit = editMcpServers(text, [{ name: 'longhall', native: null }]); if (edit.errors.length) throw new Error(edit.errors.join('; ')); write(o.file, edit.text); }
      else { delete obj.mcpServers.longhall; write(o.file, JSON.stringify(obj, null, 2) + '\n'); }
    }
    delete owned[id];
  }
  json(file, owned);
}

export async function verifyMcp(p) {
  const { parseToml } = await import(pathToFileURL(join(p.share, 'installer/toml.mjs')));
  const owned = readJson(join(p.config, 'mcp-ownership.json'), {});
  for (const [id, o] of Object.entries(owned)) {
    const text = readFileSync(o.file, 'utf8');
    const value = id === 'codex' ? parseToml(text).value.mcp_servers?.longhall : JSON.parse(text).mcpServers?.longhall;
    if (!isDeepStrictEqual(value, o.native)) throw new Error(`${id}: Longhall MCP entry missing or changed; review ${o.file}`);
  }
  return `${Object.keys(owned).length} owned registrations; no secrets printed`;
}
