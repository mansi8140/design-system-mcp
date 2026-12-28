#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultConfigPath, guidanceSetting, validateOverrides, withEnvironment, type ConfigOverrides } from './config.js';
import { createServer } from './server.js';
import { redactUrl } from './shared/fetchUrl.js';

const USAGE = `Usage: design-system-mcp [--project <dir>] [--config <file>] [--tokens-url <https-url>] [--library <npm-package>]
                         [--guidance-url <https-url>]

  --project     Project whose node_modules and config are used.
                Defaults to $DESIGN_SYSTEM_PROJECT, then the current directory.
  --config      Config file. Defaults to <project>/design-system.json.
                Optional when any of the flags below is given.
  --tokens-url  HTTPS URL of the design tokens: W3C token JSON or a Markdown
                design guide (DESIGN.md). Replaces "tokens" from the config file.
  --library     npm package name of the UI library installed in the project,
                e.g. @mantine/core. Replaces "library" from the config file.
  --guidance-url
                HTTPS URL of a shared guidance catalog: JSON with a "guidance"
                list, as in design-system.json. Replaces "guidance" from the
                config file.

Environment variables, for an MCP client's "env" block. Each is optional:
  DESIGN_DOCS_URL            HTTPS URL of a design system's documentation. Relevant pages are
                             found from there, within that site or path.
  DESIGN_GUIDANCE_PAGE_URL   HTTPS URL of one exact documentation page.
  DESIGN_TOKENS_URL          Same as --tokens-url.
  DESIGN_COMPONENT_LIBRARY   Same as --library.

For the same source, a flag wins over a variable, and a variable over the config file.
Guidance has one source at a time: --guidance-url, else DESIGN_GUIDANCE_PAGE_URL, else DESIGN_DOCS_URL,
else the config file.`;

let values;
try {
  ({ values } = parseArgs({
    options: {
      project: { type: 'string' },
      config: { type: 'string' },
      'tokens-url': { type: 'string' },
      library: { type: 'string' },
      'guidance-url': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (err) {
  console.error(`${(err as Error).message}\n\n${USAGE}`);
  process.exit(2);
}

if (values.help) {
  console.error(USAGE);
  process.exit(0);
}

const flags: ConfigOverrides = {
  ...(values['tokens-url'] !== undefined ? { tokensUrl: values['tokens-url'] } : {}),
  ...(values.library !== undefined ? { library: values.library } : {}),
  ...(values['guidance-url'] !== undefined ? { guidanceUrl: values['guidance-url'] } : {}),
};
const overrides = withEnvironment(flags, process.env);
const invalid = validateOverrides(overrides);
if (invalid) {
  console.error(`design-system MCP server: ${invalid}\n\n${USAGE}`);
  process.exit(2);
}

const projectRoot = path.resolve(values.project ?? process.env.DESIGN_SYSTEM_PROJECT ?? process.cwd());
const configPath = values.config ? path.resolve(values.config) : defaultConfigPath(projectRoot);

const server = createServer({ projectRoot, configPath, overrides });
await server.connect(new StdioServerTransport());
// stdout carries the protocol; log to stderr only.
const { names: _names, ignored, ...settings } = overrides;
const shown = Object.entries(settings).map(([k, v]) => `${k}: ${k === 'library' ? v : redactUrl(v)}`);
console.error(
  `design-system MCP server running (project: ${projectRoot}, config: ${configPath}` +
    `${shown.length ? `, ${shown.join(', ')}` : ''})`,
);
if (ignored) console.error(`Guidance comes from ${guidanceSetting(overrides)}. Set but not used: ${ignored.join(', ')}.`);
