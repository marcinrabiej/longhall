#!/usr/bin/env node
// Checks the pinned Codex app-server protocol subset (src/codex/protocol.mts) against the installed codex binary:
// generates the JSON schema with `codex app-server generate-json-schema` into a temp dir and verifies that every
// method, notification and request field Longhall relies on still exists. Read-only (no app-server is started).
// Usage: npm run codex-protocol [-- /path/to/codex]   or   node scripts/codex-protocol-check.mjs --schema-dir <dir> (a schema
// generated elsewhere, e.g. on another machine)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveCodexBinary } from '../build/codex/bin.mjs';
import { CLIENT_METHODS, SERVER_REQUESTS, NOTIFICATIONS, PINNED_CODEX_VERSION } from '../build/codex/protocol.mjs';

const si = process.argv.indexOf('--schema-dir');
const given = si > 0 ? process.argv[si + 1] : null;
const bin = given ? null : process.argv[2] || resolveCodexBinary({}).path;
if (!given && !bin) { console.error('codex not installed (pass the path as an argument)'); process.exit(2); }
const version = bin ? execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim() : `schema from ${given}`;
const dir = given || mkdtempSync(join(tmpdir(), 'longhall-codex-schema-'));
try {
  if (bin) execFileSync(bin, ['app-server', 'generate-json-schema', '--out', dir], { stdio: 'ignore' });
  const methods = f => new Set((JSON.parse(readFileSync(join(dir, f), 'utf8')).oneOf || []).map(x => x?.properties?.method?.enum?.[0]).filter(Boolean));
  const client = methods('ClientRequest.json'), server = methods('ServerRequest.json'), notes = methods('ServerNotification.json');
  const props = f => { const p = [join(dir, 'v2', f), join(dir, f)].find(x => existsSync(x)); return p ? new Set(Object.keys(JSON.parse(readFileSync(p, 'utf8')).properties || {})) : null; };
  const fields = {
    'ThreadStartParams.json': ['model', 'cwd', 'approvalPolicy', 'sandbox', 'serviceName'],
    'TurnStartParams.json': ['threadId', 'input', 'effort', 'summary', 'model', 'approvalPolicy', 'sandboxPolicy'],
    'TurnInterruptParams.json': ['threadId', 'turnId'],
    'ThreadResumeParams.json': ['threadId', 'excludeTurns', 'model', 'approvalPolicy', 'sandbox'],
    'CommandExecutionRequestApprovalParams.json': ['threadId', 'turnId', 'itemId', 'command', 'cwd', 'reason'],
    'FileChangeRequestApprovalParams.json': ['threadId', 'turnId', 'itemId', 'reason'],
    'GetAccountRateLimitsResponse.json': ['rateLimits', 'rateLimitsByLimitId', 'accountId'],
  };
  const missing = [];
  for (const file of ['TurnStartParams.json', 'TurnSteerParams.json']) {
    const schema = JSON.parse(readFileSync(join(dir, 'v2', file), 'utf8'));
    const variants = schema.definitions?.UserInput?.oneOf || [];
    if (!variants.some(x => x.properties?.type?.enum?.includes('localImage') && x.required?.includes('path'))) missing.push(`${file}: localImage input with path`);
  }
  for (const m of CLIENT_METHODS) if (!client.has(m)) missing.push(`client method ${m}`);
  for (const m of SERVER_REQUESTS) if (!server.has(m)) missing.push(`server request ${m}`);
  for (const m of NOTIFICATIONS) if (!notes.has(m)) missing.push(`notification ${m}`);
  for (const [f, ks] of Object.entries(fields)) { const p = props(f); if (!p) { missing.push(`schema ${f}`); continue; } for (const k of ks) if (!p.has(k)) missing.push(`${f}: ${k}`); }
  console.log(`codex ${version} (pinned against ${PINNED_CODEX_VERSION}): ${client.size} client methods, ${server.size} server requests, ${notes.size} notifications in the schema`);
  if (missing.length) { console.log(`MISSING (${missing.length}):\n  ${missing.join('\n  ')}`); process.exit(1); }
  console.log(`OK: all ${CLIENT_METHODS.length + SERVER_REQUESTS.length + NOTIFICATIONS.length} pinned methods and the request fields Longhall uses are present`);
} finally { if (!given) rmSync(dir, { recursive: true, force: true }); }
