// End to end over real stdio: node dist/mcp.mjs + SDK Client, fake longhall-server.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFake, Fake, TOKEN } from './fake-server.mjs';

const BUNDLE = fileURLToPath(new URL('../../dist/mcp.mjs', import.meta.url));
let fake: Fake;
let client: Client;

before(async () => {
  fake = await startFake();
  const transport = new StdioClientTransport({
    command: process.execPath, args: [BUNDLE],
    env: { PATH: process.env.PATH || '', HOME: process.env.HOME || '', LONGHALL_URL: fake.url, LONGHALL_TOKEN: TOKEN },
    stderr: 'pipe',
  });
  client = new Client({ name: 'longhall-mcp-test', version: '0.0.1' });
  await client.connect(transport);
});
after(async () => { await client?.close(); await fake?.close(); });

test('stdio: longhall server 0.15.4 with instructions and exactly seven tools', async () => {
  const v = client.getServerVersion();
  assert.deepEqual([v?.name, v?.version], ['longhall', '0.26.20']);
  assert.match(client.getInstructions() || '', /Waiting for you/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), ['armory', 'orders', 'permissions', 'roles', 'routines', 'sessions', 'usage']);
  assert.deepEqual(((tools.find(t => t.name === 'armory')!.inputSchema.properties as any).action.enum), ['inventory', 'differences', 'status', 'layer_read', 'layer_write', 'propose', 'proposals', 'preview', 'deploy', 'drift', 'mcp', 'library']);
  assert.deepEqual(((tools.find(t => t.name === 'routines')!.inputSchema.properties as any).action.enum), ['list', 'get', 'run_now', 'enable', 'disable', 'create', 'update', 'delete', 'preview']);
  const perm = tools.find(t => t.name === 'permissions')!;
  assert.deepEqual((perm.inputSchema.properties as any).action.enum, ['list']);
  const sess = tools.find(t => t.name === 'sessions')!;
  assert.ok(!(sess.inputSchema.properties as any).permissionMode.enum.includes('bypassPermissions'));
  const ord = tools.find(t => t.name === 'orders')!;
  assert.deepEqual((ord.inputSchema.properties as any).status.enum, ['new', 'in_progress', 'waiting', 'review', 'done', 'cancelled']);
  assert.ok((ord.inputSchema.properties as any).taskUrl);
});

test('stdio: orders create and permissions list', async () => {
  const r: any = await client.callTool({ name: 'orders', arguments: { action: 'create', title: 'E2E', brief: 'Test e2e', machine: 'hub', cwd: '/home/dev/acme-app', test: true } });
  assert.ok(!r.isError, JSON.stringify(r));
  assert.match(r.content[0].text, /Created order #10 "E2E"/);
  const req = fake.requests.find(x => x.method === 'POST' && x.path === '/api/orders')!;
  assert.deepEqual(req.body, { title: 'E2E', brief: 'Test e2e', machine: 'hub', cwd: '/home/dev/acme-app', test: true });
  assert.equal(req.auth, `Bearer ${TOKEN}`);

  const p: any = await client.callTool({ name: 'permissions', arguments: { action: 'list' } });
  assert.ok(!p.isError);
  assert.match(p.content[0].text, /Permission requests: 1/);

  const bad: any = await client.callTool({ name: 'permissions', arguments: { action: 'respond' } });
  assert.equal(bad.isError, true);
});

