// Longhall MCP (stdio): a dispatcher Claude Code session drives longhall-server via the HTTP API with a service token.
// Configuration: LONGHALL_URL, LONGHALL_TOKEN or LONGHALL_TOKEN_FILE (README.md).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { LonghallClient, configFromEnv } from './client.mjs';
import { TOOLS, INSTRUCTIONS, handleTool } from './tools.mjs';
import { WORKER_TOOLS, WORKER_INSTRUCTIONS, handleWorkerTool } from './worker.mjs';

export const VERSION = '0.26.20';

const client = new LonghallClient(configFromEnv());
// 0.16.17: LONGHALL_MCP_PROFILE=worker - the team MCP of a session Longhall started (its own session-bound token)
const worker = process.env.LONGHALL_MCP_PROFILE === 'worker';
const server = new McpServer({ name: worker ? 'longhall-team' : 'longhall', version: VERSION }, { instructions: worker ? WORKER_INSTRUCTIONS : INSTRUCTIONS });

for (const t of worker ? WORKER_TOOLS : TOOLS) {
  server.registerTool(t.name, {
    title: t.title,
    description: t.description,
    inputSchema: t.schema,
    annotations: { title: t.title, readOnlyHint: t.readOnly, openWorldHint: false },
  }, async (args: any) => (worker ? handleWorkerTool(t.name, args, client) : handleTool(t.name, args, client)) as any);
}

await server.connect(new StdioServerTransport());
