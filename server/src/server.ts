import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ConfigSource } from './config.js';
import { registerTools } from './tools.js';
import { registerPrompts } from './prompts.js';

export type ServerOptions = ConfigSource;

/** The published package's version; package.json sits next to dist/ both in this repo and when installed. */
export const PACKAGE_VERSION: string = JSON.parse(
  readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'),
).version;

/** Creates the MCP server: its name and version, then the tools (tools.ts) and the prompt (prompts.ts). */
export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: 'design-system', version: PACKAGE_VERSION });
  registerTools(server, opts);
  registerPrompts(server, opts);
  return server;
}
