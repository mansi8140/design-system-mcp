#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultConfigPath } from './config.js';
import { createServer } from './server.js';

const USAGE = `Usage: design-system-mcp --project <dir> [--config <file>]

  --project  Project whose node_modules and mapping are used.
             Defaults to $DESIGN_SYSTEM_PROJECT, then the current directory.
  --config   Mapping file. Defaults to <project>/design-system.json.`;

const { values } = parseArgs({
  options: {
    project: { type: 'string' },
    config: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help) {
  console.error(USAGE);
  process.exit(0);
}

const projectRoot = path.resolve(values.project ?? process.env.DESIGN_SYSTEM_PROJECT ?? process.cwd());
const configPath = values.config ? path.resolve(values.config) : defaultConfigPath(projectRoot);

const server = createServer({ projectRoot, configPath });
await server.connect(new StdioServerTransport());
// stdout carries the protocol; log to stderr only.
console.error(`design-system MCP server running (project: ${projectRoot}, config: ${configPath})`);
