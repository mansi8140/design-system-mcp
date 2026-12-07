import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { resolveComponent } from './resolve.js';
import { getDesignToken } from './tokens.js';
import { reviewFigmaFramePrompt } from './prompts.js';

export interface ServerOptions {
  projectRoot: string;
  configPath: string;
}

/** Runs a lookup and turns config and lookup problems into tool errors the model can act on. */
async function toolResult(run: () => Promise<object>) {
  try {
    const result = await run();
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      structuredContent: { ...result },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { isError: true, content: [{ type: 'text' as const, text: message }] };
  }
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
    async ({ intent }) => toolResult(() => resolveComponent(intent, opts)),
  );

  server.registerTool(
    'get_design_token',
    {
      title: 'Get design token',
      description:
        "Look up one of the project's design tokens by its dotted name (for example 'color.primary'). " +
        'Returns its value and the file it is defined in.',
      inputSchema: {
        name: z.string().min(1).describe("Token name, e.g. 'color.primary'"),
      },
      outputSchema: {
        name: z.string(),
        value: z.union([z.string(), z.number(), z.boolean()]),
        source: z.string().describe('File the token is defined in, relative to the project root'),
        type: z.string().optional().describe('Token $type, e.g. color'),
        description: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => toolResult(() => getDesignToken(name, opts)),
  );

  server.registerPrompt(
    'review_figma_frame',
    {
      title: 'Review Figma frame',
      description:
        "Read a Figma frame, match it to the project's mapped components and tokens, and propose changes. " +
        'Waits for approval before editing, then builds and runs accessibility checks.',
      argsSchema: {
        figma_url: z.string().min(1).describe('Link to the Figma frame, including its node-id'),
      },
    },
    async ({ figma_url }) => ({
      messages: [
        {
          role: 'user',
          content: { type: 'text', text: await reviewFigmaFramePrompt(figma_url.trim(), opts) },
        },
      ],
    }),
  );

  return server;
}
