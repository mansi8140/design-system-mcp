import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ConfigSource } from './config.js';
import { listComponents, resolveComponent } from './components/components.js';
import { getDesignToken, listDesignTokens } from './tokens/tokens.js';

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

const componentShape = {
  intent: z.string(),
  component: z.string(),
  package: z.string(),
  installed: z.literal(true),
  version: z.string().describe('Exact version installed in the project (from node_modules)'),
  import: z.string().describe('Import statement to use in code'),
  source: z
    .string()
    .describe('Where the mapping came from: the config file, the catalog URL, "library <package>" or "storybook <url>"'),
  description: z.string().optional(),
  docs: z.string().optional().describe("The component's page in the library's Storybook, when one is configured"),
};

/**
 * Registers the four read-only tools. Each one validates its input with zod, calls one lookup
 * function (in components/ or tokens/), and returns the result through toolResult.
 */
export function registerTools(server: McpServer, opts: ConfigSource): void {
  server.registerTool(
    'resolve_component',
    {
      title: 'Resolve component',
      description:
        "Look up which real component the project uses for a design intent (for example 'primary-action') or a " +
        "component name from the configured library (for example 'ActionIcon'). " +
        'Returns the import statement and the exact package version installed in the project.',
      inputSchema: {
        intent: z.string().min(1).describe("Design intent or component name to resolve, e.g. 'primary-action' or 'ActionIcon'"),
      },
      outputSchema: componentShape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ intent }) => toolResult(() => resolveComponent(intent, opts)),
  );

  server.registerTool(
    'list_components',
    {
      title: 'List components',
      description:
        'List the components the project can use, with each one\'s intent, component, package, import statement, source and ' +
        'the exact version installed in the project. Components come from the configured library (discovered from its ' +
        'installed type declarations, keyed by kebab-case name such as "action-icon"), a catalog URL, and inline mappings. ' +
        'Pass query to filter by intent or component name. A component whose package is not installed is listed with ' +
        'installed: false and version: null. Use resolve_component for one intent. ' +
        'When nothing is mapped (for example a token-only design-guide URL), returns an empty list and a message ' +
        'explaining how to connect a component library.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe("Only list components whose intent or component name contains this text, e.g. 'button'"),
      },
      outputSchema: {
        count: z.number(),
        components: z.array(
          z.object({
            ...componentShape,
            installed: z.boolean().describe('False if the package is not installed in the project'),
            version: z
              .string()
              .nullable()
              .describe('Exact version installed in the project (from node_modules); null when not installed (unknown)'),
            note: z.string().optional().describe('Set when not installed: why the version is unknown and how to fix it'),
          }),
        ),
        message: z
          .string()
          .optional()
          .describe('How to connect a component library when none is mapped, or why part of the list is missing'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => toolResult(() => listComponents(query, opts)),
  );

  server.registerTool(
    'list_design_tokens',
    {
      title: 'List design tokens',
      description:
        "List the names (and types) of the design tokens in the configured token source, a local file or an HTTPS URL. " +
        "Pass a prefix such as 'color' to list only one group. Use get_design_token to read a value.",
      inputSchema: {
        prefix: z.string().optional().describe("Only list tokens under this dotted group, e.g. 'color' or 'space'"),
      },
      outputSchema: {
        sources: z.array(z.string()).describe('Token files (relative to the project root) or the URL the tokens were read from'),
        count: z.number(),
        tokens: z.array(z.object({ name: z.string(), type: z.string().optional() })),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ prefix }) => toolResult(() => listDesignTokens(prefix, opts)),
  );

  server.registerTool(
    'get_design_token',
    {
      title: 'Get design token',
      description:
        "Look up one of the project's design tokens by its dotted name (for example 'color.primary'). " +
        'Returns its value and its source: the file it is defined in, or the token URL. ' +
        "An alias token (whose $value is a reference such as '{color.brand.600}') returns the value at the end of " +
        'its alias chain, plus an alias object with the original reference and the final token and its source. ' +
        'Use list_design_tokens to discover names.',
      inputSchema: {
        name: z.string().min(1).describe("Token name, e.g. 'color.primary'"),
      },
      outputSchema: {
        name: z.string(),
        value: z
          .union([z.string(), z.number(), z.boolean()])
          .describe("The token's value; for an alias, the value at the end of its alias chain"),
        source: z.string().describe('File the token is defined in (relative to the project root), or the token URL'),
        type: z.string().optional().describe('Token $type, e.g. color'),
        description: z.string().optional(),
        alias: z
          .object({
            reference: z.string().describe("The token's own $value as written, e.g. '{color.brand.600}'"),
            resolvedName: z.string().describe('The token at the end of the alias chain, whose value is returned'),
            resolvedSource: z.string().describe('File (relative to the project root) or URL that final token is defined in'),
          })
          .optional()
          .describe('Present only when the token is an alias'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ name }) => toolResult(() => getDesignToken(name, opts)),
  );
}
