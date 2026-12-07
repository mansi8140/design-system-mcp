import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { resolveComponent } from './resolve.js';

export interface ServerOptions {
  projectRoot: string;
  configPath: string;
}

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: 'design-system', version: '0.1.0' });

  server.registerTool(
    'resolve_component',
    {
      title: 'Resolve component',
      description:
        "Look up which real component the project uses for a design intent (for example 'primary-action'). " +
        'Returns the import statement and the exact package version installed in the project.',
      inputSchema: {
        intent: z.string().min(1).describe("Design intent to resolve, e.g. 'primary-action'"),
      },
      outputSchema: {
        intent: z.string(),
        component: z.string(),
        package: z.string(),
        version: z.string().describe('Exact version installed in the project (from node_modules)'),
        import: z.string().describe('Import statement to use in code'),
        description: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ intent }) => {
      try {
        const result = await resolveComponent(intent, opts);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: { ...result },
        };
      } catch (err) {
        // Config and lookup problems go back to the model as tool errors it can act on.
        const message = err instanceof Error ? err.message : String(err);
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    },
  );

  return server;
}
